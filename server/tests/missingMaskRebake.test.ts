/** Approved source, missing current mask: readiness queues a bounded rebake and still does not deal the card. */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../db", () => ({ db: {}, pool: {} }));
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { MASK_LAYOUT_SET_IDS } from "../masking/maskProfiles";
import { readyDonrussCardIds, donrussMaskReadySql } from "../masking/donrussReadiness";
import {
  MISSING_MASK_REBAKE_PER_CALL,
  MISSING_MASK_REBAKE_PER_MINUTE,
  resetMissingMaskRebakeForTests,
  setApprovedMaskSourcesForTests,
  setMissingMaskEnqueueForTests,
} from "../masking/missingMaskRebake";
import { setMaskReadySidecarDirForTests } from "../masking/maskReadySidecar";
import { preparedTopps1988MaskFile, topps1988MaskReadySql } from "../masking/topps1988Readiness";
import { TOPPS_1988_REVIEWED_SOURCES, TOPPS_1988_SET_ID } from "../masking/topps1988Geometry";

let dir: string;

afterEach(() => {
  setMaskReadySidecarDirForTests(null);
  resetMissingMaskRebakeForTests();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("missing mask rebake", () => {
  it("readiness re-queues a missing approved mask and stays under the cap", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mask-rebake-"));
    setMaskReadySidecarDirForTests(dir);
    const setId = MASK_LAYOUT_SET_IDS.donrussBaseball1987;
    const jpeg = "has-jpeg";
    const refused = "has-fail";
    const missing = Array.from({ length: 9 }, (_, i) => `missing-${i}`);
    writeFileSync(path.join(dir, `${jpeg}_${CURRENT_MASK_VERSION}.jpg`), "jpeg");
    writeFileSync(path.join(dir, `${refused}_${CURRENT_MASK_VERSION}.fail`), "name_visible_outside_mask");
    setApprovedMaskSourcesForTests([
      { cardId: jpeg, gameSetId: setId, source: "qa" },
      { cardId: refused, gameSetId: setId, source: "qa" },
      { cardId: "seeded", gameSetId: setId, source: "seed" },
      ...missing.map((cardId) => ({ cardId, gameSetId: setId, source: "qa" })),
    ]);
    const queued: string[] = [];
    setMissingMaskEnqueueForTests((cardId) => { queued.push(cardId); });

    donrussMaskReadySql("pc");
    expect(queued).toEqual(missing.slice(0, MISSING_MASK_REBAKE_PER_CALL));
    expect(readyDonrussCardIds(dir)).not.toContain(missing[0]);

    donrussMaskReadySql("pc");
    donrussMaskReadySql("pc");
    expect(queued).toEqual(missing.slice(0, MISSING_MASK_REBAKE_PER_MINUTE));
    expect(queued).not.toContain(missing[8]);
    expect(queued).not.toContain(jpeg);
    expect(queued).not.toContain(refused);
    expect(queued).not.toContain("seeded");
    expect(new Set(queued).size).toBe(queued.length);
  });

  it("1988 Topps readiness re-queues a reviewed QA card whose mask file is missing", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mask-rebake-topps-"));
    setMaskReadySidecarDirForTests(dir);
    const reviewed = TOPPS_1988_REVIEWED_SOURCES[0]!.cardId;
    setApprovedMaskSourcesForTests([
      { cardId: reviewed, gameSetId: TOPPS_1988_SET_ID, source: "qa" },
      { cardId: "not-a-reviewed-source", gameSetId: TOPPS_1988_SET_ID, source: "qa" },
    ]);
    const queued: string[] = [];
    setMissingMaskEnqueueForTests((cardId) => { queued.push(cardId); });
    topps1988MaskReadySql("pc");
    expect(preparedTopps1988MaskFile(reviewed, dir)).toBeNull();
    expect(queued).toEqual([reviewed]);
  });
});
