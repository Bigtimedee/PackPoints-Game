/**
 * One production log of how many currently eligible cards the deal witness
 * would exclude, per set. Log-only mode calls this and does not change the deal.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import {
  dealWitnessEnforced,
  dealWitnessReportLines,
  type DealWitnessIndex,
  type WitnessCard,
} from "../masking/dealWitness";
import { eligibleDealFilter } from "./playableSetEligibility";

export async function logDealWitnessDeltas(index: DealWitnessIndex): Promise<void> {
  const result = await db.execute<{ id: string; set_id: string }>(sql`
    SELECT id, game_set_id AS set_id
    FROM playable_cards
    WHERE ${eligibleDealFilter("playable_cards", undefined, false, true)}
  `);
  const cards: WitnessCard[] = (result.rows ?? []).map((row) => ({
    id: String(row.id),
    setId: String(row.set_id),
  }));
  for (const line of dealWitnessReportLines(cards, index, dealWitnessEnforced())) {
    console.log(line);
  }
}
