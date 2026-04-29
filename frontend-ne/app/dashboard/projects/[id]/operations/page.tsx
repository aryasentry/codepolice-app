"use client";

import { useParams } from "next/navigation";
import { useProjects } from "@/lib/project-context";
import { useAuth } from "@/lib/auth-context";
import {
  fetchTasks,
  createTask,
  updateTask,
  deleteTask,
  type TaskDTO,
} from "@/lib/api";
import {
  Plus,
  Clock,
  AlertTriangle,
  CheckCircle2,
  Circle,
  CalendarDays,
  Filter,
  Search,
  Users,
  Flame,
  Trash2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useState, useEffect, useCallback } from "react";

type TaskStatus = "todo" | "in-progress" | "done";
type Priority = "low" | "medium" | "high" | "critical";


const columns: { key: TaskStatus; label: string; color: string; icon: React.ElementType }[] = [
  { key: "todo", label: "To Do", color: "text-gray-500", icon: Circle },
  { key: "in-progress", label: "In Progress", color: "text-blue-600", icon: Clock },
  { key: "done", label: "Done", color: "text-emerald-600", icon: CheckCircle2 },
];

const priorityConfig: Record<Priority, { label: string; color: string; bg: string }> = {
  critical: { label: "Critical", color: "text-red-700", bg: "bg-red-50 border-red-200" },
  high: { label: "High", color: "text-orange-700", bg: "bg-orange-50 border-orange-200" },
  medium: { label: "Medium", color: "text-yellow-700", bg: "bg-yellow-50 border-yellow-200" },
  low: { label: "Low", color: "text-green-700", bg: "bg-green-50 border-green-200" },
};

function avatarInitials(str?: string) {
  if (!str) return "??";
  const parts = str.trim().split(/[ _-]/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return str.slice(0, 2).toUpperCase();
}

export default function ProjectOperationsPage() {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const { token } = useAuth();
  const project = getProject(projectId);

  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [filterPriority, setFilterPriority] = useState<Priority | "all">("all");
  const [showNewTask, setShowNewTask] = useState(false);
  const [newTaskColumn, setNewTaskColumn] = useState<TaskStatus>("todo");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskAssignee, setNewTaskAssignee] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<Priority>("medium");
  const [newTaskDeadline, setNewTaskDeadline] = useState("");
  const [saving, setSaving] = useState(false);
  const [draggedTask, setDraggedTask] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    if (!token || !projectId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchTasks(projectId, token);
      setTasks(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load tasks");
    } finally {
      setLoading(false);
    }
  }, [token, projectId]);

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  const filteredTasks = tasks.filter((t) => {
    const matchesSearch =
      t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (t.assignee ?? "").toLowerCase().includes(searchQuery.toLowerCase());
    const matchesPriority = filterPriority === "all" || t.priority === filterPriority;
    return matchesSearch && matchesPriority;
  });

  const getColumnTasks = (status: TaskStatus) =>
    filteredTasks.filter((t) => t.status === status);

  const donePts = tasks.filter((t) => t.status === "done").reduce((a, t) => a + t.story_points, 0);
  const totalPts = tasks.reduce((a, t) => a + t.story_points, 0);
  const inProgressPts = tasks.filter((t) => t.status === "in-progress").reduce((a, t) => a + t.story_points, 0);
  const sprintVelocity = totalPts > 0 ? Math.round((donePts / totalPts) * 100) : 0;

  const handleDrop = async (status: TaskStatus) => {
    if (!draggedTask || !token) return;
    const prev = tasks;
    setTasks((ts) => ts.map((t) => (t.id === draggedTask ? { ...t, status } : t)));
    setDraggedTask(null);
    try {
      await updateTask(draggedTask, { status }, token);
    } catch {
      setTasks(prev);
    }
  };

  const addTask = async () => {
    if (!newTaskTitle.trim() || !token) return;
    setSaving(true);
    try {
      const created = await createTask(
        {
          frontend_project_id: projectId,
          title: newTaskTitle.trim(),
          assignee: newTaskAssignee.trim() || undefined,
          priority: newTaskPriority,
          status: newTaskColumn,
          tags: [],
          story_points: 1,
          source: "manual",
          deadline: newTaskDeadline || undefined,
        },
        token
      );
      setTasks((prev) => [...prev, created]);
      setNewTaskTitle("");
      setNewTaskAssignee("");
      setNewTaskPriority("medium");
      setNewTaskDeadline("");
      setShowNewTask(false);
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "Failed to create task");
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (taskId: string, status: TaskStatus) => {
    if (!token) return;
    const prev = tasks;
    setTasks((ts) => ts.map((t) => (t.id === taskId ? { ...t, status } : t)));
    try {
      await updateTask(taskId, { status }, token);
    } catch {
      setTasks(prev);
    }
  };

  const removeTask = async (taskId: string) => {
    if (!token) return;
    setDeletingId(taskId);
    try {
      await deleteTask(taskId, token);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "Failed to delete task");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Project Operations</h1>
          <p className="text-sm text-muted mt-1">
            Sprint board &amp; task management for {project?.name || "this project"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={loadTasks}
            className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-xl text-sm text-muted hover:text-foreground hover:bg-gray-50 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            onClick={() => { setNewTaskColumn("todo"); setShowNewTask(true); }}
            className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-sm font-semibold hover:bg-primary/90 transition-colors"
          >
            <Plus className="w-4 h-4" />
            New Task
          </button>
        </div>
      </div>

      {/* Sprint Stats */}
      <div className="grid grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-border p-5">
          <div className="flex items-center gap-2 text-sm text-muted mb-1">
            <Flame className="w-4 h-4 text-orange-500" />
            Sprint Velocity
          </div>
          <p className="text-2xl font-bold text-foreground">{sprintVelocity}%</p>
          <div className="w-full h-1.5 bg-gray-100 rounded-full mt-2">
            <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${sprintVelocity}%` }} />
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-border p-5">
          <div className="flex items-center gap-2 text-sm text-muted mb-1">
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
            Completed
          </div>
          <p className="text-2xl font-bold text-foreground">
            {donePts}<span className="text-sm font-normal text-muted">/{totalPts} pts</span>
          </p>
          <p className="text-xs text-muted mt-1">{tasks.filter((t) => t.status === "done").length} tasks done</p>
        </div>
        <div className="bg-white rounded-2xl border border-border p-5">
          <div className="flex items-center gap-2 text-sm text-muted mb-1">
            <Clock className="w-4 h-4 text-blue-500" />
            In Progress
          </div>
          <p className="text-2xl font-bold text-foreground">
            {inProgressPts}<span className="text-sm font-normal text-muted">/{totalPts} pts</span>
          </p>
          <p className="text-xs text-muted mt-1">
            {tasks.filter((t) => t.status === "in-progress").length} tasks active
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-border p-5">
          <div className="flex items-center gap-2 text-sm text-muted mb-1">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            Total Tasks
          </div>
          <p className="text-2xl font-bold text-foreground">{tasks.length}</p>
          <p className="text-xs text-muted mt-1">
            {new Set(tasks.map((t) => t.assignee).filter(Boolean)).size} assignees
          </p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-3">
        <div className="flex-1 flex items-center gap-2 px-3 py-2 bg-white border border-border rounded-xl text-sm">
          <Search className="w-4 h-4 text-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search tasks or assignees..."
            className="flex-1 bg-transparent outline-none text-foreground placeholder:text-muted"
          />
        </div>
        <div className="flex items-center gap-1.5 px-3 py-2 bg-white border border-border rounded-xl text-sm">
          <Filter className="w-4 h-4 text-muted" />
          <select
            value={filterPriority}
            onChange={(e) => setFilterPriority(e.target.value as Priority | "all")}
            className="bg-transparent outline-none text-foreground text-sm"
          >
            <option value="all">All Priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div className="flex items-center gap-2 text-sm text-muted">
          <Users className="w-4 h-4" />
          {new Set(tasks.map((t) => t.assignee).filter(Boolean)).size} members
        </div>
      </div>

      {/* Loading / Error */}
      {loading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <span className="ml-2 text-sm text-muted">Loading tasks…</span>
        </div>
      )}
      {!loading && error && (
        <div className="flex items-center justify-center py-12">
          <p className="text-sm text-red-500">{error}</p>
        </div>
      )}

      {/* Kanban Board */}
      {!loading && !error && (
        <div className="grid grid-cols-3 gap-5">
          {columns.map((col) => {
            const colTasks = getColumnTasks(col.key);
            const StatusIcon = col.icon;
            return (
              <div
                key={col.key}
                className="bg-gray-50/70 rounded-2xl p-4 min-h-[400px]"
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => handleDrop(col.key)}
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <StatusIcon className={`w-4 h-4 ${col.color}`} />
                    <h3 className="text-sm font-semibold text-foreground">{col.label}</h3>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-border text-[11px] font-medium text-muted">
                      {colTasks.length}
                    </span>
                  </div>
                  <button
                    onClick={() => { setNewTaskColumn(col.key); setShowNewTask(true); }}
                    className="p-1 rounded-lg hover:bg-white text-muted hover:text-foreground transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                {colTasks.length === 0 && (
                  <div className="flex items-center justify-center h-24 border-2 border-dashed border-gray-200 rounded-xl">
                    <p className="text-xs text-muted">Drop tasks here</p>
                  </div>
                )}

                <div className="space-y-3">
                  {colTasks.map((task) => {
                    const prio = priorityConfig[task.priority as Priority] ?? priorityConfig.medium;
                    return (
                      <div
                        key={task.id}
                        draggable
                        onDragStart={() => setDraggedTask(task.id)}
                        className="bg-white rounded-xl border border-border p-4 cursor-grab active:cursor-grabbing hover:shadow-md transition-shadow group"
                      >
                        <div className="flex items-start justify-between mb-2">
                          <span className="text-[11px] font-mono text-muted">#{task.id.slice(-6)}</span>
                          <div className="flex items-center gap-1">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${prio.bg} ${prio.color}`}>
                              {prio.label}
                            </span>
                            <button
                              onClick={() => removeTask(task.id)}
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-red-50 text-muted hover:text-red-500 transition-all"
                            >
                              {deletingId === task.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Trash2 className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        </div>
                        <h4 className="text-sm font-medium text-foreground mb-3 leading-snug">{task.title}</h4>
                        {task.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mb-3">
                            {task.tags.map((tag) => (
                              <span key={tag} className="px-2 py-0.5 bg-gray-100 text-muted text-[10px] rounded-full font-medium">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-primary-light flex items-center justify-center">
                              <span className="text-[9px] font-bold text-primary">{avatarInitials(task.assignee)}</span>
                            </div>
                            <span className="text-xs text-muted">{task.assignee || "Unassigned"}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            {task.deadline && (
                              <span className="flex items-center gap-1 text-xs text-muted">
                                <CalendarDays className="w-3 h-3" />
                                {new Date(task.deadline).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                              </span>
                            )}
                            <select
                              value={task.status}
                              onChange={(e) => changeStatus(task.id, e.target.value as TaskStatus)}
                              className="text-[10px] bg-transparent outline-none text-muted cursor-pointer hover:text-foreground"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <option value="todo">To Do</option>
                              <option value="in-progress">In Progress</option>
                              <option value="done">Done</option>
                            </select>
                          </div>
                        </div>
                        {task.source === "chat" && (
                          <div className="mt-2 pt-2 border-t border-border/50">
                            <span className="text-[10px] text-primary/70 font-medium">✨ From AI chat</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Empty state */}
      {!loading && !error && tasks.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
            <Circle className="w-7 h-7 text-primary" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-1">No tasks yet</h3>
          <p className="text-sm text-muted mb-4">
            Create your first task or ask the AI in Smart Chat to assign one.
          </p>
          <button
            onClick={() => { setNewTaskColumn("todo"); setShowNewTask(true); }}
            className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-sm font-semibold hover:bg-primary/90 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create First Task
          </button>
        </div>
      )}

      {/* New Task Modal */}
      {showNewTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm">
          <div className="bg-white rounded-2xl border border-border shadow-2xl w-full max-w-md p-6">
            <h3 className="text-lg font-bold text-foreground mb-1">New Task</h3>
            <p className="text-xs text-muted mb-4">
              Adding to <span className="font-semibold">{columns.find((c) => c.key === newTaskColumn)?.label}</span>
            </p>
            <div className="space-y-3">
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addTask()}
                placeholder="Task title *"
                className="w-full px-4 py-3 rounded-xl border border-border text-sm outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                autoFocus
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  value={newTaskAssignee}
                  onChange={(e) => setNewTaskAssignee(e.target.value)}
                  placeholder="Assignee (login)"
                  className="px-3 py-2.5 rounded-xl border border-border text-sm outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                />
                <select
                  value={newTaskPriority}
                  onChange={(e) => setNewTaskPriority(e.target.value as Priority)}
                  className="px-3 py-2.5 rounded-xl border border-border text-sm outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
              <input
                type="date"
                value={newTaskDeadline}
                onChange={(e) => setNewTaskDeadline(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-border text-sm outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-muted"
              />
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button
                onClick={() => setShowNewTask(false)}
                className="px-4 py-2 text-sm text-muted hover:text-foreground transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={addTask}
                disabled={saving || !newTaskTitle.trim()}
                className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-semibold hover:bg-primary/90 disabled:opacity-50 transition-colors"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Create Task
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
