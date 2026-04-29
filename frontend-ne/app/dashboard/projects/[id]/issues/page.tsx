"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import { apiFetch, ApiError } from "@/lib/api";
import {
  AlertCircle,
  Search,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  GitBranch,
  Link2,
  Flame,
  Bug,
  Lightbulb,
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Circle,
  Clock,
  RefreshCw,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { useState, useCallback, useMemo, useEffect } from "react";

//  Types 

type IssueStatus = "open" | "in_progress" | "resolved" | "closed";
type IssuePriority = "critical" | "high" | "medium" | "low";
type IssueType = "bug" | "feature" | "improvement" | "task";
type SortField = "created" | "priority" | "updated";

interface IssueLabel {
  name: string;
  color: string;
}

interface Issue {
  id: string;
  number: number;
  title: string;
  description: string;
  status: IssueStatus;
  priority: IssuePriority;
  type: IssueType;
  assignee: string;
  assigneeAvatar: string;
  reporter: string;
  labels: IssueLabel[];
  comments: number;
  linkedBranch?: string;
  linkedPR?: number;
  createdAt: string;
  updatedAt: string;
  milestone?: string;
}

// Backend response shape
interface IssueOut {
  id: string;
  repo_id: string;
  number: number;
  title: string;
  state: string;
  author_login: string | null;
  assignee_login: string | null;
  comments_count: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  ingested_at: string;
}

interface IssueListResponse {
  total: number;
  issues: IssueOut[];
}

//  Mapping 

function mapState(state: string): IssueStatus {
  if (state === "open") return "open";
  if (state === "closed") return "closed";
  return "open";
}

function avatarInitials(login: string | null): string {
  if (!login) return "??";
  const parts = login.split(/[-_]/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return login.slice(0, 2).toUpperCase();
}

function mapIssue(raw: IssueOut): Issue {
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    description: "",
    status: mapState(raw.state),
    priority: "medium",
    type: "task",
    assignee: raw.assignee_login ?? "Unassigned",
    assigneeAvatar: avatarInitials(raw.assignee_login),
    reporter: raw.author_login ?? "Unknown",
    labels: [],
    comments: raw.comments_count,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

//  Config 

const STATUS_CONFIG: Record<
  IssueStatus,
  { label: string; icon: React.ElementType; color: string; bg: string; border: string }
> = {
  open:        { label: "Open",        icon: Circle,       color: "text-emerald-700", bg: "bg-emerald-50", border: "border-emerald-200" },
  in_progress: { label: "In Progress", icon: Clock,        color: "text-blue-700",    bg: "bg-blue-50",    border: "border-blue-200" },
  resolved:    { label: "Resolved",    icon: CheckCircle2, color: "text-violet-700",  bg: "bg-violet-50",  border: "border-violet-200" },
  closed:      { label: "Closed",      icon: XCircle,      color: "text-gray-500",    bg: "bg-gray-50",    border: "border-gray-200" },
};

const PRIORITY_CONFIG: Record<
  IssuePriority,
  { label: string; color: string; bg: string; border: string; dot: string }
> = {
  critical: { label: "Critical", color: "text-red-700",     bg: "bg-red-50",     border: "border-red-200",     dot: "bg-red-500" },
  high:     { label: "High",     color: "text-orange-700",  bg: "bg-orange-50",  border: "border-orange-200",  dot: "bg-orange-500" },
  medium:   { label: "Medium",   color: "text-amber-700",   bg: "bg-amber-50",   border: "border-amber-200",   dot: "bg-amber-500" },
  low:      { label: "Low",      color: "text-emerald-700", bg: "bg-emerald-50", border: "border-emerald-200", dot: "bg-emerald-500" },
};

const TYPE_CONFIG: Record<IssueType, { label: string; icon: React.ElementType; color: string }> = {
  bug:         { label: "Bug",         icon: Bug,          color: "text-red-600" },
  feature:     { label: "Feature",     icon: Lightbulb,    color: "text-violet-600" },
  improvement: { label: "Improvement", icon: ArrowUpRight, color: "text-blue-600" },
  task:        { label: "Task",        icon: CheckCircle2, color: "text-emerald-600" },
};

//  Component 

export default function IssuesPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);
  const repoId = project?.repo_id;

  const [issues, setIssues] = useState<Issue[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<IssueStatus | "all">("all");
  const [priorityFilter, setPriorityFilter] = useState<IssuePriority | "all">("all");
  const [typeFilter, setTypeFilter] = useState<IssueType | "all">("all");
  const [sortField, setSortField] = useState<SortField>("updated");
  const [sortAsc, setSortAsc] = useState(false);
  const [expandedIssue, setExpandedIssue] = useState<string | null>(null);

  //  Fetch issues 
  const fetchIssues = useCallback(async () => {
    if (!repoId || !token) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<IssueListResponse>(
        `/repos/${repoId}/issues?page_size=100`,
        token
      );
      setIssues(data.issues.map(mapIssue));
      setTotal(data.total);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load issues.");
    } finally {
      setLoading(false);
    }
  }, [repoId, token]);

  useEffect(() => {
    fetchIssues();
  }, [fetchIssues]);

  //  Sync (rescan) 
  const handleSync = async () => {
    if (!repoId || !token || syncing) return;
    setSyncing(true);
    setSyncMsg(null);
    try {
      await apiFetch(`/repos/${repoId}/rescan`, token, { method: "POST" });
      setSyncMsg("Sync triggered — refreshing in 3s");
      setTimeout(() => { fetchIssues(); setSyncMsg(null); }, 3000);
    } catch (e) {
      setSyncMsg(e instanceof ApiError ? e.message : "Sync failed. Try again.");
    } finally {
      setSyncing(false);
    }
  };

  //  Helpers 
  const formatRelative = useCallback((iso: string) => {
    const ms = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}d ago`;
    return `${Math.floor(days / 7)}w ago`;
  }, []);

  //  Filters + sort 
  const filtered = useMemo(() => {
    let list = [...issues];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (i) => i.title.toLowerCase().includes(q) || `#${i.number}`.includes(q)
      );
    }
    if (statusFilter !== "all") list = list.filter((i) => i.status === statusFilter);
    if (priorityFilter !== "all") list = list.filter((i) => i.priority === priorityFilter);
    if (typeFilter !== "all") list = list.filter((i) => i.type === typeFilter);
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === "created")
        cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      else if (sortField === "updated")
        cmp = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      else {
        const order: IssuePriority[] = ["critical", "high", "medium", "low"];
        cmp = order.indexOf(a.priority) - order.indexOf(b.priority);
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [issues, search, statusFilter, priorityFilter, typeFilter, sortField, sortAsc]);

  const statusCounts = useMemo(
    () => ({
      all: issues.length,
      open: issues.filter((i) => i.status === "open").length,
      in_progress: issues.filter((i) => i.status === "in_progress").length,
      resolved: issues.filter((i) => i.status === "resolved").length,
      closed: issues.filter((i) => i.status === "closed").length,
    }),
    [issues]
  );

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc(!sortAsc);
    else { setSortField(field); setSortAsc(false); }
  };

  //  Render 
  return (
    <div className="max-w-350 mx-auto space-y-6">
      {/* No-repo banner */}
      {!repoId && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            No GitHub repository linked to this project. Edit the project and select a repository to load real issues.
          </span>
        </div>
      )}

      {/* Sync message */}
      {syncMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-sm">
          <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
          {syncMsg}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <AlertCircle className="w-6 h-6 text-primary" />
            Issues
          </h1>
          <p className="text-sm text-muted mt-1">
            {repoId
              ? `${total} issues from ${project?.repo_full_name ?? "repository"}`
              : `Track and manage issues for ${project?.name ?? "this project"}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {repoId && (
            <button
              onClick={handleSync}
              disabled={syncing}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-border text-sm font-medium text-foreground hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing" : "Sync Issues"}
            </button>
          )}
        </div>
      </div>

      {/* Status Tabs */}
      <div className="flex items-center gap-1 border-b border-border">
        {(["all", "open", "in_progress", "resolved", "closed"] as const).map((s) => {
          const label =
            s === "all" ? "All"
            : s === "in_progress" ? "In Progress"
            : s.charAt(0).toUpperCase() + s.slice(1);
          return (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 ${
                statusFilter === s
                  ? "border-primary text-primary"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              {label}
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${statusFilter === s ? "bg-primary/10 text-primary" : "bg-gray-100 text-muted"}`}>
                {statusCounts[s]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filters + Search */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search issues by title or #number"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 text-sm rounded-lg bg-white border border-border text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value as IssuePriority | "all")}
          className="px-3 py-2.5 text-sm rounded-lg bg-white border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
        >
          <option value="all">All Priorities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as IssueType | "all")}
          className="px-3 py-2.5 text-sm rounded-lg bg-white border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
        >
          <option value="all">All Types</option>
          <option value="bug">Bug</option>
          <option value="feature">Feature</option>
          <option value="improvement">Improvement</option>
          <option value="task">Task</option>
        </select>
        <div className="flex items-center gap-1 bg-white border border-border rounded-lg overflow-hidden">
          {(["updated", "created", "priority"] as SortField[]).map((f) => (
            <button
              key={f}
              onClick={() => toggleSort(f)}
              className={`px-3 py-2 text-xs font-medium transition-colors flex items-center gap-1 ${
                sortField === f ? "bg-primary/10 text-primary" : "text-muted hover:text-foreground"
              }`}
            >
              {f === "updated" ? "Updated" : f === "created" ? "Created" : "Priority"}
              {sortField === f && (sortAsc ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}
            </button>
          ))}
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center py-16 gap-3 text-muted text-sm">
          <Loader2 className="w-5 h-5 animate-spin" />
          Loading issues
        </div>
      )}

      {/* Error */}
      {error && !loading && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="flex-1">
            {error}
            <button onClick={fetchIssues} className="ml-3 underline font-medium hover:no-underline">Retry</button>
          </div>
        </div>
      )}

      {/* Issues List */}
      {!loading && !error && (
        <div className="space-y-2">
          {filtered.length === 0 && (
            <div className="bg-white rounded-2xl border border-border p-12 text-center">
              <AlertCircle className="w-8 h-8 text-muted mx-auto mb-3" />
              <p className="text-sm text-muted">
                {issues.length === 0
                  ? repoId ? "No issues found. Try syncing from GitHub." : "Link a repository to see issues."
                  : "No issues match your filters."}
              </p>
            </div>
          )}
          {filtered.map((issue) => {
            const scfg = STATUS_CONFIG[issue.status];
            const pcfg = PRIORITY_CONFIG[issue.priority];
            const tcfg = TYPE_CONFIG[issue.type];
            const TIcon = tcfg.icon;
            const SIcon = scfg.icon;
            const isExpanded = expandedIssue === issue.id;

            return (
              <div
                key={issue.id}
                className={`bg-white rounded-xl border overflow-hidden transition-colors ${
                  issue.priority === "critical" ? "border-red-200" : "border-border"
                } hover:border-primary/30`}
              >
                <button
                  onClick={() => setExpandedIssue(isExpanded ? null : issue.id)}
                  className="w-full flex items-start gap-4 px-5 py-4 text-left cursor-pointer"
                >
                  <SIcon className={`w-5 h-5 mt-0.5 shrink-0 ${scfg.color}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                      <span className="text-xs text-muted font-mono">#{issue.number}</span>
                      <h4 className="text-sm font-semibold text-foreground">{issue.title}</h4>
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${pcfg.bg} ${pcfg.border} ${pcfg.color}`}>
                        {pcfg.label}
                      </span>
                      <span className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-medium bg-gray-50 border border-border ${tcfg.color}`}>
                        <TIcon className="w-2.5 h-2.5" />
                        {tcfg.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted mt-1 flex-wrap">
                      <span className="flex items-center gap-1">
                        <div className="w-4 h-4 rounded-full bg-primary/10 flex items-center justify-center">
                          <span className="text-[7px] font-bold text-primary">{issue.assigneeAvatar}</span>
                        </div>
                        {issue.assignee}
                      </span>
                      {issue.labels.map((l) => (
                        <span key={l.name} className="flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: l.color }} />
                          {l.name}
                        </span>
                      ))}
                      <span className="flex items-center gap-1">
                        <MessageSquare className="w-3 h-3" />
                        {issue.comments}
                      </span>
                      <span>{formatRelative(issue.updatedAt)}</span>
                    </div>
                  </div>
                  {isExpanded ? <ChevronUp className="w-4 h-4 text-muted mt-1 shrink-0" /> : <ChevronDown className="w-4 h-4 text-muted mt-1 shrink-0" />}
                </button>

                {isExpanded && (
                  <div className="px-5 pb-4 border-t border-border bg-gray-50/30 pt-3 ml-9">
                    {issue.description ? (
                      <p className="text-sm text-foreground/80 leading-relaxed mb-3">{issue.description}</p>
                    ) : (
                      <p className="text-sm text-muted italic mb-3">No description available.</p>
                    )}
                    <div className="flex items-center gap-4 flex-wrap text-xs">
                      <span className={`flex items-center gap-1 px-2 py-1 rounded-lg ${scfg.bg} ${scfg.color} font-medium border ${scfg.border}`}>
                        <SIcon className="w-3 h-3" />
                        {scfg.label}
                      </span>
                      {issue.linkedBranch && (
                        <span className="flex items-center gap-1 text-muted">
                          <GitBranch className="w-3 h-3" />
                          {issue.linkedBranch}
                        </span>
                      )}
                      {issue.linkedPR && (
                        <span className="flex items-center gap-1 text-primary font-medium">
                          <Link2 className="w-3 h-3" />
                          PR #{issue.linkedPR}
                        </span>
                      )}
                      {issue.milestone && (
                        <span className="flex items-center gap-1 px-2 py-0.5 rounded bg-primary/10 text-primary font-medium">
                          <Flame className="w-3 h-3" />
                          {issue.milestone}
                        </span>
                      )}
                      <span className="text-muted">Reported by {issue.reporter}</span>
                      <span className="text-muted">Created {formatRelative(issue.createdAt)}</span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Summary bar */}
      {!loading && issues.length > 0 && (
        <div className="bg-white rounded-xl border border-border p-4 flex items-center justify-between text-xs text-muted">
          <span>Showing {filtered.length} of {issues.length} issues</span>
          <div className="flex items-center gap-4">
            {(["critical", "high", "medium", "low"] as IssuePriority[]).map((p) => {
              const cnt = issues.filter((i) => i.priority === p).length;
              if (cnt === 0) return null;
              const cfg = PRIORITY_CONFIG[p];
              return (
                <span key={p} className="flex items-center gap-1">
                  <span className={`w-2 h-2 rounded-full ${cfg.dot}`} />
                  {cnt} {cfg.label}
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}