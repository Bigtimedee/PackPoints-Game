import type { Express } from "express";
import { isAuthenticated } from "../auth";
import { requireAdmin } from "../auth/requireAdmin";
import { getAcquirerSummary } from "../services/acquirerMetrics";

export function registerAdminMetricsRoutes(app: Express): void {
  app.get("/api/admin/metrics/summary", isAuthenticated, requireAdmin, async (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await getAcquirerSummary());
    } catch (error) {
      console.error("[AcquirerMetrics] summary failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to load metrics" });
    }
  });
}
