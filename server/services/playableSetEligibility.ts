import { managedReadyIds } from "./setLifecycle";
/**
 * Cards a solo deal will actually serve.
 * Shared by GET /api/playable-sets, GET /api/sets, GET /api/sets/:id cardCount,
 * and getRandomCardsFromSet so the shelf count and the dealt stack stay the same.
 *
 * Correlated counts must name `game_sets.id` as an identifier. Interpolating
 * the drizzle column rebinds it as a parameter and counts 0.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { gameSets, playableCards } from "@shared/schema";
import { db } from "../db";
import { cardNotBlockedSql, type BlocklistSqlOpts } from "../lib/cardBlocklist";
import { maskRefusalStillClearSql, refusedAtCurrentMask } from "../masking/maskDealRefusal";
import { subsetStillUnverified } from "../masking/subsetQuarantine";

import { dealWitnessSql } from "../masking/dealWitness";
import { donrussMaskReadySql } from "../masking/donrussReadiness";

import { topps1988MaskReadySql } from "../masking/topps1988Readiness";

export { refusedAtCurrentMask };

/** playQuestionCount floor. Sets under this are not a public shelf row. */
export const PUBLIC_SET_MIN_ELIGIBLE_CARDS = 5;

type CardAlias = "pc" | "playable_cards";

/**
 * A post-bake name leak sets blocked_reason and drops is_playable.
 * `mask_name_uncovered` is the plate check, including `name_plate_unresolved`
 * on the `{cardId}_${CURRENT_MASK_VERSION}.fail` sidecar. `name_visible_outside_mask`
 * is a surname read anywhere else on the baked JPEG. Enforce mode of the band
 * guard sets mask_band_oversized or mask_band_misplaced.
 * Deals exclude those reasons, and every current-version fail sidecar, so a
 * card cannot slip back in while is_playable is flipped true.
 * Report mode does not write the band reasons.
 */
export function maskNameStillCovered(alias: CardAlias): SQL {
  return sql`(${maskRefusalStillClearSql(alias)} AND ${topps1988MaskReadySql(alias)})`;
}

/**
 * Eligibility body for one card alias. Sport match is added by the caller
 * because the sport expression is either `game_sets.sport` or a bound value.
 */
export function eligibleDealFilter(alias: CardAlias, opts?: BlocklistSqlOpts, ignoreLifecycle = false, skipDealWitness = false): SQL {
  const a = alias;
  return sql`
    ${sql.raw(`${a}.is_playable`)} = true
    AND ${maskNameStillCovered(alias)}
    AND ${skipDealWitness ? sql`true` : dealWitnessSql(alias)}
    AND ${ignoreLifecycle ? sql`true` : managedSetCardReadySql(alias)}
    AND ${donrussMaskReadySql(alias)}
    AND (${sql.raw(`${a}.content_verified`)} IS NULL OR ${sql.raw(`${a}.content_verified`)} = true)
    AND ${sql.raw(`${a}.image_url`)} IS NOT NULL
    AND ${sql.raw(`${a}.image_url`)} <> ''
    AND ${sql.raw(`${a}.image_url`)} NOT LIKE '%null%'
    AND ${sql.raw(`${a}.image_url`)} LIKE 'https://%'
    AND ${sql.raw(`${a}.image_url`)} NOT LIKE '%s3.amazonaws.com/appforest_uf%05-Baseball%'
    AND ${sql.raw(`${a}.image_url`)} NOT LIKE '%s3.amazonaws.com/appforest_uf%05-Football%'
    AND ${sql.raw(`${a}.image_url`)} NOT LIKE '%s3.amazonaws.com/appforest_uf%05-Basketball%'
    AND ${sql.raw(`${a}.player`)} IS NOT NULL
    AND btrim(${sql.raw(`${a}.player`)}) <> ''
    AND (${sql.raw(`${a}.image_review_status`)} IS NULL OR ${sql.raw(`${a}.image_review_status`)} <> 'rejected')
    AND NOT (
      ${sql.raw(`${a}.quarantine_status`)} = 'QUARANTINED_ADMIN_REVIEW'
      AND ${sql.raw(`${a}.proposed_unplayable`)} = true
    )
    AND ${cardNotBlockedSql(alias, opts)}
    AND ${subsetStillUnverified(alias)}
    AND ${expansionReleaseDealSql(alias)}
    AND ${adminReleaseDealSql(alias)}
  `;
}

/**
 * Active admin-release members, matched to the card's own set inside the
 * subquery. No outer `game_set_id` reference: a correlated `arm.set_id =`
 * re-scanned that set's members once per card (about 1,600 loops and 32k
 * buffer reads on the live shelf, ~24s when those pages were not cached).
 *
 * A discovery cohort may be dealt only from its active release manifest.
 * Live sets have no cohort, so this clause does not change them.
 * An expansion card that is not on that manifest stays out of solo, deal, and cover picks.
 */
function releasedAdminMemberIds(): SQL {
  return sql`(
    SELECT arm.card_id
    FROM admin_set_release_members arm
    INNER JOIN admin_set_release_manifests am ON am.id = arm.manifest_id AND am.revoked_at IS NULL
    INNER JOIN playable_cards released_card ON released_card.id = arm.card_id AND released_card.game_set_id = arm.set_id
  )`;
}

export function expansionReleaseDealSql(alias: CardAlias): SQL {
  const id = sql.raw(`${alias}.id`);
  const setId = sql.raw(`${alias}.game_set_id`);
  return sql`(
    NOT EXISTS (SELECT 1 FROM discovery_cohorts dc WHERE dc.set_id = ${setId})
    OR ${id} IN (
      SELECT dm.playable_card_id
      FROM expansion_release_members rm
      INNER JOIN expansion_release_manifests mf ON mf.id = rm.manifest_id AND mf.revoked_at IS NULL
      INNER JOIN discovery_cohort_members dm ON dm.member_key = rm.member_key
      WHERE dm.playable_card_id IS NOT NULL
    )
    OR ${id} IN ${releasedAdminMemberIds()}
  )`;
}

/**
 * A two-click release replaces the dealable list with its active manifest.
 * Sets that have never been published this way are unchanged.
 */
export function adminReleaseDealSql(alias: CardAlias): SQL {
  const id = sql.raw(`${alias}.id`);
  const setId = sql.raw(`${alias}.game_set_id`);
  return sql`(
    NOT EXISTS (
      SELECT 1 FROM admin_set_release_manifests m
      WHERE m.set_id = ${setId} AND m.revoked_at IS NULL
    )
    OR ${id} IN ${releasedAdminMemberIds()}
  )`;
}

/**
 * Built per query so the set hold, mask refusal ids, and the card review guard
 * are read at request time, the same as getRandomCardsFromSet.
 */
export function eligiblePlayableCardCountSql(): SQL<number> {
  return sql<number>`(
  SELECT COUNT(*)::int
  FROM playable_cards pc
  WHERE pc.game_set_id = game_sets.id
    AND ${eligibleDealFilter("pc")}
    AND LOWER(pc.category) = LOWER(game_sets.sport)
)`;
}

/**
 * Eligible-deal counts for many sets in one grouped query. Same filter as
 * eligiblePlayableCardCountSql. Shelf lists use this instead of a correlated
 * count per set row, which made /api/sets and /api/playable-sets about 8x
 * slower in production once the card review guard was on.
 * Every requested id is present in the result, 0 when nothing is eligible.
 * A 15s cache serves the next shelf read. Tests always read the database.
 */
const ELIGIBLE_COUNT_TTL_MS = 15_000;
const eligibleCountCache = new Map<string, { at: number; count: number }>();

export function invalidateEligibleCountCache(setId?: string): void {
  if (!setId) eligibleCountCache.clear();
  else eligibleCountCache.delete(setId);
}

export async function eligibleCountsForSetIds(setIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const now = Date.now();
  const useCache = process.env.VITEST !== "true";
  const missing: string[] = [];
  for (const id of setIds) {
    const hit = useCache ? eligibleCountCache.get(id) : undefined;
    if (hit && now - hit.at < ELIGIBLE_COUNT_TTL_MS) out.set(id, hit.count);
    else missing.push(id);
  }
  if (missing.length === 0) return out;
  for (const id of missing) out.set(id, 0);
  const rows = await db
    .select({
      setId: playableCards.gameSetId,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(playableCards)
    .innerJoin(gameSets, eq(gameSets.id, playableCards.gameSetId))
    .where(and(
      inArray(playableCards.gameSetId, missing),
      eligibleDealFilter("playable_cards"),
      sql`LOWER(playable_cards.category) = LOWER(game_sets.sport)`,
    ))
    .groupBy(playableCards.gameSetId);
  for (const row of rows) out.set(row.setId, Number(row.count) || 0);
  if (useCache) {
    for (const id of missing) eligibleCountCache.set(id, { at: now, count: out.get(id) ?? 0 });
  }
  return out;
}

/** Active integrated sets. Counts are eligible deals, not raw imported rows. No card ids. */
export async function eligibleCountsByActiveSet(): Promise<Array<{ setId: string; setName: string; count: number }>> {
  const rows = await db
    .select({
      setId: gameSets.id,
      setName: gameSets.setName,
    })
    .from(gameSets)
    .where(and(eq(gameSets.isActive, true), eq(gameSets.isUserCreated, false)));
  const counts = await eligibleCountsForSetIds(rows.map((row) => row.setId));
  return rows.map((row) => ({
    setId: row.setId,
    setName: row.setName,
    count: counts.get(row.setId) ?? 0,
  }));
}

/** Server log after warm-up. Not a public route. */
export async function logEligibleSetCounts(): Promise<void> {
  const rows = await eligibleCountsByActiveSet();
  for (const row of rows) {
    console.log(`[MaskCheck] eligible set=${row.setId} name=${row.setName} count=${row.count}`);
  }
}

export function dedupeKey(setName: string | null, year: number | null, sport: string | null): string {
  return `${setName}-${year}-${sport}`;
}

export function playableCountOf(set: {
  actualPlayableCards?: number | null;
  cardCount?: number | null;
}): number {
  const raw = set.actualPlayableCards ?? set.cardCount ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Same name + year + sport key as GET /api/playable-sets.
 * Keeps the row with the most eligible cards. A tie keeps the earlier row.
 */
export function dedupeSetsByNameYearSport<T extends {
  setName: string | null;
  year: number | null;
  sport: string | null;
  actualPlayableCards?: number | null;
  cardCount?: number | null;
}>(sets: T[]): { kept: T[]; duplicateNames: string[] } {
  const map = new Map<string, T>();
  const duplicateNames: string[] = [];
  for (const set of sets) {
    const key = dedupeKey(set.setName, set.year, set.sport);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, set);
      continue;
    }
    duplicateNames.push(set.setName || "Unknown");
    if (playableCountOf(set) > playableCountOf(existing)) {
      map.set(key, set);
    }
  }
  return { kept: Array.from(map.values()).filter((set) => playableCountOf(set) >= PUBLIC_SET_MIN_ELIGIBLE_CARDS), duplicateNames };
}

/** Source identity, geometry revision and actual file hashes must still match the admin's viewed JPEG. */
export function managedSetCardReadySql(alias: CardAlias): SQL {
  const a = (f: string) => sql.raw(`${alias}.${f}`);
  return sql`(NOT EXISTS (SELECT 1 FROM admin_set_lifecycles asl WHERE asl.set_id = ${a("game_set_id")}) OR EXISTS (
    SELECT 1 FROM admin_set_card_reviews ar JOIN admin_set_lifecycles asl ON asl.set_id=ar.set_id
    JOIN game_sets gs ON gs.id=asl.set_id
    WHERE ar.card_id=${a("id")} AND ar.set_id=${a("game_set_id")} AND asl.published=true
    AND ar.revision=asl.revision AND ar.status='approved'
    AND gs.is_active AND NOT gs.is_user_created AND asl.identity::jsonb=jsonb_build_array(gs.year,gs.brand,gs.sport,gs.set_name)
    AND ar.witness->>'imageUrl'=${a("image_url")} AND ar.witness->>'player'=${a("player")}
    AND COALESCE(ar.witness->>'number','')=COALESCE(${a("number")},'')
    AND (ar.witness->>'imageRotation')::int=COALESCE(${a("image_rotation")},0)
    AND ar.card_id = ANY(${sql.param(managedReadyIds())}::varchar[])))`;
}
