import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { coverVariantBytes, encodeCoverVariant } from "../services/setCovers";
import { setCoverSrcSet, setCoverVariantUrl, setCoverVersionFromEtag, SET_COVER_WIDTHS } from "@shared/setCoverUrl";
import { readFileSync } from "fs";
import path from "path";
import { firstCoverImg, firstCoverPreload, firstRowCoverPreloads, firstRowCoverStrip, homeHeroCoverImg, homeHeroCoverPreload, renderSeoHtml, resolveSeoPage } from "../lib/seoPages";
import { HOME_HERO_COVER_PATH } from "@shared/homeHeroCover";

const ID = "2b77043a-0000-4000-8000-000000000001";
const base = `/api/sets/${ID}/covers/0`;

describe("/sets cover variants", () => {
  it("downscales the masked JPEG to webp without cropping", async () => {
    const jpeg = await sharp({ create: { width: 750, height: 1050, channels: 3, background: "#204080" } }).jpeg().toBuffer();
    const out = await coverVariantBytes("/tmp/x.jpg", 1, 240, async () => jpeg);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(240);
    expect(meta.height).toBe(336);
    expect(out.length).toBeLessThan(jpeg.length);
    const sized = await encodeCoverVariant(jpeg, 240);
    const sizedMeta = await sharp(sized).metadata();
    expect(sizedMeta.format).toBe("webp");
    expect(sizedMeta.width).toBe(240);
    expect(sized.length).toBeLessThan(jpeg.length);
    let encodes = 0;
    const source = async () => { encodes += 1; return jpeg; };
    const first = coverVariantBytes("released:card:stamp", 0, 240, source);
    const second = coverVariantBytes("released:card:stamp", 0, 240, source);
    expect(second).toBe(first);
    await first;
    expect(encodes).toBe(1);
  });

  it("variant URLs carry only the slot, width and a hash version", () => {
    const v = setCoverVersionFromEtag('"abcdef0123456789abcdef"');
    expect(v).toBe("abcdef012345");
    expect(setCoverVariantUrl(base, 180, v)).toBe(`${base}?w=180&f=webp&v=abcdef012345`);
    expect(setCoverVariantUrl(base, 180, "not-a-version")).toBe(`${base}?w=180&f=webp`);
    expect(setCoverSrcSet(base, v).split(", ")).toHaveLength(SET_COVER_WIDTHS.length);
  });

  it("/sets HTML preloads the first row with the same srcset as the img", async () => {
    const sets = [{ id: ID, setName: "1986 Topps Baseball", year: 1986, brand: "Topps", sport: "baseball", cardCount: 407, slug: "x", coverUrls: [base], coverVersions: ["abcdef012345"] }];
    expect(firstRowCoverPreloads(sets)[0]).toContain(`imagesrcset="${setCoverSrcSet(base, "abcdef012345")}"`);
    const html = renderSeoHtml("<html><head><title>x</title></head><body><div id=\"root\"><!--seo-content--></div></body></html>",
      await resolveSeoPage("/sets", { listSets: async () => sets, resolveSet: async () => null }));
    expect(html).toContain('fetchpriority="high"');
    // Server-rendered first row: same srcset and CORS mode as the app <img> and the preload.
    const main = /<main id="seo-content"[^>]*>([\s\S]*?)<\/main>/.exec(html)![1];
    expect(main).toContain(`srcset="${setCoverSrcSet(base, "abcdef012345")}"`);
    expect(main).toContain('alt="Masked 1986 Topps Baseball card"');
    expect(html).toContain("#initial-loader{display:none");
    expect(main).toContain("width:min(92vw,420px)");
    expect(html.match(/rel="preload" as="image"[^>]*crossorigin="anonymous"/)).toBeTruthy();
    expect(html).not.toContain('href="/api/sets?limit=50"'); // list is inlined as JSON instead
    expect(firstRowCoverPreloads([{ ...sets[0], coverUrls: ["https://x.bubble.io/a.jpg"] }])).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => `/api/sets/${ID}/covers/${i}`);
    expect(firstRowCoverStrip([{ ...sets[0], coverUrls: many, coverVersions: many.map(() => "abcdef012345") }])).toContain("flex:0 0 32%");
    expect(firstRowCoverPreloads([{ ...sets[0], coverUrls: many, coverVersions: many.map(() => "abcdef012345") }])).toHaveLength(1);
    assertPreloadMatchesImg(html);
  });

  it("home, /sets and a set page preload the same href, srcset and sizes the img renders", async () => {
    const shell = "<html><head><title>x</title></head><body><div id=\"root\"><!--seo-content--></div></body></html>";
    const versioned = [{ id: ID, setName: "1986 Topps Baseball", year: 1986, brand: "Topps", sport: "baseball", cardCount: 407, slug: "1986-topps-baseball-2b77043a", coverUrls: [base], coverVersions: ["abcdef012345"] }];
    const home = renderSeoHtml(shell, await resolveSeoPage("/", { listSets: async () => versioned, resolveSet: async () => null }));
    assertPreloadMatchesImg(home);
    expect(home).toContain(`href="${HOME_HERO_COVER_PATH}"`);
    expect(home).not.toContain(`${HOME_HERO_COVER_PATH}?w=`);
    expect(homeHeroCoverPreload()).toContain(`href="${HOME_HERO_COVER_PATH}"`);
    expect(homeHeroCoverImg()).toContain(`src="${HOME_HERO_COVER_PATH}"`);

    const bare = [{ ...versioned[0], coverVersions: undefined }];
    const setHtml = renderSeoHtml(shell, await resolveSeoPage("/sets/1986-topps-baseball-2b77043a", {
      listSets: async () => bare,
      resolveSet: async () => bare[0],
    }));
    assertPreloadMatchesImg(setHtml);
    expect(setHtml).toContain(`${base}?w=120&f=webp 120w`);
    expect(setHtml).not.toContain(`${base}?w=120&f=webp&v=`);
    const versionedHtml = renderSeoHtml(shell, await resolveSeoPage("/sets/1986-topps-baseball-2b77043a", {
      listSets: async () => versioned,
      resolveSet: async () => versioned[0],
    }));
    assertPreloadMatchesImg(versionedHtml);
    expect(versionedHtml).toContain(`${base}?w=240&f=webp&v=abcdef012345`);
    expect(firstCoverPreload(versioned[0])).toContain(`href="${setCoverVariantUrl(base, 240, "abcdef012345")}"`);
    expect(firstCoverImg(versioned[0])).toContain(`src="${setCoverVariantUrl(base, 240, "abcdef012345")}"`);

    const daily = renderSeoHtml(shell, await resolveSeoPage("/daily", { listSets: async () => versioned, resolveSet: async () => null }));
    const guides = renderSeoHtml(shell, await resolveSeoPage("/guides", { listSets: async () => versioned, resolveSet: async () => null }));
    for (const html of [daily, guides, setHtml]) {
      expect(html.indexOf('id="seo-content"')).toBeLessThan(html.indexOf('id="root"'));
      expect(html).toContain("#initial-loader{display:none");
    }

    const root = path.resolve(__dirname, "../..");
    const setPage = readFileSync(path.join(root, "client/src/pages/set-page.tsx"), "utf8");
    const cover = readFileSync(path.join(root, "client/src/components/SetCover.tsx"), "utf8");
    expect(setPage).toContain("versions={coverVersions}");
    expect(cover).toContain("setCoverVariantUrl(src, 240, version)");
    expect(cover).toContain("setCoverSrcSet(src, version)");
    expect(cover).toContain("SET_COVER_SIZES");
  });
});

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

/** The document preload and the server-rendered LCP img are the same request. */
function assertPreloadMatchesImg(html: string) {
  const preload = /<link rel="preload" as="image"[^>]*>/.exec(html)?.[0];
  const main = /<main id="seo-content"[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? "";
  const img = /<img\b[^>]*\bfetchpriority="high"[^>]*>/.exec(main)?.[0];
  expect(preload).toBeTruthy();
  expect(img).toBeTruthy();
  expect(attr(preload!, "href")).toBe(attr(img!, "src"));
  expect(attr(preload!, "imagesrcset")).toBe(attr(img!, "srcset"));
  expect(attr(preload!, "imagesizes")).toBe(attr(img!, "sizes"));
  expect(html.indexOf('id="seo-content"')).toBeLessThan(html.indexOf('id="root"'));
}
