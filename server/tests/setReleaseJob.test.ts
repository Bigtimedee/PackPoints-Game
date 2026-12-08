import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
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

import { adminSetReleaseCards, adminSetReleaseJobs, adminSetReleaseManifests, gameSets, playableCards } from "@shared/schema";
import { resolveReleaseSet, runReleaseJob, startReleaseJob, type ReleaseDeps, type ReleaseChecklistCard } from "../services/setRelease/job";
import { publishReleaseJob } from "../services/setRelease/publish";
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
    noteHeld: () => undefined,
  };
  mutate?.(built);
  return built;
}

beforeAll(async () => {
  fixture.pg = new PGlite();
  fixture.db = drizzle(fixture.pg, { schema });
  for (const table of [gameSets, playableCards]) {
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
  await fixture.pg?.exec("DELETE FROM admin_set_release_members; DELETE FROM admin_set_release_manifests; DELETE FROM admin_set_release_cards; DELETE FROM admin_set_release_jobs; DELETE FROM playable_cards;");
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
    const again = await startReleaseJob({ requestId: (await fixture.db!.select().from(adminSetReleaseJobs))[0]!.requestId, set: target, actor: "admin", schedule: "none" }, deps(cards));
    expect(again.ok && again.resumed).toBe(true);
    expect(await fixture.db!.select().from(adminSetReleaseJobs)).toHaveLength(1);
    expect(boom).toBe(1);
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
});

describe("compare-and-set publish", () => {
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

  function ports(count: number, served: (id: string) => boolean) {
    return {
      countEligible: async () => count,
      maskServed: async (id: string) => served(id),
      afterChange: async () => undefined,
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
    const bad = await publishReleaseJob({ jobId, expectedVersion: 1, actor: "admin" }, ports(0, () => false));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.code).toBe("verification_failed");
    expect(bad.rolledBack).toBe(true);
    const after = await fixture.db!.select().from(adminSetReleaseManifests);
    const live = after.filter((row) => row.revokedAt == null);
    expect(live).toHaveLength(1);
    expect(live[0]?.version).toBe(1);
  });
});

describe("admin release routes", () => {
  it("requires an admin session", async () => {
    const loggedOut = await fetch(`${origin}/api/admin/set-release/options`);
    expect(loggedOut.status).toBe(401);
    fixture.admin = false;
    const member = await fetch(`${origin}/api/admin/set-release/options`, { headers: { "x-fixture-user": "yes" } });
    expect(member.status).toBe(403);
  });
});
