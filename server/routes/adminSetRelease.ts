import type { Express, Request, Response, NextFunction } from "express";
import { readFileSync } from "fs";
import path from "path";
import { and, desc, eq, isNull } from "drizzle-orm";
import { adminSetReleaseCards, adminSetReleaseJobs, adminSetReleaseManifests, gameSets } from "@shared/schema";
import { BASEBALL_EXPANSION_TARGETS, isDaily5ExpansionExcluded } from "../services/baseballExpansion/registry";
import { db } from "../db";
import { isAuthenticated } from "../auth";
import { requireAdmin } from "../auth/requireAdmin";
import { validRequestId } from "../services/setLifecycleCore";
import { MASKED_CARDS_DIR } from "../masking/maskPlanStore";
import { eligibleCountsForSetIds, invalidateEligibleCountCache } from "../services/playableSetEligibility";
import { invalidatePublicSetListCache, warmPublicSetList } from "../services/publicSets";
import { publicMaskDenyReason, invalidatePublicMaskSetCache } from "../services/publicMaskGate";
import { clearMaskFailureSidecar, writeMaskFailureSidecar } from "../masking/maskReadySidecar";
import { invalidateReleasedCoverCache } from "../services/setCovers";
import { refreshHeldSets } from "../config/heldSets";
import { loadLatestReleaseJob, resolveReleaseSet, startReleaseJob } from "../services/setRelease/job";
import { restoreFalseNameLeaks } from "../services/setRelease/restoreNameLeak";
import { acceptReleasePublish, publishReleaseHttpStatus, releasePublishSnapshot, type PublishPorts } from "../services/setRelease/publish";
import { productionReleaseDeps, releaseDealableIds } from "../services/setRelease/runtime";

const actor = (req: Request) => (req.user as { claims?: { sub?: string } } | undefined)?.claims?.sub
  || (req.session as { localUserId?: string } | undefined)?.localUserId
  || "admin";

const asyncRoute = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  void fn(req, res).catch(next);
};

const PASS_PREVIEW_LIMIT = 12;

function productionPorts(): PublishPorts {
  return {
    countEligible: async (setId) => (await eligibleCountsForSetIds([setId])).get(setId) ?? 0,
    maskServed: async (cardId) => (await publicMaskDenyReason(cardId)) == null,
    afterChange: async (setId) => {
      invalidatePublicMaskSetCache(setId);
      invalidateReleasedCoverCache(setId);
      invalidateEligibleCountCache(setId);
      invalidatePublicSetListCache();
      await refreshHeldSets();
      warmPublicSetList();
    },
    dealableIds: releaseDealableIds,
    writeRefusal: (cardId, reason) => writeMaskFailureSidecar(cardId, reason),
    clearRefusal: (cardId) => clearMaskFailureSidecar(cardId),
  };
}

export function registerAdminSetReleaseRoutes(app: Express): void {
  const base = "/api/admin/set-release";
  app.use(base, isAuthenticated, requireAdmin, (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });

  app.get(`${base}/options`, asyncRoute(async (_req, res) => {
    const sets = await db.select({
      id: gameSets.id,
      setName: gameSets.setName,
      year: gameSets.year,
      brand: gameSets.brand,
      sport: gameSets.sport,
      isActive: gameSets.isActive,
    }).from(gameSets).where(eq(gameSets.isUserCreated, false));
    res.json({
      catalog: sets.filter((set) => !isDaily5ExpansionExcluded(set.id)).map((set) => ({
        id: set.id,
        label: set.setName,
        year: set.year,
        brand: set.brand,
        sport: set.sport,
        partlyLive: set.isActive,
      })),
      registry: BASEBALL_EXPANSION_TARGETS.map((target) => ({
        slug: target.slug,
        id: target.id,
        label: target.identity.setName,
        role: target.role,
        blocked: isDaily5ExpansionExcluded(target.id),
      })),
    });
  }));

  app.get(`${base}/sets/:setId/latest-job`, asyncRoute(async (req, res) => {
    if (!validRequestId(req.params.setId)) {
      res.status(400).json({ error: "Invalid set" });
      return;
    }
    res.json({ job: await loadLatestReleaseJob(req.params.setId) });
  }));

  app.post(`${base}/import`, asyncRoute(async (req, res) => {
    if (!validRequestId(req.body?.requestId)) {
      res.status(400).json({ error: "requestId is required" });
      return;
    }
    const resolved = await resolveReleaseSet({ setId: req.body?.setId, registrySlug: req.body?.registrySlug });
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const started = await startReleaseJob({
      requestId: req.body.requestId,
      set: resolved.set,
      actor: actor(req),
      schedule: "background",
    }, productionReleaseDeps());
    if (!started.ok) {
      res.status(started.status).json({ error: started.error, code: started.code });
      return;
    }
    res.status(started.resumed ? 200 : 202).json({
      accepted: true, jobId: started.jobId, requestId: started.requestId, resumed: started.resumed, status: started.status,
    });
  }));

  app.get(`${base}/jobs/:jobId`, asyncRoute(async (req, res) => {
    if (!validRequestId(req.params.jobId)) {
      res.status(400).json({ error: "Invalid job" });
      return;
    }
    const [job] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.id, req.params.jobId)).limit(1);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    const cards = await db.select().from(adminSetReleaseCards).where(eq(adminSetReleaseCards.jobId, job.id)).orderBy(desc(adminSetReleaseCards.updatedAt));
    const [liveManifest] = await db.select({ version: adminSetReleaseManifests.version }).from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, job.setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).limit(1);
    const heldByReason: Record<string, number> = {};
    for (const card of cards) {
      if (card.status !== "held") continue;
      const reason = card.reason ?? "held";
      heldByReason[reason] = (heldByReason[reason] ?? 0) + 1;
    }
    const pass = cards.filter((card) => card.status === "pass").slice(0, PASS_PREVIEW_LIMIT);
    const held = cards.filter((card) => card.status === "held");
    res.json({
      id: job.id,
      setId: job.setId,
      status: job.status,
      total: job.totalCount,
      processed: job.processedCount,
      passCount: job.passCount,
      heldCount: job.heldCount,
      error: job.error,
      activeManifestVersion: liveManifest?.version ?? 0,
      publish: releasePublishSnapshot(job.id),
      heldByReason,
      passPreview: pass.map((card) => ({
        cardKey: card.cardKey,
        player: card.player,
        number: card.number,
        previewUrl: `${base}/jobs/${job.id}/cards/${encodeURIComponent(card.cardKey)}/mask`,
      })),
      heldCards: held.map((card) => ({
        cardKey: card.cardKey,
        player: card.player,
        number: card.number,
        reason: card.reason,
      })),
    });
  }));

  app.get(`${base}/jobs/:jobId/cards/:cardKey/mask`, asyncRoute(async (req, res) => {
    if (!validRequestId(req.params.jobId)) {
      res.status(400).end();
      return;
    }
    const cardKey = req.params.cardKey;
    const [row] = await db.select().from(adminSetReleaseCards).where(and(
      eq(adminSetReleaseCards.jobId, req.params.jobId),
      eq(adminSetReleaseCards.cardKey, cardKey),
    )).limit(1);
    if (!row || row.status !== "pass" || !row.maskFilename || !row.cardId || !row.maskFilename.startsWith(`${row.cardId}_`) || row.maskFilename.includes("..") || row.maskFilename.includes("/")) {
      res.status(404).json({ error: "Prepared mask not found" });
      return;
    }
    const root = path.resolve(MASKED_CARDS_DIR);
    const file = path.resolve(root, row.maskFilename);
    if (!file.startsWith(root + path.sep)) {
      res.status(404).end();
      return;
    }
    try {
      const bytes = readFileSync(file);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.type("jpg").send(bytes);
    } catch {
      res.status(404).json({ error: "Prepared mask not found" });
    }
  }));

  app.post(`${base}/restore-name-leaks`, asyncRoute(async (_req, res) => {
    const result = await restoreFalseNameLeaks();
    res.json(result);
  }));

  app.post(`${base}/jobs/:jobId/publish`, asyncRoute(async (req, res) => {
    if (!validRequestId(req.params.jobId) || typeof req.body?.expectedVersion !== "number") {
      res.status(400).json({ error: "expectedVersion is required and is not retried" });
      return;
    }
    const accepted = acceptReleasePublish({
      jobId: req.params.jobId,
      expectedVersion: req.body.expectedVersion,
      actor: actor(req),
    }, productionPorts());
    res.status(accepted.httpStatus === 202 ? 202 : publishReleaseHttpStatus(accepted.body as { ok: boolean; code?: string })).json(accepted.body);
  }));
}
