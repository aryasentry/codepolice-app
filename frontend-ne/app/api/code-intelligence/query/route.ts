/**
 * POST /api/code-intelligence/query
 *
 * Uses Gemini to answer a question about the indexed codebase.
 * Reads all files from the local `files/` folder as context.
 */

import { NextRequest, NextResponse } from "next/server";
import { readFilesFromDisk, buildCodeContext, callGemini } from "../_lib";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const question: string = body.question ?? "";
  const projectId: string = body.frontend_project_id ?? "default";

  if (!question.trim()) {
    return NextResponse.json({ error: "No question provided" }, { status: 400 });
  }

  const files = readFilesFromDisk();
  if (!files.length) {
    return NextResponse.json({
      answer:
        "No files are indexed yet. Click 'Start Indexing' in the Code Intelligence panel first.",
      sources: [],
    });
  }

  const context = buildCodeContext(files);

  const prompt = `You are an expert code analyst. A developer has asked a question about the following codebase.

CODEBASE:
${context}

QUESTION:
${question}

Instructions:
- Answer clearly and concisely.
- Reference specific file names and function/class names when relevant.
- If you quote code, use backticks.
- Keep the answer under 600 words.

Respond with JSON in this exact shape:
{
  "answer": "<your explanation>",
  "sources": ["<filename1>", "<filename2>"]
}

Sources should list the 1–5 most relevant file names only.`;

  let answer = "";
  let sources: string[] = [];

  try {
    const raw = await callGemini(prompt);
    // Try to parse JSON from response
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      answer = parsed.answer ?? raw;
      sources = Array.isArray(parsed.sources) ? parsed.sources : [];
    } else {
      answer = raw;
      sources = files.slice(0, 3).map((f) => f.path);
    }
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gemini call failed" },
      { status: 500 }
    );
  }

  // Persist to Supabase if available (optional — does not block response)
  // We skip this here since the user said do it all in TS/JS
  void projectId;

  return NextResponse.json({ answer, sources });
}
