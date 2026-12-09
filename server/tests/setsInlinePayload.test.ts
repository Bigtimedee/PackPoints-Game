import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";

const ID = "2b77043a-6583-4d79-b59d-d2ab20291a17";
const cover = `/api/sets/${ID}/covers/0`;
const catalog = vi.hoisted(() => ({
  sets: [
    { id: "2b77043a-6583-4d79-b59d-d2ab20291a17", setName: "1986 Topps Baseball", year: 1986, brand: "Topps", sport: "baseball", cardCount: 407, coverCardUrls: ["/api/sets/2b77043a-6583-4d79-b59d-d2ab20291a17/covers/0"], coverVersions: ["abcdef012345"] },
  ] as Array<Record<string, unknown>>,
}));

vi.mock("../services/publicSets", () => ({
  listPublicSetCatalog: async () => catalog.sets,
}));
vi.mock("../lib/setsCoversDisabled", () => ({ setsCoversDisabled: () => false }));

describe("/sets inline payload", () => {
  it("inlines the /api/sets list as JSON (replacing the fetch preload) with masked cover URLs only", async () => {
    const { decorateSpaIndexPage } = await import("../lib/spaIndexHtml");
    const shell = '<html><head><title>x</title></head><body><div id="root"><!--seo-content--></div></body></html>';
    const { html, status } = await decorateSpaIndexPage(shell, "/sets");
    expect(status).toBe(200);
    const m = /<script type="application\/json" id="pp-sets-data">([\s\S]*?)<\/script>/.exec(html);
    expect(m).toBeTruthy();
    const payload = JSON.parse(m![1]);
    expect(payload.sets).toHaveLength(1);
    expect(payload.sets[0].coverCardUrls).toEqual([cover]);
    expect(html).not.toContain('href="/api/sets?limit=50"');
    expect(html).not.toMatch(/bubble\.io|\/api\/images\/card|\/api\/cards\//);
    // Every cover the page references is a masked set cover slot.
    for (const u of html.match(/\/api\/sets\/[^"\s?]+/g) || []) expect(u).toMatch(/^\/api\/sets\/[0-9a-f-]{36}\/covers\/[0-7]$/);
  });

  it("drops the inlined /sets document when publish or quarantine clears the list", async () => {
    const { decorateSpaIndexPage, invalidateSetsIndexDocument } = await import("../lib/spaIndexHtml");
    const shell = '<html><head><title>x</title></head><body><div id="root"><!--seo-content--></div></body></html>';
    const count = async () => {
      const { html } = await decorateSpaIndexPage(shell, "/sets");
      const m = /<script type="application\/json" id="pp-sets-data">([\s\S]*?)<\/script>/.exec(html);
      return JSON.parse(m![1]).sets.length as number;
    };
    catalog.sets = catalog.sets.slice(0, 1);
    invalidateSetsIndexDocument();
    expect(await count()).toBe(1);
    catalog.sets = [...catalog.sets, { ...catalog.sets[0], id: "c54ed617-573d-5d95-9355-2feea73a7435", setName: "1986 Donruss Baseball", cardCount: 51 }];
    expect(await count()).toBe(1);
    invalidateSetsIndexDocument();
    expect(await count()).toBe(2);
    const list = readFileSync(new URL("../services/publicSets.ts", import.meta.url), "utf8");
    expect(list).toContain("invalidateSetsIndexDocument");
  });

  it("drops the inlined list before the publish invalidation returns", async () => {
    const { decorateSpaIndexPage, invalidateSetsIndexDocument, setsIndexPayloadIsCached } = await import("../lib/spaIndexHtml");
    const { invalidatePublicSetListCache } = await vi.importActual<typeof import("../services/publicSets")>("../services/publicSets");
    const shell = '<html><head><title>x</title></head><body><div id="root"><!--seo-content--></div></body></html>';
    const count = async () => {
      const { html } = await decorateSpaIndexPage(shell, "/sets");
      const m = /<script type="application\/json" id="pp-sets-data">([\s\S]*?)<\/script>/.exec(html);
      return JSON.parse(m![1]).sets.length as number;
    };
    catalog.sets = catalog.sets.slice(0, 1);
    invalidateSetsIndexDocument();
    expect(await count()).toBe(1);
    expect(setsIndexPayloadIsCached()).toBe(true);
    catalog.sets = [...catalog.sets, { ...catalog.sets[0], id: "e4f4a86e-3908-5e93-af8f-fd8462c25d97", setName: "1991 Donruss Baseball", cardCount: 206 }];
    expect(await count()).toBe(1);
    const list = readFileSync(new URL("../services/publicSets.ts", import.meta.url), "utf8");
    const fn = list.slice(list.indexOf("export function invalidatePublicSetListCache"), list.indexOf("export function warmPublicSetList"));
    expect(fn).toContain("invalidateSetsIndexDocument()");
    expect(fn).not.toContain("import(");
    expect(fn).not.toContain(".then(");
    invalidatePublicSetListCache();
    expect(setsIndexPayloadIsCached()).toBe(false);
    expect(await count()).toBe(2);
  });
});
