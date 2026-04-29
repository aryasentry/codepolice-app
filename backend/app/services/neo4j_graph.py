"""
neo4j_graph.py — Build a code-relationship memory graph.

Uses Gemini (optionally grounded in the File Search store) to:
  1. Extract code logic fragments (functions, classes, files, modules, hooks, routes…)
     as graph NODES, each with a label, description, group (category), and importance.
  2. Extract directed RELATIONSHIPS between them as graph LINKS
     (CALLS, IMPORTS, DEFINES, INHERITS, DEPENDS_ON, RENDERS, USES, EMITS, HANDLES…).
  3. Write everything into Neo4j as a proper property graph.
  4. Persist the {nodes, links} JSON to Supabase ugie_code_graphs.

Return format matches react-force-graph-3d:
  nodes: [{id, label, name, val, group, desc, file_path}]
  links: [{source, target, value, type}]
"""

from __future__ import annotations

import json
import logging
from typing import Optional

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()


# ─── Group IDs mapped to semantic categories ─────────────────────────────────
GROUP_MAP = {
    "file":      1,
    "function":  2,
    "class":     3,
    "module":    4,
    "hook":      5,
    "component": 5,
    "route":     6,
    "endpoint":  6,
    "schema":    7,
    "model":     7,
    "util":      8,
    "helper":    8,
    "config":    9,
    "constant":  9,
    "type":      10,
    "interface": 10,
}

def _group_id(label: str) -> int:
    return GROUP_MAP.get(label.lower(), 2)


# ─── Neo4j driver (lazy singleton) ───────────────────────────────────────────

_neo4j_driver = None


def get_neo4j_driver():
    global _neo4j_driver
    if _neo4j_driver is not None:
        return _neo4j_driver
    try:
        from neo4j import GraphDatabase  # type: ignore
        _neo4j_driver = GraphDatabase.driver(
            settings.neo4j_uri,
            auth=(settings.neo4j_user, settings.neo4j_password),
        )
        _neo4j_driver.verify_connectivity()
        logger.info("Connected to Neo4j at %s", settings.neo4j_uri)
    except Exception as exc:
        logger.warning("Neo4j unavailable: %s — graph persisted to DB only", exc)
        _neo4j_driver = None
    return _neo4j_driver


# ─── Gemini prompt ────────────────────────────────────────────────────────────

_GRAPH_PROMPT = """\
You are a code analysis engine that builds memory knowledge graphs.

Given the user's question about a code repository, extract all relevant code
logic fragments and their relationships to create a rich knowledge graph.

User question / focus: {question}

Return ONLY valid JSON (no markdown) with this exact structure:
{{
  "nodes": [
    {{
      "id": "unique_snake_case_id",
      "label": "file | function | class | module | hook | component | route | \
endpoint | schema | model | util | config | type | interface",
      "name": "ExactNameFromCode",
      "desc": "One sentence: what this fragment does",
      "val": 5,
      "file_path": "relative/path/to/file.ts"
    }}
  ],
  "links": [
    {{
      "source": "node_id_a",
      "target": "node_id_b",
      "type": "CALLS | IMPORTS | DEFINES | INHERITS | DEPENDS_ON | RENDERS | \
USES | EMITS | HANDLES | EXPORTS | IMPLEMENTS | EXTENDS",
      "value": 2
    }}
  ],
  "summary": "2-3 sentence description of the dominant architectural relationships found"
}}

Rules:
- "val" = node importance 1-10 (higher = larger sphere in 3D graph)
- "value" on links = relationship strength 1-5
- Include 8-25 nodes covering the core logic fragments relevant to the question
- Use exact function/class/file names — do not invent names
- Every link's source and target must reference an id that exists in nodes
"""


# ─── Write to Neo4j ───────────────────────────────────────────────────────────

def _write_to_neo4j(project_id: str, nodes: list[dict], links: list[dict]) -> bool:
    driver = get_neo4j_driver()
    if not driver or not nodes:
        return False
    try:
        with driver.session() as session:
            session.run(
                "MATCH (n {project_id: $pid}) DETACH DELETE n",
                pid=project_id,
            )
            for node in nodes:
                label = (node.get("label") or "Node").replace(" ", "_").title()
                session.run(
                    f"MERGE (n:{label} {{id: $id, project_id: $pid}}) "
                    "SET n.name = $name, n.desc = $desc, "
                    "n.val = $val, n.file_path = $fp, n.group = $grp",
                    id=node["id"],
                    pid=project_id,
                    name=node.get("name", node["id"]),
                    desc=node.get("desc", ""),
                    val=node.get("val", 3),
                    fp=node.get("file_path", ""),
                    grp=node.get("group", 2),
                )
            for link in links:
                rel = link.get("type", "RELATES_TO").upper().replace("-", "_").replace(" ", "_")
                session.run(
                    f"MATCH (a {{id: $src, project_id: $pid}}) "
                    f"MATCH (b {{id: $tgt, project_id: $pid}}) "
                    f"MERGE (a)-[r:{rel}]->(b) SET r.value = $val",
                    src=link.get("source", ""),
                    tgt=link.get("target", ""),
                    pid=project_id,
                    val=link.get("value", 1),
                )
        return True
    except Exception as exc:
        logger.warning("Neo4j write error: %s", exc)
        return False


# ─── Main entry point ─────────────────────────────────────────────────────────

async def build_code_graph(
    project_id: str,
    prompt: str,
    store_name: Optional[str] = None,
    db=None,
) -> dict:
    """
    Extract code fragment nodes + relationship links with Gemini,
    write to Neo4j, persist to Supabase, return {nodes, links, summary}.
    """
    if not settings.gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY not configured")

    from google import genai  # type: ignore
    from google.genai import types  # type: ignore

    client = genai.Client(api_key=settings.gemini_api_key)

    full_prompt = _GRAPH_PROMPT.format(question=prompt)

    if store_name:
        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=full_prompt,
            config=types.GenerateContentConfig(
                tools=[
                    types.Tool(
                        file_search=types.FileSearch(
                            file_search_store_names=[store_name]
                        )
                    )
                ]
            ),
        )
    else:
        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=full_prompt,
            config=types.GenerateContentConfig(response_mime_type="application/json"),
        )

    raw = response.text or "{}"

    if "```json" in raw:
        raw = raw.split("```json", 1)[1].split("```", 1)[0].strip()
    elif "```" in raw:
        raw = raw.split("```", 1)[1].split("```", 1)[0].strip()

    start = raw.find("{")
    end = raw.rfind("}") + 1
    if start != -1 and end > start:
        raw = raw[start:end]

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        logger.warning("Graph JSON parse error: %s", exc)
        data = {"nodes": [], "links": [], "summary": ""}

    nodes: list[dict] = data.get("nodes", [])
    links: list[dict] = data.get("links", [])
    summary: str = data.get("summary", "")

    valid_ids = {n["id"] for n in nodes if "id" in n}
    for n in nodes:
        n["group"] = _group_id(n.get("label", "function"))
        n.setdefault("val", 4)
        n.setdefault("desc", "")

    links = [
        lk for lk in links
        if lk.get("source") in valid_ids and lk.get("target") in valid_ids
    ]

    neo4j_ok = _write_to_neo4j(project_id, nodes, links)

    if db and nodes:
        try:
            db.table("ugie_code_graphs").insert({
                "frontend_project_id": project_id,
                "prompt": prompt,
                "summary": summary,
                "graph_json": {"nodes": nodes, "links": links},
                "node_count": len(nodes),
                "edge_count": len(links),
            }).execute()
        except Exception as exc:
            logger.warning("DB persist error: %s", exc)

    return {
        "nodes": nodes,
        "links": links,
        "summary": summary,
        "neo4j_written": neo4j_ok,
        "node_count": len(nodes),
        "edge_count": len(links),
    }
