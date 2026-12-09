/**
 * Admin acquirer summary. Every number is a count or sum from an existing
 * table. A metric that cannot be computed is null plus a reason.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { currentHeldSetIds } from "../config/heldSets";
import { PUBLIC_SET_MIN_ELIGIBLE_CARDS, eligibleDealFilter, eligiblePlayableCardCountSql } from "./playableSetEligibility";

export const ACQUIRER_METRICS_TTL_MS = 5 * 60 * 1000;

export type MetricGap = { metric: string; reason: string };

export type RetentionCell = {
  retained: number;
  eligible: number;
  rate: number | null;
  reason: string | null;
};

export type RetentionWeek = {
  weekStart: string;
  cohortSize: number;
  d1: RetentionCell;
  d7: RetentionCell;
  d30: RetentionCell;
};

export type AcquirerSummary = {
  generatedAt: string;
  registeredUsers: { value: number | null; reason: string | null };
  activity: {
    dau: number | null;
    wau: number | null;
    mau: number | null;
    completedGames30d: number | null;
    gamesPerActivePlayer: number | null;
    reason: string | null;
  };
  retentionWeeks: RetentionWeek[] | null;
  retentionReason: string | null;
  daily5Completions: Array<{ date: string; completions: number }> | null;
  daily5Reason: string | null;
  points: { earned: number | null; redeemed: number | null; reason: string | null };
  catalog: { playableCards: number | null; setsLive: number | null; reason: string | null };
  gaps: MetricGap[];
  definitions: Record<string, string>;
};

export const ACQUIRER_DEFINITIONS: Record<string, string> = {
  registeredUsers: "users where is_admin, is_bot, and is_test_account are false. Test accounts are excluded because the column is documented as out of analytics.",
  activity: "Distinct player on a completed game_sessions row. A player is user_id, or guest_session_id when user_id is null. Staff, bots, and test accounts are excluded. DAU is 1 day, WAU 7, MAU 30, ending now. completed_at is the stored ISO string cast to timestamptz.",
  gamesPerActivePlayer: "Completed games in the last 30 days divided by MAU. Null when MAU is 0.",
  retention: "Signups in the last 8 UTC weeks. D1/D7/D30 is a completed game on the UTC date that is that many days after the signup date. A week cell is null when no signup in that week has reached the day yet. Guests are not in the cohort.",
  daily5: "Rows with completed_at set in daily_challenge_entries and anon_daily_runs, grouped by daily_challenges.date, last 30 dates. A date with zero completions is omitted.",
  pointsEarned: "SUM(ledger_entries.amount) where entry_type is EARN, for users who are not staff, bots, or test accounts. The quiz award and walletService.earn write this row, including an earn-path refund. PURCHASE_CREDIT is not included.",
  pointsRedeemed: "SUM(redemption_credit.packpts_spent) where status is GRANTED, for the same non-staff users. Ledger SPEND that never wrote a redemption_credit row is not included.",
  catalog: "Playable cards use eligibleDealFilter. Sets live are active non-user sets outside the current hold list with at least the public minimum of eligible cards.",
};

type RetentionRow = {
  week_start: string;
  cohort_size: number;
  d1_eligible: number;
  d1_retained: number;
  d7_eligible: number;
  d7_retained: number;
  d30_eligible: number;
  d30_retained: number;
};

export function retentionCell(eligible: number, retained: number, day: number): RetentionCell {
  if (eligible <= 0) {
    return { retained: 0, eligible: 0, rate: null, reason: `no signups in this week have reached day ${day}` };
  }
  return { retained, eligible, rate: retained / eligible, reason: null };
}

export function gamesPerActivePlayer(completedGames30d: number, mau: number): { value: number | null; reason: string | null } {
  if (mau <= 0) return { value: null, reason: "no active players in the last 30 days" };
  return { value: Math.round((completedGames30d / mau) * 100) / 100, reason: null };
}

export function retentionWeeksFromRows(rows: RetentionRow[]): RetentionWeek[] {
  return rows.map((row) => ({
    weekStart: String(row.week_start).slice(0, 10),
    cohortSize: Number(row.cohort_size) || 0,
    d1: retentionCell(Number(row.d1_eligible) || 0, Number(row.d1_retained) || 0, 1),
    d7: retentionCell(Number(row.d7_eligible) || 0, Number(row.d7_retained) || 0, 7),
    d30: retentionCell(Number(row.d30_eligible) || 0, Number(row.d30_retained) || 0, 30),
  }));
}

/** Ledger row written by the quiz award and by walletService.earn. */
export const EARNED_POINTS_ENTRY_TYPE = "EARN";

/** game_sets.id is varchar. A JS array must be one varchar[] param, not a param list. */
export function liveSetHoldFilter(held: readonly string[]): SQL {
  if (held.length === 0) return sql`true`;
  return sql`NOT (id = ANY(${sql.param([...held])}::varchar[]))`;
}

export function collectGaps(summary: Omit<AcquirerSummary, "gaps">): MetricGap[] {
  const gaps: MetricGap[] = [];
  if (summary.registeredUsers.value === null && summary.registeredUsers.reason) {
    gaps.push({ metric: "registeredUsers", reason: summary.registeredUsers.reason });
  }
  if (summary.activity.reason) gaps.push({ metric: "activity", reason: summary.activity.reason });
  if (summary.activity.gamesPerActivePlayer === null && summary.activity.reason == null) {
    gaps.push({ metric: "gamesPerActivePlayer", reason: "no active players in the last 30 days" });
  }
  if (summary.retentionReason) gaps.push({ metric: "retentionWeeks", reason: summary.retentionReason });
  if (summary.daily5Reason) gaps.push({ metric: "daily5Completions", reason: summary.daily5Reason });
  if (summary.points.reason) gaps.push({ metric: "points", reason: summary.points.reason });
  if (summary.catalog.reason) gaps.push({ metric: "catalog", reason: summary.catalog.reason });
  return gaps;
}

type CacheState = { at: number; summary: AcquirerSummary } | null;
let cache: CacheState = null;

export function clearAcquirerMetricsCache(): void {
  cache = null;
}

export function readAcquirerMetricsCache(now: number, state: CacheState = cache): AcquirerSummary | null {
  if (!state) return null;
  if (now - state.at >= ACQUIRER_METRICS_TTL_MS) return null;
  return state.summary;
}

export function writeAcquirerMetricsCache(summary: AcquirerSummary, now: number): void {
  cache = { at: now, summary };
}

function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}

async function safe<T>(metric: string, run: () => Promise<T>): Promise<{ value: T | null; reason: string | null }> {
  try {
    return { value: await run(), reason: null };
  } catch (error) {
    console.error(`[AcquirerMetrics] ${metric} failed`, error instanceof Error ? error.message : error);
    return { value: null, reason: `${metric} query failed` };
  }
}

async function loadFresh(now: Date): Promise<AcquirerSummary> {
  const [registered, activity, retention, daily5, points, catalog] = await Promise.all([
    safe("registeredUsers", async () => {
      const result = await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n FROM users
        WHERE COALESCE(is_admin, false) = false
          AND COALESCE(is_bot, false) = false
          AND COALESCE(is_test_account, false) = false
      `);
      return Number(rowsOf<{ n: number }>(result)[0]?.n ?? 0);
    }),
    safe("activity", async () => {
      const result = await db.execute<{ dau: number; wau: number; mau: number; games_30d: number }>(sql`
        SELECT
          COUNT(DISTINCT player) FILTER (WHERE completed_at >= now() - interval '1 day')::int AS dau,
          COUNT(DISTINCT player) FILTER (WHERE completed_at >= now() - interval '7 days')::int AS wau,
          COUNT(DISTINCT player) FILTER (WHERE completed_at >= now() - interval '30 days')::int AS mau,
          COUNT(*) FILTER (WHERE completed_at >= now() - interval '30 days')::int AS games_30d
        FROM (
          SELECT COALESCE(gs.user_id, gs.guest_session_id) AS player,
                 gs.completed_at::timestamptz AS completed_at
          FROM game_sessions gs
          LEFT JOIN users u ON u.id = gs.user_id
          WHERE gs.status = 'completed'
            AND gs.completed_at IS NOT NULL
            AND COALESCE(gs.user_id, gs.guest_session_id) IS NOT NULL
            AND COALESCE(u.is_admin, false) = false
            AND COALESCE(u.is_bot, false) = false
            AND COALESCE(u.is_test_account, false) = false
        ) played
      `);
      const row = rowsOf<{ dau: number; wau: number; mau: number; games_30d: number }>(result)[0];
      const mau = Number(row?.mau ?? 0);
      const games = Number(row?.games_30d ?? 0);
      const per = gamesPerActivePlayer(games, mau);
      return {
        dau: Number(row?.dau ?? 0),
        wau: Number(row?.wau ?? 0),
        mau,
        completedGames30d: games,
        gamesPerActivePlayer: per.value,
        reason: per.reason,
      };
    }),
    safe("retentionWeeks", async () => {
      const result = await db.execute<RetentionRow>(sql`
        WITH cohort AS (
          SELECT id,
                 (created_at AT TIME ZONE 'UTC')::date AS signup_day,
                 date_trunc('week', created_at AT TIME ZONE 'UTC')::date AS week_start
          FROM users
          WHERE COALESCE(is_admin, false) = false
            AND COALESCE(is_bot, false) = false
            AND COALESCE(is_test_account, false) = false
            AND created_at >= (now() AT TIME ZONE 'UTC') - interval '8 weeks'
        ),
        plays AS (
          SELECT user_id, (completed_at::timestamptz AT TIME ZONE 'UTC')::date AS play_day
          FROM game_sessions
          WHERE status = 'completed' AND user_id IS NOT NULL AND completed_at IS NOT NULL
        )
        SELECT c.week_start::text AS week_start,
          COUNT(*)::int AS cohort_size,
          COUNT(*) FILTER (WHERE c.signup_day + 1 <= (now() AT TIME ZONE 'UTC')::date)::int AS d1_eligible,
          COUNT(*) FILTER (WHERE c.signup_day + 1 <= (now() AT TIME ZONE 'UTC')::date
            AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = c.id AND p.play_day = c.signup_day + 1))::int AS d1_retained,
          COUNT(*) FILTER (WHERE c.signup_day + 7 <= (now() AT TIME ZONE 'UTC')::date)::int AS d7_eligible,
          COUNT(*) FILTER (WHERE c.signup_day + 7 <= (now() AT TIME ZONE 'UTC')::date
            AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = c.id AND p.play_day = c.signup_day + 7))::int AS d7_retained,
          COUNT(*) FILTER (WHERE c.signup_day + 30 <= (now() AT TIME ZONE 'UTC')::date)::int AS d30_eligible,
          COUNT(*) FILTER (WHERE c.signup_day + 30 <= (now() AT TIME ZONE 'UTC')::date
            AND EXISTS (SELECT 1 FROM plays p WHERE p.user_id = c.id AND p.play_day = c.signup_day + 30))::int AS d30_retained
        FROM cohort c
        GROUP BY c.week_start
        ORDER BY c.week_start
      `);
      return retentionWeeksFromRows(rowsOf<RetentionRow>(result));
    }),
    safe("daily5Completions", async () => {
      const result = await db.execute<{ date: string; n: number }>(sql`
        SELECT day AS date, SUM(n)::int AS n FROM (
          SELECT c.date AS day, COUNT(*)::int AS n
          FROM daily_challenge_entries e
          JOIN daily_challenges c ON c.id = e.daily_challenge_id
          WHERE e.completed_at IS NOT NULL
            AND c.date >= to_char((now() AT TIME ZONE 'UTC')::date - 29, 'YYYY-MM-DD')
          GROUP BY c.date
          UNION ALL
          SELECT c.date AS day, COUNT(*)::int AS n
          FROM anon_daily_runs r
          JOIN daily_challenges c ON c.id = r.daily_challenge_id
          WHERE r.completed_at IS NOT NULL
            AND c.date >= to_char((now() AT TIME ZONE 'UTC')::date - 29, 'YYYY-MM-DD')
          GROUP BY c.date
        ) days
        GROUP BY day
        ORDER BY day
      `);
      return rowsOf<{ date: string; n: number }>(result).map((row) => ({
        date: String(row.date).slice(0, 10),
        completions: Number(row.n) || 0,
      }));
    }),
    safe("points", async () => {
      const result = await db.execute<{ earned: number; redeemed: number }>(sql`
        SELECT
          COALESCE((
            SELECT SUM(le.amount)
            FROM ledger_entries le
            JOIN wallets w ON w.id = le.wallet_id
            JOIN users u ON u.id = w.user_id
            WHERE le.entry_type = ${EARNED_POINTS_ENTRY_TYPE}
              AND COALESCE(u.is_admin, false) = false
              AND COALESCE(u.is_bot, false) = false
              AND COALESCE(u.is_test_account, false) = false
          ), 0)::int AS earned,
          COALESCE((
            SELECT SUM(rc.packpts_spent)
            FROM redemption_credit rc
            JOIN users u ON u.id = rc.user_id
            WHERE rc.status = 'GRANTED'
              AND COALESCE(u.is_admin, false) = false
              AND COALESCE(u.is_bot, false) = false
              AND COALESCE(u.is_test_account, false) = false
          ), 0)::int AS redeemed
      `);
      const row = rowsOf<{ earned: number; redeemed: number }>(result)[0];
      return { earned: Number(row?.earned ?? 0), redeemed: Number(row?.redeemed ?? 0), reason: null };
    }),
    safe("catalog", async () => {
      const notHeld = liveSetHoldFilter([...currentHeldSetIds()]);
      const cardsResult = await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n
        FROM playable_cards pc
        INNER JOIN game_sets gs ON gs.id = pc.game_set_id
        WHERE ${eligibleDealFilter("pc")}
          AND LOWER(pc.category) = LOWER(gs.sport)
      `);
      const setsResult = await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n
        FROM game_sets
        WHERE is_active = true
          AND is_user_created = false
          AND ${notHeld}
          AND ${eligiblePlayableCardCountSql()} >= ${PUBLIC_SET_MIN_ELIGIBLE_CARDS}
      `);
      return {
        playableCards: Number(rowsOf<{ n: number }>(cardsResult)[0]?.n ?? 0),
        setsLive: Number(rowsOf<{ n: number }>(setsResult)[0]?.n ?? 0),
        reason: null,
      };
    }),
  ]);

  const partial = {
    generatedAt: now.toISOString(),
    registeredUsers: registered,
    activity: activity.value ?? {
      dau: null, wau: null, mau: null, completedGames30d: null, gamesPerActivePlayer: null, reason: activity.reason,
    },
    retentionWeeks: retention.value,
    retentionReason: retention.reason,
    daily5Completions: daily5.value,
    daily5Reason: daily5.reason,
    points: points.value ?? { earned: null, redeemed: null, reason: points.reason },
    catalog: catalog.value ?? { playableCards: null, setsLive: null, reason: catalog.reason },
    definitions: ACQUIRER_DEFINITIONS,
  };
  return { ...partial, gaps: collectGaps(partial) };
}

export async function getAcquirerSummary(now = new Date()): Promise<AcquirerSummary> {
  if (process.env.VITEST === "true") return loadFresh(now);
  const hit = readAcquirerMetricsCache(now.getTime());
  if (hit) return hit;
  const summary = await loadFresh(now);
  writeAcquirerMetricsCache(summary, now.getTime());
  return summary;
}
