/**
 * Offline name-plate harness.
 * 1988 Donruss fixtures are the release job's own checklist scans, resized to
 * 520px wide. Measurement of the bar is in donruss1988Geometry.ts.
 * The other not-live registry sets have no checklist scan in this repo and no
 * stored playable_cards image, so they are skipped instead of given a guessed band.
 * 1987 Fleer is skipped because sourcing is undecided. 1991 Upper Deck stays excluded.
 */
import { readFileSync } from "fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DONRUSS_1988_REGIONS, DONRUSS_1988_SET_ID } from "../masking/donruss1988Geometry";
import { TOPPS_1991_REGIONS, TOPPS_1991_SET_ID } from "../masking/topps1991Geometry";
import { FLEER_1988_REGIONS, FLEER_1988_SET_ID } from "../masking/fleer1988Geometry";
import { FLEER_1990_REGIONS, FLEER_1990_SET_ID } from "../masking/fleer1990Geometry";
import { FLEER_1991_REGIONS, FLEER_1991_SET_ID } from "../masking/fleer1991Geometry";
import { DONRUSS_1986_REGIONS, DONRUSS_1986_SET_ID } from "../masking/donruss1986Geometry";
import { DONRUSS_1990_REGIONS, DONRUSS_1990_SET_ID } from "../masking/donruss1990Geometry";
import { DONRUSS_1991_REGIONS, DONRUSS_1991_SET_ID } from "../masking/donruss1991Geometry";
import { UPPER_DECK_1989_REGIONS, UPPER_DECK_1989_SET_ID } from "../masking/upperDeck1989Geometry";
import { UPPER_DECK_1990_REGIONS, UPPER_DECK_1990_SET_ID } from "../masking/upperDeck1990Geometry";
import { donruss1990HeaderScript } from "../masking/donruss1990Header";
import { maskBandFailure } from "../masking/maskBandLimit";
import { maskCardImage } from "../masking/maskCardImage";
import { recognizeNameWords } from "../masking/ocrRuntime";
import { detectNameMask } from "../services/setRelease/nameRegion";
import { ocrNamePlate } from "../services/setRelease/plateOcr";
import { nameTokenHits } from "../services/setRelease/text";
import { AWAITING_DESIGN_CLEARANCE_REASON, heldRecordAfterPublish } from "../config/heldSets";

const fixtureDir = new URL("./fixtures/release-name/1988-donruss/", import.meta.url);

const skippedSets: Array<[string, string]> = [
  ["1987 Fleer", "sourcing undecided"],
  ["1991 Upper Deck", "stays excluded and is not prepared"],
];

describe("release name plate harness", () => {
  it("finds the surname inside the measured 1988 Donruss bar", async () => {
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", fixtureDir), "utf8")) as Array<{ file: string; player: string; number: string }>;
    expect(manifest.length).toBeGreaterThan(0);
    const plate = DONRUSS_1988_REGIONS.map((region) => ({ ...region }));
    // Job d1b47108 painted y82 h13. That ends at 95, so the band guard
    // refused it as mask_band_misplaced after coverage had already passed.
    expect(maskBandFailure([{ yPct: 82, wPct: 100, hPct: 13 }])).toBe("mask_band_misplaced");
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, fixtureDir));
      const full = await recognizeNameWords(bytes, 520);
      const boxes = full.words.some((word) => nameTokenHits(sample.player, word.text))
        ? full.words
        : full.words.concat(await ocrNamePlate(bytes, plate[0]!));
      const detected = detectNameMask({
        boxes,
        imageWidth: 520,
        imageHeight: JSON.parse(readFileSync(new URL("manifest.json", fixtureDir), "utf8")).find((row: { file: string }) => row.file === sample.file).height,
        playerName: sample.player,
        profileAnchor: "bottom",
        year: 1988,
        brand: "Donruss",
        confirmingRegions: plate,
      });
      expect(detected.ok, `${sample.number} ${sample.player}`).toBe(true);
      if (!detected.ok) continue;
      expect(detected.regions).toEqual(plate);
      expect(detected.nameBox.yPct).toBeGreaterThanOrEqual(82);
      expect(detected.nameBox.yPct + detected.nameBox.hPct).toBeLessThanOrEqual(95);
      const baked = await maskCardImage(bytes, sample.player, "1988 Donruss Baseball", { gameSetId: DONRUSS_1988_SET_ID });
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions).toEqual(plate);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || 520);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 90_000);

  it("bakes the production Keith Moreland scan through the band guard", async () => {
    const bytes = readFileSync(new URL("moreland-source.jpg", fixtureDir));
    const plate = DONRUSS_1988_REGIONS.map((region) => ({ ...region }));
    const baked = await maskCardImage(bytes, "Keith Moreland", "1988 Donruss Baseball", {
      gameSetId: DONRUSS_1988_SET_ID,
      imageRotation: 0,
    });
    expect(baked.coverageOk, baked.coverageReason ?? "").toBe(true);
    expect(maskBandFailure(baked.regions)).toBeNull();
    expect(baked.regions).toEqual(plate);
    const meta = await sharp(baked.maskedBuffer).metadata();
    const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || 705);
    expect(masked.words.filter((word) => nameTokenHits("Keith Moreland", word.text))).toEqual([]);
  }, 60_000);

  it("drops the design hold after a two-click publish and keeps 1991 Upper Deck held", () => {
    const id = DONRUSS_1988_SET_ID;
    expect(heldRecordAfterPublish({
      id,
      reason: AWAITING_DESIGN_CLEARANCE_REASON,
      publishedByAdmin: true,
      publishedByExpansion: false,
      daily5Excluded: false,
    })).toBeNull();
    expect(heldRecordAfterPublish({
      id,
      reason: AWAITING_DESIGN_CLEARANCE_REASON,
      publishedByAdmin: false,
      publishedByExpansion: false,
      daily5Excluded: false,
    })).toEqual({ id, reason: AWAITING_DESIGN_CLEARANCE_REASON });
    const upperDeck = "cd597562-5b8f-5517-aca0-38b04f443747";
    expect(heldRecordAfterPublish({
      id: upperDeck,
      reason: AWAITING_DESIGN_CLEARANCE_REASON,
      publishedByAdmin: true,
      publishedByExpansion: false,
      daily5Excluded: true,
    })).toEqual({ id: upperDeck, reason: AWAITING_DESIGN_CLEARANCE_REASON });
  });

  it("covers the 1991 Topps surname on the measured plates", async () => {
    const dir = new URL("./fixtures/release-name/1991-topps/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = TOPPS_1991_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "griffey-allstar.jpg": [plate[0]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1991 Topps Baseball", {
        gameSetId: TOPPS_1991_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      expect(baked.regions.some((region) => region.xPct === 86), sample.file).toBe(false);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 90_000);

  it("covers the 1988 Fleer surname on the measured plates", async () => {
    const dir = new URL("./fixtures/release-name/1988-fleer/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = FLEER_1988_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "jackson.jpg": [plate[0]!],
      "nokes.jpg": [plate[1]!],
      "clemens.jpg": [plate[1]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1988 Fleer Baseball", {
        gameSetId: FLEER_1988_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 120_000);

  it("covers the 1990 Fleer surname on the measured bottom banner", async () => {
    const dir = new URL("./fixtures/release-name/1990-fleer/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = FLEER_1990_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "griffey.jpg": [plate[0]!],
      "boggs.jpg": [plate[0]!],
      "griffey-allstars.jpg": [plate[0]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1990 Fleer Baseball", {
        gameSetId: FLEER_1990_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      expect(baked.regions.some((region) => region.wPct < 90), sample.file).toBe(false);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 120_000);

  it("covers the 1991 Fleer surname on the measured plates", async () => {
    const dir = new URL("./fixtures/release-name/1991-fleer/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = FLEER_1991_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "canseco.jpg": [plate[0]!],
      "ryan.jpg": [plate[0]!],
      "thomas.jpg": [plate[0]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1991 Fleer Baseball", {
        gameSetId: FLEER_1991_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      expect(baked.regions.some((region) => region.yPct === 85 || region.wPct < 90), sample.file).toBe(false);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("covers the 1986 Donruss surname on the measured plates", async () => {
    const dir = new URL("./fixtures/release-name/1986-donruss/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = DONRUSS_1986_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "sax.jpg": [plate[1]!],
      "rose-kings.jpg": [plate[1]!],
      "rose-ty.jpg": [plate[1]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1986 Donruss Baseball", {
        gameSetId: DONRUSS_1986_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      expect(baked.regions.some((region) => region.yPct === 0), sample.file).toBe(false);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("sees the red 1990 header script and not a Diamond Kings banner", async () => {
    const dir = new URL("./fixtures/release-name/1990-donruss/", import.meta.url);
    expect(await donruss1990HeaderScript(readFileSync(new URL("sandberg.jpg", dir)))).toBe(true);
    expect(await donruss1990HeaderScript(readFileSync(new URL("molitor.jpg", dir)))).toBe(true);
    expect(await donruss1990HeaderScript(readFileSync(new URL("abbott.jpg", dir)))).toBe(true);
    expect(await donruss1990HeaderScript(readFileSync(new URL("dk-griffey.jpg", dir)))).toBe(false);
    expect(await donruss1990HeaderScript(readFileSync(new URL("kings-ryan.jpg", dir)))).toBe(false);
  });

  it("covers the 1990 Donruss surname on the measured plates", async () => {
    const dir = new URL("./fixtures/release-name/1990-donruss/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = DONRUSS_1990_REGIONS.map((region) => ({ ...region }));
    const painted: Record<string, typeof plate> = {
      "base-griffey.jpg": [plate[0]!],
      "base-bonds.jpg": [plate[0]!],
      "grand-mcgwire.jpg": [plate[0]!],
      "sandberg.jpg": [plate[0]!],
      "molitor.jpg": [plate[0]!],
      "abbott.jpg": [plate[0]!],
      "kings-ryan.jpg": [plate[1]!],
    };
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1990 Donruss Baseball", {
        gameSetId: DONRUSS_1990_SET_ID,
        imageRotation: 0,
      });
      const expected = painted[sample.file];
      if (!expected) {
        expect(baked.coverageOk, sample.file).toBe(false);
        expect(baked.coverageReason, sample.file).toBe("name_plate_unresolved");
        expect(baked.regions, sample.file).toEqual([]);
        continue;
      }
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(expected);
      const otherEdge = expected[0]?.yPct === 0 ? 85 : 0;
      expect(baked.regions.some((region) => region.yPct === otherEdge), sample.file).toBe(false);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("covers the 1989 Upper Deck surname on the measured footer", async () => {
    const dir = new URL("./fixtures/release-name/1989-upper-deck/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = UPPER_DECK_1989_REGIONS.map((region) => ({ ...region }));
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1989 Upper Deck Baseball", {
        gameSetId: UPPER_DECK_1989_SET_ID,
        imageRotation: 0,
      });
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(plate);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("covers the 1990 Upper Deck surname on the measured footer", async () => {
    const dir = new URL("./fixtures/release-name/1990-upper-deck/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = UPPER_DECK_1990_REGIONS.map((region) => ({ ...region }));
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1990 Upper Deck Baseball", {
        gameSetId: UPPER_DECK_1990_SET_ID,
        imageRotation: 0,
      });
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(plate);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("covers the 1991 Donruss surname on the measured bar", async () => {
    const dir = new URL("./fixtures/release-name/1991-donruss/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")) as Array<{ file: string; player: string; number: string; width: number; height: number }>;
    const plate = DONRUSS_1991_REGIONS.map((region) => ({ ...region }));
    expect(maskBandFailure(plate)).toBeNull();
    for (const sample of manifest) {
      const bytes = readFileSync(new URL(sample.file, dir));
      const baked = await maskCardImage(bytes, sample.player, "1991 Donruss Baseball", {
        gameSetId: DONRUSS_1991_SET_ID,
        imageRotation: 0,
      });
      expect(baked.coverageOk, `${sample.number} ${sample.player} ${baked.coverageReason}`).toBe(true);
      expect(maskBandFailure(baked.regions), sample.player).toBeNull();
      expect(baked.regions, sample.file).toEqual(plate);
      const meta = await sharp(baked.maskedBuffer).metadata();
      const masked = await recognizeNameWords(baked.maskedBuffer, meta.width || sample.width);
      expect(masked.words.filter((word) => nameTokenHits(sample.player, word.text)), sample.player).toEqual([]);
    }
  }, 180_000);

  it("skips not-live sets that have no measured scan", () => {
    expect(skippedSets.map(([set]) => set)).toEqual([
      "1987 Fleer",
      "1991 Upper Deck",
    ]);
    for (const [, reason] of skippedSets) expect(reason.length).toBeGreaterThan(8);
  });
});
