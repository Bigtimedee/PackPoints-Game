import type { Express, Request } from "express";
import { isAuthenticated } from "../auth";
import { bankPayoutsEnabled } from "../services/bankPayouts";

function sessionUserId(req: Request): string | null {
  const anyReq = req as Request & { user?: { claims?: { sub?: string } }; session?: { localUserId?: string } };
  return anyReq.user?.claims?.sub || anyReq.session?.localUserId || null;
}

/** Routes stay 404 until STRIPE_BANK_PAYOUTS_ENABLED=true. No placeholder copy. */
export function registerBankPayoutRoutes(app: Express): void {
  app.post("/api/bank-payouts/connect", isAuthenticated, async (req, res) => {
    if (!bankPayoutsEnabled()) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!sessionUserId(req)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    try {
      const { openBankPayoutConnect } = await import("../services/bankPayoutExecution");
      const result = await openBankPayoutConnect(sessionUserId(req)!);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ url: result.url });
    } catch (error) {
      console.error("[BankPayout] connect failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to start bank connection" });
    }
  });

  app.post("/api/bank-payouts", isAuthenticated, async (req, res) => {
    if (!bankPayoutsEnabled()) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const userId = sessionUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    try {
      const { submitUserBankPayout } = await import("../services/bankPayoutExecution");
      const result = await submitUserBankPayout(userId, req.body?.amountPackpts, req.body?.idempotencyKey);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (result.status === "ambiguous") {
        res.status(202).json({ id: result.id, status: "ambiguous" });
        return;
      }
      res.json({ id: result.id, transferId: result.transferId, status: "paid" });
    } catch (error) {
      console.error("[BankPayout] payout failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to submit bank payout" });
    }
  });
}
