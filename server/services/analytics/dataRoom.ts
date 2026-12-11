/**
 * Admin CSV export of the collector-intelligence marts that already exist.
 * The acquirer summary endpoint does not include these rows.
 */
import { desc, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  cardAttentionDaily,
  cardPriceHistory,
  commerceFunnelDaily,
  setEngagementDaily,
} from "@shared/schema";

export const DATA_ROOM_EXPORTS = [
  "card_attention_daily",
  "set_engagement_daily",
  "commerce_funnel_daily",
  "card_price_history",
] as const;

export type DataRoomExport = (typeof DATA_ROOM_EXPORTS)[number];

const EXPORT_LIMIT_DEFAULT = 50_000;
const EXPORT_LIMIT_MAX = 100_000;

export function dataRoomExportLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return EXPORT_LIMIT_DEFAULT;
  return Math.min(Math.floor(n), EXPORT_LIMIT_MAX);
}

export function isDataRoomExport(table: string): table is DataRoomExport {
  return (DATA_ROOM_EXPORTS as readonly string[]).includes(table);
}

export function csvFromRows(rows: ReadonlyArray<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  const cell = (value: unknown) => {
    if (value == null) return "";
    let text = value instanceof Date ? value.toISOString() : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [cols.join(","), ...rows.map((row) => cols.map((col) => cell(row[col])).join(","))].join("\n");
}

export async function getDataRoomSummary() {
  const [counts] = (await db.execute<{
    events: number;
    players: number;
    sets: number;
    prices: number;
  }>(sql`
    SELECT
      (SELECT COUNT(*) FROM analytics_events)::int AS events,
      (SELECT COUNT(DISTINCT player_key) FROM card_attention_daily)::int AS players,
      (SELECT COUNT(DISTINCT game_set_id) FROM set_engagement_daily)::int AS sets,
      (SELECT COUNT(*) FROM card_price_history)::int AS prices
  `)).rows;
  return {
    dataset: {
      totalEvents: Number(counts?.events) || 0,
      distinctPlayers: Number(counts?.players) || 0,
      distinctSets: Number(counts?.sets) || 0,
      priceSnapshots: Number(counts?.prices) || 0,
    },
    indices: [
      "/api/admin/analytics/attention",
      "/api/admin/analytics/recognition",
      "/api/admin/analytics/funnel",
      "/api/admin/analytics/attention-alpha",
      "/api/admin/analytics/trending",
      "/api/admin/analytics/governance",
    ],
    exports: DATA_ROOM_EXPORTS,
  };
}

export async function exportMartCsv(table: DataRoomExport, limit: number): Promise<string> {
  if (table === "card_attention_daily") {
    const rows = await db.select({
      playerKey: cardAttentionDaily.playerKey,
      day: cardAttentionDaily.day,
      isClean: cardAttentionDaily.isClean,
      plays: cardAttentionDaily.plays,
      uniqueUsers: cardAttentionDaily.uniqueUsers,
      correct: cardAttentionDaily.correct,
      incorrect: cardAttentionDaily.incorrect,
    }).from(cardAttentionDaily).orderBy(desc(cardAttentionDaily.day)).limit(limit);
    return csvFromRows(rows);
  }
  if (table === "set_engagement_daily") {
    const rows = await db.select({
      gameSetId: setEngagementDaily.gameSetId,
      day: setEngagementDaily.day,
      isClean: setEngagementDaily.isClean,
      starts: setEngagementDaily.starts,
      plays: setEngagementDaily.plays,
      uniqueUsers: setEngagementDaily.uniqueUsers,
    }).from(setEngagementDaily).orderBy(desc(setEngagementDaily.day)).limit(limit);
    return csvFromRows(rows);
  }
  if (table === "commerce_funnel_daily") {
    const rows = await db.select({
      gameSetId: commerceFunnelDaily.gameSetId,
      day: commerceFunnelDaily.day,
      isClean: commerceFunnelDaily.isClean,
      listingClicks: commerceFunnelDaily.listingClicks,
    }).from(commerceFunnelDaily).orderBy(desc(commerceFunnelDaily.day)).limit(limit);
    return csvFromRows(rows);
  }
  const rows = await db.select({
    capturedOn: cardPriceHistory.capturedOn,
    playerKey: cardPriceHistory.playerKey,
    year: cardPriceHistory.year,
    rawPriceCents: cardPriceHistory.rawPriceCents,
    source: cardPriceHistory.source,
  }).from(cardPriceHistory).orderBy(desc(cardPriceHistory.capturedOn)).limit(limit);
  return csvFromRows(rows);
}
