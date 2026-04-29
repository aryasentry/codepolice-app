# CodePolice — Implementation Task List
**Frontend:** `frontend-ne` (Next.js 16, React 19, Tailwind 4)  
**Backend:** FastAPI (`backend/app`) — all APIs already exist, no new endpoints needed  
**Database:** Supabase (schema in `schema.sql`)  
**Auth:** Custom JWT via `/auth/github` OAuth flow (already wired in previous session)

---

## Overview of Full Flow After Login

```
Login → GitHub OAuth (backend) → JWT in URL → dashboard/
  └─ No project selected yet?
       └─ Show "New Project" wizard:
            Step 1: Pick a GitHub repo from dropdown   ← GET /repos
            Step 2: Collaborators load + assign roles   ← GET /repos/{id}/collaboration/collaborators
            Step 3: Confirm → save project to localStorage with repo_id + role map
  └─ Project selected → /dashboard/projects/[id]/issues  (default tab, Command Center removed)
       ├─ Sidebar (shrinks when AI is open)
       ├─ All tabs: Issues | Calendar | Repo Intel | Insights | Reports | Risks | Operations | Milestones | Team
       └─ AI Assistant icon (top-right of every tab) → expands right panel, pushes content left
```

---

## PHASE 1 — Project Creation / Repo Selector

### Task 1.1 — Repo Selector Step in "New Project" Wizard
**File:** `app/dashboard/new-project/page.tsx`  
**Currently:** Pure local form, no backend call, no repo picker.

**What to build:**
- **Step 1 — Select GitHub Repo:**  
  - On mount call `GET /repos` (with `Authorization: Bearer <jwt>`) to fetch `ugie_repositories[]`.  
  - Show a searchable dropdown: each row = repo `full_name`, language chip, private/public badge.  
  - If the list is empty show a "Sync from GitHub" button that calls `POST /repos/rescan` then polls `/repos` every 2 s until repos appear (max 30 s, then show error).  
  - Store the selected `repo_id` (Supabase UUID from `ugie_repositories.id`) and `repo_full_name` in component state.

- **Step 2 — Collaborators & Roles:**  
  - After repo is selected, call `GET /repos/{repo_id}/collaboration/collaborators`.  
  - Render a table: avatar | GitHub login | permission (from GitHub) | **Role dropdown** (Admin / Team Lead / Developer / Reviewer / Viewer — matching `lib/types.ts Role`).  
  - Pre-fill role from `permission` field: `admin→Admin`, `maintain→Team Lead`, `write→Developer`, `triage→Reviewer`, `read→Viewer`.  
  - If collaborators list is empty, show "Refresh from GitHub" button → `POST /repos/{repo_id}/collaboration/collaborators/refresh` → then re-fetch.  
  - Authenticated user (from `useAuth`) appears at top with role locked to "Admin".

- **Step 3 — Confirm:**  
  - Create the project in `localStorage` via `addProject()` (existing `project-context.tsx`), including:  
    ```ts
    {
      name: string,            // user-entered
      description: string,     // user-entered
      deadline: string,
      repo_id: string,         // ugie_repositories UUID
      repo_full_name: string,  // e.g. "org/repo"
      teamMembers: TeamMember[] // built from step 2 with assigned roles
    }
    ```
  - Navigate to `/dashboard/projects/{new_id}/issues`.

**Backend APIs used:**
```
GET  /repos
POST /repos/rescan
GET  /repos/{repo_id}/collaboration/collaborators
POST /repos/{repo_id}/collaboration/collaborators/refresh
```

**Types to add to `lib/types.ts`:**
```ts
// Extend Project with backend binding
repo_id?: string;
repo_full_name?: string;
```

---

### Task 1.2 — `useApi` Utility Hook  
**File:** `lib/api.ts` (new file)  
All API calls share the same base URL and JWT header. Create one reusable fetch wrapper:

```ts
// lib/api.ts
export async function apiFetch<T>(
  path: string,
  token: string,
  options?: RequestInit
): Promise<T>
```
- Prefixes `NEXT_PUBLIC_API_URL`.
- Injects `Authorization: Bearer <token>`.
- Throws with `.detail` from FastAPI error body on non-2xx.

---

## PHASE 2 — Project Context Enrichment

### Task 2.1 — Store `repo_id` in ProjectContext  
**File:** `lib/project-context.tsx`  
- Add `repo_id?: string` and `repo_full_name?: string` to the `Project` type and to `addProject()` params.
- When `localStorage` hydrates, these fields come back too.
- Expose `setRepoId(projectId, repoId, repoFullName)` mutation for future settings page.

### Task 2.2 — `RepoContext` → Real Backend Data  
**File:** `lib/repo-context.tsx`  
**Currently:** 100% seed/mock data.

**What to change:**
- Add `loadRepoData(repoId: string, token: string): Promise<void>` function.
- Called from project layout when a project has a `repo_id`.
- Fetches in parallel:
  - `GET /repos/{repo_id}` → basic repo info
  - `GET /repos/{repo_id}/commits?page_size=50` → recent commits
  - `GET /analytics/contributors/{repo_id}` → contributor metrics
  - `GET /analytics/velocity/{repo_id}` → velocity data
  - `GET /repos/{repo_id}/collaboration/collaborators` → collaborators with stats
- Maps responses to the existing `RepositoryIntelligence` shape (preserve existing keys, replace values).
- Falls back to seed data if backend returns 4xx/5xx (graceful degradation).
- Expose `isLoading: boolean` and `syncedAt: Date | null`.

---

## PHASE 3 — Remove Command Center, Update Routing

### Task 3.1 — Remove "Command Center" from Sidebar  
**File:** `components/ProjectSidebar.tsx`  
- Remove the `{ icon: LayoutDashboard, label: "Command Center", path: "" }` entry from `sidebarSections`.
- The sidebar section titled "PLATFORM" now starts with "Calendar".

### Task 3.2 — Redirect `/dashboard/projects/[id]` to Issues  
**File:** `app/dashboard/projects/[id]/page.tsx`  
- Replace entire file with:
  ```tsx
  import { redirect } from "next/navigation";
  export default function ProjectRoot({ params }: { params: { id: string } }) {
    redirect(`/dashboard/projects/${params.id}/issues`);
  }
  ```

---

## PHASE 4 — Issues Page — Sync from Database

### Task 4.1 — Issues Page: Real Data from DB  
**File:** `app/dashboard/projects/[id]/issues/page.tsx`  
**Currently:** All mock `ISSUES` array hardcoded.

**What to build:**
- On mount, read `project.repo_id` from `useProjects()`.
- If `repo_id` exists, call `GET /repos/{repo_id}/issues?page_size=100` (endpoint exists in repos router — check `repos.py` lines 200+).
- Map backend `ugie_issues` rows to the local `Issue` type:
  | Backend field      | Local field       |
  |--------------------|-------------------|
  | `number`           | `number`          |
  | `title`            | `title`           |
  | `state`            | `status` (open→open, closed→closed) |
  | `author_login`     | `reporter`        |
  | `assignee_login`   | `assignee`        |
  | `comments_count`   | `comments`        |
  | `created_at`       | `createdAt`       |
  | `updated_at`       | `updatedAt`       |
- `priority` and `type` default to `"medium"` / `"task"` (not in schema — keep local UI only).
- Show a **"Sync Issues"** button top-right that calls `POST /repos/{repo_id}/rescan` → re-fetches after 3 s delay.
- Show last synced timestamp (`ugie_repositories.last_synced_at`).
- Keep the existing local filter/sort/search UI unchanged.
- **Fallback:** If `repo_id` is null (project not linked), keep showing mock data with a yellow banner "Link a GitHub repo to see real issues".

**Backend APIs used:**
```
GET  /repos/{repo_id}              → for last_synced_at
GET  /repos/{repo_id}/issues       → issue list (this endpoint already exists in repos.py)
POST /repos/{repo_id}/rescan       → trigger backfill
```

---

## PHASE 5 — AI Assistant Panel (Global, Context-Aware)

### Task 5.1 — AI Panel State in Layout  
**File:** `app/dashboard/projects/[id]/layout.tsx`  (currently only has `<ProjectSidebar>` + `{children}`)  
**What to build:**
- Add `aiOpen: boolean` state managed at the layout level.
- Pass `aiOpen` + `setAiOpen` down via a new `AiPanelContext` (similar to `SidebarContext`).
- When `aiOpen = true`:
  - Sidebar shrinks from `w-[260px]` to `w-[64px]` (icon-only mode).
  - Content area shifts left by adding `pr-[420px]` (space for the AI panel).
  - AI panel slides in from the right as a fixed `w-[420px]` panel.
- When `aiOpen = false`: everything resets.

**File:** `lib/ai-panel-context.tsx` (new)
```ts
interface AiPanelContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  currentView: string;          // set by each page to tell AI what tab is active
  setCurrentView: (v: string) => void;
}
```

### Task 5.2 — AI Panel Component  
**File:** `components/AiPanel.tsx` (new)

**UI layout:**
```
┌─────────────────────── AiPanel (w-420, h-screen, fixed right-0) ────────┐
│ Header: "CodePolice AI"  [context chip: "Viewing: Issues"]  [✕ close]    │
│ ─────────────────────────────────────────────────────────────────────────│
│ Messages area (flex-1, overflow-y-auto)                                   │
│   • model messages: left-aligned, gray bubble                             │
│   • user messages: right-aligned, dark bubble                             │
│   • streaming: animated typing indicator                                  │
│ ─────────────────────────────────────────────────────────────────────────│
│ [Suggested actions row: "Summarise issues" | "Create a task" | "Risks"]   │
│ ─────────────────────────────────────────────────────────────────────────│
│ Input bar: [text input ───────────────────────────────] [Send ▶]          │
└──────────────────────────────────────────────────────────────────────────┘
```

**Backend integration:**
- `POST /ai/chat` — streaming (`StreamingResponse`). Use `fetch` with `response.body.getReader()` to stream tokens.
- Request body:
  ```ts
  {
    messages: ChatMessage[],  // full conversation history
    context: {
      repo_full_name: project.repo_full_name,
      project_name: project.name,
      deadline: project.deadline,
      current_view: currentView,        // "Issues" | "Calendar" | "Repo Intel" etc.
      collaborators: collaborators[],   // from repo-context
      open_issues: issues.filter(i => i.status === "open").length,
      open_prs: prs.filter(p => p.status === "open").length,
      top_contributors: contributors.slice(0, 5),
    }
  }
  ```
- Parse streamed `data: {...}` SSE chunks, append `chunk.text` to the last model message.

**Task creation from AI:**
- Detect intent: if the AI responds with a message that contains a JSON block matching `{title, assignee, priority, deadline, tags}`, show a **"Create Task"** action card inline in the chat.
- On "Confirm" click:
  1. Add task to local operations state optimistically (appears on screen immediately).
  2. Call `POST /ai/task-create` with conversation + `frontend_project_id` + `repo_id`.
  3. Navigate to `/dashboard/projects/{id}/operations` with a `?highlight={task_id}` query param.
  4. If `/ai/task-create` fails, fall back to `POST /tasks/` with extracted fields.

**Backend APIs used:**
```
POST /ai/chat          → streaming Gemini chat
POST /ai/task-create   → extract + persist task from conversation
```

### Task 5.3 — AI Trigger Button (Top-Right of Every Tab)  
**File:** `components/ProjectTopBar.tsx` (already exists inside `ProjectSidebar.tsx`)  
- Add `<AiPanelToggleButton>` at top-right of `ProjectTopBar`.
- Icon: `Bot` (lucide-react), color pulses when `isOpen`.
- Each page calls `setCurrentView("Issues")` etc. inside a `useEffect` so the AI knows what you're looking at.

### Task 5.4 — Sidebar Icon-Only (Collapsed) Mode  
**File:** `components/ProjectSidebar.tsx`  
- When `aiOpen === true`, add class `w-16` override to the sidebar `<aside>`.
- In collapsed mode: hide text labels and section titles, show only icons centred.
- Tooltips (title attribute) on each icon in collapsed mode.
- Logo shrinks to just the shield icon.
- User avatar at the bottom stays, but name/email hidden.

---

## PHASE 6 — Project Operations Page — Real Tasks from DB + AI Task Injection

### Task 6.1 — Operations Page: Real Data  
**File:** `app/dashboard/projects/[id]/operations/page.tsx`  
**Currently:** All mock `initialTasks` array.

**What to build:**
- On mount call `GET /tasks/?frontend_project_id={project.id}`.
- Map `ugie_tasks` rows to local `Task` type.
- **Optimistic task creation:**  
  - When a task is created locally (from AI or from the "Add Task" form), add it to state **immediately** with a `saving: true` flag and a temporary `id`.
  - The task card appears with a subtle "Saving…" spinner badge.
  - After `POST /tasks/` responds with the real UUID, swap the temp id → real id and remove the spinner.
  - If save fails, show error toast and mark card with a red "Failed — retry" badge.
- **URL highlight param:** When navigated from AI with `?highlight={task_id}`, auto-scroll to that task card and flash it briefly.
- **Status update:** When user drags a task to a different column (or clicks the status badge), call `PATCH /tasks/{task_id}` with `{ status: "done" }` etc.
- **Delete:** `DELETE /tasks/{task_id}`.
- **Assignee options:** Populated from the collaborators list in the project (`project.teamMembers`).

**Backend APIs used:**
```
GET    /tasks/?frontend_project_id={id}
POST   /tasks/
PATCH  /tasks/{task_id}
DELETE /tasks/{task_id}
```

---

## PHASE 7 — Calendar Page — Real Tasks Checklist

### Task 7.1 — Calendar Page: DB-Backed Tasks  
**File:** `app/dashboard/projects/[id]/calendar/page.tsx`  
**Currently:** Uses local `events` from `project-context.tsx` (no tasks shown, only calendar events).

**New section to add:**

**"Tasks" tab alongside "Events" tab on the calendar:**

- On calendar mount, call `GET /tasks/calendar?start={firstDayOfMonth}&end={lastDayOfMonth}&frontend_project_id={id}` → returns `{ "YYYY-MM-DD": { total, done } }`.
- Render coloured dots on calendar days: green dot = all done, amber = partial, gray = none done.
- When a date is clicked:
  - Fetch `GET /tasks/by-date?scheduled_date={date}&frontend_project_id={id}`.
  - Show a side-panel (or modal) listing tasks for that day as a **checklist**.
  - Each checklist item = one `ugie_tasks` row with:
    - `[ ] title` — checkbox (click → `PATCH /tasks/{id}` `{ status: "done" }`)
    - Assignee avatar + login
    - Priority chip
    - `[...] MoreMenu` → Edit / Delete
  - **"Add Task" button** at bottom of the day panel → opens inline task form:
    ```
    Title:      [_____________________]
    Assign to:  [dropdown — project collaborators]
    Priority:   [Low / Med / High / Critical]
    Deadline:   [date picker — pre-filled to selected day]
    Tags:       [optional chips]
    ```
    On submit:
    1. Add task to checklist optimistically.
    2. `POST /tasks/` with `{ frontend_project_id, repo_id, title, assignee, priority, scheduled_date: selectedDate, deadline: selectedDate, tags, status: "todo", source: "calendar" }`.
    3. On success swap temp id.

**Tasks can be assigned to:**
- Yourself (`user.login` from `useAuth`).
- Any collaborator in `project.teamMembers`.

**Backend APIs used:**
```
GET   /tasks/calendar?start=…&end=…&frontend_project_id=…
GET   /tasks/by-date?scheduled_date=…&frontend_project_id=…
POST  /tasks/
PATCH /tasks/{task_id}         ← mark done / update
DELETE /tasks/{task_id}
```

---

## PHASE 8 — Repo Intelligence Page — Real Data Sync

### Task 8.1 — Repo Intelligence (Commits, PRs, Contributors) — Real Data  
**File:** `app/dashboard/projects/[id]/repo/page.tsx`  
**Currently:** Seed data from `repo-context.tsx`.

**What to change:**
- Call `loadRepoData(repo_id, token)` from `RepoContext` (built in Task 2.2).
- Show a "Last synced X minutes ago" label with a "Sync" button → `POST /repos/{repo_id}/rescan`.
- All existing UI (PRs, commits list, contributor metrics, branch activity) remains — just data is live.

---

## PHASE 9 — Insights & Analytics

### Task 9.1 — Insights Page: Analytics from Backend  
**File:** `app/dashboard/projects/[id]/insights/page.tsx`  
**Currently:** Mock charts.

**What to change:**
- Call `GET /analytics/velocity/{repo_id}` → `VelocityReport` → plot with existing chart UI.
- Call `GET /analytics/contributors/{repo_id}` → `ContributorsReport` → contributor cards.
- Call `GET /analytics/summary` → `AnalyticsSummary` → top-level metric tiles.

---

## PHASE 10 — Team Page

### Task 10.1 — Team Page: Real Collaborators  
**File:** `app/dashboard/projects/[id]/team/page.tsx` (or `/dashboard/team/page.tsx`)  
**Currently:** Uses mock `project.teamMembers`.

**What to change:**
- Call `GET /repos/{repo_id}/collaboration/collaborators` → enrich each member with commit/issue/PR stats that the backend already returns.
- Role dropdown stays editable locally (role is stored in `project-context` + `localStorage`).
- "Refresh from GitHub" button → `POST /repos/{repo_id}/collaboration/collaborators/refresh`.

---

## Summary of New / Modified Files

| File | Action | Phase |
|------|--------|-------|
| `lib/api.ts` | **CREATE** — shared fetch wrapper with JWT | 1.2 |
| `lib/types.ts` | **EDIT** — add `repo_id`, `repo_full_name` to `Project` | 1.1 |
| `lib/ai-panel-context.tsx` | **CREATE** — AI panel open/close + current view state | 5.1 |
| `lib/project-context.tsx` | **EDIT** — add `repo_id`, `repo_full_name`, `setRepoId` | 2.1 |
| `lib/repo-context.tsx` | **EDIT** — replace seed with `loadRepoData()` backend calls | 2.2 |
| `components/AiPanel.tsx` | **CREATE** — streaming chat panel, task creation card | 5.2 |
| `components/ProjectSidebar.tsx` | **EDIT** — remove Command Center, icon-only collapsed mode | 3.1, 5.4 |
| `components/ProjectTopBar.tsx` | **EDIT** — add AI toggle button top-right | 5.3 |
| `app/dashboard/new-project/page.tsx` | **EDIT** — add repo picker + collaborator role assignment | 1.1 |
| `app/dashboard/projects/[id]/page.tsx` | **EDIT** — redirect to `/issues` | 3.2 |
| `app/dashboard/projects/[id]/layout.tsx` | **EDIT** — add AI panel state, sidebar shrink, content shift | 5.1 |
| `app/dashboard/projects/[id]/issues/page.tsx` | **EDIT** — fetch real issues from DB, sync button | 4.1 |
| `app/dashboard/projects/[id]/operations/page.tsx` | **EDIT** — real tasks from DB, optimistic save, highlight | 6.1 |
| `app/dashboard/projects/[id]/calendar/page.tsx` | **EDIT** — tasks checklist per day, add task form, DB sync | 7.1 |
| `app/dashboard/projects/[id]/repo/page.tsx` | **EDIT** — call `loadRepoData`, sync button | 8.1 |
| `app/dashboard/projects/[id]/insights/page.tsx` | **EDIT** — analytics from backend | 9.1 |
| `app/dashboard/projects/[id]/team/page.tsx` | **EDIT** — real collaborators, refresh button | 10.1 |

---

## Backend API Reference (all existing — no new endpoints needed)

| Method | Path | Used by |
|--------|------|---------|
| `GET` | `/repos` | Repo selector, task 1.1 |
| `POST` | `/repos/rescan` | Sync button on Issues/Repo pages |
| `GET` | `/repos/{id}` | Issues page metadata |
| `GET` | `/repos/{id}/commits` | Repo intel, contributor page |
| `POST` | `/repos/{id}/rescan` | Per-repo sync |
| `GET` | `/repos/{id}/collaboration/collaborators` | New project wizard, team page |
| `POST` | `/repos/{id}/collaboration/collaborators/refresh` | Team page |
| `GET` | `/repos/{id}/collaboration/board` | Optional Kanban view |
| `GET` | `/analytics/summary` | Insights page |
| `GET` | `/analytics/velocity/{repo_id}` | Insights page |
| `GET` | `/analytics/contributors/{repo_id}` | Insights + team page |
| `POST` | `/tasks/` | Operations, calendar |
| `GET` | `/tasks/?frontend_project_id=` | Operations page |
| `GET` | `/tasks/by-date` | Calendar day panel |
| `GET` | `/tasks/calendar` | Calendar dot markers |
| `PATCH` | `/tasks/{id}` | Mark done, update status |
| `DELETE` | `/tasks/{id}` | Delete task |
| `POST` | `/ai/chat` | AI panel streaming chat |
| `POST` | `/ai/task-create` | Task creation from AI |
| `GET` | `/auth/me` | User identity (already wired) |

---

## DB Tables Used from schema.sql

| Table | Used for |
|-------|----------|
| `ugie_users` | Auth, current user |
| `ugie_repositories` | Repo selector, all repo data |
| `ugie_commits` | Repo intel, contributor stats |
| `ugie_issues` | Issues page |
| `ugie_repo_collaborators` | Collaborators list |
| `ugie_github_identities` | Collaborator identities, avatars |
| `ugie_tasks` | Operations board, calendar checklist |
| `ugie_contribution_snapshots` | Analytics / velocity |
| `ugie_webhook_events` | Background processing (no direct UI) |

---

## Implementation Order (recommended)

```
Phase 1  → api.ts + new-project wizard (repo picker + role assignment)
Phase 2  → Extend ProjectContext + RepoContext (backend data loading)
Phase 3  → Remove Command Center, redirect routing
Phase 4  → Issues page real data
Phase 5  → AI Assistant panel (biggest UX feature)
Phase 6  → Operations tasks (real DB + optimistic)
Phase 7  → Calendar tasks (checklist + create)
Phase 8  → Repo Intel real data
Phase 9  → Insights analytics
Phase 10 → Team page real collaborators
```
