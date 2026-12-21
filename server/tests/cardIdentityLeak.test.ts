/**
 * Public SEO HTML must not place a dealt or masked card's image or mask URL
 * next to that card's player name. Covers set pages, /daily, the sitemap,
 * llms.txt, and OG/meta/JSON-LD.
 */
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { absolutePackptsUrl, PACKPTS_ORIGIN, playSetsOgDescription, playSetsOgTitle, preferPlaySetsShareImage } from "@shared/playSetsShare";
import { setShareSlug } from "../contentFactory/makerShareSlug";
import { cardIdentityLeaks, publicCardImageUrls, type DealtCardIdentity } from "../lib/cardIdentityLeak";
import { injectPlaySetsOgTags } from "../lib/playSetsHtml";
import { injectSpaRouteMeta } from "../lib/routeOg";
import { renderSeoHtml, resolveSeoPage, type SeoSet } from "../lib/seoPages";
import { buildLlmsTxt, buildSitemapXml } from "../routes/seo.routes";

const root = path.resolve(__dirname, "../..");
const indexHtml = fs.readFileSync(path.join(root, "client/index.html"), "utf8");
const setRows = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/seoSets.json"), "utf8")) as Omit<SeoSet, "slug">[];
const SETS: SeoSet[] = setRows.map((s) => ({ ...s, slug: setShareSlug(s.setName, s.id) }));
const deps = {
  listSets: async () => SETS,
  resolveSet: async (ref: string) => SETS.find((s) => s.slug === ref || s.id === ref) ?? null,
};

/** Names the deal blocklist already refuses, read as text so this test does not open the database. */
function blocklistPlayerNames(): string[] {
  const src = fs.readFileSync(path.join(root, "server/lib/cardBlocklist.ts"), "utf8");
  const names = new Set<string>();
  for (const m of src.matchAll(/playerIncludes:\s*"([^"]+)"/g)) if (m[1].trim().length >= 5) names.add(m[1].trim());
  for (const m of src.matchAll(/player:\s*"([^"]+)"/g)) if (m[1].trim().length >= 5) names.add(m[1].trim());
  return [...names];
}

const BLOCKLIST_NAMES = blocklistPlayerNames();

const DEALT: DealtCardIdentity[] = [
  {
    playerName: "Dan Marino",
    imageUrl: "https://cdn.example.test/cards/dan-marino-front.jpg",
    maskUrl: "/api/cards/00000000-0000-4000-8000-0000000000d1/masked-image?v=v4.6",
  },
  {
    playerName: "Steve Largent",
    imageUrl: "https://cdn.example.test/cards/steve-largent-front.jpg",
    maskUrl: "/api/play/m/solo/session/0/token",
  },
  {
    playerName: "Phil Simms",
    imageUrl: "/api/images/card/phil-simms-raw",
    maskUrl: "/api/cards/00000000-0000-4000-8000-0000000000d3/masked-image?v=v4.6",
  },
  ...BLOCKLIST_NAMES.filter((name) => !/^(dan marino|steve largent|phil simms)$/i.test(name)).map((playerName) => ({
    playerName,
    maskUrl: `/api/cards/blocklist-${playerName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/masked-image?v=v4.6`,
  })),
];

/** Page images count as that card's image when the same player name sits beside them. */
function withPageImages(document: string, cards: DealtCardIdentity[]): DealtCardIdentity[] {
  const bound = cards.flatMap((card) => publicCardImageUrls(document).map((url) => ({
    playerName: card.playerName,
    imageUrl: url,
    maskUrl: url,
  })));
  return [...cards, ...bound];
}

function setOg(html: string, set: SeoSet): string {
  const image = preferPlaySetsShareImage({ surface: "play_this_set" });
  return injectPlaySetsOgTags(html, {
    title: playSetsOgTitle({ surface: "play_this_set", setName: set.setName }),
    description: playSetsOgDescription({ surface: "play_this_set", setName: set.setName }),
    image: absolutePackptsUrl(image.path),
    url: `${PACKPTS_ORIGIN}/sets/${set.slug}`,
    canonical: `${PACKPTS_ORIGIN}/sets/${set.slug}`,
  });
}

describe("dealt card identity leak", () => {
  it("flags a player name beside that card's image, mask, OG tag, or JSON-LD", () => {
    const card = DEALT[0];
    expect(cardIdentityLeaks(`<img src="${card.maskUrl}" alt="${card.playerName}" />`, [card]).length).toBeGreaterThan(0);
    expect(cardIdentityLeaks(`<img src="${card.imageUrl}" alt="Masked card" /> <p>${card.playerName}</p>`, [card]).length).toBeGreaterThan(0);
    expect(cardIdentityLeaks(`<head><meta property="og:image" content="${card.imageUrl}" /><meta property="og:image:alt" content="${card.playerName}" /></head>`, [card]).length).toBeGreaterThan(0);
    expect(cardIdentityLeaks(`<script type="application/ld+json">{"image":"${card.maskUrl}","name":"${card.playerName}"}</script>`, [card]).length).toBeGreaterThan(0);
    expect(cardIdentityLeaks(`${card.maskUrl} is ${card.playerName}`, [card]).length).toBeGreaterThan(0);
    expect(cardIdentityLeaks(`<img src="${card.maskUrl}" alt="Masked card" />`, [card])).toEqual([]);
    const cover = "/api/sets/2b77043a-6583-4d79-b59d-d2ab20291a17/covers/0";
    const planted = `<img src="${cover}" alt="${card.playerName}" />`;
    expect(cardIdentityLeaks(planted, withPageImages(planted, [card])).length).toBeGreaterThan(0);
  });

  it("set pages, /daily, the sitemap, llms.txt, and OG/meta do not pair a card URL with its player", async () => {
    const surfaces: Array<[string, string]> = [];
    const daily = renderSeoHtml(injectSpaRouteMeta(indexHtml, "/daily"), await resolveSeoPage("/daily", deps));
    surfaces.push(["/daily", daily]);
    const shelfImage = preferPlaySetsShareImage({ surface: "integrated_shelf" });
    const setsIndex = renderSeoHtml(injectPlaySetsOgTags(indexHtml, {
      title: playSetsOgTitle({ surface: "integrated_shelf" }),
      description: playSetsOgDescription({ surface: "integrated_shelf" }),
      image: absolutePackptsUrl(shelfImage.path),
      url: `${PACKPTS_ORIGIN}/sets`,
      canonical: `${PACKPTS_ORIGIN}/sets`,
    }), await resolveSeoPage("/sets", deps));
    surfaces.push(["/sets", setsIndex]);
    for (const set of SETS) {
      const page = await resolveSeoPage(`/sets/${set.slug}`, deps);
      surfaces.push([`/sets/${set.slug}`, renderSeoHtml(setOg(indexHtml, set), page)]);
    }
    for (const path of ["/guides", ...["/guides/junk-wax-era", "/guides/identify-a-baseball-card", "/guides/1980s-baseball-card-brands", "/guides/baseball-card-condition-guide", "/guides/how-to-guess-the-player-on-a-baseball-card", "/guides/how-to-store-baseball-cards"]]) {
      surfaces.push([path, renderSeoHtml(indexHtml, await resolveSeoPage(path, deps))]);
    }
    surfaces.push(["sitemap", buildSitemapXml(SETS)]);
    surfaces.push(["llms.txt", buildLlmsTxt(SETS)]);

    for (const [label, document] of surfaces) {
      expect(cardIdentityLeaks(document, withPageImages(document, DEALT)), label).toEqual([]);
      expect(document, label).not.toMatch(/\/api\/cards\/[^"'\s]*masked-image/);
      expect(document, label).not.toMatch(/\/api\/play\/[mr]\//);
      expect(document, label).not.toMatch(/\/api\/images\/card\//);
    }
  });
});
