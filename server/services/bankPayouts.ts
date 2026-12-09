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

export async function submitBankPayout(input: {
  plan: Extract<PayoutPlan, { ok: true }>;
  destination: string;
  stripe: BankPayoutStripe;
}): Promise<{ ok: true; transferId: string } | { ok: false; reversal: LedgerInstruction }> {
  try {
    const transfer = await input.stripe.createTransfer({
      amountCents: input.plan.amountCents,
      destination: input.destination,
      idempotencyKey: input.plan.transferIdempotencyKey,
    });
    return { ok: true, transferId: transfer.id };
  } catch {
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
