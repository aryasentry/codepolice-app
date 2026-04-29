"""
UGIE AI Router — OpenAI-powered chat endpoint
───────────────────────────────────────────────
POST /ai/chat         — Streaming chat with GPT-4o-mini, repo-context aware
POST /ai/task-create  — Extract task from conversation & save to DB
"""

from __future__ import annotations

import json
import logging
from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.routers.auth import get_current_user
from app.config import get_settings
from app.database import get_db
from app.utils.logging import get_logger
from supabase import Client

logger = get_logger(__name__)
router = APIRouter(prefix="/ai", tags=["AI"])
settings = get_settings()


# ─── Schemas ────────────────────────────────────────────────────────────────

class ChatMessage(BaseModel):
    role: str          # "user" | "model"
    content: str


class RepoContext(BaseModel):
    repo_full_name: Optional[str] = None
    project_name: Optional[str] = None
    deadline: Optional[str] = None
    total_commits_7d: Optional[int] = None
    open_issues: Optional[int] = None
    open_prs: Optional[int] = None
    dormant_days: Optional[int] = None
    top_contributors: Optional[list[dict]] = None
    collaborators: Optional[list[dict]] = None
    current_view: Optional[str] = None   # page/tab currently open
    page_content: Optional[str] = None  # visible text scraped from that page


class ChatRequest(BaseModel):
    messages: list[ChatMessage]
    context: Optional[RepoContext] = None
    frontend_project_id: Optional[str] = None   # used to look up code index store
    use_code_index: bool = False                 # if True, use Gemini File Search


class TaskCreateRequest(BaseModel):
    messages: list[ChatMessage]
    context: Optional[RepoContext] = None
    frontend_project_id: str          # required — the localStorage project UUID
    repo_id: Optional[str] = None     # optional linked Supabase repo UUID


# ─── System Prompt Builder ──────────────────────────────────────────────────

def build_system_prompt(context: Optional[RepoContext]) -> str:
    base = """You are CodePolice AI, an expert software project management assistant embedded inside the CodePolice platform. You help engineering managers and developers understand their projects, identify risks, and make data-driven decisions.

You are concise, insightful, and technically precise. You use markdown formatting naturally — bullet points, bold text, code blocks — but only when it adds clarity. You never fabricate data; if you don't know something, you say so.

Capabilities you have:
- Analyzing GitHub repository activity and contributor patterns
- Identifying project risks, bottlenecks, and delays
- Summarizing team performance and velocity
- Providing actionable recommendations for project health
- Explaining technical concepts clearly
"""

    if not context:
        return base

    ctx_parts = ["\n## Current Project Context\n"]

    if context.project_name:
        ctx_parts.append(f"**Project:** {context.project_name}")
    if context.repo_full_name:
        ctx_parts.append(f"**Repository:** {context.repo_full_name}")
    if context.deadline:
        ctx_parts.append(f"**Deadline:** {context.deadline}")
    if context.total_commits_7d is not None:
        ctx_parts.append(f"**Commits (last 7 days):** {context.total_commits_7d}")
    if context.open_issues is not None:
        ctx_parts.append(f"**Open Issues:** {context.open_issues}")
    if context.open_prs is not None:
        ctx_parts.append(f"**Open PRs:** {context.open_prs}")
    if context.dormant_days is not None and context.dormant_days > 0:
        ctx_parts.append(f"**⚠️ Dormant Days (no commits):** {context.dormant_days}")

    if context.top_contributors:
        contrib_lines = "\n".join(
            f"  - @{c.get('login', '?')}: {c.get('commits', 0)} commits"
            for c in context.top_contributors[:5]
        )
        ctx_parts.append(f"**Top Contributors (30d):**\n{contrib_lines}")

    if context.collaborators:
        collab_lines = "\n".join(
            f"  - @{c.get('login', '?')} ({c.get('permission', 'read')})"
            for c in context.collaborators[:8]
        )
        ctx_parts.append(f"**Collaborators:**\n{collab_lines}")

    if context.current_view:
        ctx_parts.append(
            f"\n**Currently open page:** {context.current_view}\n"
            "The user is viewing this section right now — tailor your response accordingly."
        )

    if context.page_content:
        snippet = context.page_content[:2000]
        ctx_parts.append(
            f"\n**Visible page content (what the user can see):**\n```\n{snippet}\n```\n"
            "Reference specifics from this content when relevant."
        )

    ctx_parts.append(
        "\nUse this project data to provide specific, grounded answers. "
        "Reference actual numbers and names when relevant."
    )

    return base + "\n".join(ctx_parts)


# ─── OpenAI Streaming Generator ──────────────────────────────────────────────

async def openai_stream(request: ChatRequest, user: dict):
    """Yields SSE chunks from the OpenAI streaming API."""
    try:
        from openai import AsyncOpenAI

        api_key = settings.openai_api_key
        if not api_key:
            yield f"data: {json.dumps({'error': 'OPENAI_API_KEY not configured'})}\n\n"
            return

        client = AsyncOpenAI(api_key=api_key)
        system_prompt = build_system_prompt(request.context)

        openai_messages: list[dict] = [{"role": "system", "content": system_prompt}]
        for msg in request.messages:
            role = "assistant" if msg.role in ("assistant", "model") else "user"
            openai_messages.append({"role": role, "content": msg.content})

        stream = await client.chat.completions.create(
            model=settings.openai_model,
            messages=openai_messages,
            stream=True,
            max_tokens=2048,
        )

        async for chunk in stream:
            delta = chunk.choices[0].delta if chunk.choices else None
            if delta and delta.content:
                payload = json.dumps({"text": delta.content})
                yield f"data: {payload}\n\n"

        yield f"data: {json.dumps({'done': True})}\n\n"

    except Exception as exc:
        logger.error("OpenAI stream error", extra={"error": str(exc), "user": user.get("login")})
        yield f"data: {json.dumps({'error': str(exc)})}\n\n"


# ─── Gemini Streaming Generator ─────────────────────────────────────────────────

async def gemini_stream_with_file_search(request: ChatRequest, user: dict, store_name: str):
    """Yields SSE chunks from the Gemini API, grounded in the File Search store."""
    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore

        api_key = settings.gemini_api_key
        if not api_key:
            yield f"data: {json.dumps({'error': 'GEMINI_API_KEY not configured'})}\n\n"
            return

        client = genai.Client(api_key=api_key)
        system_prompt = build_system_prompt(request.context)

        # Build conversation for Gemini
        last_user_msg = next(
            (m.content for m in reversed(request.messages) if m.role == "user"), ""
        )
        history_text = "\n".join(
            f"{m.role.upper()}: {m.content}" for m in request.messages[:-1]
        )
        full_question = (
            f"{system_prompt}\n\n" +
            (f"Previous conversation:\n{history_text}\n\n" if history_text else "") +
            f"User: {last_user_msg}"
        )

        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=full_question,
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

        answer = response.text or ""

        # Append grounding sources
        grounding = response.candidates[0].grounding_metadata if response.candidates else None
        if grounding and grounding.grounding_chunks:
            sources = [c.retrieved_context.title for c in grounding.grounding_chunks if c.retrieved_context and c.retrieved_context.title]
            if sources:
                answer += "\n\n---\n**Sources:** " + ", ".join(f"`{s}`" for s in sources[:5])

        # Stream in ~200-char chunks so the UI feels live
        chunk_size = 200
        for i in range(0, len(answer), chunk_size):
            yield f"data: {json.dumps({'text': answer[i:i+chunk_size]})}\n\n"

        yield f"data: {json.dumps({'done': True})}\n\n"

    except Exception as exc:
        logger.error("Gemini stream error", extra={"error": str(exc), "user": user.get("login")})
        yield f"data: {json.dumps({'error': str(exc)})}\n\n"


# ─── Route ────────────────────────────────────────────────────────────────────────

@router.post("/chat", summary="Streaming AI chat (OpenAI or Gemini File Search)")
async def ai_chat(
    request: ChatRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Streams responses. Uses Gemini File Search when use_code_index=True and a store exists."""
    if not request.messages:
        raise HTTPException(status_code=400, detail="No messages provided")

    # ── Choose backend ─────────────────────────────────────────────────────────
    stream_gen = None
    if request.use_code_index and request.frontend_project_id and settings.gemini_api_key:
        # Look up the ready Gemini store for this project
        store_row = (
            db.table("ugie_code_index_stores")
            .select("store_name")
            .eq("frontend_project_id", request.frontend_project_id)
            .eq("status", "ready")
            .order("last_synced_at", desc=True)
            .limit(1)
            .maybe_single()
            .execute()
        )
        if store_row.data and store_row.data.get("store_name"):
            stream_gen = gemini_stream_with_file_search(
                request, current_user, store_row.data["store_name"]
            )

    if stream_gen is None:
        stream_gen = openai_stream(request, current_user)

    return StreamingResponse(
        stream_gen,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ─── Task-Create Route ────────────────────────────────────────────────────────

_TASK_EXTRACTION_PROMPT = """You are a task creation assistant embedded in a project management tool.
Given a conversation, extract a task to create - or ask a follow-up if needed.

Return ONLY valid JSON (no markdown) in this exact shape:
{{
  "has_enough_info": true,
  "title": "...",
  "description": null,
  "assignee": null,
  "priority": "medium",
  "deadline": null,
  "tags": [],
  "story_points": 1,
  "followup_question": null
}}

Rules:
- "has_enough_info" is true ONLY if a clear action + subject is present.
- "priority" must be: low | medium | high | critical
- "deadline" must be YYYY-MM-DD or null
- "tags": max 3 short lowercase words
- "story_points": 1-13
- Use project member logins to resolve "assignee".
- Write "title" as an action phrase (verb + object).

Project members: {collaborators}
Today's date: {today}"""


@router.post("/task-create", summary="Extract task from conversation and save to DB")
async def ai_task_create(
    request: TaskCreateRequest,
    current_user: dict = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Uses OpenAI to extract task fields from conversation and saves to DB."""
    try:
        from openai import AsyncOpenAI

        api_key = settings.openai_api_key
        if not api_key:
            raise HTTPException(status_code=503, detail="OPENAI_API_KEY not configured")

        client = AsyncOpenAI(api_key=api_key)

        collaborators_text = "None listed"
        if request.context and request.context.collaborators:
            collaborators_text = ", ".join(c.get("login", "?") for c in request.context.collaborators)
        elif request.context and request.context.top_contributors:
            collaborators_text = ", ".join(c.get("login", "?") for c in request.context.top_contributors)

        system = _TASK_EXTRACTION_PROMPT.format(
            collaborators=collaborators_text,
            today=date.today().isoformat(),
        )

        conv_text = "\n".join(
            f"{'User' if m.role == 'user' else 'Assistant'}: {m.content}"
            for m in request.messages
        )

        response = await client.chat.completions.create(
            model=settings.openai_model,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": f"Conversation:\n{conv_text}\n\nExtract the task as JSON."},
            ],
            response_format={"type": "json_object"},
            max_tokens=512,
        )

        raw = response.choices[0].message.content or "{}"
        extracted: dict = json.loads(raw)

    except json.JSONDecodeError as exc:
        logger.error("Task extraction JSON parse error", extra={"raw": raw, "error": str(exc)})
        return {
            "created": False,
            "task": None,
            "message": "I had trouble understanding that. Could you describe the task more clearly?",
        }
    except Exception as exc:
        logger.error("Task extraction error", extra={"error": str(exc)})
        return {
            "created": False,
            "task": None,
            "message": f"Something went wrong: {exc}",
        }

    if not extracted.get("has_enough_info"):
        return {
            "created": False,
            "task": None,
            "message": extracted.get("followup_question") or "Can you give me more details about the task?",
        }

    # ── Save to Supabase ──────────────────────────────────────────────────────
    row = {
        "user_id": current_user["id"],
        "frontend_project_id": request.frontend_project_id,
        "repo_id": request.repo_id,
        "title": extracted["title"],
        "assignee": extracted.get("assignee"),
        "priority": extracted.get("priority", "medium"),
        "deadline": extracted.get("deadline"),
        "tags": extracted.get("tags", []),
        "status": "todo",
        "story_points": extracted.get("story_points", 1),
        "created_by": current_user.get("login"),
        "source": "ai",
    }
    # Retry loop: strip any column that the live table doesn't have yet
    # Handles: 23503 (FK violation) and PGRST204 (column not in schema cache)
    import re as _re
    FK_COLUMNS = ("user_id", "repo_id")
    saved = None
    current_row = {k: v for k, v in row.items()}
    last_exc = None
    for _attempt in range(10):  # max 10 strips before giving up
        try:
            result = db.table("ugie_tasks").insert(current_row).execute()
            if result.data:
                saved = result.data[0]
                break
        except Exception as exc:
            exc_str = str(exc)
            last_exc = exc_str
            stripped_col = None
            if "23503" in exc_str:
                # FK violation — find which FK column and strip it
                for fk_col in FK_COLUMNS:
                    if fk_col in exc_str and fk_col in current_row:
                        stripped_col = fk_col
                        break
            elif "PGRST204" in exc_str:
                # Column doesn't exist in live table — parse column name from message
                m = _re.search(r"find the '([^']+)' column", exc_str)
                if m and m.group(1) in current_row:
                    stripped_col = m.group(1)
            if stripped_col:
                logger.warning(f"ugie_tasks: stripping column '{stripped_col}' and retrying",
                               extra={"error": exc_str})
                current_row = {k: v for k, v in current_row.items() if k != stripped_col}
            else:
                break  # unrecoverable error

    if saved is None:
        logger.error("Task DB insert failed after retries", extra={"error": last_exc})
        return {
            "created": False,
            "task": None,
            "message": f"I extracted the task but couldn't save it: {last_exc}",
        }

    # ── Build friendly confirmation message ───────────────────────────────────
    parts = [f'✅ Task created: **{saved["title"]}**']
    if saved.get("assignee"):
        parts.append(f'👤 Assigned to **{saved["assignee"]}**')
    if saved.get("deadline"):
        parts.append(f'📅 Due **{saved["deadline"]}**')
    if saved.get("priority") and saved["priority"] != "medium":
        parts.append(f'🔥 Priority: **{saved["priority"]}**')

    message = "\n".join(parts)

    return {
        "created": True,
        "task": saved,
        "message": message,
    }
