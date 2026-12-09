import { useEffect, useReducer, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { importPrepareControl, initialReleaseView, publishLabel, publishPollResult, readStoredReleaseRequest, reduceRelease, releaseSetIdFromChoice, requestIdForImport, restoreLatestReleaseJob, shouldClearReleaseRequest } from "@/lib/setReleaseFlow";

type CatalogOption = { id: string; label: string; year: number; brand: string; partlyLive: boolean };
type RegistryOption = { slug: string; id: string; label: string; role: string; blocked: boolean };
type JobView = {
  id: string;
  status: "queued" | "running" | "complete" | "refused";
  total: number;
  processed: number;
  passCount: number;
  heldCount: number;
  error: string | null;
  activeManifestVersion: number;
  publish?: {
    status?: string;
    ok?: boolean;
    code?: string;
    error?: string;
    verification?: { ok?: boolean; cardCount?: number };
  } | null;
  heldByReason: Record<string, number>;
  passPreview: Array<{ cardKey: string; player: string; number: string | null; previewUrl: string }>;
  heldCards: Array<{ cardKey: string; player: string; number: string | null; reason: string | null }>;
};
type LatestJobBody = {
  id: string;
  setId: string;
  status: JobView["status"];
  passCount: number;
  activeManifestVersion: number;
  published: boolean;
  newest: boolean;
  error: string | null;
};

const storageKey = "admin-set-release-request";

export function AdminSetRelease() {
  const options = useQuery<{ catalog: CatalogOption[]; registry: RegistryOption[] }>({
    queryKey: ["/api/admin/set-release/options"],
    queryFn: async () => (await apiRequest("GET", "/api/admin/set-release/options")).json(),
  });
  const [choice, setChoice] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  const [view, dispatch] = useReducer(reduceRelease, initialReleaseView);
  const holdLatest = useRef(false);
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const registry = options.data?.registry ?? [];
  const setId = releaseSetIdFromChoice(choice, registry);
  const latest = useQuery<{ job: LatestJobBody | null }>({
    queryKey: ["/api/admin/set-release/sets", setId, "latest-job"],
    enabled: Boolean(setId),
    queryFn: async () => (await apiRequest("GET", `/api/admin/set-release/sets/${setId}/latest-job`)).json(),
  });
  const job = useQuery<JobView>({
    queryKey: ["/api/admin/set-release/jobs", jobId],
    enabled: Boolean(jobId),
    queryFn: async () => (await apiRequest("GET", `/api/admin/set-release/jobs/${jobId}`)).json(),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (view.phase === "publishing" || data?.publish?.status === "running") return 2000;
      const status = data?.status;
      return status === "queued" || status === "running" ? 3000 : false;
    },
  });

  useEffect(() => {
    holdLatest.current = false;
    setJobId(null);
    dispatch({ type: "reset" });
  }, [choice]);

  useEffect(() => {
    if (holdLatest.current || !setId || !latest.isSuccess || latest.isFetching) return;
    if (view.phase === "publishing" || view.phase === "published" || view.phase === "mismatch") return;
    const decision = restoreLatestReleaseJob(latest.data?.job ?? null);
    if (decision.action === "ignore") {
      if (view.phase !== "choose") {
        setJobId(null);
        dispatch({ type: "reset" });
      }
      return;
    }
    if (jobId === decision.jobId && view.phase !== "choose") return;
    setJobId(decision.jobId);
    dispatch({
      type: "restore",
      status: decision.status,
      passCount: decision.passCount,
      expectedVersion: decision.expectedVersion,
      note: decision.note,
    });
  }, [setId, latest.data, latest.isSuccess, latest.isFetching, view.phase, jobId]);

  useEffect(() => {
    const data = job.data;
    if (!data || !jobId || data.id !== jobId) return;
    if (view.phase === "publishing") {
      const follow = publishPollResult(data.publish);
      if (follow.action === "published") dispatch({ type: "published", verification: follow.verification });
      else if (follow.action === "mismatch") dispatch({ type: "mismatch" });
      else if (follow.action === "refused") dispatch({ type: "refused", note: follow.note });
      return;
    }
    dispatch({
      type: "progress",
      status: data.status,
      passCount: data.passCount,
      expectedVersion: data.activeManifestVersion,
      note: data.error,
    });
    if (shouldClearReleaseRequest(data.status)) {
      try { localStorage.removeItem(storageKey); } catch { /* the finished job stays on screen */ }
    }
  }, [job.data, jobId, view.phase]);

  async function importSet() {
    if (!importPrepareControl(view.phase, Boolean(choice)).enabled) return;
    holdLatest.current = true;
    const selectedChoice = choice;
    const stored = (() => { try { return readStoredReleaseRequest(localStorage.getItem(storageKey)); } catch { return null; } })();
    const knownStatus = view.phase === "preview" ? "complete" : view.phase === "refused" ? "refused" : job.data?.status ?? null;
    const id = requestIdForImport(stored, choice, knownStatus) ?? crypto.randomUUID();
    try { localStorage.setItem(storageKey, JSON.stringify({ requestId: id, choice })); } catch { /* a reload during the run can still be resumed by the server */ }
    setJobId(null);
    dispatch({ type: "import" });
    const body = choice.startsWith("registry:")
      ? { requestId: id, registrySlug: choice.slice("registry:".length) }
      : { requestId: id, setId: choice.slice("catalog:".length) };
    try {
      const result = await (await apiRequest("POST", "/api/admin/set-release/import", body)).json();
      if (typeof result.requestId === "string" && result.requestId !== id) {
        try { localStorage.setItem(storageKey, JSON.stringify({ requestId: result.requestId, choice })); } catch { /* the new job id is already on screen */ }
      }
      if (choiceRef.current !== selectedChoice) return;
      setJobId(result.jobId);
    } catch (error) {
      dispatch({ type: "refused", note: error instanceof Error ? error.message : "Import refused" });
    }
  }

  async function publish() {
    if (!jobId || view.phase !== "preview" || view.expectedVersion == null) return;
    const expectedVersion = view.expectedVersion;
    dispatch({ type: "publish" });
    try {
      const result = await (await apiRequest("POST", `/api/admin/set-release/jobs/${jobId}/publish`, { expectedVersion })).json();
      if (result.accepted && result.status === "running") {
        void job.refetch();
        return;
      }
      try { localStorage.removeItem(storageKey); } catch { /* the published job id remains on screen */ }
      const follow = publishPollResult(result);
      if (follow.action === "published") dispatch({ type: "published", verification: follow.verification });
      else if (follow.action === "mismatch") dispatch({ type: "mismatch" });
      else if (follow.action === "refused") dispatch({ type: "refused", note: follow.note });
    } catch (error) {
      dispatch({ type: "refused", note: error instanceof Error ? error.message : "Publish refused" });
    }
  }

  const catalog = options.data?.catalog ?? [];
  const prepare = importPrepareControl(view.phase, Boolean(choice));
  const busy = view.phase === "preparing" || view.phase === "publishing";
  return <Card className="mt-6" data-testid="admin-set-release">
    <CardHeader><CardTitle>Release a set</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="text-sm">Two clicks. Import prepares every checklist card and holds anything that fails the automatic checks. Publish replaces the active manifest with the passing cards. Daily 5 enrollment stays a separate control and does not turn on here.</p>
      <label className="block text-sm">Set
        <select className="mt-1 block w-full border rounded p-2 bg-background" value={choice} onChange={(event) => setChoice(event.target.value)} data-testid="select-release-set">
          <option value="">Choose a catalog or registry set</option>
          <optgroup label="Catalog">
            {catalog.map((set) => <option key={set.id} value={`catalog:${set.id}`}>{set.year} {set.label}{set.partlyLive ? "" : " (inactive)"}</option>)}
          </optgroup>
          <optgroup label="Registry">
            {registry.map((set) => <option key={set.slug} value={`registry:${set.slug}`} disabled={set.blocked}>{set.label}{set.blocked ? " (blocked)" : set.role === "live" ? " (partly live)" : ""}</option>)}
          </optgroup>
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!prepare.enabled} onClick={() => void importSet()} data-testid="button-import-prepare-set">{prepare.label}</Button>
        <Button type="button" variant="outline" disabled={view.phase !== "preview" || view.passCount < 1 || busy} onClick={() => void publish()} data-testid="button-publish-passing-cards">{publishLabel(view.passCount)}</Button>
      </div>
      {options.isError ? <p role="alert">The set list could not be loaded. Refresh and try again.</p> : null}
      {view.note ? <p role="alert">{view.note}</p> : null}
      {job.data && view.phase !== "choose" ? <section role="status" data-testid="set-release-progress">
        <p>{job.data.processed}/{job.data.total} prepared · {job.data.passCount} pass · {job.data.heldCount} held · {job.data.status}</p>
        {view.phase === "refused" && job.data.error ? <p role="alert">{job.data.error}</p> : null}
        {view.phase !== "preparing" ? <div data-testid="set-release-preview" className="space-y-3">
          <p>{Object.entries(job.data.heldByReason).map(([reason, count]) => `${count} ${reason}`).join(" · ") || "No held cards"}</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {job.data.passPreview.map((card) => <figure key={card.cardKey} className="border rounded p-2">
              <img src={card.previewUrl} alt={`Masked ${card.player}`} className="w-full" />
              <figcaption className="text-sm">{card.number || "—"} · {card.player} · PASS</figcaption>
            </figure>)}
          </div>
          <ul className="text-sm space-y-1">
            {job.data.heldCards.map((card) => <li key={card.cardKey}>{card.number || "—"} · {card.player} · HELD · {card.reason}</li>)}
          </ul>
        </div> : null}
      </section> : null}
      {view.verification ? <p role="status">{view.verification}</p> : null}
    </CardContent>
  </Card>;
}
