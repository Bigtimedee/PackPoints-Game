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
import { bootBackupDir } from "../startup/bootSchema";

export const BACKUP_DIR = "/app/data/masked-cards/.db-backups";

function backupDir(): string {
  return bootBackupDir();
}
const DAILY_PREFIX = "daily-";
export const DAILY_KEEP = 7;
/** Under volume pressure the janitor keeps this many newest pre-push dumps. Normal boot retention stays BOOT_BACKUP_KEEP. */
export const PRESSURE_BOOT_KEEP = 2;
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
      ["--format=custom", "--compress=6", `--file=${outFile}`, dbUrl],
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
      if (!name.endsWith(".dump")) continue;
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
  backups: { name: string; mtime: string }[],
  keep: number = DAILY_KEEP,
): string[] {
  const sorted = [...backups].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const newestOverall = sorted[0]?.name;
  const daily = sorted.filter((b) => b.name.startsWith(DAILY_PREFIX) && b.name.endsWith(".dump"));
  return daily
    .slice(Math.max(1, keep))
    .map((b) => b.name)
    .filter((n) => n !== newestOverall);
}

/**
 * Volume-pressure selection. Pre-push dumps beyond the newest `bootKeep`
 * (default 2) go first. Daily dumps never fall below the newest `dailyKeep`
 * (default 7). Anything inside those floors is not selected.
 */
export function selectPressureBackupsToPrune(
  backups: { name: string; mtime: string }[],
  opts?: { bootKeep?: number; dailyKeep?: number },
): string[] {
  const bootKeep = opts?.bootKeep ?? PRESSURE_BOOT_KEEP;
  const dailyKeep = opts?.dailyKeep ?? DAILY_KEEP;
  const sorted = [...backups].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const boot = sorted.filter((b) => b.name.startsWith("pre-push-") && b.name.endsWith(".dump"));
  const daily = sorted.filter((b) => b.name.startsWith(DAILY_PREFIX) && b.name.endsWith(".dump"));
  const dailyFloor = new Set(daily.slice(0, Math.max(0, dailyKeep)).map((b) => b.name));
  const bootVictims = boot.slice(Math.max(0, bootKeep)).map((b) => b.name);
  const dailyVictims = selectDailyToPrune(backups, dailyKeep).filter((name) => !dailyFloor.has(name));
  return [...bootVictims, ...dailyVictims];
}

export async function pruneDaily(): Promise<string[]> {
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

  const timer = setInterval(() => void takeDailyBackup("scheduled daily"), INTERVAL_MS);
  timer.unref();
  console.log(`[DbBackup] Daily backup service started (24h interval, keep last ${DAILY_KEEP})`);
}
