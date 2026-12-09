import { createHash, randomUUID } from "crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { MaskRegion } from "@shared/schema";
import { adminSetReleaseCards, adminSetReleaseJobs, adminSetReleaseManifests, gameSets, playableCards } from "@shared/schema";
import { buildSetMaskHint } from "@shared/maskGeometry";
import { db } from "../../db";
import { isBlockedCard } from "../../lib/cardBlocklist";
import { getMaskProfile } from "../../masking/maskProfiles";
import { expansionTargetById, expansionTargetBySlug, isDaily5ExpansionExcluded, isMissingExpansionId } from "../baseballExpansion/registry";
import { diskIsFull } from "./disk";
import { judgeMaskedLeak } from "./leakCheck";
import { DONRUSS_1988_PROFILE_ID, DONRUSS_1988_REGIONS } from "../../masking/donruss1988Geometry";
import { TOPPS_1991_PROFILE_ID, TOPPS_1991_REGIONS } from "../../masking/topps1991Geometry";
import { FLEER_1988_PROFILE_ID, FLEER_1988_REGIONS } from "../../masking/fleer1988Geometry";
import { FLEER_1990_PROFILE_ID, FLEER_1990_REGIONS } from "../../masking/fleer1990Geometry";
import { FLEER_1991_PROFILE_ID, FLEER_1991_REGIONS } from "../../masking/fleer1991Geometry";
import { DONRUSS_1986_PROFILE_ID, DONRUSS_1986_REGIONS } from "../../masking/donruss1986Geometry";
import { DONRUSS_1990_PROFILE_ID, DONRUSS_1990_REGIONS } from "../../masking/donruss1990Geometry";
import { DONRUSS_1991_PROFILE_ID, DONRUSS_1991_REGIONS } from "../../masking/donruss1991Geometry";
import { UPPER_DECK_1989_PROFILE_ID, UPPER_DECK_1989_REGIONS } from "../../masking/upperDeck1989Geometry";
import { UPPER_DECK_1990_PROFILE_ID, UPPER_DECK_1990_REGIONS } from "../../masking/upperDeck1990Geometry";
import { donruss1990HeaderScript } from "../../masking/donruss1990Header";
import { isDefaultBottomPlaque } from "../../masking/maskProfiles";
import { dedicatedNameRegions, detectNameMask, isFixedBottomSlab, platesCoveringNameBox, regionsCoverNameBox, sameMaskRegions, type NameOcrBox } from "./nameRegion";
import { ocrNamePlate } from "./plateOcr";
import { nameTokenHits } from "./text";
import { classifySource } from "./quality";

export const RELEASE_CONCURRENCY = 3;
export const RELEASE_CARD_CAP = 2500;
/** Hold share of cards that are dealable today. Above this, publish is blocked. */
export const WIPE_HOLD_FRACTION = 0.1;

export interface ReleaseChecklistCard {
  key: string;
  supplierId: string;
  player: string;
  number: string | null;
  imageUrl: string;
  signature: string | null;
  supplierSet: string | null;
  supplierYear: number | null;
  supplierBrand: string | null;
  existingCardId: string | null;
  imageRotation?: number;
}

export interface ReleaseSetTarget {
  id: string;
  year: number;
  brand: string;
  sport: string;
  setName: string;
  sourceKind: "catalog" | "registry";
}

export interface ReleaseDeps {
  diskUseRatio(): number;
  loadChecklist(set: ReleaseSetTarget): Promise<ReleaseChecklistCard[]>;
  fetchSource(card: ReleaseChecklistCard): Promise<Buffer | null>;
  inspectSource(bytes: Buffer, card: ReleaseChecklistCard): Promise<{
    width: number;
    height: number;
    ocrText: string;
    boxes: NameOcrBox[];
    ocrError?: "ocr_unavailable" | "ocr_error" | null;
  }>;
  bake(input: {
    cardId: string;
    imageUrl: string;
    playerName: string;
    setHint: string;
    gameSetId: string;
    sourceBuffer: Buffer;
  }): Promise<{ filename: string; regions: MaskRegion[]; words: NameOcrBox[] } | null>;
  priorRefusal(cardId: string): string | null;
  /** QA-approved current mask whose source still matches. Skips OCR. */
  existingReadyMask(set: ReleaseSetTarget, card: ReleaseChecklistCard): Promise<{ filename: string } | null>;
  /** Cards that eligibleDealFilter would deal from this set right now. */
  eligibleCardIds(setId: string): Promise<string[]>;
}

const running = new Set<string>();
/** A running row that has not been touched this long was left by a dead process. Boot does not resume it. */
export const RELEASE_PREPARE_STALE_MS = 10 * 60 * 1000;

function releasePrepareIsStale(updatedAt: Date | string | null | undefined): boolean {
  const at = updatedAt ? new Date(updatedAt).getTime() : 0;
  return !Number.isFinite(at) || Date.now() - at >= RELEASE_PREPARE_STALE_MS;
}

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await fn(items[index]!);
    }
  });
  await Promise.all(workers);
}

export async function resolveReleaseSet(input: {
  setId?: unknown;
  registrySlug?: unknown;
}): Promise<{ ok: true; set: ReleaseSetTarget } | { ok: false; status: number; error: string }> {
  const setId = typeof input.setId === "string" ? input.setId.trim() : "";
  const slug = typeof input.registrySlug === "string" ? input.registrySlug.trim() : "";
  if ((setId && slug) || (!setId && !slug)) {
    return { ok: false, status: 400, error: "Choose a catalog set or a registry set" };
  }
  if (setId) {
    if (isDaily5ExpansionExcluded(setId)) return { ok: false, status: 409, error: "1991 Upper Deck stays blocked" };
    const [row] = await db.select().from(gameSets).where(eq(gameSets.id, setId)).limit(1);
    if (!row) return { ok: false, status: 404, error: "Set not found" };
    if (row.isUserCreated) return { ok: false, status: 422, error: "Only integrated sets can be released this way" };
    return { ok: true, set: { id: row.id, year: row.year, brand: row.brand, sport: row.sport, setName: row.setName, sourceKind: "catalog" } };
  }
  const target = expansionTargetBySlug(slug);
  if (!target) return { ok: false, status: 404, error: "Registry set not found" };
  if (isDaily5ExpansionExcluded(target.id)) return { ok: false, status: 409, error: "1991 Upper Deck stays blocked" };
  const canonical = `baseball|${target.identity.year}|${target.identity.brand}|${target.identity.setName}`;
  const [byId] = await db.select().from(gameSets).where(eq(gameSets.id, target.id)).limit(1);
  const [byCanon] = byId ? [byId] : await db.select().from(gameSets).where(eq(gameSets.canonicalIdentity, canonical)).limit(1);
  const row = byId ?? byCanon;
  if (row) {
    if (isDaily5ExpansionExcluded(row.id)) return { ok: false, status: 409, error: "1991 Upper Deck stays blocked" };
    return { ok: true, set: { id: row.id, year: row.year, brand: row.brand, sport: row.sport, setName: row.setName, sourceKind: "registry" } };
  }
  await db.insert(gameSets).values({
    id: target.id,
    sport: target.identity.sport,
    brand: target.identity.brand,
    year: target.identity.year,
    setName: target.identity.setName,
    cardhedgeSetQuery: target.identity.cardhedgeSetQuery,
    cardhedgeCategory: target.identity.cardhedgeCategory,
    isActive: true,
    isUserCreated: false,
    canonicalIdentity: canonical,
  });
  return {
    ok: true,
    set: {
      id: target.id,
      year: target.identity.year,
      brand: target.identity.brand,
      sport: target.identity.sport,
      setName: target.identity.setName,
      sourceKind: "registry",
    },
  };
}

async function refreshCounts(jobId: string): Promise<void> {
  await db.execute(sql`
    UPDATE admin_set_release_jobs j SET
      processed_count = (SELECT count(*)::int FROM admin_set_release_cards c WHERE c.job_id = j.id AND c.status IN ('pass','held')),
      pass_count = (SELECT count(*)::int FROM admin_set_release_cards c WHERE c.job_id = j.id AND c.status = 'pass'),
      held_count = (SELECT count(*)::int FROM admin_set_release_cards c WHERE c.job_id = j.id AND c.status = 'held'),
      updated_at = now()
    WHERE j.id = ${jobId}::uuid
  `);
}

async function markFetching(jobId: string, cardKey: string): Promise<void> {
  await db.update(adminSetReleaseCards).set({
    status: "fetching",
    attempt: sql`${adminSetReleaseCards.attempt} + 1`,
    updatedAt: new Date(),
  }).where(and(eq(adminSetReleaseCards.jobId, jobId), eq(adminSetReleaseCards.cardKey, cardKey)));
}

async function markCard(jobId: string, cardKey: string, status: "pass" | "held", patch: {
  reason?: string | null;
  cardId?: string | null;
  sourceSha?: string | null;
  nameBox?: unknown;
  maskFilename?: string | null;
  insertedByJob?: boolean;
}): Promise<void> {
  await db.update(adminSetReleaseCards).set({
    status,
    reason: patch.reason ?? null,
    ...(patch.cardId ? { cardId: patch.cardId } : {}),
    ...(patch.sourceSha ? { sourceSha: patch.sourceSha } : {}),
    ...(patch.nameBox ? { nameBox: patch.nameBox } : {}),
    ...(patch.maskFilename ? { maskFilename: patch.maskFilename } : {}),
    ...(patch.insertedByJob !== undefined ? { insertedByJob: patch.insertedByJob } : {}),
    updatedAt: new Date(),
  }).where(and(eq(adminSetReleaseCards.jobId, jobId), eq(adminSetReleaseCards.cardKey, cardKey)));
}

async function ensurePlayable(set: ReleaseSetTarget, item: ReleaseChecklistCard): Promise<{ id: string; inserted: boolean }> {
  if (item.existingCardId) {
    const [row] = await db.select({ id: playableCards.id }).from(playableCards).where(and(
      eq(playableCards.id, item.existingCardId),
      eq(playableCards.gameSetId, set.id),
    )).limit(1);
    if (row) return { id: row.id, inserted: false };
  }
  const [bySupplier] = await db.select({ id: playableCards.id }).from(playableCards).where(and(
    eq(playableCards.gameSetId, set.id),
    eq(playableCards.cardhedgeCardId, item.supplierId),
  )).limit(1);
  if (bySupplier) return { id: bySupplier.id, inserted: false };
  const id = randomUUID();
  await db.insert(playableCards).values({
    id,
    gameSetId: set.id,
    cardhedgeCardId: item.supplierId,
    player: item.player,
    number: item.number,
    set: set.setName,
    imageUrl: item.imageUrl,
    category: set.sport,
    isPlayable: false,
    // false means a failed silhouette scan and the public count excludes it.
    // This row has not been scanned. null is pending and stays eligible.
    contentVerified: null,
    quarantineStatus: "OK",
    proposedUnplayable: false,
    imageReviewStatus: "unreviewed",
  });
  return { id, inserted: true };
}

async function processCard(jobId: string, set: ReleaseSetTarget, item: ReleaseChecklistCard, deps: ReleaseDeps): Promise<void> {
  await markFetching(jobId, item.key);
  const profile = getMaskProfile(buildSetMaskHint(set), set.id);
  let cardId = item.existingCardId;
  let inserted = false;
  try {
    const bound = cardId ? await ensurePlayable(set, item) : null;
    if (bound) { cardId = bound.id; inserted = bound.inserted; }
    if (cardId) {
      const ready = await deps.existingReadyMask(set, { ...item, existingCardId: cardId });
      if (ready) {
        await markCard(jobId, item.key, "pass", { reason: "existing_ready_mask", cardId, maskFilename: ready.filename, insertedByJob: inserted });
        return;
      }
      const prior = deps.priorRefusal(cardId);
      if (prior) {
        await markCard(jobId, item.key, "held", { reason: "existing_mask_refusal", cardId, insertedByJob: inserted });
        return;
      }
      if (isBlockedCard(set.id, item.player, { id: cardId, number: item.number, variant: "base" }, { ignoreHold: true })) {
        await markCard(jobId, item.key, "held", { reason: "blocked_mask_id", cardId, insertedByJob: inserted });
        return;
      }
    }
    if (!item.imageUrl.startsWith("https://")) {
      if (!cardId) {
        const created = await ensurePlayable(set, item);
        cardId = created.id;
        inserted = created.inserted;
      }
      await markCard(jobId, item.key, "held", { reason: "source_unavailable", cardId, insertedByJob: inserted });
      return;
    }
    const bytes = await deps.fetchSource(item);
    if (!bytes || bytes.length === 0) {
      if (!cardId) {
        const created = await ensurePlayable(set, item);
        cardId = created.id;
        inserted = created.inserted;
      }
      await markCard(jobId, item.key, "held", { reason: "source_unavailable", cardId, insertedByJob: inserted });
      return;
    }
    const sourceSha = sha(bytes);
    const facts = await deps.inspectSource(bytes, item);
    if (!cardId) {
      const created = await ensurePlayable(set, item);
      cardId = created.id;
      inserted = created.inserted;
    }
    if (facts.ocrError) {
      await markCard(jobId, item.key, "held", { reason: facts.ocrError, cardId, sourceSha, insertedByJob: inserted });
      return;
    }
    const quality = classifySource({
      width: facts.width,
      height: facts.height,
      byteLength: bytes.length,
      imageUrl: item.imageUrl,
      ocrText: facts.ocrText,
      expectedBrand: set.brand,
      expectedYear: set.year,
      supplierSet: item.supplierSet,
      supplierYear: item.supplierYear,
      supplierBrand: item.supplierBrand,
    });
    if (!quality.ok) {
      await markCard(jobId, item.key, "held", { reason: quality.reason, cardId, sourceSha, insertedByJob: inserted });
      return;
    }
    const dedicated = dedicatedNameRegions(profile);
    const confirming = profile.id === DONRUSS_1988_PROFILE_ID
      ? DONRUSS_1988_REGIONS.map((region) => ({ ...region }))
      : profile.id === TOPPS_1991_PROFILE_ID
        ? TOPPS_1991_REGIONS.map((region) => ({ ...region }))
        : profile.id === FLEER_1988_PROFILE_ID
          ? FLEER_1988_REGIONS.map((region) => ({ ...region }))
          : profile.id === FLEER_1990_PROFILE_ID
            ? FLEER_1990_REGIONS.map((region) => ({ ...region }))
            : profile.id === FLEER_1991_PROFILE_ID
              ? FLEER_1991_REGIONS.map((region) => ({ ...region }))
              : profile.id === DONRUSS_1986_PROFILE_ID
                ? DONRUSS_1986_REGIONS.map((region) => ({ ...region }))
                : profile.id === DONRUSS_1990_PROFILE_ID
                  ? DONRUSS_1990_REGIONS.map((region) => ({ ...region }))
                  : profile.id === DONRUSS_1991_PROFILE_ID
                    ? DONRUSS_1991_REGIONS.map((region) => ({ ...region }))
                    : profile.id === UPPER_DECK_1989_PROFILE_ID
                      ? UPPER_DECK_1989_REGIONS.map((region) => ({ ...region }))
                      : profile.id === UPPER_DECK_1990_PROFILE_ID
                        ? UPPER_DECK_1990_REGIONS.map((region) => ({ ...region }))
                        : null;
    let boxes = facts.boxes;
    if (confirming && !boxes.some((box) => nameTokenHits(item.player, box.text))) {
      for (const region of confirming) {
        try {
          const extra = await ocrNamePlate(bytes, region);
          boxes = boxes.concat(extra);
          if (extra.some((box) => nameTokenHits(item.player, box.text))) break;
        } catch {
          // keep whatever boxes were already read
        }
      }
    }
    let detected = detectNameMask({
      boxes,
      imageWidth: facts.width,
      imageHeight: facts.height,
      playerName: item.player,
      profileAnchor: profile.nameAnchor,
      year: set.year,
      brand: set.brand,
      dedicatedRegions: confirming ? null : dedicated,
      confirmingRegions: confirming,
    });
    if (!detected.ok && profile.id === DONRUSS_1990_PROFILE_ID && await donruss1990HeaderScript(bytes)) {
      const top = DONRUSS_1990_REGIONS[0];
      if (top) {
        detected = {
          ok: true,
          regions: [{ ...top }],
          nameBox: { xPct: top.xPct, yPct: top.yPct, wPct: top.wPct, hPct: top.hPct },
        };
      }
    }
    if (!detected.ok) {
      await markCard(jobId, item.key, "held", { reason: detected.reason, cardId, sourceSha, insertedByJob: inserted });
      return;
    }
    if (isBlockedCard(set.id, item.player, { id: cardId, number: item.number, variant: "base" }, { ignoreHold: true })) {
      await markCard(jobId, item.key, "held", { reason: "blocked_mask_id", cardId, sourceSha, insertedByJob: inserted });
      return;
    }
    if (!dedicated && !confirming && profile.id === "default" && isMissingExpansionId(set.id)) {
      await markCard(jobId, item.key, "held", {
        reason: "unprofiled_name_plate", cardId, sourceSha, nameBox: detected.nameBox, insertedByJob: inserted,
      });
      return;
    }
    const baked = await deps.bake({
      cardId,
      imageUrl: item.imageUrl,
      playerName: item.player,
      setHint: buildSetMaskHint(set),
      gameSetId: set.id,
      sourceBuffer: bytes,
    });
    if (!baked || baked.regions.length === 0) {
      await markCard(jobId, item.key, "held", { reason: "mask_refused", cardId, sourceSha, nameBox: detected.nameBox, insertedByJob: inserted });
      return;
    }
    if (!dedicated && !confirming && isDefaultBottomPlaque(baked.regions)) {
      await markCard(jobId, item.key, "held", {
        reason: "unprofiled_name_plate", cardId, sourceSha, nameBox: detected.nameBox, maskFilename: baked.filename, insertedByJob: inserted,
      });
      return;
    }
    const geometryOk = dedicated
      ? sameMaskRegions(baked.regions, dedicated)
      : confirming
        ? (() => {
          const hit = platesCoveringNameBox(confirming, detected.nameBox);
          return hit.length > 0 && sameMaskRegions(baked.regions, hit);
        })()
      : !(detected.nameBox.yPct + detected.nameBox.hPct / 2 < 40 && baked.regions.every(isFixedBottomSlab))
        && regionsCoverNameBox(baked.regions, detected.nameBox);
    if (!geometryOk) {
      const missedTop = !dedicated && detected.nameBox.yPct + detected.nameBox.hPct / 2 < 40 && baked.regions.every(isFixedBottomSlab);
      await markCard(jobId, item.key, "held", {
        reason: missedTop ? "fixed_bottom_mask" : "name_box_uncovered",
        cardId, sourceSha, nameBox: detected.nameBox, maskFilename: baked.filename, insertedByJob: inserted,
      });
      return;
    }
    const leak = judgeMaskedLeak({
      words: baked.words,
      playerName: item.player,
      signature: item.signature,
      regions: baked.regions,
      nameBox: detected.nameBox,
    });
    if (!leak.pass) {
      await markCard(jobId, item.key, "held", {
        reason: leak.reason, cardId, sourceSha, nameBox: detected.nameBox, maskFilename: baked.filename, insertedByJob: inserted,
      });
      return;
    }
    await markCard(jobId, item.key, "pass", {
      reason: null, cardId, sourceSha, nameBox: detected.nameBox, maskFilename: baked.filename, insertedByJob: inserted,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 180) : "preparation_failed";
    await markCard(jobId, item.key, "held", { reason: `preparation_failed:${reason}`, cardId, insertedByJob: inserted });
  }
}

async function wipeGuard(jobId: string, setId: string, deps: ReleaseDeps): Promise<string | null> {
  const cards = await db.select({
    status: adminSetReleaseCards.status,
    cardId: adminSetReleaseCards.cardId,
  }).from(adminSetReleaseCards).where(eq(adminSetReleaseCards.jobId, jobId));
  const passCount = cards.filter((card) => card.status === "pass").length;
  if (passCount === 0) return "Prepare refused: 0 cards passed, so publish cannot change this set.";
  const eligible = new Set(await deps.eligibleCardIds(setId));
  if (eligible.size === 0) return null;
  const heldEligible = cards.filter((card) => card.status === "held" && card.cardId && eligible.has(card.cardId)).length;
  if (heldEligible / eligible.size > WIPE_HOLD_FRACTION) {
    return `Prepare refused: ${heldEligible} of ${eligible.size} cards that are dealable now would be held (more than 10%). Publish is blocked so live cards stay as they are.`;
  }
  return null;
}

async function tryLock(jobId: string): Promise<boolean> {
  try {
    const result = await db.execute(sql`SELECT pg_try_advisory_lock(hashtext(${`set-release:${jobId}`})) AS acquired`);
    const rows = (result as { rows?: Array<{ acquired?: boolean }> }).rows ?? (Array.isArray(result) ? result as Array<{ acquired?: boolean }> : []);
    return rows[0]?.acquired !== false;
  } catch {
    return true;
  }
}

async function unlock(jobId: string): Promise<void> {
  await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${`set-release:${jobId}`}))`).catch(() => undefined);
}

export async function runReleaseJob(jobId: string, deps: ReleaseDeps): Promise<void> {
  if (running.has(jobId)) return;
  running.add(jobId);
  let locked = false;
  try {
    locked = await tryLock(jobId);
    if (!locked) return;
    const [job] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.id, jobId)).limit(1);
    if (!job || job.status === "refused" || job.status === "complete") return;
    const [setRow] = await db.select().from(gameSets).where(eq(gameSets.id, job.setId)).limit(1);
    if (!setRow || isDaily5ExpansionExcluded(setRow.id)) {
      await db.update(adminSetReleaseJobs).set({ status: "refused", error: "1991 Upper Deck stays blocked", finishedAt: new Date(), updatedAt: new Date() }).where(eq(adminSetReleaseJobs.id, jobId));
      return;
    }
    const set: ReleaseSetTarget = {
      id: setRow.id, year: setRow.year, brand: setRow.brand, sport: setRow.sport, setName: setRow.setName, sourceKind: job.sourceKind === "registry" ? "registry" : "catalog",
    };
    await db.update(adminSetReleaseJobs).set({ status: "running", updatedAt: new Date() }).where(eq(adminSetReleaseJobs.id, jobId));
    const open = await db.select().from(adminSetReleaseCards).where(and(
      eq(adminSetReleaseCards.jobId, jobId),
      inArray(adminSetReleaseCards.status, ["pending", "fetching"]),
    ));
    const checklist = await deps.loadChecklist(set);
    const byKey = new Map(checklist.map((card) => [card.key, card]));
    await mapPool(open, RELEASE_CONCURRENCY, async (row) => {
      const item = byKey.get(row.cardKey) ?? {
        key: row.cardKey,
        supplierId: row.cardKey,
        player: row.player,
        number: row.number,
        imageUrl: "",
        signature: null,
        supplierSet: null,
        supplierYear: null,
        supplierBrand: null,
        existingCardId: row.cardId,
      };
      try {
        await processCard(jobId, set, item, deps);
      } catch {
        await markCard(jobId, row.cardKey, "held", { reason: "preparation_failed", cardId: row.cardId }).catch(() => undefined);
      }
      await refreshCounts(jobId);
    });
    const [left] = await db.select({ n: sql<number>`count(*)::int` }).from(adminSetReleaseCards).where(and(
      eq(adminSetReleaseCards.jobId, jobId),
      inArray(adminSetReleaseCards.status, ["pending", "fetching"]),
    ));
    const done = (left?.n ?? 0) === 0;
    await refreshCounts(jobId);
    const guard = done ? await wipeGuard(jobId, set.id, deps) : null;
    await db.update(adminSetReleaseJobs).set({
      status: !done ? "running" : guard ? "refused" : "complete",
      error: guard,
      finishedAt: done ? new Date() : null,
      updatedAt: new Date(),
    }).where(eq(adminSetReleaseJobs.id, jobId));
  } finally {
    if (locked) await unlock(jobId);
    running.delete(jobId);
  }
}

export interface LatestReleaseJobRecord {
  id: string;
  setId: string;
  status: "queued" | "running" | "complete" | "refused";
  passCount: number;
  heldCount: number;
  processed: number;
  total: number;
  error: string | null;
  activeManifestVersion: number;
  /** True when the active manifest was written by this job. */
  published: boolean;
  newest: true;
}

/** Newest job for a set. A newer row, including a queued or refused run, is the one returned. */
export async function loadLatestReleaseJob(setId: string): Promise<LatestReleaseJobRecord | null> {
  const [job] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.setId, setId)).orderBy(desc(adminSetReleaseJobs.createdAt), desc(adminSetReleaseJobs.id)).limit(1);
  if (!job) return null;
  const [live] = await db.select({
    version: adminSetReleaseManifests.version,
    jobId: adminSetReleaseManifests.jobId,
  }).from(adminSetReleaseManifests).where(and(
    eq(adminSetReleaseManifests.setId, setId),
    isNull(adminSetReleaseManifests.revokedAt),
  )).limit(1);
  return {
    id: job.id,
    setId: job.setId,
    status: job.status as LatestReleaseJobRecord["status"],
    passCount: job.passCount,
    heldCount: job.heldCount,
    processed: job.processedCount,
    total: job.totalCount,
    error: job.error,
    activeManifestVersion: live?.version ?? 0,
    published: live?.jobId === job.id,
    newest: true,
  };
}

/** Postgres 23505 on the request id. A second click must not surface that as a 500. */
export function isReleaseRequestConflict(error: unknown): boolean {
  const value = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const code = value?.code ?? value?.cause?.code;
  const constraint = value?.constraint ?? value?.cause?.constraint;
  return code === "23505" && (!constraint || constraint === "uq_admin_set_release_request");
}

function adoptReleaseJob(job: { id: string; requestId: string; status: string }, input: { schedule?: "background" | "inline" | "none" }, deps: ReleaseDeps) {
  // The in-memory set is this process. A second call while that run is in
  // flight would only hit the guard inside runReleaseJob, so skip the call.
  if (running.has(job.id)) {
    return Promise.resolve({ ok: true as const, jobId: job.id, requestId: job.requestId, resumed: true, status: job.status });
  }
  if (input.schedule === "inline") return runReleaseJob(job.id, deps).then(() => ({
    ok: true as const, jobId: job.id, requestId: job.requestId, resumed: true, status: job.status,
  }));
  if (input.schedule !== "none") void runReleaseJob(job.id, deps);
  return Promise.resolve({ ok: true as const, jobId: job.id, requestId: job.requestId, resumed: true, status: job.status });
}

export async function startReleaseJob(input: {
  requestId: string;
  set: ReleaseSetTarget;
  actor: string;
  schedule?: "background" | "inline" | "none";
}, deps: ReleaseDeps): Promise<{ ok: true; jobId: string; requestId: string; resumed: boolean; status: string } | { ok: false; status: number; error: string; code: string }> {
  if (isDaily5ExpansionExcluded(input.set.id) || expansionTargetById(input.set.id)?.id === "cd597562-5b8f-5517-aca0-38b04f443747") {
    return { ok: false, status: 409, error: "1991 Upper Deck stays blocked", code: "ud_stopped" };
  }
  const ratio = deps.diskUseRatio();
  if (diskIsFull(ratio)) {
    return { ok: false, status: 409, error: "The mask volume is 80% or more full. Free space, then start again.", code: "disk_full" };
  }
  let requestId = input.requestId;
  const [existing] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.requestId, requestId)).limit(1);
  if (existing) {
    if (existing.setId !== input.set.id) return { ok: false, status: 409, error: "Request belongs to another set", code: "request_set_mismatch" };
    if (existing.status === "running" || existing.status === "queued") return adoptReleaseJob(existing, input, deps);
    // A finished job must not be replayed. The request id is unique, so the fresh run gets a new one.
    requestId = randomUUID();
  }
  const [live] = await db.select().from(adminSetReleaseJobs).where(and(
    eq(adminSetReleaseJobs.setId, input.set.id),
    eq(adminSetReleaseJobs.status, "running"),
  )).orderBy(desc(adminSetReleaseJobs.updatedAt)).limit(1);
  if (live) {
    if (!releasePrepareIsStale(live.updatedAt)) {
      return { ok: false, status: 409, error: "A prepare is already running for this set.", code: "prepare_running" };
    }
    return adoptReleaseJob(live, input, deps);
  }
  const [queued] = await db.select().from(adminSetReleaseJobs).where(and(
    eq(adminSetReleaseJobs.setId, input.set.id),
    eq(adminSetReleaseJobs.status, "queued"),
  )).orderBy(desc(adminSetReleaseJobs.createdAt)).limit(1);
  if (queued) return adoptReleaseJob(queued, input, deps);
  const [active] = await db.select({ version: adminSetReleaseManifests.version }).from(adminSetReleaseManifests).where(and(
    eq(adminSetReleaseManifests.setId, input.set.id),
    isNull(adminSetReleaseManifests.revokedAt),
  )).limit(1);
  const checklist = await deps.loadChecklist(input.set);
  if (checklist.length === 0) return { ok: false, status: 422, error: "No checklist cards to prepare", code: "empty_checklist" };
  if (checklist.length > RELEASE_CARD_CAP) return { ok: false, status: 422, error: "This set exceeds the 2,500-card preparation limit", code: "too_many_cards" };
  const keys = new Set<string>();
  for (const card of checklist) {
    if (!card.key || keys.has(card.key)) return { ok: false, status: 422, error: "Checklist keys must be unique", code: "duplicate_key" };
    keys.add(card.key);
  }
  const jobId = randomUUID();
  try {
    await db.insert(adminSetReleaseJobs).values({
      id: jobId,
      requestId,
      setId: input.set.id,
      sourceKind: input.set.sourceKind,
      status: "queued",
      totalCount: checklist.length,
      diskUseRatio: ratio,
      activeManifestVersion: active?.version ?? 0,
      createdBy: input.actor,
    });
  } catch (error) {
    if (!isReleaseRequestConflict(error)) throw error;
    const [holder] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.requestId, requestId)).limit(1);
    if (!holder || holder.setId !== input.set.id) {
      return { ok: false, status: 409, error: "Request belongs to another set", code: "request_set_mismatch" };
    }
    if (holder.status === "running" || holder.status === "queued") return adoptReleaseJob(holder, input, deps);
    return startReleaseJob({ ...input, requestId: randomUUID() }, deps);
  }
  await db.insert(adminSetReleaseCards).values(checklist.map((card) => ({
    id: randomUUID(),
    jobId,
    setId: input.set.id,
    cardKey: card.key,
    cardId: card.existingCardId,
    player: card.player,
    number: card.number,
    status: "pending" as const,
    insertedByJob: false,
  })));
  if (input.schedule === "inline") await runReleaseJob(jobId, deps);
  else if (input.schedule !== "none") void runReleaseJob(jobId, deps);
  return { ok: true, jobId, requestId, resumed: false, status: "queued" };
}
