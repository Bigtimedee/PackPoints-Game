import { randomUUID } from "crypto";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { ledgerEntries, stripeBankPayouts, stripeConnectAccounts, users, wallets } from "@shared/schema";
import { db } from "../db";
import {
  bankPayoutsEnabled,
  bankPayoutTransferKey,
  planBankPayout,
  runBankPayout,
  settleStuckPayouts,
  startConnectOnboarding,
  type BankPayoutStore,
  type PayoutAttempt,
  type StoredBankPayout,
} from "./bankPayouts";
import { liveBankPayoutStripe } from "./bankPayoutStripe";
import { registerBackgroundTimer } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";

const STUCK_STATUSES = ["held", "ambiguous"] as const;
const RECONCILE_MAX_AGE_MS = 10 * 60 * 1000;

function balanceFrom(result: { rows?: Array<{ balance: number | string }> }): number | null {
  const raw = result.rows?.[0]?.balance;
  if (raw == null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

async function destinationFor(userId: string): Promise<string | null> {
  const [connect] = await db.select({ stripeAccountId: stripeConnectAccounts.stripeAccountId })
    .from(stripeConnectAccounts)
    .where(eq(stripeConnectAccounts.userId, userId))
    .limit(1);
  return connect?.stripeAccountId ?? null;
}

function toStored(row: {
  id: string;
  userId: string;
  amountPackpts: number;
  amountCents: number;
  status: string;
  clientIdempotencyKey: string;
  stripeTransferId: string | null;
  createdAt: Date | null;
}, destination: string): StoredBankPayout {
  const status = row.status === "paid" || row.status === "failed" || row.status === "ambiguous" ? row.status : "held";
  return {
    id: row.id,
    userId: row.userId,
    amountPackpts: row.amountPackpts,
    amountCents: row.amountCents,
    status,
    idempotencyKey: row.clientIdempotencyKey,
    stripeTransferId: row.stripeTransferId,
    destination,
    createdAt: row.createdAt ?? new Date(0),
  };
}

const dbStore: BankPayoutStore = {
  async holdDebit(input) {
    return db.transaction(async (tx) => {
      const [existing] = await tx.select().from(stripeBankPayouts)
        .where(and(
          eq(stripeBankPayouts.userId, input.userId),
          eq(stripeBankPayouts.clientIdempotencyKey, input.idempotencyKey),
        ))
        .limit(1);
      if (existing) {
        const destination = await destinationFor(existing.userId);
        return { ok: true as const, created: false, payout: toStored(existing, destination ?? "") };
      }

      const [account] = await tx.select({
        isAdmin: users.isAdmin,
        isBot: users.isBot,
        isTestAccount: users.isTestAccount,
      }).from(users).where(eq(users.id, input.userId)).limit(1);
      if (!account) return { ok: false as const, status: 404 as const, error: "Not found" };

      const [connect] = await tx.select().from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.userId, input.userId))
        .limit(1);

      const [wallet] = await tx.select().from(wallets)
        .where(eq(wallets.userId, input.userId))
        .for("update")
        .limit(1);
      if (!wallet) return { ok: false as const, status: 400 as const, error: "Amount exceeds earned balance" };

      const [net] = (await tx.execute<{ earned_net: number; redeemed_today: number }>(sql`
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

      const plan = planBankPayout({
        account,
        amountPackpts: input.amountPackpts,
        earnedNet: Number(net?.earned_net) || 0,
        walletBalance: wallet.balance,
        redeemedToday: Number(net?.redeemed_today) || 0,
        connectAccountId: connect?.stripeAccountId ?? null,
        payoutId: `${input.userId}:${input.idempotencyKey}`,
      });
      if (!plan.ok) return plan;

      const payoutId = randomUUID();
      const inserted = await tx.insert(stripeBankPayouts).values({
        id: payoutId,
        userId: input.userId,
        amountPackpts: input.amountPackpts,
        amountCents: plan.amountCents,
        status: "held",
        clientIdempotencyKey: input.idempotencyKey,
      }).onConflictDoNothing({ target: [stripeBankPayouts.userId, stripeBankPayouts.clientIdempotencyKey] }).returning();
      if (inserted.length === 0) {
        const [won] = await tx.select().from(stripeBankPayouts)
          .where(and(
            eq(stripeBankPayouts.userId, input.userId),
            eq(stripeBankPayouts.clientIdempotencyKey, input.idempotencyKey),
          ))
          .limit(1);
        return { ok: true as const, created: false, payout: toStored(won, connect?.stripeAccountId ?? "") };
      }

      const decremented = await tx.execute<{ balance: number }>(sql`
        UPDATE wallets
        SET balance = balance - ${input.amountPackpts},
            lifetime_spent = lifetime_spent + ${input.amountPackpts},
            updated_at = NOW()
        WHERE id = ${wallet.id} AND balance >= ${input.amountPackpts}
        RETURNING balance
      `);
      const balanceAfter = balanceFrom(decremented);
      if (balanceAfter == null) {
        throw new Error("Bank payout debit lost the balance race");
      }
      await tx.insert(ledgerEntries).values({
        walletId: wallet.id,
        entryType: "REDEEM",
        amount: -input.amountPackpts,
        balanceAfter,
        reason: "Bank payout",
        source: "bank_payout",
        eventType: "bank_payout",
        refType: "stripe_bank_payout",
        refId: input.idempotencyKey,
        idempotencyKey: plan.redeem.idempotencyKey,
      });
      return {
        ok: true as const,
        created: true,
        payout: toStored(inserted[0], connect!.stripeAccountId),
      };
    });
  },

  async markPaid(id, transferId) {
    await db.update(stripeBankPayouts)
      .set({ status: "paid", stripeTransferId: transferId })
      .where(and(eq(stripeBankPayouts.id, id), inArray(stripeBankPayouts.status, ["held", "ambiguous"])));
  },

  async markAmbiguous(id) {
    await db.update(stripeBankPayouts)
      .set({ status: "ambiguous" })
      .where(and(eq(stripeBankPayouts.id, id), eq(stripeBankPayouts.status, "held")));
  },

  async reverseDefiniteFailure(payout) {
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(stripeBankPayouts)
        .where(eq(stripeBankPayouts.id, payout.id))
        .for("update")
        .limit(1);
      if (!row || row.status === "paid" || row.status === "failed") return;
      const [wallet] = await tx.select().from(wallets)
        .where(eq(wallets.userId, payout.userId))
        .for("update")
        .limit(1);
      if (!wallet) return;
      const restored = await tx.execute<{ balance: number }>(sql`
        UPDATE wallets
        SET balance = balance + ${payout.amountPackpts},
            lifetime_spent = GREATEST(lifetime_spent - ${payout.amountPackpts}, 0),
            updated_at = NOW()
        WHERE id = ${wallet.id}
        RETURNING balance
      `);
      const balanceAfter = balanceFrom(restored);
      if (balanceAfter == null) return;
      await tx.insert(ledgerEntries).values({
        walletId: wallet.id,
        entryType: "REVERSAL",
        amount: payout.amountPackpts,
        balanceAfter,
        reason: "Bank payout reversal",
        source: "bank_payout",
        eventType: "bank_payout_reversal",
        refType: "stripe_bank_payout",
        refId: payout.idempotencyKey,
        idempotencyKey: `${bankPayoutTransferKey(payout.userId, payout.idempotencyKey)}:reversal`,
      }).onConflictDoNothing({ target: ledgerEntries.idempotencyKey });
      await tx.update(stripeBankPayouts).set({ status: "failed" }).where(eq(stripeBankPayouts.id, payout.id));
    });
  },
};

export async function openBankPayoutConnect(userId: string): Promise<{ ok: true; url: string } | { ok: false; status: number; error: string }> {
  const [account] = await db.select({
    isAdmin: users.isAdmin,
    isBot: users.isBot,
    isTestAccount: users.isTestAccount,
  }).from(users).where(eq(users.id, userId)).limit(1);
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

export async function submitUserBankPayout(userId: string, rawAmount: unknown, idempotencyKey: unknown): Promise<PayoutAttempt> {
  return runBankPayout({
    userId,
    amountPackpts: rawAmount,
    idempotencyKey,
    store: dbStore,
    stripe: await liveBankPayoutStripe(),
  });
}

export async function listStuckBankPayouts(olderThan: Date): Promise<StoredBankPayout[]> {
  const rows = await db.select({
    id: stripeBankPayouts.id,
    userId: stripeBankPayouts.userId,
    amountPackpts: stripeBankPayouts.amountPackpts,
    amountCents: stripeBankPayouts.amountCents,
    status: stripeBankPayouts.status,
    clientIdempotencyKey: stripeBankPayouts.clientIdempotencyKey,
    createdAt: stripeBankPayouts.createdAt,
    stripeTransferId: stripeBankPayouts.stripeTransferId,
    destination: stripeConnectAccounts.stripeAccountId,
  }).from(stripeBankPayouts)
    .innerJoin(stripeConnectAccounts, eq(stripeConnectAccounts.userId, stripeBankPayouts.userId))
    .where(and(
      inArray(stripeBankPayouts.status, [...STUCK_STATUSES]),
      lt(stripeBankPayouts.createdAt, olderThan),
    ));
  return rows.map((row) => toStored(row, row.destination));
}

/** Asks Stripe again for held and ambiguous payouts. A timeout stays ambiguous. */
export async function reconcileStuckBankPayouts(now = new Date()): Promise<{ paid: number; failed: number; ambiguous: number; skipped: number }> {
  if (!bankPayoutsEnabled()) return { paid: 0, failed: 0, ambiguous: 0, skipped: 0 };
  const stuck = await listStuckBankPayouts(new Date(now.getTime() - RECONCILE_MAX_AGE_MS));
  return settleStuckPayouts({
    payouts: stuck,
    stripe: await liveBankPayoutStripe(),
    markPaid: (id, transferId) => dbStore.markPaid(id, transferId),
    reverseDefiniteFailure: (payout) => dbStore.reverseDefiniteFailure(payout),
  });
}

let reconcileTimer: ReturnType<typeof setInterval> | null = null;

export function startBankPayoutReconciler(): void {
  if (reconcileTimer) return;
  reconcileTimer = registerBackgroundTimer(setInterval(() => {
    if (isShuttingDown()) return;
    void reconcileStuckBankPayouts().catch((error) => {
      console.error("[BankPayout] reconcile failed", error instanceof Error ? error.message : error);
    });
  }, 5 * 60 * 1000));
  reconcileTimer.unref?.();
}
