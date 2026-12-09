/**
 * Deal and public-mask gate for a two-click release.
 * Sets with no manifest keep their previous rules.
 * 1991 Upper Deck never clears a hold from this table.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { adminSetReleaseCards, adminSetReleaseManifests, adminSetReleaseMembers } from "@shared/schema";
import { db } from "../../db";
import { isDaily5ExpansionExcluded } from "../baseballExpansion/registry";

export async function activeAdminReleaseSetIds(): Promise<string[]> {
  try {
    const rows = await db.select({ setId: adminSetReleaseManifests.setId }).from(adminSetReleaseManifests).where(isNull(adminSetReleaseManifests.revokedAt));
    return rows.map((row) => row.setId).filter((id) => !isDaily5ExpansionExcluded(id));
  } catch {
    return [];
  }
}

export async function adminReleaseClearsHold(setId: string): Promise<boolean> {
  if (isDaily5ExpansionExcluded(setId)) return false;
  try {
    const [row] = await db.select({ id: adminSetReleaseManifests.id }).from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).limit(1);
    return Boolean(row);
  } catch {
    return false;
  }
}

function coverIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string" && id.length > 0);
}

/** One read for the whole shelf. A set with no active manifest is absent. */
export async function adminReleaseCoverIdsBySet(setIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (setIds.length === 0) return out;
  try {
    const rows = await db.select({
      setId: adminSetReleaseManifests.setId,
      coverCardIds: adminSetReleaseManifests.coverCardIds,
    }).from(adminSetReleaseManifests).where(and(
      inArray(adminSetReleaseManifests.setId, setIds),
      isNull(adminSetReleaseManifests.revokedAt),
    ));
    for (const row of rows) {
      const ids = coverIdList(row.coverCardIds);
      if (ids.length > 0) out.set(row.setId, ids);
    }
  } catch {
    return out;
  }
  return out;
}

export async function adminReleaseCoverIds(setId: string): Promise<string[] | null> {
  try {
    const [row] = await db.select({ coverCardIds: adminSetReleaseManifests.coverCardIds }).from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).limit(1);
    if (!row) return null;
    const ids = coverIdList(row.coverCardIds);
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

/** True when this card must 404 on the public mask route. */
export async function adminReleaseHidesCard(cardId: string, setId: string | null): Promise<boolean> {
  if (!setId) return false;
  try {
    const [manifest] = await db.select({ id: adminSetReleaseManifests.id }).from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).limit(1);
    let member = false;
    if (manifest) {
      const [row] = await db.select({ cardId: adminSetReleaseMembers.cardId }).from(adminSetReleaseMembers).where(and(
        eq(adminSetReleaseMembers.manifestId, manifest.id),
        eq(adminSetReleaseMembers.cardId, cardId),
      )).limit(1);
      member = Boolean(row);
      if (!member) return true;
    }
    const [card] = await db.select({
      status: adminSetReleaseCards.status,
      insertedByJob: adminSetReleaseCards.insertedByJob,
    }).from(adminSetReleaseCards).where(eq(adminSetReleaseCards.cardId, cardId)).orderBy(desc(adminSetReleaseCards.updatedAt)).limit(1);
    if (!card) return false;
    if (card.status === "held") return true;
    if (card.insertedByJob && !member) return true;
    return false;
  } catch {
    return false;
  }
}
