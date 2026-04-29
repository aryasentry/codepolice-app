"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import { ingestLiveCodingEvents, fetchLiveCodingEvents } from "@/lib/api";
import type { LiveCodingEventOut } from "@/lib/api";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  Activity,
  RefreshCw,
  FileCode,
  Target,
  TrendingUp,
  Clock,
  AlertCircle,
  Loader2,
  User,
  CheckCircle2,
  XCircle,
  Minus,
  Zap,
  Eye,
  Search,
  Cpu,
  Database,
  Wifi,
  WifiOff,
  Send,
  X,
  Settings,
  GitBranch,
  Play,
} from "lucide-react";

// ─── CodePolice server types ────────────────────────────────

/** Raw shape from GET /descriptions/progress */
interface CPProgress {
  person?: string | null;
  github_user?: string | null;
  workspace?: { id?: string; path?: string; name?: string; github_user?: string | null };
  workspace_id?: string;
  workspace_path?: string;
  workspace_name?: string;
  active_task?: {
    id?: string; key?: string | null; task_key?: string | null;
    description?: string | null; assigned_to?: string | null;
    original_assigned_at?: string | null; is_active?: boolean;
  } | null;
  total_changes?: number;
  change_count?: number;
  latest_score?: number | null;
  avg_score?: number | null;
  latest_state?: string | null;
  latest_alignment?: {
    score?: number | null; state?: string | null;
    files_changed?: number | null; computed_at?: string | null;
  } | null;
  latest_activity_at?: string | null;
}

/** Raw shape from GET /descriptions/retrieval */
interface CPRetrievalItem {
  id?: string;
  file_path?: string | null;
  summary?: string | null;
  description?: string | null;
  classification?: string | null;
  on_task_score?: number | null;
  created_at?: string | null;
  github_user?: string | null;
  task_key?: string | null;
}

interface CPRetrieval {
  context?: { workspace_path?: string; github_user?: string | null };
  workspace?: { id?: string; path?: string; name?: string; github_user?: string | null };
  recent_descriptions?: CPRetrievalItem[];
  recent_chunks?: CPRetrievalItem[];
  items?: CPRetrievalItem[];
}

/** Raw shape from GET /descriptions/alignment */
interface CPAlignment {
  id?: string;
  state?: string | null;
  score?: number | null;
  files_changed?: number | null;
  computed_at?: string | null;
  github_user?: string | null;
  workspace_id?: string;
}

/** CodePolice /health response */
interface CPHealth {
  status?: string;
  model?: string | null;
  faiss_total?: number;
  faiss_connected?: boolean;
  [key: string]: unknown;
}

/** CodePolice /search response */
interface CPSearchResult {
  score?: number | null;
  file_path?: string | null;
  summary?: string | null;
  description?: string | null;
  classification?: string | null;
  on_task_score?: number | null;
  metadata?: Record<string, unknown>;
}
interface CPSearchResponse {
  query?: string;
  results?: CPSearchResult[];
  total?: number;
}

// ─── Internal UI types (mapped from CodePolice) ─────────────

interface LiveSnapshot {
  workspace: { id: string; path: string; name: string | null; github_user: string | null };
  active_task: { id: string; task_key: string | null; description: string | null } | null;
  latest_alignment: { score: number | null; state: string | null; files_changed: number | null; computed_at: string | null } | null;
  recent_descriptions: {
    id: string; file_path: string | null; summary: string | null; description: string | null;
    classification: string | null; on_task_score: number | null; created_at: string | null;
  }[];
  score_history: { id: string; score: number | null; state: string | null; computed_at: string | null }[];
}

// ─── Config ────────────────────────────────────────────────

const CLASSIFICATION_CONFIG: Record<string, { label: string; color: string; bg: string; border: string }> = {
  feature:  { label: "Feature",  color: "text-emerald-700", bg: "bg-emerald-50",  border: "border-emerald-200" },
  bugfix:   { label: "Bugfix",   color: "text-red-700",     bg: "bg-red-50",      border: "border-red-200" },

  refactor: { label: "Refactor", color: "text-blue-700",    bg: "bg-blue-50",     border: "border-blue-200" },
  test:     { label: "Test",     color: "text-violet-700",  bg: "bg-violet-50",   border: "border-violet-200" },
  docs:     { label: "Docs",     color: "text-amber-700",   bg: "bg-amber-50",    border: "border-amber-200" },
  chore:    { label: "Chore",    color: "text-gray-600",    bg: "bg-gray-50",     border: "border-gray-200" },
  style:    { label: "Style",    color: "text-pink-700",    bg: "bg-pink-50",     border: "border-pink-200" },
  perf:     { label: "Perf",     color: "text-orange-700",  bg: "bg-orange-50",   border: "border-orange-200" },
  security: { label: "Security", color: "text-red-800",     bg: "bg-red-100",     border: "border-red-300" },
  unknown:  { label: "Unknown",  color: "text-gray-500",    bg: "bg-gray-50",     border: "border-gray-200" },
};

const STATE_CONFIG: Record<string, { label: string; color: string; bg: string; icon: React.ElementType }> = {
  aligned:     { label: "Aligned",    color: "text-emerald-700", bg: "bg-emerald-50",  icon: CheckCircle2 },
  "mild-drift":{ label: "Mild Drift", color: "text-amber-700",   bg: "bg-amber-50",    icon: Minus },
  drift:       { label: "Drifting",   color: "text-red-700",     bg: "bg-red-50",      icon: XCircle },
  idle:        { label: "Idle",       color: "text-gray-500",    bg: "bg-gray-50",     icon: Clock },
  paused:      { label: "Paused",     color: "text-blue-600",    bg: "bg-blue-50",     icon: Clock },
  "no-task":   { label: "No Task",    color: "text-gray-400",    bg: "bg-gray-50",     icon: AlertCircle },
};

function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function scoreColor(score: number | null | undefined): string {
  if (score == null) return "text-gray-400";
  if (score >= 0.8) return "text-emerald-600";
  if (score >= 0.5) return "text-amber-600";
  return "text-red-600";
}

function scoreRingColor(score: number | null | undefined): string {
  if (score == null) return "stroke-gray-200";
  if (score >= 0.8) return "stroke-emerald-500";
  if (score >= 0.5) return "stroke-amber-500";
  return "stroke-red-500";
}

/** If the path looks like a file (last segment has a recognised extension), return the parent directory. */
function normalizeWorkspacePath(raw: string): string {
  const p = raw.trim().replace(/\\/g, "/");
  const lastSeg = p.split("/").pop() ?? "";
  // Heuristic: last segment has a dot followed by 2–6 word chars → treat as file
  if (/\.[a-zA-Z0-9]{1,6}$/.test(lastSeg)) {
    return p.slice(0, p.lastIndexOf("/")) || p;
  }
  return p;
}

/** Normalize a CodePolice base URL — strip trailing slash, add protocol if missing */
function normalizeUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return "http://localhost:3141";
  if (!u.startsWith("http")) u = `http://${u}`;
  return u.replace(/\/+$/, "");
}

// ─── Score Ring SVG ────────────────────────────────────────

function ScoreRing({ score, size = 64 }: { score: number | null | undefined; size?: number }) {
  const radius = (size - 8) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = score ?? 0;
  const offset = circumference - pct * circumference;

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={4} className="stroke-gray-100" />
        <circle
          cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={4}
          strokeDasharray={circumference} strokeDashoffset={offset}
          strokeLinecap="round"
          className={`transition-all duration-500 ${scoreRingColor(score)}`}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className={`text-sm font-bold ${scoreColor(score)}`}>
          {score != null ? `${Math.round(score * 100)}%` : "—"}
        </span>
      </div>
    </div>
  );
}

// ─── Mapping helper ─────────────────────────────────────────

function progressToSnapshot(p: CPProgress, retrievalItems: CPRetrievalItem[], history: CPAlignment[]): LiveSnapshot {
  const ws = p.workspace ?? {};
  const wid = ws.id ?? p.workspace_id ?? Math.random().toString(36).slice(2);
  const wpath = ws.path ?? p.workspace_path ?? "";
  const wname = ws.name ?? p.workspace_name ?? null;
  const wuser = ws.github_user ?? p.github_user ?? p.person ?? null;

  const at = p.active_task;
  const active_task = at
    ? { id: at.id ?? "", task_key: at.task_key ?? at.key ?? null, description: at.description ?? null }
    : null;

  const la = p.latest_alignment;
  const latest_alignment = la
    ? { score: la.score ?? null, state: la.state ?? p.latest_state ?? null, files_changed: la.files_changed ?? null, computed_at: la.computed_at ?? null }
    : p.latest_score != null
      ? { score: p.latest_score, state: p.latest_state ?? null, files_changed: null, computed_at: p.latest_activity_at ?? null }
      : null;

  const workspaceItems = wuser
    ? retrievalItems.filter((i) => !i.github_user || i.github_user === wuser)
    : retrievalItems;

  const workspaceHistory = history
    .filter((h) => !wid || !h.workspace_id || h.workspace_id === wid)
    .slice(0, 60)
    .map((h, idx) => ({ id: h.id ?? String(idx), score: h.score ?? null, state: h.state ?? null, computed_at: h.computed_at ?? null }));

  return {
    workspace: { id: wid, path: wpath, name: wname, github_user: wuser },
    active_task,
    latest_alignment,
    recent_descriptions: workspaceItems.slice(0, 10).map((i, idx) => ({
      id: i.id ?? String(idx),
      file_path: i.file_path ?? null,
      summary: i.summary ?? null,
      description: i.description ?? null,
      classification: i.classification ?? null,
      on_task_score: i.on_task_score ?? null,
      created_at: i.created_at ?? null,
    })),
    score_history: workspaceHistory,
  };
}

// ─── Constants ──────────────────────────────────────────────

const LS_CP_URL = "codepolice_server_url";
const LS_CP_PATH_PREFIX = "codepolice_workspace_path_";
const DEFAULT_CP_URL = "http://localhost:3141";

// ─── Main Page ─────────────────────────────────────────────

export default function LiveCodingPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  getProject(projectId); // keep project context warm
  const { token } = useAuth();
  const tokenRef = useRef<string | null>(null);
  useEffect(() => { tokenRef.current = token; }, [token]);

  // ── Config state ──
  const [cpUrl, setCpUrl] = useState<string>(DEFAULT_CP_URL);
  const [workspacePath, setWorkspacePath] = useState<string>("");
  const [configOpen, setConfigOpen] = useState(false);
  const [cpUrlDraft, setCpUrlDraft] = useState<string>(DEFAULT_CP_URL);
  const [wpDraft, setWpDraft] = useState<string>("");

  const [snapshots, setSnapshots] = useState<LiveSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  // ── Health, search, flush ──
  const [health, setHealth] = useState<CPHealth | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CPSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [knownWorkspacePaths, setKnownWorkspacePaths] = useState<string[]>([]);
  const [dbEvents, setDbEvents] = useState<LiveCodingEventOut[]>([]);

  // ── Load settings from localStorage ──
  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedUrl = localStorage.getItem(LS_CP_URL) ?? DEFAULT_CP_URL;
    const savedPath = localStorage.getItem(`${LS_CP_PATH_PREFIX}${projectId}`) ?? "";
    setCpUrl(savedUrl);
    setCpUrlDraft(savedUrl);
    setWorkspacePath(savedPath);
    setWpDraft(savedPath);
  }, [projectId]);

  // ── CodePolice fetch ──
  const cpFetch = useCallback(async <T = unknown>(path: string, opts?: RequestInit): Promise<T> => {
    const base = normalizeUrl(cpUrl);
    const res = await fetch(`${base}${path}`, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts?.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`CodePolice ${path} → HTTP ${res.status}`);
    return res.json() as Promise<T>;
  }, [cpUrl]);

  // ── Fetch all live data ──
  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const wpParam = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}` : "";
      const retParam = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}&limit=50` : "?limit=50";
      const alnParam = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}&limit=100` : "?limit=100";

      const [progressRaw, retrievalRaw, alignmentRaw] = await Promise.all([
        cpFetch<CPProgress | CPProgress[]>(`/descriptions/progress${wpParam}`).catch(() => null),
        cpFetch<CPRetrieval | CPRetrieval[]>(`/descriptions/retrieval${retParam}`).catch(() => null),
        cpFetch<CPAlignment[]>(`/descriptions/alignment${alnParam}`).catch(() => []),
      ]);

      const progressList: CPProgress[] = !progressRaw
        ? []
        : Array.isArray(progressRaw) ? progressRaw : [progressRaw];

      const rawRetrieval = !retrievalRaw ? [] : Array.isArray(retrievalRaw) ? retrievalRaw : [retrievalRaw];

      // Detect whether an element is a direct item or a wrapper object
      const isDirectItem = (obj: unknown): obj is CPRetrievalItem => {
        if (!obj || typeof obj !== "object") return false;
        const o = obj as Record<string, unknown>;
        return "file_path" in o || "summary" in o || "description" in o;
      };

      const allRetrievalItems: CPRetrievalItem[] = (rawRetrieval as (CPRetrieval | CPRetrievalItem)[])
        .flatMap((r): CPRetrievalItem[] => {
          // If the element itself is a retrieval item (server returned a flat array), use it directly
          if (isDirectItem(r)) return [r as CPRetrievalItem];
          // Otherwise treat it as a wrapper and pull from known array fields
          const w = r as CPRetrieval;
          // Also handle { data: [...] } shape
          const extra = (w as unknown as Record<string, unknown>)["data"];
          const dataItems: CPRetrievalItem[] = Array.isArray(extra) ? (extra as CPRetrievalItem[]) : [];
          return [...(w.recent_descriptions ?? []), ...(w.recent_chunks ?? []), ...(w.items ?? []), ...dataItems];
        })
        .sort((a, b) => {
          const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
          const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
          return tb - ta;
        });

      const alignList: CPAlignment[] = Array.isArray(alignmentRaw) ? alignmentRaw : [];

      // ── Fallback: if retrieval is empty (even when progress found the workspace), fetch unfiltered ──
      let effectiveItems = allRetrievalItems;
      let effectiveProgress = progressList;
      let effectiveAlign = alignList;
      if (workspacePath && allRetrievalItems.length === 0) {
        const [pfRaw, rfRaw, afRaw] = await Promise.all([
          cpFetch<CPProgress | CPProgress[]>("/descriptions/progress?limit=20").catch(() => null),
          cpFetch<CPRetrieval | CPRetrieval[]>("/descriptions/retrieval?limit=50").catch(() => null),
          cpFetch<CPAlignment[]>("/descriptions/alignment?limit=100").catch(() => []),
        ]);

        const pfList: CPProgress[] = !pfRaw ? [] : Array.isArray(pfRaw) ? pfRaw : [pfRaw];
        const rfRaw2 = !rfRaw ? [] : Array.isArray(rfRaw) ? rfRaw : [rfRaw];
        const rfItems: CPRetrievalItem[] = (rfRaw2 as (CPRetrieval | CPRetrievalItem)[])
          .flatMap((r): CPRetrievalItem[] => {
            if (isDirectItem(r)) return [r as CPRetrievalItem];
            const w = r as CPRetrieval;
            const extra = (w as unknown as Record<string, unknown>)["data"];
            const dataItems: CPRetrievalItem[] = Array.isArray(extra) ? (extra as CPRetrievalItem[]) : [];
            return [...(w.recent_descriptions ?? []), ...(w.recent_chunks ?? []), ...(w.items ?? []), ...dataItems];
          });

        // Collect all unique workspace paths from unfiltered data
        const paths = new Set<string>();
        for (const p of pfList) {
          const wp = p.workspace?.path ?? p.workspace_path;
          if (wp) paths.add(wp);
        }
        for (const item of rfItems) {
          // items don't usually carry workspace path directly, skip
        }
        const afList: CPAlignment[] = Array.isArray(afRaw) ? afRaw : [];
        setKnownWorkspacePaths([...paths]);

        // Keep filtered progress/align if they had data; only replace the empty items list
        if (progressList.length === 0) effectiveProgress = pfList;
        if (alignList.length === 0) effectiveAlign = afList;

        // Filter unfiltered items to the configured workspace's github_user when known
        const knownUser = effectiveProgress[0]?.github_user ?? effectiveProgress[0]?.workspace?.github_user ?? null;
        const filteredFallbackItems = knownUser
          ? rfItems.filter((i) => !i.github_user || i.github_user === knownUser)
          : rfItems;

        effectiveItems = filteredFallbackItems.sort((a, b) => {
          const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
          const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
          return tb - ta;
        });
      } else {
        // When we DID get results, update known paths from current data
        const paths = new Set<string>();
        for (const p of progressList) {
          const wp = p.workspace?.path ?? p.workspace_path;
          if (wp) paths.add(wp);
        }
        if (paths.size > 0) setKnownWorkspacePaths([...paths]);
      }

      // Synthesise a workspace entry from retrieval if progress is empty
      if (effectiveProgress.length === 0 && effectiveItems.length > 0) {
        effectiveProgress.push({
          github_user: effectiveItems[0]?.github_user ?? null,
          workspace_path: workspacePath || "default",
          latest_state: effectiveAlign[effectiveAlign.length - 1]?.state ?? null,
          latest_score: effectiveAlign[effectiveAlign.length - 1]?.score ?? null,
        });
      }

      setSnapshots(effectiveProgress.map((p) => progressToSnapshot(p, effectiveItems, effectiveAlign)));
      setLastRefreshed(new Date());

      // ── Persist to DB then reload full history ──
      const jwt = tokenRef.current;
      if (jwt) {
        if (effectiveItems.length > 0) {
          // Await ingest so the rows exist before we SELECT them back
          const payload = effectiveItems.map((i) => ({
            cp_id: i.id ?? null,
            file_path: i.file_path ?? null,
            summary: i.summary ?? null,
            description: i.description ?? null,
            classification: i.classification ?? null,
            on_task_score: i.on_task_score ?? null,
            task_key: i.task_key ?? null,
            github_user: i.github_user ?? null,
            workspace_path: workspacePath || null,
            cp_created_at: i.created_at ?? null,
          }));
          await ingestLiveCodingEvents(projectId, payload, jwt).catch(() => {});
        }
        // Always reload DB history after every fetch cycle
        fetchLiveCodingEvents(projectId, jwt, 200)
          .then((r) => setDbEvents(r.events))
          .catch(() => {});
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to connect to CodePolice server");
    } finally {
      setLoading(false);
    }
  }, [cpFetch, workspacePath]);

  // ── Fetch health ──
  const fetchHealth = useCallback(async () => {
    try {
      const data = await cpFetch<CPHealth>("/health");
      setHealth(data);
    } catch {
      setHealth({ status: "offline" });
    }
  }, [cpFetch]);

  // ── Semantic search ──
  const handleSearch = useCallback(async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const data = await cpFetch<CPSearchResponse>("/search", {
        method: "POST",
        body: JSON.stringify({ query: searchQuery.trim(), topK: 15 }),
      });
      setSearchResults(data);
    } catch {
      setSearchResults({ query: searchQuery, results: [], total: 0 });
    } finally {
      setSearching(false);
    }
  }, [cpFetch, searchQuery]);

  // ── Flush ──
  const handleFlush = useCallback(async () => {
    setFlushing(true);
    try {
      await cpFetch("/flush", { method: "POST" });
      await fetchAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Flush failed");
    } finally {
      setFlushing(false);
    }
  }, [cpFetch, fetchAll]);

  // ── Config save ──
  const saveConfig = useCallback(() => {
    const url = normalizeUrl(cpUrlDraft);
    const wp = normalizeWorkspacePath(wpDraft);
    setCpUrl(url);
    setWorkspacePath(wp);
    setWpDraft(wp);  // reflect normalised value back into draft
    localStorage.setItem(LS_CP_URL, url);
    localStorage.setItem(`${LS_CP_PATH_PREFIX}${projectId}`, wp);
    setConfigOpen(false);
  }, [cpUrlDraft, wpDraft, projectId]);

  // ── Initial load ──
  const hasFetchedRef = useRef(false);
  useEffect(() => {
    if (!cpUrl || hasFetchedRef.current) return;
    hasFetchedRef.current = true;
    fetchAll();
    fetchHealth();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cpUrl]);

  // Load DB history as soon as the token is available (independent of CodePolice)
  useEffect(() => {
    if (!token || !projectId) return;
    fetchLiveCodingEvents(projectId, token, 200)
      .then((r) => setDbEvents(r.events))
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, projectId]);

  // Re-fetch when settings change after initial load
  useEffect(() => {
    if (!hasFetchedRef.current) return;
    fetchAll();
    fetchHealth();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cpUrl, workspacePath]);

  // ── Auto-refresh every 5s ──
  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => { fetchAll(); fetchHealth(); }, 5000);
    return () => clearInterval(id);
  }, [autoRefresh, fetchAll, fetchHealth]);

  // ── Derived ──
  const allDescriptions = snapshots
    .flatMap((s) => s.recent_descriptions.map((d) => ({
      ...d, github_user: s.workspace.github_user, workspace_name: s.workspace.name,
    })))
    .sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tb - ta;
    });

  // Merge live CodePolice items with persisted DB history, deduplicated by cp_id
  const liveIds = new Set(allDescriptions.map((d) => d.id).filter(Boolean));
  const dbOnlyEvents = dbEvents.filter((e) => !e.cp_id || !liveIds.has(e.cp_id));
  type FeedItem = {
    id: string; file_path: string | null; summary: string | null; description: string | null;
    classification: string | null; on_task_score: number | null; created_at: string | null;
    github_user: string | null; workspace_name: string | null | undefined; source: "live" | "db";
  };
  const mergedFeed: FeedItem[] = [
    ...allDescriptions.map((d) => ({ ...d, source: "live" as const })),
    ...dbOnlyEvents.map((e) => ({
      id: e.id, file_path: e.file_path ?? null, summary: e.summary ?? null,
      description: e.description ?? null, classification: e.classification ?? null,
      on_task_score: e.on_task_score ?? null,
      created_at: e.cp_created_at ?? e.ingested_at ?? null,
      github_user: e.github_user ?? null, workspace_name: null, source: "db" as const,
    })),
  ].sort((a, b) => {
    const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
    return tb - ta;
  });

  const allHistory = snapshots
    .flatMap((s) => s.score_history.map((h) => ({ ...h, github_user: s.workspace.github_user })))
    .sort((a, b) => {
      const ta = a.computed_at ? new Date(a.computed_at).getTime() : 0;
      const tb = b.computed_at ? new Date(b.computed_at).getTime() : 0;
      return ta - tb;
    });

  const classBreakdown: Record<string, number> = {};
  for (const d of mergedFeed) {
    const cls = d.classification || "unknown";
    classBreakdown[cls] = (classBreakdown[cls] || 0) + 1;
  }

  const isOnline = health?.status === "ok" || health?.status === "healthy";
  const isOffline = health?.status === "offline";

  return (
    <div className="max-w-7xl mx-auto space-y-6">

      {/* ── Header ── */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Activity className="w-6 h-6 text-primary" />
            Live Coding
          </h1>
          <p className="text-sm text-muted mt-1 flex items-center gap-2">
            Connected to <code className="font-mono text-[11px] bg-gray-100 px-1.5 py-0.5 rounded">{cpUrl}</code>
            {workspacePath && (
              <><span className="text-muted">·</span>
              <code className="font-mono text-[11px] bg-gray-100 px-1.5 py-0.5 rounded truncate max-w-[260px]">{workspacePath}</code></>
            )}
            {lastRefreshed && <span className="text-[10px] text-muted">· updated {formatRelative(lastRefreshed.toISOString())}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">

          {/* Health badge */}
          {health && (
            <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-semibold border ${
              isOnline ? "bg-emerald-50 border-emerald-200 text-emerald-700"
              : isOffline ? "bg-gray-50 border-gray-200 text-gray-500"
              : "bg-amber-50 border-amber-200 text-amber-700"
            }`}>
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              <span>{isOnline ? "Server Online" : isOffline ? "Server Offline" : "Degraded"}</span>
              {health.model && <span className="text-[8px] opacity-70">· {String(health.model)}</span>}
              {(health.faiss_connected || (health.faiss_total != null && Number(health.faiss_total) > 0)) && (
                <span className="flex items-center gap-0.5">
                  <Database className="w-2.5 h-2.5 opacity-60" />
                  {health.faiss_total != null && <span className="text-[8px]">{String(health.faiss_total)}</span>}
                </span>
              )}
            </div>
          )}

          <button onClick={() => setSearchOpen(!searchOpen)}
            className={`flex items-center gap-1.5 px-3 py-2.5 border rounded-xl text-sm font-medium transition-colors ${
              searchOpen ? "bg-primary text-white border-primary" : "bg-white border-border text-foreground hover:bg-gray-50"
            }`}>
            <Search className="w-4 h-4" />Search
          </button>

          <button onClick={handleFlush} disabled={flushing}
            className="flex items-center gap-1.5 px-3 py-2.5 bg-white border border-border rounded-xl text-sm font-medium hover:bg-gray-50 disabled:opacity-50 transition-colors">
            {flushing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            Flush
          </button>

          <button onClick={() => { setCpUrlDraft(cpUrl); setWpDraft(workspacePath); setConfigOpen(!configOpen); }}
            className={`flex items-center gap-1.5 px-3 py-2.5 border rounded-xl text-sm font-medium transition-colors ${
              configOpen ? "bg-primary text-white border-primary" : "bg-white border-border text-foreground hover:bg-gray-50"
            }`}>
            <Settings className="w-4 h-4" />Configure
          </button>

          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} className="rounded border-border" />
            Auto (5s)
          </label>

          <button onClick={() => { fetchAll(); fetchHealth(); }} disabled={loading}
            className="flex items-center gap-2 px-4 py-2.5 bg-white border border-border rounded-xl text-sm font-medium text-foreground hover:bg-gray-50 disabled:opacity-50 transition-colors">
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            Refresh
          </button>
        </div>
      </div>

      {/* ── Config panel ── */}
      {configOpen && (
        <div className="bg-white rounded-2xl border border-border p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Settings className="w-4 h-4 text-primary" />
              CodePolice Connection Settings
            </h3>
            <button onClick={() => setConfigOpen(false)} className="text-muted hover:text-foreground"><X className="w-4 h-4" /></button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-muted mb-1.5 block">Server URL</label>
              <input type="text" value={cpUrlDraft} onChange={(e) => setCpUrlDraft(e.target.value)}
                placeholder="http://localhost:3141"
                className="w-full px-3 py-2 border border-border rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary" />
              <p className="text-[10px] text-muted mt-1">Default: http://localhost:3141 (Node server port)</p>
            </div>
            <div>
              <label className="text-xs font-medium text-muted mb-1.5 block">Workspace Path (optional)</label>
              <input type="text" value={wpDraft} onChange={(e) => setWpDraft(e.target.value)}
                placeholder="c:/users/me/project  — leave blank for all workspaces"
                className={`w-full px-3 py-2 border rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary ${
                  /\.[a-zA-Z0-9]{1,6}$/.test((wpDraft.trim().replace(/\\/g, "/").split("/").pop() ?? ""))
                    ? "border-amber-400 bg-amber-50"
                    : "border-border"
                }`} />
              {/\.[a-zA-Z0-9]{1,6}$/.test((wpDraft.trim().replace(/\\/g, "/").split("/").pop() ?? "")) && (
                <p className="text-[10px] text-amber-600 mt-1 flex items-center gap-1">
                  ⚠ Looks like a file path — will use the folder: <code className="font-mono">{normalizeWorkspacePath(wpDraft)}</code>
                </p>
              )}
              {!/\.[a-zA-Z0-9]{1,6}$/.test((wpDraft.trim().replace(/\\/g, "/").split("/").pop() ?? "")) && (
                <p className="text-[10px] text-muted mt-1">Folder opened in VS Code — matches the <code className="font-mono">workspacePath</code> sent by the extension</p>
              )}
              {knownWorkspacePaths.length > 0 && (
                <div className="mt-2 space-y-1">
                  <p className="text-[10px] font-medium text-muted">Detected workspaces on server — click to use:</p>
                  {knownWorkspacePaths.map((kp) => (
                    <button key={kp} onClick={() => setWpDraft(kp)}
                      className={`w-full text-left px-2 py-1 rounded-lg text-[11px] font-mono truncate transition-colors ${
                        wpDraft === kp ? "bg-primary/10 text-primary border border-primary/30" : "bg-gray-50 hover:bg-primary/5 text-foreground border border-transparent"
                      }`}>
                      {kp}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={saveConfig}
              className="px-5 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors">
              Save &amp; Reconnect
            </button>
            <button onClick={() => setConfigOpen(false)} className="text-sm text-muted hover:text-foreground">Cancel</button>
          </div>
        </div>
      )}

      {/* ── Search panel ── */}
      {searchOpen && (
        <div className="bg-white rounded-2xl border border-border p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Search className="w-4 h-4 text-primary" />
              Semantic Code Search
              <span className="text-[10px] text-muted font-normal">powered by FAISS · POST /search</span>
            </h3>
            <button onClick={() => setSearchOpen(false)} className="text-muted hover:text-foreground"><X className="w-4 h-4" /></button>
          </div>
          <div className="flex gap-2">
            <input type="text" value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              placeholder="e.g. 'authentication flow refactor'"
              className="flex-1 px-4 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary" />
            <button onClick={handleSearch} disabled={searching || !searchQuery.trim()}
              className="px-4 py-2.5 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 disabled:opacity-50 flex items-center gap-2 transition-colors">
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Search
            </button>
          </div>
          {searchResults && (
            <div className="space-y-2">
              <p className="text-xs text-muted">
                {searchResults.total ?? searchResults.results?.length ?? 0} result{(searchResults.total ?? 0) !== 1 ? "s" : ""} for &quot;{searchResults.query}&quot;
              </p>
              {(searchResults.results?.length ?? 0) === 0 && (
                <p className="text-sm text-muted text-center py-4">No matching changes found.</p>
              )}
              {(searchResults.results ?? []).map((r, i) => {
                const cls = CLASSIFICATION_CONFIG[r.classification || "unknown"] || CLASSIFICATION_CONFIG.unknown;
                return (
                  <div key={i} className="flex items-start gap-3 px-3 py-2.5 rounded-xl border border-border hover:bg-gray-50 transition-colors">
                    <div className="w-8 h-8 rounded-lg bg-primary/5 flex items-center justify-center shrink-0 mt-0.5">
                      <FileCode className="w-4 h-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono text-muted truncate">{r.file_path || "unknown"}</span>
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${cls.bg} ${cls.border} ${cls.color}`}>{cls.label}</span>
                        {r.score != null && <span className="text-[10px] text-muted">similarity: {Math.round(r.score * 100)}%</span>}
                      </div>
                      <p className="text-xs text-foreground/70 mt-0.5 line-clamp-2">{r.summary || r.description || ""}</p>
                    </div>
                    {r.on_task_score != null && (
                      <span className={`text-xs font-bold ${scoreColor(r.on_task_score)}`}>
                        {Math.round(r.on_task_score * 100)}%
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Error ── */}
      {error && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {error}
            <button onClick={() => { fetchAll(); fetchHealth(); }} className="ml-3 underline font-medium hover:no-underline">Retry</button>
            <button onClick={() => setConfigOpen(true)} className="ml-3 underline font-medium hover:no-underline">Check Config</button>
          </div>
          <button onClick={() => setError("")}><X className="w-4 h-4" /></button>
        </div>
      )}

      {loading && snapshots.length === 0 && (
        <div className="flex items-center justify-center py-20 gap-3 text-muted text-sm">
          <Loader2 className="w-5 h-5 animate-spin" />
          Connecting to CodePolice server…
        </div>
      )}

      {!loading && snapshots.length === 0 && !error && (
        <div className="text-center py-20">
          <div className="w-16 h-16 bg-gray-100 rounded-2xl flex items-center justify-center mx-auto mb-4">
            <Eye className="w-8 h-8 text-muted" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-1">No Data Available</h3>
          <p className="text-sm text-muted max-w-md mx-auto">
            The CodePolice server returned no workspace activity. Make sure the VS Code extension is active and sending changes, or check the{" "}
            <button onClick={() => setConfigOpen(true)} className="underline text-primary">server URL and workspace path</button>.
          </p>
        </div>
      )}

      {snapshots.length > 0 && (
        <>
          {/* Developer Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {snapshots.map((snap) => {
              const state = snap.latest_alignment?.state || "no-task";
              const stateConfig = STATE_CONFIG[state] || STATE_CONFIG["no-task"];
              const StateIcon = stateConfig.icon;
              return (
                <div key={snap.workspace.id} className="bg-white rounded-2xl border border-border p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                      <User className="w-5 h-5 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-foreground truncate">
                        {snap.workspace.github_user || snap.workspace.name || "Unknown"}
                      </p>
                      <p className="text-[10px] text-muted truncate">{snap.workspace.path}</p>
                    </div>
                    <div className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold ${stateConfig.bg} ${stateConfig.color}`}>
                      <StateIcon className="w-3 h-3" />
                      {stateConfig.label}
                    </div>
                  </div>

                  {snap.active_task && (
                    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-blue-50/50 border border-blue-100">
                      <Target className="w-3.5 h-3.5 text-blue-600 mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-blue-800">{snap.active_task.task_key}</p>
                        <p className="text-[10px] text-blue-600 truncate">{snap.active_task.description}</p>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-4">
                    <ScoreRing score={snap.latest_alignment?.score} size={56} />
                    <div className="flex-1 space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">Files Changed</span>
                        <span className="font-medium text-foreground">{snap.latest_alignment?.files_changed ?? 0}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">Recent Changes</span>
                        <span className="font-medium text-foreground">{snap.recent_descriptions.length}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">Last Activity</span>
                        <span className="font-medium text-foreground">
                          {formatRelative(snap.recent_descriptions[0]?.created_at ?? snap.latest_alignment?.computed_at ?? null)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {snap.recent_descriptions.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-semibold text-muted uppercase tracking-wider">Latest Change</p>
                      {snap.recent_descriptions.slice(0, 2).map((d) => {
                        const cls = CLASSIFICATION_CONFIG[d.classification || "unknown"] || CLASSIFICATION_CONFIG.unknown;
                        return (
                          <div key={d.id} className="flex items-start gap-2">
                            <FileCode className="w-3 h-3 text-muted mt-0.5 shrink-0" />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] font-mono text-muted truncate">{d.file_path || "unknown"}</span>
                                <span className={`px-1 py-0.5 rounded text-[8px] font-bold ${cls.bg} ${cls.color} ${cls.border} border`}>{cls.label}</span>
                              </div>
                              <p className="text-[10px] text-foreground/70 truncate">{d.summary || d.description || ""}</p>
                            </div>
                            <span className={`text-[10px] font-bold ${scoreColor(d.on_task_score)}`}>
                              {d.on_task_score != null ? `${Math.round(d.on_task_score * 100)}%` : "—"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Alignment History Chart */}
          {allHistory.length > 0 && (
            <div className="bg-white rounded-2xl border border-border p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-primary" />
                  Alignment Score History
                </h3>
                <p className="text-xs text-muted">{allHistory.length} snapshots · /descriptions/alignment</p>
              </div>
              <div className="flex items-end gap-0.5 h-24">
                {allHistory.slice(-60).map((h, i) => {
                  const score = h.score ?? 0;
                  return (
                    <div key={h.id || i} className="flex-1 min-w-[3px] rounded-t-sm transition-all"
                      style={{ height: `${Math.max(score * 100, 3)}%` }}
                      title={`${h.computed_at}: ${Math.round(score * 100)}% (${h.state})`}>
                      <div className={`w-full h-full rounded-t-sm ${score >= 0.8 ? "bg-emerald-400" : score >= 0.5 ? "bg-amber-400" : "bg-red-400"}`} />
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-between text-[9px] text-muted mt-1">
                <span>{formatRelative(allHistory[0]?.computed_at)}</span>
                <span>Now</span>
              </div>
            </div>
          )}

          {/* Activity Feed + Sidebar */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="lg:col-span-2 bg-white rounded-2xl border border-border p-5">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-4">
                <Zap className="w-4 h-4 text-amber-500" />
                Activity Feed
                <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-[10px] text-muted">{mergedFeed.length}</span>
                <span className="text-[10px] text-muted font-normal">{dbEvents.length > 0 ? `${dbEvents.length} persisted` : "/descriptions/retrieval"}</span>
              </h3>
              <div className="space-y-2 max-h-[500px] overflow-y-auto">
                {mergedFeed.length === 0 && (
                  <p className="text-sm text-muted text-center py-8">No changes recorded yet.</p>
                )}
                {mergedFeed.map((d) => {
                  const cls = CLASSIFICATION_CONFIG[d.classification || "unknown"] || CLASSIFICATION_CONFIG.unknown;
                  return (
                    <div key={d.id} className="flex items-start gap-3 px-3 py-2.5 rounded-xl hover:bg-gray-50 transition-colors">
                      <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                        <span className="text-[9px] font-bold text-primary">
                          {(d.github_user || "?")[0]?.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-medium text-foreground">{d.github_user || "Unknown"}</span>
                          <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${cls.bg} ${cls.border} ${cls.color}`}>{cls.label}</span>
                          <span className={`text-[10px] font-semibold ${scoreColor(d.on_task_score)}`}>
                            {d.on_task_score != null ? `${Math.round(d.on_task_score * 100)}% on-task` : ""}
                          </span>
                          {d.source === "db" && (
                            <span className="px-1 py-0.5 rounded text-[8px] font-bold bg-blue-50 border border-blue-200 text-blue-600">DB</span>
                          )}
                          <span className="text-[10px] text-muted ml-auto">{formatRelative(d.created_at)}</span>
                        </div>
                        <p className="text-xs text-muted font-mono truncate mt-0.5">{d.file_path || "—"}</p>
                        <p className="text-xs text-foreground/70 mt-0.5 line-clamp-2">{d.summary || d.description || ""}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-4">
              {/* Change types */}
              <div className="bg-white rounded-2xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-4">Change Types</h3>
                <div className="space-y-2">
                  {Object.entries(classBreakdown)
                    .sort(([, a], [, b]) => b - a)
                    .map(([cls, count]) => {
                      const config = CLASSIFICATION_CONFIG[cls] || CLASSIFICATION_CONFIG.unknown;
                      const pct = mergedFeed.length > 0 ? (count / mergedFeed.length) * 100 : 0;
                      return (
                        <div key={cls}>
                          <div className="flex items-center justify-between mb-1">
                            <span className={`text-xs font-medium ${config.color}`}>{config.label}</span>
                            <span className="text-[10px] text-muted">{count} ({Math.round(pct)}%)</span>
                          </div>
                          <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                            <div className={`h-full rounded-full ${
                              cls === "feature" ? "bg-emerald-400" : cls === "bugfix" ? "bg-red-400" :
                              cls === "refactor" ? "bg-blue-400" : cls === "test" ? "bg-violet-400" :
                              cls === "docs" ? "bg-amber-400" : cls === "perf" ? "bg-orange-400" :
                              cls === "security" ? "bg-red-500" : "bg-gray-300"
                            }`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  {Object.keys(classBreakdown).length === 0 && (
                    <p className="text-xs text-muted text-center py-4">No data yet</p>
                  )}
                </div>
              </div>

              {/* Active workspaces */}
              <div className="bg-white rounded-2xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                  <GitBranch className="w-3.5 h-3.5 text-primary" />
                  Active Workspaces
                </h3>
                <div className="space-y-2">
                  {snapshots.map((s) => {
                    const st = s.latest_alignment?.state || "no-task";
                    const cfg = STATE_CONFIG[st] || STATE_CONFIG["no-task"];
                    return (
                      <div key={s.workspace.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-gray-50">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${
                          st === "aligned" ? "bg-emerald-500" : st === "mild-drift" ? "bg-amber-500" :
                          st === "drift" ? "bg-red-500" : "bg-gray-300"
                        }`} />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-foreground truncate">
                            {s.workspace.github_user || s.workspace.name || "Unknown"}
                          </p>
                          <p className="text-[9px] text-muted truncate">{s.workspace.path}</p>
                        </div>
                        <span className="text-[10px] text-muted">{cfg.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Server info */}
              <div className="bg-white rounded-2xl border border-border p-5">
                <h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                  <Cpu className="w-3.5 h-3.5 text-primary" />
                  Server Info
                </h3>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted">Status</span>
                    <span className={`font-medium ${isOnline ? "text-emerald-600" : "text-red-500"}`}>{health?.status ?? "unknown"}</span>
                  </div>
                  {health?.model && (
                    <div className="flex justify-between">
                      <span className="text-muted">Model</span>
                      <span className="font-mono text-[10px] text-foreground">{String(health.model)}</span>
                    </div>
                  )}
                  {health?.faiss_total != null && (
                    <div className="flex justify-between">
                      <span className="text-muted">FAISS vectors</span>
                      <span className="font-medium text-foreground">{String(health.faiss_total)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-muted">Endpoint</span>
                    <span className="font-mono text-[10px] text-foreground truncate max-w-[130px]">{cpUrl}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
