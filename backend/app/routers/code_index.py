"""
code_index.py — Endpoints for repo indexing (Gemini File Search) + code graph (Neo4j)

Routes:
  POST /code-index/sync               Trigger a full repo clone + index
  GET  /code-index/status/{project_id} Check index status for a project
  POST /code-index/query              Ask a question against the indexed repo
  POST /code-index/graph              Build + return a Neo4j code relationship graph
  GET  /code-index/graphs/{project_id} List saved graphs for a project
  GET  /code-index/query-history/{project_id} List saved query results
"""

from __future__ import annotations

import asyncio
import logging
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel

from app.routers.auth import get_current_user
from app.database import get_db
from app.config import get_settings
from supabase import Client

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/code-index", tags=["Code Index"])
settings = get_settings()


# ─── Schemas ──────────────────────────────────────────────────────────────────

class SyncRequest(BaseModel):
    frontend_project_id: str
    repo_full_name: str          # "owner/repo"
    github_token: Optional[str] = None  # PAT for private repos; falls back to stored token


class QueryRequest(BaseModel):
    frontend_project_id: str
    question: str
    use_file_search: bool = True  # fall back to plain Gemini if no store yet


class GraphRequest(BaseModel):
    frontend_project_id: str
    prompt: str                  # "show me how authentication flows through this codebase"
    use_file_search: bool = True


# ─── Background sync helper ───────────────────────────────────────────────────

async def _run_sync(project_id: str, repo_full_name: str, github_token: Optional[str], db):
    """Runs in background — updates status to 'indexing' then 'ready' or 'error'."""
    try:
        # Mark as indexing
        db.table("ugie_code_index_stores").upsert(
            {
                "frontend_project_id": project_id,
                "repo_full_name": repo_full_name,
                "status": "indexing",
                "store_name": "",
                "file_count": 0,
            },
            on_conflict="frontend_project_id,repo_full_name",
        ).execute()

        from app.services.repo_indexer import sync_repo_to_gemini
        result = await sync_repo_to_gemini(project_id, repo_full_name, github_token, db)
        logger.info("Sync complete for %s: %s", repo_full_name, result)
    except Exception as exc:
        logger.error("Sync failed for %s: %s", repo_full_name, exc)
        try:
            db.table("ugie_code_index_stores").upsert(
                {
                    "frontend_project_id": project_id,
                    "repo_full_name": repo_full_name,
                    "status": "error",
                    "error_message": str(exc)[:500],
                    "store_name": "",
                    "file_count": 0,
                },
                on_conflict="frontend_project_id,repo_full_name",
            ).execute()
        except Exception:
            pass


# ─── Routes ───────────────────────────────────────────────────────────────────

@router.post("/sync", summary="Clone + index a GitHub repo into Gemini File Search")
async def trigger_sync(
    req: SyncRequest,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Kicks off async cloning and indexing.  Returns immediately with status=indexing."""
    # Resolve github_token — use provided PAT or fall back to user's stored token
    token = req.github_token
    if not token:
        user_row = (
            db.table("ugie_users")
            .select("encrypted_token")
            .eq("github_id", current_user.get("github_id"))
            .maybe_single()
            .execute()
        )
        if user_row.data:
            # Decrypt the stored GitHub token
            try:
                from cryptography.fernet import Fernet
                f = Fernet(settings.token_encryption_key.encode())
                token = f.decrypt(user_row.data["encrypted_token"].encode()).decode()
            except Exception:
                token = None

    background_tasks.add_task(
        asyncio.ensure_future,
        _run_sync(req.frontend_project_id, req.repo_full_name, token, db),
    )
    return {"status": "indexing", "repo": req.repo_full_name, "message": "Indexing started in background"}


@router.get("/status/{project_id}", summary="Get index status for a project")
async def get_index_status(
    project_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    rows = (
        db.table("ugie_code_index_stores")
        .select("*")
        .eq("frontend_project_id", project_id)
        .order("last_synced_at", desc=True)
        .execute()
    )
    return {"stores": rows.data or []}


@router.post("/query", summary="Ask a question against the indexed repo (Gemini File Search)")
async def query_code(
    req: QueryRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Uses the Gemini File Search store for this project to answer a code question."""
    store_row = (
        db.table("ugie_code_index_stores")
        .select("store_name, repo_full_name, status")
        .eq("frontend_project_id", req.frontend_project_id)
        .eq("status", "ready")
        .order("last_synced_at", desc=True)
        .limit(1)
        .maybe_single()
        .execute()
    )

    store_name: Optional[str] = None
    if store_row and store_row.data:
        store_name = store_row.data.get("store_name")

    if not store_name and not req.use_file_search:
        raise HTTPException(404, "No ready index found for this project. Run /code-index/sync first.")

    from app.services.repo_indexer import query_code_store

    if store_name:
        result = await asyncio.get_event_loop().run_in_executor(
            None, lambda: asyncio.run(query_code_store(store_name, req.question, db))
        )
    else:
        # No store yet — plain Gemini answer
        if not settings.gemini_api_key:
            raise HTTPException(503, "GEMINI_API_KEY not configured")
        from google import genai  # type: ignore
        client = genai.Client(api_key=settings.gemini_api_key)
        resp = client.models.generate_content(model="gemini-2.5-flash", contents=req.question)
        result = {"answer": resp.text or "", "sources": []}

    return result


@router.post("/graph", summary="Build a code relationship graph with Neo4j")
async def build_graph(
    req: GraphRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Extract code entities and relationships from the repo, write to Neo4j, return graph."""
    store_name: Optional[str] = None
    if req.use_file_search:
        store_row = (
            db.table("ugie_code_index_stores")
            .select("store_name")
            .eq("frontend_project_id", req.frontend_project_id)
            .eq("status", "ready")
            .order("last_synced_at", desc=True)
            .limit(1)
            .maybe_single()
            .execute()
        )
        if store_row.data:
            store_name = store_row.data.get("store_name")

    from app.services.neo4j_graph import build_code_graph

    result = await build_code_graph(
        project_id=req.frontend_project_id,
        prompt=req.prompt,
        store_name=store_name,
        db=db,
    )
    return result


@router.get("/graphs/{project_id}", summary="List saved code graphs for a project")
async def list_graphs(
    project_id: str,
    limit: int = 20,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    rows = (
        db.table("ugie_code_graphs")
        .select("id, prompt, summary, node_count, edge_count, created_at")
        .eq("frontend_project_id", project_id)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    return {"graphs": rows.data or []}


@router.get("/graphs/{project_id}/{graph_id}", summary="Load a full saved graph")
async def get_graph(
    project_id: str,
    graph_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    row = (
        db.table("ugie_code_graphs")
        .select("*")
        .eq("frontend_project_id", project_id)
        .eq("id", graph_id)
        .maybe_single()
        .execute()
    )
    if not row.data:
        raise HTTPException(404, "Graph not found")
    return row.data


@router.get("/query-history/{project_id}", summary="List saved code query results")
async def list_query_history(
    project_id: str,
    limit: int = 30,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    rows = (
        db.table("ugie_code_query_results")
        .select("id, question, answer, sources, created_at")
        .eq("frontend_project_id", project_id)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    return {"results": rows.data or []}
