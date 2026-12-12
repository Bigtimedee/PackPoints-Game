import type { Express, Request, Response } from "express";
import { isAuthenticated } from "../auth";
import { requireAdmin } from "../auth/requireAdmin";
import { backfillWorkosIdentities } from "../services/workosIdentityBackfill";
import type { WorkosIdpIdentity } from "../services/directOauthResolve";

async function liveIdentities(workosUserId: string): Promise<WorkosIdpIdentity[]> {
  if (!process.env.WORKOS_API_KEY) return [];
  const { WorkOS } = await import("@workos-inc/node");
  const api = new WorkOS(process.env.WORKOS_API_KEY);
  const rows = await api.userManagement.getUserIdentities(workosUserId);
  return rows.map((row) => ({ provider: row.provider, idpId: row.idpId }));
}

function boundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function registerWorkosIdentityBackfill(app: Express): void {
  app.post("/api/admin/auth/backfill-workos-identities", isAuthenticated, requireAdmin, async (req: Request, res: Response) => {
    try {
      const dryRun = req.body?.dryRun !== false;
      const result = await backfillWorkosIdentities({
        dryRun,
        limit: boundedInt(req.body?.limit, 200, 1, 1000),
        offset: boundedInt(req.body?.offset, 0, 0, 1_000_000),
        fetchIdentities: liveIdentities,
        pauseMs: 125,
      });
      res.json(result);
    } catch (error) {
      console.error("[WorkosBackfill] failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to backfill identities" });
    }
  });
}
