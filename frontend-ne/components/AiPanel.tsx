"use client";

/**
 * AiPanel — Gemini-powered project assistant
 * Streams from POST /ai/chat  (SSE: data: {"text": "..."} / {"done": true})
 * Creates tasks via POST /ai/task-create
 */

import { useRef, useState, useEffect, useCallback } from "react";
import {
  X,
  Send,
  Loader2,
  Bot,
  User,
  Sparkles,
  Plus,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { useAiPanel } from "@/lib/ai-panel-context";
import { useAuth } from "@/lib/auth-context";
import { useProjects } from "@/lib/project-context";
import { apiFetch, ApiError, API_URL } from "@/lib/api";
import { useParams } from "next/navigation";

// ─── Types ────────────────────────────────────────────────────

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** assistant message is still being streamed */
  streaming?: boolean;
}

interface RepoContext {
  repo_full_name?: string;
  project_name?: string;
  deadline?: string;
  current_view?: string;
}

interface TaskCreateResult {
  created: boolean;
  task: Record<string, unknown> | null;
  message: string;
}

// ─── Inline Markdown renderer ─────────────────────────────────
// Handles **bold**, `code`, bullet lists, numbered lists, headings
function renderMarkdown(text: string): React.ReactNode[] {
  const lines = text.split("\n");
  const nodes: React.ReactNode[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Heading
    if (line.startsWith("### ")) {
      nodes.push(
        <p key={i} className="font-semibold text-foreground mt-2 mb-0.5">
          {inlineMarkdown(line.slice(4))}
        </p>
      );
    } else if (line.startsWith("## ")) {
      nodes.push(
        <p key={i} className="font-bold text-foreground mt-3 mb-1">
          {inlineMarkdown(line.slice(3))}
        </p>
      );
    } else if (line.startsWith("# ")) {
      nodes.push(
        <p key={i} className="font-bold text-foreground text-base mt-3 mb-1">
          {inlineMarkdown(line.slice(2))}
        </p>
      );
    }
    // Bullet list
    else if (/^[-*•]\s/.test(line)) {
      nodes.push(
        <li key={i} className="ml-3 list-disc list-inside text-foreground/85">
          {inlineMarkdown(line.replace(/^[-*•]\s/, ""))}
        </li>
      );
    }
    // Numbered list
    else if (/^\d+\.\s/.test(line)) {
      nodes.push(
        <li key={i} className="ml-3 list-decimal list-inside text-foreground/85">
          {inlineMarkdown(line.replace(/^\d+\.\s/, ""))}
        </li>
      );
    }
    // Horizontal rule
    else if (/^---+$/.test(line.trim())) {
      nodes.push(<hr key={i} className="border-border my-2" />);
    }
    // Empty line → spacer
    else if (line.trim() === "") {
      nodes.push(<div key={i} className="h-1.5" />);
    }
    // Normal paragraph
    else {
      nodes.push(
        <p key={i} className="text-foreground/85 leading-relaxed">
          {inlineMarkdown(line)}
        </p>
      );
    }
    i++;
  }
  return nodes;
}

function inlineMarkdown(text: string): React.ReactNode {
  // Split on **bold**, *italic*, `code`
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return parts.map((p, idx) => {
    if (p.startsWith("**") && p.endsWith("**"))
      return <strong key={idx}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("*") && p.endsWith("*"))
      return <em key={idx}>{p.slice(1, -1)}</em>;
    if (p.startsWith("`") && p.endsWith("`"))
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-gray-100 text-[12px] font-mono text-primary"
        >
          {p.slice(1, -1)}
        </code>
      );
    return p;
  });
}

// ─── Component ────────────────────────────────────────────────

export default function AiPanel() {
  const { isOpen, close, currentView } = useAiPanel();
  const { token } = useAuth();
  const { getProject } = useProjects();
  const params = useParams();
  const projectId = params?.id as string | undefined;
  const project = projectId ? getProject(projectId) : undefined;

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hi! I'm **CodePolice AI**, your project assistant 🤖\n\nAsk me about your repository metrics, team activity, risks, or just say **create task** to add something to the board.",
    },
  ]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [taskPending, setTaskPending] = useState(false);
  const [taskResult, setTaskResult] = useState<TaskCreateResult | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Auto-scroll
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Focus input when panel opens
  useEffect(() => {
    if (isOpen) setTimeout(() => inputRef.current?.focus(), 50);
  }, [isOpen]);

  // Build repo context
  const buildContext = useCallback((): RepoContext => {
    return {
      repo_full_name: project?.repo_full_name ?? undefined,
      project_name: project?.name ?? undefined,
      deadline: project?.deadline ?? undefined,
      current_view: currentView,
    };
  }, [project, currentView]);

  // ── Send message (streaming) ─────────────────────────────────
  const sendMessage = useCallback(
    async (userText: string) => {
      if (!userText.trim() || streaming || !token) return;

      const userMsg: ChatMessage = {
        id: Date.now().toString(),
        role: "user",
        content: userText.trim(),
      };

      const assistantId = Date.now().toString() + "-a";
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        streaming: true,
      };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setInput("");
      setStreaming(true);
      setTaskResult(null);

      // Build history for request (exclude streaming placeholder and welcome)
      const history = [...messages, userMsg]
        .filter((m) => m.id !== "welcome" || m.role !== "assistant" || messages.length > 1)
        .map((m) => ({ role: m.role === "user" ? "user" : "model", content: m.content }));

      const body = JSON.stringify({
        messages: history,
        context: buildContext(),
      });

      try {
        abortRef.current = new AbortController();
        const res = await fetch(`${API_URL}/ai/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body,
          signal: abortRef.current.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            try {
              const payload = JSON.parse(line.slice(6));
              if (payload.error) {
                fullText += `\n⚠️ ${payload.error}`;
              } else if (payload.text) {
                fullText += payload.text;
              }
              // payload.done → end of stream, loop will exit naturally
            } catch {
              // skip malformed SSE
            }
          }

          // Update assistant message live
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: fullText }
                : m
            )
          );
        }

        // Finalize assistant message
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: fullText, streaming: false }
              : m
          )
        );

        // Detect task intent in user message
        const taskKeywords = /\b(create task|add task|make task|new task|create a task|add a task)\b/i;
        if (taskKeywords.test(userText)) {
          setTaskPending(true);
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: "⚠️ Connection error. Please try again.",
                  streaming: false,
                }
              : m
          )
        );
      } finally {
        setStreaming(false);
      }
    },
    [messages, streaming, token, buildContext]
  );

  // ── Create task ──────────────────────────────────────────────
  const createTask = useCallback(async () => {
    if (!token || !projectId) return;
    setTaskPending(false);
    setTaskResult(null);

    const history = messages
      .filter((m) => m.id !== "welcome")
      .map((m) => ({ role: m.role === "user" ? "user" : "model", content: m.content }));

    try {
      const result = await apiFetch<TaskCreateResult>("/ai/task-create", token, {
        method: "POST",
        body: JSON.stringify({
          messages: history,
          context: buildContext(),
          frontend_project_id: projectId,
          repo_id: project?.repo_id ?? null,
        }),
      });
      setTaskResult(result);
      // Append result message into chat
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now().toString() + "-task",
          role: "assistant",
          content: result.message,
        },
      ]);
    } catch (e) {
      setTaskResult({
        created: false,
        task: null,
        message: e instanceof ApiError ? e.message : "Task creation failed.",
      });
    }
  }, [messages, token, projectId, project, buildContext]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  // ── Render ────────────────────────────────────────────────────
  if (!isOpen) return null;

  return (
    <div className="fixed top-0 right-0 h-full w-[400px] bg-white border-l border-border shadow-2xl flex flex-col z-50">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-gradient-to-r from-primary/5 to-violet-500/5">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-primary" />
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground">CodePolice AI</p>
            <p className="text-[10px] text-muted">
              {project?.name ?? "Project"} · {currentView}
            </p>
          </div>
        </div>
        <button
          onClick={close}
          className="p-1.5 rounded-lg hover:bg-gray-100 text-muted transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex gap-2.5 ${msg.role === "user" ? "flex-row-reverse" : ""}`}
          >
            {/* Avatar */}
            <div
              className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                msg.role === "user"
                  ? "bg-primary text-white"
                  : "bg-violet-100 text-violet-700"
              }`}
            >
              {msg.role === "user" ? (
                <User className="w-3.5 h-3.5" />
              ) : (
                <Bot className="w-3.5 h-3.5" />
              )}
            </div>

            {/* Bubble */}
            <div
              className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm ${
                msg.role === "user"
                  ? "bg-primary text-white rounded-tr-sm"
                  : "bg-gray-50 border border-border rounded-tl-sm"
              }`}
            >
              {msg.role === "user" ? (
                <span className="whitespace-pre-wrap">{msg.content}</span>
              ) : msg.streaming && msg.content === "" ? (
                <span className="flex items-center gap-1.5 text-muted text-xs">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Thinking…
                </span>
              ) : (
                <div className="space-y-0.5 text-sm">
                  {renderMarkdown(msg.content)}
                  {msg.streaming && (
                    <span className="inline-block w-2 h-4 ml-0.5 bg-primary/60 animate-pulse rounded-sm align-text-bottom" />
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {/* Task creation prompt */}
        {taskPending && !streaming && (
          <div className="flex items-start gap-2.5">
            <div className="w-6 h-6 rounded-full bg-violet-100 flex items-center justify-center shrink-0 mt-0.5">
              <Bot className="w-3.5 h-3.5 text-violet-700" />
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-sm text-amber-800">
              <p className="mb-2">I can create a task from our conversation. Want me to extract the details?</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={createTask}
                  className="flex items-center gap-1 px-3 py-1 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  Create Task
                </button>
                <button
                  onClick={() => setTaskPending(false)}
                  className="px-3 py-1 rounded-lg bg-white border border-amber-200 text-amber-700 text-xs font-medium hover:bg-amber-50 transition-colors"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Task result */}
        {taskResult && (
          <div
            className={`flex items-start gap-2 text-xs px-3.5 py-2.5 rounded-xl border ${
              taskResult.created
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            {taskResult.created ? (
              <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            )}
            <span>{taskResult.message}</span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Suggested prompts (shown only when empty) */}
      {messages.length === 1 && (
        <div className="px-4 pb-2 flex flex-wrap gap-2">
          {[
            "What's the project health?",
            "Who's most active this week?",
            "Any blocked issues?",
            "Create task: Review PR #42",
          ].map((prompt) => (
            <button
              key={prompt}
              onClick={() => sendMessage(prompt)}
              className="px-2.5 py-1 rounded-full text-[11px] bg-gray-100 hover:bg-primary/10 hover:text-primary text-muted border border-border transition-colors"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <div className="px-3 py-3 border-t border-border">
        <div className="flex items-end gap-2 bg-gray-50 rounded-xl border border-border px-3 py-2 focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary transition-all">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about your project… (Enter to send)"
            rows={1}
            className="flex-1 resize-none bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none leading-relaxed"
            style={{ maxHeight: "96px" }}
            disabled={streaming}
          />
          <button
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || streaming || !token}
            className="w-7 h-7 rounded-lg bg-primary flex items-center justify-center text-white disabled:opacity-40 hover:bg-primary/90 transition-colors shrink-0"
          >
            {streaming ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
        <p className="text-[10px] text-muted mt-1.5 text-center">
          Powered by Gemini 2.5 Flash · context-aware
        </p>
      </div>
    </div>
  );
}
