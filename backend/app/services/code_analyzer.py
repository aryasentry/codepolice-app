"""
code_analyzer.py — Parse a cloned repository and extract real code fragments
                    into a graph of vertices (code logic units) and edges (relationships).

Supported languages:
  - Python  : AST-based (functions, classes, imports, calls, inheritance)
  - JS/TS   : Regex-based (functions, arrow funcs, classes, imports, exports)
  - Other   : File-level nodes only

Vertex labels:
  File | Class | Function | Method | Arrow | Variable | Module

Edge types:
  IMPORTS        — file/module imports another
  DEFINES        — file/class defines a function/class
  CALLS          — function calls another function
  INHERITS       — class inherits from another class
  USES           — function uses a variable or external symbol
  EXPORTS        — file exports a symbol
"""

from __future__ import annotations

import ast
import re
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)


# ─── Data model ─────────────────────────────────────────────────────────────

@dataclass
class CodeNode:
    id: str               # unique — "file_path::ClassName::method_name"
    label: str            # "File" | "Class" | "Function" | "Method" | "Arrow" | "Module"
    name: str             # short display name
    file_path: str        # relative path in repo
    line: int = 0         # start line
    code_snippet: str = ""  # first ~200 chars of body (for context)
    language: str = ""


@dataclass
class CodeEdge:
    from_id: str
    to_id: str
    type: str             # see module docstring
    label: str = ""       # optional human label (e.g. the import name)


@dataclass
class CodeGraph:
    nodes: list[CodeNode] = field(default_factory=list)
    edges: list[CodeEdge] = field(default_factory=list)

    def add_node(self, n: CodeNode):
        self.nodes.append(n)

    def add_edge(self, e: CodeEdge):
        self.edges.append(e)

    def node_ids(self) -> set[str]:
        return {n.id for n in self.nodes}

    def to_dict(self) -> dict:
        return {
            "nodes": [
                {
                    "id": n.id, "label": n.label, "name": n.name,
                    "file_path": n.file_path, "line": n.line,
                    "code_snippet": n.code_snippet, "language": n.language,
                }
                for n in self.nodes
            ],
            "edges": [
                {
                    "from": e.from_id, "to": e.to_id,
                    "type": e.type, "label": e.label,
                }
                for e in self.edges
            ],
        }


# ─── Python AST parser ──────────────────────────────────────────────────────

def _snippet(source_lines: list[str], lineno: int, max_chars: int = 200) -> str:
    """Grab a few lines of source around lineno as a snippet."""
    start = max(0, lineno - 1)
    chunk = "\n".join(source_lines[start:start + 8])
    return chunk[:max_chars]


def _call_names(node: ast.AST) -> list[str]:
    """Recursively collect all called function/method names in an AST subtree."""
    names: list[str] = []
    for child in ast.walk(node):
        if isinstance(child, ast.Call):
            fn = child.func
            if isinstance(fn, ast.Name):
                names.append(fn.id)
            elif isinstance(fn, ast.Attribute):
                names.append(fn.attr)
    return names


def _analyze_python(rel_path: str, source: str, graph: CodeGraph):
    file_id = f"file::{rel_path}"
    lang = "python"
    source_lines = source.splitlines()

    # File node
    graph.add_node(CodeNode(
        id=file_id,
        label="File",
        name=Path(rel_path).name,
        file_path=rel_path,
        language=lang,
    ))

    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        logger.debug("Python parse error %s: %s", rel_path, exc)
        return

    # Module-level imports
    module_imports: dict[str, str] = {}  # alias → full module

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                mod = alias.name
                key = alias.asname or alias.name.split(".")[0]
                module_imports[key] = mod
                mod_id = f"module::{mod}"
                if mod_id not in graph.node_ids():
                    graph.add_node(CodeNode(
                        id=mod_id, label="Module", name=mod,
                        file_path="", language=lang,
                    ))
                graph.add_edge(CodeEdge(
                    from_id=file_id, to_id=mod_id,
                    type="IMPORTS", label=mod,
                ))

        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            for alias in node.names:
                full = f"{mod}.{alias.name}" if mod else alias.name
                key = alias.asname or alias.name
                module_imports[key] = full
                sym_id = f"module::{full}"
                if sym_id not in graph.node_ids():
                    graph.add_node(CodeNode(
                        id=sym_id, label="Module", name=alias.name,
                        file_path="", language=lang,
                    ))
                graph.add_edge(CodeEdge(
                    from_id=file_id, to_id=sym_id,
                    type="IMPORTS", label=alias.name,
                ))

    # Classes and their methods
    for node in ast.iter_child_nodes(tree):
        if isinstance(node, ast.ClassDef):
            class_id = f"class::{rel_path}::{node.name}"
            snippet = _snippet(source_lines, node.lineno)
            graph.add_node(CodeNode(
                id=class_id, label="Class", name=node.name,
                file_path=rel_path, line=node.lineno,
                code_snippet=snippet, language=lang,
            ))
            graph.add_edge(CodeEdge(
                from_id=file_id, to_id=class_id, type="DEFINES",
            ))

            # Inheritance
            for base in node.bases:
                base_name = ""
                if isinstance(base, ast.Name):
                    base_name = base.id
                elif isinstance(base, ast.Attribute):
                    base_name = base.attr
                if base_name:
                    # Try to resolve
                    full = module_imports.get(base_name, base_name)
                    base_id = f"class::{full}"
                    if base_id not in graph.node_ids():
                        # Could be in same file — look ahead, else generic
                        graph.add_node(CodeNode(
                            id=base_id, label="Class", name=base_name,
                            file_path="", language=lang,
                        ))
                    graph.add_edge(CodeEdge(
                        from_id=class_id, to_id=base_id,
                        type="INHERITS", label=base_name,
                    ))

            # Methods
            for item in ast.iter_child_nodes(node):
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    meth_id = f"method::{rel_path}::{node.name}::{item.name}"
                    msnippet = _snippet(source_lines, item.lineno)
                    graph.add_node(CodeNode(
                        id=meth_id, label="Method", name=item.name,
                        file_path=rel_path, line=item.lineno,
                        code_snippet=msnippet, language=lang,
                    ))
                    graph.add_edge(CodeEdge(
                        from_id=class_id, to_id=meth_id, type="DEFINES",
                    ))
                    # Calls from this method
                    for call_name in set(_call_names(item)):
                        called_id = _resolve_call(call_name, rel_path, module_imports, graph)
                        if called_id and called_id != meth_id:
                            graph.add_edge(CodeEdge(
                                from_id=meth_id, to_id=called_id,
                                type="CALLS", label=call_name,
                            ))

        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            fn_id = f"function::{rel_path}::{node.name}"
            snippet = _snippet(source_lines, node.lineno)
            graph.add_node(CodeNode(
                id=fn_id, label="Function", name=node.name,
                file_path=rel_path, line=node.lineno,
                code_snippet=snippet, language=lang,
            ))
            graph.add_edge(CodeEdge(
                from_id=file_id, to_id=fn_id, type="DEFINES",
            ))
            # Calls
            for call_name in set(_call_names(node)):
                called_id = _resolve_call(call_name, rel_path, module_imports, graph)
                if called_id and called_id != fn_id:
                    graph.add_edge(CodeEdge(
                        from_id=fn_id, to_id=called_id,
                        type="CALLS", label=call_name,
                    ))


def _resolve_call(name: str, current_file: str, imports: dict[str, str], graph: CodeGraph) -> Optional[str]:
    """
    Try to find an existing node ID matching a called name.
    Checks in order: same-file functions/methods, imported symbols.
    """
    # Same-file function
    same_file_id = f"function::{current_file}::{name}"
    if same_file_id in graph.node_ids():
        return same_file_id
    # Same-file method (any class)
    for nid in graph.node_ids():
        if nid.startswith(f"method::{current_file}::") and nid.endswith(f"::{name}"):
            return nid
    # Imported symbol
    full = imports.get(name)
    if full:
        mod_id = f"module::{full}"
        if mod_id in graph.node_ids():
            return mod_id
    return None


# ─── JS / TS parser (regex-based) ───────────────────────────────────────────

_JS_IMPORT_RE = re.compile(
    r"""^(?:import|export)\s+.*?from\s+['"]([^'"]+)['"]""",
    re.MULTILINE,
)
_JS_REQUIRE_RE = re.compile(r"""require\s*\(\s*['"]([^'"]+)['"]\s*\)""")
_JS_FUNCTION_RE = re.compile(
    r"""^(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(""",
    re.MULTILINE,
)
_JS_ARROW_RE = re.compile(
    r"""^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(""",
    re.MULTILINE,
)
_JS_CLASS_RE = re.compile(
    r"""^(?:export\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?""",
    re.MULTILINE,
)
_JS_CALL_RE = re.compile(r"""(\w+)\s*\(""")


def _analyze_js(rel_path: str, source: str, graph: CodeGraph):
    lang = "js" if not rel_path.endswith((".ts", ".tsx")) else "ts"
    file_id = f"file::{rel_path}"
    lines = source.splitlines()

    graph.add_node(CodeNode(
        id=file_id, label="File", name=Path(rel_path).name,
        file_path=rel_path, language=lang,
    ))

    # Imports
    for m in _JS_IMPORT_RE.finditer(source):
        mod_name = m.group(1)
        mod_id = f"module::{mod_name}"
        if mod_id not in graph.node_ids():
            graph.add_node(CodeNode(
                id=mod_id, label="Module", name=mod_name,
                file_path="", language=lang,
            ))
        graph.add_edge(CodeEdge(from_id=file_id, to_id=mod_id, type="IMPORTS", label=mod_name))

    for m in _JS_REQUIRE_RE.finditer(source):
        mod_name = m.group(1)
        mod_id = f"module::{mod_name}"
        if mod_id not in graph.node_ids():
            graph.add_node(CodeNode(
                id=mod_id, label="Module", name=mod_name,
                file_path="", language=lang,
            ))
        graph.add_edge(CodeEdge(from_id=file_id, to_id=mod_id, type="IMPORTS", label=mod_name))

    # Functions
    all_fn_names: dict[str, str] = {}  # name → node_id
    for m in _JS_FUNCTION_RE.finditer(source):
        fn_name = m.group(1)
        line = source[:m.start()].count("\n") + 1
        fn_id = f"function::{rel_path}::{fn_name}"
        snippet = "\n".join(lines[line - 1:line + 7])[:200]
        graph.add_node(CodeNode(
            id=fn_id, label="Function", name=fn_name,
            file_path=rel_path, line=line,
            code_snippet=snippet, language=lang,
        ))
        graph.add_edge(CodeEdge(from_id=file_id, to_id=fn_id, type="DEFINES"))
        all_fn_names[fn_name] = fn_id

    # Arrow functions
    for m in _JS_ARROW_RE.finditer(source):
        fn_name = m.group(1)
        line = source[:m.start()].count("\n") + 1
        fn_id = f"arrow::{rel_path}::{fn_name}"
        snippet = "\n".join(lines[line - 1:line + 5])[:200]
        graph.add_node(CodeNode(
            id=fn_id, label="Arrow", name=fn_name,
            file_path=rel_path, line=line,
            code_snippet=snippet, language=lang,
        ))
        graph.add_edge(CodeEdge(from_id=file_id, to_id=fn_id, type="DEFINES"))
        all_fn_names[fn_name] = fn_id

    # Classes
    for m in _JS_CLASS_RE.finditer(source):
        cls_name = m.group(1)
        base_name = m.group(2)
        line = source[:m.start()].count("\n") + 1
        cls_id = f"class::{rel_path}::{cls_name}"
        snippet = "\n".join(lines[line - 1:line + 5])[:200]
        graph.add_node(CodeNode(
            id=cls_id, label="Class", name=cls_name,
            file_path=rel_path, line=line,
            code_snippet=snippet, language=lang,
        ))
        graph.add_edge(CodeEdge(from_id=file_id, to_id=cls_id, type="DEFINES"))
        if base_name:
            base_id = f"class::{base_name}"
            if base_id not in graph.node_ids():
                graph.add_node(CodeNode(
                    id=base_id, label="Class", name=base_name,
                    file_path="", language=lang,
                ))
            graph.add_edge(CodeEdge(from_id=cls_id, to_id=base_id, type="INHERITS", label=base_name))

    # Calls between known functions (within the same file)
    for fn_name, fn_id in all_fn_names.items():
        # Find the function body range
        start_idx = source.find(fn_name)
        body_chunk = source[start_idx:start_idx + 2000] if start_idx >= 0 else ""
        for call_m in _JS_CALL_RE.finditer(body_chunk):
            called = call_m.group(1)
            if called in all_fn_names and all_fn_names[called] != fn_id:
                graph.add_edge(CodeEdge(
                    from_id=fn_id, to_id=all_fn_names[called],
                    type="CALLS", label=called,
                ))


# ─── Router ───────────────────────────────────────────────────────────────────

EXTENSION_MAP = {
    ".py": "python",
    ".js": "js", ".jsx": "js",
    ".ts": "ts", ".tsx": "ts",
}


def analyze_repo(repo_root: Path, max_files: int = 200) -> CodeGraph:
    """
    Walk *repo_root*, parse every supported source file, and return a CodeGraph.
    """
    graph = CodeGraph()
    processed = 0

    SKIP_DIRS = {
        "node_modules", ".git", "__pycache__", ".next", "dist", "build",
        "venv", ".venv", "env", "coverage", ".mypy_cache",
    }

    for fpath in repo_root.rglob("*"):
        if not fpath.is_file():
            continue
        if any(part in SKIP_DIRS for part in fpath.parts):
            continue
        ext = fpath.suffix.lower()
        if ext not in EXTENSION_MAP:
            continue
        if fpath.stat().st_size > 300_000:
            continue
        if processed >= max_files:
            break

        rel = str(fpath.relative_to(repo_root)).replace("\\", "/")
        try:
            source = fpath.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue

        lang = EXTENSION_MAP[ext]
        if lang == "python":
            _analyze_python(rel, source, graph)
        elif lang in ("js", "ts"):
            _analyze_js(rel, source, graph)

        processed += 1

    logger.info(
        "Code analysis complete: %d files → %d nodes, %d edges",
        processed, len(graph.nodes), len(graph.edges),
    )
    return graph
