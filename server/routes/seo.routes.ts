/** robots.txt and sitemap.xml (SEO_PLAN.md P0). */
import type { Express, Request, Response } from "express";
import { GUIDE_PAGES, GUIDE_PATHS, GUIDE_UPDATED, guideUpdated } from "@shared/questionGuides";
import { defaultSeoDeps } from "../lib/spaIndexHtml";
import { registerIndexNowRoute } from "../lib/indexNow";
import { hubPaths, qualifyHubs, type HubSet } from "@shared/setHubs";
import { ORIGIN, type SeoSet } from "../lib/seoPages";

export const ROBOTS_TXT = [
  "User-agent: *",
  "Allow: /",
  "Disallow: /api/qa/",
  "Disallow: /api/play/",
  "Disallow: /admin",
  "",
  `Sitemap: ${ORIGIN}/sitemap.xml`,
  "",
].join("\n");

export const CORE_PAGE_PATHS = ["/", "/daily", "/sets", "/how-to-play", "/points", "/about"] as const;
/** Core pages plus the guides hub and every live guide. Kept for IndexNow callers. */
export const CORE_SITEMAP_PATHS = [...CORE_PAGE_PATHS, ...GUIDE_PATHS];

export type SitemapSet = HubSet;

export { hubPaths };

export function buildSitemapPaths(sets: SitemapSet[]): string[] {
  return [...CORE_PAGE_PATHS, ...GUIDE_PATHS, ...hubPaths(sets), ...sets.map((s) => `/sets/${s.slug}`)];
}

function datePart(value: string | null | undefined): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

function lastmodFor(path: string, sets: SitemapSet[], today: string): string {
  const hub = qualifyHubs(sets).find((h) => h.path === path);
  if (hub) return hub.stats.lastmod ?? today;
  if (path.startsWith("/sets/") && path !== "/sets") {
    const slug = path.slice("/sets/".length);
    return datePart(sets.find((s) => s.slug === slug)?.createdAt) ?? today;
  }
  if (path === "/guides") return GUIDE_UPDATED;
  const guide = GUIDE_PAGES.find((g) => g.path === path);
  if (guide) return guideUpdated(guide);
  return today;
}

export function buildSitemapXml(sets: SitemapSet[], today = new Date().toISOString().slice(0, 10)): string {
  const urls = buildSitemapPaths(sets);
  const body = urls.map((u) => `  <url><loc>${ORIGIN}${u === "/" ? "/" : u}</loc><lastmod>${lastmodFor(u, sets, today)}</lastmod></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

/** /llms.txt (llmstxt.org format): plain facts about PackPTS for AI answer engines. */
export function buildLlmsTxt(sets: HubSet[]): string {
  const setLines = sets.map((s) => `- [${(s.setName || s.slug).replace(/[\[\]]/g, "")}](${ORIGIN}/sets/${s.slug})`);
  return [
    "# PackPTS",
    "",
    "> PackPTS is a free sports card guessing game. Each card is shown with the player's name blacked out, and you guess who it is. Correct guesses earn PackPTS points. Play the Daily 5, solo rounds, and 1v1 matches, build a streak, and climb the leaderboard.",
    "",
    "PackPTS is played in the browser at packpts.com. Daily 5 is a free daily puzzle of five masked cards that is the same for every player. Sets lets you play through classic card sets such as junk wax era baseball.",
    "",
    "## Play",
    "",
    `- [Home](${ORIGIN}/): start playing`,
    `- [Daily 5](${ORIGIN}/daily): a five-card guess-the-player puzzle`,
    `- [How to play](${ORIGIN}/how-to-play): rules and scoring`,
    `- [How points work](${ORIGIN}/points): earn points by playing, then build a streak and climb the leaderboard`,
    `- [Sets](${ORIGIN}/sets): every playable card set`,
    `- [About](${ORIGIN}/about)`,
    `- [Collector guides](${ORIGIN}/guides)`,
    ...GUIDE_PAGES.map((g) => `- [${g.h1.replace(/[\[\]]/g, "")}](${ORIGIN}${g.path})`),
    "",
    ...(qualifyHubs(sets as HubSet[]).length ? ["## Browse", "", ...qualifyHubs(sets as HubSet[]).map((h) => `- [${h.label}](${ORIGIN}${h.path})`), ""] : []),
    ...(setLines.length ? ["## Card sets", "", ...setLines, ""] : []),
    "## Optional",
    "",
    `- [Terms of Service](${ORIGIN}/terms-of-service)`,
    `- [Privacy Policy](${ORIGIN}/privacy-policy)`,
    `- [Sitemap](${ORIGIN}/sitemap.xml)`,
    "",
  ].join("\n");
}

export function registerSeoRoutes(app: Express): void {
  registerIndexNowRoute(app);
  app.get("/robots.txt", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.type("text/plain; charset=utf-8").send(ROBOTS_TXT);
  });
  app.get("/llms.txt", async (_req: Request, res: Response) => {
    let sets: SeoSet[] = [];
    try { sets = await defaultSeoDeps.listSets(); } catch { /* core pages only */ }
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.type("text/plain; charset=utf-8").send(buildLlmsTxt(sets));
  });
  app.get("/sitemap.xml", async (_req: Request, res: Response) => {
    let sets: SeoSet[] = [];
    try { sets = await defaultSeoDeps.listSets(); } catch { /* core pages only */ }
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.type("application/xml; charset=utf-8").send(buildSitemapXml(sets));
  });
}
