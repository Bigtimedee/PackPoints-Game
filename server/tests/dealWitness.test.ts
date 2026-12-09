import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import {
  dealWitnessDeltas,
  dealWitnessIndex,
  dealWitnessSql,
  formatDealWitnessLog,
  resetDealWitnessCacheForTests,
  witnessFailOpen,
  writeDealWitnessBakeForTests,
  writeDealWitnessPlanForTests,
} from "../masking/dealWitness";

const SET_BAKED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SET_MIXED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SET_EMPTY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BAKED_1 = "aaaa1111-1111-4111-8111-111111111111";
const BAKED_2 = "aaaa2222-2222-4222-8222-222222222222";
const MIX_BAKE = "bbbb1111-1111-4111-8111-111111111111";
const MIX_PLAN = "bbbb2222-2222-4222-8222-222222222222";
const MIX_NONE = "bbbb3333-3333-4333-8333-333333333333";

describe("deal witness dry run", () => {
  it("excludes only cards with no bake and no band plan, and fails open when that would drop every card", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "deal-witness-"));
    writeDealWitnessBakeForTests(BAKED_1, dir);
    writeDealWitnessBakeForTests(BAKED_2, dir);
    writeDealWitnessBakeForTests(MIX_BAKE, dir);
    writeDealWitnessPlanForTests(MIX_PLAN, dir, "BOTTOM_PLAQUE");
    writeDealWitnessPlanForTests("bbbb4444-4444-4444-8444-444444444444", dir, "UNKNOWN");
    writeFileSync(path.join(dir, `${MIX_NONE}_${CURRENT_MASK_VERSION}.fail`), "name_plate_unresolved\n");
    resetDealWitnessCacheForTests();
    const index = dealWitnessIndex(dir);
    const enforcedCards = [
      { id: BAKED_1, setId: SET_BAKED },
      { id: BAKED_2, setId: SET_BAKED },
      { id: MIX_BAKE, setId: SET_MIXED },
      { id: MIX_PLAN, setId: SET_MIXED },
      { id: MIX_NONE, setId: SET_MIXED },
    ];
    const enforced = dealWitnessDeltas(enforcedCards, index);
    expect(witnessFailOpen(index, enforced)).toBe(false);
    expect(enforced).toEqual([
      { setId: SET_BAKED, eligible: 2, excluded: 0 },
      { setId: SET_MIXED, eligible: 3, excluded: 1 },
    ]);
    expect(formatDealWitnessLog(enforced, false)).toEqual([
      "[DealWitness] set=aaaaaaaa eligible=2 excluded=0 mode=enforced",
      "[DealWitness] set=bbbbbbbb eligible=3 excluded=1 mode=enforced",
    ]);
    const query = new PgDialect().sqlToQuery(dealWitnessSql("pc", index));
    expect(query.sql).toContain("ANY($1::varchar[])");
    expect(query.params).toHaveLength(1);
    expect(query.params[0]).toEqual(expect.arrayContaining([BAKED_1, MIX_PLAN]));
    expect(query.params[0]).not.toContain(MIX_NONE);

    const empty = mkdtempSync(path.join(tmpdir(), "deal-witness-empty-"));
    resetDealWitnessCacheForTests();
    const missing = dealWitnessIndex(empty);
    const emptyCards = [1, 2, 3, 4].map((n) => ({ id: `cccc000${n}-0000-4000-8000-00000000000${n}`, setId: SET_EMPTY }));
    const openDelta = dealWitnessDeltas(emptyCards, missing);
    expect(witnessFailOpen(missing, openDelta)).toBe(true);
    expect(openDelta).toEqual([{ setId: SET_EMPTY, eligible: 4, excluded: 4 }]);
    expect(formatDealWitnessLog(openDelta, true)).toEqual([
      "[DealWitness] set=cccccccc eligible=4 excluded=4 mode=fail-open",
    ]);
    expect(new PgDialect().sqlToQuery(dealWitnessSql("pc", missing)).sql).toBe("true");
  });
});
