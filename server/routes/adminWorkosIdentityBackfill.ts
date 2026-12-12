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

export function registerWorkosIdentityBackfill(app: Express): void {
  app.post("/api/admin/auth/backfill-workos-identities", isAuthenticated, requireAdmin, async (req: Request, res: Response) => {
    try {
      const dryRun = req.body?.dryRun === true;
      const result = await backfillWorkosIdentities({
        dryRun,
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
