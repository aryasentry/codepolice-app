"""
UGIE Risk Analysis Router
──────────────────────────
Computes project risks from real data:
  - Tasks with no commits from assignee → risk escalates over time
  - Stale PRs and issues
  - AI-flagged blockers from chat
  - Overloaded assignees, unassigned high-priority tasks
  - Smart alerts generated from cross-referencing tasks, commits, PRs, issues

GET /risks/{project_id}  — Full risk analysis for a project
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from supabase import Client

from app.database import get_db
from app.routers.auth import get_current_user
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/risks", tags=["Risks"])


# ── Response Models ──────────────────────────────────────────────────────────

class DelayItem(BaseModel):
    id: str
    title: str
    module: str
    owner: str
    owner_avatar: str
    risk_level: str  # low | medium | high | critical
    description: str
    inactive_days: int
    type: str  # no_commits | pr_stale | behind_schedule | no_update


class PredictedDelay(BaseModel):
    id: str
    title: str
    expected_delay: str
    reason: str
    module: str
    risk_level: str
    confidence: int  # 0-100
    factors: list[str]


class HighPriorityTask(BaseModel):
    id: str
    title: str
    priority: str
    owner: str
    owner_avatar: str
    due_date: str | None
    days_left: int | None
    linked_milestone: str | None = None
    dependency_count: int = 0
    is_demo_blocking: bool = False
    status: str = "todo"


class BlockerItem(BaseModel):
    id: str
    title: str
    status: str  # waiting_review | waiting_api | merge_conflict | unknown_bug | design_pending
    reported_by: str
    reported_by_avatar: str
    affected_area: str
    created_at: str
    days_open: int
    description: str
    assignee: str | None = None


class SmartAlert(BaseModel):
    id: str
    message: str
    severity: str  # low | medium | high | critical
    timestamp: str
    category: str  # overlap | unassigned | stale | overload | build_fail | inactive


class RiskAnalysisResponse(BaseModel):
    delays: list[DelayItem] = []
    predictions: list[PredictedDelay] = []
    high_priority_tasks: list[HighPriorityTask] = []
    blockers: list[BlockerItem] = []
    smart_alerts: list[SmartAlert] = []
    health_score: int = 100  # 0-100


# ── Helpers ──────────────────────────────────────────────────────────────────

def _avatar(name: str | None) -> str:
    if not name:
        return "??"
    parts = name.replace("-", " ").replace("_", " ").split()
    if len(parts) >= 2:
        return (parts[0][0] + parts[1][0]).upper()
    return name[:2].upper()


def _risk_from_days(days: int) -> str:
    if days >= 5:
        return "critical"
    if days >= 3:
        return "high"
    if days >= 2:
        return "medium"
    return "low"


def _days_between(dt: datetime | str | None) -> int:
    if dt is None:
        return 0
    if isinstance(dt, str):
        try:
            dt = datetime.fromisoformat(dt.replace("Z", "+00:00"))
        except Exception:
            return 0
    now = datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, (now - dt).days)


# ── Main Endpoint ────────────────────────────────────────────────────────────

@router.get("/{project_id}", response_model=RiskAnalysisResponse)
async def get_risk_analysis(
    project_id: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
) -> RiskAnalysisResponse:
    """Compute a full risk analysis from tasks, commits, PRs, issues, and chat blockers."""

    user_id = current_user["id"]
    now = datetime.now(timezone.utc)

    # ── 1. Find the linked repo_id for this project ─────────────────────────
    repo_id: str | None = None
    try:
        proj_result = (
            db.table("ugie_projects")
            .select("repo_id")
            .eq("id", project_id)
            .eq("user_id", user_id)
            .maybe_single()
            .execute()
        )
        if proj_result.data:
            repo_id = proj_result.data.get("repo_id")
    except Exception:
        pass

    # ── 2. Fetch tasks for this project ──────────────────────────────────────
    tasks_raw: list[dict] = []
    try:
        result = (
            db.table("ugie_tasks")
            .select("*")
            .eq("frontend_project_id", project_id)
            .or_(f"user_id.eq.{user_id},user_id.is.null")
            .execute()
        )
        tasks_raw = result.data or []
    except Exception as e:
        logger.warning("Failed to fetch tasks: %s", e)

    # ── 3. Fetch recent commits (if repo linked) ────────────────────────────
    commits_raw: list[dict] = []
    if repo_id:
        try:
            since = (now - timedelta(days=30)).isoformat()
            result = (
                db.table("ugie_commits")
                .select("sha, author_login, authored_at, message")
                .eq("repo_id", repo_id)
                .gte("authored_at", since)
                .order("authored_at", desc=True)
                .limit(500)
                .execute()
            )
            commits_raw = result.data or []
        except Exception as e:
            logger.warning("Failed to fetch commits: %s", e)

    # ── 4. Fetch PRs (if repo linked) ───────────────────────────────────────
    prs_raw: list[dict] = []
    if repo_id:
        try:
            result = (
                db.table("ugie_pull_requests")
                .select("number, title, state, author_login, merged, created_at, merged_at, additions, deletions, changed_files")
                .eq("repo_id", repo_id)
                .order("created_at", desc=True)
                .limit(100)
                .execute()
            )
            prs_raw = result.data or []
        except Exception as e:
            logger.warning("Failed to fetch PRs: %s", e)

    # ── 5. Fetch open issues (if repo linked) ───────────────────────────────
    issues_raw: list[dict] = []
    if repo_id:
        try:
            result = (
                db.table("ugie_issues")
                .select("number, title, state, author_login, assignee_login, created_at, updated_at, comments_count")
                .eq("repo_id", repo_id)
                .eq("state", "open")
                .order("created_at", desc=True)
                .limit(100)
                .execute()
            )
            issues_raw = result.data or []
        except Exception as e:
            logger.warning("Failed to fetch issues: %s", e)

    # ── 6. Fetch AI-detected blockers from chat ─────────────────────────────
    blockers_from_chat: list[dict] = []
    try:
        result = (
            db.table("ugie_chat_detections")
            .select("id, title, assignee_login, priority, status, metadata, created_at")
            .eq("project_id", project_id)
            .eq("type", "blocker")
            .neq("status", "dismissed")
            .order("created_at", desc=True)
            .limit(50)
            .execute()
        )
        blockers_from_chat = result.data or []
    except Exception as e:
        logger.warning("Failed to fetch chat detections: %s", e)

    # ── Build per-assignee commit map ────────────────────────────────────────
    # Map: login -> latest commit datetime
    latest_commit_by_user: dict[str, datetime] = {}
    for c in commits_raw:
        login = (c.get("author_login") or "").lower()
        if not login:
            continue
        try:
            dt = datetime.fromisoformat(c["authored_at"].replace("Z", "+00:00"))
        except Exception:
            continue
        if login not in latest_commit_by_user or dt > latest_commit_by_user[login]:
            latest_commit_by_user[login] = dt

    # ═══════════════════════════════════════════════════════════════════════
    # DELAYS: Tasks where assignee hasn't committed since task was created
    # ═══════════════════════════════════════════════════════════════════════
    delays: list[DelayItem] = []
    for task in tasks_raw:
        if task.get("status") == "done":
            continue
        assignee = (task.get("assignee") or "").strip()
        if not assignee:
            continue

        assignee_lower = assignee.lower()
        task_created = task.get("created_at")
        task_created_dt = None
        if task_created:
            try:
                task_created_dt = datetime.fromisoformat(task_created.replace("Z", "+00:00"))
            except Exception:
                task_created_dt = None

        # How many days since the task was created/updated with no commit from assignee?
        last_commit_dt = latest_commit_by_user.get(assignee_lower)
        if task_created_dt:
            if last_commit_dt and last_commit_dt > task_created_dt:
                # They DID commit after the task was created — not inactive
                continue
            inactive_days = _days_between(task_created)
        else:
            inactive_days = _days_between(last_commit_dt) if last_commit_dt else 0

        if inactive_days < 1:
            continue

        risk = _risk_from_days(inactive_days)
        delay_type = "no_commits"

        # Check if there's also a stale PR from this user
        user_prs = [p for p in prs_raw if (p.get("author_login") or "").lower() == assignee_lower and p.get("state") == "open"]
        if user_prs:
            delay_type = "pr_stale"

        # Check if behind schedule (has deadline and close to it)
        deadline = task.get("deadline")
        if deadline:
            try:
                dl = datetime.fromisoformat(deadline).replace(tzinfo=timezone.utc)
                if dl < now + timedelta(days=3):
                    delay_type = "behind_schedule"
                    if risk in ("low", "medium"):
                        risk = "high"
            except Exception:
                pass

        tags = task.get("tags") or []
        module = tags[0] if tags else task.get("source", "General")

        delays.append(DelayItem(
            id=task["id"],
            title=task.get("title", "Untitled"),
            module=module,
            owner=assignee,
            owner_avatar=_avatar(assignee),
            risk_level=risk,
            description=f"No commits from {assignee} in {inactive_days} day(s) since task was created."
                        + (f" Deadline approaching ({deadline})." if deadline else ""),
            inactive_days=inactive_days,
            type=delay_type,
        ))

    # Also check for stale open PRs
    for pr in prs_raw:
        if pr.get("state") != "open" or pr.get("merged"):
            continue
        days_open = _days_between(pr.get("created_at"))
        if days_open < 3:
            continue
        author = pr.get("author_login") or "unknown"
        # Skip if we already have a delay for this user's task
        if any(d.owner.lower() == author.lower() for d in delays):
            continue
        risk = _risk_from_days(days_open)
        delays.append(DelayItem(
            id=f"pr-{pr['number']}",
            title=f"PR #{pr['number']} — {pr.get('title', 'Untitled')}",
            module="Pull Request",
            owner=author,
            owner_avatar=_avatar(author),
            risk_level=risk,
            description=f"Pull request open for {days_open} days without merge.",
            inactive_days=days_open,
            type="pr_stale",
        ))

    # Sort delays by risk severity
    risk_order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    delays.sort(key=lambda d: (risk_order.get(d.risk_level, 9), -d.inactive_days))

    # ═══════════════════════════════════════════════════════════════════════
    # BLOCKERS: From AI-detected chat blockers + stale critical issues
    # ═══════════════════════════════════════════════════════════════════════
    blockers: list[BlockerItem] = []
    for b in blockers_from_chat:
        days_open = _days_between(b.get("created_at"))
        meta = b.get("metadata") or {}
        blockers.append(BlockerItem(
            id=b["id"],
            title=b.get("title", "Untitled blocker"),
            status="waiting_api",  # default
            reported_by=meta.get("reporter", "AI Detection"),
            reported_by_avatar=_avatar(meta.get("reporter", "AI")),
            affected_area=meta.get("area", "General"),
            created_at=b.get("created_at", now.isoformat()),
            days_open=days_open,
            description=b.get("title", ""),
            assignee=b.get("assignee_login"),
        ))

    # Stale issues as blockers
    for issue in issues_raw:
        days_open = _days_between(issue.get("created_at"))
        if days_open < 5:
            continue
        comments = issue.get("comments_count", 0)
        if comments > 3:
            continue  # actively discussed
        blockers.append(BlockerItem(
            id=f"issue-{issue['number']}",
            title=f"Issue #{issue['number']}: {issue.get('title', '')}",
            status="unknown_bug",
            reported_by=issue.get("author_login", "unknown"),
            reported_by_avatar=_avatar(issue.get("author_login")),
            affected_area="Issue Tracker",
            created_at=issue.get("created_at", now.isoformat()),
            days_open=days_open,
            description=f"Open issue for {days_open} days with {comments} comments. Assigned to: {issue.get('assignee_login', 'unassigned')}.",
            assignee=issue.get("assignee_login"),
        ))

    # ═══════════════════════════════════════════════════════════════════════
    # HIGH PRIORITY TASKS
    # ═══════════════════════════════════════════════════════════════════════
    high_priority_tasks: list[HighPriorityTask] = []
    for task in tasks_raw:
        if task.get("status") == "done":
            continue
        priority = task.get("priority", "medium")
        if priority not in ("critical", "high", "medium"):
            continue

        deadline = task.get("deadline")
        days_left = None
        due_date_str = None
        if deadline:
            try:
                dl = datetime.fromisoformat(deadline).replace(tzinfo=timezone.utc)
                days_left = max(0, (dl - now).days)
                due_date_str = deadline
            except Exception:
                pass

        tags = task.get("tags") or []
        high_priority_tasks.append(HighPriorityTask(
            id=task["id"],
            title=task.get("title", "Untitled"),
            priority=priority,
            owner=task.get("assignee") or "Unassigned",
            owner_avatar=_avatar(task.get("assignee") or "Unassigned"),
            due_date=due_date_str,
            days_left=days_left,
            linked_milestone=tags[0] if tags else None,
            is_demo_blocking=priority == "critical",
            status=task.get("status", "todo"),
        ))

    # Sort: critical first, then by days_left ascending
    priority_order = {"critical": 0, "high": 1, "medium": 2}
    high_priority_tasks.sort(key=lambda t: (priority_order.get(t.priority, 9), t.days_left if t.days_left is not None else 999))

    # ═══════════════════════════════════════════════════════════════════════
    # PREDICTIONS: Rule-based risk predictions
    # ═══════════════════════════════════════════════════════════════════════
    predictions: list[PredictedDelay] = []

    # Count in-progress tasks per assignee
    assignee_load: dict[str, int] = {}
    for task in tasks_raw:
        if task.get("status") in ("in-progress", "review"):
            a = (task.get("assignee") or "").strip().lower()
            if a:
                assignee_load[a] = assignee_load.get(a, 0) + 1

    # Prediction: overloaded assignees with upcoming deadlines
    for assignee, load in assignee_load.items():
        if load < 3:
            continue
        upcoming = [
            t for t in tasks_raw
            if (t.get("assignee") or "").lower() == assignee
            and t.get("deadline")
            and t.get("status") != "done"
        ]
        if not upcoming:
            continue
        earliest_deadline = None
        for t in upcoming:
            try:
                dl = datetime.fromisoformat(t["deadline"]).replace(tzinfo=timezone.utc)
                if earliest_deadline is None or dl < earliest_deadline:
                    earliest_deadline = dl
            except Exception:
                pass

        days_until = (earliest_deadline - now).days if earliest_deadline else 99
        confidence = min(95, 50 + load * 10 + max(0, 7 - days_until) * 5)
        expected = f"{max(1, days_until // 2)}–{max(2, days_until)} days"

        factors = [
            f"{assignee} has {load} active in-progress tasks",
            f"Earliest deadline in {days_until} days",
        ]
        if assignee not in latest_commit_by_user:
            factors.append("No recent commits detected")

        predictions.append(PredictedDelay(
            id=f"pred-overload-{assignee}",
            title=f"{assignee} may miss deadlines (overloaded)",
            expected_delay=expected,
            reason=f"{assignee} has {load} active tasks with deadline approaching",
            module="Workload",
            risk_level="high" if confidence >= 70 else "medium",
            confidence=confidence,
            factors=factors,
        ))

    # Prediction: stale PRs blocking progress
    stale_prs = [p for p in prs_raw if p.get("state") == "open" and _days_between(p.get("created_at")) >= 5]
    for pr in stale_prs[:3]:
        days_open = _days_between(pr.get("created_at"))
        confidence = min(90, 40 + days_open * 8)
        predictions.append(PredictedDelay(
            id=f"pred-pr-{pr['number']}",
            title=f"PR #{pr['number']} merge likely delayed",
            expected_delay=f"{max(1, days_open - 3)}–{days_open} days",
            reason=f"Open for {days_open} days without merge",
            module="Code Review",
            risk_level="critical" if days_open >= 7 else "high",
            confidence=confidence,
            factors=[
                f"PR open for {days_open} days",
                f"{pr.get('additions', 0)} additions, {pr.get('deletions', 0)} deletions",
                f"{pr.get('changed_files', 0)} files changed",
            ],
        ))

    # ═══════════════════════════════════════════════════════════════════════
    # SMART ALERTS: Cross-referencing all data
    # ═══════════════════════════════════════════════════════════════════════
    smart_alerts: list[SmartAlert] = []
    alert_idx = 0

    # Alert: Overloaded assignees
    for assignee, load in assignee_load.items():
        if load >= 4:
            alert_idx += 1
            smart_alerts.append(SmartAlert(
                id=f"alert-{alert_idx}",
                message=f"{assignee} has {load} active in-progress tasks — possible overload",
                severity="medium" if load < 5 else "high",
                timestamp=now.isoformat(),
                category="overload",
            ))

    # Alert: Unassigned high-priority tasks
    unassigned_high = [t for t in tasks_raw if not t.get("assignee") and t.get("priority") in ("critical", "high") and t.get("status") != "done"]
    for t in unassigned_high:
        alert_idx += 1
        smart_alerts.append(SmartAlert(
            id=f"alert-{alert_idx}",
            message=f"High-priority task '{t['title']}' has no assignee",
            severity="high",
            timestamp=t.get("created_at", now.isoformat()),
            category="unassigned",
        ))

    # Alert: critical tasks with no commit activity from assignee
    for delay in delays:
        if delay.risk_level in ("critical", "high") and delay.inactive_days >= 3:
            alert_idx += 1
            smart_alerts.append(SmartAlert(
                id=f"alert-{alert_idx}",
                message=f"No commits from {delay.owner} on '{delay.title}' for {delay.inactive_days} days",
                severity=delay.risk_level,
                timestamp=now.isoformat(),
                category="inactive",
            ))

    # Alert: stale issues  
    stale_issues = [i for i in issues_raw if _days_between(i.get("created_at")) >= 7]
    for issue in stale_issues[:3]:
        days = _days_between(issue.get("created_at"))
        alert_idx += 1
        smart_alerts.append(SmartAlert(
            id=f"alert-{alert_idx}",
            message=f"Issue #{issue['number']} '{issue.get('title', '')}' open for {days} days without resolution",
            severity="high" if days >= 10 else "medium",
            timestamp=issue.get("created_at", now.isoformat()),
            category="stale",
        ))

    # Alert: overlapping work detection (multiple people assigned similar-tag tasks)
    tag_owners: dict[str, list[str]] = {}
    for task in tasks_raw:
        if task.get("status") == "done":
            continue
        assignee = (task.get("assignee") or "").strip()
        if not assignee:
            continue
        for tag in (task.get("tags") or []):
            tag_lower = tag.lower()
            if tag_lower not in tag_owners:
                tag_owners[tag_lower] = []
            if assignee not in tag_owners[tag_lower]:
                tag_owners[tag_lower].append(assignee)
    for tag, owners in tag_owners.items():
        if len(owners) >= 2:
            alert_idx += 1
            smart_alerts.append(SmartAlert(
                id=f"alert-{alert_idx}",
                message=f"{' and '.join(owners[:3])} both working on '{tag}' tasks — potential overlap",
                severity="medium",
                timestamp=now.isoformat(),
                category="overlap",
            ))

    # Sort alerts by severity
    sev_order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    smart_alerts.sort(key=lambda a: sev_order.get(a.severity, 9))

    # ═══════════════════════════════════════════════════════════════════════
    # HEALTH SCORE
    # ═══════════════════════════════════════════════════════════════════════
    critical_count = len([d for d in delays if d.risk_level == "critical"])
    high_count = len([d for d in delays if d.risk_level == "high"])
    blocker_count = len(blockers)
    score = max(0, 100 - critical_count * 15 - high_count * 8 - blocker_count * 5
                - len([a for a in smart_alerts if a.severity == "critical"]) * 10)

    return RiskAnalysisResponse(
        delays=delays,
        predictions=predictions,
        high_priority_tasks=high_priority_tasks,
        blockers=blockers,
        smart_alerts=smart_alerts,
        health_score=score,
    )
