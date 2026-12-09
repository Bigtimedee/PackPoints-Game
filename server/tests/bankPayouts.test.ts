import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";
import {
  BANK_PAYOUT_DAILY_CAP_PACKPTS,
  BANK_PAYOUT_MIN_PACKPTS,
  bankPayoutsEnabled,
  connectIdempotencyKeys,
  planBankPayout,
  startConnectOnboarding,
  submitBankPayout,
  type BankPayoutStripe,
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
});
