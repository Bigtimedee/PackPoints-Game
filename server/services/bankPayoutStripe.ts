import type { BankPayoutStripe } from "./bankPayouts";

/** Live Stripe client. Tests do not import this module. */
export async function liveBankPayoutStripe(): Promise<BankPayoutStripe> {
  const { getStripeClient } = await import("../stripeClient");
  const stripe = await getStripeClient();
  const base = process.env.APP_BASE_URL || "https://packpts.com";
  return {
    async createExpressAccount(idempotencyKey) {
      const account = await stripe.accounts.create({
        type: "express",
        country: "US",
        capabilities: { transfers: { requested: true } },
      }, { idempotencyKey });
      return { id: account.id };
    },
    async createAccountLink(accountId, idempotencyKey) {
      const link = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${base}/wallet`,
        return_url: `${base}/wallet`,
        type: "account_onboarding",
      }, { idempotencyKey });
      return { url: link.url };
    },
    async createTransfer(input) {
      const transfer = await stripe.transfers.create({
        amount: input.amountCents,
        currency: "usd",
        destination: input.destination,
      }, { idempotencyKey: input.idempotencyKey });
      return { id: transfer.id };
    },
  };
}
