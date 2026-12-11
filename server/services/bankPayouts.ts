/**
 * Bank payouts from earned PackPTS. Off unless STRIPE_BANK_PAYOUTS_ENABLED=true.
 * Stripe Connect hosted onboarding does KYC. Tests pass a fake Stripe client.
 */
export const BANK_PAYOUT_MIN_PACKPTS = 5_000;
export const BANK_PAYOUT_MAX_PACKPTS = 100_000;
export const BANK_PAYOUT_DAILY_CAP_PACKPTS = 100_000;
export const DEFAULT_PACKPTS_MICRO_USD = 2_000;

export function bankPayoutsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.STRIPE_BANK_PAYOUTS_ENABLED === "true";
}

export function packptsToCents(packpts: number, microUsdPerPoint = DEFAULT_PACKPTS_MICRO_USD): number {
  return Math.floor((packpts * microUsdPerPoint) / 10_000);
}

export function earnedPayoutAvailable(earnedNet: number, walletBalance: number): number {
  return Math.max(0, Math.min(earnedNet, walletBalance));
}

export type PayoutAccount = {
  isAdmin: boolean;
  isBot: boolean;
  isTestAccount: boolean;
};

export function payoutAccountBlocked(account: PayoutAccount): boolean {
  return account.isAdmin || account.isBot || account.isTestAccount;
}

export type BankPayoutStripe = {
  createExpressAccount(idempotencyKey: string): Promise<{ id: string }>;
  createAccountLink(accountId: string, idempotencyKey: string): Promise<{ url: string }>;
  createTransfer(input: { amountCents: number; destination: string; idempotencyKey: string }): Promise<{ id: string }>;
};

export type LedgerInstruction = {
  entryType: "REDEEM" | "REVERSAL";
  amount: number;
  idempotencyKey: string;
};

export type PayoutPlan =
  | { ok: false; status: 400 | 403 | 409; error: string }
  | {
      ok: true;
      amountCents: number;
      redeem: LedgerInstruction;
      transferIdempotencyKey: string;
    };

export function planBankPayout(input: {
  account: PayoutAccount;
  amountPackpts: number;
  earnedNet: number;
  walletBalance: number;
  redeemedToday: number;
  connectAccountId: string | null;
  payoutId: string;
  microUsdPerPoint?: number;
}): PayoutPlan {
  if (payoutAccountBlocked(input.account)) return { ok: false, status: 403, error: "Not available for this account" };
  if (!input.connectAccountId) return { ok: false, status: 409, error: "Connect a bank account first" };
  if (!Number.isInteger(input.amountPackpts) || input.amountPackpts < BANK_PAYOUT_MIN_PACKPTS || input.amountPackpts > BANK_PAYOUT_MAX_PACKPTS) {
    return { ok: false, status: 400, error: "Amount is outside the payout limits" };
  }
  if (input.redeemedToday + input.amountPackpts > BANK_PAYOUT_DAILY_CAP_PACKPTS) {
    return { ok: false, status: 400, error: "Daily payout cap reached" };
  }
  const available = earnedPayoutAvailable(input.earnedNet, input.walletBalance);
  if (input.amountPackpts > available) return { ok: false, status: 400, error: "Amount exceeds earned balance" };
  const amountCents = packptsToCents(input.amountPackpts, input.microUsdPerPoint);
  if (amountCents < 1) return { ok: false, status: 400, error: "Amount is outside the payout limits" };
  const transferIdempotencyKey = `bank-payout:${input.payoutId}`;
  return {
    ok: true,
    amountCents,
    transferIdempotencyKey,
    redeem: { entryType: "REDEEM", amount: -input.amountPackpts, idempotencyKey: transferIdempotencyKey },
  };
}

export function connectIdempotencyKeys(userId: string, day: string): { account: string; link: string } {
  return { account: `bank-connect-account:${userId}`, link: `bank-connect-link:${userId}:${day}` };
}

export async function startConnectOnboarding(input: {
  userId: string;
  existingAccountId: string | null;
  day: string;
  stripe: BankPayoutStripe;
}): Promise<{ accountId: string; url: string }> {
  const keys = connectIdempotencyKeys(input.userId, input.day);
  const accountId = input.existingAccountId ?? (await input.stripe.createExpressAccount(keys.account)).id;
  const link = await input.stripe.createAccountLink(accountId, keys.link);
  return { accountId, url: link.url };
}

const AMBIGUOUS_NETWORK_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

/** A timeout or dropped connection may mean Stripe already sent the money. */
export function payoutStripeFailureIsAmbiguous(error: unknown): boolean {
  if (error == null) return false;
  if (typeof error !== "object") {
    const message = String(error).toLowerCase();
    return message.includes("timeout") || message.includes("network");
  }
  const err = error as { type?: string; code?: string; message?: string; cause?: unknown };
  const type = String(err.type || "");
  const code = String(err.code || "");
  const message = String(err.message || "").toLowerCase();
  const status = Number((err as { statusCode?: unknown; status?: unknown }).statusCode ?? (err as { status?: unknown }).status);
  if (type === "StripeConnectionError" || type === "StripeAPIError") return true;
  if (Number.isFinite(status) && status >= 500) return true;
  if (AMBIGUOUS_NETWORK_CODES.has(code)) return true;
  if (message.includes("timeout") || message.includes("timed out") || message.includes("network") || message.includes("socket hang up")) {
    return true;
  }
  if (err.cause && err.cause !== error) return payoutStripeFailureIsAmbiguous(err.cause);
  return false;
}

export function normalizePayoutIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (key.length < 8 || key.length > 200) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(key)) return null;
  return key;
}

/** Stripe drops an idempotency key after 24 hours. Stop retrying before that. */
export const BANK_PAYOUT_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

export function bankPayoutTransferKey(userId: string, clientKey: string): string {
  return `bank-payout:${userId}:${clientKey}`;
}

export function payoutWithinStripeIdempotencyWindow(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() < BANK_PAYOUT_IDEMPOTENCY_WINDOW_MS;
}

export type StoredBankPayout = {
  id: string;
  userId: string;
  amountPackpts: number;
  amountCents: number;
  status: "held" | "ambiguous" | "paid" | "failed";
  idempotencyKey: string;
  stripeTransferId: string | null;
  destination: string;
  createdAt: Date;
};

export type PayoutAttempt =
  | { ok: true; id: string; status: "paid"; transferId: string }
  | { ok: true; id: string; status: "ambiguous" }
  | { ok: false; status: number; error: string };

export interface BankPayoutStore {
  holdDebit(input: {
    userId: string;
    idempotencyKey: string;
    amountPackpts: number;
  }): Promise<
    | { ok: true; payout: StoredBankPayout; created: boolean }
    | { ok: false; status: 400 | 403 | 404 | 409; error: string }
  >;
  markPaid(id: string, transferId: string): Promise<void>;
  markAmbiguous(id: string): Promise<void>;
  reverseDefiniteFailure(payout: StoredBankPayout): Promise<void>;
}

export async function submitBankPayout(input: {
  plan: Extract<PayoutPlan, { ok: true }>;
  destination: string;
  stripe: BankPayoutStripe;
}): Promise<{ ok: true; transferId: string } | { ok: false; ambiguous: true } | { ok: false; reversal: LedgerInstruction }> {
  try {
    const transfer = await input.stripe.createTransfer({
      amountCents: input.plan.amountCents,
      destination: input.destination,
      idempotencyKey: input.plan.transferIdempotencyKey,
    });
    return { ok: true, transferId: transfer.id };
  } catch (error) {
    if (payoutStripeFailureIsAmbiguous(error)) return { ok: false, ambiguous: true };
    return {
      ok: false,
      reversal: {
        entryType: "REVERSAL",
        amount: -input.plan.redeem.amount,
        idempotencyKey: `${input.plan.transferIdempotencyKey}:reversal`,
      },
    };
  }
}

function replayPayout(payout: StoredBankPayout): PayoutAttempt {
  if (payout.status === "paid" && payout.stripeTransferId) {
    return { ok: true, id: payout.id, status: "paid", transferId: payout.stripeTransferId };
  }
  if (payout.status === "ambiguous" || payout.status === "held") {
    return { ok: true, id: payout.id, status: "ambiguous" };
  }
  return { ok: false, status: 502, error: "Bank payout failed" };
}

/** Debit once, then call Stripe. A repeated client key returns the first attempt. */
export async function runBankPayout(input: {
  userId: string;
  amountPackpts: unknown;
  idempotencyKey: unknown;
  store: BankPayoutStore;
  stripe: BankPayoutStripe;
}): Promise<PayoutAttempt> {
  const idempotencyKey = normalizePayoutIdempotencyKey(input.idempotencyKey);
  if (!idempotencyKey) return { ok: false, status: 400, error: "Idempotency key is required" };
  const amountPackpts = input.amountPackpts;
  if (typeof amountPackpts !== "number") return { ok: false, status: 400, error: "Amount is outside the payout limits" };
  const held = await input.store.holdDebit({ userId: input.userId, idempotencyKey, amountPackpts });
  if (!held.ok) return held;
  if (!held.created) return replayPayout(held.payout);
  const transferKey = bankPayoutTransferKey(held.payout.userId, held.payout.idempotencyKey);
  const plan: Extract<PayoutPlan, { ok: true }> = {
    ok: true,
    amountCents: held.payout.amountCents,
    transferIdempotencyKey: transferKey,
    redeem: {
      entryType: "REDEEM",
      amount: -held.payout.amountPackpts,
      idempotencyKey: transferKey,
    },
  };
  const submitted = await submitBankPayout({ plan, destination: held.payout.destination, stripe: input.stripe });
  if (submitted.ok) {
    await input.store.markPaid(held.payout.id, submitted.transferId);
    return { ok: true, id: held.payout.id, status: "paid", transferId: submitted.transferId };
  }
  if ("ambiguous" in submitted) {
    await input.store.markAmbiguous(held.payout.id);
    return { ok: true, id: held.payout.id, status: "ambiguous" };
  }
  await input.store.reverseDefiniteFailure(held.payout);
  return { ok: false, status: 502, error: "Bank payout failed" };
}

export type StuckPayoutOutcome =
  | { outcome: "paid"; transferId: string }
  | { outcome: "failed" }
  | { outcome: "ambiguous" };

/** Retry a stuck held or ambiguous payout with the same Stripe idempotency key. */
export async function reconcileOneStuckPayout(input: {
  payout: StoredBankPayout;
  stripe: BankPayoutStripe;
}): Promise<StuckPayoutOutcome> {
  const plan = planBankPayout({
    account: { isAdmin: false, isBot: false, isTestAccount: false },
    amountPackpts: input.payout.amountPackpts,
    earnedNet: input.payout.amountPackpts,
    walletBalance: input.payout.amountPackpts,
    redeemedToday: 0,
    connectAccountId: input.payout.destination,
    payoutId: `${input.payout.userId}:${input.payout.idempotencyKey}`,
  });
  if (!plan.ok) return { outcome: "failed" };
  const submitted = await submitBankPayout({ plan, destination: input.payout.destination, stripe: input.stripe });
  if (submitted.ok) return { outcome: "paid", transferId: submitted.transferId };
  if ("ambiguous" in submitted) return { outcome: "ambiguous" };
  return { outcome: "failed" };
}

export async function settleStuckPayouts(input: {
  payouts: readonly StoredBankPayout[];
  stripe: BankPayoutStripe;
  now?: Date;
  markPaid: (id: string, transferId: string) => Promise<void>;
  reverseDefiniteFailure: (payout: StoredBankPayout) => Promise<void>;
}): Promise<{ paid: number; failed: number; ambiguous: number; skipped: number }> {
  const now = input.now ?? new Date();
  const counts = { paid: 0, failed: 0, ambiguous: 0, skipped: 0 };
  for (const payout of input.payouts) {
    if (!payoutWithinStripeIdempotencyWindow(payout.createdAt, now)) {
      counts.skipped += 1;
      console.warn(`[BankPayout] skip retry past Stripe idempotency window payout=${payout.id} user=${payout.userId.slice(0, 8)}`);
      continue;
    }
    const outcome = await reconcileOneStuckPayout({ payout, stripe: input.stripe });
    if (outcome.outcome === "paid") {
      await input.markPaid(payout.id, outcome.transferId);
      counts.paid += 1;
    } else if (outcome.outcome === "failed") {
      await input.reverseDefiniteFailure(payout);
      counts.failed += 1;
    } else {
      counts.ambiguous += 1;
    }
  }
  return counts;
}
