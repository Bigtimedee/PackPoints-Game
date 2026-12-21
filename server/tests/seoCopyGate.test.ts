import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { renderSeoHtml, resolveSeoPage, type SeoSet } from "../lib/seoPages";
import { buildLlmsTxt, buildSitemapPaths } from "../routes/seo.routes";
import { setShareSlug } from "../contentFactory/makerShareSlug";

const root = path.resolve(__dirname, "../..");
const indexHtml = fs.readFileSync(path.join(root, "client/index.html"), "utf8");
const setRows = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/seoSets.json"), "utf8")) as Omit<SeoSet, "slug">[];
const SETS: SeoSet[] = setRows.map((s) => ({ ...s, slug: setShareSlug(s.setName, s.id) }));
const deps = {
  listSets: async () => SETS,
  resolveSet: async (ref: string) => SETS.find((s) => s.slug === ref || s.id === ref || ref.endsWith("-" + s.id.slice(0, 8))) ?? null,
};

const BANNED =
  /cash\s?back|rebates?|commission|prizes?|giveaways?|thousands of cards|thousands more|daily card|today's card|a new masked card every day|coming soon/i;
const DASHES = /[\u2013\u2014]/;
const WRONG_SPELLING = /PackPoints|Packpoints|Pack Points/;

/** Drop URLs, emails, path slugs, and the repo name before the spelling check. */
function withoutAllowedNames(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"'<>]+/gi, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, " ")
    .replace(/PackPoints-Game/g, " ")
    .replace(/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*/g, " ");
}

function assertClean(label: string, text: string) {
  expect(text, label).not.toMatch(DASHES);
  expect(text, label).not.toMatch(BANNED);
  expect(withoutAllowedNames(text), label).not.toMatch(WRONG_SPELLING);
}

describe("site-wide SEO copy gate", () => {
  it("keeps every sitemap page, llms.txt, and SEO JSON free of banned copy", async () => {
    const urls = buildSitemapPaths(SETS);
    expect(urls).toHaveLength(53);
    for (const url of urls) {
      const page = await resolveSeoPage(url, deps);
      expect(page.status, url).toBe(200);
      const html = renderSeoHtml(indexHtml, page);
      assertClean(url, html);
    }
    assertClean("llms.txt", buildLlmsTxt(SETS));
    const dir = path.join(root, "docs/seo/content");
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      assertClean(name, fs.readFileSync(path.join(dir, name), "utf8"));
    }
  });
});
