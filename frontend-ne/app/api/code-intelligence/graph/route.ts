/**
 * POST /api/code-intelligence/graph
 *
 * Uses Gemini to extract code entities + relationships from the indexed files,
 * then returns a graph in the {nodes, links} format expected by react-force-graph-3d.
 */

import { NextRequest, NextResponse } from "next/server";
import { readFilesFromDisk, buildCodeContext, callGemini, stripJsonFences } from "../_lib";

// ── Group → label mapping (matches front-end GROUP_COLORS) ──────────────────
const LABEL_GROUP: Record<string, number> = {
  file: 1, function: 2, method: 2, class: 3, module: 4,
  hook: 5, component: 5, route: 6, endpoint: 6,
  schema: 7, model: 7, util: 8, helper: 8,
  config: 9, constant: 9, type: 10, interface: 10,
};

function toGroup(label: string): number {
  return LABEL_GROUP[label.toLowerCase()] ?? 4;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const prompt: string = body.prompt ?? "Show me the full code structure of this codebase";
  const projectId: string = body.frontend_project_id ?? "default";

  const files = readFilesFromDisk();
  if (!files.length) {
    return NextResponse.json({
      nodes: [], links: [], summary: "No files indexed yet.", node_count: 0, edge_count: 0,
    });
  }

  const context = buildCodeContext(files, 60_000);

  const geminiPrompt = `You are an expert code-graph extraction engine. Your job is to produce a RICH, DENSE, VISUALLY IMPRESSIVE graph of code entities and their relationships.

USER PROMPT: "${prompt}"

CODEBASE:
${context}

OUTPUT SCHEMA — return ONLY the raw JSON object, absolutely no markdown fences or explanation:
{
  "summary": "<2-3 sentence description of the architecture you found>",
  "nodes": [
    {
      "id": "<unique_snake_case_id>",
      "label": "<file|function|method|class|module|hook|component|route|schema|model|util|config|type|interface>",
      "name": "<human readable short name>",
      "desc": "<one-line purpose description>",
      "val": <integer 1-10 sphere size>,
      "group": <integer 1-10 category>,
      "file_path": "<source filename>"
    }
  ],
  "links": [
    {
      "source": "<node_id>",
      "target": "<node_id>",
      "type": "<CALLS|IMPORTS|DEFINES|INHERITS|DEPENDS_ON|USES|CONTAINS|RENDERS|EXTENDS|IMPLEMENTS|TRIGGERS|EMITS>",
      "value": <integer 1-5 relationship strength>
    }
  ]
}

STRICT REQUIREMENTS — violating any of these means failure:
1. You MUST output at least 15 nodes. Aim for 20-30 for a rich graph.
2. Every node MUST be connected to at least 2 other nodes (no isolated nodes).
3. You MUST output at least 25 links. Aim for 40-60 for dense interconnection.
4. Mix node types: include files, classes/functions, methods, hooks/components, routes, schemas, utils — variety is mandatory.
5. Every link source and target MUST exactly match an existing node id.
6. Node ids must be unique snake_case strings (e.g. task_manager_class, add_task_method).
7. Group numbers: file=1, function/method=2, class=3, module=4, hook/component=5, route/endpoint=6, schema/model=7, util/helper=8, config/constant=9, type/interface=10.
8. val: 9-10 for core classes/modules, 6-8 for important functions/routes, 3-5 for methods/hooks, 1-2 for types/constants.
9. Find REAL relationships: if ClassA calls a method on ClassB, add a CALLS link. If FileA imports FileB, add an IMPORTS link. Show the actual code structure.
10. Respond with ONLY the raw JSON. Zero markdown. Zero explanation. Start your response with { and end with }.`;

  let result;
  try {
    const raw = await callGemini(geminiPrompt);
    const cleaned = stripJsonFences(raw);
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      // Attempt to extract the JSON object
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("Gemini did not return valid JSON for the graph.");
      parsed = JSON.parse(match[0]);
    }

    // Normalise: ensure group is numeric
    const nodes = (parsed.nodes ?? []).map((n: Record<string, unknown>) => ({
      ...n,
      group: typeof n.group === "number" ? n.group : toGroup(String(n.label ?? "")),
      val: typeof n.val === "number" ? n.val : 5,
    }));

    const nodeIds = new Set(nodes.map((n: { id: string }) => n.id));
    const links = (parsed.links ?? []).filter(
      (l: { source: string; target: string }) =>
        nodeIds.has(l.source) && nodeIds.has(l.target)
    );

    result = {
      summary: parsed.summary ?? "",
      nodes,
      links,
      node_count: nodes.length,
      edge_count: links.length,
      neo4j_written: false,
      prompt,
      id: `local-${Date.now()}`,
      created_at: new Date().toISOString(),
    };
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Graph build failed" },
      { status: 500 }
    );
  }

  void projectId;
  return NextResponse.json(result);
}
