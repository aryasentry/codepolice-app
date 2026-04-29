"""
UGIE Group Chat Router
───────────────────────
Endpoints:
  GET  /groupchat/{project_id}/messages  — fetch stored messages (paginated)
  POST /groupchat/{project_id}/message   — send a message + AI analysis
  GET  /groupchat/{project_id}/members   — list collaborators for this project

AI analysis pipeline (on every user message):
  1. Store user message in ugie_chat_messages
  2. Call OpenAI to scan for: tasks, deadlines, reminders, instructions
  3. Create ugie_tasks rows for detected tasks
  4. Store AI reply message
  5. Return AI reply + extracted_items (for frontend notifications)
"""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Query, HTTPException
from pydantic import BaseModel
from supabase import Client

from app.config import get_settings
from app.database import get_db
from app.routers.auth import get_current_user
from app.utils.logging import get_logger

logger = get_logger(__name__)
router = APIRouter(prefix="/groupchat", tags=["Group Chat"])
settings = get_settings()


# ─── Schemas ────────────────────────────────────────────────────────────────

class SendMessageRequest(BaseModel):
    content: str
    repo_id: Optional[str] = None           # linked repo for member lookup
    current_view: Optional[str] = None      # page the sender is on
    page_content: Optional[str] = None      # scraped visible text


class ExtractedItem(BaseModel):
    type: str          # "task" | "deadline" | "reminder" | "instruction"
    title: str
    assignee: Optional[str] = None
    deadline: Optional[str] = None          # YYYY-MM-DD
    priority: Optional[str] = "medium"
    task_id: Optional[str] = None           # set if saved to DB


# ─── AI Analysis Prompt ──────────────────────────────────────────────────────

_ANALYSIS_PROMPT = """You are CodePolice AI, embedded in a team group chat for software project management.

Your roles:
1. Scan the latest message for any of the 6 item types below
2. Generate a helpful, brief reply (1-3 sentences, natural — not robotic)
3. Every detected item MUST have an "assignee" (the person it is directed at)

Return ONLY valid JSON (no markdown fences):
{{
  "reply": "your natural reply",
  "extracted_items": [
    {{
      "type": "task|decision|deadline|reminder|instruction|blocker",
      "title": "clear, actionable title",
      "assignee": "github_login — REQUIRED, see rules below",
      "deadline": "YYYY-MM-DD or null",
      "priority": "low|medium|high|critical"
    }}
  ]
}}

ASSIGNEE RULES (always fill this):
- "I'll do X" / "I will X" / "I'm handling X"  → sender's login
- "@person will / should / needs to X"          → that person's login
- "can you / could you X" (talking to someone)  → that person's login if identifiable, else sender
- decision/instruction with no clear owner      → sender's login (proposer owns it)
- blocker with no clear owner                   → sender's login (reporter owns it)
- Never leave assignee null

ITEM TYPE RULES:
- task       : a concrete action someone commits to or is asked to do
- decision   : something agreed upon / chosen ("we'll use X", "let's go with Y", "decided to Z")
- deadline   : a date mentioned for a deliverable ("due by Friday", "before March 5", "by EOD")
- reminder   : "remind me", "don't forget", "make sure to", "remember to"
- instruction: a directive to the whole team ("everyone should…", "please update…", "from now on…")
- blocker    : something blocking progress ("blocked on X", "can't proceed until Y", "waiting for Z")

Only extract items clearly stated. If nothing qualifies, return empty list.

Project members (use their logins for assignee): {collaborators}
Sender's login (use for self-referential items): {sender_login}
Current page the user is on: {current_view}
Today's date: {today}

Recent conversation:
{conversation}"""


async def run_ai_analysis(
    content: str,
    sender_login: str,
    conversation_history: list[dict],
    collaborators: list[dict],
    current_view: str,
    page_content: Optional[str],
) -> dict:
    """Calls OpenAI to analyze a chat message and generate a reply + extracted items."""
    try:
        from openai import AsyncOpenAI

        api_key = settings.openai_api_key
        if not api_key:
            return {"reply": "AI analysis unavailable (no API key).", "extracted_items": []}

        client = AsyncOpenAI(api_key=api_key)

        collab_str = ", ".join(
            f"@{c.get('login', c.get('github_login', '?'))}"
            for c in collaborators[:10]
        ) or "None"

        # Last 8 messages as conversation context
        recent = conversation_history[-8:] if len(conversation_history) > 8 else conversation_history
        conv_str = "\n".join(
            f"[{m.get('sender_name', 'Unknown')}]: {m.get('content', '')}"
            for m in recent
        )
        conv_str += f"\n[Current message by @{sender_login}]: {content}"

        if page_content:
            conv_str += f"\n\n[Page the user is viewing]:\n{page_content[:1000]}"

        prompt = _ANALYSIS_PROMPT.format(
            collaborators=collab_str,
            sender_login=sender_login,
            current_view=current_view or "unknown",
            today=date.today().isoformat(),
            conversation=conv_str,
        )

        response = await client.chat.completions.create(
            model=settings.openai_model,
            messages=[
                {"role": "system", "content": "You are CodePolice AI in a team group chat. Always respond in the JSON format specified."},
                {"role": "user", "content": prompt},
            ],
            response_format={"type": "json_object"},
            max_tokens=800,
        )

        raw = response.choices[0].message.content or "{}"
        result = json.loads(raw)

        # Fallback: if AI left assignee null/empty, default to sender
        for item in result.get("extracted_items", []):
            if not item.get("assignee"):
                item["assignee"] = sender_login

        return {
            "reply": result.get("reply", "Got it."),
            "extracted_items": result.get("extracted_items", []),
        }

    except Exception as exc:
        logger.error("AI groupchat analysis error", extra={"error": str(exc)})
        return {"reply": "I couldn't process that right now.", "extracted_items": []}


def _save_message(
    db: Client,
    project_id: str,
    sender_login: str,
    sender_name: str,
    sender_avatar: Optional[str],
    role: str,
    content: str,
    metadata: Optional[dict] = None,
) -> dict:
    """Insert a message into ugie_chat_messages, strip unknown columns on PGRST204."""
    import re as _re
    row = {
        "project_id": project_id,
        "sender_login": sender_login,
        "sender_name": sender_name,
        "sender_avatar": sender_avatar,
        "role": role,
        "content": content,
        "metadata": metadata or {},
    }
    current_row = dict(row)
    for _ in range(5):
        try:
            result = db.table("ugie_chat_messages").insert(current_row).execute()
            if result.data:
                return result.data[0]
            break
        except Exception as exc:
            exc_str = str(exc)
            if "PGRST204" in exc_str:
                m = _re.search(r"find the '([^']+)' column", exc_str)
                if m and m.group(1) in current_row:
                    current_row.pop(m.group(1))
                    continue
            logger.error("chat message insert error", extra={"error": exc_str})
            break
    return {**row, "id": "local", "created_at": datetime.now(timezone.utc).isoformat()}


def _save_task(db: Client, item: dict, project_id: str, current_user: dict) -> Optional[str]:
    """Persist a detected task to ugie_tasks. Returns the task id or None."""
    import re as _re
    row = {
        "user_id": current_user["id"],
        "frontend_project_id": project_id,
        "title": item.get("title", "Untitled task"),
        "assignee": item.get("assignee"),
        "priority": item.get("priority", "medium"),
        "deadline": item.get("deadline"),
        "tags": ["chat"],
        "status": "todo",
        "story_points": 1,
        "created_by": current_user.get("login"),
        "source": "chat_ai",
    }
    current_row = dict(row)
    FK_COLUMNS = ("user_id",)
    for _ in range(8):
        try:
            result = db.table("ugie_tasks").insert(current_row).execute()
            if result.data:
                return result.data[0]["id"]
            break
        except Exception as exc:
            exc_str = str(exc)
            stripped = None
            if "23503" in exc_str:
                for fk in FK_COLUMNS:
                    if fk in exc_str and fk in current_row:
                        stripped = fk
                        break
            elif "PGRST204" in exc_str:
                m = _re.search(r"find the '([^']+)' column", exc_str)
                if m and m.group(1) in current_row:
                    stripped = m.group(1)
            if stripped:
                current_row.pop(stripped)
            else:
                logger.error("task insert error", extra={"error": exc_str})
                break
    return None


def _save_detection(
    db: Client,
    item: dict,
    project_id: str,
    source_message_id: Optional[str],
    task_id: Optional[str] = None,
) -> Optional[str]:
    """
    Persist any detected item to ugie_chat_detections.
    Returns the detection id or None on failure.
    """
    import re as _re

    raw_deadline = item.get("deadline")
    # Coerce deadline to date-only string (YYYY-MM-DD) or None
    if raw_deadline and not isinstance(raw_deadline, str):
        raw_deadline = str(raw_deadline)
    if raw_deadline and len(raw_deadline) > 10:
        raw_deadline = raw_deadline[:10]

    row = {
        "project_id":        project_id,
        "source_message_id": source_message_id,
        "type":              item.get("type", "task"),
        "title":             item.get("title", "Untitled"),
        "assignee_login":    item.get("assignee"),
        "deadline":          raw_deadline or None,
        "priority":          item.get("priority", "medium"),
        "task_id":           task_id,
        "status":            "open",
        "metadata":          {"raw": item},
    }
    current_row = dict(row)
    for _ in range(6):
        try:
            result = db.table("ugie_chat_detections").insert(current_row).execute()
            if result.data:
                return result.data[0]["id"]
            break
        except Exception as exc:
            exc_str = str(exc)
            if "PGRST204" in exc_str:
                import re as _re2
                m = _re2.search(r"find the '([^']+)' column", exc_str)
                if m and m.group(1) in current_row:
                    current_row.pop(m.group(1))
                    continue
            logger.error("detection insert error", extra={"error": exc_str, "type": item.get("type")})
            break
    return None


# ─── Routes ──────────────────────────────────────────────────────────────────

@router.get("/{project_id}/messages", summary="Fetch group chat messages")
async def get_messages(
    project_id: str,
    limit: int = Query(50, ge=1, le=200),
    before: Optional[str] = Query(None, description="ISO timestamp — fetch messages before this"),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Returns the latest messages for a project group chat, newest-first."""
    try:
        q = (
            db.table("ugie_chat_messages")
            .select("*")
            .eq("project_id", project_id)
            .order("created_at", desc=True)
            .limit(limit)
        )
        if before:
            q = q.lt("created_at", before)

        result = q.execute()
        messages = list(reversed(result.data or []))
        return {"messages": messages, "total": len(messages)}
    except Exception as exc:
        logger.error("fetch messages error", extra={"error": str(exc)})
        # Table might not exist yet — return empty
        return {"messages": [], "total": 0}


@router.get("/{project_id}/members", summary="Get chat members (project collaborators)")
async def get_members(
    project_id: str,
    repo_id: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Returns collaborators for the linked repo (or just the current user if no repo)."""
    members = []

    if repo_id:
        try:
            result = (
                db.table("ugie_repo_collaborators")
                .select("github_identity_id, permission, role_name, ugie_github_identities(github_login, avatar_url, name)")
                .eq("repo_id", repo_id)
                .execute()
            )
            for row in (result.data or []):
                identity = row.get("ugie_github_identities") or {}
                members.append({
                    "login": identity.get("github_login", "unknown"),
                    "name": identity.get("name") or identity.get("github_login", "Unknown"),
                    "avatar_url": identity.get("avatar_url"),
                    "permission": row.get("permission", "read"),
                    "is_current_user": identity.get("github_login") == current_user.get("login"),
                })
        except Exception as exc:
            logger.error("fetch members error", extra={"error": str(exc)})

    # Always include the current user
    if not any(m["login"] == current_user.get("login") for m in members):
        members.insert(0, {
            "login": current_user.get("login", "you"),
            "name": current_user.get("login", "You"),
            "avatar_url": current_user.get("avatar_url"),
            "permission": "admin",
            "is_current_user": True,
        })

    return {"members": members}


@router.post("/{project_id}/message", summary="Send a message and get AI analysis")
async def send_message(
    project_id: str,
    body: SendMessageRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """
    1. Saves user message to DB
    2. Runs OpenAI analysis for tasks/deadlines/reminders
    3. Saves AI reply to DB  
    4. Returns both messages + extracted_items (for browser notifications)
    """
    sender_login = current_user.get("login", "user")
    sender_name = current_user.get("login", "User")

    # ── Save user message ────────────────────────────────────────────────────
    user_msg = _save_message(
        db, project_id, sender_login, sender_name,
        None, "user", body.content,
    )

    # ── Fetch recent history for context ────────────────────────────────────
    try:
        history_result = (
            db.table("ugie_chat_messages")
            .select("sender_name, content, role")
            .eq("project_id", project_id)
            .order("created_at", desc=True)
            .limit(10)
            .execute()
        )
        history = list(reversed(history_result.data or []))
    except Exception:
        history = []

    # ── Fetch collaborators for context ──────────────────────────────────────
    collaborators: list[dict] = []
    if body.repo_id:
        try:
            collab_result = (
                db.table("ugie_repo_collaborators")
                .select("ugie_github_identities(github_login)")
                .eq("repo_id", body.repo_id)
                .execute()
            )
            collaborators = [
                {"login": r.get("ugie_github_identities", {}).get("github_login", "?")}
                for r in (collab_result.data or [])
            ]
        except Exception:
            pass

    # ── Run AI analysis ─────────────────────────────────────────────────────
    analysis = await run_ai_analysis(
        content=body.content,
        sender_login=sender_login,
        conversation_history=history,
        collaborators=collaborators,
        current_view=body.current_view or "unknown",
        page_content=body.page_content,
    )

    extracted_items: list[dict] = analysis.get("extracted_items", [])
    ai_reply: str = analysis.get("reply", "Got it.")

    # ── Persist every detected item ─────────────────────────────────────────
    # For tasks: also save to ugie_tasks, then link via task_id
    # For everything else: save to ugie_chat_detections only
    # source_message_id is user_msg.id (might be "local" if insert failed)
    source_id: Optional[str] = user_msg.get("id") if user_msg.get("id") != "local" else None

    _TYPE_EMOJI = {
        "task":        "📋",
        "decision":    "🔔",
        "deadline":    "📅",
        "reminder":    "⏰",
        "instruction": "📌",
        "blocker":     "🚧",
    }

    item_lines = []
    for item in extracted_items:
        t = item.get("type", "task")
        title = item.get("title", "")
        assignee = item.get("assignee") or sender_login
        deadline = item.get("deadline", "")
        item["assignee"] = assignee  # ensure fallback is set

        task_id: Optional[str] = None
        if t == "task":
            task_id = _save_task(db, item, project_id, current_user)
            if task_id:
                item["task_id"] = task_id

        det_id = _save_detection(db, item, project_id, source_id, task_id)
        if det_id:
            item["detection_id"] = det_id

        emoji = _TYPE_EMOJI.get(t, "📌")
        assignee_str = f" → @{assignee}"
        deadline_str = f" (due {deadline})" if deadline else ""
        item_lines.append(f"{emoji} {t.capitalize()}: {title}{assignee_str}{deadline_str}")

    if item_lines:
        ai_reply = ai_reply + "\n\n" + "\n".join(item_lines)

    # ── Save AI reply message ────────────────────────────────────────────────
    ai_msg = _save_message(
        db, project_id, "codepolice-ai", "CodePolice AI",
        None, "ai", ai_reply,
        metadata={"extracted_items": extracted_items},
    )

    return {
        "user_message": user_msg,
        "ai_message": ai_msg,
        "extracted_items": extracted_items,
    }


@router.get("/{project_id}/detections", summary="Fetch all AI-detected items for a project")
async def get_detections(
    project_id: str,
    type: Optional[str] = Query(None, description="Filter by type: task|decision|deadline|reminder|instruction|blocker"),
    assignee: Optional[str] = Query(None, description="Filter by assignee github login"),
    status: Optional[str] = Query(None, description="Filter by status: open|acknowledged|done|dismissed"),
    limit: int = Query(50, ge=1, le=200),
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Returns AI-detected items (tasks, decisions, blockers, etc.) for a project, newest first."""
    try:
        q = (
            db.table("ugie_chat_detections")
            .select("*")
            .eq("project_id", project_id)
            .order("created_at", desc=True)
            .limit(limit)
        )
        if type:
            q = q.eq("type", type)
        if assignee:
            q = q.eq("assignee_login", assignee)
        if status:
            q = q.eq("status", status)

        result = q.execute()
        return {"detections": result.data or [], "total": len(result.data or [])}
    except Exception as exc:
        logger.error("fetch detections error", extra={"error": str(exc)})
        return {"detections": [], "total": 0}


@router.patch("/{project_id}/detections/{detection_id}", summary="Update detection status")
async def update_detection_status(
    project_id: str,
    detection_id: str,
    status: str,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Mark a detection as acknowledged / done / dismissed."""
    valid = {"open", "acknowledged", "done", "dismissed"}
    if status not in valid:
        raise HTTPException(status_code=400, detail=f"status must be one of {valid}")
    try:
        db.table("ugie_chat_detections") \
            .update({"status": status}) \
            .eq("id", detection_id) \
            .eq("project_id", project_id) \
            .execute()
        return {"ok": True}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
