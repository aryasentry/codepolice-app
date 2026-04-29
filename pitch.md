# CodePolice — Pitch for Hackathon Jury

> **The intelligence layer your dev team never knew it was missing.**

---

## The Problem

Engineering teams ship blind. They have GitHub for code, Jira for tasks, Slack for chat — but **no single place that connects all three and tells you what's actually happening** in your codebase in real time.

- Who is working on what right now?
- Which branches are drifting away from `main`?
- Is this sprint on track, or are two contributors silently blocked?
- What does the AI think about our velocity trend?

Current tools either show raw data (GitHub) or blunt summaries (Jira). Nothing gives you a live, intelligent model of your team's development health.

---

## What We Built

**CodePolice** (powered by UGIE — Universal GitHub Intelligence Engine) is a full-stack, production-grade project intelligence dashboard that turns raw GitHub activity into **actionable team intelligence** — in real time.

One login. One dashboard. Everything your team generates on GitHub, unified, analyzed, and explained.

---

## USPs — What Makes Us Different

### 1. Animated Branch Map (Original Innovation)
A live SVG visualization where every branch is a flowing timeline. Contributors appear as avatars at their branch tips. When a PR is opened, an animated arc curves from the feature branch back to `main`, showing the merge intent in motion. No other tool visualizes branch topology this way.

### 2. Live Coding Activity Monitor
Integrates with the **CodePolice VS Code extension** (companion tool) to stream real-time coding events from every developer's local IDE directly into the dashboard. You see file changes, task alignment scores, and coding session telemetry as they happen — not after a commit.

### 3. Code Intelligence Graph
A force-directed, physics-simulated graph of your codebase's structure — Files, Functions, Classes, Modules — rendered on a live canvas. You can query it in natural language ("which files import auth?") and get semantic answers backed by a code index.

### 4. Context-Aware AI Assistant (GPT-4o-mini, streaming)
The AI panel isn't a generic chatbot. It's injected with the **current page's live data** — open issues count, contributor velocity, dormant days, top contributors, and even the visible text of whatever tab you're on. Ask it "why is velocity dropping?" and it answers from your actual repo context, not a generic template. Supports streaming responses and can auto-create tasks from the conversation.

### 5. Real-Time Webhook Pipeline
Sub-2-second event acknowledgment for every push, PR, and issue event. HMAC-verified, Redis-deduplicated, cursor-resumable backfill workers that never lose an event. The dashboard updates without a page refresh.

### 6. Statistical Anomaly Detection
Commit frequency is analyzed with **Shannon entropy** and **z-score burst detection** — the same techniques used in network intrusion systems — to surface unusual activity patterns (sudden inactivity, commit storms) before they become incidents.

---

## Feature Inventory

| Feature | Tab | Description |
|---|---|---|
| Issues & Kanban | Issues | Live GitHub issues as sprint board, filterable by contributor |
| branch Map | Branch Map | Animated SVG branch topology with PR arcs |
| Repo Intelligence | Repo Intel | Commit heatmap, contributor velocity, language breakdown |
| Code Graph | Code Intelligence | Force-directed codebase structure graph + NL queries |
| Live Coding | Live Coding | Real-time IDE telemetry from CodePolice VS Code extension |
| AI Assistant | (global panel) | GPT-4o-mini, context-injected, streaming, task-creation |
| Risks & Delays | Risks | Stale PRs, blocked issues, dormant contributors surfaced automatically |
| Team Management | Team | Real GitHub collaborators with roles, invite flow |
| Analytics | Insights | Velocity trends, Shannon entropy alerts, contributor stats |
| Milestones | Milestones | Deadline tracking vs. open issue burndown |
| Calendar | Calendar | Commit + PR timeline calendar |
| Operations | Operations | Webhook health, worker queue status, backfill controls |

---

## Technical Architecture

```
GitHub OAuth ──► FastAPI (Python) ──► Supabase (PostgreSQL)
                     │
          ┌──────────┼──────────────┐
          │          │              │
      Webhooks    Workers        REST API
     (HMAC+Redis)  (RQ)       (12 routers)
          │          │              │
          └──────────┴──────────────┘
                     │
              Next.js 15 Frontend
         (App Router · Tailwind 4 · React 19)
              │                │
        CodePolice          GPT-4o-mini
        VS Code Ext         (AI panel)
```

**Stack:**
- **Backend:** FastAPI, Supabase Python client, Redis (dedup + queue), RQ workers, httpx async GitHub client, Fernet token encryption
- **Frontend:** Next.js 15 App Router, React 19, Tailwind CSS 4, TypeScript, custom SVG animation engine
- **AI:** OpenAI GPT-4o-mini, streaming SSE, context injection from live repo state
- **Auth:** GitHub OAuth → custom JWT, encrypted token vault
- **Infra:** Docker Compose, health endpoints, structured JSON logging, in-process metrics

---

## Lines of Code (approximate)

| Layer | Files | ~LOC |
|---|---|---|
| FastAPI backend | 25+ | ~4,500 |
| Next.js frontend | 40+ | ~12,000 |
| Database schema | 1 | ~300 |
| **Total** | **66+** | **~16,800** |

---

## What the Jury Can Click Through

1. **Login with GitHub** → OAuth flow, repo sync, JWT issued
2. **Create a project** → pick a real repo, collaborators auto-load with roles
3. **Branch Map tab** → watch animated particles flow along branches, see PR merge arcs
4. **Live Coding tab** → see real-time IDE events if CodePolice extension is active
5. **Code Intelligence tab** → build the code graph, query it in natural language
6. **AI Panel** → open from any tab, ask a question about the current repo data
7. **Issues tab** → live Kanban from GitHub issues, no manual import

---

## Why We Win

Most hackathon projects are CRUD apps with a dashboard skin. We built:

- A **real event pipeline** (webhooks → Redis → workers → DB) that would survive production traffic
- An **original visualization** (Branch Map) no existing tool has
- An **AI assistant that actually knows your data**, not a generic chatbot wrapper
- **Live IDE integration** closing the loop between code written and code tracked
- A **statistical anomaly engine** applying information theory to commit patterns

Every feature is connected. The AI sees the same data the dashboards show. The branch map reflects the same PRs the issues board tracks. The live coding feed updates the same contributor profiles the team tab displays.

This isn't a prototype. It's a coherent system.

---

> *Built at Webathon 4 · February 2026*
