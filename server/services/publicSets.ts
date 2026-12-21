/**
 * Public /sets index: integrated active sets the game can deal.
 * UGC (is_user_created) is never listed. Publishing is closed.
 */
import type { Request, Response } from "express";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { normalizePlaySetsSetRef, playSetsDashedUuid, playSetsSlugIdPrefix } from "@shared/playSetsShare";
import { addPackptsDays, getPackptsDayKey } from "@shared/packptsDay";
import { publicSetShareUrl } from "@shared/setCoverUrl";
import { contentAssets, gameSets, users } from "@shared/schema";
import { db } from "../db";
import { registerBackgroundTimer, runBackgroundTick } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";
import { setIdPrefixFromShareSlug } from "../contentFactory/makerShareSlug";
import { userSetPlayCountSql } from "../routes/userSetCounts";
import { createdAtToIso, sanitizeCoverCardUrls } from "../routes/userSetPreview";
import { MAKING_LAYER_EVENTS, logMakingLayerEvent, requestUserId } from "./makingLayerEvents";
import {
  PUBLIC_SET_MIN_ELIGIBLE_CARDS,
  dedupeSetsByNameYearSport,
  eligiblePlayableCardCountSql,
  eligibleCountsForSetIds,
} from "./playableSetEligibility";
import { currentHeldSetIds, ensureHeldSets, isHeldSet } from "../config/heldSets";
import { releasedExpansionIdForSlug } from "./baseballExpansion/daily5Enrollment";
import { PUBLIC_SET_CATALOG_LIMIT } from "../lib/publicSetCatalog";
import { invalidateSetsIndexDocument, warmSetsIndexPayload } from "../lib/spaIndexHtml";
import { setsCoversDisabled } from "../lib/setsCoversDisabled";
import { applySetDisplayTitle, applySetYear } from "@shared/setDisplayOverride";
import { readyMaskedCovers } from "./setCovers";

/** One pass over completed sessions. A correlated count per set re-read that table for every row. */
async function playCountsBySetId(setIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (setIds.length === 0) return out;
  const rows = await db.execute<{ set_id: string | null; n: number }>(sql`
    SELECT (questions->0->'card'->>'gameSetId') AS set_id, COUNT(*)::int AS n
    FROM game_sessions
    WHERE status = 'completed'
      AND (questions->0->'card'->>'gameSetId') IN (${sql.join(setIds.map((id) => sql`${id}`), sql`, `)})
    GROUP BY 1
  `);
  for (const row of (rows as { rows?: Array<{ set_id?: string | null; n?: number }> }).rows ?? []) {
    if (row.set_id) out.set(row.set_id, Number(row.n) || 0);
  }
  return out;
}

export interface PublicSetListRow {
  id: string;
  setName: string;
  sport: string;
  brand: string;
  year: number;
  makerNote: string | null;
  createdAt: string | null;
  makerUsername: string | null;
  isUserCreated: boolean;
  cardCount: number;
  playCount: number;
  shareImageUrl?: string;
  coverCardUrls: string[];
  /** Per-slot cache versions for coverCardUrls (hash prefixes). */
  coverVersions?: string[];
}

export function parseSetsListQuery(query: { limit?: unknown; offset?: unknown }): { limit: number; offset: number } {
  const limit = Math.min(Number(query.limit) || PUBLIC_SET_CATALOG_LIMIT, PUBLIC_SET_CATALOG_LIMIT);
  const offset = Number(query.offset) || 0;
  return {
    limit: limit < 1 ? PUBLIC_SET_CATALOG_LIMIT : limit,
    offset: offset < 0 ? 0 : offset,
  };
}

/** The shelf page GET /api/sets?limit=50 returns. Sitemap, llms.txt, and /daily use this. */
export async function listPublicSetCatalog(): Promise<PublicSetListRow[]> {
  return listIntegratedPublicSets({ limit: PUBLIC_SET_CATALOG_LIMIT, offset: 0 });
}

/**
 * A stale page is served immediately. One refresh runs in the background.
 * Publish and quarantine clear the page before the call returns. The refill
 * starts only after that clear, so a list loaded during the hold refresh
 * cannot be the one the next reload paints.
 */
const PUBLIC_LIST_TTL_MS = 15_000;
const publicListCache = new Map<string, { at: number; rows: PublicSetListRow[] }>();
const publicListInflight = new Map<string, Promise<PublicSetListRow[]>>();
let publicListGeneration = 0;

function publicListKey(opts: { limit: number; offset: number }): string {
  return `${opts.limit}:${opts.offset}`;
}

function refreshPublicSetList(opts: { limit: number; offset: number }): Promise<PublicSetListRow[]> {
  const key = publicListKey(opts);
  const existing = publicListInflight.get(key);
  if (existing) return existing;
  const generation = publicListGeneration;
  const job = loadIntegratedPublicSets(opts).then((rows) => {
    if (generation === publicListGeneration) publicListCache.set(key, { at: Date.now(), rows });
    return rows;
  }).finally(() => {
    if (publicListInflight.get(key) === job) publicListInflight.delete(key);
  });
  publicListInflight.set(key, job);
  return job;
}

export function invalidatePublicSetListCache(): void {
  publicListGeneration += 1;
  publicListCache.clear();
  publicListInflight.clear();
  // Synchronous. A dynamic import left the previous inlined list in place for
  // one request, and the shelf paints that JSON with no fetch.
  invalidateSetsIndexDocument();
}

/** Start the catalog refill only after the hold list matches the publish. */
export function warmPublicSetList(): void {
  if (process.env.VITEST === "true") return;
  publicListGeneration += 1;
  publicListCache.clear();
  publicListInflight.clear();
  invalidateSetsIndexDocument();
  void refreshPublicSetList({ limit: PUBLIC_SET_CATALOG_LIMIT, offset: 0 });
  warmSetsIndexPayload();
}

export async function listIntegratedPublicSets(opts: { limit: number; offset: number }): Promise<PublicSetListRow[]> {
  if (process.env.VITEST === "true") return loadIntegratedPublicSets(opts);
  const hit = publicListCache.get(publicListKey(opts));
  if (hit && Date.now() - hit.at < PUBLIC_LIST_TTL_MS) return hit.rows;
  if (hit) {
    void refreshPublicSetList(opts);
    return hit.rows;
  }
  return refreshPublicSetList(opts);
}

/** Boot and a timer keep the catalog page warm so a visitor never runs the cold build. */
export function startPublicSetListWarmer(intervalMs = 10_000): void {
  const warm = async () => {
    if (isShuttingDown()) return;
    const { refreshReadyDonrussCardIds } = await import("../masking/donrussReadiness");
    const { refreshReadyMaskedCardIds } = await import("./setCovers");
    await refreshReadyDonrussCardIds().catch(() => {});
    await refreshReadyMaskedCardIds().catch(() => {});
    if (isShuttingDown()) return;
    await listIntegratedPublicSets({ limit: PUBLIC_SET_CATALOG_LIMIT, offset: 0 });
  };
  runBackgroundTick(warm);
  registerBackgroundTimer(setInterval(() => { runBackgroundTick(warm); }, intervalMs)).unref();
}

async function loadIntegratedPublicSets(opts: { limit: number; offset: number }): Promise<PublicSetListRow[]> {
  // The first catalog read after boot must wait for the Donruss ready list.
  // readyDonrussCardIds() returns [] until that scan finishes, which drops
  // 1987 Donruss from the public shelf and the SEO cache then holds the short list.
  const { refreshReadyDonrussCardIds } = await import("../masking/donrussReadiness");
  await refreshReadyDonrussCardIds().catch(() => {});
  await ensureHeldSets();
  const heldIds = currentHeldSetIds();
  const rows = await db
    .select({
      id: gameSets.id,
      setName: gameSets.setName,
      sport: gameSets.sport,
      brand: gameSets.brand,
      year: gameSets.year,
      makerNote: gameSets.makerNote,
      createdAt: gameSets.createdAt,
      makerUsername: users.username,
      isUserCreated: gameSets.isUserCreated,
    })
    .from(gameSets)
    .leftJoin(users, eq(users.id, gameSets.createdByUserId))
    .where(and(
      eq(gameSets.isActive, true),
      eq(gameSets.isUserCreated, false),
      ...(heldIds.length > 0 ? [notInArray(gameSets.id, [...heldIds])] : []),
    ))
    .orderBy(asc(gameSets.year), asc(gameSets.setName));
  const setIds = rows.map((row) => row.id);
  const [counts, plays] = await Promise.all([
    eligibleCountsForSetIds(setIds),
    playCountsBySetId(setIds),
  ]);

  const { kept } = dedupeSetsByNameYearSport(
    rows.map((row) => ({
      ...row,
      cardCount: counts.get(row.id) ?? 0,
      playCount: plays.get(row.id) ?? 0,
    })),
  );

  const eligible = kept
    .filter((row) => row.cardCount >= PUBLIC_SET_MIN_ELIGIBLE_CARDS)
    .sort((a, b) => {
      const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bt - at;
    });

  const page = eligible.slice(opts.offset, opts.offset + opts.limit);
  if (page.length === 0) return [];

  const ids = page.map((row) => row.id);
  const covers = new Map<string, string[]>();
  const coverVersions = new Map<string, string[]>();
  const shares = new Map<string, string | undefined>();
  if (!setsCoversDisabled()) {
    const [coverMap, shareRows] = await Promise.all([
      readyMaskedCovers(ids),
      db
        .select({
          sourceEventId: contentAssets.sourceEventId,
          metadata: contentAssets.metadata,
        })
        .from(contentAssets)
        .where(and(
          eq(contentAssets.assetType, "MAKER_SHARE_CARD"),
          inArray(contentAssets.sourceEventId, ids.map((id) => `maker_set_${id}`)),
        )),
    ]);
    for (const [setId, c] of coverMap) { covers.set(setId, c.urls); coverVersions.set(setId, c.versions); }
    for (const asset of shareRows) {
      if (!asset.sourceEventId) continue;
      const setId = asset.sourceEventId.replace(/^maker_set_/, "");
      const url = publicSetShareUrl((asset.metadata as { imageUrl?: string } | null)?.imageUrl);
      if (url) shares.set(setId, url);
    }
  }

  return page.map((row) => {
    const coverCardUrls = sanitizeCoverCardUrls(covers.get(row.id) ?? []);
    const shareImageUrl = coverCardUrls.length > 0 ? shares.get(row.id) : undefined;
    return {
      id: row.id,
      setName: applySetDisplayTitle(row.id, row.setName),
      sport: row.sport,
      brand: row.brand,
      year: applySetYear(row.id, row.year) as typeof row.year,
      makerNote: row.makerNote,
      createdAt: createdAtToIso(row.createdAt),
      makerUsername: row.makerUsername ?? null,
      isUserCreated: false,
      cardCount: row.cardCount,
      playCount: row.playCount,
      ...(shareImageUrl ? { shareImageUrl } : {}),
      coverCardUrls,
      ...(coverCardUrls.length > 0 && (coverVersions.get(row.id)?.length ?? 0) === coverCardUrls.length ? { coverVersions: coverVersions.get(row.id) } : {}),
    };
  });
}

export async function handlePublicSetsIndex(req: Request, res: Response): Promise<void> {
  try {
    const sets = await listIntegratedPublicSets(parseSetsListQuery(req.query));
    res.json(setsCoversDisabled() ? { sets, coversDisabled: true } : { sets });
  } catch (error) {
    console.error("[Sets] GET /api/sets error:", error);
    res.status(500).json({ error: "Failed to list sets" });
  }
}

function publicSetColumns() {
  return {
    id: gameSets.id,
    setName: gameSets.setName,
    sport: gameSets.sport,
    brand: gameSets.brand,
    year: gameSets.year,
    makerNote: gameSets.makerNote,
    isUserCreated: gameSets.isUserCreated,
    createdByUserId: gameSets.createdByUserId,
    coCreatorUserId: gameSets.coCreatorUserId,
    createdAt: gameSets.createdAt,
    cardCount: eligiblePlayableCardCountSql(),
    playCount: userSetPlayCountSql,
    makerUsername: sql<string | null>`(SELECT username FROM users WHERE id = ${gameSets.createdByUserId})`,
    coCreatorUsername: sql<string | null>`(SELECT username FROM users WHERE id = ${gameSets.coCreatorUserId})`,
  };
}

export async function handlePublicSetDetail(req: Request, res: Response): Promise<void> {
  try {
    await ensureHeldSets();
    const { id } = req.params;
    const setRef = normalizePlaySetsSetRef(id) ?? id;
    const dashedId = playSetsDashedUuid(setRef);
    const [set] = await db.select(publicSetColumns()).from(gameSets).where(eq(gameSets.id, dashedId ?? setRef)).limit(1);

    let resolved = set;
    if (!resolved) {
      const prefix = playSetsSlugIdPrefix(setRef) ?? setIdPrefixFromShareSlug(id);
      if (prefix) {
        const [bySlug] = await db.select(publicSetColumns()).from(gameSets)
          .where(sql`replace(${gameSets.id}, '-', '') like ${prefix + "%"}`)
          .limit(1);
        resolved = bySlug;
      }
    }
    if (!resolved) {
      const releasedId = await releasedExpansionIdForSlug(setRef);
      if (releasedId) {
        const [byRegistry] = await db.select(publicSetColumns()).from(gameSets)
          .where(eq(gameSets.id, releasedId))
          .limit(1);
        resolved = byRegistry;
      }
    }

    if (!resolved || isHeldSet(resolved.id)) {
      res.status(404).json({ error: "Set not found" });
      return;
    }

    if (resolved.isUserCreated) {
      logMakingLayerEvent(MAKING_LAYER_EVENTS.setViewed, requestUserId(req as any), {
        setId: resolved.id,
        isUserCreated: true,
      });
    }

    const coversOff = setsCoversDisabled();
    let shareImageUrl: string | undefined;
    let previewCards: Array<{ imageUrl: string; year: number | null }> = [];
    let coverVersions: string[] | undefined;
    if (!coversOff) {
      const [asset] = await db.select({ metadata: contentAssets.metadata })
        .from(contentAssets)
        .where(eq(contentAssets.sourceEventId, `maker_set_${resolved.id}`))
        .limit(1);
      shareImageUrl = publicSetShareUrl((asset?.metadata as { imageUrl?: string } | null)?.imageUrl);

      const cover = (await readyMaskedCovers([resolved.id])).get(resolved.id);
      const coverUrls = cover?.urls ?? [];
      const year = typeof resolved.year === "number" ? resolved.year : null;
      previewCards = coverUrls.map((imageUrl) => ({ imageUrl, year }));
      if (coverUrls.length === 0) shareImageUrl = undefined;
      if (coverUrls.length > 0 && cover?.versions.length === coverUrls.length) coverVersions = cover.versions;
    }

    const viewerId = requestUserId(req as any);
    let playedToday = false;
    if (viewerId) {
      const today = getPackptsDayKey();
      const tomorrow = addPackptsDays(today, 1);
      const played = await db.execute(sql`
        SELECT 1 AS hit
        FROM game_sessions
        WHERE user_id = ${viewerId}
          AND status = 'completed'
          AND (questions->0->'card'->>'gameSetId') = ${resolved.id}
          AND completed_at IS NOT NULL
          AND completed_at >= ${today}
          AND completed_at < ${tomorrow}
        LIMIT 1
      `);
      playedToday = played.rows.length > 0;
    }

    res.json({
      ...resolved,
      shareImageUrl,
      previewCards,
      playedToday,
      ...(coverVersions ? { coverVersions } : {}),
      ...(coversOff ? { coversDisabled: true } : {}),
    });
  } catch (error) {
    console.error("[Sets] GET /api/sets/:id error:", error);
    res.status(500).json({ error: "Failed to get set" });
  }
}
