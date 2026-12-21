import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { setShareSlug } from "../contentFactory/makerShareSlug";
import { renderSeoHtml, resolveSeoPage, type SeoSet } from "../lib/seoPages";
import { hubAnswerCounts } from "../lib/setHubs";
import { buildSitemapPaths, buildSitemapXml } from "../routes/seo.routes";
import { qualifyHubs } from "@shared/setHubs";

const root = path.resolve(__dirname, "../..");
const indexHtml = fs.readFileSync(path.join(root, "client/index.html"), "utf8");
const setRows = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/seoSets.json"), "utf8")) as Omit<SeoSet, "slug">[];
const SETS: SeoSet[] = setRows.map((s) => ({ ...s, slug: setShareSlug(s.setName, s.id) }));
const deps = {
  listSets: async () => SETS,
  resolveSet: async (ref: string) => SETS.find((s) => s.slug === ref || s.id === ref || ref.endsWith("-" + s.id.slice(0, 8))) ?? null,
};

const HUBS = [
  "/sets/sport/baseball", "/sets/sport/basketball", "/sets/sport/football",
  "/sets/year/1986", "/sets/year/1987", "/sets/year/1988", "/sets/year/1989", "/sets/year/1990", "/sets/year/1991",
  "/sets/brand/topps", "/sets/brand/donruss", "/sets/brand/fleer", "/sets/brand/upper-deck",
  "/sets/era/junk-wax-era",
];

describe("set hubs", () => {
  it("qualifies the 14 live hubs and leaves single-set hubs out", () => {
    expect(SETS).toHaveLength(26);
    expect(SETS.reduce((n, s) => n + s.cardCount, 0)).toBe(6371);
    expect(qualifyHubs(SETS).map((h) => h.path).sort()).toEqual([...HUBS].sort());
  });

  for (const hubPath of HUBS) {
    it(`${hubPath} renders schema, matching FAQs, and safe copy`, async () => {
      const page = await resolveSeoPage(hubPath, deps);
      expect(page.status).toBe(200);
      expect(page.canonical).toBe(`https://packpts.com${hubPath}`);
      expect(page.title.length).toBeLessThanOrEqual(60);
      expect(page.description.length).toBeLessThanOrEqual(155);
      const html = renderSeoHtml(indexHtml, page);
      expect(html).not.toMatch(/[\u2013\u2014]/);
      expect(html).not.toMatch(/PackPoints|Packpoints|Pack Points/);
      expect(html).not.toMatch(/thousands of cards|daily card|today's card|coming soon|cashback|cash back|prizes?|giveaways?|commission|rebates?/i);
      const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
      const doc = JSON.parse(raw!) as { "@graph": Record<string, unknown>[] };
      expect(doc["@graph"].map((n) => n["@type"])).toEqual(["BreadcrumbList", "CollectionPage", "ItemList", "FAQPage"]);
      const list = doc["@graph"][2] as { numberOfItems: number; itemListElement: unknown[] };
      const rows = (html.match(/cards in play<\/li>/g) || []).length;
      expect(list.numberOfItems).toBe(rows);
      expect(list.itemListElement).toHaveLength(rows);
      for (const n of hubAnswerCounts(hubPath, SETS)) {
        expect(n).toBeGreaterThanOrEqual(40);
        expect(n).toBeLessThanOrEqual(60);
      }
      const faq = doc["@graph"][3] as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
      for (const q of faq.mainEntity) {
        expect(html).toContain(q.name.replace(/&/g, "&amp;"));
        expect(html).toContain(q.acceptedAnswer.text.replace(/&/g, "&amp;"));
      }
      expect(html).not.toContain("<img");
    });
  }

  it("routes unknown hubs to 404 and thin hubs to /sets", async () => {
    for (const url of ["/sets/year/1999", "/sets/brand/nope", "/guides/nope"]) {
      const page = await resolveSeoPage(url, deps);
      expect(page.status).toBe(404);
      expect(page.noindex).toBe(true);
      expect(page.canonical).toBeNull();
    }
    for (const url of ["/sets/brand/hoops", "/sets/year/1994"]) {
      const page = await resolveSeoPage(url, deps);
      expect(page.status).toBe(301);
      expect(page.location || page.redirectTo).toBe("/sets");
    }
    const xml = buildSitemapXml(SETS);
    expect(xml).not.toContain("/sets/brand/hoops");
    expect(xml).not.toContain("/sets/year/1994");
    for (const set of SETS) expect((await resolveSeoPage(`/sets/${set.slug}`, deps)).status).toBe(200);
  });

  it("adds a new set and a second Hoops set without a code change", () => {
    const extra: SeoSet = {
      id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      setName: "1992 Topps Baseball",
      year: 1992,
      brand: "Topps",
      sport: "baseball",
      cardCount: 12,
      slug: setShareSlug("1992 Topps Baseball", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const withExtra = [...SETS, extra];
    expect(buildSitemapPaths(withExtra)).toContain(`/sets/${extra.slug}`);
    expect(qualifyHubs(withExtra).find((h) => h.path === "/sets/brand/topps")?.stats.setCount).toBe(
      (qualifyHubs(SETS).find((h) => h.path === "/sets/brand/topps")?.stats.setCount ?? 0) + 1,
    );
    const hoops: SeoSet = {
      id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
      setName: "1991 Hoops Basketball",
      year: 1991,
      brand: "Hoops",
      sport: "basketball",
      cardCount: 20,
      slug: setShareSlug("1991 Hoops Basketball", "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"),
      createdAt: "2026-12-21T00:00:00.000Z",
    };
    expect(buildSitemapPaths([...SETS, hoops])).toContain("/sets/brand/hoops");
  });
});
