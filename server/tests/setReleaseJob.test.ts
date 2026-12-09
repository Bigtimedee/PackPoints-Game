import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import express from "express";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { randomUUID } from "crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import * as schema from "@shared/schema";

const fixture = vi.hoisted(() => ({ pg: null as PGlite | null, db: null as ReturnType<typeof drizzle> | null, admin: true }));
vi.mock("../db", () => ({
  db: new Proxy({}, { get: (_target, prop) => (...args: unknown[]) => (fixture.db as unknown as Record<string, (...a: unknown[]) => unknown>)[prop as string]!(...args) }),
  pool: { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
}));
vi.mock("../auth", () => ({
  isAuthenticated: (req: { headers: Record<string, string>; session?: { localUserId?: string } }, res: { status: (code: number) => { end: () => void } }, next: () => void) => {
    if (req.headers["x-fixture-user"]) { req.session = { localUserId: "fixture-admin" }; next(); }
    else res.status(401).end();
  },
}));
vi.mock("../storage", () => ({ storage: { getUser: async () => ({ isAdmin: fixture.admin }) } }));
vi.mock("../masking/ocrRuntime", () => ({
  recognizeWords: async () => { throw new Error("tesseract died"); },
  recognizeNameWords: async () => { throw new Error("tesseract died"); },
}));
vi.mock("../masking/maskCardImage", async () => {
  const { CURRENT_MASK_VERSION } = await import("@shared/maskGeometry");
  return {
  CURRENT_MASK_VERSION,
  maskCardImage: async () => ({
    coverageOk: false,
    coverageReason: "topps1988_source_not_reviewed",
    layoutClass: "BOTTOM_PLAQUE",
    source: "profile",
    plateTrace: null,
    regions: [],
    sourceBuffer: Buffer.from("source"),
    maskedBuffer: Buffer.from("masked"),
    ocrTimedOut: false,
    ocrMs: 1,
    orientationAmbiguous: false,
    servedRotation: 0,
  }),
  };
});

import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { adminSetCardReviews, adminSetLifecycles, adminSetReleaseCards, adminSetReleaseJobs, adminSetReleaseManifests, cardReviewApprovals, discoveryCohortMembers, discoveryCohorts, discoveryImportProvenance, expansionReleaseManifests, expansionReleaseMembers, gameSets, playableCards } from "@shared/schema";
import { DONRUSS_1988_SET_ID } from "../masking/donruss1988Geometry";
import { expansionServeFacts, publicExpansionImage } from "../services/baseballExpansion/perCardRelease";
import { eligibleCountsForSetIds } from "../services/playableSetEligibility";
import { TOPPS_1988_REGIONS, TOPPS_1988_REVIEWED_SOURCES, TOPPS_1988_SET_ID } from "../masking/topps1988Geometry";
import { MASK_LAYOUT_SET_IDS } from "../masking/maskProfiles";
import { assessExistingReadyMask } from "../services/setRelease/readyMask";
import { productionReleaseDeps } from "../services/setRelease/runtime";
import { bakeMaskedCardFromUrl } from "../masking/maskingService";
import { setMaskReadySidecarDirForTests } from "../masking/maskReadySidecar";
import { RELEASE_PREPARE_STALE_MS, resolveReleaseSet, runReleaseJob, startReleaseJob, type ReleaseDeps, type ReleaseChecklistCard } from "../services/setRelease/job";
import { acceptReleasePublish, isManifestVersionConflict, publishReleaseHttpStatus, publishReleaseJob, releasePublishSnapshot } from "../services/setRelease/publish";
import { setCardReviewGuardEnabled } from "../lib/cardReviewGuard";
import { registerAdminSetReleaseRoutes } from "../routes/adminSetRelease";

const setId = randomUUID();
const UD = "cd597562-5b8f-5517-aca0-38b04f443747";
let server: ReturnType<typeof createServer>;
let origin = "";

function card(key: string, player: string): ReleaseChecklistCard {
  return {
    key, supplierId: key, player, number: "1", imageUrl: `https://img.example/${key}.jpg`,
    signature: player.split(" ").slice(-1)[0] ?? null, supplierSet: "1989 Fleer", supplierYear: 1989, supplierBrand: "Fleer", existingCardId: null,
  };
}

function deps(cards: ReleaseChecklistCard[], mutate?: (deps: ReleaseDeps) => void): ReleaseDeps {
  const built: ReleaseDeps = {
    diskUseRatio: () => 0.1,
    loadChecklist: async () => cards,
    fetchSource: async (item) => Buffer.alloc(8000, item.key.charCodeAt(0) || 7),
    inspectSource: async () => ({
      width: 800, height: 1100, ocrText: "1989 Fleer",
      boxes: [{ text: "GRIFFEY", x: 40, y: 24, w: 240, h: 36 }],
    }),
    bake: async (input) => ({
      filename: `${input.cardId}_v4.6.jpg`,
      regions: [{ xPct: 0, yPct: 0, wPct: 100, hPct: 16, type: "blur" }],
      words: [],
    }),
    priorRefusal: () => null,
    existingReadyMask: async () => null,
    eligibleCardIds: async () => [],
  };
  mutate?.(built);
  return built;
}

beforeAll(async () => {
  fixture.pg = new PGlite();
  fixture.db = drizzle(fixture.pg, { schema });
  for (const table of [gameSets, playableCards, adminSetLifecycles, adminSetCardReviews, discoveryCohorts, discoveryCohortMembers, discoveryImportProvenance, expansionReleaseManifests, expansionReleaseMembers, cardReviewApprovals]) {
    const config = getTableConfig(table);
    const cols = config.columns.map((col) => `"${col.name}" ${col.getSQLType()}${col.primary ? " PRIMARY KEY" : ""}`);
    await fixture.pg.exec(`CREATE TABLE "${config.name}" (${cols.join(",")})`);
  }
  await fixture.pg.exec(readFileSync(new URL("../../migrations/add_admin_set_release.sql", import.meta.url), "utf8"));
  await fixture.db.insert(gameSets).values({
    id: setId, sport: "baseball", brand: "Fleer", year: 1989, setName: "1989 Fleer Baseball", isActive: true, isUserCreated: false,
  });
  const app = express();
  app.use(express.json());
  registerAdminSetReleaseRoutes(app);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await fixture.pg?.close();
});

beforeEach(async () => {
  fixture.admin = true;
  await fixture.pg?.exec("DELETE FROM card_review_approvals; DELETE FROM admin_set_release_members; DELETE FROM admin_set_release_manifests; DELETE FROM admin_set_release_cards; DELETE FROM admin_set_release_jobs; DELETE FROM playable_cards;");
});

describe("import and prepare", () => {
  const target = { id: setId, year: 1989, brand: "Fleer", sport: "baseball", setName: "1989 Fleer Baseball", sourceKind: "catalog" as const };

  it("refuses a full disk and 1991 Upper Deck before any card is written", async () => {
    const full = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps([card("a", "Ken Griffey")], (next) => { next.diskUseRatio = () => 0.8; }));
    expect(full.ok).toBe(false);
    if (full.ok) return;
    expect(full.code).toBe("disk_full");
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(0);
    expect((await resolveReleaseSet({ setId: UD })).ok).toBe(false);
    expect((await resolveReleaseSet({ registrySlug: "1991-upper-deck-baseball" })).ok).toBe(false);
  });

  it("resumes a half-imported card and does not rebake a pass", async () => {
    const cards = [card("pass-key", "Ken Griffey"), card("half-key", "Ken Griffey"), card("boom-key", "Ken Griffey")];
    const fetched: string[] = [];
    let boom = 0;
    const started = await startReleaseJob({
      requestId: randomUUID(), set: target, actor: "admin", schedule: "none",
    }, deps(cards, (next) => {
      next.fetchSource = async (item) => {
        fetched.push(item.key);
        if (item.key === "boom-key") { boom += 1; throw new Error("socket reset"); }
        return Buffer.alloc(8000, 9);
      };
    }));
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const stillQueued = await startReleaseJob({ requestId: started.requestId, set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(stillQueued.ok && stillQueued.resumed).toBe(true);
    if (!stillQueued.ok) return;
    expect(stillQueued.jobId).toBe(started.jobId);
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(1);
    await fixture.db!.update(adminSetReleaseCards).set({ status: "pass", cardId: randomUUID() }).where(eq(adminSetReleaseCards.cardKey, "pass-key"));
    await fixture.db!.update(adminSetReleaseCards).set({ status: "fetching" }).where(eq(adminSetReleaseCards.cardKey, "half-key"));
    await runReleaseJob(started.jobId, deps(cards, (next) => {
      next.fetchSource = async (item) => {
        fetched.push(item.key);
        if (item.key === "boom-key") { boom += 1; throw new Error("socket reset"); }
        return Buffer.alloc(8000, 9);
      };
    }));
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    expect(rows.find((row) => row.cardKey === "pass-key")?.status).toBe("pass");
    expect(fetched.filter((key) => key === "pass-key")).toHaveLength(0);
    expect(rows.find((row) => row.cardKey === "half-key")?.status).toBe("pass");
    expect(rows.find((row) => row.cardKey === "boom-key")?.status).toBe("held");
    expect((await fixture.db!.select().from(adminSetReleaseJobs))[0]?.status).toBe("complete");
    const again = await startReleaseJob({ requestId: started.requestId, set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(again.ok && again.resumed).toBe(false);
    if (!again.ok) return;
    expect(again.jobId).not.toBe(started.jobId);
    expect(again.requestId).not.toBe(started.requestId);
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(2);
    await fixture.db!.update(adminSetReleaseJobs).set({ status: "refused", error: "stopped" }).where(eq(adminSetReleaseJobs.id, again.jobId));
    const afterRefuse = await startReleaseJob({ requestId: again.requestId, set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(afterRefuse.ok && afterRefuse.resumed).toBe(false);
    if (!afterRefuse.ok) return;
    expect(afterRefuse.jobId).not.toBe(again.jobId);
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(3);
    expect(boom).toBe(1);
  });

  it("a second import for the same set succeeds and does not drop another set's job", async () => {
    const otherId = randomUUID();
    await fixture.db!.insert(gameSets).values({
      id: otherId, sport: "baseball", brand: "Donruss", year: 1986, setName: "1986 Donruss Baseball", isActive: true, isUserCreated: false,
    });
    const otherTarget = { id: otherId, year: 1986, brand: "Donruss", sport: "baseball", setName: "1986 Donruss Baseball", sourceKind: "catalog" as const };
    const other = await startReleaseJob({ requestId: randomUUID(), set: otherTarget, actor: "admin", schedule: "none" }, deps([card("other", "Nolan Ryan")]));
    expect(other.ok).toBe(true);
    if (!other.ok) return;
    const requestId = randomUUID();
    const cards = [card("a", "Ken Griffey")];
    const [first, raced] = await Promise.all([
      startReleaseJob({ requestId, set: target, actor: "admin", schedule: "none" }, deps(cards)),
      startReleaseJob({ requestId, set: target, actor: "admin", schedule: "none" }, deps(cards)),
    ]);
    expect(first.ok).toBe(true);
    expect(raced.ok).toBe(true);
    if (!first.ok) return;
    await fixture.db!.update(adminSetReleaseJobs).set({ status: "complete" }).where(eq(adminSetReleaseJobs.id, first.jobId));
    const second = await startReleaseJob({ requestId, set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.resumed).toBe(false);
    expect(second.jobId).not.toBe(first.jobId);
    const jobs = await fixture.db!.select().from(adminSetReleaseJobs);
    expect(jobs.filter((job) => job.setId === setId)).toHaveLength(2);
    expect(jobs.find((job) => job.id === other.jobId)?.status).toBe("queued");
    await fixture.db!.update(adminSetReleaseJobs).set({ status: "running" }).where(eq(adminSetReleaseJobs.id, second.jobId));
    const blocked = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(409);
    expect(blocked.code).toBe("prepare_running");
    expect(blocked.error).toBe("A prepare is already running for this set.");
    expect((await fixture.db!.select().from(adminSetReleaseJobs)).filter((job) => job.setId === setId)).toHaveLength(2);
    expect((await fixture.db!.select().from(adminSetReleaseJobs)).find((job) => job.id === other.jobId)?.setId).toBe(otherId);
  });

  it("returns the in-flight job for the same request id and rejects a different one", async () => {
    const requestId = randomUUID();
    const cards = [card("a", "Ken Griffey")];
    let fetches = 0;
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let opened: () => void = () => {};
    const openedGate = new Promise<void>((resolve) => { opened = resolve; });
    const first = startReleaseJob({ requestId, set: target, actor: "admin", schedule: "inline" }, deps(cards, (next) => {
      next.fetchSource = async () => {
        fetches += 1;
        opened();
        await hold;
        return Buffer.alloc(8000, 9);
      };
    }));
    await openedGate;
    const again = await startReleaseJob({ requestId, set: target, actor: "admin", schedule: "inline" }, deps(cards, (next) => {
      next.fetchSource = async () => { fetches += 1; return Buffer.alloc(8000, 9); };
    }));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.resumed).toBe(true);
    const blocked = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.status).toBe(409);
    expect(blocked.code).toBe("prepare_running");
    release();
    const done = await first;
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(again.jobId).toBe(done.jobId);
    expect(fetches).toBe(1);
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(1);
  });

  it("resumes a running prepare that has not updated for 10 minutes", async () => {
    const cards = [card("a", "Ken Griffey")];
    const first = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await fixture.db!.update(adminSetReleaseJobs).set({
      status: "running",
      updatedAt: new Date(Date.now() - RELEASE_PREPARE_STALE_MS - 1000),
    }).where(eq(adminSetReleaseJobs.id, first.jobId));
    const again = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "inline" }, deps(cards));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.resumed).toBe(true);
    expect(again.jobId).toBe(first.jobId);
    const [job] = await fixture.db!.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.id, first.jobId));
    expect(job?.status).toBe("complete");
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(1);
  });

  it("holds a masked card whose name is still visible", async () => {
    const cards = [card("leak-key", "Ken Griffey")];
    const started = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "inline" }, deps(cards, (next) => {
      next.bake = async (input) => ({
        filename: `${input.cardId}_v4.6.jpg`,
        regions: [{ xPct: 0, yPct: 0, wPct: 100, hPct: 16, type: "blur" }],
        words: [{ text: "GRIFFEY", x: 12, y: 400, w: 80, h: 18 }],
      });
    }));
    expect(started.ok).toBe(true);
    const [row] = await fixture.db!.select().from(adminSetReleaseCards);
    expect(row?.status).toBe("held");
    expect(row?.reason).toBe("name_visible");
  });

  it("does not change a live card or write a fail marker while preparing", async () => {
    const liveId = randomUUID();
    await fixture.db!.insert(playableCards).values({
      id: liveId, gameSetId: setId, cardhedgeCardId: "live-key", player: "Ken Griffey", number: "1",
      imageUrl: "https://img.example/live-key.jpg", category: "baseball", isPlayable: true,
      blockedReason: null, quarantineStatus: "OK", proposedUnplayable: false, contentVerified: true,
    });
    const started = await startReleaseJob({
      requestId: randomUUID(), set: target, actor: "admin", schedule: "inline",
    }, deps([{ ...card("live-key", "Ken Griffey"), existingCardId: liveId }], (next) => {
      next.inspectSource = async () => { throw new Error("ocr should not be required"); };
      next.priorRefusal = () => "name_visible_outside_mask";
    }));
    expect(started.ok).toBe(true);
    const [row] = await fixture.db!.select().from(playableCards);
    expect(row?.isPlayable).toBe(true);
    expect(row?.blockedReason).toBeNull();
    expect(row?.quarantineStatus).toBe("OK");
    expect(row?.proposedUnplayable).toBe(false);
    const [release] = await fixture.db!.select().from(adminSetReleaseCards);
    expect(release?.status).toBe("held");
    expect(release?.reason).toBe("existing_mask_refusal");
  });

  it("passes a ready approved mask without OCR and refuses a wipe", async () => {
    const calls = { ocr: 0 };
    const ready = await startReleaseJob({
      requestId: randomUUID(), set: target, actor: "admin", schedule: "inline",
    }, deps([{ ...card("ready-key", "Ken Griffey"), existingCardId: randomUUID() }], (next) => {
      next.existingReadyMask = async () => ({ filename: "ready_v4.6.jpg" });
      next.inspectSource = async () => { calls.ocr += 1; throw new Error("ocr"); };
    }));
    expect(ready.ok).toBe(true);
    const [passed] = await fixture.db!.select().from(adminSetReleaseCards);
    expect(passed?.status).toBe("pass");
    expect(passed?.reason).toBe("existing_ready_mask");
    expect(calls.ocr).toBe(0);
    const keepId = randomUUID();
    const dropId = randomUUID();
    await fixture.db!.insert(playableCards).values([
      { id: keepId, gameSetId: setId, cardhedgeCardId: "keep-key", player: "Ken Griffey", number: "1", imageUrl: "https://img.example/keep-key.jpg", category: "baseball", isPlayable: true, quarantineStatus: "OK", proposedUnplayable: false },
      { id: dropId, gameSetId: setId, cardhedgeCardId: "drop-key", player: "Ken Griffey", number: "2", imageUrl: "https://img.example/drop-key.jpg", category: "baseball", isPlayable: true, quarantineStatus: "OK", proposedUnplayable: false },
    ]);
    const wiped = await startReleaseJob({
      requestId: randomUUID(), set: target, actor: "admin", schedule: "inline",
    }, deps([
      { ...card("keep-key", "Ken Griffey"), existingCardId: keepId },
      { ...card("drop-key", "Ken Griffey"), existingCardId: dropId },
    ], (next) => {
      next.existingReadyMask = async (_set, item) => item.existingCardId === keepId ? { filename: "keep_v4.6.jpg" } : null;
      next.inspectSource = async () => ({ width: 800, height: 1100, ocrText: "", boxes: [], ocrError: "ocr_error" as const });
      next.eligibleCardIds = async () => [dropId];
    }));
    expect(wiped.ok).toBe(true);
    const jobs = await fixture.db!.select().from(adminSetReleaseJobs);
    const wipeJob = jobs.find((job) => job.id !== (ready.ok ? ready.jobId : ""));
    expect(wipeJob?.status).toBe("refused");
    expect(wipeJob?.error).toContain("more than 10%");
  });
});

describe("compare-and-set publish", () => {
  it("answers a manifest version collision with 409", () => {
    expect(isManifestVersionConflict({ code: "23505", constraint: "uq_admin_set_release_manifest_version" })).toBe(true);
    expect(isManifestVersionConflict({ cause: { code: "23505", constraint: "uq_admin_set_release_manifest_active" } })).toBe(true);
    expect(isManifestVersionConflict({ code: "23505", constraint: "users_email_unique" })).toBe(false);
    expect(publishReleaseHttpStatus({ ok: false, code: "manifest_version_conflict" })).toBe(409);
    expect(publishReleaseHttpStatus({ ok: false, code: "verification_failed" })).toBe(422);
  });

  const target = { id: setId, year: 1989, brand: "Fleer", sport: "baseball", setName: "1989 Fleer Baseball", sourceKind: "catalog" as const };

  async function prepared() {
    const cards = [card("p1", "Ken Griffey"), card("p2", "Ken Griffey"), card("h1", "Ken Griffey")];
    const started = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "inline" }, deps(cards, (next) => {
      next.bake = async (input) => ({
        filename: `${input.cardId}_v4.6.jpg`,
        regions: [{ xPct: 0, yPct: 0, wPct: 100, hPct: 16, type: "blur" }],
        words: input.playerName && cards.find((item) => item.imageUrl.includes("h1")) && input.imageUrl.includes("h1")
          ? [{ text: "GRIFFEY", x: 10, y: 400, w: 40, h: 12 }]
          : [],
      });
    }));
    if (!started.ok) throw new Error(started.error);
    return started.jobId;
  }

  function ports(count: number, served: (id: string) => boolean, dealable: string[] = []) {
    return {
      countEligible: async () => count,
      maskServed: async (id: string) => served(id),
      afterChange: async () => undefined,
      dealableIds: async () => dealable,
      writeRefusal: () => undefined,
      clearRefusal: () => undefined,
    };
  }

  it("publishes against the active version and rolls back a mismatch", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passIds = rows.filter((row) => row.status === "pass").map((row) => row.cardId!);
    const heldIds = rows.filter((row) => row.status === "held").map((row) => row.cardId!);
    expect(passIds).toHaveLength(2);
    expect(heldIds).toHaveLength(1);
    const published = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(2, (id) => passIds.includes(id)));
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    expect(published.version).toBe(1);
    expect(published.verification.cardCount).toBe(2);
    expect(published.verification.passSample.every((row) => row.httpStatus === 200)).toBe(true);
    expect(published.verification.heldSample.every((row) => row.httpStatus === 404)).toBe(true);
    const stale = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(2, (id) => passIds.includes(id)));
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.code).toBe("manifest_version_mismatch");
    expect(stale.rolledBack).toBe(false);
    const active = await fixture.db!.select().from(adminSetReleaseManifests);
    expect(active.filter((row) => row.revokedAt == null)).toHaveLength(1);
    const passId = rows.find((row) => row.status === "pass")?.cardId;
    await fixture.db!.update(playableCards).set({
      isPlayable: true, blockedReason: "before-bad", quarantineStatus: "OK", proposedUnplayable: false,
    }).where(eq(playableCards.id, passId!));
    const cleared: string[] = [];
    const badPorts = ports(0, () => false);
    badPorts.clearRefusal = (id) => { cleared.push(id); };
    const bad = await publishReleaseJob({ jobId, expectedVersion: 1, actor: "admin" }, badPorts);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.code).toBe("verification_failed");
    expect(bad.rolledBack).toBe(true);
    expect(cleared.length).toBeGreaterThan(0);
    const after = await fixture.db!.select().from(adminSetReleaseManifests);
    const live = after.filter((row) => row.revokedAt == null);
    expect(live).toHaveLength(1);
    expect(live[0]?.version).toBe(1);
    const snapshot = (await fixture.db!.select().from(adminSetReleaseCards)).find((row) => row.cardId === passId);
    expect(snapshot?.priorFlags).toMatchObject({
      isPlayable: true,
      blockedReason: "before-bad",
      quarantineStatus: "OK",
      proposedUnplayable: false,
    });
    const [match] = await fixture.db!.select().from(playableCards).where(eq(playableCards.id, passId!));
    expect(match?.isPlayable).toBe(true);
    expect(match?.blockedReason).toBe("before-bad");
    expect(match?.proposedUnplayable).toBe(false);
    expect(match?.quarantineStatus).toBe("OK");
  });

  it("publishes a set whose cards were inserted as failed scans", async () => {
    const jobId = await prepared();
    await fixture.db!.update(playableCards).set({ contentVerified: false, isPlayable: false });
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passIds = rows.filter((row) => row.status === "pass").map((row) => row.cardId!);
    const heldIds = rows.filter((row) => row.status === "held").map((row) => row.cardId!);
    expect(passIds.length).toBeGreaterThan(0);
    expect(heldIds.length).toBeGreaterThan(0);
    const before = await eligibleCountsForSetIds([setId]);
    expect(before.get(setId)).toBe(0);
    const published = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, {
      countEligible: async (id) => (await eligibleCountsForSetIds([id])).get(id) ?? 0,
      maskServed: async (id) => passIds.includes(id),
      afterChange: async () => undefined,
      dealableIds: async () => [],
      writeRefusal: () => undefined,
      clearRefusal: () => undefined,
    });
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    expect(published.verification.cardCount).toBe(passIds.length);
    expect(published.verification.manifestCount).toBe(passIds.length);
    const after = await fixture.db!.select().from(playableCards);
    for (const id of passIds) expect(after.find((row) => row.id === id)?.contentVerified).toBe(true);
    for (const id of heldIds) {
      expect(after.find((row) => row.id === id)?.contentVerified).toBe(false);
      expect(after.find((row) => row.id === id)?.isPlayable).toBe(false);
    }
  });

  it("serves an admin-published 1988 Donruss card as a live mask", async () => {
    const cardId = randomUUID();
    await fixture.db!.insert(gameSets).values({
      id: DONRUSS_1988_SET_ID, sport: "baseball", brand: "Donruss", year: 1988,
      setName: "1988 Donruss Baseball", isActive: true, isUserCreated: false,
    });
    await fixture.db!.insert(playableCards).values({
      id: cardId, gameSetId: DONRUSS_1988_SET_ID, cardhedgeCardId: "donruss-201",
      player: "Keith Moreland", number: "201", imageUrl: "https://img.example/201.jpg",
      category: "baseball", isPlayable: true, contentVerified: true, quarantineStatus: "OK", proposedUnplayable: false,
    });
    expect((await publicExpansionImage(cardId)).kind).toBe("closed");
    expect((await expansionServeFacts(cardId)).scope).toBe("expansion");
    await fixture.db!.insert(adminSetReleaseManifests).values({
      id: randomUUID(), setId: DONRUSS_1988_SET_ID, version: 3, memberCount: 1,
      membershipSha: "a".repeat(64), coverCardIds: [cardId], createdBy: "admin",
    });
    expect((await publicExpansionImage(cardId)).kind).toBe("live");
    expect((await expansionServeFacts(cardId)).scope).toBe("live");
  });

  it("counts passing cards once the review guard has an approval", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passIds = rows.filter((row) => row.status === "pass").map((row) => row.cardId!);
    await fixture.db!.update(playableCards).set({ isPlayable: true, contentVerified: true });
    setCardReviewGuardEnabled(true);
    try {
      const blocked = await eligibleCountsForSetIds([setId]);
      expect(blocked.get(setId)).toBe(0);
      const published = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(passIds.length, (id) => passIds.includes(id)));
      expect(published.ok).toBe(true);
      if (!published.ok) return;
      const counted = await eligibleCountsForSetIds([setId]);
      expect(counted.get(setId)).toBe(passIds.length);
      const approvals = await fixture.db!.select().from(cardReviewApprovals);
      expect(approvals).toHaveLength(passIds.length);
    } finally {
      setCardReviewGuardEnabled(false);
    }
  });

  it("accepts a second click into the publish that is already running", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passIds = rows.filter((row) => row.status === "pass").map((row) => row.cardId!);
    let release = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = ports(passIds.length, (id) => passIds.includes(id));
    const count = slow.countEligible;
    slow.countEligible = async (id) => { await gate; return count(id); };
    const first = acceptReleasePublish({ jobId, expectedVersion: 0, actor: "admin" }, slow);
    expect(first.httpStatus).toBe(202);
    expect(releasePublishSnapshot(jobId)?.status).toBe("running");
    const second = acceptReleasePublish({ jobId, expectedVersion: 0, actor: "admin" }, slow);
    expect(second.httpStatus).toBe(202);
    release();
    await first.done;
    expect(releasePublishSnapshot(jobId)?.status).toBe("succeeded");
    const live = (await fixture.db!.select().from(adminSetReleaseManifests)).filter((row) => row.revokedAt == null);
    expect(live).toHaveLength(1);
    const again = acceptReleasePublish({ jobId, expectedVersion: 0, actor: "admin" }, slow);
    expect(again.httpStatus).toBe(200);
    expect((await fixture.db!.select().from(adminSetReleaseManifests)).filter((row) => row.revokedAt == null)).toHaveLength(1);
  });

  it("republishes after verification rolls the first manifest back", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passIds = rows.filter((row) => row.status === "pass").map((row) => row.cardId!);
    const first = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(0, () => false));
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.code).toBe("verification_failed");
    expect(first.rolledBack).toBe(true);
    const revoked = await fixture.db!.select().from(adminSetReleaseManifests);
    expect(revoked).toHaveLength(1);
    expect(revoked[0]?.version).toBe(1);
    expect(revoked[0]?.revokedAt).toBeTruthy();
    const again = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(passIds.length, (id) => passIds.includes(id)));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.version).toBe(2);
    const live = (await fixture.db!.select().from(adminSetReleaseManifests)).filter((row) => row.revokedAt == null);
    expect(live).toHaveLength(1);
    expect(live[0]?.version).toBe(2);
  });

  it("refuses to demote a card that is dealable now", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const heldId = rows.find((row) => row.status === "held")?.cardId;
    expect(heldId).toBeTruthy();
    await fixture.db!.update(playableCards).set({ isPlayable: true, blockedReason: "keep", quarantineStatus: "OK", proposedUnplayable: false }).where(eq(playableCards.id, heldId!));
    const refused = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, ports(1, () => false, [heldId!]));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.code).toBe("would_demote_dealable");
    const [still] = await fixture.db!.select().from(playableCards).where(eq(playableCards.id, heldId!));
    expect(still?.isPlayable).toBe(true);
    expect(still?.blockedReason).toBe("keep");
    expect(await fixture.db!.select().from(adminSetReleaseManifests)).toHaveLength(0);
  });

  it("restores the legacy playable set when the first publish fails verification", async () => {
    const jobId = await prepared();
    const rows = await fixture.db!.select().from(adminSetReleaseCards);
    const passId = rows.find((row) => row.status === "pass")?.cardId;
    const heldId = rows.find((row) => row.status === "held")?.cardId;
    expect(passId && heldId).toBeTruthy();
    await fixture.db!.update(playableCards).set({
      isPlayable: true, blockedReason: "live-pass", quarantineStatus: "OK", proposedUnplayable: false,
    }).where(eq(playableCards.id, passId!));
    await fixture.db!.update(playableCards).set({
      isPlayable: true, blockedReason: "live-held", quarantineStatus: "OK", proposedUnplayable: false,
    }).where(eq(playableCards.id, heldId!));
    const wrote: string[] = [];
    const cleared: string[] = [];
    const failing = ports(0, (id) => id !== passId);
    failing.writeRefusal = (id) => { wrote.push(id); };
    failing.clearRefusal = (id) => { cleared.push(id); };
    const result = await publishReleaseJob({ jobId, expectedVersion: 0, actor: "admin" }, failing);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rolledBack).toBe(true);
    expect((await fixture.db!.select().from(adminSetReleaseManifests)).filter((row) => row.revokedAt == null)).toHaveLength(0);
    const [passRow] = await fixture.db!.select().from(playableCards).where(eq(playableCards.id, passId!));
    const [heldRow] = await fixture.db!.select().from(playableCards).where(eq(playableCards.id, heldId!));
    expect(passRow?.isPlayable).toBe(true);
    expect(passRow?.blockedReason).toBe("live-pass");
    expect(passRow?.quarantineStatus).toBe("OK");
    expect(passRow?.proposedUnplayable).toBe(false);
    expect(heldRow?.isPlayable).toBe(true);
    expect(heldRow?.blockedReason).toBe("live-held");
    expect(heldRow?.quarantineStatus).toBe("OK");
    expect(wrote).toEqual([passId]);
    expect(cleared).toEqual([passId]);
  });
});

describe("ready masks and OCR", () => {
  it("accepts a reviewed 1988 Topps mask and a Donruss exact band, and reports an OCR exception", async () => {
    const source = TOPPS_1988_REVIEWED_SOURCES[0]!;
    const dir = mkdtempSync(path.join(tmpdir(), "ready-mask-"));
    const version = CURRENT_MASK_VERSION;
    writeFileSync(path.join(dir, `${source.cardId}_${version}.jpg`), "jpeg");
    writeFileSync(path.join(dir, `${source.cardId}_${version}.ok`), "ok");
    writeFileSync(path.join(dir, `${source.cardId}_${version}.json`), JSON.stringify({
      maskVersion: version, layoutClass: "BOTTOM_PLAQUE", regions: TOPPS_1988_REGIONS,
    }));
    expect(assessExistingReadyMask({
      setId: TOPPS_1988_SET_ID, cardId: source.cardId, player: source.player, imageUrl: source.imageUrl,
      imageRotation: 0, qaApproved: true, dir,
    }).ok).toBe(true);
    expect(assessExistingReadyMask({
      setId: TOPPS_1988_SET_ID, cardId: source.cardId, player: "Someone Else", imageUrl: source.imageUrl,
      imageRotation: 0, qaApproved: true, dir,
    }).ok).toBe(false);
    const donrussId = randomUUID();
    writeFileSync(path.join(dir, `${donrussId}_${version}.jpg`), "jpeg");
    writeFileSync(path.join(dir, `${donrussId}_${version}.ok`), "ok");
    writeFileSync(path.join(dir, `${donrussId}_${version}.json`), JSON.stringify({
      maskVersion: version, layoutClass: "BOTTOM_PLAQUE",
      regions: [{ xPct: 0, yPct: 84, wPct: 100, hPct: 16, type: "blur" }],
    }));
    expect(assessExistingReadyMask({
      setId: MASK_LAYOUT_SET_IDS.donrussBaseball1987, cardId: donrussId, player: "Dave Smith",
      imageUrl: "https://img.example/donruss.jpg", imageRotation: 0, qaApproved: true, dir,
    }).ok).toBe(true);
    const sharp = await import("sharp");
    const png = await sharp.default({ create: { width: 40, height: 56, channels: 3, background: "white" } }).png().toBuffer();
    const inspected = await productionReleaseDeps().inspectSource(png, card("ocr", "Ken Griffey"));
    expect(inspected.ocrError).toBe("ocr_error");
  });

  it("prepare bake writes no fail marker when the renderer refuses", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "prepare-bake-"));
    setMaskReadySidecarDirForTests(dir);
    try {
      const filename = await bakeMaskedCardFromUrl({
        cardId: randomUUID(),
        imageUrl: "https://img.example/refused.jpg",
        playerName: "Ken Griffey",
        setHint: "1988 Topps Baseball",
        gameSetId: setId,
        sourceBuffer: Buffer.from("scan"),
        persistRefusal: false,
        deferNameVisibility: true,
      }, "warm");
      expect(filename).toBeNull();
      expect(readdirSync(dir).filter((name) => name.endsWith(".fail"))).toEqual([]);
      expect(readFileSync(new URL("../services/setRelease/runtime.ts", import.meta.url), "utf8")).toContain("persistRefusal: false");
    } finally {
      setMaskReadySidecarDirForTests(null);
    }
  });
});

describe("admin release routes", () => {
  it("requires an admin session", async () => {
    const loggedOut = await fetch(`${origin}/api/admin/set-release/options`);
    expect(loggedOut.status).toBe(401);
    const latestLoggedOut = await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`);
    expect(latestLoggedOut.status).toBe(401);
    fixture.admin = false;
    const member = await fetch(`${origin}/api/admin/set-release/options`, { headers: { "x-fixture-user": "yes" } });
    expect(member.status).toBe(403);
    const latestMember = await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers: { "x-fixture-user": "yes" } });
    expect(latestMember.status).toBe(403);
  });

  it("returns the newest job and leaves an older unpublished prepare behind it", async () => {
    const headers = { "x-fixture-user": "yes" };
    const target = { id: setId, year: 1989, brand: "Fleer", sport: "baseball", setName: "1989 Fleer Baseball", sourceKind: "catalog" as const };
    const empty = await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ job: null });
    const bad = await fetch(`${origin}/api/admin/set-release/sets/not-a-set/latest-job`, { headers });
    expect(bad.status).toBe(400);

    const older = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps([card("a", "Ken Griffey")]));
    expect(older.ok).toBe(true);
    if (!older.ok) return;
    await fixture.db!.update(adminSetReleaseJobs).set({
      status: "complete", passCount: 324, createdAt: new Date("2026-12-01T00:00:00Z"),
    }).where(eq(adminSetReleaseJobs.id, older.jobId));
    const ready = await (await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers })).json();
    expect(ready.job).toMatchObject({ id: older.jobId, status: "complete", passCount: 324, published: false, newest: true, activeManifestVersion: 0 });

    const newer = await startReleaseJob({ requestId: randomUUID(), set: target, actor: "admin", schedule: "none" }, deps([card("b", "Ken Griffey")]));
    expect(newer.ok).toBe(true);
    if (!newer.ok) return;
    await fixture.db!.update(adminSetReleaseJobs).set({
      status: "running", createdAt: new Date("2026-12-02T00:00:00Z"),
    }).where(eq(adminSetReleaseJobs.id, newer.jobId));
    const inProgress = await (await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers })).json();
    expect(inProgress.job).toMatchObject({ id: newer.jobId, status: "running", published: false });

    await fixture.db!.update(adminSetReleaseJobs).set({ status: "refused", error: "wipe" }).where(eq(adminSetReleaseJobs.id, newer.jobId));
    const refused = await (await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers })).json();
    expect(refused.job).toMatchObject({ id: newer.jobId, status: "refused", error: "wipe" });

    await fixture.db!.delete(adminSetReleaseCards).where(eq(adminSetReleaseCards.jobId, newer.jobId));
    await fixture.db!.delete(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.id, newer.jobId));
    await fixture.db!.insert(adminSetReleaseManifests).values({
      id: randomUUID(),
      setId,
      version: 1,
      jobId: older.jobId,
      memberCount: 324,
      membershipSha: "a".repeat(64),
      coverCardIds: [],
      createdBy: "admin",
    });
    const published = await (await fetch(`${origin}/api/admin/set-release/sets/${setId}/latest-job`, { headers })).json();
    expect(published.job).toMatchObject({ id: older.jobId, status: "complete", published: true, activeManifestVersion: 1 });
  });
});
