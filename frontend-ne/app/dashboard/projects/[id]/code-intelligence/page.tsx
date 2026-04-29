"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  triggerCodeIndexSync,
  fetchCodeIndexStatus,
  queryCodeIndex,
  buildCodeGraph,
  expandCodeGraph,
  fetchCodeGraphHistory,
  fetchCodeQueryHistory,
  type CodeIndexStore,
  type CodeGraph,
  type CodeGraphNode,
  type CodeGraphLink,
  type CodeQueryResult,
} from "@/lib/api";
import { useState, useEffect, useRef, useCallback } from "react";
import dynamic from "next/dynamic";
import {
  Database, Brain, Search, RefreshCw, Settings,
  CheckCircle2, Loader2, AlertCircle, Clock, Zap, X, Send,
  History, Network, FileCode,
} from "lucide-react";

// ─── ForceGraph3D — browser-only (THREE.js / WebGL) ─────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ForceGraph3D = dynamic(() => import("react-force-graph-3d"), { ssr: false }) as any;

// ─── Node group → colour ─────────────────────────────────────────────────────

const GROUP_COLORS = [
  "#ffffff", // 0 unused
  "#3b82f6", // 1 file
  "#10b981", // 2 function
  "#8b5cf6", // 3 class
  "#f59e0b", // 4 module
  "#ec4899", // 5 hook / component
  "#06b6d4", // 6 route / endpoint
  "#f97316", // 7 schema / model
  "#84cc16", // 8 util / helper
  "#94a3b8", // 9 config / constant
  "#e879f9", // 10 type / interface
];

function nodeColor(node: CodeGraphNode): string {
  return GROUP_COLORS[node.group % GROUP_COLORS.length] ?? "#6b7280";
}

// ─── MemoryGraphViewer (react-force-graph-3d) ────────────────────────────────

function MemoryGraphViewer({ graph, token }: { graph: CodeGraph; token: string | null }) {
  const fgRef = useRef<any>(null);

  // Live graph — accumulates expanded nodes on top of the initial graph
  const [liveNodes, setLiveNodes] = useState<CodeGraphNode[]>(graph.nodes);
  const [liveLinks, setLiveLinks] = useState<CodeGraphLink[]>(graph.links ?? []);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [expandingId, setExpandingId] = useState<string | null>(null);
  const [highlightNodes, setHighlightNodes] = useState<Set<string>>(new Set());
  const [highlightLinks, setHighlightLinks] = useState<Set<CodeGraphLink>>(new Set());

  // Reset everything when parent supplies a new graph
  useEffect(() => {
    setLiveNodes(graph.nodes);
    setLiveLinks(graph.links ?? []);
    setExpandedIds(new Set());
    setExpandingId(null);
    setHighlightNodes(new Set());
    setHighlightLinks(new Set());
  }, [graph]);

  // Adjacency map for hover highlight
  const adjRef = useRef({
    nodeNeighbours: new Map<string, Set<string>>(),
    linkMap: new Map<string, Set<CodeGraphLink>>(),
  });
  useEffect(() => {
    const { nodeNeighbours, linkMap } = adjRef.current;
    nodeNeighbours.clear();
    linkMap.clear();
    for (const link of liveLinks) {
      const s = link.source as string;
      const t = link.target as string;
      if (!nodeNeighbours.has(s)) nodeNeighbours.set(s, new Set());
      if (!nodeNeighbours.has(t)) nodeNeighbours.set(t, new Set());
      nodeNeighbours.get(s)!.add(t);
      nodeNeighbours.get(t)!.add(s);
      if (!linkMap.has(s)) linkMap.set(s, new Set());
      if (!linkMap.has(t)) linkMap.set(t, new Set());
      linkMap.get(s)!.add(link);
      linkMap.get(t)!.add(link);
    }
  }, [liveLinks]);

  // Physics tuning after layout settles
  const handleEngineStop = useCallback(() => {
    if (!fgRef.current) return;
    fgRef.current.d3Force("link")?.distance(120);
    fgRef.current.d3Force("charge")?.strength(-400);
  }, []);

  // Hover → highlight neighbours
  const handleNodeHover = useCallback((node: CodeGraphNode | null) => {
    const { nodeNeighbours, linkMap } = adjRef.current;
    const hn = new Set<string>();
    const hl = new Set<CodeGraphLink>();
    if (node) {
      hn.add(node.id);
      nodeNeighbours.get(node.id)?.forEach((id) => hn.add(id));
      linkMap.get(node.id)?.forEach((l) => hl.add(l));
    }
    setHighlightNodes(hn);
    setHighlightLinks(hl);
  }, []);

  // Single click = zoom; Double click = expand via Gemini
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastClickedRef = useRef<string | null>(null);

  const handleNodeClick = useCallback((node: CodeGraphNode) => {
    const nid = node.id;
    if (lastClickedRef.current === nid && clickTimerRef.current) {
      // ── DOUBLE CLICK detected ──
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      lastClickedRef.current = null;
      if (expandedIds.has(nid) || expandingId === nid) return;
      setExpandingId(nid);
      const existingIds = liveNodes.map((n) => n.id);
      expandCodeGraph(nid, node.name, node.label, node.desc ?? "", existingIds, token ?? "")
        .then((result) => {
          if (result.nodes.length > 0) {
            setLiveNodes((prev) => [...prev, ...result.nodes]);
            setLiveLinks((prev) => [...prev, ...result.links]);
          }
          setExpandedIds((prev) => new Set([...prev, nid]));
        })
        .catch((err) => console.error("Expand failed:", err))
        .finally(() => setExpandingId(null));
    } else {
      // ── First click — wait 280 ms to distinguish from double ──
      lastClickedRef.current = nid;
      if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
      clickTimerRef.current = setTimeout(() => {
        clickTimerRef.current = null;
        lastClickedRef.current = null;
        if (!fgRef.current) return;
        const nx = (node as any).x ?? 0;
        const ny = (node as any).y ?? 0;
        const nz = (node as any).z ?? 0;
        fgRef.current.cameraPosition(
          { x: nx, y: ny, z: nz + 50 },
          { x: nx, y: ny, z: nz },
          1500,
        );
      }, 280);
    }
  }, [expandedIds, expandingId, liveNodes, token]);

  return (
    <ForceGraph3D
      ref={fgRef}
      graphData={{ nodes: liveNodes, links: liveLinks }}
      nodeId="id"
      nodeLabel={(n: CodeGraphNode) => {
        const isExpanding = expandingId === n.id;
        const isExpanded = expandedIds.has(n.id);
        return `<div style="background:#1e293b;color:#fff;padding:6px 10px;border-radius:8px;font-size:12px;max-width:220px;line-height:1.5">
          <b>${n.name}</b><span style="color:#a78bfa;margin-left:6px;font-size:10px">${n.label}</span>
          ${n.desc ? `<br/><span style="color:#94a3b8;font-size:11px">${n.desc}</span>` : ""}
          <br/><span style="color:${isExpanding ? "#fbbf24" : isExpanded ? "#34d399" : "#475569"};font-size:10px">
            ${isExpanding ? "\u25cf expanding\u2026" : isExpanded ? "\u2713 expanded" : "\u25ce double-click to expand"}
          </span>
        </div>`;
      }}
      nodeVal={(n: CodeGraphNode) => n.val ?? 4}
      nodeColor={(n: CodeGraphNode) => {
        if (expandingId === n.id) return "#fbbf24";
        if (expandedIds.has(n.id)) return "#34d399";
        const c = nodeColor(n);
        if (highlightNodes.size === 0) return c;
        return highlightNodes.has(n.id) ? c : "#1e293b55";
      }}
      nodeOpacity={0.92}
      nodeResolution={16}
      linkWidth={(l: CodeGraphLink) => (highlightLinks.has(l) ? 3 : 1.5)}
      linkColor={(l: CodeGraphLink) => (highlightLinks.has(l) ? "#f59e0b" : "#334155")}
      linkDirectionalArrowLength={5}
      linkDirectionalArrowRelPos={1}
      linkDirectionalParticles={(l: CodeGraphLink) => (highlightLinks.has(l) ? 5 : 1)}
      linkDirectionalParticleSpeed={0.005}
      linkThreeObjectExtend
      linkThreeObject={(l: CodeGraphLink) => {
        if (!highlightLinks.has(l)) return undefined;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const SpriteText = require("three-spritetext").default;
          const sprite = new SpriteText(l.type);
          sprite.color = "#fbbf24";
          sprite.textHeight = 4;
          return sprite;
        } catch {
          return undefined;
        }
      }}
      linkPositionUpdate={(sprite: any, { start, end }: any) => {
        if (!sprite) return false;
        sprite.position.set(
          (start.x + end.x) / 2,
          (start.y + end.y) / 2,
          (start.z + end.z) / 2,
        );
        return true;
      }}
      onNodeHover={handleNodeHover}
      onNodeClick={handleNodeClick}
      onEngineStop={handleEngineStop}
      backgroundColor="#0f172a"
    />
  );
}


// ─── Status Badge ─────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const cfg: Record<string, { color: string; icon: React.ElementType; label: string }> = {
    ready:    { color: "text-emerald-700 bg-emerald-50 border-emerald-200", icon: CheckCircle2, label: "Ready" },
    indexing: { color: "text-blue-700 bg-blue-50 border-blue-200",         icon: Loader2,      label: "Indexing…" },
    pending:  { color: "text-gray-500 bg-gray-50 border-gray-200",          icon: Clock,        label: "Pending" },
    error:    { color: "text-red-700 bg-red-50 border-red-200",             icon: AlertCircle,  label: "Error" },
  };
  const c = cfg[status] ?? cfg.pending;
  const Icon = c.icon;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${c.color}`}>
      <Icon className={`w-3 h-3 ${status === "indexing" ? "animate-spin" : ""}`} />
      {c.label}
    </span>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function CodeIntelligencePage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  getProject(projectId); // keep project context warm
  const { token } = useAuth();

  // ── State ──
  const [stores, setStores] = useState<CodeIndexStore[]>([]);
  const [loadingStatus, setLoadingStatus] = useState(true);

  // Settings
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [repoInput, setRepoInput] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");

  // Chat
  const [tab, setTab] = useState<"chat" | "graph" | "history">("chat");
  const [chatInput, setChatInput] = useState("");
  const [chatHistory, setChatHistory] = useState<{ role: "user" | "ai"; text: string; sources?: string[] }[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [useIndex, setUseIndex] = useState(true);
  const [savedQueries, setSavedQueries] = useState<CodeQueryResult[]>([]);

  // Graph
  const [graphPrompt, setGraphPrompt] = useState("");
  const [graphLoading, setGraphLoading] = useState(false);
  const [currentGraph, setCurrentGraph] = useState<CodeGraph | null>(null);
  const [graphHistory, setGraphHistory] = useState<(CodeGraph & { id: string; created_at: string })[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // ── Load status on mount ──
  useEffect(() => {
    if (!token) return;
    setLoadingStatus(true);
    fetchCodeIndexStatus(projectId, token)
      .then((d) => setStores(d.stores))
      .catch(() => {})
      .finally(() => setLoadingStatus(false));
  }, [projectId, token]);

  // ── Load history tabs ──
  useEffect(() => {
    if (!token || tab === "chat") return;
    if (tab === "history") {
      fetchCodeQueryHistory(projectId, token).then((d) => setSavedQueries(d.results)).catch(() => {});
    }
    if (tab === "graph") {
      fetchCodeGraphHistory(projectId, token).then((d) => setGraphHistory(d.graphs)).catch(() => {});
    }
  }, [tab, projectId, token]);

  // ── Auto-scroll chat ──
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistory]);

  // Poll indexing stores
  useEffect(() => {
    const indexing = stores.some((s) => s.status === "indexing");
    if (!indexing || !token) return;
    const timer = setInterval(() => {
      fetchCodeIndexStatus(projectId, token)
        .then((d) => setStores(d.stores))
        .catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [stores, projectId, token]);

  const readyStore = stores.find((s) => s.status === "ready");

  // ── Trigger sync ──
  const handleSync = useCallback(async () => {
    if (!token || !repoInput.trim()) return;
    setSyncing(true);
    setSyncMsg("");
    try {
      const r = await triggerCodeIndexSync(projectId, repoInput.trim(), token);
      setSyncMsg(r.message);
      setStores((prev) => {
        const without = prev.filter((s) => s.repo_full_name !== repoInput.trim());
        return [
          ...without,
          {
            id: "tmp",
            frontend_project_id: projectId,
            repo_full_name: repoInput.trim(),
            store_name: "",
            file_count: 0,
            status: "indexing",
            last_synced_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
          },
        ];
      });
      setSettingsOpen(false);
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  }, [token, repoInput, projectId]);

  // ── Chat send ──
  const handleChat = useCallback(async () => {
    if (!token || !chatInput.trim()) return;
    const q = chatInput.trim();
    setChatInput("");
    setChatHistory((h) => [...h, { role: "user", text: q }]);
    setChatLoading(true);
    try {
      const result = await queryCodeIndex(projectId, q, token, useIndex && !!readyStore);
      setChatHistory((h) => [...h, { role: "ai", text: result.answer, sources: result.sources }]);
    } catch (e) {
      setChatHistory((h) => [...h, { role: "ai", text: `Error: ${e instanceof Error ? e.message : "Failed"}` }]);
    } finally {
      setChatLoading(false);
    }
  }, [token, chatInput, projectId, useIndex, readyStore]);

  // ── Graph build ──
  const handleBuildGraph = useCallback(async () => {
    if (!token || !graphPrompt.trim()) return;
    setGraphLoading(true);
    setCurrentGraph(null);
    try {
      const g = await buildCodeGraph(projectId, graphPrompt.trim(), token, !!readyStore);
      setCurrentGraph(g);
      setGraphHistory((h) => [{ ...g, id: "tmp_" + Date.now(), created_at: new Date().toISOString() }, ...h]);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Graph build failed");
    } finally {
      setGraphLoading(false);
    }
  }, [token, graphPrompt, projectId, readyStore]);

  return (
    <div className="flex h-[calc(100vh-56px)] bg-gray-50">
      {/* ── Left sidebar ── */}
      <div className="w-72 border-r border-gray-200 bg-white flex flex-col">
        <div className="p-4 border-b border-gray-100">
          <div className="flex items-center justify-between mb-1">
            <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
              <Brain className="w-4 h-4 text-violet-600" />
              Code Intelligence
            </h2>
            <button
              onClick={() => setSettingsOpen(true)}
              className="p-1 rounded hover:bg-gray-100 text-gray-500"
              title="Index settings"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-gray-500">Gemini File Search + Neo4j graph</p>
        </div>

        {/* Index status */}
        <div className="p-4 border-b border-gray-100 shrink-0">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">Index Status</p>
          {loadingStatus ? (
            <div className="flex items-center gap-2 text-xs text-gray-400"><Loader2 className="w-3 h-3 animate-spin" /> Loading…</div>
          ) : stores.length === 0 ? (
            <div className="text-xs text-gray-400">
              No repo indexed yet.{" "}
              <button onClick={() => setSettingsOpen(true)} className="text-blue-600 underline">Add one</button>
            </div>
          ) : (
            <div className="space-y-2">
              {stores.map((s) => (
                <div key={s.id} className="bg-gray-50 rounded-lg p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-gray-700 truncate flex-1 mr-2">{s.repo_full_name}</span>
                    <StatusBadge status={s.status} />
                  </div>
                  {s.status === "ready" && (
                    <p className="text-xs text-gray-400 mt-0.5">{s.file_count} files indexed</p>
                  )}
                  {s.error_message && (
                    <p className="text-xs text-red-500 mt-0.5 truncate">{s.error_message}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Legend */}
        <div className="p-4 flex-1 overflow-y-auto">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">Node Types</p>
          {[
            { label: "File",      color: GROUP_COLORS[1] },
            { label: "Function",  color: GROUP_COLORS[2] },
            { label: "Class",     color: GROUP_COLORS[3] },
            { label: "Module",    color: GROUP_COLORS[4] },
            { label: "Hook/Component", color: GROUP_COLORS[5] },
            { label: "Route/Endpoint", color: GROUP_COLORS[6] },
            { label: "Schema/Model",   color: GROUP_COLORS[7] },
            { label: "Util/Helper",    color: GROUP_COLORS[8] },
            { label: "Config",    color: GROUP_COLORS[9] },
            { label: "Type/Interface", color: GROUP_COLORS[10] },
          ].map(({ label, color }) => (
            <div key={label} className="flex items-center gap-2 mb-1">
              <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: color }} />
              <span className="text-xs text-gray-600">{label}</span>
            </div>
          ))}
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mt-3 mb-2">Rel. Types</p>
          {["CALLS","IMPORTS","DEFINES","INHERITS","DEPENDS_ON","RENDERS","USES","EMITS","HANDLES"].map((type) => (
            <div key={type} className="flex items-center gap-2 mb-1">
              <span className="w-4 h-0.5 shrink-0 bg-slate-400" />
              <span className="text-xs text-gray-600">{type}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Main area ── */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Tabs */}
        <div className="flex border-b border-gray-200 bg-white px-4 gap-1 pt-2">
          {(["chat", "graph", "history"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium rounded-t-lg border-b-2 transition-colors capitalize ${
                tab === t
                  ? "border-violet-600 text-violet-700 bg-violet-50"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              {t === "chat" && <Search className="w-3.5 h-3.5 inline mr-1.5" />}
              {t === "graph" && <Network className="w-3.5 h-3.5 inline mr-1.5" />}
              {t === "history" && <History className="w-3.5 h-3.5 inline mr-1.5" />}
              {t}
            </button>
          ))}
        </div>

        {/* ── CHAT TAB ── */}
        {tab === "chat" && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2 bg-white border-b border-gray-100 text-xs text-gray-500">
              <Zap className="w-3.5 h-3.5" />
              {readyStore ? (
                <>
                  <span>Grounded in <strong>{readyStore.repo_full_name}</strong> ({readyStore.file_count} files)</span>
                  <label className="flex items-center gap-1 ml-auto cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useIndex}
                      onChange={(e) => setUseIndex(e.target.checked)}
                      className="rounded"
                    />
                    Use file search
                  </label>
                </>
              ) : (
                <span className="text-amber-600">No index — answers from Gemini without code context</span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {chatHistory.length === 0 && (
                <div className="text-center text-gray-400 text-sm mt-16">
                  <Brain className="w-10 h-10 mx-auto mb-3 opacity-30" />
                  <p>Ask anything about your codebase.</p>
                  <p className="text-xs mt-1">e.g. &ldquo;Where is authentication handled?&rdquo; or &ldquo;List all API endpoints&rdquo;</p>
                </div>
              )}
              {chatHistory.map((m, i) => (
                <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                    m.role === "user"
                      ? "bg-violet-600 text-white rounded-br-sm"
                      : "bg-white border border-gray-200 text-gray-800 rounded-bl-sm shadow-sm"
                  }`}>
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    {m.sources && m.sources.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-gray-100 flex flex-wrap gap-1">
                        {m.sources.slice(0, 4).map((s, si) => (
                          <span key={si} className="inline-flex items-center gap-1 text-xs bg-gray-50 border border-gray-200 rounded px-1.5 py-0.5 text-gray-600">
                            <FileCode className="w-3 h-3" />{s}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {chatLoading && (
                <div className="flex justify-start">
                  <div className="bg-white border border-gray-200 rounded-2xl rounded-bl-sm px-4 py-2.5 text-sm text-gray-500 flex items-center gap-2 shadow-sm">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching codebase…
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
            <div className="p-4 border-t border-gray-200 bg-white">
              <div className="flex gap-2">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleChat()}
                  placeholder="Ask about your codebase…"
                  className="flex-1 px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500"
                />
                <button
                  onClick={handleChat}
                  disabled={chatLoading || !chatInput.trim()}
                  className="px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-medium hover:bg-violet-700 disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  Ask
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── GRAPH TAB ── */}
        {tab === "graph" && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-4 border-b border-gray-100 bg-white flex gap-2 items-center">
              <input
                value={graphPrompt}
                onChange={(e) => setGraphPrompt(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleBuildGraph()}
                placeholder="e.g. Show how authentication flows through the codebase"
                className="flex-1 px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
              <button
                onClick={handleBuildGraph}
                disabled={graphLoading || !graphPrompt.trim()}
                className="px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-medium hover:bg-violet-700 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap"
              >
                {graphLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Network className="w-3.5 h-3.5" />}
                Build Graph
              </button>
              {graphHistory.length > 0 && (
                <button
                  onClick={() => setShowHistory(!showHistory)}
                  className="px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50 flex items-center gap-1"
                >
                  <History className="w-3.5 h-3.5" />
                  {showHistory ? "Hide" : `History (${graphHistory.length})`}
                </button>
              )}
            </div>

            {showHistory && (
              <div className="bg-white border-b border-gray-100 p-3 flex gap-2 overflow-x-auto">
                {graphHistory.map((g) => (
                  <button
                    key={g.id}
                    onClick={() => { setCurrentGraph(g); setShowHistory(false); }}
                    className="shrink-0 text-left px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg hover:bg-violet-50 hover:border-violet-300 transition-colors"
                  >
                    <p className="text-xs font-medium text-gray-700 max-w-48 truncate">{g.prompt}</p>
                    <p className="text-xs text-gray-400 mt-0.5">{g.node_count}n · {g.edge_count}e</p>
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-hidden p-4">
              {graphLoading && (
                <div className="h-full flex items-center justify-center">
                  <div className="text-center text-gray-400">
                    <Loader2 className="w-8 h-8 animate-spin mx-auto mb-2 text-violet-500" />
                    <p className="text-sm">Extracting code relationships with Gemini…</p>
                    <p className="text-xs mt-1">Writing to Neo4j</p>
                  </div>
                </div>
              )}
              {!graphLoading && !currentGraph && (
                <div className="h-full flex items-center justify-center">
                  <div className="text-center text-gray-400">
                    <Network className="w-10 h-10 mx-auto mb-3 opacity-30" />
                    <p className="text-sm">Enter a prompt to generate a code relationship graph.</p>
                    <p className="text-xs mt-1">e.g. &ldquo;How does the auth module connect to the database?&rdquo;</p>
                  </div>
                </div>
              )}
              {!graphLoading && currentGraph && (
                <div className="h-full flex flex-col">
                  <div className="mb-2 flex items-start justify-between">
                    <div>
                      <p className="text-xs text-gray-500">{currentGraph.node_count} nodes · {currentGraph.edge_count} edges {currentGraph.neo4j_written && <span className="ml-1 text-emerald-600">· Saved to Neo4j</span>}</p>
                      {currentGraph.summary && (
                        <p className="text-sm text-gray-700 mt-1 max-w-2xl">{currentGraph.summary}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 rounded-xl overflow-hidden border border-gray-200 shadow-sm">
                    <MemoryGraphViewer graph={currentGraph} token={token} />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── HISTORY TAB ── */}
        {tab === "history" && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {savedQueries.length === 0 ? (
              <div className="text-center text-gray-400 text-sm mt-16">
                <History className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p>No saved queries yet.</p>
              </div>
            ) : (
              savedQueries.map((q) => (
                <div key={q.id} className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm">
                  <p className="text-sm font-medium text-gray-800 mb-2">{q.question}</p>
                  <p className="text-sm text-gray-600 whitespace-pre-wrap">{q.answer}</p>
                  {q.sources && q.sources.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {q.sources.map((s, i) => (
                        <span key={i} className="text-xs bg-gray-50 border border-gray-200 rounded px-2 py-0.5 text-gray-500">
                          {s}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="text-xs text-gray-400 mt-2">{new Date(q.created_at).toLocaleString()}</p>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* ── Settings Modal ── */}
      {settingsOpen && (
        <div className="fixed inset-0 bg-black/30 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2">
                <Database className="w-4 h-4 text-violet-600" /> Index a Repository
              </h3>
              <button onClick={() => setSettingsOpen(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-gray-500 mb-4">
              Clone the repo, chunk all source files, and upload them to a <strong>Gemini File Search Store</strong>.
              Runs in the background — usually 1–3 minutes.
            </p>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              GitHub Repo <span className="font-normal text-gray-400">(owner/repo)</span>
            </label>
            <input
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              placeholder="e.g. aryasentry/to-do-app"
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500 mb-3"
            />
            {syncMsg && (
              <p className={`text-xs mb-3 ${syncMsg.includes("fail") || syncMsg.includes("error") ? "text-red-600" : "text-emerald-600"}`}>
                {syncMsg}
              </p>
            )}
            <div className="flex gap-2">
              <button
                onClick={handleSync}
                disabled={syncing || !repoInput.trim()}
                className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-medium hover:bg-violet-700 disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {syncing ? "Starting…" : "Start Indexing"}
              </button>
              <button onClick={() => setSettingsOpen(false)} className="px-4 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
                Cancel
              </button>
            </div>

            {stores.length > 0 && (
              <div className="mt-4 pt-4 border-t border-gray-100">
                <p className="text-xs font-medium text-gray-600 mb-2">Existing indexes</p>
                {stores.map((s) => (
                  <div key={s.id} className="flex items-center justify-between py-1">
                    <span className="text-xs text-gray-700">{s.repo_full_name}</span>
                    <StatusBadge status={s.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
