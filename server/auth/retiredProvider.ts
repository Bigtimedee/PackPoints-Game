import type { Express, Request, Response } from "express";
import {
  clearAttributionCookie,
  clearSessionAttribution,
  isSameOriginRequest,
  sanitizeAttribution,
  setAttributionCookie,
} from "../lib/signupAttribution";

/** Historical provider identities stay in the database. These routes do not read provider environment variables or call a provider. */
export function registerRetiredProviderRoutes(app: Express): void {
  app.post("/api/auth/attribution", (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!isSameOriginRequest(req)) return res.status(403).json({ error: "Forbidden" });
    const attribution = sanitizeAttribution(req.body);
    if (!attribution) {
      clearAttributionCookie(res);
      clearSessionAttribution(req);
      return res.status(204).end();
    }
    setAttributionCookie(res, attribution);
    return res.status(204).end();
  });

  app.get("/api/auth/workos/start", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, "/auth?tab=login");
  });

  app.get("/api/auth/workos/callback", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(410).type("json").send({ error: "This sign-in provider has been retired. Use email and password, or reset your password with the same email." });
  });
}
