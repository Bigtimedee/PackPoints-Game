import { readFileSync } from "fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  ACQUIRER_METRICS_TTL_MS,
  EARNED_POINTS_ENTRY_TYPE,
  clearAcquirerMetricsCache,
  collectGaps,
  gamesPerActivePlayer,
  liveSetHoldFilter,
  readAcquirerMetricsCache,
  retentionCell,
  retentionWeeksFromRows,
  writeAcquirerMetricsCache,
  type AcquirerSummary,
} from "../services/acquirerMetrics";

function summary(patch: Partial<AcquirerSummary> = {}): Omit<AcquirerSummary, "gaps"> {
  return {
    generatedAt: "2026-12-09T00:00:00.000Z",
    registeredUsers: { value: 10, reason: null },
    activity: { dau: 1, wau: 2, mau: 4, completedGames30d: 8, gamesPerActivePlayer: 2, reason: null },
    retentionWeeks: [],
    retentionReason: null,
    daily5Completions: [],
    daily5Reason: null,
    points: { earned: 100, redeemed: 20, reason: null },
    catalog: { playableCards: 50, setsLive: 10, reason: null },
    definitions: {},
    ...patch,
  };
}

describe("acquirer metrics", () => {
  it("returns null with a reason when a cohort has not reached the day or nobody is active", () => {
    expect(retentionCell(0, 0, 30)).toEqual({
      retained: 0,
      eligible: 0,
      rate: null,
      reason: "no signups in this week have reached day 30",
    });
    expect(retentionCell(4, 1, 1).rate).toBe(0.25);
    expect(gamesPerActivePlayer(0, 0)).toEqual({ value: null, reason: "no active players in the last 30 days" });
    expect(gamesPerActivePlayer(9, 4).value).toBe(2.25);
    const weeks = retentionWeeksFromRows([{
      week_start: "2026-12-01",
      cohort_size: 3,
      d1_eligible: 3,
      d1_retained: 1,
      d7_eligible: 0,
      d7_retained: 0,
      d30_eligible: 0,
      d30_retained: 0,
    }]);
    expect(weeks[0]?.d1.rate).toBeCloseTo(1 / 3);
    expect(weeks[0]?.d7.reason).toContain("day 7");
    expect(weeks[0]?.d30.rate).toBeNull();
  });

  it("lists a gap only when a metric failed, and serves the cache for five minutes", () => {
    const failed = summary({
      activity: { dau: null, wau: null, mau: null, completedGames30d: null, gamesPerActivePlayer: null, reason: "activity query failed" },
      points: { earned: null, redeemed: null, reason: "points query failed" },
    });
    expect(collectGaps(failed).map((gap) => gap.metric)).toEqual(["activity", "points"]);
    expect(collectGaps(summary())).toEqual([]);
    const full = { ...summary(), gaps: [] };
    clearAcquirerMetricsCache();
    expect(readAcquirerMetricsCache(1_000)).toBeNull();
    writeAcquirerMetricsCache(full, 1_000);
    expect(readAcquirerMetricsCache(1_000 + ACQUIRER_METRICS_TTL_MS - 1)).toBe(full);
    expect(readAcquirerMetricsCache(1_000 + ACQUIRER_METRICS_TTL_MS)).toBeNull();
    clearAcquirerMetricsCache();
  });

  it("is an admin route and reads only existing tables", () => {
    const route = readFileSync(new URL("../routes/adminMetrics.ts", import.meta.url), "utf8");
    expect(route).toContain('"/api/admin/metrics/summary"');
    expect(route).toContain("isAuthenticated");
    expect(route).toContain("requireAdmin");
    const src = readFileSync(new URL("../services/acquirerMetrics.ts", import.meta.url), "utf8");
    for (const table of ["users", "game_sessions", "daily_challenge_entries", "anon_daily_runs", "daily_challenges", "ledger_entries", "wallets", "redemption_credit", "playable_cards", "game_sets"]) {
      expect(src).toContain(table);
    }
  });

  it("binds a non-empty hold list as one varchar array", () => {
    const dialect = new PgDialect();
    const held = ["64130c7a-6b1a-533c-9575-1089f7adfdce", "e4f4a86e-3908-5e93-af8f-fd8462c25d97"];
    const query = dialect.sqlToQuery(liveSetHoldFilter(held));
    expect(query.sql).toBe("NOT (id = ANY($1::varchar[]))");
    expect(query.params).toEqual([held]);
    const empty = dialect.sqlToQuery(liveSetHoldFilter([]));
    expect(empty.sql).toBe("true");
    expect(empty.params).toEqual([]);
  });

  it("sums the ledger EARN row the quiz award writes", () => {
    const award = readFileSync(new URL("../services/rewardEngine.ts", import.meta.url), "utf8");
    const ledgerInsert = award.slice(award.indexOf("insert(ledgerEntries)"));
    expect(ledgerInsert.startsWith("insert(ledgerEntries)")).toBe(true);
    expect(ledgerInsert.slice(0, 400)).toContain('entryType: "EARN"');
    expect(ledgerInsert.slice(0, 400)).toContain("amount: finalPts");
    const earn = readFileSync(new URL("../services/walletService.ts", import.meta.url), "utf8");
    const earnInsert = earn.slice(earn.indexOf('entryType: "EARN"'));
    expect(earnInsert.startsWith('entryType: "EARN"')).toBe(true);
    expect(EARNED_POINTS_ENTRY_TYPE).toBe("EARN");
    const src = readFileSync(new URL("../services/acquirerMetrics.ts", import.meta.url), "utf8");
    expect(src).toContain("SUM(le.amount)");
    expect(src).toContain("le.entry_type = ${EARNED_POINTS_ENTRY_TYPE}");
    expect(src).toContain("is_test_account");
    expect(src).not.toContain("points_awards");
    expect(src).not.toContain("final_pts");
  });
});
