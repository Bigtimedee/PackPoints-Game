import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { manifestAfterNameLeakRestore, nameLeakRestoreAction, selectNameLeakRestores } from "../services/setRelease/restoreNameLeak";

const setId = "e4f4a86e-3908-5e93-af8f-fd8462c25d97";

describe("false name-leak restore", () => {
  it("restores only a detector pass and keeps a leak, a timeout, and a missing file", async () => {
    expect(nameLeakRestoreAction({ ok: true, skipped: false })).toBe("restore");
    expect(nameLeakRestoreAction({ ok: false, skipped: false })).toBe("keep");
    expect(nameLeakRestoreAction({ ok: true, skipped: true })).toBe("keep");
    expect(nameLeakRestoreAction(null)).toBe("keep");
    const cards = [
      { cardId: "pass" },
      { cardId: "leak" },
      { cardId: "timeout" },
      { cardId: "missing" },
    ];
    const decision = await selectNameLeakRestores(cards, async (card) => {
      if (card.cardId === "pass") return { ok: true, skipped: false };
      if (card.cardId === "leak") return { ok: false, skipped: false };
      if (card.cardId === "timeout") return { ok: false, skipped: true };
      if (card.cardId === "missing") return null;
      throw new Error("read failed");
    });
    expect(decision.restore.map((card) => card.cardId)).toEqual(["pass"]);
    expect(decision.keep.map((card) => card.cardId)).toEqual(["leak", "timeout", "missing"]);
  });

  it("puts a cleared card back on the manifest and recounts the count without dropping another cover", () => {
    const members = ["a", "b", "c", "d", "e", "f", "g"];
    const covers = ["a", "b", "c", "d", "e", "f", "g"];
    const passOrder = ["a", "b", "canseco", "c", "d", "e", "f", "g", "h"];
    const next = manifestAfterNameLeakRestore({
      memberIds: members,
      coverIds: covers,
      restoredIds: ["canseco"],
      passOrder,
      setId,
    });
    expect(next.members).toEqual(["a", "b", "c", "d", "e", "f", "g", "canseco"]);
    expect(next.memberCount).toBe(8);
    expect(next.covers).toEqual(["a", "b", "c", "d", "e", "f", "g", "canseco"]);
    expect(next.membershipSha).toHaveLength(64);
    const full = manifestAfterNameLeakRestore({
      memberIds: ["a", "b", "c", "d", "e", "f", "g", "h"],
      coverIds: ["a", "b", "c", "d", "e", "f", "g", "h"],
      restoredIds: ["later"],
      passOrder: ["a", "b", "c", "d", "e", "f", "g", "h", "later"],
      setId,
    });
    expect(full.covers).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
    expect(full.memberCount).toBe(9);
  });

  it("runs the restore before the full masked-file scan and always logs the counts", () => {
    const boot = readFileSync(new URL("../startup/warmSidecarBackfill.ts", import.meta.url), "utf8");
    const body = boot.slice(boot.indexOf("export function startWarmSidecarBackfill"));
    const restoreAt = body.indexOf("restoreFalseNameLeaks()");
    const scanAt = body.indexOf("runNameVisibilityBackfill()");
    expect(restoreAt).toBeGreaterThan(0);
    expect(scanAt).toBeGreaterThan(restoreAt);
    const fn = readFileSync(new URL("../services/setRelease/restoreNameLeak.ts", import.meta.url), "utf8");
    expect(fn).toContain("[MaskCheck] name-leak checked=");
    expect(fn).toContain("restored=${result.restored.length} kept=${result.kept.length}");
  });
});
