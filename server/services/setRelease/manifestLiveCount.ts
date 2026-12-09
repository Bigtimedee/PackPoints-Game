/**
 * A name-leak quarantine keeps the card off the shelf. The active manifest
 * has to drop that member too, or /api/sets shows fewer cards than the
 * publish recorded.
 */
import { createHash } from "crypto";
import { inArray, sql } from "drizzle-orm";
import { adminSetReleaseManifests, adminSetReleaseMembers } from "@shared/schema";
import { db } from "../../db";
import { MASK_DEAL_BLOCK_REASONS } from "../../masking/maskDealRefusal";

export function membershipAfterDrop(
  memberIds: readonly string[],
  coverIds: readonly string[],
  droppedIds: readonly string[],
): { members: string[]; covers: string[]; memberCount: number; membershipSha: string } {
  const drop = new Set(droppedIds);
  const members = memberIds.filter((id) => !drop.has(id));
  const covers = coverIds.filter((id) => !drop.has(id));
  return {
    members,
    covers,
    memberCount: members.length,
    membershipSha: createHash("sha256").update([...members].sort().join("\n")).digest("hex"),
  };
}

/**
 * Remove active-manifest members that a mask refusal has already made
 * unplayable. Rewrites that manifest's count, hash, and cover list.
 * Returns the number of member rows removed.
 */
export async function removeRefusedManifestMembers(onlyCardIds?: readonly string[]): Promise<number> {
  const reasons = sql.join(MASK_DEAL_BLOCK_REASONS.map((reason) => sql`${reason}`), sql`, `);
  const only = onlyCardIds && onlyCardIds.length > 0
    ? sql`AND arm.card_id IN (${sql.join(onlyCardIds.map((id) => sql`${id}`), sql`, `)})`
    : sql``;
  const deleted = await db.execute(sql`
    DELETE FROM admin_set_release_members arm
    USING playable_cards c, admin_set_release_manifests m
    WHERE arm.card_id = c.id
      AND arm.manifest_id = m.id
      AND m.revoked_at IS NULL
      AND c.is_playable = false
      AND c.blocked_reason IN (${reasons})
      ${only}
    RETURNING arm.manifest_id, arm.card_id
  `);
  const removed = ((deleted as { rows?: Array<{ manifest_id?: string; card_id?: string }> }).rows ?? [])
    .filter((row) => typeof row.manifest_id === "string" && typeof row.card_id === "string") as Array<{ manifest_id: string; card_id: string }>;
  const manifestIds = [...new Set(removed.map((row) => row.manifest_id))];
  if (manifestIds.length === 0) return 0;
  const droppedByManifest = new Map<string, string[]>();
  for (const row of removed) {
    const list = droppedByManifest.get(row.manifest_id) ?? [];
    list.push(row.card_id);
    droppedByManifest.set(row.manifest_id, list);
  }
  const members = await db.select({
    manifestId: adminSetReleaseMembers.manifestId,
    cardId: adminSetReleaseMembers.cardId,
  }).from(adminSetReleaseMembers).where(inArray(adminSetReleaseMembers.manifestId, manifestIds));
  const manifests = await db.select({
    id: adminSetReleaseManifests.id,
    setId: adminSetReleaseManifests.setId,
    coverCardIds: adminSetReleaseManifests.coverCardIds,
  }).from(adminSetReleaseManifests).where(inArray(adminSetReleaseManifests.id, manifestIds));
  const byManifest = new Map<string, string[]>();
  for (const row of members) {
    const list = byManifest.get(row.manifestId) ?? [];
    list.push(row.cardId);
    byManifest.set(row.manifestId, list);
  }
  const { invalidateEligibleCountCache } = await import("../playableSetEligibility");
  const { invalidatePublicSetListCache, warmPublicSetList } = await import("../publicSets");
  for (const manifest of manifests) {
    const next = membershipAfterDrop(
      byManifest.get(manifest.id) ?? [],
      Array.isArray(manifest.coverCardIds) ? manifest.coverCardIds : [],
      droppedByManifest.get(manifest.id) ?? [],
    );
    await db.update(adminSetReleaseManifests).set({
      memberCount: next.memberCount,
      membershipSha: next.membershipSha,
      coverCardIds: next.covers,
    }).where(sql`${adminSetReleaseManifests.id} = ${manifest.id}`);
    invalidateEligibleCountCache(manifest.setId);
  }
  invalidatePublicSetListCache();
  warmPublicSetList();
  return removed.length;
}
