/**
 * /api/sets stays on one grouped count. The manifest member list is hashed
 * once, not re-scanned per card, and a mask refusal leaves the manifest count
 * equal to the cards still on the shelf.
 */
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { PUBLIC_SET_CATALOG_LIMIT } from "../lib/publicSetCatalog";
import { parseSetsListQuery } from "../services/publicSets";
import { membershipAfterDrop } from "../services/setRelease/manifestLiveCount";
import { membershipSha } from "../services/setRelease/publish";

describe("set list count", () => {
  it("hashes admin-release members once instead of once per card", () => {
    const src = readFileSync(new URL("../services/playableSetEligibility.ts", import.meta.url), "utf8");
    const admin = src.slice(src.indexOf("export function adminReleaseDealSql"), src.indexOf("export function eligiblePlayableCardCountSql"));
    const expansion = src.slice(src.indexOf("export function expansionReleaseDealSql"), src.indexOf("export function adminReleaseDealSql"));
    expect(admin).not.toContain("arm.set_id = ${setId}");
    expect(expansion).not.toContain("arm.set_id = ${setId}");
    expect(src).toContain("released_card.game_set_id = arm.set_id");
    expect(src).toContain("eligibleCountCache");
    const sets = readFileSync(new URL("../services/publicSets.ts", import.meta.url), "utf8");
    const list = sets.slice(sets.indexOf("async function loadIntegratedPublicSets"), sets.indexOf("export async function handlePublicSetsIndex"));
    expect(sets).toContain("publicListCache");
    expect(sets).toContain("publicListInflight");
    expect(sets).toContain("startPublicSetListWarmer");
    expect(parseSetsListQuery({}).limit).toBe(PUBLIC_SET_CATALOG_LIMIT);
    expect(list).toContain("playCountsBySetId");
    expect(list).not.toContain("userSetPlayCountSql");
    const donruss = readFileSync(new URL("../masking/donrussReadiness.ts", import.meta.url), "utf8");
    expect(donruss).toContain("DONRUSS_READY_TTL_MS");
    expect(donruss).toContain('process.env.VITEST === "true"');
    expect(donruss).toContain("refreshReadyDonrussCardIds");
    const covers = readFileSync(new URL("../services/setCovers.ts", import.meta.url), "utf8");
    const ready = covers.slice(covers.indexOf("async function readyCoverCardIds"), covers.indexOf("export interface CoverCandidate"));
    expect(ready).toContain("adminReleaseCoverIdsBySet");
    expect(ready).not.toContain("adminReleaseCoverIds(setId)");
  });

  it("drops a refused member from the manifest count and the cover list", () => {
    const members = ["card-a", "card-b", "card-c"];
    const next = membershipAfterDrop(members, ["card-b", "card-c"], ["card-b"]);
    expect(next.members).toEqual(["card-a", "card-c"]);
    expect(next.covers).toEqual(["card-c"]);
    expect(next.memberCount).toBe(2);
    expect(next.membershipSha).toBe(membershipSha(["card-a", "card-c"]));
    expect(next.membershipSha).not.toBe(membershipSha(members));
  });
});
