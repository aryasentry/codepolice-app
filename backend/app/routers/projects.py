"""
UGIE Projects Router
─────────────────────
Endpoints:
  POST   /projects           — Create a project
  GET    /projects           — List all projects for current user
  GET    /projects/{id}      — Get a single project
  PATCH  /projects/{id}      — Update project
  DELETE /projects/{id}      — Delete a project
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from supabase import Client

from app.database import get_db
from app.routers.auth import get_current_user
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/projects", tags=["Projects"])

# ─── Pydantic schemas ────────────────────────────────────────

class ProjectCreate(BaseModel):
    name: str
    description: str = ""
    deadline: Optional[str] = None          # YYYY-MM-DD or None
    repo_id: Optional[str] = None
    repo_full_name: Optional[str] = None
    team_members: List[Dict[str, Any]] = []

class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    deadline: Optional[str] = None
    status: Optional[str] = None
    repo_id: Optional[str] = None
    repo_full_name: Optional[str] = None
    team_members: Optional[List[Dict[str, Any]]] = None

# ─── Helpers ─────────────────────────────────────────────────

def _ensure_table(db: Client) -> None:
    """Create ugie_projects if it doesn't exist yet (idempotent migration)."""
    ddl = """
    CREATE TABLE IF NOT EXISTS ugie_projects (
        id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id        UUID        NOT NULL,
        name           TEXT        NOT NULL,
        description    TEXT        NOT NULL DEFAULT '',
        deadline       DATE,
        status         TEXT        NOT NULL DEFAULT 'active',
        repo_id        UUID,
        repo_full_name TEXT,
        team_members   JSONB       NOT NULL DEFAULT '[]'::jsonb,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    """
    try:
        # Supabase service-role can execute raw SQL via postgrest RPC if set up,
        # otherwise catch and ignore — table was created via schema.sql migration.
        db.rpc("exec_sql", {"sql": ddl}).execute()
    except Exception:
        pass  # Table already exists or RPC not available — proceed normally


def _get_project_or_404(project_id: str, user_id: str, db: Client) -> dict:
    res = (
        db.table("ugie_projects")
        .select("*")
        .eq("id", project_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Project not found")
    return res.data[0]

# ─── Routes ──────────────────────────────────────────────────

@router.post("", summary="Create a project")
async def create_project(
    body: ProjectCreate,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    row: Dict[str, Any] = {
        "user_id": current_user["id"],
        "name": body.name,
        "description": body.description,
        "status": "active",
        "team_members": body.team_members,
    }
    if body.deadline:
        row["deadline"] = body.deadline
    if body.repo_id:
        row["repo_id"] = body.repo_id
    if body.repo_full_name:
        row["repo_full_name"] = body.repo_full_name

    try:
        result = db.table("ugie_projects").insert(row).execute()
    except Exception as exc:
        exc_str = str(exc)
        # Table may not exist yet — return a clear error
        if "relation" in exc_str and "does not exist" in exc_str:
            raise HTTPException(
                status_code=503,
                detail="ugie_projects table not found. Run schema migration first.",
            )
        raise HTTPException(status_code=500, detail=f"DB error: {exc_str}")

    if not result.data:
        raise HTTPException(status_code=500, detail="Insert returned no data")
    return result.data[0]


@router.get("", summary="List all projects for current user")
async def list_projects(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> list:
    try:
        result = (
            db.table("ugie_projects")
            .select("*")
            .eq("user_id", current_user["id"])
            .order("created_at", desc=True)
            .execute()
        )
    except Exception as exc:
        exc_str = str(exc)
        if "relation" in exc_str and "does not exist" in exc_str:
            return []   # Table not created yet — return empty list gracefully
        raise HTTPException(status_code=500, detail=str(exc))
    return result.data or []


@router.get("/{project_id}", summary="Get a single project")
async def get_project(
    project_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    return _get_project_or_404(project_id, current_user["id"], db)


@router.patch("/{project_id}", summary="Update a project")
async def update_project(
    project_id: str,
    body: ProjectUpdate,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    _get_project_or_404(project_id, current_user["id"], db)

    updates: Dict[str, Any] = {}
    if body.name is not None:
        updates["name"] = body.name
    if body.description is not None:
        updates["description"] = body.description
    if body.deadline is not None:
        updates["deadline"] = body.deadline
    if body.status is not None:
        updates["status"] = body.status
    if body.repo_id is not None:
        updates["repo_id"] = body.repo_id
    if body.repo_full_name is not None:
        updates["repo_full_name"] = body.repo_full_name
    if body.team_members is not None:
        updates["team_members"] = body.team_members

    if not updates:
        return _get_project_or_404(project_id, current_user["id"], db)

    result = (
        db.table("ugie_projects")
        .update(updates)
        .eq("id", project_id)
        .eq("user_id", current_user["id"])
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=500, detail="Update returned no data")
    return result.data[0]


@router.delete("/{project_id}", summary="Delete a project")
async def delete_project(
    project_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    _get_project_or_404(project_id, current_user["id"], db)
    db.table("ugie_projects").delete().eq("id", project_id).eq("user_id", current_user["id"]).execute()
    return {"deleted": True, "id": project_id}
