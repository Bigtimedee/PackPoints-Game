/**
 * Sitemap set URLs, llms.txt set names, and the /daily count match the
 * GET /api/sets list. That list is listPublicSetCatalog(), which is
 * listIntegratedPublicSets at PUBLIC_SET_CATALOG_LIMIT.
 */
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { applySetDisplayTitle } from "@shared/setDisplayOverride";
import { PUBLIC_SET_CATALOG_LIMIT, seoSetsFromCatalog, type PublicCatalogRow } from "../lib/publicSetCatalog";
import { resolveSeoPage } from "../lib/seoPages";
import { buildLlmsTxt, buildSitemapXml } from "../routes/seo.routes";

const root = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const apiSets = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/seoSets.json"), "utf8")) as PublicCatalogRow[];

function sitemapSetPaths(xml: string): string[] {
  return [...xml.matchAll(/<loc>https:\/\/packpts\.com(\/sets\/[^<]+)<\/loc>/g)].map((m) => m[1]).filter((p) => !/^\/sets\/(sport|year|brand|era)\//.test(p));
}

function llmsSetLines(txt: string): { name: string; path: string }[] {
  const section = txt.split("## Card sets")[1]?.split("## Optional")[0] ?? "";
  return [...section.matchAll(/^- \[(.+?)\]\(https:\/\/packpts\.com(\/sets\/[^)]+)\)/gm)].map((m) => ({ name: m[1], path: m[2] }));
}

describe("public set catalog", () => {
  it("sitemap set URLs and llms.txt set names equal the /api/sets list", async () => {
    expect(apiSets.length).toBeGreaterThanOrEqual(10);
    const sets = seoSetsFromCatalog(apiSets);
    expect(sets.map((s) => s.setName)).toEqual(apiSets.map((s) => applySetDisplayTitle(s.id, s.setName)));
    expect(sets.map((s) => s.id)).toEqual(apiSets.map((s) => s.id));

    const xml = buildSitemapXml(sets);
    const txt = buildLlmsTxt(sets);
    const paths = sets.map((s) => `/sets/${s.slug}`);
    expect(sitemapSetPaths(xml)).toEqual(paths);
    const lines = llmsSetLines(txt);
    expect(lines.map((l) => l.name)).toEqual(sets.map((s) => s.setName));
    expect(lines.map((l) => l.path)).toEqual(paths);

    const daily = await resolveSeoPage("/daily", { listSets: async () => sets, resolveSet: async () => null });
    expect(daily.main).toContain(`Right now ${apiSets.length} integrated sets are open for free play.`);
    expect(daily.main).toContain(`covers ${apiSets.length} integrated sets`);
    expect(daily.main).not.toMatch(/of the \d+ integrated sets/);
  });

  it("sitemap, llms.txt, and /daily read listPublicSetCatalog, the /api/sets page", () => {
    expect(PUBLIC_SET_CATALOG_LIMIT).toBe(50);
    const setsSrc = read("server/services/publicSets.ts");
    expect(setsSrc).toContain("return listIntegratedPublicSets({ limit: PUBLIC_SET_CATALOG_LIMIT, offset: 0 })");
    expect(setsSrc).toContain("Math.min(Number(query.limit) || PUBLIC_SET_CATALOG_LIMIT, PUBLIC_SET_CATALOG_LIMIT)");
    const spa = read("server/lib/spaIndexHtml.ts");
    expect(spa).toContain("seoSetsFromCatalog(await listPublicSetCatalog())");
    expect(spa).toContain("const sets = await listPublicSetCatalog()");
    expect(spa).not.toContain("limit: 200");
    const routes = read("server/routes/seo.routes.ts");
    expect(routes).toContain("await defaultSeoDeps.listSets()");
    const pages = read("server/lib/seoPages.ts");
    expect(pages).toContain("kitPage(core, undefined, undefined, sets.length)");
  });
});
