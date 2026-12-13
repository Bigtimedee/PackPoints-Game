/**
 * Weekly growth counts. Same QA token as /api/qa/signups: COVER_QA_TOKEN plus
 * header X-QA-Token. A query param is ignored. Missing, blank, or wrong token
 * is 401. Aggregates only. Do not reference /api/qa/metrics/summary from client code.
 */
import type { Express, Request, Response } from "express";
import { coverQaEnabled, coverQaHeaderMatches } from "../lib/coverQaAuth";
import { applyNoStoreHeaders, stripConditionalValidators } from "../lib/noStoreResponse";
import type { AcquirerSummary } from "../services/acquirerMetrics";

export type MetricsSummaryLoader = () => Promise<AcquirerSummary>;

async function defaultLoader(): Promise<AcquirerSummary> {
  const { getAcquirerSummary } = await import("../services/acquirerMetrics");
  return getAcquirerSummary();
}

let loader: MetricsSummaryLoader = defaultLoader;

export function setMetricsSummaryLoaderForTests(next: MetricsSummaryLoader | null): void {
  loader = next ?? defaultLoader;
}

function qaJson(req: Request, res: Response, status: number, payload: unknown): void {
  stripConditionalValidators(req);
  applyNoStoreHeaders(res);
  res.setHeader("X-Robots-Tag", "noindex");
  const body = JSON.stringify(payload);
  res.status(status);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

function authorized(req: Request): boolean {
  return coverQaEnabled() && coverQaHeaderMatches(req.get("x-qa-token"));
}

export function registerMetricsQaRoutes(app: Express): void {
  app.get("/api/qa/metrics/summary", (req, res) => {
    if (!authorized(req)) {
      qaJson(req, res, 401, { error: "Unauthorized" });
      return;
    }
    void loader()
      .then((summary) => {
        if (!res.headersSent) qaJson(req, res, 200, summary);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[qa/metrics] failed", message);
        if (!res.headersSent) qaJson(req, res, 500, { error: "Failed to load metrics" });
      });
  });
}
