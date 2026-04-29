"""
repo_indexer.py — Clone a GitHub repo and index it into a Gemini File Search Store.

Flow:
  1. git clone --depth=1 the repo's main branch into a temp dir
  2. Walk all text files (filtered by extension)
  3. Upload each file to a Gemini file_search_store
  4. Poll until embedding is done
  5. Store { store_name, project_id, repo_full_name } in ugie_code_index_stores
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import tempfile
import time
import logging
from pathlib import Path
from typing import Optional

from app.config import get_settings
from app.database import get_db

logger = logging.getLogger(__name__)
settings = get_settings()

# File extensions to index (text content only)
INDEXABLE_EXTENSIONS = {
    ".py", ".ts", ".tsx", ".js", ".jsx", ".java", ".go", ".rs",
    ".cpp", ".c", ".h", ".cs", ".rb", ".php", ".swift", ".kt",
    ".md", ".txt", ".json", ".yaml", ".yml", ".toml", ".sql",
    ".html", ".css", ".scss", ".sh", ".bash",
}

# Folders to skip
SKIP_DIRS = {
    "node_modules", ".git", "__pycache__", ".next", "dist", "build",
    "venv", ".venv", "env", "coverage", ".mypy_cache", ".pytest_cache",
}

MAX_FILE_SIZE = 500_000  # 500 KB — skip huge generated files
MAX_FILES     = 150      # hard cap — avoids runaway indexing on large monorepos
UPLOAD_CONCURRENCY = 12  # parallel uploads


def _collect_files(root: Path) -> list[Path]:
    files = []
    for path in root.rglob("*"):
        if path.is_file():
            # Skip ignored dirs
            if any(part in SKIP_DIRS for part in path.parts):
                continue
            # Only text extensions
            if path.suffix.lower() not in INDEXABLE_EXTENSIONS:
                continue
            # Skip huge files
            try:
                if path.stat().st_size > MAX_FILE_SIZE:
                    continue
            except OSError:
                continue
            files.append(path)
    return files


async def sync_repo_to_gemini(
    project_id: str,
    repo_full_name: str,          # e.g. "aryasentry/to-do-app"
    github_token: Optional[str],  # personal access token for private repos
    db=None,
) -> dict:
    """
    Clone *repo_full_name* and upload all indexable files to a Gemini
    File Search Store.  Returns the store name and file count.
    """
    if not settings.gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY not configured")

    from google import genai  # type: ignore
    from google.genai import types  # type: ignore

    client = genai.Client(api_key=settings.gemini_api_key)

    if db is None:
        db = next(get_db())

    # ── 1. Clone ──────────────────────────────────────────────────────────────
    clone_url = f"https://github.com/{repo_full_name}.git"
    if github_token:
        clone_url = f"https://{github_token}@github.com/{repo_full_name}.git"

    with tempfile.TemporaryDirectory(prefix="ugie_clone_") as tmpdir:
        logger.info("Cloning %s into %s", repo_full_name, tmpdir)
        result = subprocess.run(
            ["git", "clone", "--depth=1", "--single-branch", clone_url, tmpdir],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode != 0:
            raise RuntimeError(f"git clone failed: {result.stderr[:500]}")

        root = Path(tmpdir)
        files = _collect_files(root)
        # Prioritise source code over docs/config, then apply hard cap
        files.sort(key=lambda p: (p.suffix.lower() not in {".py",".ts",".tsx",".js",".jsx",".go",".rs",".java"}, p))
        files = files[:MAX_FILES]
        logger.info("Found %d indexable files in %s (capped at %d)", len(files), repo_full_name, MAX_FILES)

        # ── 2. Create or retrieve existing store ─────────────────────────────
        # Check DB for existing store for this project
        existing = (
            db.table("ugie_code_index_stores")
            .select("store_name")
            .eq("frontend_project_id", project_id)
            .eq("repo_full_name", repo_full_name)
            .maybe_single()
            .execute()
        )
        store_name: Optional[str] = existing.data["store_name"] if existing.data else None

        if not store_name:
            store = client.file_search_stores.create()
            store_name = store.name
            logger.info("Created new Gemini file search store: %s", store_name)
        else:
            logger.info("Reusing existing Gemini store: %s", store_name)

        # Mark as indexing immediately so the frontend poll sees it
        db.table("ugie_code_index_stores").upsert(
            {
                "frontend_project_id": project_id,
                "repo_full_name": repo_full_name,
                "store_name": store_name,
                "file_count": 0,
                "status": "indexing",
            },
            on_conflict="frontend_project_id,repo_full_name",
        ).execute()

        # ── 3. Upload files in parallel ────────────────────────────────────────
        sem = asyncio.Semaphore(UPLOAD_CONCURRENCY)
        results = {"ok": 0, "err": 0}

        async def upload_one(fpath: Path) -> None:
            rel = str(fpath.relative_to(root))
            async with sem:
                try:
                    # Run the blocking SDK call in a thread so we don't stall the event loop
                    await asyncio.get_event_loop().run_in_executor(
                        None,
                        lambda: client.file_search_stores.upload_to_file_search_store(
                            file_search_store_name=store_name,
                            file=str(fpath),
                            display_name=rel,
                        ),
                    )
                    results["ok"] += 1
                except Exception as exc:
                    logger.warning("Upload failed for %s: %s", rel, exc)
                    results["err"] += 1

        await asyncio.gather(*[upload_one(f) for f in files])
        uploaded = results["ok"]
        errors   = results["err"]

        logger.info(
            "Indexed %d/%d files into store %s (%d errors)",
            uploaded,
            len(files),
            store_name,
            errors,
        )

        # ── 4. Persist to DB ──────────────────────────────────────────────────
        upsert_payload = {
            "frontend_project_id": project_id,
            "repo_full_name": repo_full_name,
            "store_name": store_name,
            "file_count": uploaded,
            "status": "ready",
            "last_synced_at": "now()",
        }
        db.table("ugie_code_index_stores").upsert(
            upsert_payload,
            on_conflict="frontend_project_id,repo_full_name",
        ).execute()

        return {
            "store_name": store_name,
            "files_indexed": uploaded,
            "files_total": len(files),
            "errors": errors,
            "repo": repo_full_name,
        }


async def query_code_store(
    store_name: str,
    question: str,
    db=None,
) -> dict:
    """Ask a question against the Gemini file search store.  Returns text + grounding sources."""
    if not settings.gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY not configured")

    from google import genai  # type: ignore
    from google.genai import types  # type: ignore

    client = genai.Client(api_key=settings.gemini_api_key)

    response = client.models.generate_content(
        model="gemini-2.5-flash",
        contents=question,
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

    sources: list[str] = []
    grounding = response.candidates[0].grounding_metadata if response.candidates else None
    if grounding and grounding.grounding_chunks:
        sources = list({
            c.retrieved_context.title
            for c in grounding.grounding_chunks
            if c.retrieved_context and c.retrieved_context.title
        })

    answer = response.text or ""

    # Persist result to DB if provided
    if db:
        try:
            db.table("ugie_code_query_results").insert({
                "store_name": store_name,
                "question": question,
                "answer": answer,
                "sources": sources,
            }).execute()
        except Exception:
            pass  # non-critical

    return {"answer": answer, "sources": sources}
