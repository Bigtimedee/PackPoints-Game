/**
 * GET /api/qa/metrics/summary — token guard and aggregate payload. No live database.
 */
import { createServer } from "http";
import type { AddressInfo } from "net";
import { readdir, readFile } from "fs/promises";
import path from "path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AcquirerSummary } from "../services/acquirerMetrics";
import { registerMetricsQaRoutes, setMetricsSummaryLoaderForTests } from "../routes/metricsQa";

const TOKEN = "test-qa-metrics-token";
const previousToken = process.env.COVER_QA_TOKEN;

function setToken(value: string | undefined) {
  if (value === undefined) delete process.env.COVER_QA_TOKEN;
  else process.env.COVER_QA_TOKEN = value;
}

const summary: AcquirerSummary = {
  generatedAt: "2026-12-13T00:00:00.000Z",
  registeredUsers: { value: 12, reason: null },
  activity: { dau: 1, wau: 2, mau: 3, completedGames30d: 4, gamesPerActivePlayer: 1.3, reason: null },
  retentionWeeks: [],
  retentionReason: null,
  daily5Completions: [{ date: "2026-12-12", completions: 5 }],
  daily5Reason: null,
  points: { earned: 10, redeemed: 2, reason: null },
  catalog: { playableCards: 100, setsLive: 4, reason: null },
  gaps: [],
  definitions: { registeredUsers: "non-staff users" },
};

describe("GET /api/qa/metrics/summary", () => {
  const app = express();
  registerMetricsQaRoutes(app);
  const server = createServer(app);
  let base = "";

  beforeAll(async () => {
    setToken(TOKEN);
    setMetricsSummaryLoaderForTests(async () => summary);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    base = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    setMetricsSummaryLoaderForTests(null);
    setToken(previousToken);
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  it("returns 401 when the token is unset, missing, wrong, blank, or only in the query string", async () => {
    const missing = await fetch(`${base}/api/qa/metrics/summary`);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toContain("private, no-store");
    expect(missing.headers.get("x-robots-tag")).toBe("noindex");
    expect(await missing.json()).toEqual({ error: "Unauthorized" });

    const wrong = await fetch(`${base}/api/qa/metrics/summary`, { headers: { "X-QA-Token": "nope" } });
    expect(wrong.status).toBe(401);

    const queryOnly = await fetch(`${base}/api/qa/metrics/summary?token=${TOKEN}`);
    expect(queryOnly.status).toBe(401);
    expect(JSON.stringify(await queryOnly.json())).not.toContain(TOKEN);

    setToken(undefined);
    const unset = await fetch(`${base}/api/qa/metrics/summary`, { headers: { "X-QA-Token": TOKEN } });
    expect(unset.status).toBe(401);
    setToken(TOKEN);

    setToken("  ");
    const blank = await fetch(`${base}/api/qa/metrics/summary`, { headers: { "X-QA-Token": " " } });
    expect(blank.status).toBe(401);
    setToken(TOKEN);
  });

  it("returns the acquirer summary for a valid header and 500 without the loader error", async () => {
    const res = await fetch(`${base}/api/qa/metrics/summary?token=ignored`, {
      headers: { "X-QA-Token": TOKEN },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(await res.json()).toEqual(summary);

    setMetricsSummaryLoaderForTests(async () => {
      throw new Error("relation users secret@example.com");
    });
    const failed = await fetch(`${base}/api/qa/metrics/summary`, { headers: { "X-QA-Token": TOKEN } });
    expect(failed.status).toBe(500);
    expect(failed.headers.get("cache-control")).toContain("private, no-store");
    expect(await failed.json()).toEqual({ error: "Failed to load metrics" });
    setMetricsSummaryLoaderForTests(async () => summary);
  });
});

async function listSourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listSourceFiles(full));
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("metrics summary stays out of the client bundle", () => {
  it("is registered on the server and is not referenced under client/", async () => {
    const routes = await readFile(new URL("../routes.ts", import.meta.url), "utf8");
    const route = await readFile(new URL("../routes/metricsQa.ts", import.meta.url), "utf8");
    expect(routes).toContain("registerMetricsQaRoutes");
    expect(route).toContain('"/api/qa/metrics/summary"');
    expect(route).toContain("coverQaHeaderMatches");
    expect(route).toContain("getAcquirerSummary");
    expect(route).not.toMatch(/req\.query/);

    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../client");
    const files = await listSourceFiles(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = await readFile(file, "utf8");
      expect(text, file).not.toContain("/api/qa/metrics/summary");
    }
  });
});
