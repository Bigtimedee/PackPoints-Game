/**
 * Offline name-plate harness.
 * 1988 Donruss fixtures are the release job's own checklist scans, resized to
 * 520px wide. Measurement of the bar is in donruss1988Geometry.ts.
 * The other not-live registry sets have no checklist scan in this repo and no
 * stored playable_cards image, so they are skipped instead of given a guessed band.
 * 1987 Fleer is skipped because sourcing is undecided. 1991 Upper Deck stays excluded.
 */
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { DONRUSS_1988_REGIONS } from "../masking/donruss1988Geometry";
import { recognizeNameWords } from "../masking/ocrRuntime";
import { detectNameMask } from "../services/setRelease/nameRegion";
import { ocrNamePlate } from "../services/setRelease/plateOcr";
import { nameTokenHits } from "../services/setRelease/text";

const fixtureDir = new URL("./fixtures/release-name/1988-donruss/", import.meta.url);

const skippedSets: Array<[string, string]> = [
  ["1991 Topps", "no checklist scan in the repo and no stored image for 14f17bb7-a697-5080-9ec5-381c6d7e15ce"],
  ["1988 Fleer", "no checklist scan in the repo and no stored image for cc78d8df-0502-5876-aab4-5d6a49f72899"],
  ["1990 Fleer", "no checklist scan in the repo and no stored image for 7bb0e667-46ce-5cfe-a76c-a51044756725"],
  ["1991 Fleer", "no checklist scan in the repo and no stored image for 49e656e0-3762-5113-82b5-1480f1c77541"],
  ["1986 Donruss", "no checklist scan in the repo and no stored image for c54ed617-573d-5d95-9355-2feea73a7435"],
  ["1990 Donruss", "no checklist scan in the repo and no stored image for 64130c7a-6b1a-533c-9575-1089f7adfdce"],
  ["1991 Donruss", "no checklist scan in the repo and no stored image for e4f4a86e-3908-5e93-af8f-fd8462c25d97"],
  ["1989 Upper Deck", "no checklist scan in the repo and no stored image for eb88c57e-cbd5-5d4b-a223-37b8fa8f99c2"],
  ["1990 Upper Deck", "no checklist scan in the repo and no stored image for 72dc22b4-38e0-5f7a-8295-a7f5488a5e81"],
  ["1987 Fleer", "sourcing undecided"],
  ["1991 Upper Deck", "stays excluded and is not prepared"],
];

describe("release name plate harness", () => {
  it("finds the surname inside the measured 1988 Donruss bar", async () => {
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", fixtureDir), "utf8")) as Array<{ file: string; player: string; number: string }>;
    expect(manifest.length).toBeGreaterThan(0);
    const plate = DONRUSS_1988_REGIONS.map((region) => ({ ...region }));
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
    }
  }, 60_000);

  it("skips not-live sets that have no measured scan", () => {
    expect(skippedSets.map(([set]) => set)).toEqual([
      "1991 Topps",
      "1988 Fleer",
      "1990 Fleer",
      "1991 Fleer",
      "1986 Donruss",
      "1990 Donruss",
      "1991 Donruss",
      "1989 Upper Deck",
      "1990 Upper Deck",
      "1987 Fleer",
      "1991 Upper Deck",
    ]);
    for (const [, reason] of skippedSets) expect(reason.length).toBeGreaterThan(8);
  });
});
