"use client";

/**
 * milestones/page.tsx
 * Milestones are stored in localStorage keyed by project ID.
 * No hard-coded mock data. Status and progress are auto-derived.
 */

import { useState, useEffect, useMemo, useRef } from "react";
import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  fetchMilestones as apiFetchMilestones,
  createMilestone as apiCreateMilestone,
  updateMilestone as apiUpdateMilestone,
  deleteMilestone as apiDeleteMilestone,
} from "@/lib/api";
import type { MilestoneDTO } from "@/lib/api";
import {
  Flag,
  Plus,
  ChevronDown,
  ChevronRight,
  CheckSquare,
  Square,
  Trash2,
  X,
  Calendar,
  Target,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Edit2,
  TrendingUp,
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Feature {
  id: string;
  text: string;
  done: boolean;
}

interface Milestone {
  id: string;
  title: string;
  description: string;
  deadline: string;
  features: Feature[];
  createdAt: string;
}

type MilestoneStatus = "completed" | "in-progress" | "at-risk" | "upcoming";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getCompletionPct(m: Milestone): number {
  if (!m.features.length) return 0;
  return Math.round((m.features.filter((f) => f.done).length / m.features.length) * 100);
}

function deriveStatus(m: Milestone): MilestoneStatus {
  const pct = getCompletionPct(m);
  if (pct === 100) return "completed";
  if (m.deadline) {
    const daysLeft = Math.ceil((new Date(m.deadline).getTime() - Date.now()) / 86_400_000);
    if (daysLeft < 0) return "at-risk";
    if (daysLeft <= 3 && pct < 80) return "at-risk";
  }
  if (pct > 0) return "in-progress";
  return "upcoming";
}

function statusCfg(status: MilestoneStatus) {
  switch (status) {
    case "completed":
      return { label: "Completed", pill: "bg-emerald-100 text-emerald-700", bar: "bg-emerald-500", Icon: CheckCircle2 };
    case "in-progress":
      return { label: "In Progress", pill: "bg-blue-100 text-blue-700", bar: "bg-primary", Icon: Clock };
    case "at-risk":
      return { label: "At Risk", pill: "bg-red-100 text-red-700", bar: "bg-red-500", Icon: AlertTriangle };
    case "upcoming":
      return { label: "Upcoming", pill: "bg-gray-100 text-gray-600", bar: "bg-gray-400", Icon: Target };
  }
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function dtoToMilestone(dto: MilestoneDTO): Milestone {
  return {
    id: dto.id,
    title: dto.title,
    description: dto.description,
    deadline: dto.deadline ?? "",
    features: (dto.features as Feature[]) ?? [],
    createdAt: dto.created_at,
  };
}

function daysUntil(deadline: string) {
  if (!deadline) return null;
  return Math.ceil((new Date(deadline).getTime() - Date.now()) / 86_400_000);
}

// ─── Storage helpers ─────────────────────────────────────────────────────────

function loadMilestones(projectId: string): Milestone[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(`milestones_${projectId}`);
    return raw ? (JSON.parse(raw) as Milestone[]) : [];
  } catch {
    return [];
  }
}

function saveMilestones(projectId: string, milestones: Milestone[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(`milestones_${projectId}`, JSON.stringify(milestones));
}

// ─── Page Component ───────────────────────────────────────────────────────────

export default function MilestonesPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const project = getProject(projectId);
  const { token } = useAuth();

  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const milestonesRef = useRef<Milestone[]>([]);
  useEffect(() => { milestonesRef.current = milestones; }, [milestones]);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<Milestone | null>(null);
  const [newFeatureInputs, setNewFeatureInputs] = useState<Record<string, string>>({});

  // Load from DB (with localStorage fallback)
  useEffect(() => {
    if (!projectId) return;
    if (token) {
      setDbLoading(true);
      apiFetchMilestones(projectId, token)
        .then((items) => {
          const mapped = items.map(dtoToMilestone);
          setMilestones(mapped);
          saveMilestones(projectId, mapped);
        })
        .catch(() => setMilestones(loadMilestones(projectId)))
        .finally(() => setDbLoading(false));
    } else {
      setMilestones(loadMilestones(projectId));
    }
  }, [projectId, token]);

  // Write-through localStorage cache on every change
  useEffect(() => {
    if (projectId && milestones.length >= 0) saveMilestones(projectId, milestones);
  }, [milestones, projectId]);

  const stats = useMemo(() => {
    const statuses = milestones.map(deriveStatus);
    return {
      total: milestones.length,
      completed: statuses.filter((s) => s === "completed").length,
      inProgress: statuses.filter((s) => s === "in-progress").length,
      atRisk: statuses.filter((s) => s === "at-risk").length,
      upcoming: statuses.filter((s) => s === "upcoming").length,
      overallPct:
        milestones.length === 0
          ? 0
          : Math.round(
              milestones.reduce((a, m) => a + getCompletionPct(m), 0) / milestones.length
            ),
    };
  }, [milestones]);

  // ── Milestone CRUD ──────────────────────────────────────────────────────────

  async function addMilestone(data: { title: string; description: string; deadline: string; features: string[] }) {
    const tempId = `tmp_${uid()}`;
    const m: Milestone = {
      id: tempId,
      title: data.title.trim(),
      description: data.description.trim(),
      deadline: data.deadline,
      features: data.features
        .filter((f) => f.trim())
        .map((f) => ({ id: uid(), text: f.trim(), done: false })),
      createdAt: new Date().toISOString(),
    };
    setMilestones((prev) => [m, ...prev]);
    setExpanded((prev) => new Set(prev).add(tempId));

    if (token) {
      try {
        const created = await apiCreateMilestone(
          { frontend_project_id: projectId, title: m.title, description: m.description, deadline: m.deadline || null, features: m.features },
          token,
        );
        const real = dtoToMilestone(created);
        setMilestones((prev) => prev.map((x) => (x.id === tempId ? real : x)));
        setExpanded((prev) => { const n = new Set(prev); n.delete(tempId); n.add(real.id); return n; });
      } catch { /* stays local */ }
    }
  }

  function updateMilestone(id: string, updates: Partial<Pick<Milestone, "title" | "description" | "deadline">>) {
    setMilestones((prev) => prev.map((m) => (m.id === id ? { ...m, ...updates } : m)));
    if (token && !id.startsWith("tmp_")) apiUpdateMilestone(id, updates, token).catch(() => {});
  }

  function deleteMilestone(id: string) {
    if (!confirm("Delete this milestone?")) return;
    setMilestones((prev) => prev.filter((m) => m.id !== id));
    if (token && !id.startsWith("tmp_")) apiDeleteMilestone(id, token).catch(() => {});
  }

  // Optimistically update features then sync full array to DB
  function syncFeatures(milestoneId: string, updater: (feats: Feature[]) => Feature[]) {
    setMilestones((prev) => prev.map((m) => (m.id === milestoneId ? { ...m, features: updater(m.features) } : m)));
    if (token && !milestoneId.startsWith("tmp_")) {
      const current = milestonesRef.current.find((m) => m.id === milestoneId);
      if (current) apiUpdateMilestone(milestoneId, { features: updater(current.features) }, token).catch(() => {});
    }
  }

  // ── Feature CRUD ────────────────────────────────────────────────────────────

  function toggleFeature(milestoneId: string, featureId: string) {
    syncFeatures(milestoneId, (feats) => feats.map((f) => (f.id === featureId ? { ...f, done: !f.done } : f)));
  }

  function addFeature(milestoneId: string) {
    const text = (newFeatureInputs[milestoneId] ?? "").trim();
    if (!text) return;
    syncFeatures(milestoneId, (feats) => [...feats, { id: uid(), text, done: false }]);
    setNewFeatureInputs((prev) => ({ ...prev, [milestoneId]: "" }));
  }

  function deleteFeature(milestoneId: string, featureId: string) {
    syncFeatures(milestoneId, (feats) => feats.filter((f) => f.id !== featureId));
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* ── Header ── */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Flag className="w-6 h-6 text-primary" />
            Milestones
          </h1>
          <p className="text-sm text-muted mt-1">
            Track key goals and feature checklists for {project?.name || "this project"}
            {dbLoading && <span className="ml-2 text-[10px] text-primary animate-pulse">• syncing…</span>}
          </p>
        </div>
        <button
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-4 h-4" />
          New Milestone
        </button>
      </div>

      {/* ── Stats row ── */}
      {milestones.length > 0 && (
        <div className="grid grid-cols-5 gap-3">
          <div className="bg-white rounded-xl border border-border p-4 col-span-1">
            <div className="flex items-center gap-1.5 text-xs text-muted mb-1">
              <TrendingUp className="w-3.5 h-3.5 text-primary" /> Overall
            </div>
            <p className="text-xl font-bold text-foreground">{stats.overallPct}%</p>
            <div className="w-full h-1 bg-gray-100 rounded-full mt-1.5">
              <div className="h-full bg-primary rounded-full" style={{ width: `${stats.overallPct}%` }} />
            </div>
          </div>
          {[
            { label: "Completed", count: stats.completed, color: "text-emerald-600" },
            { label: "In Progress", count: stats.inProgress, color: "text-blue-600" },
            { label: "At Risk", count: stats.atRisk, color: "text-red-600" },
            { label: "Upcoming", count: stats.upcoming, color: "text-gray-600" },
          ].map((s) => (
            <div key={s.label} className="bg-white rounded-xl border border-border p-4">
              <p className="text-xs text-muted mb-1">{s.label}</p>
              <p className={`text-2xl font-bold ${s.color}`}>{s.count}</p>
            </div>
          ))}
        </div>
      )}

      {/* ── Milestone List ── */}
      {milestones.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center bg-white rounded-2xl border border-dashed border-border">
          <Flag className="w-10 h-10 text-muted mb-3 opacity-30" />
          <p className="text-sm font-medium text-foreground">No milestones yet</p>
          <p className="text-xs text-muted mt-1">Click "New Milestone" to add your first one</p>
          <button
            onClick={() => setShowAddModal(true)}
            className="mt-4 flex items-center gap-1.5 px-4 py-2 text-sm bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors"
          >
            <Plus className="w-4 h-4" /> New Milestone
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {milestones.map((m) => {
            const pct = getCompletionPct(m);
            const status = deriveStatus(m);
            const cfg = statusCfg(status);
            const isOpen = expanded.has(m.id);
            const days = daysUntil(m.deadline);
            const SIcon = cfg.Icon;

            return (
              <div key={m.id} className="bg-white rounded-2xl border border-border overflow-hidden">
                {/* Card Header */}
                <div className="flex items-start gap-3 p-5">
                  <button
                    onClick={() => toggleExpand(m.id)}
                    className="mt-1 text-muted hover:text-foreground transition-colors shrink-0"
                  >
                    {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </button>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-foreground text-base">{m.title}</h3>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${cfg.pill}`}>
                        <SIcon className="w-2.5 h-2.5" />
                        {cfg.label}
                      </span>
                    </div>
                    {m.description && (
                      <p className="text-xs text-muted mt-0.5 line-clamp-1">{m.description}</p>
                    )}

                    {/* Progress bar */}
                    <div className="mt-3">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] text-muted font-medium">
                          {m.features.filter((f) => f.done).length}/{m.features.length} features done
                        </span>
                        <span className="text-[10px] font-bold text-foreground">{pct}%</span>
                      </div>
                      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full transition-all ${cfg.bar}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>

                  {/* Deadline + actions */}
                  <div className="flex flex-col items-end gap-2 shrink-0">
                    {m.deadline ? (
                      <div className="flex items-center gap-1 text-[11px] text-muted">
                        <Calendar className="w-3 h-3" />
                        <span>{new Date(m.deadline).toLocaleDateString()}</span>
                        {days !== null && (
                          <span className={`ml-1 font-semibold ${days < 0 ? "text-red-500" : days <= 3 ? "text-amber-500" : "text-muted"}`}>
                            {days < 0 ? `${Math.abs(days)}d overdue` : days === 0 ? "today" : `${days}d left`}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] text-muted italic">No deadline</span>
                    )}
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setEditingMilestone(m)}
                        className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-primary/5 transition-colors"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => deleteMilestone(m.id)}
                        className="p-1.5 rounded-lg text-muted hover:text-red-500 hover:bg-red-50 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Expanded: feature checklist */}
                {isOpen && (
                  <div className="border-t border-border px-5 pb-5 pt-4 space-y-4 bg-gray-50/40">
                    <h4 className="text-[10px] font-semibold text-muted uppercase tracking-wider">
                      Feature Checklist
                    </h4>
                    {m.features.length > 0 ? (
                      <ul className="space-y-1.5">
                        {m.features.map((feat) => (
                          <li key={feat.id} className="flex items-center gap-2 group px-2 py-1.5 rounded-lg hover:bg-white transition-colors">
                            <button
                              onClick={() => toggleFeature(m.id, feat.id)}
                              className={`shrink-0 transition-colors ${feat.done ? "text-emerald-500" : "text-muted hover:text-primary"}`}
                            >
                              {feat.done ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                            </button>
                            <span className={`text-sm flex-1 ${feat.done ? "line-through text-muted" : "text-foreground"}`}>
                              {feat.text}
                            </span>
                            <button
                              onClick={() => deleteFeature(m.id, feat.id)}
                              className="opacity-0 group-hover:opacity-100 p-1 rounded text-muted hover:text-red-500 transition-all"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-muted italic">No features yet — add one below.</p>
                    )}

                    {/* Add feature input */}
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={newFeatureInputs[m.id] ?? ""}
                        onChange={(e) =>
                          setNewFeatureInputs((prev) => ({ ...prev, [m.id]: e.target.value }))
                        }
                        onKeyDown={(e) => e.key === "Enter" && addFeature(m.id)}
                        placeholder="Add a feature… (Enter to save)"
                        className="flex-1 text-sm border border-border rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40 bg-white"
                      />
                      <button
                        onClick={() => addFeature(m.id)}
                        className="px-3 py-1.5 text-sm bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Add / Edit Modal ── */}
      {(showAddModal || editingMilestone) && (
        <MilestoneModal
          initial={editingMilestone ?? undefined}
          onSave={(data) => {
            if (editingMilestone) {
              updateMilestone(editingMilestone.id, {
                title: data.title,
                description: data.description,
                deadline: data.deadline,
              });
              setEditingMilestone(null);
            } else {
              addMilestone(data);
              setShowAddModal(false);
            }
          }}
          onClose={() => {
            setShowAddModal(false);
            setEditingMilestone(null);
          }}
        />
      )}
    </div>
  );
}

// ─── Add / Edit Modal ─────────────────────────────────────────────────────────

function MilestoneModal({
  initial,
  onSave,
  onClose,
}: {
  initial?: Milestone;
  onSave: (data: { title: string; description: string; deadline: string; features: string[] }) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [deadline, setDeadline] = useState(initial?.deadline ?? "");
  const [features, setFeatures] = useState<string[]>(initial ? [] : [""]);

  function submit() {
    if (!title.trim()) return;
    onSave({ title, description, deadline, features });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="font-semibold text-foreground">
            {initial ? "Edit Milestone" : "New Milestone"}
          </h2>
          <button onClick={onClose} className="text-muted hover:text-foreground">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <div>
            <label className="text-xs font-semibold text-foreground mb-1 block">Title *</label>
            <input
              autoFocus
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              placeholder="e.g. MVP Launch, Demo Day, v1.0 Release"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-foreground mb-1 block">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="What does this milestone represent?"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-foreground mb-1 block">Deadline</label>
            <input
              type="date"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          {!initial && (
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">
                Initial Features{" "}
                <span className="text-muted font-normal">(optional — more can be added later)</span>
              </label>
              <div className="space-y-2">
                {features.map((f, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={f}
                      onChange={(e) => {
                        const next = [...features];
                        next[i] = e.target.value;
                        setFeatures(next);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setFeatures((prev) => [...prev, ""]);
                        }
                      }}
                      placeholder={`Feature ${i + 1}`}
                      className="flex-1 border border-border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    {features.length > 1 && (
                      <button
                        onClick={() => setFeatures((prev) => prev.filter((_, j) => j !== i))}
                        className="text-muted hover:text-red-500 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setFeatures((prev) => [...prev, ""])}
                  className="text-xs text-primary hover:underline flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" /> Add feature
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-muted hover:text-foreground">
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!title.trim()}
            className="px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {initial ? "Save Changes" : "Create Milestone"}
          </button>
        </div>
      </div>
    </div>
  );
}
