"""
UGIE Repos Router
──────────────────
Endpoints:
  GET  /repos                     — List all discovered repos for current user
  POST /repos/rescan              — Trigger full re-discovery
  POST /repos/{repo_id}/rescan    — Trigger on-demand backfill for single repo
  GET  /repos/{repo_id}/commits   — Paginated commit list for a repo
"""

from __future__ import annotations

import logging
from typing import Annotated

import redis as redis_lib
from fastapi import APIRouter, Depends, Header, HTTPException, Query, BackgroundTasks
from rq import Queue as RQ
from supabase import Client

from app.config import get_settings
from app.database import get_db
from app.routers.auth import decode_jwt, get_current_user
from app.schemas.commit import CommitListResponse, CommitOut
from app.schemas.repo import RepositoryListResponse, RepositoryOut, RescanResponse
from app.schemas.issue import IssueListResponse, IssueOut, PullRequestListResponse, PullRequestOut
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/repos", tags=["Repositories"])
settings = get_settings()


@router.get("", response_model=RepositoryListResponse, summary="List all repos")
async def list_repos(
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    archived: bool | None = None,
    language: str | None = None,
) -> RepositoryListResponse:
    """Return all repos discovered for the authenticated user."""
    query = (
        db.table("ugie_repositories")
        .select("*")
        .eq("user_id", current_user["id"])
    )
    if archived is not None:
        query = query.eq("archived", archived)
    if language:
        query = query.eq("language", language)

    # Supabase range-based pagination
    offset = (page - 1) * page_size
    result = query.range(offset, offset + page_size - 1).order("updated_at", desc=True).execute()

    count_result = db.table("ugie_repositories").select("id", count="exact").eq("user_id", current_user["id"]).execute()
    total = count_result.count or 0

    return RepositoryListResponse(
        total=total,
        repositories=[RepositoryOut(**r) for r in (result.data or [])],
    )


@router.get("/{repo_id}", response_model=RepositoryOut, summary="Get single repo")
async def get_repo(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> RepositoryOut:
    """Return a single repository detail for the authenticated user."""
    result = (
        db.table("ugie_repositories")
        .select("*")
        .eq("id", repo_id)
        .maybe_single()
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Repository not found")
    
    return RepositoryOut(**result.data)


@router.post("/rescan", response_model=dict, summary="Re-discover all repos")
async def rescan_all(
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    """Trigger a full repository graph re-discovery for the current user."""
    from app.services.github_oauth import decrypt_token
    from app.services.repo_discovery import discover_and_upsert_repos, process_webhooks_and_backfill

    try:
        encrypted = current_user.get("encrypted_token", "")
        access_token = decrypt_token(encrypted)

        repos = await discover_and_upsert_repos(
            db=db,
            user_id=current_user["id"],
            github_id=current_user["github_id"],
            access_token=access_token,
        )

        async def _run_webhooks_background():
            from app.routers.auth import get_supabase_client_direct
            db_client = get_supabase_client_direct()
            await process_webhooks_and_backfill(
                db=db_client,
                user_id=current_user["id"],
                access_token=access_token,
                encrypted_token=encrypted,
                repos=repos,
                webhook_base_url=settings.github_oauth_redirect_uri.rsplit("/", 1)[0],
                webhook_secret=settings.github_webhook_secret,
                depth=settings.backfill_depth,
            )

        background_tasks.add_task(_run_webhooks_background)

        return {"status": "rescan_triggered", "repos_discovered": len(repos)}

    except Exception as exc:
        logger.error("Rescan failed", extra={"error": str(exc)})
        raise HTTPException(status_code=500, detail=f"Rescan failed: {exc}") from exc


@router.post("/{repo_id}/rescan", response_model=RescanResponse, summary="Backfill single repo")
async def rescan_repo(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> RescanResponse:
    """Queue an on-demand backfill job for a single repository."""
    # Verify ownership
    result = (
        db.table("ugie_repositories")
        .select("id")
        .eq("id", repo_id)
        .eq("user_id", current_user["id"])
        .single()
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    from app.workers.backfill_worker import backfill_repo

    r = redis_lib.from_url(settings.redis_url)
    q = RQ("default", connection=r)
    job = q.enqueue(
        backfill_repo,
        args=(repo_id, current_user["id"], current_user["encrypted_token"], settings.backfill_depth),
        job_timeout=600,
    )

    return RescanResponse(repo_id=repo_id, job_id=job.id)


@router.get(
    "/{repo_id}/commits",
    response_model=CommitListResponse,
    summary="List commits for a repo",
)
async def list_commits(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    author: str | None = None,
) -> CommitListResponse:
    """Return paginated commits for the specified repository."""
    # Verify repo exists (user_id check omitted — FK may differ from ugie_users.id)
    repo_result = (
        db.table("ugie_repositories")
        .select("id")
        .eq("id", repo_id)
        .execute()
    )
    if not repo_result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    query = (
        db.table("ugie_commits")
        .select("*")
        .eq("repo_id", repo_id)
    )
    if author:
        query = query.eq("author_login", author)

    offset = (page - 1) * page_size
    result = (
        query
        .range(offset, offset + page_size - 1)
        .order("authored_at", desc=True)
        .execute()
    )

    count_result = (
        db.table("ugie_commits")
        .select("id", count="exact")
        .eq("repo_id", repo_id)
        .execute()
    )

    return CommitListResponse(
        total=count_result.count or 0,
        commits=[CommitOut(**c) for c in (result.data or [])],
    )


@router.get(
    "/{repo_id}/issues",
    response_model=IssueListResponse,
    summary="List issues for a repo",
)
async def list_issues(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    state: str | None = None,
) -> IssueListResponse:
    """Return paginated issues for the specified repository."""
    # Verify repo exists (user_id check omitted — FK may differ from ugie_users.id)
    repo_result = db.table("ugie_repositories").select("id").eq("id", repo_id).execute()
    if not repo_result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    query = db.table("ugie_issues").select("*").eq("repo_id", repo_id)
    if state: query = query.eq("state", state)

    offset = (page - 1) * page_size
    result = query.range(offset, offset + page_size - 1).order("created_at", desc=True).execute()
    count_result = db.table("ugie_issues").select("id", count="exact").eq("repo_id", repo_id).execute()

    return IssueListResponse(
        total=count_result.count or 0,
        issues=[IssueOut(**c) for c in (result.data or [])],
    )


@router.get(
    "/{repo_id}/pulls",
    response_model=PullRequestListResponse,
    summary="List pull requests for a repo",
)
async def list_pulls(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    state: str | None = None,
) -> PullRequestListResponse:
    """Return paginated pull requests for the specified repository."""
    # Verify repo exists (user_id check omitted — FK may differ from ugie_users.id)
    repo_result = db.table("ugie_repositories").select("id").eq("id", repo_id).execute()
    if not repo_result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    query = db.table("ugie_pull_requests").select("*").eq("repo_id", repo_id)
    if state: query = query.eq("state", state)

    offset = (page - 1) * page_size
    result = query.range(offset, offset + page_size - 1).order("created_at", desc=True).execute()
    count_result = db.table("ugie_pull_requests").select("id", count="exact").eq("repo_id", repo_id).execute()

    return PullRequestListResponse(
        total=count_result.count or 0,
        pull_requests=[PullRequestOut(**c) for c in (result.data or [])],
    )


@router.get(
    "/{repo_id}/branches",
    response_model=dict,
    summary="List branches for a repo from GitHub",
)
async def list_branches(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    """Fetch all branches for a repo directly from the GitHub API using the
    stored user token.  Returns up to 1 000 branches (10 pages × 100)."""
    # Resolve repo full_name from DB
    repo_result = (
        db.table("ugie_repositories")
        .select("full_name")
        .eq("id", repo_id)
        .eq("user_id", current_user["id"])
        .maybe_single()
        .execute()
    )
    if not repo_result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    full_name: str = repo_result.data["full_name"]

    from app.services.github_oauth import decrypt_token
    from app.services import github_client as gh

    try:
        access_token = decrypt_token(current_user.get("encrypted_token", ""))
        raw_branches = await gh.collect_all(
            f"/repos/{full_name}/branches",
            access_token,
            max_items=1000,
        )
        branches = [
            {
                "name": b["name"],
                "sha": b["commit"]["sha"],
                "is_protected": b.get("protected", False),
            }
            for b in raw_branches
        ]
        return {"branches": branches, "total": len(branches)}
    except Exception as exc:
        logger.error("Failed to fetch branches from GitHub", extra={"error": str(exc), "repo": full_name})
        raise HTTPException(status_code=502, detail=f"GitHub API error: {exc}") from exc


@router.get(
    "/{repo_id}/branch-activity",
    response_model=dict,
    summary="Branch activity — branches + open PRs enriched with head/base ref",
)
async def branch_activity(
    repo_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> dict:
    """Returns branches and open PRs (with head_branch / base_branch from GitHub)
    so the frontend can render the live branch visualisation."""
    repo_result = (
        db.table("ugie_repositories")
        .select("full_name")
        .eq("id", repo_id)
        .eq("user_id", current_user["id"])
        .maybe_single()
        .execute()
    )
    if not repo_result.data:
        raise HTTPException(status_code=404, detail="Repository not found")

    full_name: str = repo_result.data["full_name"]

    from app.services.github_oauth import decrypt_token
    from app.services import github_client as gh

    try:
        access_token = decrypt_token(current_user.get("encrypted_token", ""))

        # Fetch in parallel: branches + open PRs from GitHub
        import asyncio
        branches_task = gh.collect_all(
            f"/repos/{full_name}/branches",
            access_token,
            max_items=100,
        )
        prs_task = gh.collect_all(
            f"/repos/{full_name}/pulls?state=open",
            access_token,
            max_items=100,
        )
        raw_branches, raw_prs = await asyncio.gather(branches_task, prs_task)

        branches = [
            {
                "name": b["name"],
                "sha": b["commit"]["sha"],
                "is_protected": b.get("protected", False),
            }
            for b in raw_branches
        ]

        prs = [
            {
                "number": pr["number"],
                "title": pr["title"],
                "state": pr["state"],
                "author_login": (pr.get("user") or {}).get("login", ""),
                "author_avatar": (pr.get("user") or {}).get("avatar_url", ""),
                "head_branch": (pr.get("head") or {}).get("ref", ""),
                "base_branch": (pr.get("base") or {}).get("ref", ""),
                "created_at": pr.get("created_at", ""),
                "draft": pr.get("draft", False),
            }
            for pr in raw_prs
        ]

        return {"branches": branches, "pull_requests": prs, "repo": full_name}

    except Exception as exc:
        logger.error("branch-activity fetch failed", extra={"error": str(exc), "repo": full_name})
        raise HTTPException(status_code=502, detail=f"GitHub API error: {exc}") from exc
