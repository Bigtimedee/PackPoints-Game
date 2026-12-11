import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";
import {
  BANK_PAYOUT_DAILY_CAP_PACKPTS,
  BANK_PAYOUT_MIN_PACKPTS,
  bankPayoutsEnabled,
  connectIdempotencyKeys,
  planBankPayout,
  runBankPayout,
  settleStuckPayouts,
  startConnectOnboarding,
  submitBankPayout,
  type BankPayoutStore,
  type BankPayoutStripe,
  type StoredBankPayout,
} from "../services/bankPayouts";

const player = { isAdmin: false, isBot: false, isTestAccount: false };

function stripe(overrides: Partial<BankPayoutStripe> = {}): BankPayoutStripe & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    createExpressAccount: vi.fn(async (idempotencyKey: string) => {
      keys.push(idempotencyKey);
      return { id: "acct_test" };
    }),
    createAccountLink: vi.fn(async (_accountId: string, idempotencyKey: string) => {
      keys.push(idempotencyKey);
      return { url: "https://connect.stripe.com/setup/test" };
    }),
    createTransfer: vi.fn(async (input: { idempotencyKey: string }) => {
      keys.push(input.idempotencyKey);
      return { id: "tr_test" };
    }),
    ...overrides,
  };
}

describe("bank payouts", () => {
  it("stays off unless the flag is exactly true, which also skips automatic eBay cashback", () => {
    expect(bankPayoutsEnabled({})).toBe(false);
    expect(bankPayoutsEnabled({ STRIPE_BANK_PAYOUTS_ENABLED: "false" })).toBe(false);
    expect(bankPayoutsEnabled({ STRIPE_BANK_PAYOUTS_ENABLED: "true" })).toBe(true);
    const postback = readFileSync(new URL("../services/rebateService.ts", import.meta.url), "utf8");
    const gated = postback.indexOf("if (bankPayoutsEnabled()) {\n    return { ok: true, grants: [] };\n  }\n  const grants = await rebateService.grantFromEpnPostback");
    expect(gated).toBeGreaterThan(0);
    const route = readFileSync(new URL("../routes/bankPayouts.ts", import.meta.url), "utf8");
    expect(route).toContain("isAuthenticated");
    expect(route).toContain('res.status(404).json({ error: "Not found" })');
    expect(route).not.toContain("coming soon");
    expect(route).not.toMatch(/json\(\{ error: error\.message/);
  });

  it("pays only earned balance, excludes staff, and caps the amount", () => {
    expect(planBankPayout({
      account: { ...player, isAdmin: true },
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      earnedNet: 99_000,
      walletBalance: 99_000,
      redeemedToday: 0,
      connectAccountId: "acct_test",
      payoutId: "p1",
    }).ok).toBe(false);
    expect(planBankPayout({
      account: player,
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      earnedNet: 100_000,
      walletBalance: 1_000,
      redeemedToday: 0,
      connectAccountId: "acct_test",
      payoutId: "p2",
    })).toMatchObject({ ok: false, status: 400 });
    expect(planBankPayout({
      account: player,
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      earnedNet: 99_000,
      walletBalance: 99_000,
      redeemedToday: BANK_PAYOUT_DAILY_CAP_PACKPTS,
      connectAccountId: "acct_test",
      payoutId: "p3",
    })).toMatchObject({ ok: false, status: 400 });
    const plan = planBankPayout({
      account: player,
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      earnedNet: 20_000,
      walletBalance: 20_000,
      redeemedToday: 0,
      connectAccountId: "acct_test",
      payoutId: "p4",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.redeem).toEqual({ entryType: "REDEEM", amount: -BANK_PAYOUT_MIN_PACKPTS, idempotencyKey: "bank-payout:p4" });
    expect(plan.amountCents).toBe(1_000);
  });

  it("sends an idempotency key on every Stripe call and reverses a failed transfer", async () => {
    const client = stripe();
    const started = await startConnectOnboarding({ userId: "user-1", existingAccountId: null, day: "2026-12-09", stripe: client });
    expect(started.url).toContain("https://connect.stripe.com/");
    expect(client.keys).toEqual([
      connectIdempotencyKeys("user-1", "2026-12-09").account,
      connectIdempotencyKeys("user-1", "2026-12-09").link,
    ]);
    const plan = planBankPayout({
      account: player,
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      earnedNet: 20_000,
      walletBalance: 20_000,
      redeemedToday: 0,
      connectAccountId: "acct_test",
      payoutId: "p5",
    });
    if (!plan.ok) throw new Error("plan");
    const failing = stripe({
      createTransfer: vi.fn(async () => {
        throw new Error("stripe down");
      }),
    });
    const failed = await submitBankPayout({ plan, destination: "acct_test", stripe: failing });
    expect(failed).toEqual({
      ok: false,
      reversal: { entryType: "REVERSAL", amount: BANK_PAYOUT_MIN_PACKPTS, idempotencyKey: "bank-payout:p5:reversal" },
    });
    const paid = await submitBankPayout({ plan, destination: "acct_test", stripe: client });
    expect(paid).toEqual({ ok: true, transferId: "tr_test" });
    expect(client.keys).toContain("bank-payout:p5");
  });

  it("does not reverse a Stripe timeout", async () => {
    const timeout = await submitBankPayout({
      plan: planOrThrow("timeout-key"),
      destination: "acct_test",
      stripe: stripe({
        createTransfer: vi.fn(async () => {
          throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
        }),
      }),
    });
    expect(timeout).toEqual({ ok: false, ambiguous: true });
  });
});

function planOrThrow(payoutId: string) {
  const plan = planBankPayout({
    account: player,
    amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
    earnedNet: 20_000,
    walletBalance: 20_000,
    redeemedToday: 0,
    connectAccountId: "acct_test",
    payoutId,
  });
  if (!plan.ok) throw new Error("plan");
  return plan;
}

function memoryBooks(input: { balance: number; earnedNet: number; redeemedToday: number; connect?: string | null }) {
  const state = {
    balance: input.balance,
    earnedNet: input.earnedNet,
    redeemedToday: input.redeemedToday,
    payouts: [] as StoredBankPayout[],
    ledger: [] as Array<{ type: string; amount: number; balanceAfter: number }>,
  };
  const store: BankPayoutStore = {
    async holdDebit(request) {
      const existing = state.payouts.find((payout) => payout.userId === request.userId && payout.idempotencyKey === request.idempotencyKey);
      if (existing) return { ok: true, created: false, payout: existing };
      const plan = planBankPayout({
        account: player,
        amountPackpts: request.amountPackpts,
        earnedNet: state.earnedNet,
        walletBalance: state.balance,
        redeemedToday: state.redeemedToday,
        connectAccountId: input.connect === undefined ? "acct_test" : input.connect,
        payoutId: request.idempotencyKey,
      });
      if (!plan.ok) return plan;
      state.balance -= request.amountPackpts;
      state.earnedNet -= request.amountPackpts;
      state.redeemedToday += request.amountPackpts;
      const payout: StoredBankPayout = {
        id: `po-${state.payouts.length + 1}`,
        userId: request.userId,
        amountPackpts: request.amountPackpts,
        amountCents: plan.amountCents,
        status: "held",
        idempotencyKey: request.idempotencyKey,
        stripeTransferId: null,
        destination: "acct_test",
        createdAt: new Date(),
      };
      state.payouts.push(payout);
      state.ledger.push({ type: "REDEEM", amount: plan.redeem.amount, balanceAfter: state.balance });
      return { ok: true, created: true, payout };
    },
    async markPaid(id, transferId) {
      const payout = state.payouts.find((row) => row.id === id);
      if (!payout) return;
      payout.status = "paid";
      payout.stripeTransferId = transferId;
    },
    async markAmbiguous(id) {
      const payout = state.payouts.find((row) => row.id === id);
      if (payout) payout.status = "ambiguous";
    },
    async reverseDefiniteFailure(payout) {
      state.balance += payout.amountPackpts;
      state.earnedNet += payout.amountPackpts;
      const row = state.payouts.find((item) => item.id === payout.id);
      if (row) row.status = "failed";
      state.ledger.push({ type: "REVERSAL", amount: payout.amountPackpts, balanceAfter: state.balance });
    },
  };
  return { state, store };
}

describe("bank payout execution", () => {
  it("debits once for a repeated client key and records the redeem balance", async () => {
    const books = memoryBooks({ balance: 20_000, earnedNet: 20_000, redeemedToday: 0 });
    const client = stripe();
    const first = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "click-1111",
      store: books.store,
      stripe: client,
    });
    const second = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "click-1111",
      store: books.store,
      stripe: client,
    });
    expect(first).toMatchObject({ ok: true, status: "paid", transferId: "tr_test" });
    expect(second).toEqual(first);
    expect(books.state.payouts).toHaveLength(1);
    expect(books.state.balance).toBe(15_000);
    expect(books.state.ledger).toEqual([{ type: "REDEEM", amount: -BANK_PAYOUT_MIN_PACKPTS, balanceAfter: 15_000 }]);
    expect(client.keys.filter((key) => key === "bank-payout:user-1:click-1111")).toHaveLength(1);
  });

  it("rejects a payout over the daily cap without calling Stripe or debiting", async () => {
    const books = memoryBooks({ balance: 20_000, earnedNet: 20_000, redeemedToday: BANK_PAYOUT_DAILY_CAP_PACKPTS });
    const client = stripe();
    const result = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "cap-11111",
      store: books.store,
      stripe: client,
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(books.state.balance).toBe(20_000);
    expect(books.state.ledger).toEqual([]);
    expect(client.keys).toEqual([]);
  });

  it("leaves the debit in place when Stripe times out, and restores it on a definite failure", async () => {
    const timed = memoryBooks({ balance: 20_000, earnedNet: 20_000, redeemedToday: 0 });
    const timeout = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "time-1111",
      store: timed.store,
      stripe: stripe({
        createTransfer: vi.fn(async () => {
          throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
        }),
      }),
    });
    expect(timeout).toMatchObject({ ok: true, status: "ambiguous" });
    expect(timed.state.balance).toBe(15_000);
    expect(timed.state.payouts[0]?.status).toBe("ambiguous");
    expect(timed.state.ledger.map((entry) => entry.type)).toEqual(["REDEEM"]);

    const failed = memoryBooks({ balance: 20_000, earnedNet: 20_000, redeemedToday: 0 });
    const definite = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "fail-1111",
      store: failed.store,
      stripe: stripe({
        createTransfer: vi.fn(async () => {
          throw new Error("stripe down");
        }),
      }),
    });
    expect(definite).toEqual({ ok: false, status: 502, error: "Bank payout failed" });
    expect(failed.state.balance).toBe(20_000);
    expect(failed.state.payouts[0]?.status).toBe("failed");
    expect(failed.state.ledger.map((entry) => entry.type)).toEqual(["REDEEM", "REVERSAL"]);
  });

  it("reconciles a stuck payout to paid and reverses a definite Stripe refusal", async () => {
    const books = memoryBooks({ balance: 15_000, earnedNet: 15_000, redeemedToday: BANK_PAYOUT_MIN_PACKPTS });
    const stuck: StoredBankPayout = {
      id: "po-stuck",
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      amountCents: 1_000,
      status: "ambiguous",
      idempotencyKey: "stuck-111",
      stripeTransferId: null,
      destination: "acct_test",
      createdAt: new Date(),
    };
    books.state.payouts.push({ ...stuck });
    const paid = await settleStuckPayouts({
      payouts: [stuck],
      stripe: stripe(),
      markPaid: (id, transferId) => books.store.markPaid(id, transferId),
      reverseDefiniteFailure: (payout) => books.store.reverseDefiniteFailure(payout),
    });
    expect(paid).toEqual({ paid: 1, failed: 0, ambiguous: 0, skipped: 0 });
    expect(books.state.payouts[0]).toMatchObject({ status: "paid", stripeTransferId: "tr_test" });
    expect(books.state.balance).toBe(15_000);

    const refused = memoryBooks({ balance: 15_000, earnedNet: 15_000, redeemedToday: BANK_PAYOUT_MIN_PACKPTS });
    refused.state.payouts.push({ ...stuck, id: "po-refused" });
    const failed = await settleStuckPayouts({
      payouts: [{ ...stuck, id: "po-refused" }],
      stripe: stripe({
        createTransfer: vi.fn(async () => {
          throw new Error("account disabled");
        }),
      }),
      markPaid: (id, transferId) => refused.store.markPaid(id, transferId),
      reverseDefiniteFailure: (payout) => refused.store.reverseDefiniteFailure(payout),
    });
    expect(failed).toEqual({ paid: 0, failed: 1, ambiguous: 0, skipped: 0 });
    expect(refused.state.balance).toBe(20_000);
    expect(refused.state.ledger.at(-1)).toMatchObject({ type: "REVERSAL", balanceAfter: 20_000 });
  });

  it("does not return another user's payout when the client key matches", async () => {
    const books = memoryBooks({ balance: 40_000, earnedNet: 40_000, redeemedToday: 0 });
    const client = stripe();
    const first = await runBankPayout({
      userId: "user-a",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "shared-key",
      store: books.store,
      stripe: client,
    });
    const second = await runBankPayout({
      userId: "user-b",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "shared-key",
      store: books.store,
      stripe: client,
    });
    expect(first).toMatchObject({ ok: true, status: "paid" });
    expect(second).toMatchObject({ ok: true, status: "paid" });
    if (!first.ok || !second.ok || first.status !== "paid" || second.status !== "paid") return;
    expect(first.id).not.toBe(second.id);
    expect(books.state.payouts.map((payout) => payout.userId)).toEqual(["user-a", "user-b"]);
    expect(client.keys).toEqual(["bank-payout:user-a:shared-key", "bank-payout:user-b:shared-key"]);
    expect(books.state.balance).toBe(30_000);
  });

  it("keeps the debit when Stripe returns a 5xx", async () => {
    const books = memoryBooks({ balance: 20_000, earnedNet: 20_000, redeemedToday: 0 });
    const result = await runBankPayout({
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      idempotencyKey: "five-xx-1",
      store: books.store,
      stripe: stripe({
        createTransfer: vi.fn(async () => {
          throw Object.assign(new Error("internal"), { type: "StripeAPIError", statusCode: 500 });
        }),
      }),
    });
    expect(result).toMatchObject({ ok: true, status: "ambiguous" });
    expect(books.state.balance).toBe(15_000);
    expect(books.state.ledger.map((entry) => entry.type)).toEqual(["REDEEM"]);
    expect(books.state.payouts[0]?.status).toBe("ambiguous");
  });

  it("does not retry a payout older than the Stripe idempotency window", async () => {
    const books = memoryBooks({ balance: 15_000, earnedNet: 15_000, redeemedToday: 0 });
    const createdAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const stuck: StoredBankPayout = {
      id: "po-old",
      userId: "user-1",
      amountPackpts: BANK_PAYOUT_MIN_PACKPTS,
      amountCents: 1_000,
      status: "ambiguous",
      idempotencyKey: "old-key11",
      stripeTransferId: null,
      destination: "acct_test",
      createdAt,
    };
    const client = stripe();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await settleStuckPayouts({
      payouts: [stuck],
      stripe: client,
      now: new Date(),
      markPaid: (id, transferId) => books.store.markPaid(id, transferId),
      reverseDefiniteFailure: (payout) => books.store.reverseDefiniteFailure(payout),
    });
    expect(result).toEqual({ paid: 0, failed: 0, ambiguous: 0, skipped: 1 });
    expect(client.keys).toEqual([]);
    expect(books.state.balance).toBe(15_000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("past Stripe idempotency window"));
    warn.mockRestore();
  });

  it("locks the wallet row and decrements balance inside the payout transaction", () => {
    const source = readFileSync(new URL("../services/bankPayoutExecution.ts", import.meta.url), "utf8");
    expect(source).toContain("db.transaction");
    expect(source).toContain('.for("update")');
    expect(source).toContain("balance = balance -");
    expect(source).not.toContain("balance: money.walletBalance");
    expect(source).toContain("stripeBankPayouts.userId, input.userId");
    expect(source).toContain("stripeBankPayouts.clientIdempotencyKey");
    const schema = readFileSync(new URL("../../shared/schema.ts", import.meta.url), "utf8");
    expect(schema).toContain('unique("stripe_bank_payouts_user_client_key").on(table.userId, table.clientIdempotencyKey)');
    expect(schema).not.toContain('client_idempotency_key", { length: 255 }).notNull().unique()');
  });
});
