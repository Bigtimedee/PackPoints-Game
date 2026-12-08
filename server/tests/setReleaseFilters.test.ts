import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { classifySource, MIN_SHORT_SIDE } from "../services/setRelease/quality";
import { dedicatedNameRegions, detectNameMask, isFixedBottomSlab } from "../services/setRelease/nameRegion";
import { DONRUSS_1987_PROFILE_ID } from "../masking/maskProfiles";
import { TOPPS_1988_PROFILE_ID, TOPPS_1988_REGIONS } from "../masking/topps1988Geometry";
import { judgeMaskedLeak } from "../services/setRelease/leakCheck";
import { initialReleaseView, publishLabel, readStoredReleaseRequest, reduceRelease, requestIdForImport, shouldClearReleaseRequest } from "../../client/src/lib/setReleaseFlow";

const good = {
  width: 800,
  height: 1100,
  byteLength: 80_000,
  imageUrl: "https://img.example/card.jpg",
  ocrText: "1989 Fleer",
  expectedBrand: "Fleer",
  expectedYear: 1989,
  supplierSet: "1989 Fleer",
  supplierYear: 1989,
  supplierBrand: "Fleer",
};

describe("set release source filters", () => {
  it("passes a single-card scan of the right brand and year", () => {
    expect(classifySource(good)).toEqual({ ok: true });
  });
  it("rejects composites, backs, the wrong brand or year, tiny scans, and placeholders", () => {
    expect(classifySource({ ...good, height: 2000 }).reason).toBe("front_back_composite");
    expect(classifySource({ ...good, width: 1400, height: 900, ocrText: "1989 Fleer ©" }).reason).toBe("front_back_composite");
    expect(classifySource({ ...good, ocrText: "CAREER AVG HR RBI" }).reason).toBe("back_only");
    expect(classifySource({ ...good, supplierYear: 1990 }).reason).toBe("wrong_year");
    expect(classifySource({ ...good, ocrText: "1990 Topps", supplierBrand: "Topps", supplierSet: "1990 Topps" }).reason).toBe("wrong_year");
    expect(classifySource({ ...good, ocrText: "Topps", supplierBrand: "Topps", supplierSet: "Topps", supplierYear: 1989 }).reason).toBe("wrong_brand");
    expect(classifySource({ ...good, width: 200, height: 280 }).reason).toBe("too_small");
    expect(MIN_SHORT_SIDE).toBe(360);
    expect(classifySource({ ...good, width: 400, height: 560 })).toEqual({ ok: true });
    expect(classifySource({ ...good, width: 200, height: 280, skipSizeCheck: true })).toEqual({ ok: true });
    expect(classifySource({ ...good, imageUrl: "https://img.example/placeholder.jpg" }).reason).toBe("placeholder");
    expect(classifySource({ ...good, byteLength: 400 }).reason).toBe("placeholder");
  });
});

describe("name region", () => {
  it("covers a 1989 Fleer top name and does not paint a fixed bottom slab", () => {
    const detected = detectNameMask({
      boxes: [{ text: "GRIFFEY", x: 40, y: 24, w: 240, h: 36 }],
      imageWidth: 500,
      imageHeight: 700,
      playerName: "Ken Griffey",
      profileAnchor: "bottom",
      year: 1989,
      brand: "Fleer",
    });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    expect(detected.regions[0]?.yPct).toBe(0);
    expect(detected.regions.some((region) => region.yPct >= 50)).toBe(false);
    expect(detected.regions.some(isFixedBottomSlab)).toBe(false);
    expect(detected.nameBox.yPct).toBeLessThan(20);
  });
  it("sizes a bottom plaque to the detected name", () => {
    const detected = detectNameMask({
      boxes: [{ text: "RYAN", x: 30, y: 620, w: 180, h: 28 }],
      imageWidth: 500,
      imageHeight: 700,
      playerName: "Nolan Ryan",
      profileAnchor: "bottom",
      year: 1987,
      brand: "Topps",
    });
    expect(detected.ok).toBe(true);
    if (!detected.ok) return;
    expect(detected.regions[0]?.yPct).toBeGreaterThan(70);
    expect(detected.regions[0]?.hPct).toBeLessThan(30);
    expect(isFixedBottomSlab(detected.regions[0]!)).toBe(false);
  });
  it("uses the 1988 diagonal strips and the Donruss exact bottom band", () => {
    const topps = detectNameMask({
      boxes: [],
      imageWidth: 500,
      imageHeight: 700,
      playerName: "Jim Presley",
      profileAnchor: "bottom",
      year: 1988,
      brand: "Topps",
      dedicatedRegions: dedicatedNameRegions({ id: TOPPS_1988_PROFILE_ID }),
    });
    expect(topps.ok).toBe(true);
    if (!topps.ok) return;
    expect(topps.regions).toEqual(TOPPS_1988_REGIONS.map((region) => ({ ...region })));
    expect(topps.regions.some(isFixedBottomSlab)).toBe(false);
    const donruss = dedicatedNameRegions({ id: DONRUSS_1987_PROFILE_ID });
    expect(donruss).toEqual([{ xPct: 0, yPct: 84, wPct: 100, hPct: 16, type: "blur", radiusPct: 0 }]);
  });
  it("holds a card when no name is read", () => {
    expect(detectNameMask({
      boxes: [],
      imageWidth: 500,
      imageHeight: 700,
      playerName: "Ken Griffey",
      profileAnchor: "top",
      year: 1989,
      brand: "Fleer",
    })).toEqual({ ok: false, reason: "name_not_detected" });
  });
});

describe("masked leak check", () => {
  const box = { xPct: 4, yPct: 2, wPct: 40, hPct: 8 };
  const regions = [{ xPct: 0, yPct: 0, wPct: 100, hPct: 14, type: "blur" as const }];
  it("holds a masked image that still shows the player name", () => {
    const verdict = judgeMaskedLeak({
      words: [{ text: "GRIFFEY", x: 20, y: 400, w: 80, h: 16 }],
      playerName: "Ken Griffey Jr.",
      signature: "Griffey",
      regions,
      nameBox: box,
    });
    expect(verdict).toEqual({ pass: false, reason: "name_visible" });
  });
  it("holds when the mask misses the detected name box", () => {
    expect(judgeMaskedLeak({
      words: [],
      playerName: "Ken Griffey Jr.",
      regions: [{ xPct: 0, yPct: 84, wPct: 100, hPct: 16, type: "blur" }],
      nameBox: box,
    })).toEqual({ pass: false, reason: "name_box_uncovered" });
  });
  it("passes when the name is gone and the box is covered", () => {
    expect(judgeMaskedLeak({ words: [{ text: "FLEER", x: 10, y: 200, w: 40, h: 12 }], playerName: "Ken Griffey Jr.", regions, nameBox: box })).toEqual({ pass: true });
  });
});

describe("two-click release flow", () => {
  it("imports, then publishes once, and does not retry a version mismatch", () => {
    let state = reduceRelease(initialReleaseView, { type: "import" });
    expect(state.phase).toBe("preparing");
    state = reduceRelease(state, { type: "progress", status: "running", passCount: 1, expectedVersion: 0 });
    expect(state.phase).toBe("preparing");
    state = reduceRelease(state, { type: "progress", status: "complete", passCount: 12, expectedVersion: 3 });
    expect(state.phase).toBe("preview");
    expect(state.expectedVersion).toBe(3);
    expect(publishLabel(state.passCount)).toBe("Publish 12 passing cards");
    state = reduceRelease(state, { type: "publish" });
    expect(state.publishAttempts).toBe(1);
    expect(state.phase).toBe("publishing");
    state = reduceRelease(state, { type: "mismatch" });
    state = reduceRelease(state, { type: "publish" });
    expect(state.publishAttempts).toBe(1);
    expect(state.phase).toBe("mismatch");
  });
  it("drops a finished request id and a different set, and keeps one that is still running", () => {
    const stored = { requestId: "11111111-1111-4111-8111-111111111111", choice: "catalog:set-a" };
    expect(readStoredReleaseRequest(stored.requestId)).toBeNull();
    expect(readStoredReleaseRequest(JSON.stringify(stored))).toEqual(stored);
    expect(requestIdForImport(stored, "catalog:set-a", "running")).toBe(stored.requestId);
    expect(requestIdForImport(stored, "catalog:set-a", "queued")).toBe(stored.requestId);
    expect(requestIdForImport(stored, "catalog:set-a", null)).toBe(stored.requestId);
    expect(requestIdForImport(stored, "catalog:set-a", "complete")).toBeNull();
    expect(requestIdForImport(stored, "catalog:set-a", "refused")).toBeNull();
    expect(requestIdForImport(stored, "catalog:set-b", "running")).toBeNull();
    expect(shouldClearReleaseRequest("complete")).toBe(true);
    expect(shouldClearReleaseRequest("refused")).toBe(true);
    expect(shouldClearReleaseRequest("running")).toBe(false);
    const panel = readFileSync(new URL("../../client/src/components/admin-set-release.tsx", import.meta.url), "utf8");
    expect(panel).toContain("shouldClearReleaseRequest");
    expect(panel).toContain("requestIdForImport");
    expect(panel).toContain("localStorage.removeItem(storageKey)");
  });
  it("wires both clicks on the playable sets page", () => {
    const page = readFileSync(new URL("../../client/src/pages/admin/playable-sets.tsx", import.meta.url), "utf8");
    const panel = readFileSync(new URL("../../client/src/components/admin-set-release.tsx", import.meta.url), "utf8");
    const publish = readFileSync(new URL("../services/setRelease/publish.ts", import.meta.url), "utf8");
    expect(page).toContain("AdminSetRelease");
    expect(panel).toContain("Import & prepare set");
    expect(panel).toContain("publishLabel");
    expect(panel).toContain("expectedVersion");
    expect(panel).toContain("Daily 5 enrollment stays a separate control");
    expect(panel).toContain("job.data.error");
    expect(panel).not.toContain("daily5");
    expect(publish).not.toContain("daily5");
    expect(publish).not.toContain("daily_challenge");
    expect(readFileSync(new URL("../services/playableSetEligibility.ts", import.meta.url), "utf8")).toContain("admin_set_release_manifests");
  });
});
