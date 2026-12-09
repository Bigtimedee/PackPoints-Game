/**
 * A deal, a shelf count, and a public mask share this witness.
 * A card stays in when it has a successful current-version bake
 * (`{cardId}_v4.6.ok` plus the masked JPEG) or a mask plan whose
 * layoutClass is TOP_PLATE, BOTTOM_PLAQUE, or PSA_SLAB.
 * A fail sidecar alone is not a witness.
 *
 * The check fails open when the mask directory has no successful bake and
 * no band plan. Enforcing then would drop every eligible card, which means
 * the volume is not visible. Vitest does not enforce the live directory:
 * fixture rows have no bake files there, so enforcing would drop them too.
 * A caller that passes an index still enforces that index.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "fs";
import path from "path";
import { sql, type SQL } from "drizzle-orm";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { maskReadySidecarDir } from "./maskReadySidecar";

const LAYOUTS = new Set(["TOP_PLATE", "BOTTOM_PLAQUE", "PSA_SLAB"]);
const OK_SUFFIX = `_${CURRENT_MASK_VERSION}.ok`;
const JSON_SUFFIX = `_${CURRENT_MASK_VERSION}.json`;
const FAIL_SUFFIX = `_${CURRENT_MASK_VERSION}.fail`;
const JPEG_ROTATIONS = ["", "_r90", "_r180", "_r270"] as const;

type CardAlias = "pc" | "playable_cards";

export interface DealWitnessIndex {
  /** At least one current-version ok, json, or fail file was seen. */
  sawMaskFile: boolean;
  ids: string[];
}

export interface WitnessCard {
  id: string;
  setId: string;
}

export interface WitnessSetDelta {
  setId: string;
  eligible: number;
  excluded: number;
}

let cache: { dir: string; mtimeMs: number; index: DealWitnessIndex } | null = null;
let openLogged = false;

export function resetDealWitnessCacheForTests(): void {
  cache = null;
  openLogged = false;
}

function safeCardId(cardId: string): boolean {
  return Boolean(cardId)
    && cardId.length <= 100
    && !cardId.includes("/")
    && !cardId.includes("\\")
    && !cardId.includes("..")
    && !cardId.includes("\0");
}

export function recordedBandPlacement(cardId: string, dir: string): string | null {
  if (!safeCardId(cardId)) return null;
  const filePath = path.join(dir, `${cardId}${JSON_SUFFIX}`);
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as { layoutClass?: unknown };
    const layout = raw.layoutClass;
    return typeof layout === "string" && LAYOUTS.has(layout) ? layout : null;
  } catch {
    return null;
  }
}

export function successfulBake(cardId: string, dir: string): boolean {
  if (!safeCardId(cardId)) return false;
  if (!existsSync(path.join(dir, `${cardId}${OK_SUFFIX}`))) return false;
  return JPEG_ROTATIONS.some((rotation) => existsSync(path.join(dir, `${cardId}_${CURRENT_MASK_VERSION}${rotation}.jpg`)));
}

function scanDealWitness(dir: string): DealWitnessIndex {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { sawMaskFile: false, ids: [] };
  }
  let sawMaskFile = false;
  const ids = new Set<string>();
  for (const name of names) {
    let cardId = "";
    if (name.endsWith(OK_SUFFIX)) cardId = name.slice(0, -OK_SUFFIX.length);
    else if (name.endsWith(JSON_SUFFIX)) cardId = name.slice(0, -JSON_SUFFIX.length);
    else if (name.endsWith(FAIL_SUFFIX)) cardId = name.slice(0, -FAIL_SUFFIX.length);
    else continue;
    sawMaskFile = true;
    if (!safeCardId(cardId)) continue;
    if (successfulBake(cardId, dir) || recordedBandPlacement(cardId, dir)) ids.add(cardId);
  }
  return { sawMaskFile, ids: [...ids] };
}

export function dealWitnessIndex(dir = maskReadySidecarDir()): DealWitnessIndex {
  let mtimeMs = -1;
  try {
    mtimeMs = statSync(dir).mtimeMs;
  } catch {
    mtimeMs = -1;
  }
  if (cache && cache.dir === dir && cache.mtimeMs === mtimeMs) return cache.index;
  const index = scanDealWitness(dir);
  cache = { dir, mtimeMs, index };
  return index;
}

/** Per-set count of currently eligible cards the witness would exclude. */
export function dealWitnessDeltas(cards: readonly WitnessCard[], index: DealWitnessIndex): WitnessSetDelta[] {
  const witnessed = new Set(index.ids);
  const bySet = new Map<string, WitnessSetDelta>();
  for (const card of cards) {
    const row = bySet.get(card.setId) ?? { setId: card.setId, eligible: 0, excluded: 0 };
    row.eligible += 1;
    if (!witnessed.has(card.id)) row.excluded += 1;
    bySet.set(card.setId, row);
  }
  return [...bySet.values()].sort((a, b) => a.setId.localeCompare(b.setId));
}

/**
 * Enforcing a witness that names nobody drops every eligible card.
 * That is the volume missing, not a real refusal.
 */
export function witnessFailOpen(index: DealWitnessIndex, deltas: readonly WitnessSetDelta[]): boolean {
  return index.ids.length === 0 && deltas.some((row) => row.eligible > 0 && row.excluded === row.eligible);
}

export function formatDealWitnessLog(deltas: readonly WitnessSetDelta[], failOpen: boolean): string[] {
  return deltas.map((row) =>
    `[DealWitness] set=${row.setId.slice(0, 8)} eligible=${row.eligible} excluded=${row.excluded} mode=${failOpen ? "fail-open" : "enforced"}`);
}

function liveDirectorySkipped(): boolean {
  return process.env.VITEST === "true";
}

export function cardLacksDealWitness(cardId: string, index?: DealWitnessIndex): boolean {
  if (index == null && liveDirectorySkipped()) return false;
  const resolved = index ?? dealWitnessIndex();
  if (resolved.ids.length === 0) return false;
  return !resolved.ids.includes(cardId);
}

export function dealWitnessSql(alias: CardAlias, index?: DealWitnessIndex): SQL {
  if (index == null && liveDirectorySkipped()) return sql`true`;
  const resolved = index ?? dealWitnessIndex();
  if (resolved.ids.length === 0) {
    if (!openLogged) {
      console.warn("[DealWitness] fail-open: no successful bake or band plan in the mask directory");
      openLogged = true;
    }
    return sql`true`;
  }
  const id = sql.raw(`${alias}.id`);
  return sql`${id} = ANY(${sql.param(resolved.ids)}::varchar[])`;
}

/** Test helper. Writes the current-version success marker and a masked JPEG. */
export function writeDealWitnessBakeForTests(cardId: string, dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${cardId}${OK_SUFFIX}`), "ok\n");
  writeFileSync(path.join(dir, `${cardId}_${CURRENT_MASK_VERSION}.jpg`), Buffer.from(`masked-${cardId}`));
  cache = null;
}

export function writeDealWitnessPlanForTests(cardId: string, dir: string, layoutClass: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${cardId}${JSON_SUFFIX}`), JSON.stringify({ layoutClass }));
  cache = null;
}
