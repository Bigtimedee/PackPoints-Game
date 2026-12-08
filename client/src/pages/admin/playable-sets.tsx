import { AdminImportPreflight } from "@/components/admin-import-preflight";
import { startScanOnce, readScanStatus, type ScanIntent, type ScanJob, type ScanTransport } from "@/lib/adminCardScan";
import { AdminSetLifecycle } from "@/components/admin-set-lifecycle";
import { AdminHeldMaskReview } from "@/components/admin-held-mask-review";
import { AdminSetRelease } from "@/components/admin-set-release";
import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { 
  Loader2, 
  Plus, 
  Edit, 
  RefreshCw,
  Download,
  Search,
  Layers,
  CheckCircle,
  XCircle,
  Clock,
  AlertCircle,
  ScanSearch,
  UserX,
  Trash2
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  gameSetDeleteBlockedToast,
  gameSetDeleteConfirmBody,
  gameSetDeleteSuccessToast,
} from "@/lib/gameSetDeleteToast";
import { format } from "date-fns";

interface GameSet {
  id: string;
  sport: string;
  brand: string;
  year: number;
  setName: string;
  league: string | null;
  isActive: boolean;
  holdReason?: string | null;
  cardhedgeSetQuery: string | null;
  cardhedgeCategory: string | null;
  cardsImportedCount: number;
  latestImportStatus?: string | null;
  lastImportAt: string | null;
  marketplaceKeywords: string[];
  createdAt: string;
}

interface ImportRun {
  id: string;
  gameSetId: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  pageSize: number;
  pagesFetched: number;
  cardsImported: number;
  error: string | null;
}

interface CardHedgeSearchResult {
  cards: Array<{
    card_id: string;
    description: string;
    player: string;
    set: string;
    number: string;
    image: string;
  }>;
  page: number;
  pages: number;
  total: number;
}

interface SetFormData {
  sport: string;
  brand: string;
  year: number;
  setName: string;
  cardhedgeSetQuery: string;
  cardhedgeCategory: string;
  isActive: boolean;
}

interface SetLookupResult {
  setName: string;
  cardCount: number;
  category: string;
}

const defaultFormData: SetFormData = {
  sport: "baseball",
  brand: "",
  year: new Date().getFullYear(),
  setName: "",
  cardhedgeSetQuery: "",
  cardhedgeCategory: "Baseball",
  isActive: true,
};

async function loadGameSets(): Promise<GameSet[]> {
  const res = await fetch("/api/admin/game-sets", { credentials: "include" });
  if (!res.ok) throw new Error("Failed to fetch game sets");
  return res.json();
}

function lastImportLabel(set: GameSet): string {
  const status = (set.latestImportStatus || "").toLowerCase();
  if (status === "running" || status === "pending") return "Import in progress";
  if (set.lastImportAt) return format(new Date(set.lastImportAt), "MMM d, yyyy h:mm a");
  if (set.cardsImportedCount > 0) return "Cards stored, import not finished";
  return "Never";
}

const sports = ["baseball", "basketball", "football", "hockey"];
const categories = ["Baseball", "Basketball", "Football", "Hockey"];

export default function AdminPlayableSets() {
  const { toast } = useToast();
  const [lifecycleSetId, setLifecycleSetId] = useState<string | null>(null);
  const [showDialog, setShowDialog] = useState(false);
  const [showSearchDialog, setShowSearchDialog] = useState(false);
  const [showSetLookupDialog, setShowSetLookupDialog] = useState(false);
  const [editingSet, setEditingSet] = useState<GameSet | null>(null);
  const [formData, setFormData] = useState<SetFormData>(defaultFormData);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCategory, setSearchCategory] = useState("Baseball");
  const [selectedSetForImport, setSelectedSetForImport] = useState<GameSet | null>(null);
  const [setLookupQuery, setSetLookupQuery] = useState("");
  const [setLookupResults, setSetLookupResults] = useState<SetLookupResult[]>([]);

  const { data: gameSets, isLoading } = useQuery<GameSet[]>({
    queryKey: ["/api/admin/game-sets"],
    queryFn: loadGameSets,
  });

  const searchMutation = useMutation({
    mutationFn: async ({ search, category }: { search: string; category: string }) => {
      const res = await apiRequest("POST", "/api/admin/cardhedge/search", {
        search,
        category,
        page_size: 20,
      });
      return res.json() as Promise<CardHedgeSearchResult>;
    },
    onError: (error: Error) => {
      toast({ title: "Search failed", description: error.message, variant: "destructive" });
    },
  });

  const setLookupMutation = useMutation({
    mutationFn: async ({ search, category }: { search: string; category: string }) => {
      const res = await apiRequest("POST", "/api/admin/cardhedge/search", {
        search,
        category,
        page_size: 100,
      });
      return res.json() as Promise<CardHedgeSearchResult>;
    },
    onSuccess: (data) => {
      const setMap = new Map<string, { count: number; category: string }>();
      data.cards?.forEach((card) => {
        if (card.set) {
          const existing = setMap.get(card.set);
          setMap.set(card.set, {
            count: (existing?.count || 0) + 1,
            category: searchCategory,
          });
        }
      });
      const results: SetLookupResult[] = Array.from(setMap.entries()).map(([setName, info]) => ({
        setName,
        cardCount: info.count,
        category: info.category,
      }));
      results.sort((a, b) => b.cardCount - a.cardCount);
      setSetLookupResults(results);
    },
    onError: (error: Error) => {
      toast({ title: "Lookup failed", description: error.message, variant: "destructive" });
    },
  });

  const createMutation = useMutation({
    mutationFn: async (data: SetFormData) => {
      return apiRequest("POST", "/api/admin/playable-sets", data);
    },
    onSuccess: () => {
      toast({ title: "Set created", description: "The playable set has been created" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
      closeDialog();
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message || "Failed to create set", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<SetFormData> }) => {
      return apiRequest("PUT", `/api/admin/playable-sets/${id}`, data);
    },
    onSuccess: () => {
      toast({ title: "Set updated", description: "The playable set has been updated" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
      closeDialog();
    },
    onError: (error: Error) => {
      toast({ title: "Error", description: error.message || "Failed to update set", variant: "destructive" });
    },
  });

  const importMutation = useMutation({
    mutationFn: async (setId: string) => {
      // CardHedge paging runs longer than the default 15s client abort.
      // Aborting the browser request does not stop the server insert loop,
      // which then races a delete that still shows "Never imported".
      const res = await apiRequest("POST", `/api/admin/playable-sets/${setId}/import`, {
        page_size: 100,
      }, { timeoutMs: 10 * 60 * 1000 });
      return res.json();
    },
    onSuccess: (data) => {
      const playable = data.playableCount ?? data.cardsImported;
      const title = playable === 0 ? "Import Warning" : "Import completed";
      const variant = playable === 0 ? "destructive" : undefined;
      toast({ 
        title,
        description: `Imported ${playable} playable cards (${data.cardsImported} fetched)`,
        variant,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
      setSelectedSetForImport(null);
    },
    onError: (error: Error) => {
      toast({ title: "Import failed", description: error.message, variant: "destructive" });
      setSelectedSetForImport(null);
    },
  });

  const [showPurgeConfirm, setShowPurgeConfirm] = useState(false);
  const [purgeTargetSet, setPurgeTargetSet] = useState<GameSet | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteTargetSet, setDeleteTargetSet] = useState<GameSet | null>(null);
  const [scanIntent, setScanIntent] = useState<ScanIntent | null>(() => {
    try { return JSON.parse(sessionStorage.getItem("admin-card-scan-intent") || "null"); } catch { return null; }
  });
  const [scanJob, setScanJob] = useState<ScanJob | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const startingRef = useRef(false);
  const [scanStarting, setScanStarting] = useState(false);
  const scanBusy = !!scanIntent && (!scanJob || scanJob.status === "running" || scanJob.status === "interrupted");
  const rescanningSetId = scanBusy && scanIntent?.kind === "silhouettes" ? scanIntent.setId : null;
  const scanningMismatchesSetId = scanBusy && scanIntent?.kind === "mismatches" ? scanIntent.setId : null;
  const scanTransport: ScanTransport = async (method, url, body) => {
    const response = await apiRequest(method, url, body);
    return response.json();
  };
  const rememberScan = (intent: ScanIntent) => {
    try { sessionStorage.setItem("admin-card-scan-intent", JSON.stringify(intent)); } catch { /* GET recovery remains available in-memory. */ }
    setScanIntent(intent);
  };

  const purgeReimportMutation = useMutation({
    mutationFn: async (setId: string) => {
      const res = await apiRequest("POST", `/api/admin/playable-sets/${setId}/purge-reimport`, {
        page_size: 100,
      });
      return res.json();
    },
    onSuccess: (data) => {
      const playable = data.playableCount ?? data.cardsImported;
      const title = playable === 0 ? "Reimport Warning" : "Purge & Reimport completed";
      const variant = playable === 0 ? "destructive" : undefined;
      toast({ 
        title,
        description: `Imported ${playable} playable cards (${data.cardsImported} fetched, ${data.cardsPurged} purged)`,
        variant,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
      setShowPurgeConfirm(false);
      setPurgeTargetSet(null);
    },
    onError: (error: Error) => {
      toast({ title: "Purge & Reimport failed", description: error.message, variant: "destructive" });
      setShowPurgeConfirm(false);
      setPurgeTargetSet(null);
    },
  });

  const beginScan = async (setId: string, kind: ScanIntent["kind"]) => {
    if (scanBusy || startingRef.current) return;
    startingRef.current = true;
    const intent: ScanIntent = { setId, kind, requestId: crypto.randomUUID() };
    rememberScan(intent); // before POST, so a reload never repeats the mutation
    setScanJob(null); setScanError(null); setScanStarting(true);
    try {
      const job = await startScanOnce(intent, scanTransport);
      rememberScan({ ...intent, jobId: job.id });
      setScanJob(job);
    } catch (error) { setScanError(error instanceof Error ? error.message : "Status unavailable; do not restart this scan."); }
    finally { startingRef.current = false; setScanStarting(false); }
  };
  const resumeScanStatus = async () => {
    if (!scanIntent) return;
    setScanError(null);
    try {
      const job = await readScanStatus(scanIntent, scanTransport);
      if (!scanIntent.jobId) rememberScan({ ...scanIntent, jobId: job.id });
      setScanJob(job);
    } catch (error) { setScanError(error instanceof Error ? error.message : "Status unavailable; do not restart this scan."); }
  };
  useEffect(() => {
    if (!scanIntent || scanStarting || scanError || (scanJob && scanJob.status !== "running")) return;
    let canceled = false;
    const timer = setTimeout(async () => {
      try {
        const job = await readScanStatus(scanIntent, scanTransport);
        if (!canceled) {
          setScanJob(job);
          if (!scanIntent.jobId) rememberScan({ ...scanIntent, jobId: job.id });
          if (job.status !== "running") void queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
        }
      } catch (error) {
        if (!canceled) setScanError(error instanceof Error ? error.message : "Status unavailable; scan may still be running.");
      }
    }, 2000);
    return () => { canceled = true; clearTimeout(timer); };
  }, [scanIntent, scanJob, scanStarting, scanError]);
  const handleRescanSilhouettes = (set: GameSet) => { void beginScan(set.id, "silhouettes"); };
  const handleScanMismatches = (set: GameSet) => { void beginScan(set.id, "mismatches"); };

  const handlePurgeReimport = (set: GameSet) => {
    setPurgeTargetSet(set);
    setShowPurgeConfirm(true);
  };

  const confirmPurgeReimport = () => {
    if (purgeTargetSet) {
      purgeReimportMutation.mutate(purgeTargetSet.id);
    }
  };

  const deleteMutation = useMutation({
    mutationFn: async (payload: {
      id: string;
      setName: string;
      storedCardCount: number;
    }) => {
      await apiRequest("DELETE", `/api/admin/game-sets/${payload.id}`);
      return payload;
    },
    onSuccess: (payload) => {
      toast(
        gameSetDeleteSuccessToast({
          setName: payload.setName,
          storedCardCount: payload.storedCardCount,
        }),
      );
      queryClient.invalidateQueries({ queryKey: ["/api/admin/game-sets"] });
      setShowDeleteConfirm(false);
      setDeleteTargetSet(null);
    },
    onError: (error: Error) => {
      toast({
        ...gameSetDeleteBlockedToast(error),
        variant: "destructive",
      });
    },
  });

  const handleDelete = (set: GameSet) => {
    setDeleteTargetSet(set);
    setShowDeleteConfirm(true);
    // The list is cached until an import finishes. Refresh so the confirm
    // count is the playable_cards rows that FK-block the delete.
    void queryClient.fetchQuery({
      queryKey: ["/api/admin/game-sets"],
      queryFn: loadGameSets,
      staleTime: 0,
    }).then((fresh) => {
      const updated = fresh.find((row) => row.id === set.id);
      if (updated) setDeleteTargetSet(updated);
    }).catch(() => undefined);
  };

  const confirmDelete = () => {
    if (deleteTargetSet) {
      deleteMutation.mutate({
        id: deleteTargetSet.id,
        setName: setDisplayName(deleteTargetSet),
        storedCardCount: deleteTargetSet.cardsImportedCount ?? 0,
      });
    }
  };

  const setDisplayName = (set: GameSet) => `${set.brand} ${set.setName}`.trim();

  const closeDialog = () => {
    setShowDialog(false);
    setEditingSet(null);
    setFormData(defaultFormData);
  };

  const openCreateDialog = () => {
    setFormData(defaultFormData);
    setEditingSet(null);
    setShowDialog(true);
  };

  const openEditDialog = (set: GameSet) => {
    setEditingSet(set);
    setFormData({
      sport: set.sport,
      brand: set.brand,
      year: set.year,
      setName: set.setName,
      cardhedgeSetQuery: set.cardhedgeSetQuery || "",
      cardhedgeCategory: set.cardhedgeCategory || "Baseball",
      isActive: set.isActive,
    });
    setShowDialog(true);
  };

  const handleSubmit = () => {
    if (editingSet) {
      updateMutation.mutate({ id: editingSet.id, data: formData });
    } else {
      createMutation.mutate(formData);
    }
  };

  const handleImport = (set: GameSet) => {
    if (!set.cardhedgeSetQuery) {
      toast({ 
        title: "Cannot import", 
        description: "This set has no Card Hedge query configured", 
        variant: "destructive" 
      });
      return;
    }
    setSelectedSetForImport(set);
  };

  const handleSearch = () => {
    if (!searchQuery.trim()) return;
    searchMutation.mutate({ search: searchQuery, category: searchCategory });
  };

  const openSetLookupDialog = () => {
    setSetLookupQuery(`${formData.year} ${formData.brand}`.trim() || `${formData.sport}`);
    setSetLookupResults([]);
    setShowSetLookupDialog(true);
  };

  const handleSetLookup = () => {
    if (!setLookupQuery.trim()) return;
    setLookupMutation.mutate({ search: setLookupQuery, category: formData.cardhedgeCategory });
  };

  const selectSetFromLookup = (setName: string) => {
    setFormData({ ...formData, cardhedgeSetQuery: setName });
    setShowSetLookupDialog(false);
    toast({ title: "Set selected", description: `"${setName}" has been applied` });
  };

  const getStatusBadge = (set: GameSet) => {
    if (set.cardsImportedCount > 0) {
      return <Badge variant="default" className="bg-green-600">{set.cardsImportedCount} cards</Badge>;
    }
    return <Badge variant="secondary">No cards</Badge>;
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {scanIntent && <div className="rounded border p-4 space-y-2" role="status" data-testid="admin-scan-progress">
        <p>Scan {scanError ? "status unavailable — may still be running" : scanJob?.status ?? "starting"} · {scanIntent.kind} · {scanIntent.setId}</p>
        {scanJob && <p>{scanJob.report.processed}/{scanJob.report.totalCards} processed; {scanJob.report.scanned} images analyzed; {scanJob.report.checked} player names checked; {scanJob.report.silhouettesFound} silhouettes found / {scanJob.report.blocked} blocked; {scanJob.report.mismatches} mismatches found / {scanJob.report.quarantined} quarantined; {scanJob.report.verified} verified; {scanJob.report.skipped} skipped or writes not applied; {scanJob.report.errors} errors.</p>}
        {(scanJob?.report.errors || scanJob?.report.skipped) ? <p>Coverage has unresolved items. Zero findings is not a clean bill of health.</p> : null}
        {scanJob && <details><summary>Findings and unresolved cards</summary>
          <div className="max-h-64 overflow-auto text-sm">
            {scanJob.report.findings.map(f => <p key={f.cardId}>{f.cardId}: stored {f.storedPlayer} / provider {f.apiPlayer}</p>)}
            {scanJob.report.issues.map((issue, i) => <p key={`${issue.cardId}-${i}`}>{issue.cardId}: {issue.stage}</p>)}
          </div>
        </details>}
        {(scanError || scanJob?.error) && <p className="text-destructive">{scanError || scanJob?.error}</p>}
        <Button variant="outline" onClick={() => void resumeScanStatus()} disabled={scanStarting}>Refresh status (read only)</Button>
      </div>}
      <AdminSetRelease />
      <AdminHeldMaskReview />
      {lifecycleSetId && <AdminSetLifecycle key={lifecycleSetId} setId={lifecycleSetId} onClose={() => setLifecycleSetId(null)} />}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold" data-testid="text-page-title">Playable Sets</h1>
          <p className="text-muted-foreground">Manage card sets for gameplay from Card Hedge</p>
        </div>
        <div className="flex gap-2">
          <Button 
            variant="outline" 
            onClick={() => setShowSearchDialog(true)}
            data-testid="button-search-cardhedge"
          >
            <Search className="h-4 w-4 mr-2" />
            Search Card Hedge
          </Button>
          <Button onClick={openCreateDialog} data-testid="button-create-set">
            <Plus className="h-4 w-4 mr-2" />
            Create Set
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5" />
            Game Sets
          </CardTitle>
          <CardDescription>
            Configure sets with Card Hedge queries and import cards for gameplay
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Set</TableHead>
                <TableHead>Sport</TableHead>
                <TableHead>Year</TableHead>
                <TableHead>Card Hedge Query</TableHead>
                <TableHead>Cards</TableHead>
                <TableHead>Last Import</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {gameSets?.map((set) => (
                <TableRow key={set.id} data-testid={`row-set-${set.id}`}>
                  <TableCell className="font-medium">
                    {set.brand} {set.setName}
                  </TableCell>
                  <TableCell className="capitalize">{set.sport}</TableCell>
                  <TableCell>{set.year}</TableCell>
                  <TableCell className="max-w-[200px] truncate text-muted-foreground">
                    {set.cardhedgeSetQuery || <span className="text-yellow-600">Not configured</span>}
                  </TableCell>
                  <TableCell>{getStatusBadge(set)}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {lastImportLabel(set)}
                  </TableCell>
                  <TableCell>
                    {set.holdReason && <Badge variant="destructive" className="mb-1">{set.holdReason === "no_mask_profile" ? "Mask profile required" : "Awaiting design clearance"}</Badge>}
                    {set.isActive 
                      ? <Badge variant="outline" className="text-green-600 border-green-600">Active</Badge>
                      : <Badge variant="outline" className="text-gray-500">Inactive</Badge>
                    }
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" onClick={() => setLifecycleSetId(set.id)} data-testid={`button-release-${set.id}`}>Review &amp; release</Button>
                      <Button 
                        variant="ghost" 
                        size="icon"
                        onClick={() => openEditDialog(set)}
                        data-testid={`button-edit-${set.id}`}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button 
                        variant="ghost" 
                        size="icon"
                        onClick={() => handleImport(set)}
                        disabled={importMutation.isPending && selectedSetForImport?.id === set.id}
                        data-testid={`button-import-${set.id}`}
                        title="Import cards"
                      >
                        {importMutation.isPending && selectedSetForImport?.id === set.id 
                          ? <Loader2 className="h-4 w-4 animate-spin" />
                          : <Download className="h-4 w-4" />
                        }
                      </Button>
                      {set.cardhedgeSetQuery && (
                        <Button 
                          variant="ghost" 
                          size="icon"
                          onClick={() => handlePurgeReimport(set)}
                          disabled={purgeReimportMutation.isPending && purgeTargetSet?.id === set.id}
                          data-testid={`button-purge-reimport-${set.id}`}
                          title="Purge & Re-import (clean slate)"
                        >
                          {purgeReimportMutation.isPending && purgeTargetSet?.id === set.id 
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <RefreshCw className="h-4 w-4" />
                          }
                        </Button>
                      )}
                      {set.cardsImportedCount > 0 && (
                        <Button 
                          variant="ghost" 
                          size="icon"
                          onClick={() => handleRescanSilhouettes(set)}
                          disabled={scanBusy || scanStarting}
                          data-testid={`button-rescan-silhouettes-${set.id}`}
                          title="Rescan for silhouette placeholders"
                        >
                          {rescanningSetId === set.id 
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <ScanSearch className="h-4 w-4" />
                          }
                        </Button>
                      )}
                      {set.cardsImportedCount > 0 && (
                        <Button 
                          variant="ghost" 
                          size="icon"
                          onClick={() => handleScanMismatches(set)}
                          disabled={scanBusy || scanStarting}
                          data-testid={`button-scan-mismatches-${set.id}`}
                          title="Scan for player/image mismatches"
                        >
                          {scanningMismatchesSetId === set.id 
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <UserX className="h-4 w-4" />
                          }
                        </Button>
                      )}
                      <Button 
                        variant="ghost" 
                        size="icon"
                        onClick={() => handleDelete(set)}
                        disabled={deleteMutation.isPending && deleteTargetSet?.id === set.id}
                        data-testid={`button-delete-${set.id}`}
                        title="Delete set permanently"
                      >
                        {deleteMutation.isPending && deleteTargetSet?.id === set.id 
                          ? <Loader2 className="h-4 w-4 animate-spin text-destructive" />
                          : <Trash2 className="h-4 w-4 text-destructive" />
                        }
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {(!gameSets || gameSets.length === 0) && (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                    No game sets configured. Create one to get started.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingSet ? "Edit Set" : "Create Set"}</DialogTitle>
            <DialogDescription>
              {editingSet 
                ? "Update the playable set configuration"
                : "Create a new playable set for Card Hedge import"
              }
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="sport">Sport</Label>
                <Select 
                  value={formData.sport} 
                  onValueChange={(v) => {
                    const capitalizedCategory = v.charAt(0).toUpperCase() + v.slice(1);
                    setFormData({ ...formData, sport: v, cardhedgeCategory: capitalizedCategory });
                  }}
                >
                  <SelectTrigger data-testid="select-sport">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sports.map((s) => (
                      <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="year">Year</Label>
                <Input 
                  id="year"
                  type="number" 
                  value={formData.year}
                  onChange={(e) => setFormData({ ...formData, year: parseInt(e.target.value) || 0 })}
                  data-testid="input-year"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="brand">Brand</Label>
              <Input 
                id="brand"
                value={formData.brand}
                onChange={(e) => setFormData({ ...formData, brand: e.target.value })}
                placeholder="Topps, Upper Deck, Panini..."
                data-testid="input-brand"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="setName">Set Name</Label>
              <Input 
                id="setName"
                value={formData.setName}
                onChange={(e) => setFormData({ ...formData, setName: e.target.value })}
                placeholder="1987 Topps Baseball"
                data-testid="input-set-name"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="cardhedgeSetQuery">Card Hedge Set Query</Label>
              <div className="flex gap-2">
                <Input 
                  id="cardhedgeSetQuery"
                  value={formData.cardhedgeSetQuery}
                  onChange={(e) => setFormData({ ...formData, cardhedgeSetQuery: e.target.value })}
                  placeholder="Exact set name for Card Hedge API"
                  data-testid="input-cardhedge-query"
                  className="flex-1"
                />
                <Button 
                  type="button" 
                  variant="outline" 
                  onClick={openSetLookupDialog}
                  data-testid="button-lookup-set"
                >
                  <Search className="h-4 w-4" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Lookup suggests names from a general-search sample. Verify the exact source below before importing.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="cardhedgeCategory">Card Hedge Category</Label>
              <Select 
                value={formData.cardhedgeCategory} 
                onValueChange={(v) => setFormData({ ...formData, cardhedgeCategory: v })}
              >
                <SelectTrigger data-testid="select-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <AdminImportPreflight key={`${formData.cardhedgeSetQuery}|${formData.cardhedgeCategory}`} query={formData.cardhedgeSetQuery || formData.setName} category={formData.cardhedgeCategory} />

            <div className="flex items-center gap-2">
              <Switch 
                id="isActive"
                checked={formData.isActive}
                onCheckedChange={(checked) => setFormData({ ...formData, isActive: checked })}
                data-testid="switch-is-active"
              />
              <Label htmlFor="isActive">Active</Label>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button 
              onClick={handleSubmit}
              disabled={createMutation.isPending || updateMutation.isPending}
              data-testid="button-submit-set"
            >
              {(createMutation.isPending || updateMutation.isPending) && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              {editingSet ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedSetForImport} onOpenChange={open=>{if(!open&&!importMutation.isPending)setSelectedSetForImport(null);}}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Check before importing {selectedSetForImport?.setName}</DialogTitle><DialogDescription>Preview the exact source and its provider-reported scope before importing all pages. Nothing is published by this check.</DialogDescription></DialogHeader>
          {selectedSetForImport&&<AdminImportPreflight key={selectedSetForImport.id} query={selectedSetForImport.cardhedgeSetQuery||''} category={selectedSetForImport.cardhedgeCategory||''} importing={importMutation.isPending} onImport={()=>importMutation.mutate(selectedSetForImport.id)} />}
          <DialogFooter><Button variant="outline" disabled={importMutation.isPending} onClick={()=>setSelectedSetForImport(null)}>Cancel</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showSearchDialog} onOpenChange={setShowSearchDialog}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Search Card Hedge</DialogTitle>
            <DialogDescription>
              Find cards and set names from the Card Hedge API
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex gap-2">
              <div className="flex-1">
                <Input 
                  placeholder="Search for cards, players, or sets..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                  data-testid="input-search-query"
                />
              </div>
              <Select value={searchCategory} onValueChange={setSearchCategory}>
                <SelectTrigger className="w-[150px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button 
                onClick={handleSearch}
                disabled={searchMutation.isPending}
                data-testid="button-search"
              >
                {searchMutation.isPending 
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <Search className="h-4 w-4" />
                }
              </Button>
            </div>

            {searchMutation.data && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Showing {searchMutation.data.cards?.length || 0} general-search sample cards; this is not an exact-set import count
                </p>
                <div className="border rounded-md divide-y max-h-[400px] overflow-y-auto">
                  {searchMutation.data.cards?.map((card, i) => (
                    <div key={card.card_id || i} className="p-3 flex gap-3">
                      {card.image && (
                        <img 
                          src={card.image.startsWith("//") ? `https:${card.image}` : card.image}
                          alt={card.description}
                          className="w-16 h-20 object-cover rounded"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{card.description}</p>
                        <p className="text-sm text-muted-foreground">{card.player}</p>
                        <p className="text-xs text-muted-foreground">Set: {card.set}</p>
                        <p className="text-xs text-muted-foreground">#{card.number}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showSetLookupDialog} onOpenChange={setShowSetLookupDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Find Card Hedge Set Name</DialogTitle>
            <DialogDescription>
              Search for sets to find the exact name for the Card Hedge API
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="text-sm text-muted-foreground">
              Searching in: <Badge variant="secondary" data-testid="badge-lookup-category">{formData.cardhedgeCategory}</Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              <Input 
                placeholder="Search by year, brand, or set name..."
                value={setLookupQuery}
                onChange={(e) => setSetLookupQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSetLookup()}
                data-testid="input-set-lookup-query"
                className="flex-1 min-w-[200px]"
              />
              <Button 
                onClick={handleSetLookup}
                disabled={setLookupMutation.isPending}
                data-testid="button-set-lookup-search"
              >
                {setLookupMutation.isPending 
                  ? <Loader2 className="h-4 w-4 animate-spin" />
                  : <Search className="h-4 w-4" />
                }
              </Button>
            </div>

            {setLookupResults.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Found {setLookupResults.length} set name{setLookupResults.length !== 1 ? "s" : ""}. Click to select:
                </p>
                <div className="border rounded-md p-2 space-y-1 max-h-[300px] overflow-y-auto">
                  {setLookupResults.map((result, i) => (
                    <Button
                      key={`${result.setName}-${i}`}
                      type="button"
                      variant="ghost"
                      className="w-full justify-between gap-2"
                      onClick={() => selectSetFromLookup(result.setName)}
                      data-testid={`button-select-set-${i}`}
                    >
                      <span className="font-medium truncate">{result.setName}</span>
                      <Badge variant="secondary" className="shrink-0">
                        {result.cardCount} sampled card{result.cardCount !== 1 ? "s" : ""}
                      </Badge>
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {setLookupMutation.isSuccess && setLookupResults.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">
                No sets found. Try a different search term.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button 
              variant="outline" 
              onClick={() => setShowSetLookupDialog(false)}
              data-testid="button-cancel-lookup"
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={showDeleteConfirm}
        onOpenChange={(open) => {
          if (deleteMutation.isPending) return;
          setShowDeleteConfirm(open);
          if (!open) setDeleteTargetSet(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Game Set</DialogTitle>
            <DialogDescription>
              {gameSetDeleteConfirmBody(
                deleteTargetSet ? setDisplayName(deleteTargetSet) : "this set",
                deleteTargetSet?.cardsImportedCount ?? 0,
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="py-4 space-y-2">
            <p className="text-sm font-medium">This action will:</p>
            <ul className="text-sm text-muted-foreground list-disc pl-5 space-y-1">
              <li>Remove the game set from the admin table and public play</li>
              <li>Delete imported playable cards and related import records</li>
              <li>Cannot be reversed — inactive/deactivate is not enough</li>
            </ul>
          </div>

          <DialogFooter>
            <Button 
              variant="outline" 
              onClick={() => {
                setShowDeleteConfirm(false);
                setDeleteTargetSet(null);
              }}
              disabled={deleteMutation.isPending}
              data-testid="button-cancel-delete"
            >
              Cancel
            </Button>
            <Button 
              variant="destructive"
              onClick={confirmDelete}
              disabled={deleteMutation.isPending || !deleteTargetSet}
              data-testid="button-confirm-delete"
            >
              {deleteMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              Delete permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPurgeConfirm} onOpenChange={setShowPurgeConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Purge & Re-import Cards</DialogTitle>
            <DialogDescription>
              This will delete all {purgeTargetSet?.cardsImportedCount || 0} existing cards 
              from "{purgeTargetSet?.setName}" and re-import fresh cards from Card Hedge with improved sport filtering.
            </DialogDescription>
          </DialogHeader>
          
          <div className="py-4 space-y-2">
            <p className="text-sm font-medium">This action will:</p>
            <ul className="text-sm text-muted-foreground list-disc pl-5 space-y-1">
              <li>Delete all currently imported cards from this set</li>
              <li>Fetch fresh data from Card Hedge API</li>
              <li>Skip cards that don't match the sport category</li>
              <li>Re-import only cards with correct sport classification</li>
            </ul>
          </div>

          <DialogFooter>
            <Button 
              variant="outline" 
              onClick={() => setShowPurgeConfirm(false)}
              disabled={purgeReimportMutation.isPending}
              data-testid="button-cancel-purge"
            >
              Cancel
            </Button>
            <Button 
              variant="destructive"
              onClick={confirmPurgeReimport}
              disabled={purgeReimportMutation.isPending}
              data-testid="button-confirm-purge"
            >
              {purgeReimportMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              Purge & Re-import
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
                }
