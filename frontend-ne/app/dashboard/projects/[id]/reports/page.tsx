"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  PieChart,
  TrendingUp,
  TrendingDown,
  Activity,
  Bug,
  CheckCircle2,
  Users,
  GitCommit,
  GitPullRequest,
  Target,
  AlertCircle,
  Download,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import { useState, useEffect } from "react";
import {
  fetchTasks,
  fetchCommits,
  fetchIssues,
  fetchPulls,
  fetchContributors,
  TaskDTO,
  CommitDTO,
  IssueDTO,
  PullRequestDTO,
  ContributorDTO,
} from "@/lib/api";

// ─── Types ──────────────────────────────────────────────────

type ReportTab = "sprint" | "velocity" | "issues" | "team" | "prs";

// ─── Commit grouping helper ──────────────────────────────────

function isoWeek(dateStr: string): string {
  const d = new Date(dateStr);
  const jan4 = new Date(d.getFullYear(), 0, 4);
  const week = Math.ceil(((d.getTime() - jan4.getTime()) / 86400000 + jan4.getDay() + 1) / 7);
  return `W${week}`;
}

function groupCommitsByWeek(commits: CommitDTO[]): { week: string; commits: number; additions: number; deletions: number }[] {
  const map = new Map<string, { commits: number; additions: number; deletions: number }>();
  for (const c of commits) {
    const w = isoWeek(c.authored_at);
    const entry = map.get(w) ?? { commits: 0, additions: 0, deletions: 0 };
    entry.commits++;
    entry.additions += c.additions;
    entry.deletions += c.deletions;
    map.set(w, entry);
  }
  return Array.from(map.entries())
    .map(([week, val]) => ({ week, ...val }))
    .sort((a, b) => a.week.localeCompare(b.week));
}



// ─── Helper: SVG bar/line charts ────────────────────────────

function BarChart({ data, barKey, barColor, maxVal, labels, secondBarKey, secondBarColor, height = 180 }: {
  data: Record<string, number | string>[];
  barKey: string;
  barColor: string;
  maxVal: number;
  labels: string;
  secondBarKey?: string;
  secondBarColor?: string;
  height?: number;
}) {
  const barWidth = secondBarKey ? 16 : 28;
  const gap = secondBarKey ? 4 : 0;
  const groupWidth = secondBarKey ? (barWidth * 2 + gap) : barWidth;
  const spacing = Math.max(12, (700 - data.length * groupWidth) / (data.length + 1));
  const svgWidth = data.length * (groupWidth + spacing) + spacing;

  return (
    <div className="overflow-x-auto">
      <svg width={svgWidth} height={height + 30} viewBox={`0 0 ${svgWidth} ${height + 30}`}>
        {data.map((d, i) => {
          const x = spacing + i * (groupWidth + spacing);
          const v1 = Number(d[barKey]);
          const h1 = (v1 / maxVal) * height;
          return (
            <g key={i}>
              <rect x={x} y={height - h1} width={barWidth} height={h1} rx={4} fill={barColor} opacity={0.85} />
              {secondBarKey && secondBarColor && (
                <rect x={x + barWidth + gap} y={height - (Number(d[secondBarKey]) / maxVal) * height} width={barWidth} height={(Number(d[secondBarKey]) / maxVal) * height} rx={4} fill={secondBarColor} opacity={0.85} />
              )}
              <text x={x + groupWidth / 2} y={height + 18} textAnchor="middle" className="text-[10px]" fill="#94a3b8">
                {String(d[labels])}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function LineChart({ data, lines, maxVal, labelKey, height = 180 }: {
  data: Record<string, number | string | null>[];
  lines: { key: string; color: string; dashed?: boolean }[];
  maxVal: number;
  labelKey: string;
  height?: number;
}) {
  const padding = 30;
  const w = data.length * 52 + padding * 2;
  const usableH = height - 10;

  const toX = (i: number) => padding + i * ((w - padding * 2) / (data.length - 1));
  const toY = (v: number) => usableH - (v / maxVal) * (usableH - 10) + 5;

  return (
    <div className="overflow-x-auto">
      <svg width={w} height={height + 30} viewBox={`0 0 ${w} ${height + 30}`}>
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={padding} x2={w - padding} y1={toY(maxVal * f)} y2={toY(maxVal * f)} stroke="#e2e8f0" strokeWidth={1} />
        ))}
        {/* Lines */}
        {lines.map((line) => {
          const points = data
            .map((d, i) => ({ x: toX(i), y: d[line.key] != null ? toY(Number(d[line.key])) : null }))
            .filter((p) => p.y !== null) as { x: number; y: number }[];
          const pathD = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
          return (
            <g key={line.key}>
              <path d={pathD} fill="none" stroke={line.color} strokeWidth={2.5} strokeDasharray={line.dashed ? "6 4" : undefined} strokeLinecap="round" strokeLinejoin="round" />
              {points.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={3.5} fill="white" stroke={line.color} strokeWidth={2} />
              ))}
            </g>
          );
        })}
        {/* X labels */}
        {data.map((d, i) => (
          <text key={i} x={toX(i)} y={height + 18} textAnchor="middle" className="text-[10px]" fill="#94a3b8">
            {String(d[labelKey])}
          </text>
        ))}
      </svg>
    </div>
  );
}

function DonutChart({ segments, total, label, size = 140 }: {
  segments: { name: string; value: number; color: string }[];
  total: number;
  label: string;
  size?: number;
}) {
  const r = (size - 36) / 2;
  const circumference = 2 * Math.PI * r;

  // Pre-compute cumulative offsets
  const segmentsWithOffset = segments.reduce<{ name: string; value: number; color: string; offset: number }[]>((acc, seg) => {
    const prevTotal = acc.reduce((s, a) => s + a.value, 0);
    acc.push({ ...seg, offset: prevTotal });
    return acc;
  }, []);

  return (
    <div className="flex items-center gap-6">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox={`0 0 ${size} ${size}`} className="w-full h-full -rotate-90">
          {segmentsWithOffset.map((seg) => {
            const pct = seg.value / total;
            const offset = (seg.offset / total) * circumference;
            const length = pct * circumference;
            return (
              <circle
                key={seg.name}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={seg.color}
                strokeWidth={18}
                strokeDasharray={`${length} ${circumference - length}`}
                strokeDashoffset={-offset}
                strokeLinecap="butt"
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-bold text-foreground">{total}</span>
          <span className="text-[9px] text-muted uppercase tracking-wider font-semibold">{label}</span>
        </div>
      </div>
      <div className="space-y-2">
        {segments.map((seg) => (
          <div key={seg.name} className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: seg.color }} />
            <span className="text-xs text-foreground">{seg.name}</span>
            <span className="text-xs font-bold text-foreground ml-auto pl-3">{seg.value}</span>
            <span className="text-[10px] text-muted">({Math.round((seg.value / total) * 100)}%)</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StackedBar({ items, max }: { items: { label: string; segments: { value: number; color: string }[]; total: number }[]; max: number }) {
  return (
    <div className="space-y-3">
      {items.map((item) => (
        <div key={item.label}>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-foreground font-medium">{item.label}</span>
            <span className="text-muted">{item.total}</span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden bg-gray-100">
            {item.segments.map((seg, i) => (
              <div
                key={i}
                className="h-full transition-all"
                style={{ width: `${(seg.value / max) * 100}%`, backgroundColor: seg.color }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Component ──────────────────────────────────────────────

export default function ReportsPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);
  const repoId = project?.repo_id;

  const [activeTab, setActiveTab] = useState<ReportTab>("sprint");

  // ── Data state ──────────────────────────────────────────────
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [commits, setCommits] = useState<CommitDTO[]>([]);
  const [issues, setIssues] = useState<IssueDTO[]>([]);
  const [pulls, setPulls] = useState<PullRequestDTO[]>([]);
  const [contributors, setContributors] = useState<ContributorDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token || !projectId) return;
    setLoading(true);
    setError(null);

    const fetches: Promise<void>[] = [
      fetchTasks(projectId, token).then(setTasks).catch(() => setTasks([])),
    ];

    if (repoId) {
      fetches.push(
        fetchCommits(repoId, token, 80).then(setCommits).catch(() => setCommits([])),
        fetchIssues(repoId, token).then(setIssues).catch(() => setIssues([])),
        fetchPulls(repoId, token).then(setPulls).catch(() => setPulls([])),
        fetchContributors(repoId, token, 30).then(setContributors).catch(() => setContributors([]))
      );
    }

    Promise.all(fetches).finally(() => setLoading(false));
  }, [projectId, repoId, token]);

  const tabs: { key: ReportTab; label: string; icon: React.ElementType }[] = [
    { key: "sprint", label: "Sprint / Tasks", icon: Target },
    { key: "velocity", label: "Velocity", icon: Activity },
    { key: "issues", label: "Issues", icon: Bug },
    { key: "team", label: "Contributors", icon: Users },
    { key: "prs", label: "Pull Requests", icon: GitPullRequest },
  ];

  // ── Computed task stats ─────────────────────────────────────
  const tasksByStatus = {
    todo: tasks.filter((t) => t.status === "todo").length,
    inProgress: tasks.filter((t) => t.status === "in-progress").length,
    review: tasks.filter((t) => t.status === "review").length,
    done: tasks.filter((t) => t.status === "done").length,
  };
  const tasksByPriority = {
    critical: tasks.filter((t) => t.priority === "critical").length,
    high: tasks.filter((t) => t.priority === "high").length,
    medium: tasks.filter((t) => t.priority === "medium").length,
    low: tasks.filter((t) => t.priority === "low").length,
  };
  const totalPoints = tasks.reduce((a, t) => a + (t.story_points ?? 0), 0);
  const donePoints = tasks.filter((t) => t.status === "done").reduce((a, t) => a + (t.story_points ?? 0), 0);

  // ── Computed issue stats ─────────────────────────────────────
  const openIssues = issues.filter((i) => i.state === "open").length;
  const closedIssues = issues.filter((i) => i.state === "closed").length;

  // ── Computed PR stats ───────────────────────────────────────
  const openPRs = pulls.filter((p) => p.state === "open" && !p.merged).length;
  const mergedPRs = pulls.filter((p) => p.merged).length;
  const closedPRs = pulls.filter((p) => p.state === "closed" && !p.merged).length;

  // ── Commit velocity by week ─────────────────────────────────
  const weeklyCommits = groupCommitsByWeek(commits);
  const maxWeeklyCommits = Math.max(...weeklyCommits.map((w) => w.commits), 1);
  const totalAdditions = commits.reduce((a, c) => a + c.additions, 0);
  const totalDeletions = commits.reduce((a, c) => a + c.deletions, 0);

  return (
    <div className="max-w-350 mx-auto space-y-6">
      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <PieChart className="w-6 h-6 text-primary" />
            Reports &amp; Analytics
          </h1>
          <p className="text-sm text-muted mt-1">
            Real data for {project?.name || "this project"} — tasks, commits, issues, PRs, and contributors
          </p>
        </div>
        <button className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors">
          <Download className="w-4 h-4" />
          Export PDF
        </button>
      </div>

      {/* ── Quick Stats ── */}
      <div className="grid grid-cols-5 gap-3">
        <MiniStat icon={Target} label="Tasks" value={String(tasks.length)} delta={`${tasksByStatus.done} done`} positive={tasksByStatus.done > 0} />
        <MiniStat icon={GitCommit} label="Commits" value={String(commits.length)} delta={`${totalAdditions.toLocaleString()} additions`} positive />
        <MiniStat icon={Bug} label="Open Issues" value={String(openIssues)} delta={`${closedIssues} closed`} positive={openIssues === 0} />
        <MiniStat icon={GitPullRequest} label="Open PRs" value={String(openPRs)} delta={`${mergedPRs} merged`} positive={mergedPRs > 0} />
        <MiniStat icon={Users} label="Contributors" value={String(contributors.length)} delta="last 30 days" positive />
      </div>

      {/* ── Loading / No repo ── */}
      {loading && (
        <div className="flex items-center justify-center py-12 text-muted gap-2">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="text-sm">Loading analytics…</span>
        </div>
      )}

      {!loading && !repoId && (
        <div className="flex flex-col items-center justify-center py-12 bg-amber-50 border border-amber-200 rounded-2xl text-center">
          <AlertTriangle className="w-8 h-8 text-amber-500 mb-2" />
          <p className="text-sm font-semibold text-amber-800">No repository linked</p>
          <p className="text-xs text-amber-700 mt-1">
            Link a GitHub repository in the project settings to see commit, issue, PR, and contributor data.
          </p>
        </div>
      )}

      {!loading && (
        <>
          {/* ── Tabs ── */}
          <div className="flex items-center gap-1 border-b border-border">
            {tabs.map((tab) => {
              const TIcon = tab.icon;
              return (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
                    activeTab === tab.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <TIcon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* ═══════════════════════════════════════
              SPRINT / TASKS TAB
             ═══════════════════════════════════════ */}
          {activeTab === "sprint" && (
            <div className="space-y-5">
              {tasks.length === 0 ? (
                <EmptyState icon={Target} message="No tasks yet" sub="Create tasks in the Operations board to see sprint analytics here." />
              ) : (
                <>
                  {/* Story points summary */}
                  <div className="grid grid-cols-4 gap-4">
                    <div className="bg-white rounded-2xl border border-border p-5 col-span-2">
                      <p className="text-xs text-muted font-medium mb-1">Story Points</p>
                      <p className="text-3xl font-bold text-foreground">{donePoints} <span className="text-base font-normal text-muted">/ {totalPoints} pts</span></p>
                      <div className="h-2 bg-gray-100 rounded-full mt-3">
                        <div className="h-full bg-primary rounded-full" style={{ width: totalPoints ? `${(donePoints / totalPoints) * 100}%` : "0%" }} />
                      </div>
                      <p className="text-xs text-muted mt-1">{totalPoints ? Math.round((donePoints / totalPoints) * 100) : 0}% complete</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted font-medium mb-2">In Progress</p>
                      <p className="text-3xl font-bold text-blue-600">{tasksByStatus.inProgress}</p>
                      <p className="text-xs text-muted mt-1">+ {tasksByStatus.review} in review</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted font-medium mb-2">Critical / High</p>
                      <p className="text-3xl font-bold text-red-500">{tasksByPriority.critical + tasksByPriority.high}</p>
                      <p className="text-xs text-muted mt-1">need attention</p>
                    </div>
                  </div>

                  {/* Status + Priority donuts */}
                  <div className="grid grid-cols-2 gap-5">
                    <div className="bg-white rounded-2xl border border-border p-6">
                      <h3 className="text-sm font-semibold text-foreground mb-4">Tasks by Status</h3>
                      <DonutChart
                        segments={[
                          { name: "Todo", value: tasksByStatus.todo, color: "#94a3b8" },
                          { name: "In Progress", value: tasksByStatus.inProgress, color: "#3b82f6" },
                          { name: "Review", value: tasksByStatus.review, color: "#f59e0b" },
                          { name: "Done", value: tasksByStatus.done, color: "#10b981" },
                        ].filter((s) => s.value > 0)}
                        total={tasks.length}
                        label="Tasks"
                        size={130}
                      />
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-6">
                      <h3 className="text-sm font-semibold text-foreground mb-4">Tasks by Priority</h3>
                      <DonutChart
                        segments={[
                          { name: "Critical", value: tasksByPriority.critical, color: "#ef4444" },
                          { name: "High", value: tasksByPriority.high, color: "#f97316" },
                          { name: "Medium", value: tasksByPriority.medium, color: "#f59e0b" },
                          { name: "Low", value: tasksByPriority.low, color: "#10b981" },
                        ].filter((s) => s.value > 0)}
                        total={tasks.length}
                        label="Tasks"
                        size={130}
                      />
                    </div>
                  </div>

                  {/* Recent tasks table */}
                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">All Tasks</h3>
                    <div className="space-y-2">
                      {tasks.slice(0, 20).map((t) => (
                        <div key={t.id} className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-gray-50 transition-colors">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${
                            t.priority === "critical" ? "bg-red-500" : t.priority === "high" ? "bg-orange-500" : t.priority === "medium" ? "bg-amber-400" : "bg-emerald-400"
                          }`} />
                          <span className="flex-1 text-sm text-foreground truncate">{t.title}</span>
                          {t.assignee && <span className="text-xs text-muted">{t.assignee}</span>}
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                            t.status === "done" ? "bg-emerald-100 text-emerald-700" :
                            t.status === "in-progress" ? "bg-blue-100 text-blue-700" :
                            t.status === "review" ? "bg-amber-100 text-amber-700" :
                            "bg-gray-100 text-gray-600"
                          }`}>{t.status}</span>
                          {t.story_points > 0 && <span className="text-xs text-muted">{t.story_points}pt</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ═══════════════════════════════════════
              VELOCITY (COMMITS) TAB
             ═══════════════════════════════════════ */}
          {activeTab === "velocity" && (
            <div className="space-y-5">
              {!repoId ? (
                <NoRepo />
              ) : commits.length === 0 ? (
                <EmptyState icon={GitCommit} message="No commits found" sub="Commits will appear here once the repository is synced." />
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-4">
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Total Commits</p>
                      <p className="text-3xl font-bold text-foreground">{commits.length}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Lines Added</p>
                      <p className="text-3xl font-bold text-emerald-600">+{totalAdditions.toLocaleString()}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Lines Removed</p>
                      <p className="text-3xl font-bold text-red-500">-{totalDeletions.toLocaleString()}</p>
                    </div>
                  </div>

                  {weeklyCommits.length > 1 && (
                    <div className="bg-white rounded-2xl border border-border p-6">
                      <h3 className="text-sm font-semibold text-foreground mb-4">Commits per Week</h3>
                      <BarChart
                        data={weeklyCommits.map((w) => ({ ...w, label: w.week }))}
                        barKey="commits"
                        barColor="#2563eb"
                        maxVal={maxWeeklyCommits + 1}
                        labels="week"
                        height={200}
                      />
                    </div>
                  )}

                  {/* Recent commits */}
                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Recent Commits</h3>
                    <div className="space-y-2">
                      {commits.slice(0, 20).map((c) => (
                        <div key={c.sha} className="flex items-start gap-3 px-3 py-2 rounded-xl hover:bg-gray-50 transition-colors">
                          <GitCommit className="w-3.5 h-3.5 text-muted mt-0.5 shrink-0" />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground truncate">{c.message.split("\n")[0]}</p>
                            <p className="text-[10px] text-muted">{c.author_login} · {new Date(c.authored_at).toLocaleDateString()}</p>
                          </div>
                          <div className="text-[10px] text-right shrink-0">
                            <span className="text-emerald-600">+{c.additions}</span>
                            {" / "}
                            <span className="text-red-500">-{c.deletions}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ═══════════════════════════════════════
              ISSUES TAB
             ═══════════════════════════════════════ */}
          {activeTab === "issues" && (
            <div className="space-y-5">
              {!repoId ? (
                <NoRepo />
              ) : issues.length === 0 ? (
                <EmptyState icon={Bug} message="No issues found" sub="Issues will appear here once the repository is synced." />
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-4">
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Total Issues</p>
                      <p className="text-3xl font-bold text-foreground">{issues.length}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Open</p>
                      <p className="text-3xl font-bold text-amber-500">{openIssues}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Closed</p>
                      <p className="text-3xl font-bold text-emerald-600">{closedIssues}</p>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Issues by State</h3>
                    <DonutChart
                      segments={[
                        { name: "Open", value: openIssues, color: "#f59e0b" },
                        { name: "Closed", value: closedIssues, color: "#10b981" },
                      ].filter((s) => s.value > 0)}
                      total={issues.length}
                      label="Issues"
                      size={140}
                    />
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Recent Issues</h3>
                    <div className="space-y-2">
                      {issues.slice(0, 20).map((issue) => (
                        <div key={issue.number} className="flex items-start gap-3 px-3 py-2 rounded-xl hover:bg-gray-50 transition-colors">
                          <AlertCircle className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${issue.state === "open" ? "text-amber-500" : "text-emerald-500"}`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground truncate">#{issue.number} {issue.title}</p>
                            <p className="text-[10px] text-muted">
                              by {issue.author_login}
                              {issue.assignee_login && ` · assigned to ${issue.assignee_login}`}
                              {" · "}{new Date(issue.created_at).toLocaleDateString()}
                            </p>
                          </div>
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                            issue.state === "open" ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"
                          }`}>{issue.state}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ═══════════════════════════════════════
              CONTRIBUTORS TAB
             ═══════════════════════════════════════ */}
          {activeTab === "team" && (
            <div className="space-y-5">
              {!repoId ? (
                <NoRepo />
              ) : contributors.length === 0 ? (
                <EmptyState icon={Users} message="No contributor data" sub="Contributor analytics will appear here once the repository is synced." />
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-4">
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Contributors</p>
                      <p className="text-3xl font-bold text-foreground">{contributors.length}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Total Commits</p>
                      <p className="text-3xl font-bold text-primary">{contributors.reduce((a, c) => a + c.commit_count, 0)}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Net Lines (last 30d)</p>
                      <p className="text-3xl font-bold text-emerald-600">
                        +{contributors.reduce((a, c) => a + c.additions - c.deletions, 0).toLocaleString()}
                      </p>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <div className="flex items-center justify-between mb-4">
                      <h3 className="text-sm font-semibold text-foreground">Contribution Share (last 30 days)</h3>
                    </div>
                    <DonutChart
                      segments={contributors.slice(0, 8).map((c, i) => ({
                        name: c.login,
                        value: c.commit_count,
                        color: ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#f97316", "#84cc16"][i % 8],
                      }))}
                      total={contributors.reduce((a, c) => a + c.commit_count, 0)}
                      label="Commits"
                      size={140}
                    />
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Contributor Leaderboard</h3>
                    <div className="space-y-3">
                      {contributors.map((c, i) => {
                        const maxCommits = contributors[0]?.commit_count || 1;
                        return (
                          <div key={c.login} className="flex items-center gap-3">
                            <span className="w-5 text-xs text-muted font-bold text-right">{i + 1}</span>
                            <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                              <span className="text-[10px] font-bold text-primary uppercase">{c.login.slice(0, 2)}</span>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-foreground">{c.login}</p>
                              <div className="flex items-center gap-2 mt-0.5">
                                <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                                  <div className="h-full bg-primary rounded-full" style={{ width: `${(c.commit_count / maxCommits) * 100}%` }} />
                                </div>
                              </div>
                            </div>
                            <div className="text-right text-xs shrink-0">
                              <p className="font-bold text-foreground">{c.commit_count} commits</p>
                              <p className="text-muted">
                                <span className="text-emerald-600">+{c.additions.toLocaleString()}</span>
                                {" / "}
                                <span className="text-red-500">-{c.deletions.toLocaleString()}</span>
                              </p>
                            </div>
                            <span className="text-xs font-bold text-muted w-10 text-right">{(c.pct_share ?? 0).toFixed(1)}%</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ═══════════════════════════════════════
              PULL REQUESTS TAB
             ═══════════════════════════════════════ */}
          {activeTab === "prs" && (
            <div className="space-y-5">
              {!repoId ? (
                <NoRepo />
              ) : pulls.length === 0 ? (
                <EmptyState icon={GitPullRequest} message="No pull requests found" sub="PRs will appear here once the repository is synced." />
              ) : (
                <>
                  <div className="grid grid-cols-4 gap-4">
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Total PRs</p>
                      <p className="text-3xl font-bold text-foreground">{pulls.length}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Open</p>
                      <p className="text-3xl font-bold text-blue-600">{openPRs}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Merged</p>
                      <p className="text-3xl font-bold text-emerald-600">{mergedPRs}</p>
                    </div>
                    <div className="bg-white rounded-2xl border border-border p-5">
                      <p className="text-xs text-muted mb-1">Closed (unmerged)</p>
                      <p className="text-3xl font-bold text-gray-500">{closedPRs}</p>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">PR State Breakdown</h3>
                    <DonutChart
                      segments={[
                        { name: "Open", value: openPRs, color: "#3b82f6" },
                        { name: "Merged", value: mergedPRs, color: "#10b981" },
                        { name: "Closed", value: closedPRs, color: "#94a3b8" },
                      ].filter((s) => s.value > 0)}
                      total={pulls.length}
                      label="PRs"
                      size={140}
                    />
                  </div>

                  <div className="bg-white rounded-2xl border border-border p-6">
                    <h3 className="text-sm font-semibold text-foreground mb-4">Recent Pull Requests</h3>
                    <div className="space-y-2">
                      {pulls.slice(0, 20).map((pr) => (
                        <div key={pr.number} className="flex items-start gap-3 px-3 py-2 rounded-xl hover:bg-gray-50 transition-colors">
                          <GitPullRequest className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${pr.merged ? "text-emerald-500" : pr.state === "open" ? "text-blue-500" : "text-gray-400"}`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-foreground truncate">#{pr.number} {pr.title}</p>
                            <p className="text-[10px] text-muted">
                              by {pr.author_login}
                              {" · "}{new Date(pr.created_at).toLocaleDateString()}
                              {" · "}<span className="text-emerald-600">+{pr.additions}</span>
                              {" / "}<span className="text-red-500">-{pr.deletions}</span>
                            </p>
                          </div>
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                            pr.merged ? "bg-emerald-100 text-emerald-700" :
                            pr.state === "open" ? "bg-blue-100 text-blue-700" :
                            "bg-gray-100 text-gray-500"
                          }`}>
                            {pr.merged ? "merged" : pr.state}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Shared empty state components ──────────────────────────

function EmptyState({ icon: Icon, message, sub }: { icon: React.ElementType; message: string; sub: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 bg-white rounded-2xl border border-dashed border-border text-center">
      <Icon className="w-8 h-8 text-muted mb-2 opacity-40" />
      <p className="text-sm font-medium text-foreground">{message}</p>
      <p className="text-xs text-muted mt-1 max-w-xs">{sub}</p>
    </div>
  );
}

function NoRepo() {
  return (
    <div className="flex flex-col items-center justify-center py-12 bg-amber-50 border border-amber-200 rounded-2xl text-center">
      <AlertTriangle className="w-7 h-7 text-amber-500 mb-2" />
      <p className="text-sm font-semibold text-amber-800">No repository linked</p>
      <p className="text-xs text-amber-700 mt-1">Link a GitHub repo in project settings to see this data.</p>
    </div>
  );
}


// ─── Sub Components ─────────────────────────────────────────

function MiniStat({ icon: Icon, label, value, delta, positive }: {
  icon: React.ElementType; label: string; value: string; delta: string; positive: boolean;
}) {
  return (
    <div className="bg-white rounded-2xl border border-border p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="w-4 h-4 text-primary" />
        <span className="text-xs text-muted font-medium">{label}</span>
      </div>
      <p className="text-xl font-bold text-foreground">{value}</p>
      <p className={`text-[10px] mt-0.5 flex items-center gap-0.5 ${positive ? "text-emerald-600" : "text-red-500"}`}>
        {positive ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
        {delta}
      </p>
    </div>
  );
}
