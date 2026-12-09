import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");

describe("index.html crawler shell", () => {
  it("clips the crawler main to the viewport and leaves the h1 and LCP image visible", () => {
    const css = /<style id="critical-css">([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";
    expect(css).toMatch(/#seo-content\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/#seo-content\s*\{[^}]*max-height:\s*100vh/);
    expect(css).toMatch(/#seo-content\s*\{[^}]*max-height:\s*100dvh/);
    expect(css).toMatch(/#seo-content > :not\(h1\):not\(\.seo-lcp\)\s*\{[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
    expect(css).not.toMatch(/#seo-content[^{]*\{[^}]*display:\s*none/);
    expect(html).toContain("<!--seo-content-->");
    expect(html).toContain('<div id="root">');
  });

  it("removes #seo-content only after the first route commits", () => {
    expect(app).toContain('document.getElementById("seo-content")?.remove()');
    expect(app).toContain('document.body.classList.add("app-ready")');
    expect(app).toMatch(/requestAnimationFrame\(\(\) => \{[\s\S]*requestAnimationFrame\(\(\) => \{[\s\S]*seo-content/);
    const main = readFileSync(new URL("../../main.tsx", import.meta.url), "utf8");
    expect(main).not.toContain('document.body.classList.add("app-ready")');
    expect(app).toMatch(/<Suspense fallback=\{<BrandedLoadingScreen \/>\}>[\s\S]*<DropCrawlerHtml \/>[\s\S]*<\/Suspense>/);
  });
});
