import { createReadStream, createWriteStream } from "fs";
import { readdir, rm, stat } from "fs/promises";
import path from "path";
import { pipeline } from "stream/promises";
import { createGzip } from "zlib";

/** Custom-format dumps (`.dump`, any zlib level) and plain SQL, gzipped or not. */
export function isBackupArchiveName(name: string): boolean {
  if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) return false;
  return /^(?:pre-push-|daily-).+\.(?:dump|sql\.gz|sql)$/.test(name);
}

export function backupFamily(name: string): "daily" | "pre-push" | null {
  if (!isBackupArchiveName(name)) return null;
  return name.startsWith("daily-") ? "daily" : "pre-push";
}

/**
 * Gzip plain `pre-push-*.sql` and `daily-*.sql` at level 9. The `.sql` file is
 * removed only after `.sql.gz` exists and is non-empty. Custom `.dump` files
 * are already compressed and are left alone so `pg_restore` can read them.
 */
export async function compressPlainSqlBackups(dir: string): Promise<string[]> {
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return []; }
  const written: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".sql") || name.endsWith(".sql.gz")) continue;
    if (backupFamily(name) == null) continue;
    const src = path.join(dir, name);
    const dest = `${src}.gz`;
    try {
      const info = await stat(src);
      if (!info.isFile() || info.size <= 0) continue;
      await pipeline(createReadStream(src), createGzip({ level: 9 }), createWriteStream(dest));
      const out = await stat(dest);
      if (!out.isFile() || out.size <= 0) {
        await rm(dest, { force: true });
        continue;
      }
      await rm(src, { force: true });
      written.push(`${name}.gz`);
    } catch {
      await rm(dest, { force: true }).catch(() => {});
    }
  }
  return written;
}
