"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  fetchRiskAnalysis,
  type RiskAnalysisResponse,
  type DelayItemDTO,
  type PredictedDelayDTO,
  type HighPriorityTaskDTO,
  type BlockerItemDTO,
  type SmartAlertDTO,
} from "@/lib/api";
import {
  ShieldAlert,
  AlertTriangle,
  Clock,
  Ban,
  Flame,
  TrendingDown,
  GitBranch,
  Bug,
  Zap,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Timer,
  Eye,
  Megaphone,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useState, useEffect, useCallback } from "react";

// ─── Types ──────────────────────────────────────────────────

type RiskLevel = "low" | "medium" | "high" | "critical";
type Tab = "overview" | "delays" | "predictions" | "blockers";

// ─── Config ─────────────────────────────────────────────────

const RISK_CONFIG: Record<RiskLevel, { label: string; color: string; bg: string; border: string; dot: string }> = {
  low: { label: "Low", color: "text-emerald-700", bg: "bg-emerald-50", border: "border-emerald-200", dot: "bg-emerald-500" },
  medium: { label: "Medium", color: "text-amber-700", bg: "bg-amber-50", border: "border-amber-200", dot: "bg-amber-500" },
  high: { label: "High", color: "text-orange-700", bg: "bg-orange-50", border: "border-orange-200", dot: "bg-orange-500" },
  critical: { label: "Critical", color: "text-red-700", bg: "bg-red-50", border: "border-red-200", dot: "bg-red-500" },
};

const BLOCKER_STATUS_CONFIG: Record<string, { label: string; icon: React.ElementType; color: string }> = {
  waiting_review: { label: "Waiting for Review", icon: Eye, color: "text-amber-600" },
  waiting_api: { label: "Waiting for API", icon: Clock, color: "text-blue-600" },
  merge_conflict: { label: "Merge Conflict", icon: GitBranch, color: "text-red-600" },
  unknown_bug: { label: "Unknown Bug", icon: Bug, color: "text-purple-600" },
  design_pending: { label: "Design Pending", icon: Eye, color: "text-pink-600" },
  stale_issue: { label: "Stale Issue", icon: Clock, color: "text-orange-600" },
  stale_pr: { label: "Stale PR", icon: GitBranch, color: "text-red-600" },
  ai_detected: { label: "AI Detected", icon: Zap, color: "text-violet-600" },
};

const PRIORITY_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  critical: { label: "Critical", color: "text-red-700", bg: "bg-red-50 border-red-200" },
  high: { label: "High", color: "text-orange-700", bg: "bg-orange-50 border-orange-200" },
  medium: { label: "Medium", color: "text-amber-700", bg: "bg-amber-50 border-amber-200" },
  low: { label: "Low", color: "text-gray-600", bg: "bg-gray-50 border-gray-200" },
};

// ─── Component ──────────────────────────────────────────────

export default function RisksDelaysPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);

  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [expandedPrediction, setExpandedPrediction] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Real data from API
  const [delays, setDelays] = useState<DelayItemDTO[]>([]);
  const [predictions, setPredictions] = useState<PredictedDelayDTO[]>([]);
  const [highPriorityTasks, setHighPriorityTasks] = useState<HighPriorityTaskDTO[]>([]);
  const [blockers, setBlockers] = useState<BlockerItemDTO[]>([]);
  const [smartAlerts, setSmartAlerts] = useState<SmartAlertDTO[]>([]);
  const [healthScore, setHealthScore] = useState(100);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const data: RiskAnalysisResponse = await fetchRiskAnalysis(projectId, token);
      setDelays(data.delays ?? []);
      setPredictions(data.predictions ?? []);
      setHighPriorityTasks(data.high_priority_tasks ?? []);
      setBlockers(data.blockers ?? []);
      setSmartAlerts(data.smart_alerts ?? []);
      setHealthScore(data.health_score ?? 100);
      if (data.predictions?.length) setExpandedPrediction(data.predictions[0].id);
    } catch (err: unknown) {
      console.error("Risk analysis fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to load risk analysis");
    } finally {
      setLoading(false);
    }
  }, [projectId, token]);

  useEffect(() => { loadData(); }, [loadData]);

  const formatRelative = useCallback((iso: string) => {
    const now = Date.now();
    const ms = now - new Date(iso).getTime();
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }, []);

  // ── Computed values ──────────────────────────────
  const riskLabel = healthScore >= 70 ? "LOW" : healthScore >= 40 ? "MODERATE" : "HIGH";
  const riskColor = healthScore >= 70 ? "text-emerald-600" : healthScore >= 40 ? "text-amber-600" : "text-red-600";
  const ringColor = healthScore >= 70 ? "#10b981" : healthScore >= 40 ? "#f59e0b" : "#ef4444";

  const affectedAreas = [...new Set(blockers.map((b) => b.affected_area))];

  const tabs: { key: Tab; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "delays", label: `Delays${delays.length ? ` (${delays.length})` : ""}` },
    { key: "predictions", label: `Predictions${predictions.length ? ` (${predictions.length})` : ""}` },
    { key: "blockers", label: `Blockers${blockers.length ? ` (${blockers.length})` : ""}` },
  ];

  // ── Loading state ──────────────────────────────
  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3 text-muted">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm">Analyzing project risks…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3 text-center">
          <ShieldAlert className="w-10 h-10 text-red-400" />
          <p className="text-sm text-red-600">{error}</p>
          <button onClick={loadData} className="px-4 py-2 rounded-lg bg-primary text-white text-sm hover:bg-primary/90 transition">
            Retry
          </button>
        </div>
      </div>
    );
  }

  const noData = !delays.length && !predictions.length && !blockers.length && !smartAlerts.length && !highPriorityTasks.length;

  return (
    <div className="max-w-350 mx-auto space-y-6">
      {/* ── Header ── */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <ShieldAlert className="w-6 h-6 text-red-500" />
            Risks &amp; Delays
          </h1>
          <p className="text-sm text-muted mt-1">
            Proactive risk detection for {project?.name || "this project"}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={loadData} className="p-2 rounded-lg border border-border hover:bg-gray-50 transition" title="Refresh">
            <RefreshCw className="w-4 h-4 text-muted" />
          </button>
          <div className={`flex items-center gap-2 px-4 py-2 rounded-xl border ${healthScore >= 70 ? "bg-emerald-50 border-emerald-200" : healthScore >= 40 ? "bg-amber-50 border-amber-200" : "bg-red-50 border-red-200"}`}>
            <span className={`text-xs font-bold uppercase ${riskColor}`}>Project Risk: {riskLabel}</span>
          </div>
        </div>
      </div>

      {/* ══════════ RISK SCORE + QUICK STATS ══════════ */}
      <div className="grid grid-cols-5 gap-3">
        {/* Health Score Ring */}
        <div className="col-span-1 bg-white rounded-2xl border border-border p-5 flex flex-col items-center justify-center">
          <div className="relative w-20 h-20 mb-2">
            <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80">
              <circle cx="40" cy="40" r="34" fill="none" stroke="#e5e7eb" strokeWidth="6" />
              <circle cx="40" cy="40" r="34" fill="none" stroke={ringColor} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${(healthScore / 100) * 213.6} 213.6`} />
            </svg>
            <span className={`absolute inset-0 flex items-center justify-center text-lg font-bold ${riskColor}`}>
              {healthScore}
            </span>
          </div>
          <p className="text-[10px] text-muted font-semibold uppercase tracking-wider">Health Score</p>
        </div>

        <QuickStat icon={AlertTriangle} label="Active Delays" value={delays.length} sub={`${delays.filter((d) => d.risk_level === "critical" || d.risk_level === "high").length} critical/high`} accent="text-amber-600" />
        <QuickStat icon={Ban} label="Blockers" value={blockers.length} sub={affectedAreas.length ? affectedAreas.map((a) => `${blockers.filter((b) => b.affected_area === a).length} ${a}`).join(", ") : "None detected"} accent="text-red-600" />
        <QuickStat icon={TrendingDown} label="Predictions" value={predictions.length} sub={`${predictions.filter((p) => p.confidence >= 70).length} high confidence`} accent="text-violet-600" />
        <QuickStat icon={Flame} label="High Priority" value={highPriorityTasks.filter((t) => t.priority === "critical" || t.priority === "high").length} sub={`${highPriorityTasks.length} total tasks tracked`} accent="text-orange-600" />
      </div>

      {/* ── Tabs ── */}
      <div className="flex items-center gap-1 border-b border-border">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab.key ? "border-red-500 text-red-600" : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ══════════ EMPTY STATE ══════════ */}
      {noData && (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <ShieldAlert className="w-12 h-12 text-emerald-400 mb-3" />
          <h3 className="text-lg font-semibold text-foreground mb-1">All Clear!</h3>
          <p className="text-sm text-muted max-w-md">
            No risks, delays, or blockers detected for this project. Keep up the great work!
          </p>
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          OVERVIEW TAB
         ══════════════════════════════════════════════════ */}
      {activeTab === "overview" && !noData && (
        <div className="grid grid-cols-3 gap-5">
          {/* Left — Smart Alerts + Delay summary */}
          <div className="col-span-2 space-y-5">
            {/* Smart Alerts */}
            {smartAlerts.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-3">
                  <Megaphone className="w-4 h-4 text-amber-500" />
                  Smart Alerts
                  <span className="px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold">{smartAlerts.length}</span>
                </h3>
                <div className="space-y-2">
                  {smartAlerts.map((alert) => {
                    const cfg = RISK_CONFIG[alert.severity] ?? RISK_CONFIG.medium;
                    return (
                      <div key={alert.id} className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${cfg.border} ${cfg.bg}`}>
                        <div className={`w-2 h-2 rounded-full shrink-0 ${cfg.dot}`} />
                        <p className={`text-sm flex-1 ${cfg.color}`}>{alert.message}</p>
                        <span className="text-[10px] text-muted shrink-0">{formatRelative(alert.timestamp)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Top Delays (critical/high only) */}
            {delays.filter((d) => d.risk_level === "critical" || d.risk_level === "high").length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-3">
                  <Clock className="w-4 h-4 text-orange-500" />
                  Active Delays
                </h3>
                <div className="space-y-2">
                  {delays.filter((d) => d.risk_level === "critical" || d.risk_level === "high").map((delay) => {
                    const cfg = RISK_CONFIG[delay.risk_level] ?? RISK_CONFIG.medium;
                    return (
                      <div key={delay.id} className="bg-white rounded-xl border border-border p-4 flex items-start gap-3">
                        <div className={`w-8 h-8 rounded-lg ${cfg.bg} flex items-center justify-center shrink-0 mt-0.5`}>
                          <AlertTriangle className={`w-4 h-4 ${cfg.color}`} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-0.5">
                            <p className="text-sm font-medium text-foreground">{delay.title}</p>
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${cfg.bg} ${cfg.border} ${cfg.color}`}>{cfg.label}</span>
                          </div>
                          <p className="text-xs text-muted">{delay.description}</p>
                          <div className="flex items-center gap-3 mt-2 text-xs text-muted">
                            <span className="flex items-center gap-1">
                              <div className="w-4 h-4 rounded-full bg-primary-light flex items-center justify-center">
                                <span className="text-[7px] font-bold text-primary">{delay.owner_avatar}</span>
                              </div>
                              {delay.owner}
                            </span>
                            <span>·</span>
                            <span className="text-orange-600 font-medium">{delay.inactive_days}d inactive</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right — Risk breakdown + Blockers + Critical tasks */}
          <div className="space-y-4">
            {/* Risk Breakdown */}
            <div className="bg-white rounded-2xl border border-border p-5 space-y-3">
              <h3 className="text-sm font-semibold text-foreground">Risk Breakdown</h3>
              {(["critical", "high", "medium", "low"] as RiskLevel[]).map((level) => {
                const cfg = RISK_CONFIG[level];
                const count =
                  delays.filter((d) => d.risk_level === level).length +
                  predictions.filter((p) => p.risk_level === level).length;
                return (
                  <div key={level} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className={`w-2.5 h-2.5 rounded-full ${cfg.dot}`} />
                      <span className="text-xs text-foreground capitalize">{cfg.label} Risks</span>
                    </div>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${cfg.bg} ${cfg.color}`}>{count}</span>
                  </div>
                );
              })}
            </div>

            {/* Blocker summary */}
            {blockers.length > 0 && (
              <div className="bg-white rounded-2xl border border-border p-5 space-y-3">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Ban className="w-4 h-4 text-red-500" />
                  Active Blockers
                </h3>
                <p className="text-2xl font-bold text-foreground">{blockers.length}</p>
                {affectedAreas.map((area) => {
                  const count = blockers.filter((b) => b.affected_area === area).length;
                  return (
                    <div key={area} className="flex items-center justify-between text-xs">
                      <span className="text-muted">{area}</span>
                      <span className="font-medium text-foreground">{count} blocker{count > 1 ? "s" : ""}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* High priority quick view */}
            {highPriorityTasks.filter((t) => t.priority === "critical" || t.priority === "high").length > 0 && (
              <div className="bg-white rounded-2xl border border-border p-5 space-y-3">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Flame className="w-4 h-4 text-orange-500" />
                  Critical Tasks
                </h3>
                {highPriorityTasks.filter((t) => t.priority === "critical" || t.priority === "high").slice(0, 5).map((task) => (
                  <div key={task.id} className="flex items-center gap-2">
                    <div className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                    <span className="text-xs text-foreground flex-1 truncate">{task.title}</span>
                    {task.days_left != null && (
                      <span className={`text-[10px] font-medium ${task.days_left <= 2 ? "text-red-600" : "text-muted"}`}>
                        {task.days_left}d left
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          DELAYS TAB
         ══════════════════════════════════════════════════ */}
      {activeTab === "delays" && (
        <div className="space-y-3">
          {delays.length === 0 ? (
            <EmptySection icon={Clock} message="No delays detected — all contributors are active." />
          ) : (
            delays.map((delay) => {
              const cfg = RISK_CONFIG[delay.risk_level] ?? RISK_CONFIG.medium;
              const typeLabel =
                delay.type === "no_update" ? "No updates" :
                delay.type === "behind_schedule" ? "Behind schedule" :
                delay.type === "pr_stale" ? "Stale PR" : "No commits";
              return (
                <div key={delay.id} className={`bg-white rounded-2xl border p-5 ${delay.risk_level === "critical" ? "border-red-200" : "border-border"}`}>
                  <div className="flex items-start gap-4">
                    <div className={`w-10 h-10 rounded-xl ${cfg.bg} flex items-center justify-center shrink-0`}>
                      <AlertTriangle className={`w-5 h-5 ${cfg.color}`} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h4 className="text-sm font-semibold text-foreground">{delay.title}</h4>
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${cfg.bg} ${cfg.border} ${cfg.color}`}>{cfg.label}</span>
                        <span className="px-1.5 py-0.5 rounded bg-gray-100 text-[9px] text-muted font-medium">{typeLabel}</span>
                      </div>
                      <p className="text-xs text-muted mb-2">{delay.module}</p>
                      <p className="text-sm text-foreground/80 leading-relaxed">{delay.description}</p>
                      <div className="flex items-center gap-4 mt-3 text-xs text-muted">
                        <span className="flex items-center gap-1.5">
                          <div className="w-5 h-5 rounded-full bg-primary-light flex items-center justify-center">
                            <span className="text-[8px] font-bold text-primary">{delay.owner_avatar}</span>
                          </div>
                          {delay.owner}
                        </span>
                        <span className="flex items-center gap-1 text-orange-600 font-medium">
                          <Timer className="w-3 h-3" />
                          {delay.inactive_days} days inactive
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          PREDICTIONS TAB
         ══════════════════════════════════════════════════ */}
      {activeTab === "predictions" && (
        <div className="space-y-3">
          <div className="bg-violet-50 border border-violet-200 rounded-xl px-4 py-3 flex items-center gap-2">
            <Zap className="w-4 h-4 text-violet-600" />
            <p className="text-sm text-violet-800">
              Predictions are generated by analyzing task deadlines, commit activity, workloads, and PR status in real-time.
            </p>
          </div>

          {predictions.length === 0 ? (
            <EmptySection icon={TrendingDown} message="No delay predictions — project is on track." />
          ) : (
            predictions.map((pred) => {
              const cfg = RISK_CONFIG[pred.risk_level] ?? RISK_CONFIG.medium;
              const isExpanded = expandedPrediction === pred.id;
              return (
                <div key={pred.id} className={`bg-white rounded-2xl border overflow-hidden ${pred.risk_level === "critical" ? "border-red-200" : "border-border"}`}>
                  <button
                    onClick={() => setExpandedPrediction(isExpanded ? null : pred.id)}
                    className="w-full flex items-start gap-4 p-5 text-left hover:bg-gray-50/50 transition-colors cursor-pointer"
                  >
                    <div className={`w-10 h-10 rounded-xl ${cfg.bg} flex items-center justify-center shrink-0`}>
                      <TrendingDown className={`w-5 h-5 ${cfg.color}`} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-0.5">
                        <h4 className="text-sm font-semibold text-foreground">{pred.title}</h4>
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${cfg.bg} ${cfg.border} ${cfg.color}`}>{cfg.label}</span>
                      </div>
                      <p className="text-xs text-muted">{pred.reason}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold text-red-600">{pred.expected_delay}</p>
                      <p className="text-[10px] text-muted">{pred.confidence}% confidence</p>
                    </div>
                    {isExpanded ? <ChevronUp className="w-4 h-4 text-muted shrink-0 mt-1" /> : <ChevronDown className="w-4 h-4 text-muted shrink-0 mt-1" />}
                  </button>
                  {isExpanded && (
                    <div className="px-5 pb-5 pl-19 border-t border-border bg-gray-50/30">
                      <div className="pt-3 space-y-2">
                        <p className="text-[10px] font-semibold text-muted uppercase tracking-wider">Contributing Factors</p>
                        {pred.factors.map((f, i) => (
                          <div key={i} className="flex items-center gap-2">
                            <CircleAlert className="w-3 h-3 text-amber-500 shrink-0" />
                            <span className="text-xs text-foreground">{f}</span>
                          </div>
                        ))}
                        {/* Confidence bar */}
                        <div className="mt-3 pt-3 border-t border-border">
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="text-muted">Prediction Confidence</span>
                            <span className="font-semibold text-foreground">{pred.confidence}%</span>
                          </div>
                          <div className="w-full h-2 bg-gray-200 rounded-full">
                            <div
                              className={`h-full rounded-full ${pred.confidence >= 70 ? "bg-red-500" : pred.confidence >= 50 ? "bg-amber-500" : "bg-blue-500"}`}
                              style={{ width: `${pred.confidence}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          BLOCKERS TAB
         ══════════════════════════════════════════════════ */}
      {activeTab === "blockers" && (
        <div className="space-y-4">
          {blockers.length === 0 ? (
            <EmptySection icon={Ban} message="No blockers detected — development is unblocked." />
          ) : (
            <>
              {/* Summary bar */}
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-red-700">{blockers.length}</p>
                  <p className="text-[10px] text-red-600 font-medium">Active Blockers</p>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-amber-700">{affectedAreas.length}</p>
                  <p className="text-[10px] text-amber-600 font-medium">Areas Affected</p>
                </div>
                <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 text-center">
                  <p className="text-2xl font-bold text-orange-700">{blockers.reduce((a, b) => a + b.days_open, 0)}</p>
                  <p className="text-[10px] text-orange-600 font-medium">Total Blocked Days</p>
                </div>
              </div>

              {blockers.map((blocker) => {
                const bcfg = BLOCKER_STATUS_CONFIG[blocker.status] ?? { label: blocker.status, icon: Ban, color: "text-gray-600" };
                const BIcon = bcfg.icon;
                return (
                  <div key={blocker.id} className="bg-white rounded-2xl border border-border p-5">
                    <div className="flex items-start gap-4">
                      <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center shrink-0">
                        <Ban className="w-5 h-5 text-red-500" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h4 className="text-sm font-semibold text-foreground mb-1">{blocker.title}</h4>
                        <p className="text-sm text-muted leading-relaxed mb-3">{blocker.description}</p>
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className={`flex items-center gap-1 px-2 py-1 rounded-lg bg-gray-50 border border-border text-[10px] font-medium ${bcfg.color}`}>
                            <BIcon className="w-3 h-3" />
                            {bcfg.label}
                          </span>
                          <span className="flex items-center gap-1 text-xs text-muted">
                            <div className="w-4 h-4 rounded-full bg-primary-light flex items-center justify-center">
                              <span className="text-[7px] font-bold text-primary">{blocker.reported_by_avatar}</span>
                            </div>
                            {blocker.reported_by}
                          </span>
                          <span className="text-xs text-muted">· {blocker.affected_area}</span>
                          <span className={`text-xs font-medium ${blocker.days_open >= 4 ? "text-red-600" : "text-amber-600"}`}>
                            {blocker.days_open}d open
                          </span>
                          {blocker.assignee && (
                            <span className="text-xs text-muted">→ {blocker.assignee}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}

      {/* ══════════ HIGH PRIORITY TASKS (overview tab, bottom) ══════════ */}
      {activeTab === "overview" && highPriorityTasks.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2 mb-3">
            <Flame className="w-4 h-4 text-orange-500" />
            High Priority Tasks
            <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-[10px] text-muted font-medium">{highPriorityTasks.length}</span>
          </h3>
          <div className="bg-white rounded-2xl border border-border overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border bg-gray-50/50">
                  <th className="text-left px-5 py-3 text-[10px] font-semibold text-muted uppercase tracking-wider">Task</th>
                  <th className="text-left px-5 py-3 text-[10px] font-semibold text-muted uppercase tracking-wider">Priority</th>
                  <th className="text-left px-5 py-3 text-[10px] font-semibold text-muted uppercase tracking-wider">Owner</th>
                  <th className="text-center px-5 py-3 text-[10px] font-semibold text-muted uppercase tracking-wider">Status</th>
                  <th className="text-center px-5 py-3 text-[10px] font-semibold text-muted uppercase tracking-wider">Due</th>
                </tr>
              </thead>
              <tbody>
                {highPriorityTasks.map((task) => {
                  const pcfg = PRIORITY_CONFIG[task.priority] ?? PRIORITY_CONFIG.medium;
                  return (
                    <tr key={task.id} className="border-b border-border last:border-0 hover:bg-gray-50/50 transition-colors">
                      <td className="px-5 py-3">
                        <span className="text-sm text-foreground">{task.title}</span>
                        {task.linked_milestone && (
                          <span className="ml-2 text-[9px] text-primary bg-primary/10 px-1.5 py-0.5 rounded font-medium">{task.linked_milestone}</span>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${pcfg.bg} ${pcfg.color}`}>{pcfg.label}</span>
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-1.5">
                          <div className="w-5 h-5 rounded-full bg-primary-light flex items-center justify-center">
                            <span className="text-[8px] font-bold text-primary">{task.owner_avatar}</span>
                          </div>
                          <span className="text-xs text-foreground">{task.owner}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-center">
                        <span className="text-xs text-muted capitalize">{task.status.replace("_", " ")}</span>
                      </td>
                      <td className="px-5 py-3 text-center">
                        {task.days_left != null ? (
                          <span className={`text-xs font-medium ${task.days_left <= 2 ? "text-red-600" : task.days_left <= 4 ? "text-amber-600" : "text-muted"}`}>
                            {task.days_left}d left
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Quick Stat Card ────────────────────────────────────────

function QuickStat({ icon: Icon, label, value, sub, accent }: {
  icon: React.ElementType; label: string; value: number; sub: string; accent: string;
}) {
  return (
    <div className="bg-white rounded-2xl border border-border p-4">
      <div className="flex items-center gap-2 mb-2">
        <Icon className={`w-4 h-4 ${accent}`} />
        <span className="text-xs text-muted font-medium">{label}</span>
      </div>
      <p className="text-xl font-bold text-foreground">{value}</p>
      <p className="text-[10px] text-muted mt-0.5">{sub}</p>
    </div>
  );
}

// ─── Empty Section ──────────────────────────────────────────

function EmptySection({ icon: Icon, message }: { icon: React.ElementType; message: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <Icon className="w-10 h-10 text-gray-300 mb-2" />
      <p className="text-sm text-muted">{message}</p>
    </div>
  );
}
