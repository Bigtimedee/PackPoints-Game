/** Donruss must never be offered or dealt on the promise of a future bake. */
import { existsSync, readFileSync, readdirSync } from "fs";
import { access, readFile, readdir } from "fs/promises";
import path from "path";
import { sql, type SQL } from "drizzle-orm";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { MASK_LAYOUT_SET_IDS } from "./maskProfiles";
import { scheduleMissingApprovedMaskRebakes } from "./missingMaskRebake";
import { maskReadySidecarDir } from "./maskReadySidecar";

const DONRUSS_READY_TTL_MS = 30_000;
let donrussReadyCache: { dir: string; at: number; ids: string[] } | null = null;

let donrussRefresh: Promise<string[]> | null = null;

/**
 * Tests always rescan. A request only reads the memory list. A stale list is
 * returned while one async pass replaces it, so the event loop is not stuck
 * in readFileSync across the mask directory.
 */
export function readyDonrussCardIds(dir = maskReadySidecarDir()): string[] {
  if (process.env.VITEST === "true") return scanReadyDonrussCardIds(dir);
  const now = Date.now();
  const hit = donrussReadyCache && donrussReadyCache.dir === dir ? donrussReadyCache : null;
  if (hit && now - hit.at < DONRUSS_READY_TTL_MS) return hit.ids;
  void refreshReadyDonrussCardIds(dir);
  return hit ? hit.ids : [];
}

/** Async directory pass. Yields between batches so a refresh cannot freeze the process. */
export function refreshReadyDonrussCardIds(dir = maskReadySidecarDir()): Promise<string[]> {
  if (donrussRefresh) return donrussRefresh;
  donrussRefresh = scanReadyDonrussCardIdsAsync(dir).then((ids) => {
    donrussReadyCache = { dir, at: Date.now(), ids };
    return ids;
  }).finally(() => { donrussRefresh = null; });
  return donrussRefresh;
}

async function scanReadyDonrussCardIdsAsync(dir: string): Promise<string[]> {
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return []; }
  const suffix = `_${CURRENT_MASK_VERSION}.ok`;
  const candidates = names.filter((name) => name.endsWith(suffix)).map((name) => name.slice(0, -suffix.length)).filter((id) => /^[a-zA-Z0-9-]+$/.test(id));
  const ids: string[] = [];
  for (let i = 0; i < candidates.length; i += 16) {
    const found = await Promise.all(candidates.slice(i, i + 16).map((id) => donrussPlanOk(dir, id)));
    for (const id of found) if (id) ids.push(id);
  }
  return ids;
}

async function donrussPlanOk(dir: string, id: string): Promise<string | null> {
  const stem = path.join(dir, `${id}_${CURRENT_MASK_VERSION}`);
  try {
    await readFile(`${stem}.fail`);
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  let jpeg = false;
  for (const rotation of ["", "_r90", "_r180", "_r270"]) {
    try {
      await access(path.join(dir, `${id}_${CURRENT_MASK_VERSION}${rotation}.jpg`));
      jpeg = true;
      break;
    } catch { /* missing */ }
  }
  if (!jpeg) return null;
  try {
    const plan = JSON.parse(await readFile(`${stem}.json`, "utf8"));
    const [band] = plan.regions ?? [];
    const ok = plan.maskVersion === CURRENT_MASK_VERSION && plan.layoutClass === "BOTTOM_PLAQUE"
      && plan.regions.length === 1 && band.xPct === 0 && band.yPct === 84
      && band.wPct === 100 && band.hPct === 16 && band.type === "blur";
    return ok ? id : null;
  } catch { return null; }
}

function scanReadyDonrussCardIds(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const suffix = `_${CURRENT_MASK_VERSION}.ok`;
  return names.filter((name) => name.endsWith(suffix)).map((name) => name.slice(0, -suffix.length)).filter((id) => {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) return false;
    if (existsSync(path.join(dir, `${id}_${CURRENT_MASK_VERSION}.fail`))) return false;
    const jpeg = ["", "_r90", "_r180", "_r270"].some((rotation) =>
      existsSync(path.join(dir, `${id}_${CURRENT_MASK_VERSION}${rotation}.jpg`)));
    if (!jpeg) return false;
    try {
      const plan = JSON.parse(readFileSync(path.join(dir, `${id}_${CURRENT_MASK_VERSION}.json`), "utf8"));
      const [band] = plan.regions ?? [];
      return plan.maskVersion === CURRENT_MASK_VERSION && plan.layoutClass === "BOTTOM_PLAQUE"
        && plan.regions.length === 1 && band.xPct === 0 && band.yPct === 84
        && band.wPct === 100 && band.hPct === 16 && band.type === "blur";
    } catch { return false; }
  });
}

export function donrussMaskReadySql(alias: "pc" | "playable_cards"): SQL {
  const dir = maskReadySidecarDir();
  const ids = readyDonrussCardIds(dir);
  const setId = MASK_LAYOUT_SET_IDS.donrussBaseball1987;
  scheduleMissingApprovedMaskRebakes({
    dir,
    accept: (row) => row.gameSetId === setId && row.source === "qa",
  });
  const ready = ids.length ? sql`${sql.raw(`${alias}.id`)} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})` : sql`false`;
  return sql`(${sql.raw(`${alias}.game_set_id`)} IS DISTINCT FROM ${setId} OR ${ready})`;
}
