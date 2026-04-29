"use client";

import { useParams } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { useProjects } from "@/lib/project-context";
import {
  fetchBranchActivity,
  type BranchDTO,
  type OpenPRDTO,
} from "@/lib/api";
import {
  GitBranch,
  GitMerge,
  Loader2,
  RefreshCw,
  Lock,
  CircleDot,
  ArrowRight,
  Blend,
} from "lucide-react";
import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";

// ─── Constants ───────────────────────────────────────────────
const CONTRIBUTOR_COLORS = [
  "#6366f1", "#f59e0b", "#0ea5e9", "#10b981",
  "#ec4899", "#8b5cf6", "#f97316", "#14b8a6",
  "#ef4444", "#64748b",
];

const MAIN_NAMES = new Set(["main", "master", "develop", "dev", "trunk", "release"]);

function colorForLogin(login: string): string {
  let hash = 0;
  for (const c of login) hash = (hash * 31 + c.charCodeAt(0)) & 0xffff;
  return CONTRIBUTOR_COLORS[hash % CONTRIBUTOR_COLORS.length];
}

function initials(login: string): string {
  return login.slice(0, 2).toUpperCase();
}

function branchOwnerFromName(name: string): string {
  const parts = name.split("/");
  if (parts.length >= 3 && parts[0].toLowerCase() === "feature") return parts[1];
  if (parts.length >= 2 && !MAIN_NAMES.has(parts[0])) return parts[0];
  return "";
}

// ─── Layout types ─────────────────────────────────────────────
interface BranchNode {
  branch: BranchDTO;
  y: number;
  splitX: number;
  endX: number;
  color: string;
  contributor: string;
  isMain: boolean;
  openPRs: OpenPRDTO[];
  pathId: string;
  arcPathId: string;
}

const PAD_L = 80;
const ROW_H = 76;
const PAD_T = 48;
// Feature branches run from their splitX on main up to BRANCH_END_PCT of track width.
// Main continues further right (to MERGE_ZONE) so PR arcs visibly land ON the main line.
const BRANCH_END_PCT = 0.68;
const MERGE_ZONE_PCT = 0.90;

function buildLayout(
  branches: BranchDTO[],
  prs: OpenPRDTO[],
  svgWidth: number,
  contributors: Map<string, string>
): Layout {
  if (!branches.length) return { nodes: [], mainY: 0, svgWidth, svgHeight: 200, mergeEndX: 0 };

  const mainBranches = branches.filter((b) => MAIN_NAMES.has(b.name));
  const featureBranches = branches.filter((b) => !MAIN_NAMES.has(b.name));

  const sortedMain = ["main", "master", "trunk", "develop", "dev", "release"]
    .map((n) => mainBranches.find((b) => b.name === n))
    .filter(Boolean) as BranchDTO[];
  mainBranches.forEach((b) => { if (!sortedMain.includes(b)) sortedMain.push(b); });

  const primaryMain = sortedMain[0] ?? branches[0];

  // PRs first, then alphabetical so layout is stable
  const sortedFeature = [...featureBranches].sort((a, b) => {
    const aHP = prs.some((p) => p.head_branch === a.name) ? 0 : 1;
    const bHP = prs.some((p) => p.head_branch === b.name) ? 0 : 1;
    if (aHP !== bHP) return aHP - bHP;
    return a.name.localeCompare(b.name);
  });

  const allBranches = [...sortedMain.slice(0, 1), ...sortedFeature, ...sortedMain.slice(1)];
  const mainIdx = allBranches.findIndex((b) => b.name === primaryMain.name);
  const svgHeight = Math.max(300, allBranches.length * ROW_H + PAD_T * 2);
  const mainY = PAD_T + mainIdx * ROW_H;

  // The usable horizontal track (excluding label area on the right)
  const trackW = svgWidth - PAD_L - 220;
  const branchEndX = PAD_L + trackW * BRANCH_END_PCT;   // where feature branch tips sit
  const mergeEndX  = PAD_L + trackW * MERGE_ZONE_PCT;   // where PR arcs land on main

  // Distribute feature split points EVENLY across [PAD_L+70, branchEndX*0.50]
  const splitSpan = branchEndX * 0.46 - PAD_L;
  const featureCount = sortedFeature.length;

  const nodes: BranchNode[] = allBranches.map((branch, idx) => {
    const isMain = MAIN_NAMES.has(branch.name);
    const y = PAD_T + idx * ROW_H;
    const branchPRs = prs.filter((p) => p.head_branch === branch.name);

    const contributor =
      branchPRs[0]?.author_login ||
      contributors.get(branch.name) ||
      branchOwnerFromName(branch.name);

    const color = contributor ? colorForLogin(contributor) : "#94a3b8";

    // Split evenly: feature branch i gets its own distinct x along main
    const featureIdx = sortedFeature.findIndex((f) => f.name === branch.name);
    const splitX = isMain
      ? PAD_L
      : PAD_L + 60 + (featureCount <= 1
          ? splitSpan * 0.4
          : (featureIdx / (featureCount - 1)) * splitSpan);

    return {
      branch,
      y,
      splitX,
      endX: branchEndX,
      color,
      contributor,
      isMain,
      openPRs: branchPRs,
      pathId: `bp-${branch.name.replace(/[\s/]/g, "-")}-${idx}`,
      arcPathId: `arc-${branch.name.replace(/[\s/]/g, "-")}-${idx}`,
    };
  });

  return { nodes, mainY, svgWidth, svgHeight, mergeEndX };
}

// Extend layout interface with mergeEndX
interface Layout {
  nodes: BranchNode[];
  mainY: number;
  svgWidth: number;
  svgHeight: number;
  mergeEndX: number;
}

// ─── SVG Canvas Component ─────────────────────────────────────
function BranchCanvas({
  layout,
  selected,
  onSelect,
}: {
  layout: Layout;
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  const { nodes, svgWidth, svgHeight, mergeEndX } = layout;
  const mainNode = nodes.find((n) => n.isMain) ?? nodes[0];

  return (
    <svg
      width={svgWidth}
      height={svgHeight}
      className="block w-full overflow-visible"
      style={{ fontFamily: "inherit" }}
    >
      <defs>
        <filter id="glow-fx" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <style>{`
          @keyframes flow-r  { to { stroke-dashoffset: -48; } }
          @keyframes flow-arc { to { stroke-dashoffset: -60; } }
          @keyframes avatar-pulse {
            0%,100% { r: 14px; }
            50%      { r: 17px; }
          }
          .b-line { stroke-dasharray: 12 6; animation: flow-r 1.4s linear infinite; }
          .a-line { stroke-dasharray: 10 5; animation: flow-arc 2.2s linear infinite; }
          .av-pulse { animation: avatar-pulse 2.4s ease-in-out infinite; }
        `}</style>
        {nodes.map((node) => (
          <linearGradient
            key={`g-${node.pathId}`}
            id={`g-${node.pathId}`}
            x1="0" y1="0" x2="1" y2="0"
          >
            <stop offset="0%" stopColor={node.color} stopOpacity="0.2" />
            <stop offset="100%" stopColor={node.color} stopOpacity="1" />
          </linearGradient>
        ))}
      </defs>

      {/* Row highlight stripes */}
      {nodes.map((node, i) => (
        <rect
          key={`stripe-${i}`}
          x={0} y={node.y - ROW_H / 2 + 4}
          width={svgWidth} height={ROW_H - 8}
          rx={8}
          fill={selected === node.branch.name ? `${node.color}18` : "transparent"}
          className="cursor-pointer transition-all duration-200"
          onClick={() => onSelect(node.branch.name)}
        />
      ))}

      {/* Grid guide lines */}
      {[0.25, 0.5, 0.75].map((pct) => {
        const x = PAD_L + pct * (mergeEndX - PAD_L);
        return (
          <line
            key={`grid-${pct}`}
            x1={x} y1={PAD_T - 16}
            x2={x} y2={svgHeight - PAD_T + 16}
            stroke="#f1f5f9" strokeWidth={1}
          />
        );
      })}

      {/* Main branch — extends past feature tips into the merge zone */}
      {mainNode && (
        <>
          {/* Wide glow under main */}
          <line
            x1={PAD_L} y1={mainNode.y}
            x2={mergeEndX + 24} y2={mainNode.y}
            stroke={mainNode.color} strokeWidth={10} strokeOpacity={0.08}
            strokeLinecap="round"
          />
          {/* Main trunk */}
          <line
            id={mainNode.pathId}
            x1={PAD_L} y1={mainNode.y}
            x2={mergeEndX + 24} y2={mainNode.y}
            stroke={mainNode.color} strokeWidth={3.5}
            strokeLinecap="round"
          />
          {/* "HEAD" tip on main */}
          <circle cx={mergeEndX + 24} cy={mainNode.y} r={5}
            fill={mainNode.color} stroke="white" strokeWidth={2} />
          {/* Main label */}
          <text x={PAD_L - 8} y={mainNode.y + 4}
            textAnchor="end" fill={mainNode.color}
            fontSize={10} fontWeight="700" letterSpacing={-0.5}>
            {mainNode.branch.name}
          </text>
        </>
      )}

      {/* Feature branch lines */}
      {nodes.filter((n) => !n.isMain).map((node) => {
        const isSel = selected === node.branch.name;
        const my = mainNode?.y ?? node.y;
        const cx1 = node.splitX + 40;
        const cx2 = node.splitX + 80;
        const d = `M ${node.splitX},${my} C ${cx1},${my} ${cx2},${node.y} ${node.endX},${node.y}`;

        return (
          <g key={node.pathId}>
            {isSel && (
              <path d={d} fill="none"
                stroke={node.color} strokeWidth={12} strokeOpacity={0.1}
                strokeLinecap="round" filter="url(#glow-fx)"
              />
            )}
            {/* Branch track */}
            <path
              id={node.pathId}
              d={d}
              fill="none"
              stroke={node.color}
              strokeWidth={isSel ? 3 : 2.5}
              strokeLinecap="round"
              className="b-line cursor-pointer"
              onClick={() => onSelect(node.branch.name)}
            />
            {/* Flowing particle */}
            <circle r="4.5" fill={node.color} opacity="0.9">
              <animateMotion
                dur={`${2.8 + (nodes.indexOf(node) % 5) * 0.35}s`}
                repeatCount="indefinite"
                calcMode="spline"
                keySplines="0.42 0 0.58 1"
              >
                <mpath href={`#${node.pathId}`} />
              </animateMotion>
            </circle>
            {/* Split dot on main */}
            <circle
              cx={node.splitX} cy={mainNode?.y ?? node.y}
              r={4} fill={node.color}
              stroke="white" strokeWidth={2}
            />
          </g>
        );
      })}

      {/* PR merge arcs — from branch tip curving UP to land on the main trunk */}
      {nodes.filter((n) => !n.isMain && n.openPRs.length > 0).map((node, prIdx) => {
        if (!mainNode) return null;
        // Each PR arc lands at a slightly different x on main so they don't overlap
        const landX = node.endX + 30 + prIdx * 18;
        const ax = node.endX;                    // arc start = branch tip
        const bx = Math.min(landX, mergeEndX);   // arc end = point ON main
        // Control points: drop down slightly then sweep up to main
        const cp1x = ax + (bx - ax) * 0.3;
        const cp2x = ax + (bx - ax) * 0.7;
        const midY = (node.y + mainNode.y) / 2;
        const arcD = `M ${ax},${node.y} C ${cp1x},${node.y} ${cp2x},${mainNode.y} ${bx},${mainNode.y}`;

        return (
          <g key={`arc-${node.arcPathId}`}>
            <path d={arcD} fill="none"
              stroke={node.color} strokeWidth={8} strokeOpacity={0.08}
              strokeLinecap="round"
            />
            <path
              id={node.arcPathId}
              d={arcD}
              fill="none"
              stroke={node.color}
              strokeWidth={2.5}
              strokeLinecap="round"
              className="a-line"
            />
            {/* Merge particle */}
            <circle r="5.5" fill="white" stroke={node.color} strokeWidth={2.5}>
              <animateMotion
                dur={`${3.6 + (nodes.indexOf(node) % 4) * 0.5}s`}
                repeatCount="indefinite"
                calcMode="spline"
                keySplines="0.42 0 0.58 1"
              >
                <mpath href={`#${node.arcPathId}`} />
              </animateMotion>
            </circle>
            {/* PR badge — sits at the midpoint of the arc curve */}
            <circle cx={(ax + bx) / 2} cy={midY} r={11} fill={node.color} />
            <text x={(ax + bx) / 2} y={midY + 4}
              textAnchor="middle" fill="white"
              fontSize={8} fontWeight="800" letterSpacing={-0.3}>
              PR
            </text>
            {/* Merge target sparkle */}
            <circle cx={bx} cy={mainNode.y} r={6} fill="none"
              stroke={node.color} strokeWidth={2}>
              <animate attributeName="r" values="5;15;5" dur="2.2s" repeatCount="indefinite" />
              <animate attributeName="stroke-opacity" values="0.9;0;0.9" dur="2.2s" repeatCount="indefinite" />
            </circle>
            <circle cx={bx} cy={mainNode.y} r={4} fill={node.color} />
          </g>
        );
      })}

      {/* Contributor avatars at branch tips */}
      {nodes.map((node) => {
        const ax = node.endX + 20;
        const isSel = selected === node.branch.name;

        return (
          <g key={`av-${node.pathId}`}
            className="cursor-pointer"
            onClick={() => onSelect(node.branch.name)}>
            <circle
              cx={ax} cy={node.y}
              r={isSel ? 16 : 14}
              fill={node.color}
              stroke="white" strokeWidth={2.5}
              className={node.openPRs.length > 0 ? "av-pulse" : ""}
            />
            <text x={ax} y={node.y + 4}
              textAnchor="middle" fill="white"
              fontSize={node.contributor ? 9 : 7}
              fontWeight="700" letterSpacing={-0.5}>
              {node.contributor ? initials(node.contributor) : "?"}
            </text>
            {/* Active PR orange dot */}
            {node.openPRs.length > 0 && (
              <circle cx={ax + 11} cy={node.y - 11} r={5}
                fill="#f97316" stroke="white" strokeWidth={1.5}>
                <animate attributeName="r" values="4;7;4" dur="1.8s" repeatCount="indefinite" />
              </circle>
            )}
            {/* Branch name label */}
            <text x={ax + 26} y={node.y - 4}
              fill={isSel ? "#4f46e5" : "#374151"}
              fontSize={10} fontWeight={isSel ? "700" : "500"}>
              {node.branch.name.length > 26
                ? `…${node.branch.name.slice(-24)}`
                : node.branch.name}
            </text>
            {node.branch.is_protected && (
              <text x={ax + 26} y={node.y + 10} fill="#60a5fa" fontSize={8}>🔒 protected</text>
            )}
            {!node.branch.is_protected && node.contributor && (
              <text x={ax + 26} y={node.y + 10} fill="#9ca3af" fontSize={8}>@{node.contributor}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ─── Page ─────────────────────────────────────────────────────
export default function BranchesPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);

  const [branches, setBranches] = useState<BranchDTO[]>([]);
  const [prs, setPrs] = useState<OpenPRDTO[]>([]);
  const [repoName, setRepoName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "open-pr" | "protected">("all");

  const containerRef = useRef<HTMLDivElement>(null);
  const [svgWidth, setSvgWidth] = useState(900);

  useEffect(() => {
    const update = () => {
      if (containerRef.current) setSvgWidth(containerRef.current.clientWidth - 32);
    };
    update();
    const ro = new ResizeObserver(update);
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, []);

  const loadData = useCallback(async () => {
    if (!token || !project?.repo_id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchBranchActivity(project.repo_id, token);
      setBranches(data.branches ?? []);
      setPrs(data.pull_requests ?? []);
      setRepoName(data.repo ?? "");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load branch data");
    } finally {
      setLoading(false);
    }
  }, [token, project?.repo_id]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    if (branches.length && !selected) setSelected(branches[0].name);
  }, [branches, selected]);

  const contributors = useMemo(() => {
    const map = new Map<string, string>();
    prs.forEach((pr) => { if (pr.head_branch) map.set(pr.head_branch, pr.author_login); });
    return map;
  }, [prs]);

  const layout = useMemo(
    () => buildLayout(branches, prs, Math.max(svgWidth, 560), contributors),
    [branches, prs, svgWidth, contributors]
  );

  const filteredBranches = useMemo(() => {
    if (filter === "open-pr") return branches.filter((b) => prs.some((p) => p.head_branch === b.name));
    if (filter === "protected") return branches.filter((b) => b.is_protected);
    return branches;
  }, [branches, prs, filter]);

  const selectedNode = layout.nodes.find((n) => n.branch.name === selected);
  const uniqueContributors = new Set([
    ...prs.map((p) => p.author_login),
    ...branches.map((b) => branchOwnerFromName(b.name)).filter(Boolean),
  ]).size;

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm text-muted">Fetching live branch data…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-4 text-center">
          <GitBranch className="w-10 h-10 text-gray-300" />
          <p className="text-sm text-red-600">{error}</p>
          <button onClick={loadData} className="px-4 py-2 rounded-lg bg-primary text-white text-sm">Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-300 mx-auto">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <GitBranch className="w-6 h-6 text-violet-500" />
            Branch Map
          </h1>
          <p className="text-sm text-muted mt-1">
            Live view of who&apos;s on each branch — PRs animate as merge bridges
            {repoName && (
              <span className="ml-2 text-[10px] font-mono bg-gray-100 px-1.5 py-0.5 rounded">{repoName}</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 text-xs text-emerald-600 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-full">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Live
          </span>
          <button onClick={loadData} className="p-2 rounded-lg border border-border hover:bg-gray-50 transition">
            <RefreshCw className="w-4 h-4 text-muted" />
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 gap-3">
        <StatCard icon={GitBranch} label="Branches" value={branches.length} color="text-violet-600" />
        <StatCard icon={GitMerge} label="Open PRs" value={prs.length} color="text-orange-500" />
        <StatCard icon={Lock} label="Protected" value={branches.filter((b) => b.is_protected).length} color="text-blue-600" />
        <StatCard icon={CircleDot} label="Contributors" value={uniqueContributors} color="text-emerald-600" />
      </div>

      {!branches.length ? (
        <div className="flex flex-col items-center justify-center py-20">
          <GitBranch className="w-12 h-12 text-gray-200 mb-3" />
          <p className="text-sm text-muted">No branches found for this repository.</p>
        </div>
      ) : (
        <div className="flex gap-5">
          {/* Canvas */}
          <div className="flex-1 min-w-0 bg-white rounded-2xl border border-border overflow-hidden" ref={containerRef}>
            {/* Legend bar */}
            <div className="flex items-center gap-5 px-5 pt-4 pb-2.5 border-b border-border flex-wrap">
              <span className="flex items-center gap-2 text-[10px] text-muted font-medium">
                <svg width="32" height="6"><line x1="0" y1="3" x2="32" y2="3" stroke="#6366f1" strokeWidth="2.5" strokeDasharray="8 4" /></svg>
                Flowing branch
              </span>
              <span className="flex items-center gap-2 text-[10px] text-muted font-medium">
                <svg width="32" height="6"><line x1="0" y1="3" x2="32" y2="3" stroke="#f97316" strokeWidth="2" strokeDasharray="6 3" /></svg>
                PR merge arc
              </span>
              <span className="flex items-center gap-2 text-[10px] text-muted font-medium">
                <svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="#f97316" /></svg>
                Active PR
              </span>
              <span className="flex items-center gap-2 text-[10px] text-muted font-medium">
                <svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="#6366f1" /></svg>
                Contributor avatar (initials)
              </span>
            </div>
            <div className="p-4 overflow-x-auto min-w-0">
              <BranchCanvas layout={layout} selected={selected} onSelect={setSelected} />
            </div>
          </div>

          {/* Right panel */}
          <div className="w-72 shrink-0 flex flex-col gap-4">
            {/* Filters */}
            <div className="flex gap-1 flex-wrap">
              {(["all", "open-pr", "protected"] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    filter === f
                      ? "bg-violet-100 text-violet-700 border border-violet-200"
                      : "bg-white border border-border text-muted hover:text-foreground"
                  }`}
                >
                  {f === "all" ? "All" : f === "open-pr" ? "Has PR" : "Protected"}
                </button>
              ))}
            </div>

            {/* Branch list */}
            <div className="bg-white rounded-2xl border border-border overflow-hidden">
              <div className="px-4 py-3 border-b border-border">
                <p className="text-xs font-semibold text-muted uppercase tracking-wider">
                  {filteredBranches.length} Branch{filteredBranches.length !== 1 ? "es" : ""}
                </p>
              </div>
              <div className="divide-y divide-border max-h-100 overflow-y-auto">
                {filteredBranches.map((branch) => {
                  const node = layout.nodes.find((n) => n.branch.name === branch.name);
                  const bPRs = prs.filter((p) => p.head_branch === branch.name);
                  const isSel = selected === branch.name;
                  return (
                    <button
                      key={branch.name}
                      onClick={() => setSelected(branch.name)}
                      className={`w-full text-left px-4 py-3 transition-colors hover:bg-gray-50 ${isSel ? "bg-violet-50" : ""}`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: node?.color ?? "#94a3b8" }} />
                        <span className={`text-xs flex-1 truncate ${isSel ? "font-semibold text-violet-700" : "text-foreground"}`}>
                          {branch.name}
                        </span>
                        {branch.is_protected && <Lock className="w-3 h-3 text-blue-400 shrink-0" />}
                        {bPRs.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-700 text-[9px] font-bold">PR</span>
                        )}
                      </div>
                      {node?.contributor && (
                        <p className="text-[10px] text-muted mt-0.5 pl-4">@{node.contributor}</p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Detail card */}
            {selectedNode && (
              <div className="bg-white rounded-2xl border border-border p-4 space-y-3">
                <div className="flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-white text-xs font-bold shrink-0"
                    style={{ background: selectedNode.color }}
                  >
                    {selectedNode.contributor ? initials(selectedNode.contributor) : "?"}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground truncate">{selectedNode.branch.name}</p>
                    {selectedNode.contributor && (
                      <p className="text-[10px] text-muted">@{selectedNode.contributor}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap text-xs">
                  {selectedNode.branch.is_protected && (
                    <span className="flex items-center gap-1 text-blue-600 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full">
                      <Lock className="w-3 h-3" /> Protected
                    </span>
                  )}
                  {selectedNode.isMain && (
                    <span className="px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 text-[10px] font-bold">DEFAULT</span>
                  )}
                </div>

                <div>
                  <p className="text-[10px] text-muted font-semibold uppercase tracking-wider mb-1">Commit SHA</p>
                  <p className="text-[10px] font-mono text-foreground bg-gray-50 rounded px-2 py-1.5 truncate">
                    {selectedNode.branch.sha.slice(0, 14)}…
                  </p>
                </div>

                {selectedNode.openPRs.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-[10px] text-muted font-semibold uppercase tracking-wider">
                      Open PR → {selectedNode.openPRs[0].base_branch}
                    </p>
                    {selectedNode.openPRs.map((pr) => (
                      <div key={pr.number} className="bg-orange-50 border border-orange-100 rounded-xl p-2.5 space-y-1">
                        <div className="flex items-start gap-2">
                          <GitMerge className="w-3.5 h-3.5 text-orange-500 shrink-0 mt-0.5" />
                          <p className="text-[10px] font-medium text-foreground leading-snug">{pr.title}</p>
                        </div>
                        <div className="flex items-center justify-between text-[9px] text-muted pl-5">
                          <span>#{pr.number} · @{pr.author_login}</span>
                          <span className="flex items-center gap-1 text-orange-600 font-medium">
                            <ArrowRight className="w-3 h-3" />
                            {pr.base_branch}
                          </span>
                        </div>
                        {pr.draft && (
                          <span className="ml-5 text-[9px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">Draft</span>
                        )}
                      </div>
                    ))}
                  </div>
                ) : !selectedNode.isMain ? (
                  <div className="flex items-center gap-2 text-[10px] text-muted bg-gray-50 rounded-xl px-3 py-2">
                    <Blend className="w-3.5 h-3.5" />
                    No open PR — branch in active development
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, label, value, color }: {
  icon: React.ElementType; label: string; value: number; color: string;
}) {
  return (
    <div className="bg-white rounded-2xl border border-border p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className={`w-4 h-4 ${color}`} />
        <span className="text-xs text-muted font-medium">{label}</span>
      </div>
      <p className="text-2xl font-bold text-foreground">{value}</p>
    </div>
  );
}
