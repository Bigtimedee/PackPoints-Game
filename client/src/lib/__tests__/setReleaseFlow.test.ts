import { describe, expect, it } from "vitest";
import {
  importPrepareControl,
  initialReleaseView,
  publishLabel,
  reduceRelease,
  requestIdForImport,
  restoreLatestReleaseJob,
} from "../setReleaseFlow";

const stored = {
  requestId: "11111111-1111-4111-8111-111111111111",
  choice: "catalog:64130c7a-6b1a-533c-9575-1089f7adfdce",
};

describe("re-prepare an unpublished set", () => {
  it("enables Re-prepare on a complete unpublished job and drops the old Publish once a new run starts", () => {
    const restored = restoreLatestReleaseJob({
      id: "job-old",
      status: "complete",
      passCount: 7,
      activeManifestVersion: 0,
      published: false,
      newest: true,
      error: null,
    });
    expect(restored).toMatchObject({ action: "show", status: "complete", passCount: 7 });
    if (restored.action !== "show") return;
    const view = reduceRelease(initialReleaseView, {
      type: "restore",
      status: restored.status,
      passCount: restored.passCount,
      expectedVersion: restored.expectedVersion,
      note: restored.note,
    });
    expect(view.phase).toBe("preview");
    expect(importPrepareControl(view.phase, true)).toEqual({ enabled: true, label: "Re-prepare set" });
    expect(publishLabel(view.passCount)).toBe("Publish 7 passing cards");
    expect(requestIdForImport(stored, stored.choice, "complete")).toBeNull();
    const next = reduceRelease(view, { type: "import" });
    expect(next.phase).toBe("preparing");
    expect(importPrepareControl(next.phase, true)).toEqual({ enabled: false, label: "Import & prepare set" });
  });

  it("disables Import while the newest job is running or queued", () => {
    const running = reduceRelease(initialReleaseView, { type: "restore", status: "running", passCount: 3, expectedVersion: 0, note: null });
    expect(running.phase).toBe("preparing");
    expect(importPrepareControl(running.phase, true)).toEqual({ enabled: false, label: "Import & prepare set" });
    expect(reduceRelease(running, { type: "import" })).toBe(running);
    const queued = reduceRelease(initialReleaseView, { type: "restore", status: "queued", passCount: 0, expectedVersion: 0, note: null });
    expect(importPrepareControl(queued.phase, true).enabled).toBe(false);
  });

  it("enables Re-prepare on a refused unpublished job and still starts a fresh request id", () => {
    const view = reduceRelease(initialReleaseView, { type: "restore", status: "refused", passCount: 0, expectedVersion: 0, note: "held" });
    expect(importPrepareControl(view.phase, true)).toEqual({ enabled: true, label: "Re-prepare set" });
    expect(requestIdForImport(stored, stored.choice, "refused")).toBeNull();
    expect(reduceRelease(view, { type: "import" }).phase).toBe("preparing");
  });
});
