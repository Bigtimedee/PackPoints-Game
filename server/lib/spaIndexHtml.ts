/**
 * Head rewrites applied wherever the SPA index.html is sent.
 */
import { injectPlaySetsOgHtml, isPlaySetsHtmlPath } from "./playSetsOg";
import { injectSpaRouteMeta } from "./routeOg";
import { seoSetsFromCatalog } from "./publicSetCatalog";
import { GUIDE_PATHS } from "@shared/questionGuides";
import { isHubPath } from "@shared/setHubs";
import { renderSeoHtml, resolveSeoPage, type SeoDeps, type SeoSet } from "./seoPages";
import { runBackgroundTick } from "../startup/backgroundWork";
import { isShuttingDown } from "../startup/shutdownState";

let setsDocumentGeneration = 0;

async function listSeoSets(): Promise<SeoSet[]> {
  // Read the public catalog cache. A separate 5-minute SEO cache kept a short
  // boot list on /sitemap.xml and /llms.txt after the catalog had recovered.
  const { listPublicSetCatalog } = await import("../services/publicSets");
  return seoSetsFromCatalog(await listPublicSetCatalog());
}

/**
 * /sets first paint: the exact /api/sets?limit=50 payload, inlined as JSON so
 * the app renders the list on its first render (no fetch), and the server
 * first row, preloads and the app's <img>s all use the same cover URLs.
 */
let setsPayloadCache: { at: number; payload: { sets: any[]; coversDisabled?: boolean } } | null = null;
const SETS_PAYLOAD_TTL_MS = 30_000;
let setsPayloadInflight: Promise<{ sets: any[]; coversDisabled?: boolean }> | null = null;

function trackSetsPayload(job: Promise<{ sets: any[]; coversDisabled?: boolean }>): Promise<{ sets: any[]; coversDisabled?: boolean }> {
  const tracked = job.finally(() => {
    if (setsPayloadInflight === tracked) setsPayloadInflight = null;
  });
  setsPayloadInflight = tracked;
  return tracked;
}

/** Stale-while-revalidate: a cached payload is served at once and refreshed in the background. */
async function setsIndexPayload(): Promise<{ sets: any[]; coversDisabled?: boolean }> {
  if (setsPayloadCache) {
    if (Date.now() - setsPayloadCache.at >= SETS_PAYLOAD_TTL_MS && !setsPayloadInflight) {
      trackSetsPayload(loadSetsIndexPayload(setsDocumentGeneration)).catch(() => {});
    }
    return setsPayloadCache.payload;
  }
  if (!setsPayloadInflight) trackSetsPayload(loadSetsIndexPayload(setsDocumentGeneration));
  return setsPayloadInflight!;
}

/**
 * Publish and quarantine drop the inlined /sets document. The next request
 * waits on a fresh list instead of painting the previous set count.
 */
export function invalidateSetsIndexDocument(): void {
  setsDocumentGeneration += 1;
  setsPayloadCache = null;
  setsPayloadInflight = null;
}

/** True while a reload would still inline the previous /sets list. */
export function setsIndexPayloadIsCached(): boolean {
  return setsPayloadCache != null;
}

/** Warm the /sets payload after boot so the first visitor is not the one who pays for it. */
export function warmSetsIndexPayload(): void {
  if (isShuttingDown()) return;
  runBackgroundTick(() => setsIndexPayload());
}

async function loadSetsIndexPayload(generation = setsDocumentGeneration): Promise<{ sets: any[]; coversDisabled?: boolean }> {
  const [{ listPublicSetCatalog }, { setsCoversDisabled }] = await Promise.all([
    import("../services/publicSets"), import("./setsCoversDisabled"),
  ]);
  const sets = await listPublicSetCatalog();
  const payload = setsCoversDisabled() ? { sets, coversDisabled: true } : { sets };
  if (generation === setsDocumentGeneration) setsPayloadCache = { at: Date.now(), payload };
  return payload;
}

function isSetsIndexUrl(url: string): boolean {
  const p = (url || "/").split("?")[0].split("#")[0].replace(/\/+$/, "");
  return p === "/sets";
}

export const defaultSeoDeps: SeoDeps = {
  listSets: listSeoSets,
  async resolveSet(idOrSlug) {
    const { resolvePlaySetsSet } = await import("./resolvePlaySetsSet");
    const found = await resolvePlaySetsSet(idOrSlug);
    if (!found) return null;
    const listed = (await listSeoSets()).find((s) => s.id === found.id);
    if (listed) return listed;
    const { expansionTargetById } = await import("../services/baseballExpansion/registry");
    const target = expansionTargetById(found.id);
    if (target?.role !== "missing") return "custom";
    let cardCount = 0;
    try {
      const { eligibleCountsForSetIds } = await import("../services/playableSetEligibility");
      cardCount = (await eligibleCountsForSetIds([found.id])).get(found.id) ?? 0;
    } catch {
      cardCount = 0;
    }
    return {
      id: found.id,
      setName: found.setName,
      year: target.identity.year,
      brand: target.identity.brand,
      sport: "baseball",
      cardCount,
      slug: target.slug,
      coverUrls: [],
    };
  },
};

let depsOverride: SeoDeps | null = null;
export function setSeoDepsForTests(d: SeoDeps | null): void { depsOverride = d; }

import { injectRouteModulePreload } from "./routeModulePreload";
import { stripHtmlComments } from "./stripHtmlComments";
export { stripHtmlComments };

export async function decorateSpaIndexPage(html: string, url: string): Promise<{ html: string; status: number; location?: string }> {
  const out = await decorateSpaIndexPageRaw(html, url);
  return { ...out, html: injectRouteModulePreload(stripHtmlComments(out.html), url) };
}

async function decorateSpaIndexPageRaw(html: string, url: string): Promise<{ html: string; status: number; location?: string }> {
  const withSets = isPlaySetsHtmlPath(url) ? await injectPlaySetsOgHtml(html, url) : html;
  const withRoute = injectSpaRouteMeta(withSets, url);
  try {
    let deps = depsOverride ?? defaultSeoDeps;
    let inline = "";
    if (!depsOverride && isSetsIndexUrl(url)) {
      try {
        // Never hold the page: at boot the list can wait for the mask pass.
        const payload = await Promise.race([
          setsIndexPayload(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("sets payload slow")), 400).unref?.()),
        ]);
        const sets = seoSetsFromCatalog(payload.sets);
        deps = { ...deps, listSets: async () => sets };
        inline = `<script type="application/json" id="pp-sets-data">${JSON.stringify(payload).replace(/</g, "\\u003c")}</script>`;
      } catch { inline = ""; }
    }
    const page = await resolveSeoPage(url, deps);
    const rendered = renderSeoHtml(withRoute, page);
    let guideInline = "";
    const guidePath = (url || "/").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
    if (GUIDE_PATHS.includes(guidePath) || isHubPath(guidePath)) {
      try {
        const listed = await deps.listSets();
        const slim = listed.map((s) => ({ id: s.id, setName: s.setName, slug: s.slug, year: s.year, sport: s.sport, brand: s.brand, cardCount: s.cardCount, createdAt: s.createdAt ?? null }));
        guideInline = `<script type="application/json" id="pp-guide-sets">${JSON.stringify(slim).replace(/</g, "\\u003c")}</script>`;
      } catch { guideInline = ""; }
    }
    const tail = `${inline}${guideInline}`;
    const location = page.location || page.redirectTo;
    return { html: tail ? rendered.replace(/<\/body>/i, `${tail}\n</body>`) : rendered, status: page.status, ...(location ? { location } : {}) };
  } catch (err) {
    console.error("[SEO] page render skipped:", (err as Error)?.message);
    return { html: withRoute, status: 200 };
  }
}

export async function decorateSpaIndexHtml(html: string, url: string): Promise<string> {
  return (await decorateSpaIndexPage(html, url)).html;
}
