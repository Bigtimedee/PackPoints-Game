import { mkdtemp, readFile, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { compressPlainSqlBackups, isBackupArchiveName } from "../services/backupArchive";
import { offloadBackupFile, resetBackupBucketClientForTests, uploadSizesMatch } from "../services/backupOffload";
import { pgDumpArgs } from "../startup/bootSchema";

const KEYS = [
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
  "BACKUP_S3_REGION",
] as const;

const prior = new Map<string, string | undefined>();

function saveEnv(): void {
  for (const key of KEYS) prior.set(key, process.env[key]);
  for (const key of KEYS) delete process.env[key];
}

function restoreEnv(): void {
  for (const key of KEYS) {
    const value = prior.get(key);
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  resetBackupBucketClientForTests();
}

function enableBucket(): void {
  process.env.BACKUP_S3_ENDPOINT = "https://storage.example";
  process.env.BACKUP_S3_BUCKET = "packpts-backups";
  process.env.BACKUP_S3_ACCESS_KEY_ID = "key";
  process.env.BACKUP_S3_SECRET_ACCESS_KEY = "secret";
}

describe("backup archives", () => {
  afterEach(restoreEnv);

  it("names custom dumps and gzipped sql, and asks pg_dump for custom format at level 9", () => {
    expect(isBackupArchiveName("pre-push-20261212T000000Z.dump")).toBe(true);
    expect(isBackupArchiveName("daily-20261212T000000Z.sql.gz")).toBe(true);
    expect(isBackupArchiveName("daily-20261212T000000Z.sql")).toBe(true);
    expect(isBackupArchiveName("../daily-x.dump")).toBe(false);
    expect(isBackupArchiveName("notes.txt")).toBe(false);
    expect(pgDumpArgs("/tmp/pre-push.dump", "postgres://local/packpts")).toEqual([
      "--format=custom",
      "--compress=9",
      "--file=/tmp/pre-push.dump",
      "postgres://local/packpts",
    ]);
    expect(uploadSizesMatch(100, 100)).toBe(true);
    expect(uploadSizesMatch(100, 99)).toBe(false);
    expect(uploadSizesMatch(0, 0)).toBe(false);
  });

  it("gzips a plain sql backup and leaves custom dumps unchanged", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "packpts-sql-"));
    try {
      const sql = path.join(dir, "daily-old.sql");
      const dump = path.join(dir, "pre-push-old.dump");
      await writeFile(sql, "select 1;\n");
      await writeFile(dump, "PGDMP");
      const when = new Date("2026-12-01T00:00:00Z");
      await utimes(sql, when, when);
      const written = await compressPlainSqlBackups(dir);
      expect(written).toEqual(["daily-old.sql.gz"]);
      await expect(readFile(sql)).rejects.toThrow();
      const gz = await readFile(path.join(dir, "daily-old.sql.gz"));
      expect(gz[0]).toBe(0x1f);
      expect(gz[1]).toBe(0x8b);
      expect(await readFile(dump, "utf8")).toBe("PGDMP");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skips the bucket when it is not configured and does not delete local files", async () => {
    saveEnv();
    const dir = await mkdtemp(path.join(tmpdir(), "packpts-off-"));
    try {
      const keep = path.join(dir, "daily-new.dump");
      const old = path.join(dir, "daily-old.dump");
      await writeFile(keep, "new");
      await writeFile(old, "old");
      const result = await offloadBackupFile(keep, dir, async () => true);
      expect(result).toBe("skipped");
      expect(await readFile(old, "utf8")).toBe("old");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("uploads then removes older local copies, and keeps them when the upload does not verify", async () => {
    saveEnv();
    enableBucket();
    const dir = await mkdtemp(path.join(tmpdir(), "packpts-on-"));
    try {
      const newest = path.join(dir, "daily-new.dump");
      const older = path.join(dir, "daily-old.dump");
      const boot = path.join(dir, "pre-push-new.dump");
      await writeFile(newest, "new");
      await writeFile(older, "old");
      await writeFile(boot, "boot");
      await utimes(older, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
      await utimes(boot, new Date("2026-12-02T00:00:00Z"), new Date("2026-12-02T00:00:00Z"));
      await utimes(newest, new Date("2026-12-03T00:00:00Z"), new Date("2026-12-03T00:00:00Z"));
      const uploaded: string[] = [];
      const ok = await offloadBackupFile(newest, dir, async (file) => {
        uploaded.push(path.basename(file));
        return true;
      });
      expect(ok).toBe("uploaded");
      expect(uploaded).toContain("daily-new.dump");
      expect(uploaded).toContain("daily-old.dump");
      await expect(readFile(older)).rejects.toThrow();
      expect(await readFile(newest, "utf8")).toBe("new");
      expect(await readFile(boot, "utf8")).toBe("boot");

      await writeFile(older, "old");
      await utimes(older, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
      const failed = await offloadBackupFile(newest, dir, async (file) => path.basename(file) !== "daily-old.dump");
      expect(failed).toBe("uploaded");
      expect(await readFile(older, "utf8")).toBe("old");

      const rejected = await offloadBackupFile(newest, dir, async () => false);
      expect(rejected).toBe("failed");
      expect(await readFile(newest, "utf8")).toBe("new");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
