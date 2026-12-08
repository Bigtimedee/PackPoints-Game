import { mkdirSync, statfsSync } from "fs";

/** Refuse a new import when the mask volume is this full or fuller. */
export const RELEASE_DISK_FULL_RATIO = 0.8;

export function volumeUseRatio(dir: string): number {
  try {
    mkdirSync(dir, { recursive: true });
    const stat = statfsSync(dir);
    const total = stat.blocks * stat.bsize;
    if (!(total > 0)) return 1;
    const free = stat.bavail * stat.bsize;
    return (total - free) / total;
  } catch {
    return 1;
  }
}

export function diskIsFull(ratio: number): boolean {
  return !(ratio >= 0) || ratio >= RELEASE_DISK_FULL_RATIO;
}
