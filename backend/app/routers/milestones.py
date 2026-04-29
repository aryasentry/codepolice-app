"""
UGIE Milestones Router
───────────────────────
Full CRUD for project milestones.  Features (checklist items) are stored
as a JSONB column on the milestone row — no separate join table needed.

Endpoints:
  POST   /milestones                   — Create a milestone
  GET    /milestones?frontend_project_id=…  — List milestones for a project
  PATCH  /milestones/{id}              — Update milestone (title, description, deadline, features)
  DELETE /milestones/{id}              — Delete a milestone
"""
from __future__ import annotations

from datetime import date
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from supabase import Client

from app.database import get_db
from app.routers.auth import get_current_user
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/milestones", tags=["Milestones"])


# ─── Pydantic models ──────────────────────────────────────────────────────────

class FeatureIn(BaseModel):
    id: str
    text: str
    done: bool = False


class MilestoneCreate(BaseModel):
    frontend_project_id: str
    title: str
    description: str = ""
    deadline: Optional[date] = None
    features: list[FeatureIn] = []


class MilestoneUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    deadline: Optional[date] = None
    features: Optional[list[FeatureIn]] = None


class MilestoneOut(BaseModel):
    id: str
    frontend_project_id: str
    title: str
    description: str
    deadline: Optional[date] = None
    features: list[Any] = []
    created_by: Optional[str] = None
    created_at: str
    updated_at: str


class MilestoneListResponse(BaseModel):
    milestones: list[MilestoneOut]
    total: int


# ─── Endpoints ────────────────────────────────────────────────────────────────

@router.post("", response_model=MilestoneOut, summary="Create a milestone")
async def create_milestone(
    body: MilestoneCreate,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> MilestoneOut:
    row = {
        "frontend_project_id": body.frontend_project_id,
        "title": body.title.strip(),
        "description": body.description.strip(),
        "deadline": body.deadline.isoformat() if body.deadline else None,
        "features": [f.model_dump() for f in body.features],
        "created_by": current_user.get("login"),
    }
    result = db.table("ugie_milestones").insert(row).execute()
    if not result.data:
        raise HTTPException(status_code=500, detail="Failed to create milestone")
    return MilestoneOut(**result.data[0])


@router.get("", response_model=MilestoneListResponse, summary="List milestones for a project")
async def list_milestones(
    frontend_project_id: str = Query(...),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> MilestoneListResponse:
    result = (
        db.table("ugie_milestones")
        .select("*")
        .eq("frontend_project_id", frontend_project_id)
        .order("created_at", desc=False)
        .execute()
    )
    rows = result.data or []
    return MilestoneListResponse(
        milestones=[MilestoneOut(**r) for r in rows],
        total=len(rows),
    )


@router.patch("/{milestone_id}", response_model=MilestoneOut, summary="Update a milestone")
async def update_milestone(
    milestone_id: str,
    body: MilestoneUpdate,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> MilestoneOut:
    updates: dict = {}
    if body.title is not None:
        updates["title"] = body.title.strip()
    if body.description is not None:
        updates["description"] = body.description.strip()
    if body.deadline is not None:
        updates["deadline"] = body.deadline.isoformat()
    elif body.deadline is None and "deadline" in body.model_fields_set:
        updates["deadline"] = None
    if body.features is not None:
        updates["features"] = [f.model_dump() for f in body.features]

    if not updates:
        # nothing to change — just return current row
        result = db.table("ugie_milestones").select("*").eq("id", milestone_id).execute()
        if not result.data:
            raise HTTPException(status_code=404, detail="Milestone not found")
        return MilestoneOut(**result.data[0])

    result = (
        db.table("ugie_milestones")
        .update(updates)
        .eq("id", milestone_id)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Milestone not found or not updated")
    return MilestoneOut(**result.data[0])


@router.delete("/{milestone_id}", summary="Delete a milestone")
async def delete_milestone(
    milestone_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    db.table("ugie_milestones").delete().eq("id", milestone_id).execute()
    return {"deleted": milestone_id}
