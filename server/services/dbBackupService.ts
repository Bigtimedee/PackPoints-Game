/**
 * DB Backup Service — user-data retention guarantee.
 *
 * Boot-time dumps (start.sh) only fire on deploys; this service adds a daily
 * scheduled pg_dump so quiet periods still bank restore points. Dumps land in
 * the persistent volume next to the boot dumps and are pruned per family.
 *
 * See INCIDENT_2026-07-18_CARD_SETS.md and CLAUDE.md owner directive 5.
 */
import { execFile } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import { compressPlainSqlBackups, isBackupArchiveName, backupFamily } from "./backupArchive";
import { bootBackupDir, pgDumpArgs } from "../startup/bootSchema";
import { registerBackgroundTimer } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";

export const BACKUP_DIR = "/app/data/masked-cards/.db-backups";

function backupDir(): string {
  return bootBackupDir();
}
const DAILY_PREFIX = "daily-";
export const DAILY_KEEP = 7;
/**
 * Above 80% volume use, and only when at least PRESSURE_MIN_VALID backups
 * exist, keep this many newest pre-push and daily archives. Normal retention
 * stays DAILY_KEEP and BOOT_BACKUP_KEEP. A configured bucket trims further
 * to one of each after the upload is verified.
 */
export const PRESSURE_BOOT_KEEP = 1;
export const PRESSURE_DAILY_KEEP = 3;
export const PRESSURE_MIN_VALID = 3;
export const EMERGENCY_DAILY_KEEP = 1;
export const EMERGENCY_BOOT_KEEP = 1;

export type BackupEntry = { name: string; mtime: string; bytes?: number };
const INTERVAL_MS = 24 * 60 * 60 * 1000;
// Skip the startup dump when any dump (boot or daily) is fresher than this —
// the boot dump from the same deploy already covers us.
const FRESHNESS_MS = 20 * 60 * 60 * 1000;

function runPgDump(outFile: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) return reject(new Error("DATABASE_URL not set"));
    execFile(
      "pg_dump",
      pgDumpArgs(outFile, dbUrl),
      { timeout: 10 * 60 * 1000 },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

export async function listBackups(): Promise<{ name: string; bytes: number; mtime: string }[]> {
  try {
    const names = await fs.readdir(backupDir());
    const out: { name: string; bytes: number; mtime: string }[] = [];
    for (const name of names) {
      if (!isBackupArchiveName(name)) continue;
      const st = await fs.stat(path.join(backupDir(), name));
      out.push({ name, bytes: st.size, mtime: st.mtime.toISOString() });
    }
    return out.sort((a, b) => b.mtime.localeCompare(a.mtime));
  } catch {
    return [];
  }
}

async function newestBackupAgeMs(): Promise<number> {
  const backups = await listBackups();
  if (backups.length === 0) return Infinity;
  return Date.now() - new Date(backups[0].mtime).getTime();
}

/**
 * Pure selection: daily dumps beyond the newest `keep` (by mtime). Never
 * selects the most recent backup of any family, and never touches non-daily
 * (pre-push-*) dumps — those have their own retention in start.sh.
 */
export function selectDailyToPrune(
  backups: BackupEntry[],
  keep: number = DAILY_KEEP,
): string[] {
  const sorted = [...backups].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const newestOverall = sorted[0]?.name;
  const daily = sorted.filter((b) => backupFamily(b.name) === "daily");
  return daily
    .slice(Math.max(1, keep))
    .map((b) => b.name)
    .filter((n) => n !== newestOverall);
}

function countedBackups(backups: BackupEntry[]): BackupEntry[] {
  return backups.filter((backup) => backupFamily(backup.name) != null && backup.bytes !== 0);
}

/**
 * Volume-pressure selection. Keeps the newest `bootKeep` pre-push archives
 * (default 1) and the newest `dailyKeep` daily archives (default 3).
 * Returns nothing when fewer than `minValid` non-empty archives exist, so a
 * small set is never emptied. Zero-byte names are not a restore point and are
 * not counted toward that floor.
 */
export function selectPressureBackupsToPrune(
  backups: BackupEntry[],
  opts?: { bootKeep?: number; dailyKeep?: number; minValid?: number },
): string[] {
  const bootKeep = opts?.bootKeep ?? PRESSURE_BOOT_KEEP;
  const dailyKeep = opts?.dailyKeep ?? PRESSURE_DAILY_KEEP;
  const minValid = opts?.minValid ?? PRESSURE_MIN_VALID;
  const valid = countedBackups(backups);
  if (valid.length < minValid) return [];
  const sorted = [...valid].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const boot = sorted.filter((b) => backupFamily(b.name) === "pre-push");
  const daily = sorted.filter((b) => backupFamily(b.name) === "daily");
  let victims = [...boot.slice(Math.max(0, bootKeep)), ...daily.slice(Math.max(0, dailyKeep))]
    .sort((a, b) => b.mtime.localeCompare(a.mtime));
  while (victims.length > 0 && valid.length - victims.length < minValid) victims.shift();
  return victims.map((backup) => backup.name);
}

/** After a verified bucket upload: newest daily and newest pre-push stay local. */
export function selectLocalEmergencyToPrune(backups: BackupEntry[]): string[] {
  const valid = countedBackups(backups);
  const sorted = [...valid].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const keep = new Set<string>();
  for (const backup of sorted.filter((row) => backupFamily(row.name) === "daily").slice(0, EMERGENCY_DAILY_KEEP)) keep.add(backup.name);
  for (const backup of sorted.filter((row) => backupFamily(row.name) === "pre-push").slice(0, EMERGENCY_BOOT_KEEP)) keep.add(backup.name);
  if (keep.size === 0 && sorted[0]) keep.add(sorted[0].name);
  const victims = sorted.filter((backup) => !keep.has(backup.name)).map((backup) => backup.name);
  if (valid.length - victims.length < 1) return [];
  return victims;
}

export async function pruneDaily(): Promise<string[]> {
  await compressPlainSqlBackups(backupDir());
  const victims = selectDailyToPrune(await listBackups());
  for (const name of victims) {
    await fs.unlink(path.join(backupDir(), name)).catch(() => {});
  }
  if (victims.length) console.log(`[DbBackup] pruned ${victims.length} daily dump(s) beyond keep=${DAILY_KEEP}`);
  return victims;
}

export async function takeDailyBackup(reason: string): Promise<string | null> {
  try {
    await fs.mkdir(backupDir(), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "").slice(0, 15) + "Z";
    const file = path.join(backupDir(), `${DAILY_PREFIX}${stamp}.dump`);
    await runPgDump(file);
    const st = await fs.stat(file);
    console.log(`[DbBackup] ${reason} backup written: ${file} (${(st.size / 1024).toFixed(0)}K)`);
    await pruneDaily();
    const { backupBucketConfig, offloadBackupFile } = await import("./backupOffload");
    if (backupBucketConfig()) await offloadBackupFile(file, backupDir());
    return file;
  } catch (err) {
    console.error(`[DbBackup] ${reason} backup FAILED:`, err);
    return null;
  }
}

export function startDbBackupService(): void {
  // Startup catch-up: only if no recent dump exists (boot dump usually does).
  void (async () => {
    // Apply retention on every boot so a lowered DAILY_KEEP takes effect
    // without waiting for the next dump.
    await pruneDaily().catch((err) => console.error("[DbBackup] startup prune failed:", err));
    if ((await newestBackupAgeMs()) > FRESHNESS_MS) {
      await takeDailyBackup("startup catch-up");
    }
  })();

  const timer = registerBackgroundTimer(setInterval(() => { if (!isShuttingDown()) void takeDailyBackup("scheduled daily"); }, INTERVAL_MS));
  timer.unref();
  console.log(`[DbBackup] Daily backup service started (24h interval, keep last ${DAILY_KEEP})`);
}
