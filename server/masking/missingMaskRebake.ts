/**
 * Readiness drops a card when its current-version JPEG is gone. An approved
 * source must not stay dropped with no rebake. This queues a warm bake through
 * getMaskedImagePath (the same path explicit restore uses), capped per pass
 * and per minute so a full set cannot flood the bake slots.
 */
import { existsSync } from "fs";
import path from "path";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { MASK_LAYOUT_SET_IDS } from "./maskProfiles";
import { TOPPS_1988_SET_ID } from "./topps1988Geometry";

/** New warm rebakes one readiness pass may start. */
export const MISSING_MASK_REBAKE_PER_CALL = 4;
/** Shared cap across file-gated sets, so one set cannot take every slot. */
export const MISSING_MASK_REBAKE_PER_MINUTE = 8;
const WINDOW_MS = 60_000;
const CARD_COOLDOWN_MS = 15 * 60_000;
const ROTATIONS = ["", "_r90", "_r180", "_r270"] as const;

export interface ApprovedMaskSource {
  cardId: string;
  gameSetId: string;
  source: string;
}

const watchedSets = new Set<string>([
  MASK_LAYOUT_SET_IDS.donrussBaseball1987,
  TOPPS_1988_SET_ID,
]);

let sources: ApprovedMaskSource[] = [];
let sourcesForTests = false;
let refreshing = false;
let refreshedAt = 0;
let windowStarted = 0;
let windowCount = 0;
const nextAttemptAt = new Map<string, number>();

type Enqueue = (cardId: string) => void;

function defaultEnqueue(cardId: string): void {
  void import("./maskingService")
    .then(({ getMaskedImagePath }) => getMaskedImagePath(cardId, { priority: "warm" }))
    .catch((err) => {
      const name = err instanceof Error ? err.name : "error";
      console.error(`[MaskRebake] rebake failed card=${cardId.slice(0, 8)} ${name}`);
    });
}

let enqueue: Enqueue = defaultEnqueue;

export function watchApprovedMaskSet(setId: string): void {
  if (setId) watchedSets.add(setId);
}

/** Sets whose readiness counts a card only when its current mask file exists. */
export function fileGatedMaskSetIds(): readonly string[] {
  return [...watchedSets];
}

export function setApprovedMaskSourcesForTests(rows: ApprovedMaskSource[] | null): void {
  sourcesForTests = rows != null;
  sources = rows ? rows.map((row) => ({ ...row })) : [];
  resetMissingMaskRebakeWindow();
}

export function setMissingMaskEnqueueForTests(fn: Enqueue | null): void {
  enqueue = fn ?? defaultEnqueue;
}

export function resetMissingMaskRebakeForTests(): void {
  sourcesForTests = false;
  sources = [];
  enqueue = defaultEnqueue;
  refreshing = false;
  refreshedAt = 0;
  resetMissingMaskRebakeWindow();
}

function resetMissingMaskRebakeWindow(): void {
  windowStarted = 0;
  windowCount = 0;
  nextAttemptAt.clear();
}

function safeCardId(cardId: string): boolean {
  return Boolean(cardId)
    && cardId.length <= 100
    && !cardId.includes("/")
    && !cardId.includes("\\")
    && !cardId.includes("..")
    && !cardId.includes("\0");
}

/** True when no current-version JPEG exists and the card was not refused. */
export function currentMaskJpegMissing(cardId: string, dir: string): boolean {
  if (!safeCardId(cardId)) return false;
  if (existsSync(path.join(dir, `${cardId}_${CURRENT_MASK_VERSION}.fail`))) return false;
  return !ROTATIONS.some((rotation) => existsSync(path.join(dir, `${cardId}_${CURRENT_MASK_VERSION}${rotation}.jpg`)));
}

function rollWindow(now: number): void {
  if (now - windowStarted >= WINDOW_MS) {
    windowStarted = now;
    windowCount = 0;
  }
}

/**
 * Queue warm rebakes for approved sources whose current mask file is missing.
 * Already-queued cards and refused cards are skipped. Returns the ids started
 * on this call.
 */
export function scheduleMissingApprovedMaskRebakes(opts: {
  dir: string;
  accept: (row: ApprovedMaskSource) => boolean;
  now?: number;
}): string[] {
  kickApprovedRefresh();
  const now = opts.now ?? Date.now();
  rollWindow(now);
  const queued: string[] = [];
  for (const row of sources) {
    if (queued.length >= MISSING_MASK_REBAKE_PER_CALL) break;
    if (windowCount >= MISSING_MASK_REBAKE_PER_MINUTE) break;
    if (!opts.accept(row)) continue;
    if ((nextAttemptAt.get(row.cardId) ?? 0) > now) continue;
    if (!currentMaskJpegMissing(row.cardId, opts.dir)) continue;
    nextAttemptAt.set(row.cardId, now + CARD_COOLDOWN_MS);
    windowCount += 1;
    queued.push(row.cardId);
    enqueue(row.cardId);
  }
  if (queued.length) console.log(`[MaskRebake] queued=${queued.length} missing current masks`);
  return queued;
}

function kickApprovedRefresh(): void {
  if (sourcesForTests || process.env.VITEST) return;
  const now = Date.now();
  if (refreshing || now - refreshedAt < WINDOW_MS) return;
  refreshing = true;
  void refreshApprovedMaskSources()
    .catch((err) => {
      const name = err instanceof Error ? err.name : "error";
      console.error(`[MaskRebake] approved-source refresh failed ${name}`);
    })
    .finally(() => {
      refreshing = false;
      refreshedAt = Date.now();
    });
}

async function refreshApprovedMaskSources(): Promise<void> {
  const setIds = [...watchedSets];
  if (setIds.length === 0) return;
  const { pool } = await import("../db");
  if (typeof pool?.query !== "function") return;
  const result = await pool.query(
    `SELECT card_id, game_set_id, source
     FROM card_review_approvals
     WHERE source = 'qa' AND game_set_id = ANY($1::varchar[])`,
    [setIds],
  );
  if (sourcesForTests) return;
  const next: ApprovedMaskSource[] = [];
  for (const row of result.rows as Array<{ card_id?: string; game_set_id?: string; source?: string }>) {
    if (!row.card_id || !row.game_set_id || row.source !== "qa") continue;
    next.push({ cardId: row.card_id, gameSetId: row.game_set_id, source: row.source });
  }
  sources = next;
}
