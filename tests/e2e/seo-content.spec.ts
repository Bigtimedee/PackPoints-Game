import { expect, test } from "@playwright/test";

const PAGES = ["/", "/sets", "/guides/junk-wax-era", "/guides/1980s-baseball-card-brands", "/sets/sport/baseball", "/sets/year/1989", "/sets/brand/topps", "/sets/era/junk-wax-era"];

for (const path of PAGES) {
  test(`${path} drops the crawler block after the route paints`, async ({ page }) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
    await expect(page.locator("#seo-content")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 3, name: "How does PackPTS work?" })).toHaveCount(0);
    await expect(page.getByText("Remember sorting a fresh rack pack")).toHaveCount(0);
    const crawlerFaq = page.locator("#seo-content h3");
    await expect(crawlerFaq).toHaveCount(0);
  });
}
