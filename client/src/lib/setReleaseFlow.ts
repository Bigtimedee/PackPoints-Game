export type ReleasePhase = "choose" | "preparing" | "preview" | "publishing" | "published" | "mismatch" | "refused";

export interface ReleaseView {
  phase: ReleasePhase;
  passCount: number;
  expectedVersion: number | null;
  publishAttempts: number;
  verification: string | null;
  note: string | null;
}

export const initialReleaseView: ReleaseView = {
  phase: "choose",
  passCount: 0,
  expectedVersion: null,
  publishAttempts: 0,
  verification: null,
  note: null,
};

export type ReleaseEvent =
  | { type: "import" }
  | { type: "reset" }
  | { type: "restore"; status: "queued" | "running" | "complete" | "refused"; passCount: number; expectedVersion: number; note?: string | null }
  | { type: "progress"; status: "queued" | "running" | "complete" | "refused"; passCount: number; expectedVersion: number; note?: string | null }
  | { type: "publish" }
  | { type: "published"; verification: string }
  | { type: "mismatch" }
  | { type: "refused"; note: string };

/**
 * Two clicks. Import moves choose → preparing. A completed job moves to preview.
 * Publish is accepted only from preview, once per click, and a version mismatch
 * does not schedule another publish.
 */
export function reduceRelease(state: ReleaseView, event: ReleaseEvent): ReleaseView {
  if (event.type === "reset") return initialReleaseView;
  if (event.type === "import") {
    if (state.phase !== "choose" && state.phase !== "preview" && state.phase !== "refused" && state.phase !== "published" && state.phase !== "mismatch") return state;
    return { ...initialReleaseView, phase: "preparing" };
  }
  if (event.type === "restore") {
    if (state.phase !== "choose") return state;
    if (event.status === "complete") {
      return { ...initialReleaseView, phase: "preview", passCount: event.passCount, expectedVersion: event.expectedVersion };
    }
    if (event.status === "refused") {
      return { ...initialReleaseView, phase: "refused", passCount: event.passCount, expectedVersion: event.expectedVersion, note: event.note ?? "Import refused" };
    }
    return { ...initialReleaseView, phase: "preparing", passCount: event.passCount, expectedVersion: event.expectedVersion };
  }
  if (event.type === "progress") {
    if (state.phase !== "preparing" && state.phase !== "preview") return state;
    if (event.status === "refused") return { ...state, phase: "refused", note: event.note ?? "Import refused", passCount: event.passCount };
    if (event.status === "complete") {
      return { ...state, phase: "preview", passCount: event.passCount, expectedVersion: event.expectedVersion, note: null };
    }
    return { ...state, phase: "preparing", passCount: event.passCount, expectedVersion: event.expectedVersion };
  }
  if (event.type === "publish") {
    if (state.phase !== "preview" || state.passCount < 1 || state.expectedVersion == null) return state;
    return { ...state, phase: "publishing", publishAttempts: state.publishAttempts + 1 };
  }
  if (event.type === "published") {
    if (state.phase !== "publishing") return state;
    return { ...state, phase: "published", verification: event.verification };
  }
  if (event.type === "mismatch") {
    if (state.phase !== "publishing") return state;
    return { ...state, phase: "mismatch", note: "The manifest changed. Refresh the version before publishing again." };
  }
  if (event.type === "refused") return { ...state, phase: "refused", note: event.note };
  return state;
}

export type PublishPoll =
  | { action: "wait" }
  | { action: "published"; verification: string }
  | { action: "mismatch" }
  | { action: "refused"; note: string };

/** What the panel does with a 202 publish or a later poll of that job. */
export function publishPollResult(publish: {
  status?: string;
  ok?: boolean;
  code?: string;
  error?: string;
  verification?: { ok?: boolean; cardCount?: number };
} | null | undefined): PublishPoll {
  if (!publish || publish.status === "running") return { action: "wait" };
  if (publish.status === "succeeded" || publish.ok) {
    const verified = publish.verification?.ok
      ? `Verified. Public card count ${publish.verification.cardCount} matches the manifest. Sampled masks returned 200 and held cards returned 404.`
      : "Published, then the check did not match.";
    return { action: "published", verification: verified };
  }
  if (publish.code === "manifest_version_mismatch" || publish.code === "manifest_version_conflict") {
    return { action: "mismatch" };
  }
  return { action: "refused", note: publish.error ?? "Publish refused" };
}

export function publishLabel(passCount: number): string {
  return `Publish ${passCount} passing cards`;
}

/**
 * Import stays available on a finished unpublished prepare so a detection fix
 * can run again. It is off only while a prepare or publish is in flight.
 * A complete or refused job that is not published is labeled Re-prepare set.
 */
export function importPrepareControl(phase: ReleasePhase, hasChoice: boolean): { enabled: boolean; label: string } {
  const reprepare = phase === "preview" || phase === "refused" || phase === "mismatch";
  const label = reprepare ? "Re-prepare set" : "Import & prepare set";
  if (!hasChoice || phase === "preparing" || phase === "publishing") return { enabled: false, label };
  return { enabled: true, label };
}

export interface StoredReleaseRequest { requestId: string; choice: string }

/** A bare UUID from the previous page is discarded so the next click cannot replay a finished job. */
export function readStoredReleaseRequest(raw: string | null): StoredReleaseRequest | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { requestId?: unknown; choice?: unknown };
    if (typeof parsed.requestId === "string" && typeof parsed.choice === "string" && parsed.requestId && parsed.choice) {
      return { requestId: parsed.requestId, choice: parsed.choice };
    }
  } catch { /* not the current shape */ }
  return null;
}

/**
 * Reuse the stored id only for the same set while that job is still queued or running,
 * or before its status is known (a reload during the run). A finished job or a different set needs a new id.
 */
export function requestIdForImport(
  stored: StoredReleaseRequest | null,
  choice: string,
  jobStatus: "queued" | "running" | "complete" | "refused" | null,
): string | null {
  if (!stored || !choice || stored.choice !== choice) return null;
  if (jobStatus === "complete" || jobStatus === "refused") return null;
  return stored.requestId;
}

export function shouldClearReleaseRequest(jobStatus: "queued" | "running" | "complete" | "refused" | null): boolean {
  return jobStatus === "complete" || jobStatus === "refused";
}

export interface LatestReleaseJobSnapshot {
  id: string;
  status: "queued" | "running" | "complete" | "refused";
  passCount: number;
  activeManifestVersion: number;
  published: boolean;
  /** False when a newer job for the same set exists. Only the newest job can be restored. */
  newest: boolean;
  error?: string | null;
}

export type LatestJobRestore =
  | { action: "ignore" }
  | { action: "show"; jobId: string; status: "queued" | "running" | "complete" | "refused"; passCount: number; expectedVersion: number; note: string | null };

/**
 * Selecting a set restores its newest job. A complete job is publishable only when it
 * has not been published and no newer job is in the way. A queued or running job shows
 * progress. A refused job shows its error. Import does not use this id.
 */
export function restoreLatestReleaseJob(job: LatestReleaseJobSnapshot | null): LatestJobRestore {
  if (!job?.id || !job.newest) return { action: "ignore" };
  if (job.status === "complete" && job.published) return { action: "ignore" };
  return {
    action: "show",
    jobId: job.id,
    status: job.status,
    passCount: job.passCount,
    expectedVersion: job.activeManifestVersion,
    note: job.status === "refused" ? (job.error ?? "Import refused") : null,
  };
}

/** Catalog choices carry the set id. Registry choices resolve through the options list. */
export function releaseSetIdFromChoice(choice: string, registry: ReadonlyArray<{ slug: string; id: string }>): string | null {
  if (choice.startsWith("catalog:")) {
    const id = choice.slice("catalog:".length);
    return id || null;
  }
  if (choice.startsWith("registry:")) {
    return registry.find((set) => set.slug === choice.slice("registry:".length))?.id ?? null;
  }
  return null;
}
