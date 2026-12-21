import { restoreTopps1988PreparedInBackground } from "./startup/topps1988RestorePrepared";
import { noCardLeakHeaders } from "./middleware/noCardLeakHeaders";
import { registerVerifiedEpnPostback } from "./routes/epnPostback";
import express, { type Express, type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import type { Server } from "http";
import { storage } from "./storage";
import { setupWebSocket } from "./websocket";
import { matchService } from "./services/matchService";
import { setupAuth, registerAuthRoutes } from "./auth";
import { verifyEmailConfig } from "./services/emailService";
import { registerWorkosRoutes } from "./services/workosAuth";
import { registerGoogleWebAuth } from "./services/googleWebAuth";
import { registerAppleWebAuth } from "./services/appleWebAuth";
import { registerWorkosIdentityBackfill } from "./routes/adminWorkosIdentityBackfill";
import { registerTiktokSandboxRoutes } from "./routes/tiktokSandbox.routes";
import { initializeStripeConnection } from "./stripeClient";
import { seedPackageGuardrailConfig } from "./services/store/packageGuardrailService";
import { seedRewardPolicy } from "./services/rewardEngine";
import { ensureExpirationPolicy } from "./services/bucketService";
import { requestIdMiddleware, structuredRequestLogger } from "./middleware/requestLogger";
import { errorMonitor } from './services/errorMonitor';
import { validateStripeEnvVars } from "./services/productMap";
import { enforceProductionSecrets } from "./utils/secretsCheck";
import { getShareOutputBase, SHARE_URL_PREFIX } from "./contentFactory/generateScoreCard";
import { logServerError } from "./lib/httpErrorLog";
import { logBootPhase } from "./startup/bootPhase";
import { markSchemaReady } from "./startup/schemaGate";
import { installBootSchemaShutdownHook, StartupTimeoutError, STORAGE_INIT_TIMEOUT_MS, withStartupTimeout } from "./startup/bootSchema";
import { runProductionSchemaBoot } from "./startup/schemaBoot";
import { startWarmSidecarBackfill } from "./startup/warmSidecarBackfill";
import { startMaskBandGuardScan } from "./masking/maskBandLimit";
import { startMaskWarmup } from "./startup/maskWarmup";
import { logCardBlocklist } from "./lib/cardBlocklist";
import { logHeldSets } from "./config/heldSets";
import { logMaskCachePurge, rebuildMaskCacheOnProfileChange } from "./masking/maskCachePurge";
import { invalidateRegisteredHoopsMaskCache } from "./masking/maskingService";
import { releaseTrustedBandRefusals } from "./masking/trustedBandRelease";
import { logPinnedCoversAtBoot, startSetCoverWarmer } from "./services/setCovers";
import { addShutdownHook } from "./startup/shutdownHooks";
import { registerBackgroundTimer } from "./startup/backgroundWork";
import { stopAllJobs } from "./jobs/pgJobQueue";
import { installApiJsonParser } from "./middleware/apiJsonBody";

// --- Environment validation ---
function validateEnvironment() {
  const REQUIRED = ['DATABASE_URL', 'SESSION_SECRET'];
  const RECOMMENDED: Array<{ key: string; feature: string; alternates?: string[] }> = [
    { key: 'STRIPE_SECRET_KEY', feature: 'Stripe payments' },
    { key: 'STRIPE_WEBHOOK_SECRET', feature: 'Stripe webhooks', alternates: ['STRIPE_WEBHOOK_SECRET_LIVE', 'STRIPE_WEBHOOK_SECRET_TEST'] },
    { key: 'WORKOS_API_KEY', feature: 'WorkOS auth' },
    { key: 'OPENAI_API_KEY', feature: 'AI content generation' },
  ];

  const missing: string[] = [];
  for (const key of REQUIRED) {
    if (!process.env[key]) missing.push(key);
  }

  if (missing.length > 0) {
    console.error(`[Startup] FATAL: Missing required environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }

  for (const { key, feature, alternates } of RECOMMENDED) {
    if (alternates?.some((alt) => !!process.env[alt])) continue;
    if (!process.env[key]) {
      console.warn(`[Startup] WARNING: ${key} not set — ${feature} will be unavailable`);
    }
  }

  console.log('[Startup] Environment validation passed.');
}

validateEnvironment();
enforceProductionSecrets();
validateStripeEnvVars();

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

export async function bootAfterListen(
  app: Express,
  httpServer: Server,
): Promise<void> {
  logCardBlocklist();
  try {
    await logMaskCachePurge();
  } catch (error) {
    console.error("[MaskCachePurge] failed", error);
  }
  try {
    await rebuildMaskCacheOnProfileChange();
  } catch (error) {
    console.error("[MaskProfile] profile rebuild failed", error);
  }
  restoreTopps1988PreparedInBackground();
  try {
    await invalidateRegisteredHoopsMaskCache();
  } catch (error) {
    console.error("[MaskProfile] hoops cache invalidate failed", error);
  }
  try {
    await releaseTrustedBandRefusals();
  } catch (error) {
    console.error("[MaskProfile] trusted band release failed", error);
  }
  installApiJsonParser(app);

app.use(express.urlencoded({ extended: false }));

// --- Canonical host: 301 www -> apex ---
// Session cookies are host-only (no domain attribute), so a session minted on
// www is invisible on the apex and vice versa. One canonical host ends the
// split. Applies to plain GET/HEAD navigations; most /api/* still pass through,
// but WorkOS / TikTok sandbox OAuth start must land on apex (redirect_uri + session).
app.use((req, res, next) => {
  const isApexAuthPath =
    req.path.startsWith("/api/auth/workos/") ||
    req.path.startsWith("/api/auth/google/") ||
    req.path.startsWith("/api/auth/apple/") ||
    req.path.startsWith("/api/auth/tiktok/");
  const skipApi = req.path.startsWith("/api/") && !isApexAuthPath;
  if (
    req.hostname === "www.packpts.com" &&
    (req.method === "GET" || req.method === "HEAD") &&
    !skipApi &&
    !req.path.startsWith("/ws")
  ) {
    return res.redirect(301, `https://packpts.com${req.originalUrl}`);
  }
  next();
});

// --- CORS Middleware (native, no external package required) ---
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : ['http://localhost:5000', 'http://localhost:3000'];

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id, X-Idempotency-Key');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

app.use(requestIdMiddleware);
app.use(noCardLeakHeaders);
app.use(structuredRequestLogger);

// Serve static files from public folder (card images)
app.use(express.static("public"));

// Score cards are written to the persistent volume in production (the packpts
// user cannot mkdir under /app/public). Serve that directory at the same
// public URL prefix used in content_assets.metadata.imageUrl.
app.use(SHARE_URL_PREFIX, express.static(getShareOutputBase(), {
  fallthrough: true,
  setHeaders(res) {
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Type", "image/png");
  },
}));
// Disk miss (volume write refused, container recycle): render the score card
// from content_assets on demand so the share PNG never 404s.
app.get(`${SHARE_URL_PREFIX}/:date/:file`, async (req, res) => {
  try {
    const { renderStoredShareImage } = await import("./contentFactory/index");
    const png = await renderStoredShareImage(req.params.file);
    if (!png) return res.status(404).json({ message: "Not found" });
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.type("image/png").send(png);
  } catch (err: any) {
    console.error("[ScoreCard] on-demand render failed:", err?.message);
    res.status(500).json({ message: "Score card render failed" });
  }
});
app.use(SHARE_URL_PREFIX, (_req, res) => res.status(404).json({ message: "Not found" }));

const PII_KEYS = new Set(['email', 'emailAddress', 'password', 'phone', 'phoneNumber', 'ssn', 'address', 'firstName', 'lastName', 'first_name', 'last_name']);

function sanitizeForLog(obj: any, depth = 0): any {
  if (depth > 5 || obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return obj;
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    if (obj.length > 5) return `[Array(${obj.length})]`;
    return obj.map(item => sanitizeForLog(item, depth + 1));
  }
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (PII_KEYS.has(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = sanitizeForLog(value, depth + 1);
    }
  }
  return result;
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        const safeBody = sanitizeForLog(capturedJsonResponse);
        logLine += ` :: ${JSON.stringify(safeBody)}`;
      }

      log(logLine);
    }
  });

  next();
});

  installBootSchemaShutdownHook();
  addShutdownHook(() => stopAllJobs());
  try {
    const { ensureOauthProviderColumn } = await import("./startup/ensureOauthProviderColumn");
    await ensureOauthProviderColumn();
  } catch (err) {
    console.error("[Startup] oauth_provider column ensure failed:", err instanceof Error ? err.message : err);
  }
  try {
    const { ensureUserIdentityUnique } = await import("./startup/ensureUserIdentityUnique");
    await ensureUserIdentityUnique();
  } catch (err) {
    console.error("[Startup] user_identities unique index ensure failed:", err instanceof Error ? err.message : err);
  }
  if (process.env.NODE_ENV === "production" && process.env.PACKPTS_SKIP_BOOT_SCHEMA !== "1") {
    try {
      await runProductionSchemaBoot();
    } catch (err) {
      console.error("[Startup] FATAL: required schema is not in place. Not opening routes.", err instanceof Error ? err.message : err);
      process.exit(1);
    }
  }

  // Held-set refresh reads expansion_release_manifests. That select stays
  // after the schema push: a missing relation is a startup failure, not an
  // empty release list, and it must not open routes or unhold a card.
  await logHeldSets();

  // Per-card review guard. Seeds card_review_approvals once (every card dealable
  // now), then holds any card outside it. Must run before routes and before the
  // card-pool refresh is scheduled.
  {
    const { bootCardReviewGuard } = await import("./services/cardReview");
    await bootCardReviewGuard();
  }

  try {
    await withStartupTimeout(storage.initialize(), STORAGE_INIT_TIMEOUT_MS, "storage setup");
  } catch (err) {
    if (err instanceof StartupTimeoutError) {
      console.error(`[Startup] FATAL: storage setup timed out after ${STORAGE_INIT_TIMEOUT_MS / 1000}s. Exiting so Railway keeps the previous deploy.`);
      process.exit(1);
    }
    console.error("[Startup] storage.initialize() failed:", err);
    // Non-fatal: app can still serve requests without pre-loaded card data
  }

  try {
    await matchService.initialize();
  } catch (err) {
    console.error("[Startup] matchService.initialize() failed:", err);
    // Non-fatal: match service will re-initialize on first use
  }
  
  // Seed package guardrail configuration
  try {
    await seedPackageGuardrailConfig();
  } catch (error) {
    console.log('[PackageGuardrails] Seed failed:', error instanceof Error ? error.message : 'Unknown');
  }
  
  // Flag internal QA / e2e accounts (users.is_test_account)
  try {
    const { seedTestAccounts } = await import("./services/testAccounts");
    const n = await seedTestAccounts();
    console.log(`[TestAccounts] flagged ${n} new test account(s)`);
  } catch (error) {
    console.log('[TestAccounts] Seed failed:', error instanceof Error ? error.message : 'Unknown');
  }

  // Seed reward policy for gameplay
  try {
    await seedRewardPolicy();
  } catch (error) {
    console.log('[RewardEngine] Seed failed:', error instanceof Error ? error.message : 'Unknown');
  }

  // Expiration policy must exist before new buckets are created. Does not backfill.
  try {
    await ensureExpirationPolicy();
  } catch (error) {
    console.warn("[Expiration] WARNING: no active policy, buckets will not expire");
    console.error("[Expiration] ensureExpirationPolicy failed:", error);
  }
  
  // Verify email configuration
  try {
    await verifyEmailConfig();
  } catch (err) {
    console.error("[Startup] verifyEmailConfig() failed (non-fatal):", err);
  }

  // Initialize Stripe connection
  try {
    const stripeConfigured = await initializeStripeConnection();
    if (stripeConfigured) {
      console.log('[Stripe] Connection initialized successfully');
    }
  } catch (error) {
    console.log('Stripe initialization skipped:', error instanceof Error ? error.message : 'Unknown error');
  }
  
  // Setup Auth (session middleware + passport — BEFORE registering other routes)
  try {
    await setupAuth(app);
  } catch (err) {
    console.error("[Startup] setupAuth() failed (non-fatal):", err);
  }
  registerAuthRoutes(app);
  registerWorkosRoutes(app);
  registerGoogleWebAuth(app);
  registerAppleWebAuth(app);
  registerWorkosIdentityBackfill(app);
  registerTiktokSandboxRoutes(app);
  
  // Register OpenAPI docs (dev only or when SHOW_API_DOCS=true)
  const { registerOpenApiRoute } = await import('./openapi');
  registerOpenApiRoute(app);

  // Recurring jobs all enqueue into job_queue. If push dropped the table, log once
  // and do not schedule — otherwise every tick repeats "relation job_queue does not exist".
  const { jobQueueTableExists, scheduleRecurringJob, cleanupOldJobs } = await import('./jobs/pgJobQueue');
  let jobQueueReady = false;
  try {
    jobQueueReady = await jobQueueTableExists();
  } catch {
    jobQueueReady = false;
  }
  if (!jobQueueReady) {
    console.error('[JobQueue] FATAL: job_queue table missing — recurring jobs disabled');
  }

  // Sync publishing queue to Notion (every 15 minutes, if configured)
  if (jobQueueReady && process.env.NOTION_API_KEY && process.env.NOTION_DATABASE_ID) {
    const { syncPendingToNotion } = await import('./services/notionService');
    scheduleRecurringJob(
      'notion_sync',
      async () => { await syncPendingToNotion(); },
      15 * 60 * 1000,
      true
    );
    console.log('[Notion] Sync job scheduled (every 15 minutes)');
  } else if (jobQueueReady) {
    console.log('[Notion] Skipping sync job — NOTION_API_KEY or NOTION_DATABASE_ID not set');
  }

  setupWebSocket(httpServer);
  console.log("[Startup] Registering routes...");
  registerVerifiedEpnPostback(app);
  await registerRoutes(httpServer, app);
  console.log("[Startup] Routes registered successfully");

  // Start the risk pipeline job worker
  if (process.env.RISK_PIPELINE_ENABLED !== "false") {
    const { startRiskJobWorker, startHourlyRiskScan } = await import("./services/risk/jobQueue");
    startRiskJobWorker();
    startHourlyRiskScan();
  }
  
  // Start the image validation job (runs every 6 hours). Not backed by job_queue.
  if (process.env.IMAGE_VALIDATION_ENABLED !== "false") {
    const { startValidationJob } = await import("./services/imageValidation");
    startValidationJob();
  }

  if (jobQueueReady) {
    scheduleRecurringJob(
      'job_queue_cleanup',
      async () => {
        const removed = await cleanupOldJobs(7);
        console.log(`[JobQueue] cleanupOldJobs retentionDays=7 removed=${removed}`);
      },
      24 * 60 * 60 * 1000,
      true
    );

    // Start the card pool refresh job (runs every 12 hours to revalidate excluded cards)
    // Now wrapped in persistent job queue for crash-resistant, retry-safe execution
    if (process.env.CARD_POOL_REFRESH_ENABLED !== "false") {
      const { runCardPoolRefreshJob } = await import("./services/cardPoolRefresh");
      console.log("[CardPoolRefresh] Registering with persistent job queue (every 12 hours)");
      scheduleRecurringJob(
        'card_pool_refresh',
        async () => { await runCardPoolRefreshJob(); },
        12 * 60 * 60 * 1000,
        true // run after 5-min delay via runImmediately flag
      );
    }

    {
      const { cleanupStaleGameSessions } = await import("./services/staleGameSessionCleanup");
      console.log("[GameSessionCleanup] Registering with persistent job queue (every 1 hour)");
      scheduleRecurringJob(
        'stale_game_session_cleanup',
        async () => { await cleanupStaleGameSessions(); },
        60 * 60 * 1000,
        true
      );
    }

    {
      const { cleanupStaleLobbiesAndMatches } = await import("./services/staleMatchCleanup");
      console.log("[MatchCleanup] Registering with persistent job queue (every 1 hour)");
      scheduleRecurringJob(
        'stale_match_cleanup',
        async () => { await cleanupStaleLobbiesAndMatches(); },
        60 * 60 * 1000,
        true
      );
    }

    if (process.env.STALE_REDEMPTION_CLEANUP_ENABLED !== "false") {
      const { runStaleRedemptionCleanup } = await import("./services/staleRedemptionCleanup");
      console.log("[StaleCleanup] Registering with persistent job queue (every 1 hour)");
      scheduleRecurringJob(
        'stale_redemption_cleanup',
        async () => { await runStaleRedemptionCleanup(); },
        60 * 60 * 1000,
        true
      );
    }

    if (process.env.EXPIRATION_ENABLED !== "false") {
      const { expirationEngine, expirationMode, expirationMaxBucketsPerRun, formatExpirationBySource, expirationRunSummary } = await import("./services/expirationEngine");
      const { bucketService } = await import("./services/bucketService");
      const { DEFAULT_EXPIRATION_POLICY } = await import("@shared/schema");
      const runHourUTC = parseInt(process.env.EXPIRATION_RUN_HOUR_UTC || "6", 10);
      const mode = expirationMode();
      console.log(`[Expiration] Registering with persistent job queue (daily at ${runHourUTC}:00 UTC; hourly check; mode=${mode})`);
      scheduleRecurringJob(
        'packpts_expiration',
        async () => {
          const now = new Date();
          if (now.getUTCHours() !== runHourUTC) return;
          if (mode === "dry_run") {
            const result = await expirationEngine.runExpirationJob(true);
            const summary = await expirationRunSummary();
            console.log(`[Expiration] DRY RUN: buckets=${result.expiredBuckets} users=${result.usersAffected} points=${result.totalPointsExpired} bySource=${formatExpirationBySource(result.bySource)} oldestExpiresAt=${result.oldestExpiresAt ?? "none"} ${summary}`);
            return;
          }
          const policy = await bucketService.getCurrentPolicy();
          const gracePeriodDays = policy?.gracePeriodDays ?? DEFAULT_EXPIRATION_POLICY.gracePeriodDays;
          const result = await expirationEngine.runExpirationJob(false, {
            gracePeriodDays,
            maxBuckets: expirationMaxBucketsPerRun(),
          });
          const summary = await expirationRunSummary();
          const errSuffix = result.errors.length > 0 ? `, errors=${result.errors.length}` : '';
          console.log(`[Expiration] Date-based run complete: buckets=${result.expiredBuckets}, points=${result.totalPointsExpired}, remaining=${result.remainingBuckets}${errSuffix} ${summary}`);
          if (result.errors.length > 0) {
            for (const err of result.errors.slice(0, 5)) {
              console.error(`[Expiration] error: ${err}`);
            }
          }
        },
        60 * 60 * 1000,
        false
      );
    }

    // Weekly newsletter (Sundays at 10am UTC = 36 hours of weekly cycle check)
    // Using daily check pattern to avoid relying on exact 7-day timing
    if (process.env.NEWSLETTER_ENABLED === 'true') {
      const { sendWeeklyNewsletter } = await import('./services/newsletterService');

      const checkAndSendNewsletter = async () => {
        const now = new Date();
        // Only send on Sundays at hour 10 UTC
        if (now.getUTCDay() === 0 && now.getUTCHours() === 10) {
          await sendWeeklyNewsletter();
        }
      };

      scheduleRecurringJob(
        'weekly_newsletter',
        checkAndSendNewsletter,
        60 * 60 * 1000, // Check every hour
        false
      );
      console.log('[Newsletter] Weekly newsletter job scheduled');
    }
  }

  app.use(errorMonitor.expressErrorHandler());
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    if (!res.headersSent) res.status(status).json({ message });
    logServerError(err, _req);
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // Routes exist. On the fast path the schema probe already passed and
  // drizzle-kit push is still running in the background. On the fallback path
  // that push finished before this function continued.
  try {
    const { ensureGrowthInstrumentation } = await import("./services/growthStage1");
    await ensureGrowthInstrumentation();
  } catch (err: any) {
    console.error(JSON.stringify({
      component: "growth_stage1",
      event: "baseline_failed",
      fatal: true,
      message: err?.message,
    }));
    process.exit(1);
  }
  try {
    const { scheduleGrowthSignupReconcile } = await import("./services/growthStage1");
    scheduleGrowthSignupReconcile();
  } catch (err: any) {
    console.error(JSON.stringify({
      component: "growth_stage1",
      event: "reconcile_failed",
      fatal: false,
      message: err?.message,
    }));
  }
  markSchemaReady();
  logBootPhase("routes_ready");
  try {
    const { ensureRebateAuditImmutable } = await import("./services/rebateAuditService");
    await ensureRebateAuditImmutable();
  } catch (err: any) {
    console.error("[RebateAudit] could not enforce append-only trigger:", err?.message);
  }
  log("schema ready");
  if (process.env.NODE_ENV === "production") {
    startWarmSidecarBackfill();
    startMaskBandGuardScan();
    try {
      const { startVolumeJanitor } = await import("./storage/volumeJanitor");
      startVolumeJanitor();
    } catch (err) {
      console.error("[VolumeJanitor] Failed to start:", err);
    }
    startMaskWarmup();
    const { startBankPayoutReconciler } = await import("./services/bankPayoutExecution");
    startBankPayoutReconciler();
    const { scheduleRecropReviewBake } = await import("./masking/recropReviewBake");
    scheduleRecropReviewBake();
  }
  void logPinnedCoversAtBoot().catch(() => {
    console.error("[PinnedCovers] boot log failed");
  });
  if (process.env.NODE_ENV !== "test") startSetCoverWarmer();
  if (process.env.NODE_ENV !== "test") {
    void import("./services/publicSets").then(({ startPublicSetListWarmer }) => startPublicSetListWarmer()).catch(() => {});
  }
  if (process.env.NODE_ENV === "production") {
    void import("./lib/indexNow").then(({ startIndexNowOnce }) => startIndexNowOnce()).catch(() => {});
  }
  if (process.env.NODE_ENV !== "test") {
    // Keep the inlined /sets payload warm so /sets HTML never waits on the list query.
    void import("./lib/spaIndexHtml").then(({ warmSetsIndexPayload }) => {
      registerBackgroundTimer(setTimeout(warmSetsIndexPayload, 5_000)).unref();
      registerBackgroundTimer(setInterval(warmSetsIndexPayload, 25_000)).unref();
    }).catch(() => {});
  }

  try {
    const { backfillProgressForFinishedMatches } = await import("./services/progress/dailyProgress");
    const result = await backfillProgressForFinishedMatches();
    if (result.matchesProcessed > 0) {
      console.log(`[StartupBackfill] Backfilled ${result.matchesProcessed} matches, skipped ${result.matchesSkipped}, errors: ${result.errors.length}`);
    }
  } catch (err) {
    console.error("[StartupBackfill] Progress backfill failed:", err);
  }

  try {
    const { backfillUncreditedWalletPoints } = await import("./services/rewards/dailyGameplayBase");
    const walletResult = await backfillUncreditedWalletPoints();
    if (walletResult.totalPointsCredited > 0) {
      console.log(`[StartupBackfill] Wallet backfill: ${walletResult.totalPointsCredited} pts credited to ${walletResult.details.length} user-days, ${walletResult.errors.length} errors`);
    }
  } catch (err) {
    console.error("[StartupBackfill] Wallet backfill failed:", err);
  }

  try {
    const { backfillPointsAwardsToWallet } = await import("./services/rewards/dailyGameplayBase");
    const awardsResult = await backfillPointsAwardsToWallet();
    if (awardsResult.totalPointsCredited > 0) {
      console.log(`[StartupBackfill] Points awards backfill: ${awardsResult.totalPointsCredited} pts credited to ${awardsResult.usersProcessed} users, ${awardsResult.errors.length} errors`);
    }
  } catch (err) {
    console.error("[StartupBackfill] Points awards backfill failed:", err);
  }

  try {
    const { startWebhookRetryWorker } = await import("./services/webhookRetryWorker");
    startWebhookRetryWorker();
  } catch (err) {
    console.error("[WebhookRetryWorker] Failed to start:", err);
  }

  try {
    const { startDbBackupService } = await import("./services/dbBackupService");
    startDbBackupService();
  } catch (err) {
    console.error("[DbBackup] Failed to start:", err);
  }

  try {
    const { startRiskScanWorker } = await import("./services/riskScanWorker");
    startRiskScanWorker();
    try {
      const { startDaily5XWatch } = await import("./services/daily5XWatch");
      startDaily5XWatch();
      const { startDaily5XPoster } = await import("./services/daily5XPost");
      startDaily5XPoster();
    } catch (err) {
      console.error("[D5XWatch] failed to start:", err);
    }
  } catch (err) {
    console.error("[RiskScan] Failed to start:", err);
  }

  try {
    const { startIgPublisher } = await import("./services/igPublish");
    startIgPublisher();
  } catch (err) {
    const message = err instanceof Error ? err.message : "start_failed";
    console.error("[IgPublish] failed to start:", message);
  }

  try {
    const { startPriceCaptureWorker } = await import("./services/analytics/priceCaptureWorker");
    startPriceCaptureWorker();
  } catch (err) {
    console.error("[PriceCapture] Failed to start:", err);
  }

  try {
    const { startRollupWorker } = await import("./services/analytics/rollupWorker");
    startRollupWorker();
  } catch (err) {
    console.error("[Rollup] Failed to start:", err);
  }

  if (process.env.SOCIAL_MEDIA_AGENT_ENABLED === "true") {
    try {
      const { initSocialMediaAgent } = await import("./services/socialMedia");
      await initSocialMediaAgent();
    } catch (err) {
      console.error("[SocialMediaAgent] Failed to initialize:", err);
    }
  }

  try {
    const { startRetentionEmailLoops } = await import("./services/retentionEmails");
    startRetentionEmailLoops();
  } catch (err) {
    console.error("[RetentionEmails] Failed to start loops:", err);
  }
}
