import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { classifySource, MIN_SHORT_SIDE } from "../services/setRelease/quality";
import { dedicatedNameRegions, detectNameMask, isFixedBottomSlab, platesCoveringNameBox } from "../services/setRelease/nameRegion";
import { resolveNameMaskPlan } from "../masking/nameLocalization";
import { DONRUSS_1988_PROFILE_ID, DONRUSS_1988_REGIONS, DONRUSS_1988_SET_ID } from "../masking/donruss1988Geometry";
import { TOPPS_1991_PROFILE_ID, TOPPS_1991_REGIONS, TOPPS_1991_SET_ID } from "../masking/topps1991Geometry";
import { FLEER_1988_PROFILE_ID, FLEER_1988_REGIONS, FLEER_1988_SET_ID } from "../masking/fleer1988Geometry";
import { FLEER_1990_PROFILE_ID, FLEER_1990_REGIONS, FLEER_1990_SET_ID } from "../masking/fleer1990Geometry";
import { FLEER_1991_PROFILE_ID, FLEER_1991_REGIONS, FLEER_1991_SET_ID } from "../masking/fleer1991Geometry";
import { DONRUSS_1986_PROFILE_ID, DONRUSS_1986_REGIONS, DONRUSS_1986_SET_ID } from "../masking/donruss1986Geometry";
import { DONRUSS_1990_PROFILE_ID, DONRUSS_1990_REGIONS, DONRUSS_1990_SET_ID } from "../masking/donruss1990Geometry";
import { DONRUSS_1991_PROFILE_ID, DONRUSS_1991_REGIONS, DONRUSS_1991_SET_ID } from "../masking/donruss1991Geometry";
import { UPPER_DECK_1989_PROFILE_ID, UPPER_DECK_1989_REGIONS, UPPER_DECK_1989_SET_ID } from "../masking/upperDeck1989Geometry";
import { UPPER_DECK_1990_PROFILE_ID, UPPER_DECK_1990_REGIONS, UPPER_DECK_1990_SET_ID } from "../masking/upperDeck1990Geometry";
import { maskBandFailure } from "../masking/maskBandLimit";
import { DONRUSS_1987_PROFILE_ID, getMaskProfile, isDefaultBottomPlaque } from "../masking/maskProfiles";
import { TOPPS_1988_PROFILE_ID, TOPPS_1988_REGIONS } from "../masking/topps1988Geometry";
import { judgeMaskedLeak } from "../services/setRelease/leakCheck";
import { initialReleaseView, publishLabel, publishPollResult, readStoredReleaseRequest, reduceRelease, releaseSetIdFromChoice, requestIdForImport, restoreLatestReleaseJob, shouldClearReleaseRequest } from "../../client/src/lib/setReleaseFlow";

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
  it("keeps the 1988 Donruss name bar and still requires the surname inside it", () => {
    const profile = getMaskProfile("1988 Donruss Baseball", DONRUSS_1988_SET_ID);
    expect(profile.id).toBe(DONRUSS_1988_PROFILE_ID);
    expect(profile.regions).toEqual(DONRUSS_1988_REGIONS);
    expect(isDefaultBottomPlaque(profile.regions)).toBe(false);
    expect(profile.regions[0]?.hPct).toBeLessThan(40);
    const plate = DONRUSS_1988_REGIONS.map((region) => ({ ...region }));
    const found = detectNameMask({
      boxes: [{ text: "MORELAND", x: 180, y: 1040, w: 220, h: 40 }],
      imageWidth: 705,
      imageHeight: 1200,
      playerName: "Keith Moreland",
      profileAnchor: "bottom",
      year: 1988,
      brand: "Donruss",
      confirmingRegions: plate,
    });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.regions).toEqual(plate);
    expect(found.nameBox.yPct).toBeGreaterThan(82);
    const photo = detectNameMask({
      boxes: [{ text: "MORELAND", x: 200, y: 400, w: 180, h: 40 }],
      imageWidth: 705,
      imageHeight: 1200,
      playerName: "Keith Moreland",
      profileAnchor: "bottom",
      year: 1988,
      brand: "Donruss",
      confirmingRegions: plate,
    });
    expect(photo).toEqual({ ok: false, reason: "name_not_detected" });
  });
  it("keeps the 1991 Topps plates and accepts a surname on either one", () => {
    const profile = getMaskProfile("1991 Topps Baseball", TOPPS_1991_SET_ID);
    expect(profile.id).toBe(TOPPS_1991_PROFILE_ID);
    expect(profile.regions).toEqual(TOPPS_1991_REGIONS);
    expect(isDefaultBottomPlaque(profile.regions)).toBe(false);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const plate = TOPPS_1991_REGIONS.map((region) => ({ ...region }));
    const bottom = detectNameMask({
      boxes: [{ text: "GRIFFEY", x: 180, y: 980, w: 240, h: 36 }],
      imageWidth: 791,
      imageHeight: 1055,
      playerName: "Ken Griffey",
      profileAnchor: "bottom",
      year: 1991,
      brand: "Topps",
      confirmingRegions: plate,
    });
    expect(bottom.ok).toBe(true);
    if (!bottom.ok) return;
    expect(bottom.regions).toEqual(plate);
    const side = detectNameMask({
      boxes: [{ text: "RYAN", x: 690, y: 420, w: 28, h: 160 }],
      imageWidth: 771,
      imageHeight: 1052,
      playerName: "Nolan Ryan",
      profileAnchor: "bottom",
      year: 1991,
      brand: "Topps",
      confirmingRegions: plate,
    });
    expect(side.ok).toBe(true);
    const photo = detectNameMask({
      boxes: [{ text: "GRIFFEY", x: 200, y: 400, w: 180, h: 40 }],
      imageWidth: 791,
      imageHeight: 1055,
      playerName: "Ken Griffey",
      profileAnchor: "bottom",
      year: 1991,
      brand: "Topps",
      confirmingRegions: plate,
    });
    expect(photo).toEqual({ ok: false, reason: "name_not_detected" });
  });
  it("keeps the 1988 Fleer plates and accepts a surname on any of them", () => {
    const profile = getMaskProfile("1988 Fleer Baseball", FLEER_1988_SET_ID);
    expect(profile.id).toBe(FLEER_1988_PROFILE_ID);
    expect(profile.regions).toEqual(FLEER_1988_REGIONS);
    expect(isDefaultBottomPlaque(profile.regions)).toBe(false);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const plate = FLEER_1988_REGIONS.map((region) => ({ ...region }));
    const top = detectNameMask({
      boxes: [{ text: "JACKSON", x: 40, y: 70, w: 180, h: 36 }],
      imageWidth: 747,
      imageHeight: 1022,
      playerName: "Bo Jackson",
      profileAnchor: "both",
      year: 1988,
      brand: "Fleer",
      confirmingRegions: plate,
    });
    expect(top.ok).toBe(true);
    if (!top.ok) return;
    expect(top.regions).toEqual(plate);
    const bottom = detectNameMask({
      boxes: [{ text: "CLEMENS", x: 40, y: 1040, w: 280, h: 36 }],
      imageWidth: 705,
      imageHeight: 1200,
      playerName: "Roger Clemens",
      profileAnchor: "both",
      year: 1988,
      brand: "Fleer",
      confirmingRegions: plate,
    });
    expect(bottom.ok).toBe(true);
    const side = detectNameMask({
      boxes: [{ text: "GWYNN", x: 450, y: 280, w: 28, h: 140 }],
      imageWidth: 498,
      imageHeight: 696,
      playerName: "Chris Gwynn",
      profileAnchor: "both",
      year: 1988,
      brand: "Fleer",
      confirmingRegions: plate,
    });
    expect(side.ok).toBe(true);
    const photo = detectNameMask({
      boxes: [{ text: "JACKSON", x: 200, y: 400, w: 180, h: 40 }],
      imageWidth: 747,
      imageHeight: 1022,
      playerName: "Bo Jackson",
      profileAnchor: "both",
      year: 1988,
      brand: "Fleer",
      confirmingRegions: plate,
    });
    expect(photo).toEqual({ ok: false, reason: "name_not_detected" });
  });
  it("paints only the plate that holds the surname on a multi-plate profile", () => {
    const fleerTop = resolveNameMaskPlan({
      playerName: "Bo Jackson",
      setHint: "1988 Fleer Baseball",
      gameSetId: FLEER_1988_SET_ID,
      words: [{ text: "JACKSON", x: 80, y: 80, w: 200, h: 40 }],
      imageWidth: 747,
      imageHeight: 1022,
    });
    expect(fleerTop.namePlateUnresolved).toBe(false);
    expect(fleerTop.regions).toEqual([FLEER_1988_REGIONS[0]]);
    expect(maskBandFailure(fleerTop.regions)).toBeNull();
    const corner = resolveNameMaskPlan({
      playerName: "Bo Jackson",
      setHint: "1988 Fleer Baseball",
      gameSetId: FLEER_1988_SET_ID,
      words: [
        { text: "Bo", x: 33, y: 71, w: 39, h: 27 },
        { text: "Jackson", x: 84, y: 54, w: 109, h: 36 },
      ],
      imageWidth: 520,
      imageHeight: 711,
    });
    expect(corner.namePlateUnresolved).toBe(false);
    expect(corner.regions).toEqual([FLEER_1988_REGIONS[0]]);
    const toppsBottom = resolveNameMaskPlan({
      playerName: "Ken Griffey",
      setHint: "1991 Topps Baseball",
      gameSetId: TOPPS_1991_SET_ID,
      words: [{ text: "GRIFFEY", x: 150, y: 930, w: 240, h: 36 }],
      imageWidth: 791,
      imageHeight: 1055,
    });
    expect(toppsBottom.namePlateUnresolved).toBe(false);
    expect(toppsBottom.regions).toEqual([TOPPS_1991_REGIONS[0]]);
    expect(toppsBottom.regions.some((region) => region.xPct === 86)).toBe(false);
    expect(maskBandFailure(toppsBottom.regions)).toBeNull();
    const missed = resolveNameMaskPlan({
      playerName: "Bo Jackson",
      setHint: "1988 Fleer Baseball",
      gameSetId: FLEER_1988_SET_ID,
      words: [{ text: "JACKSON", x: 200, y: 400, w: 180, h: 40 }],
      imageWidth: 747,
      imageHeight: 1022,
    });
    expect(missed.namePlateUnresolved).toBe(true);
    expect(missed.regions).toEqual([]);
    const fleerBox = { xPct: 10, yPct: 8, wPct: 30, hPct: 4 };
    expect(platesCoveringNameBox([...FLEER_1988_REGIONS], fleerBox)).toEqual([FLEER_1988_REGIONS[0]]);
  });
  it("paints only the 1990 Fleer plate that holds the surname", () => {
    const profile = getMaskProfile("1990 Fleer Baseball", FLEER_1990_SET_ID);
    expect(profile.id).toBe(FLEER_1990_PROFILE_ID);
    expect(profile.regions).toEqual(FLEER_1990_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const bottom = resolveNameMaskPlan({
      playerName: "Ken Griffey",
      setHint: "1990 Fleer Baseball",
      gameSetId: FLEER_1990_SET_ID,
      words: [{ text: "GRIFFEY", x: 140, y: 630, w: 160, h: 36 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(bottom.namePlateUnresolved).toBe(false);
    expect(bottom.regions).toEqual([FLEER_1990_REGIONS[0]]);
    expect(maskBandFailure(bottom.regions)).toBeNull();
    const side = resolveNameMaskPlan({
      playerName: "Chuck McElroy",
      setHint: "1990 Fleer Baseball",
      gameSetId: FLEER_1990_SET_ID,
      words: [{ text: "MCELROY", x: 24, y: 180, w: 28, h: 220 }],
      imageWidth: 520,
      imageHeight: 885,
    });
    expect(side.namePlateUnresolved).toBe(false);
    expect(side.regions).toEqual([FLEER_1990_REGIONS[1]]);
    const missed = resolveNameMaskPlan({
      playerName: "Ken Griffey",
      setHint: "1990 Fleer Baseball",
      gameSetId: FLEER_1990_SET_ID,
      words: [{ text: "GRIFFEY", x: 180, y: 300, w: 160, h: 36 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(missed.namePlateUnresolved).toBe(true);
    expect(missed.regions).toEqual([]);
  });
  it("paints only the 1991 Fleer plate that holds the surname", () => {
    const profile = getMaskProfile("1991 Fleer Baseball", FLEER_1991_SET_ID);
    expect(profile.id).toBe(FLEER_1991_PROFILE_ID);
    expect(profile.regions).toEqual(FLEER_1991_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const top = resolveNameMaskPlan({
      playerName: "Jose Canseco",
      setHint: "1991 Fleer Baseball",
      gameSetId: FLEER_1991_SET_ID,
      words: [{ text: "CANSECO", x: 160, y: 70, w: 220, h: 40 }],
      imageWidth: 520,
      imageHeight: 726,
    });
    expect(top.namePlateUnresolved).toBe(false);
    expect(top.regions).toEqual([FLEER_1991_REGIONS[0]]);
    expect(maskBandFailure(top.regions)).toBeNull();
    const bottom = resolveNameMaskPlan({
      playerName: "Bo Jackson",
      setHint: "1991 Fleer Baseball",
      gameSetId: FLEER_1991_SET_ID,
      words: [{ text: "JACKSON", x: 80, y: 800, w: 360, h: 40 }],
      imageWidth: 520,
      imageHeight: 885,
    });
    expect(bottom.namePlateUnresolved).toBe(false);
    expect(bottom.regions).toEqual([FLEER_1991_REGIONS[1]]);
    expect(bottom.regions.some((region) => region.yPct === 0)).toBe(false);
    const left = resolveNameMaskPlan({
      playerName: "Ken Griffey",
      setHint: "1991 Fleer Baseball",
      gameSetId: FLEER_1991_SET_ID,
      words: [{ text: "GRIFFEY", x: 16, y: 180, w: 48, h: 420 }],
      imageWidth: 520,
      imageHeight: 885,
    });
    expect(left.namePlateUnresolved).toBe(false);
    expect(left.regions).toEqual([FLEER_1991_REGIONS[2]]);
    const right = resolveNameMaskPlan({
      playerName: "Ryne Sandberg",
      setHint: "1991 Fleer Baseball",
      gameSetId: FLEER_1991_SET_ID,
      words: [{ text: "SANDBERG", x: 420, y: 80, w: 50, h: 480 }],
      imageWidth: 520,
      imageHeight: 714,
    });
    expect(right.namePlateUnresolved).toBe(false);
    expect(right.regions).toEqual([FLEER_1991_REGIONS[3]]);
    const missed = resolveNameMaskPlan({
      playerName: "Jose Canseco",
      setHint: "1991 Fleer Baseball",
      gameSetId: FLEER_1991_SET_ID,
      words: [{ text: "CANSECO", x: 180, y: 300, w: 180, h: 40 }],
      imageWidth: 520,
      imageHeight: 726,
    });
    expect(missed.namePlateUnresolved).toBe(true);
    expect(missed.regions).toEqual([]);
  });
  it("paints only the 1986 Donruss plate that holds the surname", () => {
    const profile = getMaskProfile("1986 Donruss Baseball", DONRUSS_1986_SET_ID);
    expect(profile.id).toBe(DONRUSS_1986_PROFILE_ID);
    expect(profile.regions).toEqual(DONRUSS_1986_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const bottom = resolveNameMaskPlan({
      playerName: "Steve Sax",
      setHint: "1986 Donruss Baseball",
      gameSetId: DONRUSS_1986_SET_ID,
      words: [{ text: "SAX", x: 80, y: 760, w: 280, h: 40 }],
      imageWidth: 520,
      imageHeight: 885,
    });
    expect(bottom.namePlateUnresolved).toBe(false);
    expect(bottom.regions).toEqual([DONRUSS_1986_REGIONS[1]]);
    expect(bottom.regions.some((region) => region.yPct === 0)).toBe(false);
    const top = resolveNameMaskPlan({
      playerName: "Hank Aaron",
      setHint: "1986 Donruss Baseball",
      gameSetId: DONRUSS_1986_SET_ID,
      words: [{ text: "AARON", x: 40, y: 40, w: 440, h: 160 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(top.namePlateUnresolved).toBe(false);
    expect(top.regions).toEqual([DONRUSS_1986_REGIONS[0]]);
    expect(maskBandFailure(top.regions)).toBeNull();
    const missed = resolveNameMaskPlan({
      playerName: "Steve Sax",
      setHint: "1986 Donruss Baseball",
      gameSetId: DONRUSS_1986_SET_ID,
      words: [{ text: "SAX", x: 160, y: 300, w: 180, h: 40 }],
      imageWidth: 520,
      imageHeight: 885,
    });
    expect(missed.namePlateUnresolved).toBe(true);
    expect(missed.regions).toEqual([]);
  });
  it("paints only the 1990 Donruss plate that holds the surname", () => {
    const profile = getMaskProfile("1990 Donruss Baseball", DONRUSS_1990_SET_ID);
    expect(profile.id).toBe(DONRUSS_1990_PROFILE_ID);
    expect(profile.regions).toEqual(DONRUSS_1990_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const top = resolveNameMaskPlan({
      playerName: "Ken Griffey Jr.",
      setHint: "1990 Donruss Baseball",
      gameSetId: DONRUSS_1990_SET_ID,
      words: [{ text: "GRIFFEY", x: 80, y: 50, w: 280, h: 50 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(top.namePlateUnresolved).toBe(false);
    expect(top.regions).toEqual([DONRUSS_1990_REGIONS[0]]);
    expect(top.regions.some((region) => region.yPct === 85)).toBe(false);
    const bottom = resolveNameMaskPlan({
      playerName: "Bo Jackson",
      setHint: "1990 Donruss Baseball",
      gameSetId: DONRUSS_1990_SET_ID,
      words: [{ text: "JACKSON", x: 80, y: 640, w: 300, h: 36 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(bottom.namePlateUnresolved).toBe(false);
    expect(bottom.regions).toEqual([DONRUSS_1990_REGIONS[1]]);
    expect(maskBandFailure(bottom.regions)).toBeNull();
    const missed = resolveNameMaskPlan({
      playerName: "Ken Griffey Jr.",
      setHint: "1990 Donruss Baseball",
      gameSetId: DONRUSS_1990_SET_ID,
      words: [{ text: "GRIFFEY", x: 160, y: 300, w: 180, h: 40 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(missed.namePlateUnresolved).toBe(true);
    expect(missed.regions).toEqual([]);
  });
  it("paints the 1991 Donruss bottom bar only when the surname is inside it", () => {
    const profile = getMaskProfile("1991 Donruss Baseball", DONRUSS_1991_SET_ID);
    expect(profile.id).toBe(DONRUSS_1991_PROFILE_ID);
    expect(profile.regions).toEqual(DONRUSS_1991_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const bottom = resolveNameMaskPlan({
      playerName: "Frank Thomas",
      setHint: "1991 Donruss Baseball",
      gameSetId: DONRUSS_1991_SET_ID,
      words: [{ text: "THOMAS", x: 40, y: 620, w: 280, h: 40 }],
      imageWidth: 520,
      imageHeight: 740,
    });
    expect(bottom.namePlateUnresolved).toBe(false);
    expect(bottom.regions).toEqual(DONRUSS_1991_REGIONS.map((region) => ({ ...region })));
    expect(maskBandFailure(bottom.regions)).toBeNull();
    const missed = resolveNameMaskPlan({
      playerName: "Frank Thomas",
      setHint: "1991 Donruss Baseball",
      gameSetId: DONRUSS_1991_SET_ID,
      words: [{ text: "THOMAS", x: 160, y: 280, w: 180, h: 40 }],
      imageWidth: 520,
      imageHeight: 740,
    });
    expect(missed.namePlateUnresolved).toBe(true);
  });
  it("paints the 1989 Upper Deck footer and not the older 20% band", () => {
    const profile = getMaskProfile("1989 Upper Deck Baseball", UPPER_DECK_1989_SET_ID);
    expect(profile.id).toBe(UPPER_DECK_1989_PROFILE_ID);
    expect(profile.regions).toEqual(UPPER_DECK_1989_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const footer = resolveNameMaskPlan({
      playerName: "Nolan Ryan",
      setHint: "1989 Upper Deck Baseball",
      gameSetId: UPPER_DECK_1989_SET_ID,
      words: [{ text: "RYAN", x: 180, y: 680, w: 160, h: 28 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(footer.namePlateUnresolved).toBe(false);
    expect(footer.regions).toEqual(UPPER_DECK_1989_REGIONS.map((region) => ({ ...region })));
    const named = getMaskProfile("1989 Upper Deck");
    expect(named.id).toBe("1989-upper-deck");
    expect(named.regions[0]?.yPct).toBe(80);
  });
  it("paints the 1990 Upper Deck footer", () => {
    const profile = getMaskProfile("1990 Upper Deck Baseball", UPPER_DECK_1990_SET_ID);
    expect(profile.id).toBe(UPPER_DECK_1990_PROFILE_ID);
    expect(profile.regions).toEqual(UPPER_DECK_1990_REGIONS);
    expect(maskBandFailure(profile.regions)).toBeNull();
    const footer = resolveNameMaskPlan({
      playerName: "Nolan Ryan",
      setHint: "1990 Upper Deck Baseball",
      gameSetId: UPPER_DECK_1990_SET_ID,
      words: [{ text: "RYAN", x: 40, y: 670, w: 200, h: 28 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(footer.namePlateUnresolved).toBe(false);
    expect(footer.regions).toEqual(UPPER_DECK_1990_REGIONS.map((region) => ({ ...region })));
    const off = resolveNameMaskPlan({
      playerName: "Nolan Ryan",
      setHint: "1990 Upper Deck Baseball",
      gameSetId: UPPER_DECK_1990_SET_ID,
      words: [{ text: "RYAN", x: 160, y: 200, w: 180, h: 40 }],
      imageWidth: 520,
      imageHeight: 720,
    });
    expect(off.namePlateUnresolved).toBe(true);
  });
});

describe("masked leak check", () => {
  const box = { xPct: 4, yPct: 2, wPct: 40, hPct: 8 };
  const regions = [{ xPct: 0, yPct: 0, wPct: 100, hPct: 14, type: "blur" as const }];
  it("holds a masked image that still shows the player name", () => {
    const verdict = judgeMaskedLeak({
      words: [{ text: "GRIFFEY", x: 20, y: 400, w: 80, h: 16 }],
      playerName: "Ken Griffey",
      signature: "Griffey",
      regions,
      nameBox: box,
    });
    expect(verdict).toEqual({ pass: false, reason: "name_visible" });
  });
  it("holds when the mask misses the detected name box", () => {
    expect(judgeMaskedLeak({
      words: [],
      playerName: "Ken Griffey",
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
    expect(panel).toContain("latest-job");
    expect(panel).toContain("restoreLatestReleaseJob");
    expect(panel).toContain("result.jobId");
  });
  it("restores a set's newest unpublished job so Publish keeps its pass count", () => {
    const job = { id: "job-1", status: "complete" as const, passCount: 324, activeManifestVersion: 0, published: false, newest: true, error: null };
    const restored = restoreLatestReleaseJob(job);
    expect(restored).toEqual({ action: "show", jobId: "job-1", status: "complete", passCount: 324, expectedVersion: 0, note: null });
    const preview = reduceRelease(initialReleaseView, { type: "restore", status: "complete", passCount: 324, expectedVersion: 0, note: null });
    expect(preview.phase).toBe("preview");
    expect(publishLabel(preview.passCount)).toBe("Publish 324 passing cards");
    expect(restoreLatestReleaseJob({ ...job, published: true }).action).toBe("ignore");
    expect(restoreLatestReleaseJob({ ...job, newest: false }).action).toBe("ignore");
    expect(restoreLatestReleaseJob(null).action).toBe("ignore");
    const running = restoreLatestReleaseJob({ ...job, status: "running", passCount: 10 });
    expect(running).toMatchObject({ action: "show", status: "running", passCount: 10 });
    expect(reduceRelease(initialReleaseView, { type: "restore", status: "queued", passCount: 4, expectedVersion: 2, note: null }).phase).toBe("preparing");
    expect(restoreLatestReleaseJob({ ...job, status: "refused", error: "wipe" })).toMatchObject({ action: "show", status: "refused", note: "wipe" });
    const publishing = reduceRelease(preview, { type: "publish" });
    expect(reduceRelease(publishing, { type: "restore", status: "complete", passCount: 1, expectedVersion: 0, note: null }).phase).toBe("publishing");
    expect(publishPollResult({ status: "running" })).toEqual({ action: "wait" });
    expect(publishPollResult({ status: "succeeded", ok: true, verification: { ok: true, cardCount: 275 } }).action).toBe("published");
    expect(publishPollResult({ status: "failed", code: "manifest_version_conflict" }).action).toBe("mismatch");
    expect(publishPollResult({ status: "failed", code: "verification_failed", error: "rolled back" })).toEqual({ action: "refused", note: "rolled back" });
    expect(releaseSetIdFromChoice("catalog:affd57b8-2b1d-4ea3-9f51-1530d8088e5c", [])).toBe("affd57b8-2b1d-4ea3-9f51-1530d8088e5c");
    expect(releaseSetIdFromChoice("registry:1988-topps", [{ slug: "1988-topps", id: "set-id" }])).toBe("set-id");
    expect(releaseSetIdFromChoice("registry:missing", [])).toBeNull();
    expect(requestIdForImport({ requestId: "11111111-1111-4111-8111-111111111111", choice: "catalog:set-a" }, "catalog:set-a", "complete")).toBeNull();
  });
  it("wires both clicks on the playable sets page", () => {
    const page = readFileSync(new URL("../../client/src/pages/admin/playable-sets.tsx", import.meta.url), "utf8");
    const panel = readFileSync(new URL("../../client/src/components/admin-set-release.tsx", import.meta.url), "utf8");
    const publish = readFileSync(new URL("../services/setRelease/publish.ts", import.meta.url), "utf8");
    expect(page).toContain("AdminSetRelease");
    expect(panel).toContain("importPrepareControl");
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
