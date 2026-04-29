"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  fetchVelocity,
  fetchContributors,
  fetchCommits,
  fetchPulls,
  fetchBranches,
  type VelocityReport,
  type ContributorDTO,
  type CommitDTO,
  type PullRequestDTO,
  type BranchDTO,
} from "@/lib/api";
import {
  BarChart3,
  GitCommit,
  GitBranch,
  Users,
  Clock,
  RefreshCw,
  Search,
  TrendingUp,
  TrendingDown,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { useState, useEffect, useCallback, useMemo } from "react";

// ─── Types ──────────────────────────────────────────────────

type TimeRange = "7D" | "30D";

// ─── Component ──────────────────────────────────────────────

export default function InsightsPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);
  const repoId = project?.repo_id;

  const [timeRange, setTimeRange] = useState<TimeRange>("30D");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  // Real data
  const [velocity, setVelocity] = useState<VelocityReport | null>(null);
  const [contributors, setContributors] = useState<ContributorDTO[]>([]);
  const [commits, setCommits] = useState<CommitDTO[]>([]);
  const [pulls, setPulls] = useState<PullRequestDTO[]>([]);
  const [branches, setBranches] = useState<BranchDTO[]>([]);

  const loadData = useCallback(async () => {
    if (!token || !repoId) return;
    setLoading(true);
    try {
      const [vel, contribs, commitData, prData, branchData] = await Promise.all([
        fetchVelocity(repoId, token).catch(() => null),
        fetchContributors(repoId, token, timeRange === "7D" ? 7 : 30).catch(() => []),
        fetchCommits(repoId, token, 200).catch(() => []),
        fetchPulls(repoId, token).catch(() => []),
        fetchBranches(repoId, token).catch(() => []),
      ]);
      setVelocity(vel);
      setContributors(contribs);
      setCommits(commitData);
      setPulls(prData);
      setBranches(branchData);
    } finally {
      setLoading(false);
    }
  }, [token, repoId, timeRange]);

  useEffect(() => { loadData(); }, [loadData]);

  // ─── Derived stats ──────────────────────────────────────

  const now = Date.now();
  const daysMs = timeRange === "7D" ? 7 * 86400000 : 30 * 86400000;
  const prevDaysMs = daysMs * 2;

  const recentCommits = useMemo(() =>
    commits.filter((c) => now - new Date(c.authored_at).getTime() < daysMs),
    [commits, daysMs, now]
  );

  const prevCommits = useMemo(() =>
    commits.filter((c) => {
      const age = now - new Date(c.authored_at).getTime();
      return age >= daysMs && age < prevDaysMs;
    }),
    [commits, daysMs, prevDaysMs, now]
  );

  const commitsDelta = prevCommits.length > 0
    ? Math.round(((recentCommits.length - prevCommits.length) / prevCommits.length) * 100)
    : 0;

  const uniqueContributors = useMemo(() =>
    new Set(recentCommits.map((c) => c.author_login)).size,
    [recentCommits]
  );

  const mergedPRs = useMemo(() =>
    pulls.filter((p) => p.merged && p.merged_at && now - new Date(p.merged_at).getTime() < daysMs),
    [pulls, daysMs, now]
  );

  const avgMergeHrs = useMemo(() => {
    if (!mergedPRs.length) return 0;
    const total = mergedPRs.reduce((sum, p) => {
      const created = new Date(p.created_at).getTime();
      const merged = new Date(p.merged_at!).getTime();
      return sum + (merged - created);
    }, 0);
    return Math.round((total / mergedPRs.length / 3600000) * 10) / 10;
  }, [mergedPRs]);

  // Churn = deletions / (additions + deletions)
  const totalAdditions = recentCommits.reduce((s, c) => s + c.additions, 0);
  const totalDeletions = recentCommits.reduce((s, c) => s + c.deletions, 0);
  const churnPct = totalAdditions + totalDeletions > 0
    ? Math.round((totalDeletions / (totalAdditions + totalDeletions)) * 100)
    : 0;

  // PR velocity chart (last 7 days)
  const prChartData = useMemo(() => {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const buckets = days.map((d) => ({ day: d, merged: 0, opened: 0 }));
    pulls.forEach((p) => {
      const created = new Date(p.created_at);
      if (now - created.getTime() < 7 * 86400000) {
        buckets[created.getDay()].opened++;
      }
      if (p.merged && p.merged_at) {
        const merged = new Date(p.merged_at);
        if (now - merged.getTime() < 7 * 86400000) {
          buckets[merged.getDay()].merged++;
        }
      }
    });
    return buckets;
  }, [pulls, now]);

  const maxPR = useMemo(() =>
    Math.max(1, ...prChartData.flatMap((d) => [d.merged, d.opened])),
    [prChartData]
  );

  // Commit heatmap (last 52 weeks)
  const heatmap = useMemo(() => {
    const data: number[][] = [];
    const todayDate = new Date();
    const todayDay = todayDate.getDay();
    const startDate = new Date(todayDate);
    startDate.setDate(startDate.getDate() - (52 * 7 + todayDay));

    for (let week = 0; week < 52; week++) {
      const row: number[] = [];
      for (let day = 0; day < 7; day++) {
        const d = new Date(startDate);
        d.setDate(d.getDate() + week * 7 + day);
        const dateStr = d.toISOString().split("T")[0];
        const count = commits.filter((c) => c.authored_at.startsWith(dateStr)).length;
        if (count === 0) row.push(0);
        else if (count <= 2) row.push(1);
        else if (count <= 5) row.push(2);
        else if (count <= 10) row.push(3);
        else row.push(4);
      }
      data.push(row);
    }
    return data;
  }, [commits]);

  const HEATMAP_COLORS = ["#f1f5f9", "#bbf7d0", "#4ade80", "#16a34a", "#15803d"];

  // Contributor search
  const filteredContributors = useMemo(() => {
    if (!search) return contributors;
    const q = search.toLowerCase();
    return contributors.filter((c) => c.login.toLowerCase().includes(q));
  }, [contributors, search]);

  // Recent activity from commits + PRs
  const recentActivity = useMemo(() => {
    const items: { id: string; user: string; avatar: string; action: string; target: string; time: string; type: "commit" | "pr"; sortTime: number }[] = [];
    commits.slice(0, 10).forEach((c, i) => {
      items.push({
        id: `c-${i}`,
        user: c.author_login,
        avatar: avatarInitials(c.author_login),
        action: "committed",
        target: c.message.split("\n")[0].slice(0, 60),
        time: formatRelative(c.authored_at),
        type: "commit",
        sortTime: new Date(c.authored_at).getTime(),
      });
    });
    pulls
      .filter((p) => p.merged)
      .sort((a, b) => new Date(b.merged_at!).getTime() - new Date(a.merged_at!).getTime())
      .slice(0, 5)
      .forEach((p, i) => {
        items.push({
          id: `pr-${i}`,
          user: p.author_login,
          avatar: avatarInitials(p.author_login),
          action: "merged PR",
          target: `#${p.number} — ${p.title.slice(0, 50)}`,
          time: formatRelative(p.merged_at!),
          type: "pr",
          sortTime: new Date(p.merged_at!).getTime(),
        });
      });
    items.sort((a, b) => b.sortTime - a.sortTime);
    return items.slice(0, 10);
  }, [commits, pulls]);

  const timeRanges: TimeRange[] = ["7D", "30D"];

  // ─── Loading / empty states ──────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3 text-muted">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm">Loading analytics…</p>
        </div>
      </div>
    );
  }

  if (!repoId) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center">
          <BarChart3 className="w-10 h-10 text-gray-300 mx-auto mb-2" />
          <p className="text-sm text-muted">No repository linked to this project yet.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-350 mx-auto space-y-6">
      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-primary" />
            Contribution Analytics
          </h1>
          <p className="text-sm text-muted mt-1">
            Track contributor activity, merge velocity, and code ownership trends.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search contributors…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 pr-4 py-2 w-56 text-sm rounded-lg bg-white border border-border text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
          <button onClick={loadData} className="p-2 rounded-lg border border-border hover:bg-gray-50 transition" title="Refresh">
            <RefreshCw className="w-4 h-4 text-muted" />
          </button>
        </div>
      </div>

      {/* ── Team Velocity Header + Time Range ── */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-foreground">Team Velocity</h2>
          <p className="text-sm text-muted">Real-time insights from your repository data.</p>
        </div>
        <div className="flex items-center bg-white border border-border rounded-lg overflow-hidden">
          {timeRanges.map((tr) => (
            <button
              key={tr}
              onClick={() => setTimeRange(tr)}
              className={`px-4 py-2 text-sm font-medium transition-colors ${
                timeRange === tr
                  ? "bg-primary text-white"
                  : "text-muted hover:text-foreground hover:bg-gray-50"
              }`}
            >
              {tr}
            </button>
          ))}
        </div>
      </div>

      {/* ══════════ STAT CARDS ══════════ */}
      <div className="grid grid-cols-4 gap-4">
        <StatCard
          icon={GitCommit}
          label="Total Commits"
          value={recentCommits.length.toLocaleString()}
          delta={`${commitsDelta >= 0 ? "+" : ""}${commitsDelta}%`}
          positive={commitsDelta >= 0}
        />
        <StatCard
          icon={Users}
          label="Active Contributors"
          value={String(uniqueContributors)}
          delta={`${contributors.length} total`}
          positive={true}
        />
        <StatCard
          icon={Clock}
          label="Avg. Merge Time"
          value={`${avgMergeHrs} hrs`}
          delta={`${mergedPRs.length} PRs merged`}
          positive={avgMergeHrs <= 24}
        />
        <StatCard
          icon={RefreshCw}
          label="Code Churn Rate"
          value={`${churnPct}%`}
          delta={`${totalAdditions}+ / ${totalDeletions}-`}
          positive={churnPct <= 30}
        />
      </div>

      {/* ══════════ HEATMAP + TOP CONTRIBUTORS ══════════ */}
      <div className="grid grid-cols-3 gap-5">
        {/* Contribution Heatmap */}
        <div className="col-span-2 bg-white rounded-2xl border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Contribution Heatmap</h3>
              <p className="text-xs text-muted">Daily commit density across all branches</p>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-muted">
              Less
              {HEATMAP_COLORS.map((c, i) => (
                <div key={i} className="w-3 h-3 rounded-sm" style={{ backgroundColor: c }} />
              ))}
              More
            </div>
          </div>

          <div className="flex gap-0.75 overflow-x-auto pb-2">
            <div className="flex flex-col gap-0.75 mr-1 shrink-0">
              {["Mon", "", "Wed", "", "Fri", "", ""].map((d, i) => (
                <div key={i} className="h-2.75 flex items-center">
                  <span className="text-[9px] text-muted w-6 text-right">{d}</span>
                </div>
              ))}
            </div>
            {heatmap.map((week, wi) => (
              <div key={wi} className="flex flex-col gap-0.75">
                {week.map((val, di) => (
                  <div
                    key={di}
                    className="w-2.75 h-2.75 rounded-sm"
                    style={{ backgroundColor: HEATMAP_COLORS[val] }}
                    title={`${val} intensity`}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>

        {/* Top Contributors */}
        <div className="bg-white rounded-2xl border border-border p-6 flex flex-col">
          <h3 className="text-sm font-semibold text-foreground mb-4">Top Contributors</h3>
          <div className="space-y-3.5 flex-1">
            {filteredContributors.length === 0 ? (
              <p className="text-xs text-muted text-center py-4">No contributors found.</p>
            ) : (
              filteredContributors.slice(0, 5).map((c) => (
                <div key={c.login} className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-linear-to-br from-primary/80 to-primary flex items-center justify-center shrink-0">
                    <span className="text-[10px] font-bold text-white">{avatarInitials(c.login)}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{c.login}</p>
                    <p className="text-[10px] text-muted">{(c.pct_share ?? 0).toFixed(1)}% of commits</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-primary">{c.commit_count}</p>
                    <p className="text-[9px] text-muted">commits</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ══════════ PR VELOCITY CHART ══════════ */}
      <div className="bg-white rounded-2xl border border-border p-6">
        <div className="flex items-center justify-between mb-1">
          <div>
            <h3 className="text-sm font-semibold text-foreground">PR Merge Velocity</h3>
            <p className="text-xs text-muted">Open vs. Merged PRs (last 7 days)</p>
          </div>
          <div className="flex items-center gap-4 text-xs text-muted">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-primary" />
              Merged
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-gray-300" />
              Opened
            </span>
          </div>
        </div>

        <div className="mt-6 flex items-end justify-between gap-2 h-44">
          {prChartData.map((d) => (
            <div key={d.day} className="flex-1 flex flex-col items-center gap-1">
              <div className="w-full flex items-end justify-center gap-1" style={{ height: "160px" }}>
                <div
                  className="w-5 bg-primary rounded-t-sm transition-all duration-300"
                  style={{ height: `${(d.merged / maxPR) * 140}px` }}
                  title={`${d.merged} merged`}
                />
                <div
                  className="w-5 bg-gray-200 rounded-t-sm transition-all duration-300"
                  style={{ height: `${(d.opened / maxPR) * 140}px` }}
                  title={`${d.opened} opened`}
                />
              </div>
              <span className="text-[10px] text-muted">{d.day}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ══════════ RECENT ACTIVITY ══════════ */}
      {recentActivity.length > 0 && (
        <div>
          <h3 className="text-lg font-bold text-foreground mb-3">Recent Activity</h3>
          <div className="bg-white rounded-2xl border border-border divide-y divide-border">
            {recentActivity.map((item) => {
              const typeColor =
                item.type === "commit" ? "bg-emerald-100 text-emerald-700" :
                "bg-blue-100 text-blue-700";
              const typeLabel = item.type === "commit" ? "Commit" : "PR";
              return (
                <div key={item.id} className="flex items-center gap-4 px-5 py-3.5 hover:bg-gray-50/50 transition-colors">
                  <div className="w-8 h-8 rounded-full bg-linear-to-br from-primary/80 to-primary flex items-center justify-center shrink-0">
                    <span className="text-[9px] font-bold text-white">{item.avatar}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-foreground">
                      <span className="font-medium">{item.user}</span>
                      <span className="text-muted"> {item.action} </span>
                      <span className="font-medium text-primary truncate">{item.target}</span>
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${typeColor}`}>{typeLabel}</span>
                  <span className="text-[11px] text-muted shrink-0 w-20 text-right">{item.time}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ══════════ BRANCH TREE ══════════ */}
      {branches.length > 0 && (
        <div className="bg-white rounded-2xl border border-border p-6">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-primary" />
                Repo Intelligence — Branch Tree
              </h3>
              <p className="text-xs text-muted mt-0.5">{branches.length} branch{branches.length !== 1 ? "es" : ""} across this repository</p>
            </div>
            <div className="flex items-center gap-3 text-[10px] text-muted">
              {(["main", "feature", "fix", "release", "hotfix", "chore", "other"] as const).map((t) => (
                <span key={t} className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: BRANCH_COLORS[t] }} />
                  {t}
                </span>
              ))}
            </div>
          </div>
          <BranchTree branches={branches} />
        </div>
      )}

      {/* ══════════ AI INSIGHT BANNER ══════════ */}
      {velocity && (
        <div className="bg-linear-to-r from-primary/5 to-violet-50 border border-primary/20 rounded-2xl p-5 flex items-start gap-4">
          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
            <BarChart3 className="w-5 h-5 text-primary" />
          </div>
          <div>
            <p className="text-sm font-semibold text-primary mb-0.5">✦ AI Insight</p>
            <p className="text-sm text-foreground leading-relaxed">
              {recentCommits.length} commits in the last {timeRange === "7D" ? "7 days" : "30 days"} from {uniqueContributors} contributor{uniqueContributors !== 1 ? "s" : ""}.
              {mergedPRs.length > 0 && ` ${mergedPRs.length} PRs merged with an avg merge time of ${avgMergeHrs} hours.`}
              {velocity.burst_windows?.length > 0 && ` Burst activity detected: ${velocity.burst_windows.join(", ")}.`}
              {velocity.dormant_days > 0 && ` ${velocity.dormant_days} dormant day${velocity.dormant_days > 1 ? "s" : ""} detected.`}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────

function avatarInitials(login: string): string {
  if (!login) return "??";
  const parts = login.replace("-", " ").replace("_", " ").split(" ");
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return login.slice(0, 2).toUpperCase();
}

function formatRelative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ─── Branch tree helpers ─────────────────────────────────────

type BranchType = "main" | "feature" | "fix" | "release" | "hotfix" | "chore" | "other";

const BRANCH_COLORS: Record<BranchType, string> = {
  main:    "#6366f1",  // indigo — primary trunk
  feature: "#22c55e",  // green
  fix:     "#f59e0b",  // amber
  release: "#3b82f6",  // blue
  hotfix:  "#ef4444",  // red
  chore:   "#94a3b8",  // slate
  other:   "#cbd5e1",  // light slate
};

function classifyBranch(name: string): BranchType {
  const n = name.toLowerCase();
  if (n === "main" || n === "master" || n === "trunk" || n === "develop" || n === "dev") return "main";
  if (n.startsWith("feature/") || n.startsWith("feat/") || n.startsWith("f/")) return "feature";
  if (n.startsWith("fix/") || n.startsWith("bugfix/") || n.startsWith("bug/") || n.startsWith("patch/")) return "fix";
  if (n.startsWith("release/") || n.startsWith("rel/")) return "release";
  if (n.startsWith("hotfix/") || n.startsWith("hf/")) return "hotfix";
  if (n.startsWith("chore/") || n.startsWith("docs/") || n.startsWith("test/") || n.startsWith("ci/") || n.startsWith("refactor/")) return "chore";
  return "other";
}

function BranchNode({ branch, isLast, depth }: { branch: BranchDTO; isLast: boolean; depth: number }) {
  const type = classifyBranch(branch.name);
  const color = BRANCH_COLORS[type];
  const shortSha = branch.sha.slice(0, 7);

  return (
    <div className="flex items-start">
      {/* Connector lines */}
      {depth > 0 && (
        <div className="relative shrink-0" style={{ width: 24 * depth }}>
          <div
            className="absolute top-0 bottom-0 border-l border-border"
            style={{ left: 24 * (depth - 1) + 11 }}
          />
          <div
            className="absolute border-b border-border"
            style={{ left: 24 * (depth - 1) + 11, top: 14, width: 13 }}
          />
          {!isLast && (
            <div
              className="absolute border-l border-border"
              style={{ left: 24 * (depth - 1) + 11, top: 14, bottom: 0 }}
            />
          )}
        </div>
      )}

      {/* Node */}
      <div className="flex items-center gap-2 py-1.5 px-2 rounded-lg hover:bg-gray-50 transition-colors flex-1 min-w-0 group">
        {/* Dot */}
        <div
          className="w-3 h-3 rounded-full shrink-0 ring-2 ring-white shadow-sm"
          style={{ backgroundColor: color }}
        />

        {/* Branch icon */}
        <GitBranch className="w-3.5 h-3.5 shrink-0" style={{ color }} />

        {/* Name */}
        <span className="text-sm font-medium text-foreground truncate">{branch.name}</span>

        {/* Protected badge */}
        {branch.is_protected && (
          <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 text-amber-700 shrink-0">
            <ShieldCheck className="w-2.5 h-2.5" />
            protected
          </span>
        )}

        {/* SHA chip */}
        <span className="ml-auto text-[10px] font-mono text-muted bg-gray-100 px-1.5 py-0.5 rounded shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
          {shortSha}
        </span>
      </div>
    </div>
  );
}

function BranchTree({ branches }: { branches: BranchDTO[] }) {
  // Sort: main/master first, then by type, then alpha
  const typeOrder: BranchType[] = ["main", "feature", "fix", "release", "hotfix", "chore", "other"];
  const sorted = [...branches].sort((a, b) => {
    const ta = typeOrder.indexOf(classifyBranch(a.name));
    const tb = typeOrder.indexOf(classifyBranch(b.name));
    if (ta !== tb) return ta - tb;
    return a.name.localeCompare(b.name);
  });

  // Group by type for visual sections
  const groups = typeOrder.reduce<Record<BranchType, BranchDTO[]>>((acc, t) => {
    acc[t] = sorted.filter((b) => classifyBranch(b.name) === t);
    return acc;
  }, {} as Record<BranchType, BranchDTO[]>);

  return (
    <div className="space-y-1">
      {typeOrder.map((type) => {
        const group = groups[type];
        if (group.length === 0) return null;
        return (
          <div key={type}>
            {/* Group header */}
            <div className="flex items-center gap-2 px-2 py-1 mb-0.5">
              <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: BRANCH_COLORS[type] }} />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">{type}</span>
              <span className="text-[10px] text-muted bg-gray-100 rounded-full px-1.5">{group.length}</span>
              <div className="flex-1 border-t border-border" />
            </div>
            {/* Branches in group */}
            {group.map((branch, i) => (
              <BranchNode
                key={branch.name}
                branch={branch}
                isLast={i === group.length - 1}
                depth={type === "main" ? 0 : 1}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}


function StatCard({ icon: Icon, label, value, delta, positive }: {
  icon: React.ElementType;
  label: string;
  value: string;
  delta: string;
  positive: boolean;
}) {
  return (
    <div className="bg-white rounded-2xl border border-border p-5">
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs text-muted font-medium">{label}</span>
        <Icon className="w-4 h-4 text-muted" />
      </div>
      <div className="flex items-end gap-2">
        <span className="text-2xl font-bold text-foreground">{value}</span>
        <span className={`text-xs font-medium flex items-center gap-0.5 mb-0.5 ${positive ? "text-emerald-600" : "text-red-500"}`}>
          {positive ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
          {delta}
        </span>
      </div>
    </div>
  );
}
