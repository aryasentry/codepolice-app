/**
 * POST /api/code-intelligence/expand
 *
 * Double-click expand: given a node that's already in the graph,
 * find 5-10 new nodes that relate to it and return them along with
 * the links connecting them to the existing graph.
 *
 * Body:
 *   { nodeId, nodeName, nodeLabel, nodeDesc, existingNodeIds: string[] }
 */

import { NextRequest, NextResponse } from "next/server";
import { readFilesFromDisk, buildCodeContext, callGemini, stripJsonFences } from "../_lib";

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
  const nodeId: string       = body.nodeId   ?? "";
  const nodeName: string     = body.nodeName ?? "";
  const nodeLabel: string    = body.nodeLabel ?? "";
  const nodeDesc: string     = body.nodeDesc  ?? "";
  const existingIds: string[] = Array.isArray(body.existingNodeIds) ? body.existingNodeIds : [];

  if (!nodeId) {
    return NextResponse.json({ error: "nodeId required" }, { status: 400 });
  }

  const files = readFilesFromDisk();
  const context = buildCodeContext(files, 50_000);

  const prompt = `You are a code-graph expansion engine. A developer double-clicked on a node in a code graph and wants to see its deeper connections.

FOCAL NODE:
- id: "${nodeId}"
- name: "${nodeName}"
- type: "${nodeLabel}"
- description: "${nodeDesc}"

ALREADY VISIBLE NODES (do NOT duplicate these ids):
${existingIds.map((id) => `- ${id}`).join("\n")}

CODEBASE:
${context}

TASK:
Find 6-10 new code entities that are directly related to "${nodeName}" but NOT already in the existing nodes list.
These should be things that "${nodeName}" calls, imports, defines, uses, or is used by.

OUTPUT SCHEMA — return ONLY raw JSON, no markdown fences, no explanation:
{
  "nodes": [
    {
      "id": "<unique_snake_case_id — must NOT be in the existing list above>",
      "label": "<file|function|method|class|module|hook|component|route|schema|model|util|config|type|interface>",
      "name": "<human readable short name>",
      "desc": "<one-line purpose>",
      "val": <integer 1-10>,
      "group": <integer 1-10>,
      "file_path": "<source filename>"
    }
  ],
  "links": [
    {
      "source": "<node_id — can be the focal node id or any new node id>",
      "target": "<node_id>",
      "type": "<CALLS|IMPORTS|DEFINES|INHERITS|DEPENDS_ON|USES|CONTAINS|RENDERS|EXTENDS|IMPLEMENTS|TRIGGERS|EMITS>",
      "value": <integer 1-5>
    }
  ]
}

RULES:
- Return 6-10 NEW nodes only. Never repeat an id from the existing list.
- All links must reference either the focal node id ("${nodeId}") or one of the NEW node ids you're returning.
- Group: file=1, func/method=2, class=3, module=4, hook/component=5, route/endpoint=6, schema/model=7, util/helper=8, config/constant=9, type/interface=10.
- val: 9-10 for core entities, 4-8 for mid-level, 1-3 for leaf nodes.
- Start with { and end with }. Raw JSON only.`;

  try {
    const raw = await callGemini(prompt);
    const cleaned = stripJsonFences(raw);
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("Gemini did not return valid JSON for expand.");
      parsed = JSON.parse(match[0]);
    }

    const newNodes = (parsed.nodes ?? [])
      .filter((n: { id: string }) => !existingIds.includes(n.id))
      .map((n: Record<string, unknown>) => ({
        ...n,
        group: typeof n.group === "number" ? n.group : toGroup(String(n.label ?? "")),
        val: typeof n.val === "number" ? n.val : 5,
      }));

    const allValidIds = new Set([...existingIds, ...newNodes.map((n: { id: string }) => n.id)]);
    const newLinks = (parsed.links ?? []).filter(
      (l: { source: string; target: string }) =>
        allValidIds.has(l.source) && allValidIds.has(l.target)
    );

    return NextResponse.json({
      nodes: newNodes,
      links: newLinks,
      expanded_from: nodeId,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Expand failed" },
      { status: 500 }
    );
  }
}
