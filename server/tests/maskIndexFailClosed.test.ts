/**
 * A cold mask index is an empty read. It hides covers and keeps 1987 Donruss
 * out of the deal filter. It does not write is_playable or serve an unmasked file.
 */
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { describe, expect, it, afterEach } from "vitest";
import { sql } from "drizzle-orm";
import { MASK_LAYOUT_SET_IDS } from "../masking/maskProfiles";
import { donrussMaskReadySql, readyDonrussCardIds } from "../masking/donrussReadiness";
import { setMaskReadySidecarDirForTests } from "../masking/maskReadySidecar";
import { clearReadyCoverIndexForTests, readyMaskedCardIds } from "../services/setCovers";

function sqlText(query: ReturnType<typeof sql>): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (node == null) return;
    if (typeof node === "string" || typeof node === "number") { parts.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node === "object") {
      const rec = node as { value?: unknown; queryChunks?: unknown };
      if (Array.isArray(rec.queryChunks)) walk(rec.queryChunks);
      else if ("value" in rec) walk(rec.value);
    }
  };
  walk(query);
  return parts.join("");
}

describe("cold mask index", () => {
  let dir = "";
  afterEach(() => {
    setMaskReadySidecarDirForTests(null);
    clearReadyCoverIndexForTests();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("hides covers and fails Donruss closed without opening a card", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mask-index-empty-"));
    setMaskReadySidecarDirForTests(dir);
    clearReadyCoverIndexForTests();
    expect(readyDonrussCardIds(dir)).toEqual([]);
    expect([...readyMaskedCardIds(dir)]).toEqual([]);
    const clause = sqlText(donrussMaskReadySql("playable_cards"));
    expect(clause).toContain(MASK_LAYOUT_SET_IDS.donrussBaseball1987);
    expect(clause).toContain("false");
    expect(clause).not.toContain("IN (");
    const src = readFileSync(path.join(__dirname, "../services/setCovers.ts"), "utf8")
      + readFileSync(path.join(__dirname, "../masking/donrussReadiness.ts"), "utf8");
    expect(src).not.toMatch(/is_playable\s*=\s*true/);
  });
});
