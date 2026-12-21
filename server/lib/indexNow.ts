/**
 * IndexNow: a public key file plus one non-blocking submit of the sitemap
 * URLs after boot. The key is public by design (it is the file body).
 */
import type { Express, Request, Response } from "express";
import { ORIGIN } from "./seoPages";

export const INDEXNOW_KEY = "8c3e1a9b7d4f42e0a6b15c8d9e0f3a27";
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";

export function indexNowKeyPath(): string {
  return `/${INDEXNOW_KEY}.txt`;
}

export function indexNowUrlList(setSlugs: string[], corePaths: readonly string[]): string[] {
  const core = corePaths.map((p) => `${ORIGIN}${p === "/" ? "/" : p}`);
  const sets = setSlugs.filter(Boolean).map((slug) => `${ORIGIN}/sets/${slug}`);
  return [...new Set([...core, ...sets])];
}

let submittedSignature: string | null = null;
let inFlight = false;

export function resetIndexNowForTests(): void {
  submittedSignature = null;
  inFlight = false;
}

export function registerIndexNowRoute(app: Express): void {
  app.get(indexNowKeyPath(), (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.type("text/plain; charset=utf-8").send(INDEXNOW_KEY);
  });
}

/**
 * POST the URL list once per process for a given set of URLs.
 * A failed attempt can run again. Never throws.
 */
export async function submitIndexNow(
  urls: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ submitted: boolean; count: number }> {
  const list = [...new Set(urls.map((u) => u.trim()).filter((u) => u.startsWith(`${ORIGIN}/`) || u === `${ORIGIN}/`))];
  if (!list.length || inFlight) return { submitted: false, count: 0 };
  const signature = list.slice().sort().join("\n");
  if (signature === submittedSignature) return { submitted: false, count: 0 };
  inFlight = true;
  try {
    const res = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: "packpts.com",
        key: INDEXNOW_KEY,
        keyLocation: `${ORIGIN}${indexNowKeyPath()}`,
        urlList: list,
      }),
    });
    if (res.ok) {
      submittedSignature = signature;
      console.log(`[IndexNow] submitted ${list.length} urls`);
      return { submitted: true, count: list.length };
    }
    console.error(`[IndexNow] submit status ${res.status}`);
    return { submitted: false, count: 0 };
  } catch (err) {
    console.error("[IndexNow] submit skipped:", (err as Error)?.message);
    return { submitted: false, count: 0 };
  } finally {
    inFlight = false;
  }
}

/** Fire-and-forget. Does not delay boot or any request. */
export function startIndexNowOnce(): void {
  void (async () => {
    try {
      const [{ defaultSeoDeps }, { buildSitemapPaths }] = await Promise.all([
        import("./spaIndexHtml"),
        import("../routes/seo.routes"),
      ]);
      const sets = await defaultSeoDeps.listSets();
      await submitIndexNow(buildSitemapPaths(sets).map((p) => `${ORIGIN}${p === "/" ? "/" : p}`));
    } catch (err) {
      console.error("[IndexNow] submit skipped:", (err as Error)?.message);
    }
  })();
}
