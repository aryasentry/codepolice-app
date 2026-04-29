"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import { apiFetch, ApiError } from "@/lib/api";
import { Role, RepoSummary, RepoCollaborator } from "@/lib/types";
import {
  ArrowLeft,
  Check,
  RefreshCw,
  Search,
  Lock,
  Globe,
  AlertCircle,
  Loader2,
  Users,
  GitBranch,
  ChevronDown,
  CalendarDays,
  Plus,
} from "lucide-react";

const ROLES: Role[] = ["Admin", "Team Lead", "Developer", "Reviewer", "Viewer"];

function permissionToRole(permission: string): Role {
  switch (permission) {
    case "admin":    return "Admin";
    case "maintain": return "Team Lead";
    case "write":    return "Developer";
    case "triage":   return "Reviewer";
    default:         return "Viewer";
  }
}

const QUICK_DEADLINES = [
  { label: "2 weeks",       days: 14 },
  { label: "End of month",  days: 0, endOfMonth: true },
  { label: "3 months",      days: 90 },
];

function computeDeadline(opt: typeof QUICK_DEADLINES[number]) {
  const now = new Date();
  if ((opt as { endOfMonth?: boolean }).endOfMonth) {
    return new Date(now.getFullYear(), now.getMonth() + 1, 0)
      .toISOString().split("T")[0];
  }
  return new Date(now.getTime() + opt.days * 86400000)
    .toISOString().split("T")[0];
}

export default function NewProjectPage() {
  const router = useRouter();
  const { addProject } = useProjects();
  const { token, user } = useAuth();

  // Form fields
  const [name, setName]               = useState("");
  const [description, setDescription] = useState("");
  const [deadline, setDeadline]       = useState("");
  const [nameError, setNameError]     = useState("");
  const [submitting, setSubmitting]   = useState(false);

  // Repo picker
  const [repos, setRepos]             = useState<RepoSummary[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [repoSearch, setRepoSearch]   = useState("");
  const [repoOpen, setRepoOpen]       = useState(false);
  const [selectedRepo, setSelectedRepo] = useState<RepoSummary | null>(null);
  const [syncing, setSyncing]         = useState(false);
  const [repoError, setRepoError]     = useState("");

  // Collaborators
  const [collaborators, setCollaborators] = useState<RepoCollaborator[]>([]);
  const [collabLoading, setCollabLoading] = useState(false);
  const [collabError, setCollabError]     = useState("");
  const [roleMap, setRoleMap]             = useState<Record<string, Role>>({});

  //  Fetch repos on mount 
  const fetchRepos = useCallback(async () => {
    if (!token) return;
    setReposLoading(true);
    setRepoError("");
    try {
      const data = await apiFetch<{ repositories: RepoSummary[] }>(
        "/repos?page_size=200", token
      );
      setRepos(data.repositories ?? []);
    } catch (e) {
      setRepoError(e instanceof ApiError ? e.message : "Failed to load repos");
    } finally {
      setReposLoading(false);
    }
  }, [token]);

  useEffect(() => { fetchRepos(); }, [fetchRepos]);

  //  Sync from GitHub 
  const handleSync = async () => {
    if (!token || syncing) return;
    setSyncing(true);
    setRepoError("");
    try {
      await apiFetch("/repos/rescan", token, { method: "POST" });
      setTimeout(async () => { await fetchRepos(); setSyncing(false); }, 4000);
    } catch (e) {
      setRepoError(e instanceof ApiError ? e.message : "Sync failed");
      setSyncing(false);
    }
  };

  //  Fetch collaborators when repo is selected 
  const fetchCollaborators = useCallback(async (repoId: string) => {
    if (!token) return;
    setCollabLoading(true);
    setCollabError("");
    try {
      const data = await apiFetch<RepoCollaborator[]>(
        `/repos/${repoId}/collaboration/collaborators`, token
      );
      const list = Array.isArray(data) ? data : [];
      setCollaborators(list);
      const map: Record<string, Role> = {};
      list.forEach((c) => { map[c.login] = permissionToRole(c.permission); });
      if (user?.login) map[user.login] = "Admin";
      setRoleMap(map);
    } catch (e) {
      setCollabError(
        e instanceof ApiError
          ? `${e.message} (HTTP ${e.status})`
          : e instanceof Error ? e.message : "Failed to load collaborators"
      );
    } finally {
      setCollabLoading(false);
    }
  }, [token, user]);

  const handleSelectRepo = (repo: RepoSummary) => {
    setSelectedRepo(repo);
    setRepoOpen(false);
    fetchCollaborators(repo.id);
  };

  //  Submit 
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setNameError("Project name is required"); return; }
    setNameError("");
    setSubmitting(true);
    try {
      // Build team members from collaborator role map
      const teamMembers = collaborators.map((c) => ({
        id: c.login,
        name: c.name ?? c.login,
        email: "",
        avatar: c.avatar_url ?? "",
        role: roleMap[c.login] ?? "Viewer",
        status: "active" as const,
        addedAt: new Date().toISOString().split("T")[0],
      }));

      const newId = await addProject({
        name: name.trim(),
        description: description.trim(),
        deadline: deadline || "",
        owner: { name: user?.login ?? "Me", email: user?.email ?? "" },
        teamMembers,
        repo_id: selectedRepo?.id,
        repo_full_name: selectedRepo?.full_name,
      });
      router.push(`/dashboard/projects/${newId}/issues`);
    } catch (e) {
      console.error("Failed to create project:", e);
      setNameError(e instanceof ApiError ? e.message : "Failed to create project. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const filteredRepos = repos.filter((r) =>
    r.full_name.toLowerCase().includes(repoSearch.toLowerCase())
  );

  return (
    <div className="min-h-screen bg-background">
      {/* Top bar */}
      <header className="sticky top-0 z-30 bg-white border-b border-border h-14 flex items-center px-6 gap-4">
        <Link href="/dashboard" className="flex items-center gap-1.5 text-muted hover:text-foreground transition-colors text-sm">
          <ArrowLeft className="w-4 h-4" />
          Back to Dashboard
        </Link>
        <span className="text-muted/30">|</span>
        <span className="text-sm font-medium text-foreground">New Project</span>
      </header>

      <div className="max-w-2xl mx-auto px-6 py-10">
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-foreground">Create a Project</h1>
          <p className="text-sm text-muted mt-1">Link a GitHub repo, set your team roles, and track everything in one place.</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">

          {/*  Name  */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">
              Project Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => { setName(e.target.value); setNameError(""); }}
              placeholder="e.g. Auth Microservice, Dashboard Redesign"
              className={`w-full px-3.5 py-2.5 text-sm rounded-lg border bg-white text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors ${nameError ? "border-red-400" : "border-border"}`}
              autoFocus
            />
            {nameError && (
              <p className="mt-1.5 text-xs text-red-600 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {nameError}
              </p>
            )}
          </div>

          {/*  Description  */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-1.5">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is this project about?"
              rows={3}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-border bg-white text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors resize-none"
            />
          </div>

          {/*  Deadline  */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-medium text-foreground mb-1.5">
              <CalendarDays className="w-3.5 h-3.5 text-muted" /> Deadline
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className="px-3 py-2 text-sm rounded-lg border border-border bg-white text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-colors"
              />
              {QUICK_DEADLINES.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setDeadline(computeDeadline(opt))}
                  className="px-3 py-1.5 text-xs rounded-lg border border-border text-muted hover:text-foreground hover:bg-gray-50 transition-colors"
                >
                  {opt.label}
                </button>
              ))}
              {deadline && (
                <button type="button" onClick={() => setDeadline("")} className="px-2 py-1.5 text-xs text-muted hover:text-red-500 transition-colors">Clear</button>
              )}
            </div>
          </div>

          {/*  GitHub Repo  */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-sm font-medium text-foreground flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 text-muted" /> GitHub Repository
                <span className="text-muted font-normal text-xs">(optional)</span>
              </label>
              <button
                type="button"
                onClick={handleSync}
                disabled={syncing || reposLoading}
                className="flex items-center gap-1 text-xs text-muted hover:text-foreground transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? "Syncing" : "Sync from GitHub"}
              </button>
            </div>

            {/* Dropdown trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setRepoOpen(!repoOpen)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-sm rounded-lg border border-border bg-white text-foreground hover:border-primary/40 transition-colors"
              >
                {selectedRepo ? (
                  <span className="flex items-center gap-2">
                    {selectedRepo.private ? <Lock className="w-3.5 h-3.5 text-muted" /> : <Globe className="w-3.5 h-3.5 text-muted" />}
                    <span className="font-medium">{selectedRepo.full_name}</span>
                    {selectedRepo.language && (
                      <span className="px-1.5 py-0.5 rounded bg-gray-100 text-muted text-[10px]">{selectedRepo.language}</span>
                    )}
                  </span>
                ) : (
                  <span className="text-muted">
                    {reposLoading ? "Loading repos" : repos.length === 0 ? "No repos found — click Sync" : "Select a repository"}
                  </span>
                )}
                <ChevronDown className={`w-4 h-4 text-muted transition-transform ${repoOpen ? "rotate-180" : ""}`} />
              </button>

              {repoOpen && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-border rounded-xl shadow-lg z-20">
                  <div className="p-2 border-b border-border">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={repoSearch}
                        onChange={(e) => setRepoSearch(e.target.value)}
                        placeholder="Search repos"
                        autoFocus
                        className="w-full pl-8 pr-3 py-1.5 text-sm bg-gray-50 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                      />
                    </div>
                  </div>
                  <div className="max-h-60 overflow-y-auto py-1">
                    {reposLoading && (
                      <div className="flex items-center justify-center py-6 gap-2 text-muted text-sm">
                        <Loader2 className="w-4 h-4 animate-spin" /> Loading
                      </div>
                    )}
                    {!reposLoading && filteredRepos.length === 0 && (
                      <p className="px-4 py-6 text-sm text-muted text-center">
                        {repoSearch ? "No repos match your search." : "No repos found. Try Sync from GitHub."}
                      </p>
                    )}
                    {filteredRepos.map((repo) => (
                      <button
                        key={repo.id}
                        type="button"
                        onClick={() => handleSelectRepo(repo)}
                        className="w-full flex items-center gap-3 px-3.5 py-2.5 hover:bg-gray-50 transition-colors text-left"
                      >
                        {repo.private
                          ? <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          : <Globe className="w-3.5 h-3.5 text-muted shrink-0" />
                        }
                        <span className="flex-1 text-sm font-medium text-foreground truncate">{repo.full_name}</span>
                        {repo.language && (
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 text-muted text-[10px] shrink-0">{repo.language}</span>
                        )}
                        {selectedRepo?.id === repo.id && (
                          <Check className="w-3.5 h-3.5 text-primary shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                  {selectedRepo && (
                    <div className="p-2 border-t border-border">
                      <button
                        type="button"
                        onClick={() => { setSelectedRepo(null); setCollaborators([]); setRepoOpen(false); }}
                        className="w-full text-xs text-muted hover:text-red-500 transition-colors py-1"
                      >
                        Clear selection
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {repoError && (
              <p className="mt-1.5 text-xs text-red-600 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {repoError}
              </p>
            )}
          </div>

          {/*  Collaborators (shows when repo selected)  */}
          {selectedRepo && (
            <div className="rounded-xl border border-border bg-white overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-gray-50/50">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-muted" />
                  <span className="text-sm font-medium text-foreground">Team Roles</span>
                  {collaborators.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-bold">
                      {collaborators.length}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => fetchCollaborators(selectedRepo.id)}
                  disabled={collabLoading}
                  className="flex items-center gap-1 text-xs text-muted hover:text-foreground transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${collabLoading ? "animate-spin" : ""}`} />
                  Refresh
                </button>
              </div>

              {collabLoading && (
                <div className="flex items-center justify-center py-8 gap-2 text-muted text-sm">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading collaborators…
                </div>
              )}

              {collabError && !collabLoading && (
                <div className="px-4 py-4 flex items-start gap-1.5 text-xs text-red-600">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className="font-mono break-all">{collabError}</span>
                </div>
              )}

              {!collabLoading && !collabError && collaborators.length === 0 && (
                <div className="px-4 py-6 text-center space-y-1">
                  <p className="text-sm text-muted">No collaborators in DB yet.</p>
                  <p className="text-xs text-muted/70">The backend syncs collaborators automatically every 5 minutes.</p>
                </div>
              )}

              {/* Current user — always Admin */}
              {!collabLoading && user?.login && (
                <div className="flex items-center gap-3 px-4 py-3 bg-primary/5 border-b border-border">
                  <div className="w-8 h-8 rounded-full overflow-hidden bg-primary/10 flex items-center justify-center shrink-0">
                    {user.avatar_url
                      ? <img src={user.avatar_url} alt="" className="w-full h-full object-cover" />
                      : <span className="text-xs font-bold text-primary">{user.login[0]?.toUpperCase()}</span>
                    }
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{user.login}</p>
                    <p className="text-[10px] text-muted">You (project owner)</p>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-primary/10 text-primary border border-primary/20">Admin</span>
                </div>
              )}

              {/* Collaborator rows */}
              {!collabLoading && collaborators
                .filter((c) => c.login !== user?.login)
                .map((collab) => (
                  <div key={collab.login} className="flex items-center gap-3 px-4 py-3 border-b border-border last:border-0">
                    <div className="w-8 h-8 rounded-full overflow-hidden bg-gray-100 flex items-center justify-center shrink-0">
                      {collab.avatar_url
                        ? <img src={collab.avatar_url} alt="" className="w-full h-full object-cover" />
                        : <span className="text-xs font-bold text-muted">{collab.login[0]?.toUpperCase()}</span>
                      }
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">{collab.name ?? collab.login}</p>
                      <p className="text-[10px] text-muted">@{collab.login}</p>
                    </div>
                    <select
                      value={roleMap[collab.login] ?? "Viewer"}
                      onChange={(e) =>
                        setRoleMap((prev) => ({ ...prev, [collab.login]: e.target.value as Role }))
                      }
                      className="px-2.5 py-1 text-xs rounded-lg border border-border bg-white text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                ))}
            </div>
          )}

          {/*  Submit  */}
          <div className="flex items-center justify-between pt-2">
            <Link href="/dashboard" className="px-4 py-2 rounded-lg border border-border text-sm text-muted hover:text-foreground hover:bg-gray-50 transition-colors">
              Cancel
            </Link>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-60"
            >
              {submitting
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating</>
                : <><Plus className="w-4 h-4" /> Create Project</>
              }
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}