/**
 * A name-leak quarantine removes a published card from the active manifest.
 * Boot and the admin route re-read that card's baked JPEG with the current
 * detector. Only a clean pass comes back. A timeout, a missing file, or a
 * surname that is still outside the mask leaves the quarantine in place.
 */
import { existsSync, readFileSync } from "fs";
import path from "path";
import { and, eq, isNull } from "drizzle-orm";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { SET_COVER_SLOT_COUNT } from "@shared/setCoverUrl";
import { adminSetReleaseCards, adminSetReleaseManifests, adminSetReleaseMembers, playableCards } from "@shared/schema";
import { db } from "../../db";
import { MASKED_CARDS_DIR, readWarmMaskPlan } from "../../masking/maskPlanStore";
import { clearMaskFailureSidecar } from "../../masking/maskReadySidecar";
import { NAME_VISIBLE_OUTSIDE_MASK, verifyNameVisibleOutsideMask, writeNameVisibilityPassed } from "../../masking/nameOutsideMask";
import { invalidateEligibleCountCache } from "../playableSetEligibility";
import { invalidatePublicSetListCache, warmPublicSetList } from "../publicSets";
import { coverIdsForRelease, membershipSha } from "./publish";

export interface NameLeakCandidate {
  manifestId: string;
  setId: string;
  cardId: string;
  player: string;
}

export function nameLeakRestoreAction(verdict: { ok: boolean; skipped: boolean } | null): "restore" | "keep" {
  if (!verdict || verdict.skipped || !verdict.ok) return "keep";
  return "restore";
}

/**
 * Members gain the restored ids. Covers keep every card already on the shelf
 * and add a restored card only when the publish cover rule includes it and a
 * slot is open. member_count and the membership hash are recounted.
 */
export function manifestAfterNameLeakRestore(input: {
  memberIds: readonly string[];
  coverIds: readonly string[];
  restoredIds: readonly string[];
  passOrder: readonly string[];
  setId: string;
}): { members: string[]; covers: string[]; memberCount: number; membershipSha: string } {
  const restored = new Set(input.restoredIds);
  const members = [...new Set([...input.memberIds, ...input.restoredIds])];
  const live = new Set(members);
  const ordered = input.passOrder.filter((id) => live.has(id));
  const wanted = new Set(coverIdsForRelease(ordered, input.setId));
  const covers = input.coverIds.filter((id) => live.has(id));
  for (const id of input.restoredIds) {
    if (wanted.has(id) && !covers.includes(id) && covers.length < SET_COVER_SLOT_COUNT) covers.push(id);
  }
  return {
    members,
    covers,
    memberCount: members.length,
    membershipSha: membershipSha(members),
  };
}

export async function selectNameLeakRestores<T extends { cardId: string }>(
  cards: readonly T[],
  inspect: (card: T) => Promise<{ ok: boolean; skipped: boolean } | null>,
): Promise<{ restore: T[]; keep: T[] }> {
  const restore: T[] = [];
  const keep: T[] = [];
  for (const card of cards) {
    let verdict: { ok: boolean; skipped: boolean } | null = null;
    try {
      verdict = await inspect(card);
    } catch {
      verdict = null;
    }
    if (nameLeakRestoreAction(verdict) === "restore") restore.push(card);
    else keep.push(card);
  }
  return { restore, keep };
}

function maskedJpeg(cardId: string, dir: string): string | null {
  if (!cardId || cardId.includes("/") || cardId.includes("\\") || cardId.includes("..")) return null;
  for (const name of [
    `${cardId}_${CURRENT_MASK_VERSION}.jpg`,
    `${cardId}_${CURRENT_MASK_VERSION}_r90.jpg`,
    `${cardId}_${CURRENT_MASK_VERSION}_r180.jpg`,
    `${cardId}_${CURRENT_MASK_VERSION}_r270.jpg`,
  ]) {
    const file = path.join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}

export async function listNameLeakCandidates(): Promise<NameLeakCandidate[]> {
  const rows = await db.select({
    manifestId: adminSetReleaseManifests.id,
    setId: adminSetReleaseManifests.setId,
    cardId: playableCards.id,
    player: playableCards.player,
  }).from(adminSetReleaseManifests)
    .innerJoin(adminSetReleaseCards, and(
      eq(adminSetReleaseCards.jobId, adminSetReleaseManifests.jobId),
      eq(adminSetReleaseCards.status, "pass"),
    ))
    .innerJoin(playableCards, eq(playableCards.id, adminSetReleaseCards.cardId))
    .where(and(
      isNull(adminSetReleaseManifests.revokedAt),
      eq(playableCards.blockedReason, NAME_VISIBLE_OUTSIDE_MASK),
    ));
  const out: NameLeakCandidate[] = [];
  for (const row of rows) {
    if (!row.player) continue;
    const [member] = await db.select({ cardId: adminSetReleaseMembers.cardId }).from(adminSetReleaseMembers).where(and(
      eq(adminSetReleaseMembers.manifestId, row.manifestId),
      eq(adminSetReleaseMembers.cardId, row.cardId),
    )).limit(1);
    if (member) continue;
    out.push({ manifestId: row.manifestId, setId: row.setId, cardId: row.cardId, player: row.player });
  }
  return out;
}

async function inspectBakedCard(card: NameLeakCandidate): Promise<{ ok: boolean; skipped: boolean } | null> {
  const file = maskedJpeg(card.cardId, MASKED_CARDS_DIR);
  const plan = readWarmMaskPlan(card.cardId);
  if (!file || !plan || plan.regions.length === 0) return null;
  const buffer = readFileSync(file);
  return verifyNameVisibleOutsideMask({ buffer, playerName: card.player, regions: plan.regions });
}

async function applyNameLeakRestores(restored: NameLeakCandidate[]): Promise<void> {
  const byManifest = new Map<string, NameLeakCandidate[]>();
  for (const card of restored) {
    const list = byManifest.get(card.manifestId) ?? [];
    list.push(card);
    byManifest.set(card.manifestId, list);
  }
  for (const [manifestId, cards] of byManifest) {
    const setId = cards[0]!.setId;
    const restoredIds: string[] = [];
    for (const card of cards) {
      const updated = await db.update(playableCards).set({
        isPlayable: true,
        blockedReason: null,
        quarantineStatus: "OK",
        imageReviewStatus: "unreviewed",
        lastValidationReason: null,
        updatedAt: new Date(),
      }).where(and(eq(playableCards.id, card.cardId), eq(playableCards.blockedReason, NAME_VISIBLE_OUTSIDE_MASK))).returning({ id: playableCards.id });
      if (updated.length === 0) continue;
      clearMaskFailureSidecar(card.cardId);
      writeNameVisibilityPassed(card.cardId);
      await db.insert(adminSetReleaseMembers).values({
        manifestId,
        cardId: card.cardId,
        setId,
      }).onConflictDoNothing();
      restoredIds.push(card.cardId);
    }
    if (restoredIds.length === 0) continue;
    const members = await db.select({ cardId: adminSetReleaseMembers.cardId }).from(adminSetReleaseMembers).where(eq(adminSetReleaseMembers.manifestId, manifestId));
    const [manifest] = await db.select({
      jobId: adminSetReleaseManifests.jobId,
      coverCardIds: adminSetReleaseManifests.coverCardIds,
    }).from(adminSetReleaseManifests).where(eq(adminSetReleaseManifests.id, manifestId)).limit(1);
    const pass = manifest?.jobId
      ? await db.select({ cardId: adminSetReleaseCards.cardId }).from(adminSetReleaseCards).where(and(
        eq(adminSetReleaseCards.jobId, manifest.jobId),
        eq(adminSetReleaseCards.status, "pass"),
      ))
      : [];
    const next = manifestAfterNameLeakRestore({
      memberIds: members.map((row) => row.cardId),
      coverIds: Array.isArray(manifest?.coverCardIds) ? manifest.coverCardIds : [],
      restoredIds,
      passOrder: pass.map((row) => row.cardId).filter((id): id is string => Boolean(id)),
      setId,
    });
    await db.update(adminSetReleaseManifests).set({
      memberCount: next.memberCount,
      membershipSha: next.membershipSha,
      coverCardIds: next.covers,
    }).where(eq(adminSetReleaseManifests.id, manifestId));
    invalidateEligibleCountCache(setId);
  }
  if (restored.length > 0) {
    invalidatePublicSetListCache();
    warmPublicSetList();
  }
}

export async function restoreFalseNameLeaks(): Promise<{ checked: number; restored: string[]; kept: string[] }> {
  const candidates = await listNameLeakCandidates();
  const decision = await selectNameLeakRestores(candidates, inspectBakedCard);
  if (decision.restore.length > 0) await applyNameLeakRestores(decision.restore);
  const result = {
    checked: candidates.length,
    restored: decision.restore.map((card) => card.cardId),
    kept: decision.keep.map((card) => card.cardId),
  };
  console.log(`[MaskCheck] name-leak checked=${result.checked} restored=${result.restored.length} kept=${result.kept.length}`);
  return result;
}
