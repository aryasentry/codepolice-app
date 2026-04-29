/**
 * _lib.ts – shared helpers for the code-intelligence API routes
 *
 * • readFilesFromDisk()   – recursively read all supported source files
 * • callGemini()          – raw REST call to Gemini generateContent
 * • STORE_REGISTRY        – in-memory sync-status per project (server lifetime)
 */

import fs from "fs";
import path from "path";

// ── Config ───────────────────────────────────────────────────────────────────

/** Absolute path to the local "files" folder that acts as the indexed repo. */
export const FILES_DIR = path.join(process.cwd(), "..", "files");

const GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? "";
const GEMINI_MODEL   = "gemini-2.5-flash";
const GEMINI_URL     = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

// ── In-memory store registry ─────────────────────────────────────────────────

export interface StoreRecord {
  id: string;
  frontend_project_id: string;
  repo_full_name: string;
  store_name: string;
  file_count: number;
  status: "pending" | "indexing" | "ready" | "error";
  error_message?: string;
  last_synced_at: string;
  created_at: string;
}

/** projectId → StoreRecord */
export const STORE_REGISTRY = new Map<string, StoreRecord>();

// ── File reader ───────────────────────────────────────────────────────────────

const SUPPORTED_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".rs", ".java", ".cs",
  ".cpp", ".c", ".h", ".md", ".txt", ".json", ".yaml", ".yml", ".toml",
  ".sql", ".sh", ".bash", ".rb", ".php", ".swift", ".kt",
]);

export interface SourceFile {
  path: string;   // relative path
  content: string;
}

function collectFiles(dir: string, base: string, out: SourceFile[]) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__") continue;
      collectFiles(fullPath, base, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUPPORTED_EXTS.has(ext) && !entry.name.includes(".")) {
        // allow extensionless files like "ary", "testing", etc.
      }
      const rel = path.relative(base, fullPath).replace(/\\/g, "/");
      try {
        const content = fs.readFileSync(fullPath, "utf-8").slice(0, 8000); // cap per file
        out.push({ path: rel, content });
      } catch {
        /* skip unreadable */
      }
    }
  }
}

export function readFilesFromDisk(): SourceFile[] {
  const files: SourceFile[] = [];
  collectFiles(FILES_DIR, FILES_DIR, files);
  return files;
}

// ── Gemini REST helper ────────────────────────────────────────────────────────

export async function callGemini(prompt: string): Promise<string> {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set. Add it to your .env.local file.");
  }
  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 4096 },
  };
  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${err}`);
  }
  const data = await res.json();
  const text: string = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  return text;
}

/** Strip ```json ... ``` fences Gemini sometimes wraps output in. */
export function stripJsonFences(text: string): string {
  return text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
}

/** Build a compact multi-file context string to feed into prompts. */
export function buildCodeContext(files: SourceFile[], maxTotalChars = 80_000): string {
  let total = 0;
  const parts: string[] = [];
  for (const f of files) {
    const block = `\n\n=== FILE: ${f.path} ===\n${f.content}`;
    if (total + block.length > maxTotalChars) break;
    parts.push(block);
    total += block.length;
  }
  return parts.join("");
}
