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
 *
 * DEAL_WITNESS_ENFORCE must be exactly "true" before a deal drops a card.
 * Unset, the filter is log-only: it reports per-set exclusion counts and
 * leaves the deal unchanged. The directory is scanned once. A finished bake
 * is added to that set. An unbaked card is not a public-mask refusal, so
 * the mask route can bake it and write the witness.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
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
  ids: ReadonlySet<string>;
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

let cache: { dir: string; index: DealWitnessIndex } | null = null;
let openLogged = false;
let scans = 0;
let reportQueued = false;
type DealWitnessReporter = (index: DealWitnessIndex) => void;
let reporter: DealWitnessReporter | null = null;

export function resetDealWitnessCacheForTests(): void {
  cache = null;
  openLogged = false;
  reportQueued = false;
}

export function dealWitnessScanCountForTests(): number {
  return scans;
}

export function setDealWitnessReporterForTests(fn: DealWitnessReporter | null): void {
  reporter = fn;
  reportQueued = false;
}

/** True only when DEAL_WITNESS_ENFORCE is exactly "true". Default is log-only. */
export function dealWitnessEnforced(): boolean {
  return process.env.DEAL_WITNESS_ENFORCE === "true";
}

/**
 * An explicit index in Vitest still shows what enforcement would do.
 * Production stays log-only until the flag is set.
 */
function witnessFilterActive(indexProvided: boolean): boolean {
  const flag = process.env.DEAL_WITNESS_ENFORCE;
  if (flag === "true") return true;
  if (flag === "false") return false;
  return indexProvided && process.env.VITEST === "true";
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
  scans += 1;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { sawMaskFile: false, ids: new Set() };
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
  return { sawMaskFile, ids };
}

export function dealWitnessIndex(dir = maskReadySidecarDir()): DealWitnessIndex {
  if (cache && cache.dir === dir) return cache.index;
  const index = scanDealWitness(dir);
  cache = { dir, index };
  return index;
}

/** A finished bake joins the set already in memory. It does not rescan the directory. */
export function noteDealWitness(cardId: string, dir = maskReadySidecarDir()): void {
  if (!cache || cache.dir !== dir || !safeCardId(cardId)) return;
  if (cache.index.ids.has(cardId)) return;
  const ids = new Set(cache.index.ids);
  ids.add(cardId);
  cache = { dir, index: { sawMaskFile: true, ids } };
}

/** Per-set count of currently eligible cards the witness would exclude. */
export function dealWitnessDeltas(cards: readonly WitnessCard[], index: DealWitnessIndex): WitnessSetDelta[] {
  const witnessed = index.ids;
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
  return index.ids.size === 0 && deltas.some((row) => row.eligible > 0 && row.excluded === row.eligible);
}

export function formatDealWitnessLog(
  deltas: readonly WitnessSetDelta[],
  failOpenOrMode: boolean | "log-only" | "enforced" | "fail-open",
): string[] {
  const mode = failOpenOrMode === true ? "fail-open" : failOpenOrMode === false ? "enforced" : failOpenOrMode;
  return deltas.map((row) =>
    `[DealWitness] set=${row.setId.slice(0, 8)} eligible=${row.eligible} excluded=${row.excluded} mode=${mode}`);
}

export function dealWitnessReportLines(
  cards: readonly WitnessCard[],
  index: DealWitnessIndex,
  enforced = dealWitnessEnforced(),
): string[] {
  const deltas = dealWitnessDeltas(cards, index);
  const mode = !enforced ? "log-only" : witnessFailOpen(index, deltas) ? "fail-open" : "enforced";
  return formatDealWitnessLog(deltas, mode);
}

export function queueDealWitnessReport(index: DealWitnessIndex): void {
  if (reportQueued) return;
  reportQueued = true;
  if (reporter) {
    reporter(index);
    return;
  }
  if (process.env.VITEST === "true") return;
  setImmediate(() => {
    void import("../services/dealWitnessReport")
      .then((mod) => mod.logDealWitnessDeltas(index))
      .catch((err) => {
        console.error("[DealWitness] report failed", err instanceof Error ? err.message : err);
      });
  });
}

function liveDirectorySkipped(): boolean {
  return process.env.VITEST === "true";
}

function witnessAttemptExists(cardId: string, dir: string): boolean {
  if (!safeCardId(cardId)) return false;
  return existsSync(path.join(dir, `${cardId}${OK_SUFFIX}`))
    || existsSync(path.join(dir, `${cardId}${JSON_SUFFIX}`))
    || existsSync(path.join(dir, `${cardId}${FAIL_SUFFIX}`));
}

export function cardLacksDealWitness(cardId: string, index?: DealWitnessIndex, dir?: string): boolean {
  if (index == null && liveDirectorySkipped()) return false;
  if (!witnessFilterActive(index != null)) return false;
  const resolved = index ?? dealWitnessIndex();
  if (resolved.ids.size === 0) return false;
  if (resolved.ids.has(cardId)) return false;
  const folder = dir ?? (index == null ? maskReadySidecarDir() : undefined);
  if (folder && (successfulBake(cardId, folder) || recordedBandPlacement(cardId, folder))) {
    noteDealWitness(cardId, folder);
    return false;
  }
  // No sidecar yet. The public mask route bakes the card, and that bake is the witness.
  if (folder && !witnessAttemptExists(cardId, folder)) return false;
  return true;
}

export function dealWitnessSql(alias: CardAlias, index?: DealWitnessIndex): SQL {
  if (index == null && liveDirectorySkipped()) return sql`true`;
  const resolved = index ?? dealWitnessIndex();
  if (index == null && !liveDirectorySkipped()) queueDealWitnessReport(resolved);
  if (!witnessFilterActive(index != null) || resolved.ids.size === 0) {
    if (witnessFilterActive(index != null) && resolved.ids.size === 0 && !openLogged) {
      console.warn("[DealWitness] fail-open: no successful bake or band plan in the mask directory");
      openLogged = true;
    }
    return sql`true`;
  }
  const id = sql.raw(`${alias}.id`);
  return sql`${id} = ANY(${sql.param([...resolved.ids])}::varchar[])`;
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
