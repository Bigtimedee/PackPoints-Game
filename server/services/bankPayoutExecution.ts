import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { ledgerEntries, stripeBankPayouts, stripeConnectAccounts, users, wallets } from "@shared/schema";
import { db } from "../db";
import {
  DEFAULT_PACKPTS_MICRO_USD,
  planBankPayout,
  startConnectOnboarding,
  submitBankPayout,
  type LedgerInstruction,
} from "./bankPayouts";
import { liveBankPayoutStripe } from "./bankPayoutStripe";

async function accountOf(userId: string) {
  const [user] = await db.select({
    isAdmin: users.isAdmin,
    isBot: users.isBot,
    isTestAccount: users.isTestAccount,
  }).from(users).where(eq(users.id, userId)).limit(1);
  return user ?? null;
}

async function earnedAndWallet(userId: string): Promise<{ earnedNet: number; walletBalance: number; walletId: string | null; redeemedToday: number }> {
  const [wallet] = await db.select({ id: wallets.id, balance: wallets.balance }).from(wallets).where(eq(wallets.userId, userId)).limit(1);
  if (!wallet) return { earnedNet: 0, walletBalance: 0, walletId: null, redeemedToday: 0 };
  const [net] = (await db.execute<{ earned_net: number; redeemed_today: number }>(sql`
    SELECT
      COALESCE(SUM(amount) FILTER (
        WHERE entry_type = 'EARN'
           OR entry_type = 'REDEEM'
           OR (entry_type = 'REVERSAL' AND source = 'bank_payout')
      ), 0)::int AS earned_net,
      COALESCE(SUM(-amount) FILTER (
        WHERE created_at > NOW() - INTERVAL '1 day'
          AND (
            entry_type = 'REDEEM'
            OR (entry_type = 'REVERSAL' AND source = 'bank_payout')
          )
      ), 0)::int AS redeemed_today
    FROM ledger_entries
    WHERE wallet_id = ${wallet.id}
  `)).rows;
  return {
    earnedNet: Number(net?.earned_net) || 0,
    walletBalance: wallet.balance,
    walletId: wallet.id,
    redeemedToday: Number(net?.redeemed_today) || 0,
  };
}

async function writeLedger(walletId: string, userId: string, entry: LedgerInstruction, balanceAfter: number): Promise<void> {
  await db.insert(ledgerEntries).values({
    walletId,
    entryType: entry.entryType,
    amount: entry.amount,
    balanceAfter,
    reason: entry.entryType === "REDEEM" ? "Bank payout" : "Bank payout reversal",
    source: "bank_payout",
    eventType: entry.entryType === "REDEEM" ? "bank_payout" : "bank_payout_reversal",
    refType: "stripe_bank_payout",
    refId: entry.idempotencyKey,
    idempotencyKey: entry.idempotencyKey,
  }).onConflictDoNothing({ target: ledgerEntries.idempotencyKey });
  await db.update(wallets).set({ balance: balanceAfter, updatedAt: new Date() }).where(eq(wallets.userId, userId));
}

export async function openBankPayoutConnect(userId: string): Promise<{ ok: true; url: string } | { ok: false; status: number; error: string }> {
  const account = await accountOf(userId);
  if (!account) return { ok: false, status: 404, error: "Not found" };
  if (account.isAdmin || account.isBot || account.isTestAccount) return { ok: false, status: 403, error: "Not available for this account" };
  const [existing] = await db.select().from(stripeConnectAccounts).where(eq(stripeConnectAccounts.userId, userId)).limit(1);
  const day = new Date().toISOString().slice(0, 10);
  const started = await startConnectOnboarding({
    userId,
    existingAccountId: existing?.stripeAccountId ?? null,
    day,
    stripe: await liveBankPayoutStripe(),
  });
  if (!existing) {
    await db.insert(stripeConnectAccounts).values({ userId, stripeAccountId: started.accountId }).onConflictDoNothing();
  }
  return { ok: true, url: started.url };
}

export async function submitUserBankPayout(userId: string, rawAmount: unknown): Promise<{ ok: true; id: string; transferId: string } | { ok: false; status: number; error: string }> {
  const account = await accountOf(userId);
  if (!account) return { ok: false, status: 404, error: "Not found" };
  const money = await earnedAndWallet(userId);
  if (!money.walletId) return { ok: false, status: 400, error: "Amount exceeds earned balance" };
  const [connect] = await db.select().from(stripeConnectAccounts).where(eq(stripeConnectAccounts.userId, userId)).limit(1);
  const payoutId = randomUUID();
  const plan = planBankPayout({
    account,
    amountPackpts: rawAmount as number,
    earnedNet: money.earnedNet,
    walletBalance: money.walletBalance,
    redeemedToday: money.redeemedToday,
    connectAccountId: connect?.stripeAccountId ?? null,
    payoutId,
    microUsdPerPoint: DEFAULT_PACKPTS_MICRO_USD,
  });
  if (!plan.ok) return plan;
  await db.insert(stripeBankPayouts).values({
    id: payoutId,
    userId,
    amountPackpts: rawAmount as number,
    amountCents: plan.amountCents,
    status: "held",
    idempotencyKey: plan.transferIdempotencyKey,
  });
  await writeLedger(money.walletId, userId, plan.redeem, money.walletBalance + plan.redeem.amount);
  const submitted = await submitBankPayout({ plan, destination: connect!.stripeAccountId, stripe: await liveBankPayoutStripe() });
  if (!submitted.ok) {
    await writeLedger(money.walletId, userId, submitted.reversal, money.walletBalance);
    await db.update(stripeBankPayouts).set({ status: "failed" }).where(and(eq(stripeBankPayouts.id, payoutId)));
    return { ok: false, status: 502, error: "Bank payout failed" };
  }
  await db.update(stripeBankPayouts).set({ status: "paid", stripeTransferId: submitted.transferId }).where(eq(stripeBankPayouts.id, payoutId));
  return { ok: true, id: payoutId, transferId: submitted.transferId };
}
