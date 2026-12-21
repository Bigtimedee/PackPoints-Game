import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { setShareSlug } from "../contentFactory/makerShareSlug";
import { renderSeoHtml, resolveSeoPage, type SeoSet } from "../lib/seoPages";
import { buildLlmsTxt, buildSitemapXml } from "../routes/seo.routes";
import { answerWordCount, guideByPath, GUIDE_PAGES, GUIDE_PATHS, collectorFaqsForSet } from "@shared/questionGuides";

const root = path.resolve(__dirname, "../..");
const indexHtml = fs.readFileSync(path.join(root, "client/index.html"), "utf8");
const setRows = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/seoSets.json"), "utf8")) as Omit<SeoSet, "slug">[];
const SETS: SeoSet[] = setRows.map((s) => ({ ...s, slug: setShareSlug(s.setName, s.id) }));
const deps = {
  listSets: async () => SETS,
  resolveSet: async (ref: string) => SETS.find((s) => s.slug === ref || s.id === ref || ref.endsWith("-" + s.id.slice(0, 8))) ?? null,
};

const GUIDE_URLS = GUIDE_PATHS;

function decode(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

function jsonLd(html: string): Record<string, unknown> {
  const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  expect(raw).toBeTruthy();
  return JSON.parse(raw!) as Record<string, unknown>;
}

function graphTypes(doc: Record<string, unknown>): string[] {
  const graph = doc["@graph"] as { "@type": string | string[] }[];
  return graph.map((n) => (Array.isArray(n["@type"]) ? n["@type"].join(",") : n["@type"]));
}

async function pageHtml(url: string): Promise<string> {
  const page = await resolveSeoPage(url, deps);
  expect(page.status).toBe(200);
  return renderSeoHtml(indexHtml, page);
}

describe("question guides", () => {
  for (const url of GUIDE_URLS) {
    it(`${url} is server HTML with its own head`, async () => {
      const page = await resolveSeoPage(url, deps);
      expect(page.status).toBe(200);
      const html = renderSeoHtml(indexHtml, page);
      expect(html).toContain(`<title>${page.title.replace(/&/g, "&amp;")}</title>`);
      expect(html).toContain(`<meta name="description" content="${page.description.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" />`);
      expect(html).toContain(`<link rel="canonical" href="https://packpts.com${url}" />`);
      expect(html).toContain('<main id="seo-content"');
      expect(html).toContain("#initial-loader{display:none!important}");
      expect(html).not.toMatch(/[\u2013\u2014]/);
      const main = /<main id="seo-content"[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? "";
      const self = [...main.matchAll(/<a href="([^"#?]*)/g)].map((m) => m[1]).filter((h) => h === url);
      expect(self).toEqual([]);
      const doc = jsonLd(html);
      const types = graphTypes(doc);
      expect(types).toContain("BreadcrumbList");
      if (url === "/guides") {
        expect(types).toContain("CollectionPage");
        expect(types).not.toContain("FAQPage");
        expect(html).toContain("<h1>Collector guides</h1>");
      } else {
        expect(types).toContain("Article");
        expect(types).toContain("FAQPage");
        expect((html.match(/<h1>/g) || []).length).toBe(1);
        expect(html).toContain('<h2 id="questions">Questions</h2>');
        expect(html).toContain('href="/about#dave-maloney"');
        expect((html.match(/class="answer-block"/g) || []).length).toBeLessThanOrEqual(7);
        expect((html.match(/class="answer-block__tiein"/g) || []).length).toBe(1);
      }
      const ogFile = url === "/guides" ? "guides-hub" : `guides-${url.slice("/guides/".length)}`;
      expect(html).toContain(`content="https://packpts.com/og/${ogFile}.png?v=1"`);
    });
  }

  it("direct answers are 40 to 60 words and match FAQPage text", async () => {
    for (const guide of GUIDE_PAGES) {
      for (const answer of [guide.tldr.answer, ...guide.sections.map((s) => s.answer), ...guide.faqs.map((f) => f.answer)]) {
        const n = answerWordCount(answer);
        expect(n, guide.path + " " + answer.slice(0, 40)).toBeGreaterThanOrEqual(40);
        expect(n, guide.path + " " + answer.slice(0, 40)).toBeLessThanOrEqual(60);
      }
      const html = await pageHtml(guide.path);
      const doc = jsonLd(html);
      const faq = (doc["@graph"] as { "@type": string; mainEntity?: { name: string; acceptedAnswer: { text: string } }[] }[])
        .find((n) => n["@type"] === "FAQPage");
      const visible = [...html.matchAll(/<p class="answer-block__answer">([\s\S]*?)<\/p>/g)].map((m) => decode(m[1]));
      expect(faq?.mainEntity?.map((q) => q.acceptedAnswer.text)).toEqual(visible);
      expect(faq?.mainEntity?.map((q) => q.name)).toEqual([guide.tldr.question, ...guide.faqs.map((f) => f.question)]);
      const headings = [...html.matchAll(/<h[23] id="[^"]+-q">([\s\S]*?)<\/h[23]>/g)].map((m) => decode(m[1]));
      expect(headings).toEqual(faq?.mainEntity?.map((q) => q.name));
    }
    for (const id of ["2b77043a-6583-4d79-b59d-d2ab20291a17", "37fd025d-2ae1-4c92-b8ad-133375d0c722"]) {
      for (const faq of collectorFaqsForSet(id)) {
        expect(answerWordCount(faq.answer)).toBeGreaterThanOrEqual(40);
        expect(answerWordCount(faq.answer)).toBeLessThanOrEqual(60);
      }
    }
  });

  it("set pages show the collector questions and guide links, without a missing set", async () => {
    for (const slug of ["1986-topps-baseball-2b77043a", "1987-topps-baseball-37fd025d"]) {
      const html = await pageHtml(`/sets/${slug}`);
      const set = SETS.find((s) => s.slug === slug)!;
      for (const faq of collectorFaqsForSet(set.id)) {
        expect(html).toContain(`<h3 id="${faq.id}-q">${faq.question}</h3>`);
        expect(html).toContain(faq.answer.replace(/"/g, "&quot;"));
      }
      expect(html).toContain(">Collector guides</h2>");
      expect(html).toContain('href="/guides/junk-wax-era"');
      expect(html).toContain('href="/guides/identify-a-baseball-card"');
      expect(html).not.toContain(`href="/sets/${slug}"`);
      const doc = jsonLd(html);
      const faq = (doc["@graph"] as { "@type": string; mainEntity: { name: string }[] }[]).find((n) => n["@type"] === "FAQPage");
      expect(faq?.mainEntity.length).toBe(7);
    }
    const junk = await pageHtml("/guides/junk-wax-era");
    expect(junk).toContain("1986-topps-baseball-2b77043a");
    expect(junk).toContain("1987-topps-baseball-37fd025d");
    for (const id of ["891b39b8-0058-5e55-9837-6e4830c55d32", "d6997c20-0880-5119-80d2-9ce8c9b4727e"]) {
      const live = SETS.find((s) => s.id === id);
      if (live) expect(junk).toContain(live.slug);
      else expect(junk).not.toContain(id.slice(0, 8));
    }
  });

  it("sitemap and llms.txt list every guide URL", () => {
    const xml = buildSitemapXml(SETS);
    const txt = buildLlmsTxt(SETS);
    for (const url of GUIDE_URLS) {
      expect(xml).toContain(`<loc>https://packpts.com${url}</loc>`);
      expect(txt).toContain(`https://packpts.com${url}`);
    }
    expect(xml).toContain("<loc>https://packpts.com/guides/1980s-baseball-card-brands</loc><lastmod>2026-12-20</lastmod>");
    expect(txt).toContain("The junk wax era: what it is and which years it covers");
    for (const guide of GUIDE_PAGES) {
      const line = txt.split("\n").find((row) => row.includes(`https://packpts.com${guide.path}`)) ?? "";
      expect(line).not.toMatch(/cashback|rebate|commission/i);
    }
  });

  it("new guides link qualifying hubs and omit hubs that do not exist", async () => {
    const html = await pageHtml("/guides/1980s-baseball-card-brands");
    expect(html).toContain('href="/sets/brand/topps"');
    expect(html).toContain('href="/sets/era/junk-wax-era"');
    expect(html).not.toContain('href="/sets/brand/hoops"');
    expect(html).toContain("See the junk wax era sets on PackPTS");
    const guess = await pageHtml("/guides/how-to-guess-the-player-on-a-baseball-card");
    expect(guess).toContain('href="/how-to-play"');
    expect(guess).not.toContain('href="/how-to-play" rel="nofollow noopener"');
    const missing = await resolveSeoPage("/guides/nope", deps);
    expect(missing.status).toBe(404);
    expect(missing.noindex).toBe(true);
    expect(missing.canonical).toBeNull();
    const hub = await pageHtml("/guides");
    for (const guide of GUIDE_PAGES) expect(hub).toContain(`href="${guide.path}"`);
  });

  it("/about names Dave Maloney and does not invent a social profile", async () => {
    const html = await pageHtml("/about");
    expect(html).toContain('id="dave-maloney"');
    const doc = jsonLd(html);
    const graph = doc["@graph"] as { "@type": string; "@id"?: string; sameAs?: unknown }[];
    expect(graph.some((n) => n["@type"] === "Organization" && n["@id"] === "https://packpts.com/#org")).toBe(true);
    expect(graph.some((n) => n["@type"] === "Person" && n["@id"] === "https://packpts.com/about#dave-maloney")).toBe(true);
    expect(graph.every((n) => n.sameAs === undefined)).toBe(true);
  });

  it("guide OG files are 1200 by 630", () => {
    for (const name of ["guides-hub.png", "guides-junk-wax-era.png", "guides-identify-a-baseball-card.png", "guides-1980s-baseball-card-brands.png", "guides-baseball-card-condition-guide.png", "guides-how-to-guess-the-player-on-a-baseball-card.png", "guides-how-to-store-baseball-cards.png"]) {
      const buf = fs.readFileSync(path.join(root, "client/public/og", name));
      expect(buf.readUInt32BE(16)).toBe(1200);
      expect(buf.readUInt32BE(20)).toBe(630);
      expect(buf.length).toBeLessThan(200_000);
    }
  });
});
