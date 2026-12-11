import { maskSourceOverrideDigest } from "./maskSourceOverrides";
import { TOPPS_1988_SET_ID, TOPPS_1988_REVIEWED_SOURCES } from "./topps1988Geometry";
/**
 * Drop masked-image files and card_image_mask_cache rows whose card or game
 * set is gone. Boot logs one line. hardDeleteGameSet calls the card purge
 * for the rows it just removed.
 */
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  baseballCards,
  cardImageMaskCache,
  gameSets,
  maskBakeRefusals,
  playableCards,
} from "@shared/schema";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { db } from "../db";
import { MASKED_CARDS_DIR } from "./maskPlanStore";
import { MASK_DEAL_BLOCK_REASONS } from "./maskDealRefusal";
import { getMaskProfile, MASK_LAYOUT_SET_IDS } from "./maskProfiles";
import { maskReadySidecarDir } from "./maskReadySidecar";

const CHUNK = 400;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function cardIdFromMaskCacheFilename(name: string): string | null {
  if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return null;
  }
  const cut = name.indexOf("_v");
  if (cut <= 0) return null;
  return name.slice(0, cut);
}

function listMaskFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function uniqueDirs(dirs: string[]): string[] {
  return [...new Set(dirs.map((dir) => path.resolve(dir)))];
}

/** Card delete removes files in the sidecar dir and the masked-card dir. */
function deleteDirs(): string[] {
  return uniqueDirs([maskReadySidecarDir(), MASKED_CARDS_DIR]);
}

function safeCardId(cardId: string): boolean {
  return Boolean(cardId)
    && cardId.length <= 100
    && !cardId.includes("/")
    && !cardId.includes("\\")
    && !cardId.includes("..")
    && !cardId.includes("\0");
}

/** Delete every cached file and cache row for these card ids. Returns how many ids had something removed. */
export async function purgeMaskCacheForCards(cardIds: Iterable<string>, dirs = deleteDirs()): Promise<number> {
  const ids = [...new Set([...cardIds].filter(safeCardId))];
  if (ids.length === 0) return 0;
  const removed = new Set<string>();
  for (const dir of dirs) {
    const names = listMaskFiles(dir);
    for (const cardId of ids) {
      const prefix = `${cardId}_`;
      for (const name of names) {
        if (!name.startsWith(prefix)) continue;
        try {
          unlinkSync(path.join(dir, name));
          removed.add(cardId);
        } catch {
          // already gone
        }
      }
    }
  }
  for (const slice of chunks(ids, CHUNK)) {
    const rows = await db
      .delete(cardImageMaskCache)
      .where(inArray(cardImageMaskCache.cardId, slice))
      .returning({ cardId: cardImageMaskCache.cardId });
    for (const row of rows) removed.add(row.cardId);
  }
  return removed.size;
}

async function liveCardIds(ids: string[]): Promise<Set<string>> {
  const live = new Set<string>();
  for (const slice of chunks(ids, CHUNK)) {
    const playable = await db
      .select({ id: playableCards.id })
      .from(playableCards)
      .innerJoin(gameSets, eq(gameSets.id, playableCards.gameSetId))
      .where(inArray(playableCards.id, slice));
    for (const row of playable) live.add(row.id);
    const baseball = await db
      .select({ id: baseballCards.id })
      .from(baseballCards)
      .where(inArray(baseballCards.id, slice));
    for (const row of baseball) live.add(row.id);
  }
  return live;
}

async function missingSetIds(ids: string[]): Promise<Set<string>> {
  const missing = new Set(ids.filter(Boolean));
  for (const slice of chunks([...missing], CHUNK)) {
    if (slice.length === 0) continue;
    const rows = await db
      .select({ id: gameSets.id })
      .from(gameSets)
      .where(inArray(gameSets.id, slice));
    for (const row of rows) missing.delete(row.id);
  }
  return missing;
}

/**
 * Cards with no row, or a row whose game set is gone.
 * Sets are the missing game_set ids we could attribute, including from a
 * refusal row for a purged card.
 */
export async function purgeOrphanedMaskCache(): Promise<{ orphans: number; sets: string[] }> {
  const dirs = uniqueDirs([maskReadySidecarDir()]);
  const candidates = new Set<string>();
  for (const dir of dirs) {
    for (const name of listMaskFiles(dir)) {
      const cardId = cardIdFromMaskCacheFilename(name);
      if (cardId) candidates.add(cardId);
    }
  }
  const cacheRows = await db
    .select({ cardId: cardImageMaskCache.cardId })
    .from(cardImageMaskCache);
  for (const row of cacheRows) candidates.add(row.cardId);

  const sets = new Set<string>();
  const dangling = await db
    .select({ id: playableCards.id, gameSetId: playableCards.gameSetId })
    .from(playableCards)
    .leftJoin(gameSets, eq(gameSets.id, playableCards.gameSetId))
    .where(isNull(gameSets.id));
  for (const row of dangling) {
    candidates.add(row.id);
    if (row.gameSetId) sets.add(row.gameSetId);
  }

  const live = candidates.size === 0 ? new Set<string>() : await liveCardIds([...candidates]);
  const orphans = [...candidates].filter((id) => !live.has(id));

  if (orphans.length > 0) {
    const refusalSetIds: string[] = [];
    for (const slice of chunks(orphans, CHUNK)) {
      const rows = await db
        .select({ gameSetId: maskBakeRefusals.gameSetId })
        .from(maskBakeRefusals)
        .where(inArray(maskBakeRefusals.cardId, slice));
      for (const row of rows) {
        if (row.gameSetId) refusalSetIds.push(row.gameSetId);
      }
    }
    for (const id of await missingSetIds(refusalSetIds)) sets.add(id);
    await purgeMaskCacheForCards(orphans, dirs);
  }

  return { orphans: orphans.length, sets: [...sets].sort((a, b) => a.localeCompare(b)) };
}

/** One boot line. sets is the first 8 characters of each missing set id. */
export async function logMaskCachePurge(): Promise<{ orphans: number; sets: string[] }> {
  const result = await purgeOrphanedMaskCache();
  const list = result.sets.map((id) => id.slice(0, 8)).join(",");
  console.log(`[MaskCachePurge] orphans=${result.orphans} sets=${list}`);
  return result;
}

/**
 * Sets whose cached bakes are dropped once when their registered profile is
 * new or changes. A marker in the masked-card dir records the profile that the
 * remaining bakes were made with, so later boots do not re-bake the set.
 */
export const PROFILE_REBUILD_SET_IDS: readonly string[] = [MASK_LAYOUT_SET_IDS.donrussBaseball1987, MASK_LAYOUT_SET_IDS.toppsBaseball1988, MASK_LAYOUT_SET_IDS.upperDeckBasketball1995, MASK_LAYOUT_SET_IDS.toppsBaseball1986, MASK_LAYOUT_SET_IDS.chroniclesFootball2022, MASK_LAYOUT_SET_IDS.chromeBasketball2024];

function profileRebuildMarker(dir: string, setId: string): string {
  return path.join(dir, `.profile-rebuild-${setId}.json`);
}

/** Bumped when the Chronicles and Chrome cover bands change, so boot drops the previous bakes. */
export const COVER_BAND_REVISION = 2;

const COVER_BAND_SET_IDS = new Set<string>([
  MASK_LAYOUT_SET_IDS.chroniclesFootball2022,
  MASK_LAYOUT_SET_IDS.chromeBasketball2024,
]);

export function profileRebuildSignature(setId: string): string {
  const profile = getMaskProfile(null, setId);
  return JSON.stringify({ profile: profile.id, regions: profile.regions, version: CURRENT_MASK_VERSION, fixedBandRevision: 1, ...(COVER_BAND_SET_IDS.has(setId) ? { coverBandRevision: COVER_BAND_REVISION } : {}), ...(setId === TOPPS_1988_SET_ID ? { reviewedSources: TOPPS_1988_REVIEWED_SOURCES } : {}), ...(setId === MASK_LAYOUT_SET_IDS.upperDeckBasketball1995 ? { baseSourceSize: getMaskProfile(null, setId).baseSourceSize, rotatedOcr: 1 } : {}), ...(setId === MASK_LAYOUT_SET_IDS.toppsBaseball1986 ? { sourceAspectGate: getMaskProfile(null, setId).sourceAspectGate, rotatedOcr: 1 } : {}), ...(maskSourceOverrideDigest(setId) ? { sourceOverrides: maskSourceOverrideDigest(setId) } : {}) });
}

/**
 * Chronicles and Chrome are cleared, so the held-set reopen does not touch them.
 * A short cover band refused names on those sets. The next profile rebuild puts
 * those rows back so boot can bake the taller bar.
 */
export async function reopenCoverBandRefusals(setId: string): Promise<number> {
  if (!COVER_BAND_SET_IDS.has(setId)) return 0;
  const rows = await db
    .update(playableCards)
    .set({
      isPlayable: true,
      blockedReason: null,
      quarantineStatus: "OK",
      imageReviewStatus: "unreviewed",
      lastValidationReason: null,
      updatedAt: new Date(),
    })
    .where(and(
      eq(playableCards.gameSetId, setId),
      inArray(playableCards.blockedReason, [...MASK_DEAL_BLOCK_REASONS]),
    ))
    .returning({ id: playableCards.id });
  return rows.length;
}

/** One boot line per rebuilt set. Returns the set ids that were rebuilt. */
export async function rebuildMaskCacheOnProfileChange(
  dir = MASKED_CARDS_DIR,
  setIds: readonly string[] = PROFILE_REBUILD_SET_IDS,
  purgeDirs = deleteDirs(),
): Promise<string[]> {
  const rebuilt: string[] = [];
  for (const setId of setIds) {
    const signature = profileRebuildSignature(setId);
    const marker = profileRebuildMarker(dir, setId);
    let previous = "";
    try {
      previous = readFileSync(marker, "utf8").trim();
    } catch {
      previous = "";
    }
    if (previous === signature) continue;
    const rows = await db
      .select({ id: playableCards.id })
      .from(playableCards)
      .where(eq(playableCards.gameSetId, setId));
    const purged = await purgeMaskCacheForCards(rows.map((row) => row.id), purgeDirs);
    const reopened = (await reopenHeldMaskRefusals(setId)) + (await reopenCoverBandRefusals(setId));
    mkdirSync(dir, { recursive: true });
    writeFileSync(marker, `${signature}\n`);
    rebuilt.push(setId);
    console.log(`[MaskProfile] rebuild set=${setId.slice(0, 8)} profile=${getMaskProfile(null, setId).id} cards=${rows.length} purged=${purged} reopened=${reopened}`);
  }
  return rebuilt;
}

/**
 * A held (not CLEARED_SET_IDS) set whose profile changed: rows the old bake
 * refused as mask_name_uncovered, with no review approval, go back to the
 * unrefused held pool so the explicit prepare re-bakes them under the new
 * profile. The set stays hidden and the card review guard still holds every
 * row; a re-bake that still leaks refuses the card again. Cleared sets are
 * never touched.
 */
export async function reopenHeldMaskRefusals(setId: string): Promise<number> {
  const { CLEARED_SET_IDS } = await import("../config/heldSets");
  if ((CLEARED_SET_IDS as readonly string[]).includes(setId)) return 0;
  const { sql, and } = await import("drizzle-orm");
  const { clearMaskFailureSidecar } = await import("./maskReadySidecar");
  const rows = await db
    .update(playableCards)
    .set({ isPlayable: true, blockedReason: null, quarantineStatus: "OK", updatedAt: new Date() })
    .where(and(
      eq(playableCards.gameSetId, setId),
      eq(playableCards.blockedReason, "mask_name_uncovered"),
      sql`NOT EXISTS (SELECT 1 FROM card_review_approvals cra WHERE cra.card_id = ${playableCards.id})`,
    ))
    .returning({ id: playableCards.id });
  for (const row of rows) clearMaskFailureSidecar(row.id);
  return rows.length;
}
