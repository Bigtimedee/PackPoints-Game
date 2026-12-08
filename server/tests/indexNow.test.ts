import express from "express";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { describe, expect, it } from "vitest";
import {
  INDEXNOW_ENDPOINT,
  INDEXNOW_KEY,
  indexNowKeyPath,
  indexNowUrlList,
  registerIndexNowRoute,
  resetIndexNowForTests,
  submitIndexNow,
} from "../lib/indexNow";
import { CORE_SITEMAP_PATHS } from "../routes/seo.routes";

describe("IndexNow", () => {
  it("serves the public key file", async () => {
    const app = express();
    registerIndexNowRoute(app);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}${indexNowKeyPath()}`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(INDEXNOW_KEY);
      expect(res.headers.get("content-type")).toContain("text/plain");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it("submits sitemap urls once and does not throw when the network fails", async () => {
    resetIndexNowForTests();
    const urls = indexNowUrlList(["1986-topps-baseball-2b77043a"], CORE_SITEMAP_PATHS);
    expect(urls[0]).toBe("https://packpts.com/");
    expect(urls).toContain("https://packpts.com/guides");
    expect(urls).toContain("https://packpts.com/sets/1986-topps-baseball-2b77043a");
    const bodies: string[] = [];
    const ok = async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response("", { status: 200 });
    };
    const first = await submitIndexNow(urls, ok as typeof fetch);
    const second = await submitIndexNow(urls, ok as typeof fetch);
    expect(first).toEqual({ submitted: true, count: urls.length });
    expect(second).toEqual({ submitted: false, count: 0 });
    expect(bodies).toHaveLength(1);
    const payload = JSON.parse(bodies[0]);
    expect(payload.host).toBe("packpts.com");
    expect(payload.key).toBe(INDEXNOW_KEY);
    expect(payload.keyLocation).toBe(`https://packpts.com${indexNowKeyPath()}`);
    expect(payload.urlList).toEqual(urls);
    const failed = await submitIndexNow(["https://packpts.com/extra"], (async () => {
      throw new Error("offline");
    }) as typeof fetch);
    expect(failed).toEqual({ submitted: false, count: 0 });
    expect(INDEXNOW_ENDPOINT).toBe("https://api.indexnow.org/indexnow");
  });
});
