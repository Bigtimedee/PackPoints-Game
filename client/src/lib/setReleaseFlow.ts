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
  if (event.type === "import") {
    if (state.phase !== "choose" && state.phase !== "refused" && state.phase !== "published" && state.phase !== "mismatch") return state;
    return { ...initialReleaseView, phase: "preparing" };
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

export function publishLabel(passCount: number): string {
  return `Publish ${passCount} passing cards`;
}
