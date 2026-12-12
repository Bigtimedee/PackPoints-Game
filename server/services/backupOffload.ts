import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createReadStream } from "fs";
import { readdir, stat, unlink } from "fs/promises";
import path from "path";
import { isBackupArchiveName } from "./backupArchive";
import { selectLocalEmergencyToPrune, type BackupEntry } from "./dbBackupService";

export type BackupBucketConfig = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
};

export function backupBucketConfig(env: NodeJS.ProcessEnv = process.env): BackupBucketConfig | null {
  const endpoint = env.BACKUP_S3_ENDPOINT?.trim();
  const bucket = env.BACKUP_S3_BUCKET?.trim();
  const accessKeyId = env.BACKUP_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.BACKUP_S3_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region: env.BACKUP_S3_REGION?.trim() || "auto",
  };
}

/** HEAD size must match the local file. A missing or different size is not verified. */
export function uploadSizesMatch(localBytes: number, remoteBytes: number | undefined): boolean {
  return localBytes > 0 && remoteBytes === localBytes;
}

let client: S3Client | null = null;
let clientKey = "";

function s3(): { api: S3Client; cfg: BackupBucketConfig } | null {
  const cfg = backupBucketConfig();
  if (!cfg) return null;
  const key = `${cfg.endpoint}\n${cfg.bucket}\n${cfg.region}\n${cfg.accessKeyId}`;
  if (!client || clientKey !== key) {
    client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
    clientKey = key;
  }
  return { api: client, cfg };
}

export function resetBackupBucketClientForTests(): void {
  client = null;
  clientKey = "";
}

export async function uploadBackupToBucket(filePath: string): Promise<boolean> {
  const ready = s3();
  if (!ready) return false;
  const name = path.basename(filePath);
  if (!isBackupArchiveName(name)) return false;
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 0) return false;
  const key = `db-backups/${name}`;
  await ready.api.send(new PutObjectCommand({
    Bucket: ready.cfg.bucket,
    Key: key,
    Body: createReadStream(filePath),
    ContentLength: info.size,
    ContentType: "application/octet-stream",
  }));
  const head = await ready.api.send(new HeadObjectCommand({ Bucket: ready.cfg.bucket, Key: key }));
  return uploadSizesMatch(info.size, head.ContentLength);
}

async function listDir(backupDir: string): Promise<BackupEntry[]> {
  let names: string[] = [];
  try { names = await readdir(backupDir); } catch { return []; }
  const out: BackupEntry[] = [];
  for (const name of names) {
    if (!isBackupArchiveName(name)) continue;
    try {
      const info = await stat(path.join(backupDir, name));
      if (!info.isFile()) continue;
      out.push({ name, mtime: info.mtime.toISOString(), bytes: info.size });
    } catch { /* gone */ }
  }
  return out;
}

/**
 * Upload the new dump, then upload and remove older local copies.
 * A file stays on the volume when its upload does not verify.
 * Without bucket env this returns "skipped" and deletes nothing.
 */
export async function offloadBackupFile(
  filePath: string,
  backupDir: string,
  upload: (file: string) => Promise<boolean> = uploadBackupToBucket,
): Promise<"skipped" | "uploaded" | "failed"> {
  if (!backupBucketConfig()) return "skipped";
  let uploaded = false;
  try {
    uploaded = await upload(filePath);
  } catch (err) {
    console.error("[DbBackup] bucket upload failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
  if (!uploaded) return "failed";
  const victims = selectLocalEmergencyToPrune(await listDir(backupDir));
  for (const name of victims) {
    const full = path.join(backupDir, name);
    if (path.resolve(full) === path.resolve(filePath)) continue;
    let ok = false;
    try { ok = await upload(full); } catch { ok = false; }
    if (!ok) continue;
    await unlink(full).catch(() => {});
  }
  console.log(`[DbBackup] bucket offload verified ${path.basename(filePath)}; local emergency copies kept`);
  return "uploaded";
}
