/**
 * Volume janitor for the Railway share/mask volume (/app/data/masked-cards, 5 GB).
 *
 * 2026-10-30 P0: the volume hit 100% and every mask bake and score card write
 * failed with ENOSPC. Disk here is a cache for regenerable files; this module
 * bounds it.
 *
 * At HIGH_WATER_PCT the first pressure valve is backup retention: when at
 * least three non-empty archives exist, keep the newest pre-push dump and the
 * newest three daily dumps. A configured backup bucket uploads first and then
 * leaves one of each on the volume. Masks are touched only after that.
 *
 * Evictable after backups, in order:
 *   1. Masked JPEG bakes from an older mask version (`<id>_vX[_rN].jpg`, X != current).
 *   2. Share PNGs under generated/share/<YYYY-MM-DD>/ older than SHARE_KEEP_DAYS
 *      (score cards re-render on demand at the same URL).
 *   3. Orphan current-version bakes: the card is not in a public set, a released
 *      manifest, a file-gated readiness set, a pinned cover, or the Daily 5 window.
 * Never evicted: current-version masks those readiness queries depend on
 * (public sets, released manifests, file-gated sets, covers, Daily 5). If nothing
 * safe is left, log a warning and stop. Also kept: mask plans, sidecars,
 * state files, lifecycle sources, generated/share/play-sets, the daily floor.
 */
import { promises as fsp } from "fs";
import path from "path";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { compressPlainSqlBackups, isBackupArchiveName } from "../services/backupArchive";
import { selectPressureBackupsToPrune } from "../services/dbBackupService";
import { registerBackgroundTimer } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";

export const VOLUME_ROOT = "/app/data/masked-cards";
export const HIGH_WATER_PCT = 80;
export const TARGET_PCT = 70;
export const PAUSE_PCT = 92;
export const SHARE_KEEP_DAYS = 2;
const PERIOD_MS = 15 * 60 * 1000;
const EMERGENCY_MIN_GAP_MS = 60 * 1000;

export interface VolumeUsage { totalBytes: number; usedBytes: number; freeBytes: number; usedPct: number }

export async function statVolume(root = VOLUME_ROOT): Promise<VolumeUsage> {
  const s = await fsp.statfs(root);
  const totalBytes = s.blocks * s.bsize;
  const freeBytes = s.bavail * s.bsize;
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return { totalBytes, usedBytes, freeBytes, usedPct: totalBytes ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0 };
}

const BAKE_RE = /^(.+)_(v[\d.]+)(?:_r(?:90|180|270))?\.jpg$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type EvictTier = "stale_mask_version" | "old_share_png" | "current_mask_lru";
export interface Candidate { file: string; bytes: number; mtimeMs: number; tier: EvictTier }

/** Classify a top-level file in the volume root. Exported for tests and the QA report. */
export function classifyRootFile(name: string): "mask_bake_current" | "mask_bake_stale" | "other" {
  const m = BAKE_RE.exec(name);
  if (!m) return "other";
  return m[2] === CURRENT_MASK_VERSION ? "mask_bake_current" : "mask_bake_stale";
}

export async function listCandidates(opts: {
  root?: string;
  protectedCardIds?: ReadonlySet<string>;
  /** False when the live-set list could not be loaded. Current masks stay. */
  allowOrphanCurrentMasks?: boolean;
  now?: number;
}): Promise<Candidate[]> {
  const root = opts.root ?? VOLUME_ROOT;
  const now = opts.now ?? Date.now();
  const prot = opts.protectedCardIds ?? new Set<string>();
  const allowOrphans = opts.allowOrphanCurrentMasks !== false;
  const stale: Candidate[] = [];
  const current: Candidate[] = [];
  const share: Candidate[] = [];

  let entries: import("fs").Dirent[] = [];
  try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { return []; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const m = BAKE_RE.exec(e.name);
    if (!m) continue;
    const full = path.join(root, e.name);
    let st;
    try { st = await fsp.stat(full); } catch { continue; }
    if (m[2] !== CURRENT_MASK_VERSION) {
      stale.push({ file: full, bytes: st.size, mtimeMs: st.mtimeMs, tier: "stale_mask_version" });
    } else if (allowOrphans && !prot.has(m[1])) {
      current.push({ file: full, bytes: st.size, mtimeMs: st.mtimeMs, tier: "current_mask_lru" });
    }
  }

  const shareRoot = path.join(root, "generated", "share");
  const cutoff = new Date(now - SHARE_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  let days: import("fs").Dirent[] = [];
  try { days = await fsp.readdir(shareRoot, { withFileTypes: true }); } catch { days = []; }
  for (const d of days) {
    if (!d.isDirectory() || !DAY_RE.test(d.name) || d.name >= cutoff) continue;
    const dir = path.join(shareRoot, d.name);
    let files: string[] = [];
    try { files = await fsp.readdir(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".png")) continue;
      try {
        const st = await fsp.stat(path.join(dir, f));
        if (st.isFile()) share.push({ file: path.join(dir, f), bytes: st.size, mtimeMs: st.mtimeMs, tier: "old_share_png" });
      } catch { /* gone */ }
    }
  }

  stale.sort((a, b) => a.mtimeMs - b.mtimeMs);
  share.sort((a, b) => a.mtimeMs - b.mtimeMs);
  current.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return [...stale, ...share, ...current];
}

export interface EvictResult {
  before: VolumeUsage;
  after: VolumeUsage;
  freedBytes: number;
  deleted: Record<EvictTier, number>;
  prunedBackups: string[];
}

interface BackupFile { name: string; mtime: string; bytes: number; file: string }

/** Oldest pressure-valve dumps under root/.db-backups. Does not touch masks. */
export async function prunePressureBackups(opts: {
  root?: string;
  unlink?: (file: string) => Promise<void>;
}): Promise<{ names: string[]; bytes: number }> {
  const root = opts.root ?? VOLUME_ROOT;
  const unlink = opts.unlink ?? ((file: string) => fsp.unlink(file));
  const dir = path.join(root, ".db-backups");
  try { await compressPlainSqlBackups(dir); } catch { /* plain SQL stays until the next pass */ }
  try {
    const { backupBucketConfig, offloadBackupFile } = await import("../services/backupOffload");
    if (backupBucketConfig()) {
      const names = await fsp.readdir(dir);
      const ranked: { file: string; mtime: number }[] = [];
      for (const name of names) {
        if (!isBackupArchiveName(name)) continue;
        try {
          const st = await fsp.stat(path.join(dir, name));
          if (st.isFile() && st.size > 0) ranked.push({ file: path.join(dir, name), mtime: st.mtimeMs });
        } catch { /* gone */ }
      }
      ranked.sort((a, b) => b.mtime - a.mtime);
      if (ranked[0]) await offloadBackupFile(ranked[0].file, dir);
    }
  } catch (err) {
    console.error("[VolumeJanitor] backup offload failed:", err instanceof Error ? err.message : err);
  }
  let names: string[] = [];
  try { names = await fsp.readdir(dir); } catch { return { names: [], bytes: 0 }; }
  const backups: BackupFile[] = [];
  for (const name of names) {
    if (!isBackupArchiveName(name)) continue;
    const file = path.join(dir, name);
    try {
      const st = await fsp.stat(file);
      if (!st.isFile()) continue;
      backups.push({ name, mtime: st.mtime.toISOString(), bytes: st.size, file });
    } catch { /* gone */ }
  }
  const victims = new Set(selectPressureBackupsToPrune(backups));
  const ordered = backups.filter((backup) => victims.has(backup.name)).sort((a, b) => a.mtime.localeCompare(b.mtime));
  const removed: string[] = [];
  let bytes = 0;
  for (const backup of ordered) {
    try {
      await unlink(backup.file);
      removed.push(backup.name);
      bytes += backup.bytes;
    } catch { /* raced or already gone */ }
  }
  if (removed.length) {
    console.log(`[VolumeJanitor] pruned ${removed.length} backup dump(s) before masks`);
  }
  return { names: removed, bytes };
}

/**
 * Free space until used <= targetPct. At or above the high-water mark, backup
 * dumps are pruned before any mask. Live current-version masks are never deleted.
 */
export async function evictToTarget(opts: {
  root?: string;
  targetPct?: number;
  protectedCardIds?: ReadonlySet<string>;
  allowOrphanCurrentMasks?: boolean;
  now?: number;
  usage?: () => Promise<VolumeUsage>;
  unlink?: (file: string) => Promise<void>;
}): Promise<EvictResult> {
  const usage = opts.usage ?? (() => statVolume(opts.root));
  const unlink = opts.unlink ?? ((f: string) => fsp.unlink(f));
  const target = opts.targetPct ?? TARGET_PCT;
  const before = await usage();
  const deleted: Record<EvictTier, number> = { stale_mask_version: 0, old_share_png: 0, current_mask_lru: 0 };
  let backupFreed = 0;
  let maskFreed = 0;
  let prunedBackups: string[] = [];
  let snap = before;
  if (before.usedPct >= HIGH_WATER_PCT) {
    try {
      const folders = await summarizeVolumeFolders(opts.root ?? VOLUME_ROOT);
      console.log(formatVolumeBreakdown(before.usedPct, folders));
    } catch (err) {
      console.error("[VolumeJanitor] breakdown failed:", err instanceof Error ? err.message : err);
    }
    const pruned = await prunePressureBackups({ root: opts.root, unlink });
    prunedBackups = pruned.names;
    backupFreed += pruned.bytes;
    if (pruned.names.length) snap = await usage();
  }
  const need = snap.usedBytes - (target / 100) * snap.totalBytes;
  if (need > 0) {
    const candidates = await listCandidates(opts);
    for (const c of candidates) {
      if (maskFreed >= need) break;
      try {
        await unlink(c.file);
        maskFreed += c.bytes;
        deleted[c.tier] += 1;
      } catch { /* raced or already gone */ }
    }
  }
  const after = await usage();
  if (need > 0 && maskFreed < need) {
    console.warn(`[VolumeJanitor] still ${after.usedPct}% used after backup prune and safe eviction; refusing to delete live current-version masks`);
  }
  return { before, after, freedBytes: backupFreed + maskFreed, deleted, prunedBackups };
}

const BREAKDOWN_KEYS = [".db-backups", "live_masks", ".lifecycle-source", "generated/share", "other"] as const;

async function addTreeBytes(dir: string, into: { bytes: number }): Promise<void> {
  let ents: import("fs").Dirent[] = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of ents) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await addTreeBytes(full, into);
    else if (entry.isFile()) {
      try { into.bytes += (await fsp.stat(full)).size; } catch { /* gone */ }
    }
  }
}

/** Exact bytes for the folders that fill the masked-card volume. */
export async function summarizeVolumeFolders(root = VOLUME_ROOT): Promise<Record<string, number>> {
  const totals: Record<string, number> = {
    ".db-backups": 0,
    live_masks: 0,
    ".lifecycle-source": 0,
    "generated/share": 0,
    other: 0,
  };
  let ents: import("fs").Dirent[] = [];
  try { ents = await fsp.readdir(root, { withFileTypes: true }); } catch { return totals; }
  for (const entry of ents) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const bucket = { bytes: 0 };
      await addTreeBytes(full, bucket);
      if (entry.name === ".db-backups" || entry.name === ".lifecycle-source") totals[entry.name] += bucket.bytes;
      else if (entry.name === "generated") {
        const share = { bytes: 0 };
        await addTreeBytes(path.join(full, "share"), share);
        totals["generated/share"] += share.bytes;
        totals.other += Math.max(0, bucket.bytes - share.bytes);
      } else totals.other += bucket.bytes;
      continue;
    }
    if (!entry.isFile()) continue;
    let size = 0;
    try { size = (await fsp.stat(full)).size; } catch { continue; }
    if (classifyRootFile(entry.name) === "mask_bake_current") totals.live_masks += size;
    else totals.other += size;
  }
  return totals;
}

export function formatVolumeBreakdown(usedPct: number, bytes: Record<string, number>): string {
  const mb = (key: string) => {
    const value = Math.round(((bytes[key] ?? 0) / (1024 * 1024)) * 10) / 10;
    return `${key}=${value.toFixed(1)}MB`;
  };
  return `[VolumeJanitor] volume_breakdown usedPct=${usedPct} ${BREAKDOWN_KEYS.map(mb).join(" ")}`;
}

/** Bytes per top-level entry, root files bucketed by kind. For the QA route. */
export async function volumeBreakdown(root = VOLUME_ROOT): Promise<Record<string, { bytes: number; files: number }>> {
  const out: Record<string, { bytes: number; files: number }> = {};
  const add = (k: string, b: number) => { const r = (out[k] ??= { bytes: 0, files: 0 }); r.bytes += b; r.files += 1; };
  async function walk(dir: string, key: string): Promise<void> {
    let ents: import("fs").Dirent[] = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, key);
      else if (e.isFile()) { try { add(key, (await fsp.stat(full)).size); } catch { /* gone */ } }
    }
  }
  let ents: import("fs").Dirent[] = [];
  try { ents = await fsp.readdir(root, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) { await walk(full, `${e.name}/`); continue; }
    if (!e.isFile()) continue;
    let key = classifyRootFile(e.name) as string;
    if (key === "other") {
      const ext = path.extname(e.name) || e.name;
      key = `root:${ext.replace(/^\./, "")}`;
    }
    try { add(key, (await fsp.stat(full)).size); } catch { /* gone */ }
  }
  return out;
}

// ---- runtime wiring -------------------------------------------------------

let writesPaused = false;
let running: Promise<EvictResult | null> | null = null;
let lastEmergencyAt = 0;
let lastResult: (EvictResult & { at: string; reason: string }) | null = null;
let enospcCount = 0;
let lastEnospcAt: string | null = null;

/** Warmup and other background bakers check this before writing. */
export function volumeWritesPaused(): boolean { return writesPaused; }
export function janitorStatus() { return { writesPaused, enospcCount, lastEnospcAt, lastRun: lastResult }; }
export function resetJanitorForTests(): void {
  writesPaused = false;
  running = null;
  lastEmergencyAt = 0;
  lastResult = null;
  enospcCount = 0;
  lastEnospcAt = null;
  orphanCurrentMasksAllowed = true;
}

export function isEnospc(err: unknown): boolean {
  const e = err as NodeJS.ErrnoException | undefined;
  return !!e && (e.code === "ENOSPC" || e.code === "EDQUOT" || /ENOSPC|no space left/i.test(String(e.message ?? "")));
}

let orphanCurrentMasksAllowed = true;

/**
 * Card ids whose current-version mask a live readiness query can depend on:
 * every card in a public integrated set, every card in a file-gated readiness
 * set, and every card on an active release manifest. Throws if that list
 * cannot be loaded.
 */
async function addPublicAndReleasedCardIds(ids: Set<string>): Promise<void> {
  const { pool } = await import("../db");
  const { ensureHeldSets, currentHeldSetIds } = await import("../config/heldSets");
  const { fileGatedMaskSetIds } = await import("../masking/missingMaskRebake");
  await ensureHeldSets();
  const held = new Set(currentHeldSetIds().map((id) => id.toLowerCase()));
  const sets = await pool.query(
    `SELECT id FROM game_sets WHERE is_active = true AND is_user_created = false`,
  );
  const publicIds: string[] = [];
  for (const row of sets.rows as Array<{ id: string }>) {
    if (row.id && !held.has(row.id.toLowerCase())) publicIds.push(row.id);
  }
  const protectedSetIds = [...new Set([...publicIds, ...fileGatedMaskSetIds()])];
  if (protectedSetIds.length) {
    const cards = await pool.query(
      `SELECT id FROM playable_cards WHERE game_set_id = ANY($1::varchar[])`,
      [protectedSetIds],
    );
    for (const row of cards.rows as Array<{ id: string }>) if (row.id) ids.add(row.id);
  }
  const released = await pool.query(
    `SELECT dm.playable_card_id AS id
     FROM expansion_release_members rm
     INNER JOIN expansion_release_manifests mf ON mf.id = rm.manifest_id AND mf.revoked_at IS NULL
     INNER JOIN discovery_cohort_members dm ON dm.member_key = rm.member_key
     WHERE dm.playable_card_id IS NOT NULL`,
  );
  for (const row of released.rows as Array<{ id: string }>) if (row.id) ids.add(row.id);
}

async function defaultProtectedIds(): Promise<Set<string>> {
  orphanCurrentMasksAllowed = true;
  const ids = new Set<string>();
  try {
    const { PINNED_SET_COVERS } = await import("../config/pinnedCovers");
    for (const list of Object.values(PINNED_SET_COVERS)) {
      for (const id of [...list.picks, ...list.alternates]) if (id) ids.add(String(id).trim());
    }
  } catch { /* config missing */ }
  try {
    const { pool } = await import("../db");
    const r = await pool.query(
      `SELECT c.card_id FROM daily_challenge_cards c
       JOIN daily_challenges d ON d.id = c.daily_challenge_id
       WHERE d.ends_at > NOW() - INTERVAL '3 days'`,
    );
    for (const row of r.rows as Array<{ card_id: string }>) ids.add(row.card_id);
  } catch { /* db not ready: pinned only */ }
  try {
    await addPublicAndReleasedCardIds(ids);
  } catch (err) {
    orphanCurrentMasksAllowed = false;
    const raw = err instanceof Error ? err.message : String(err);
    const safe = raw.replace(/postgres(?:ql)?:\/\/\S+/gi, "database").slice(0, 180);
    console.warn(`[VolumeJanitor] live card list unavailable; current-version masks will not be evicted: ${safe}`);
  }
  return ids;
}

let protectedLoader: () => Promise<Set<string>> = defaultProtectedIds;
export function setProtectedLoaderForTests(fn: (() => Promise<Set<string>>) | null): void {
  protectedLoader = fn ?? defaultProtectedIds;
  orphanCurrentMasksAllowed = true;
}

/** Single-flight janitor run. Returns null when the volume is not mounted. */
export async function runJanitor(reason: string, opts: {
  force?: boolean;
  root?: string;
  usage?: () => Promise<VolumeUsage>;
  unlink?: (file: string) => Promise<void>;
} = {}): Promise<EvictResult | null> {
  if (running) return running;
  running = (async () => {
    try {
      const usage = opts.usage ?? (() => statVolume(opts.root));
      const now = await usage().catch(() => null);
      if (!now) return null;
      if (!opts.force && now.usedPct < HIGH_WATER_PCT) {
        writesPaused = false;
        return null;
      }
      const protectedCardIds = await protectedLoader();
      const result = await evictToTarget({
        root: opts.root,
        usage,
        unlink: opts.unlink,
        protectedCardIds,
        allowOrphanCurrentMasks: orphanCurrentMasksAllowed,
      });
      writesPaused = result.after.usedPct >= PAUSE_PCT;
      lastResult = { ...result, at: new Date().toISOString(), reason };
      console.log(`[VolumeJanitor] ${reason}: ${result.before.usedPct}% -> ${result.after.usedPct}% freed=${result.freedBytes} prunedBackups=${result.prunedBackups.length} deleted=${JSON.stringify(result.deleted)} paused=${writesPaused}`);
      return result;
    } catch (err) {
      console.error("[VolumeJanitor] run failed:", (err as Error)?.message);
      return null;
    } finally {
      running = null;
    }
  })();
  return running;
}

/**
 * Write with one retry after ENOSPC. The retry runs only after an eviction
 * pass (rate-limited so a burst of failures shares one pass).
 */
export async function writeWithEnospcRetry<T>(write: () => Promise<T>, opts: { root?: string; usage?: () => Promise<VolumeUsage> } = {}): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (!isEnospc(err)) throw err;
    enospcCount += 1;
    lastEnospcAt = new Date().toISOString();
    const nowMs = Date.now();
    if (running || nowMs - lastEmergencyAt >= EMERGENCY_MIN_GAP_MS) {
      lastEmergencyAt = nowMs;
      await runJanitor("enospc", { force: true, ...opts });
    } else {
      writesPaused = true;
    }
    return await write();
  }
}

let timer: NodeJS.Timeout | null = null;
export function startVolumeJanitor(root = VOLUME_ROOT): void {
  if (timer) return;
  void fsp.access(root).then(() => {
    void runJanitor("startup", { root });
    timer = registerBackgroundTimer(setInterval(() => { if (!isShuttingDown()) void runJanitor("periodic", { root }); }, PERIOD_MS));
    timer.unref?.();
  }).catch(() => { /* no volume (local/CI) */ });
}
