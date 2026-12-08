/**
 * Compare-and-set publish of PASS cards.
 * A stale expected version returns without writing and is not retried.
 * A post-publish mismatch rolls the active manifest back to the prior version.
 */
import { createHash } from "crypto";
import { and, eq, inArray, isNull, max, sql } from "drizzle-orm";
import {
  adminSetReleaseCards,
  adminSetReleaseJobs,
  adminSetReleaseManifests,
  adminSetReleaseMembers,
  cardReviewApprovals,
  playableCards,
} from "@shared/schema";
import { SET_COVER_SLOT_COUNT } from "@shared/setCoverUrl";
import { db } from "../../db";
import { listedPinnedCoverIds } from "../../config/pinnedCovers";
import { isDaily5ExpansionExcluded } from "../baseballExpansion/registry";

export function coverIdsForRelease(passIds: string[], setId: string): string[] {
  const pass = new Set(passIds);
  const pins = listedPinnedCoverIds(setId).filter((id) => pass.has(id));
  if (pins.length > 0) return pins.slice(0, SET_COVER_SLOT_COUNT);
  return passIds.slice(0, SET_COVER_SLOT_COUNT);
}

export function membershipSha(ids: string[]): string {
  return createHash("sha256").update([...ids].sort().join("\n")).digest("hex");
}

export interface ReleaseVerification {
  ok: boolean;
  cardCount: number;
  manifestCount: number;
  passSample: Array<{ cardId: string; httpStatus: number }>;
  heldSample: Array<{ cardId: string; httpStatus: number }>;
}

export interface PublishPorts {
  countEligible(setId: string): Promise<number>;
  maskServed(cardId: string): Promise<boolean>;
  afterChange(setId: string): Promise<void>;
  /** Cards eligibleDealFilter would deal from this set before this publish. */
  dealableIds(setId: string): Promise<string[]>;
  writeRefusal(cardId: string, reason: string): void;
  clearRefusal(cardId: string): void;
}

interface PriorFlags {
  isPlayable: boolean;
  blockedReason: string | null;
  quarantineStatus: string;
  proposedUnplayable: boolean;
  contentVerified?: boolean | null;
}

export type PublishOutcome =
  | { ok: true; version: number; count: number; rolledBack: false; verification: ReleaseVerification }
  | { ok: false; code: string; error: string; rolledBack: boolean; verification?: ReleaseVerification };

async function verifyRelease(setId: string, passIds: string[], heldIds: string[], ports: PublishPorts): Promise<ReleaseVerification> {
  const cardCount = await ports.countEligible(setId);
  const passSampleIds = passIds.slice(0, 3);
  const heldSampleIds = heldIds.slice(0, 20);
  const passSample = await Promise.all(passSampleIds.map(async (cardId) => ({
    cardId,
    httpStatus: await ports.maskServed(cardId) ? 200 : 404,
  })));
  const heldSample = await Promise.all(heldSampleIds.map(async (cardId) => ({
    cardId,
    httpStatus: await ports.maskServed(cardId) ? 200 : 404,
  })));
  const ok = cardCount === passIds.length
    && passSample.every((row) => row.httpStatus === 200)
    && heldSample.every((row) => row.httpStatus === 404);
  return { ok, cardCount, manifestCount: passIds.length, passSample, heldSample };
}

async function restorePriorFlags(jobId: string): Promise<void> {
  const rows = await db.select({
    cardId: adminSetReleaseCards.cardId,
    priorFlags: adminSetReleaseCards.priorFlags,
  }).from(adminSetReleaseCards).where(eq(adminSetReleaseCards.jobId, jobId));
  for (const row of rows) {
    const flags = row.priorFlags;
    if (!row.cardId || !flags) continue;
    await db.update(playableCards).set({
      isPlayable: flags.isPlayable,
      blockedReason: flags.blockedReason,
      quarantineStatus: flags.quarantineStatus,
      proposedUnplayable: flags.proposedUnplayable,
      ...("contentVerified" in flags ? { contentVerified: flags.contentVerified } : {}),
      updatedAt: new Date(),
    }).where(eq(playableCards.id, row.cardId));
  }
}

/** Postgres 23505 on the manifest version or the single-active-row index. */
export function isManifestVersionConflict(error: unknown): boolean {
  const value = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const code = value?.code ?? value?.cause?.code;
  const constraint = value?.constraint ?? value?.cause?.constraint;
  if (code !== "23505") return false;
  return !constraint
    || constraint === "uq_admin_set_release_manifest_version"
    || constraint === "uq_admin_set_release_manifest_active";
}

export function publishReleaseHttpStatus(outcome: { ok: boolean; code?: string }): number {
  if (outcome.ok) return 200;
  if (outcome.code === "manifest_version_mismatch" || outcome.code === "manifest_version_conflict") return 409;
  if (outcome.code === "not_found") return 404;
  return 422;
}

export async function publishReleaseJob(input: {
  jobId: string;
  expectedVersion: number;
  actor: string;
}, ports: PublishPorts): Promise<PublishOutcome> {
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    return { ok: false, code: "manifest_version_mismatch", error: "Expected manifest version is required", rolledBack: false };
  }
  const [job] = await db.select().from(adminSetReleaseJobs).where(eq(adminSetReleaseJobs.id, input.jobId)).limit(1);
  if (!job) return { ok: false, code: "not_found", error: "Preparation job not found", rolledBack: false };
  if (job.status === "refused") return { ok: false, code: "prepare_refused", error: job.error ?? "Prepare refused this set. Publish cannot proceed.", rolledBack: false };
  if (job.status !== "complete") return { ok: false, code: "not_ready", error: "Import is still running", rolledBack: false };
  if (isDaily5ExpansionExcluded(job.setId)) {
    return { ok: false, code: "ud_stopped", error: "1991 Upper Deck stays blocked", rolledBack: false };
  }
  const cards = await db.select().from(adminSetReleaseCards).where(eq(adminSetReleaseCards.jobId, job.id));
  const pass = cards.filter((card) => card.status === "pass" && card.cardId);
  const held = cards.filter((card) => card.status === "held" && card.cardId);
  if (pass.length === 0) return { ok: false, code: "no_passing_cards", error: "No passing cards to publish", rolledBack: false };
  const passIds = pass.map((card) => card.cardId!);
  const heldIds = held.map((card) => card.cardId!);
  const dealable = new Set(await ports.dealableIds(job.setId));
  const demotions = heldIds.filter((id) => dealable.has(id));
  if (demotions.length > 0) {
    return {
      ok: false,
      code: "would_demote_dealable",
      error: `Publish refused: ${demotions.length} held card${demotions.length === 1 ? "" : "s"} ${demotions.length === 1 ? "is" : "are"} dealable now. Publish will not remove a live card.`,
      rolledBack: false,
    };
  }
  const covers = coverIdsForRelease(passIds, job.setId);
  const sha = membershipSha(passIds);

  let wrote: { mismatch: true } | { mismatch: false; version: number; manifestId: string; priorId: string | null; reviewInserted: string[] };
  try {
    wrote = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM game_sets WHERE id = ${job.setId} FOR UPDATE`);
    const [active] = await tx.select().from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, job.setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).for("update").limit(1);
    const current = active?.version ?? 0;
    if (current !== input.expectedVersion) return { mismatch: true as const };
    const currentFlags = await tx.select({
      id: playableCards.id,
      isPlayable: playableCards.isPlayable,
      blockedReason: playableCards.blockedReason,
      quarantineStatus: playableCards.quarantineStatus,
      proposedUnplayable: playableCards.proposedUnplayable,
      contentVerified: playableCards.contentVerified,
    }).from(playableCards).where(inArray(playableCards.id, passIds));
    if (currentFlags.length > 0) {
      const tuples = currentFlags.map((flag) => sql`(${flag.id}, ${JSON.stringify({
        isPlayable: flag.isPlayable,
        blockedReason: flag.blockedReason,
        quarantineStatus: flag.quarantineStatus,
        proposedUnplayable: flag.proposedUnplayable,
        contentVerified: flag.contentVerified,
      })}::jsonb)`);
      await tx.execute(sql`
        UPDATE admin_set_release_cards AS c
        SET prior_flags = v.flags
        FROM (VALUES ${sql.join(tuples, sql`, `)}) AS v(card_id, flags)
        WHERE c.job_id = ${job.id} AND c.card_id = v.card_id
      `);
    }
    if (active) {
      await tx.update(adminSetReleaseManifests).set({ revokedAt: new Date() }).where(eq(adminSetReleaseManifests.id, active.id));
    }
    const [highest] = await tx.select({ version: max(adminSetReleaseManifests.version) }).from(adminSetReleaseManifests).where(eq(adminSetReleaseManifests.setId, job.setId));
    const version = Number(highest?.version ?? 0) + 1;
    const [created] = await tx.insert(adminSetReleaseManifests).values({
      setId: job.setId,
      version,
      jobId: job.id,
      memberCount: passIds.length,
      membershipSha: sha,
      coverCardIds: covers,
      createdBy: input.actor,
    }).returning({ id: adminSetReleaseManifests.id });
    await tx.insert(adminSetReleaseMembers).values(passIds.map((cardId) => ({
      manifestId: created!.id,
      cardId,
      setId: job.setId,
    })));
    await tx.update(playableCards).set({
      isPlayable: true,
      // The public count treats false as a failed scan. Passing cards are the
      // ones this publish is putting on /api/sets.
      contentVerified: true,
      contentVerifiedAt: new Date(),
      quarantineStatus: "OK",
      proposedUnplayable: false,
      blockedReason: null,
      updatedAt: new Date(),
    }).where(inArray(playableCards.id, passIds));
    const approved = await tx.select({ cardId: cardReviewApprovals.cardId }).from(cardReviewApprovals).where(inArray(cardReviewApprovals.cardId, passIds));
    const alreadyApproved = new Set(approved.map((row) => row.cardId));
    const reviewInserted = passIds.filter((cardId) => !alreadyApproved.has(cardId));
    if (reviewInserted.length > 0) {
      await tx.insert(cardReviewApprovals).values(reviewInserted.map((cardId) => ({
        cardId,
        gameSetId: job.setId,
        source: "qa" as const,
        approvedBy: input.actor.slice(0, 100),
        note: "two-click publish",
      }))).onConflictDoNothing();
    }
    return { mismatch: false as const, version, manifestId: created!.id, priorId: active?.id ?? null, reviewInserted };
    });
  } catch (error) {
    if (!isManifestVersionConflict(error)) throw error;
    return {
      ok: false,
      code: "manifest_version_conflict",
      error: "This set already has that manifest version. Refresh and publish once against the active version.",
      rolledBack: false,
    };
  }

  if (wrote.mismatch) {
    return { ok: false, code: "manifest_version_mismatch", error: "The active manifest changed. Refresh and publish once against the new version.", rolledBack: false };
  }

  await ports.afterChange(job.setId);
  const verification = await verifyRelease(job.setId, passIds, heldIds, ports);
  await db.update(adminSetReleaseManifests).set({ verification }).where(eq(adminSetReleaseManifests.id, wrote.manifestId));
  if (verification.ok) {
    return { ok: true, version: wrote.version, count: passIds.length, rolledBack: false, verification };
  }
  const failedPass: string[] = [];
  for (const cardId of passIds) {
    if (await ports.maskServed(cardId)) continue;
    ports.writeRefusal(cardId, "post_publish_verification");
    failedPass.push(cardId);
  }

  const rolled = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM game_sets WHERE id = ${job.setId} FOR UPDATE`);
    const [active] = await tx.select().from(adminSetReleaseManifests).where(and(
      eq(adminSetReleaseManifests.setId, job.setId),
      isNull(adminSetReleaseManifests.revokedAt),
    )).for("update").limit(1);
    if (!active || active.id !== wrote.manifestId || active.version !== wrote.version) return false;
    await tx.update(adminSetReleaseManifests).set({ revokedAt: new Date() }).where(eq(adminSetReleaseManifests.id, active.id));
    if (wrote.priorId) {
      await tx.update(adminSetReleaseManifests).set({ revokedAt: null }).where(eq(adminSetReleaseManifests.id, wrote.priorId));
    }
    return true;
  });
  if (rolled) {
    await restorePriorFlags(job.id);
    if (wrote.reviewInserted.length > 0) {
      await db.delete(cardReviewApprovals).where(inArray(cardReviewApprovals.cardId, wrote.reviewInserted));
    }
    for (const cardId of failedPass) ports.clearRefusal(cardId);
  }
  await ports.afterChange(job.setId);
  return {
    ok: false,
    code: "verification_failed",
    error: wrote.priorId
      ? "Public card count or mask URLs did not match the manifest. The previous manifest is active again."
      : "Public card count or mask URLs did not match the manifest. The set is back to its previous playable cards, with no release manifest.",
    rolledBack: rolled,
    verification,
  };
}

interface TrackedPublish {
  status: "running" | "succeeded" | "failed";
  outcome?: PublishOutcome;
  done: Promise<void>;
}

const trackedPublishes = new Map<string, TrackedPublish>();

export function releasePublishSnapshot(jobId: string): {
  status: "running" | "succeeded" | "failed";
  ok?: boolean;
  code?: string;
  error?: string;
  rolledBack?: boolean;
  verification?: ReleaseVerification;
} | null {
  const tracked = trackedPublishes.get(jobId);
  if (!tracked) return null;
  if (tracked.status === "running" || !tracked.outcome) return { status: "running" };
  return {
    status: tracked.status,
    ok: tracked.outcome.ok,
    code: tracked.outcome.ok ? undefined : tracked.outcome.code,
    error: tracked.outcome.ok ? undefined : tracked.outcome.error,
    rolledBack: tracked.outcome.rolledBack,
    verification: tracked.outcome.verification,
  };
}

/**
 * The admin POST returns as soon as the publish is accepted. The card-flag
 * write and the public-count check can outlast the browser timeout. A second
 * click while that work is in this process joins the same run.
 */
export function acceptReleasePublish(input: {
  jobId: string;
  expectedVersion: number;
  actor: string;
}, ports: PublishPorts): { httpStatus: number; body: Record<string, unknown>; done: Promise<void> } {
  const current = trackedPublishes.get(input.jobId);
  if (current?.status === "running") {
    return { httpStatus: 202, body: { accepted: true, status: "running" }, done: current.done };
  }
  if (current?.status === "succeeded" && current.outcome?.ok) {
    return { httpStatus: 200, body: { ...current.outcome }, done: Promise.resolve() };
  }
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  trackedPublishes.set(input.jobId, { status: "running", done });
  void publishReleaseJob(input, ports).then((outcome) => {
    trackedPublishes.set(input.jobId, { status: outcome.ok ? "succeeded" : "failed", outcome, done });
  }).catch((error) => {
    console.error("[SetRelease] publish failed", error instanceof Error ? error.message : error);
    trackedPublishes.set(input.jobId, {
      status: "failed",
      outcome: { ok: false, code: "publish_failed", error: "Publish failed", rolledBack: false },
      done,
    });
  }).finally(finish);
  return { httpStatus: 202, body: { accepted: true, status: "running" }, done };
}
