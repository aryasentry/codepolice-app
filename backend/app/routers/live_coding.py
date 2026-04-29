"""
UGIE Live Coding Router
────────────────────────
Persists CodePolice activity events from the frontend and serves them back.

Endpoints:
  POST /live-coding/ingest   — Upsert a batch of CodePolice retrieval items
  GET  /live-coding/events   — List stored events for a project (newest-first)
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from supabase import Client

from app.database import get_db
from app.routers.auth import get_current_user
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/live-coding", tags=["Live Coding"])


# ─── Pydantic models ──────────────────────────────────────────────────────────

class LiveCodingEventIn(BaseModel):
    cp_id: Optional[str] = None
    file_path: Optional[str] = None
    summary: Optional[str] = None
    description: Optional[str] = None
    classification: Optional[str] = None
    on_task_score: Optional[float] = None
    task_key: Optional[str] = None
    github_user: Optional[str] = None
    workspace_path: Optional[str] = None
    cp_created_at: Optional[datetime] = None


class IngestRequest(BaseModel):
    frontend_project_id: str
    events: list[LiveCodingEventIn]


class LiveCodingEventOut(BaseModel):
    id: str
    frontend_project_id: str
    cp_id: Optional[str] = None
    file_path: Optional[str] = None
    summary: Optional[str] = None
    description: Optional[str] = None
    classification: Optional[str] = None
    on_task_score: Optional[float] = None
    task_key: Optional[str] = None
    github_user: Optional[str] = None
    workspace_path: Optional[str] = None
    cp_created_at: Optional[datetime] = None
    ingested_at: Optional[datetime] = None


class EventListResponse(BaseModel):
    events: list[LiveCodingEventOut]
    total: int


# ─── Endpoints ────────────────────────────────────────────────────────────────

@router.post("/ingest", summary="Ingest CodePolice events into DB")
async def ingest_events(
    body: IngestRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    """
    Upsert a batch of CodePolice retrieval items.
    Rows with a matching (frontend_project_id, cp_id) are silently skipped
    to avoid duplicates on every 5-second refresh cycle.
    """
    if not body.events:
        return {"inserted": 0, "skipped": 0}

    rows = []
    for e in body.events:
        row: dict = {
            "frontend_project_id": body.frontend_project_id,
            "cp_id": e.cp_id,
            "file_path": e.file_path,
            "summary": e.summary,
            "description": e.description,
            "classification": e.classification,
            "on_task_score": e.on_task_score,
            "task_key": e.task_key,
            "github_user": e.github_user,
            "workspace_path": e.workspace_path,
            "cp_created_at": e.cp_created_at.isoformat() if e.cp_created_at else None,
        }
        # Strip None values so Supabase doesn't overwrite existing data
        row = {k: v for k, v in row.items() if v is not None or k in ("cp_id",)}
        rows.append(row)

    try:
        result = (
            db.table("ugie_live_coding_events")
            .upsert(rows, on_conflict="frontend_project_id,cp_id", ignore_duplicates=True)
            .execute()
        )
        inserted = len(result.data or [])
    except Exception as exc:
        logger.warning("live_coding ingest error", extra={"error": str(exc)})
        # Fall back to individual inserts so a schema mismatch doesn't block everything
        inserted = 0
        for row in rows:
            try:
                r = db.table("ugie_live_coding_events").insert(row).execute()
                inserted += len(r.data or [])
            except Exception:
                pass

    skipped = len(rows) - inserted
    logger.info("live_coding ingest", extra={"inserted": inserted, "skipped": skipped})
    return {"inserted": inserted, "skipped": skipped}


@router.get("/events", response_model=EventListResponse, summary="List stored live coding events")
async def list_events(
    frontend_project_id: str = Query(...),
    limit: int = Query(100, ge=1, le=500),
    github_user: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> EventListResponse:
    """Return stored CodePolice activity events for a project, newest-first."""
    query = (
        db.table("ugie_live_coding_events")
        .select("*")
        .eq("frontend_project_id", frontend_project_id)
        .order("cp_created_at", desc=True)
        .limit(limit)
    )
    if github_user:
        query = query.eq("github_user", github_user)

    result = query.execute()
    events = result.data or []
    return EventListResponse(
        events=[LiveCodingEventOut(**e) for e in events],
        total=len(events),
    )
