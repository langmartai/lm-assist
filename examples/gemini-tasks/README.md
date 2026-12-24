# Cross-Gemini & Antigravity Execution Tasks

A fleet-synced, cross-conversation implementation task queue and scheduler for **Google Gemini** (Web Tasks & Chats) and **Antigravity** (Local & Web Sessions).

Unlike **Backlog** (`bl_*`), which holds ideas, bugs, and design proposals, **Gemini Tasks** (`gt_*`) represent concrete implementation work: exact prompt, target repo/node/runtime, cross-task dependencies, **enforced sub-tasks with intra-task dependencies**, rolling **5-hour & weekly quota-aware scheduling**, and write-own-only handoff notes across conversations.

> **About the screenshots:** captured from a live multi-account deployment with personal account names, emails, display names, hostnames, LAN IPs, and gateway IDs sanitized.

---

## Backlog vs. Gemini Tasks

| Surface | Dataset / ID | Purpose |
|---|---|---|
| **Backlog** (`backlog_*`, `/backlog`) | `backlog` (`bl_…`) | Ideas, design proposals, bugs, and future work not yet turned into prompts |
| **Gemini Tasks** (`gemini_task_*`, `/gemini-tasks`) | `gemini-tasks` (`gt_…`) | Executable work items with prompt, sub-task checklist, dependencies, live status, quota-aware dispatch, and cross-conversation handoffs |

---

## 1. Kanban Board & Rolling 5h / Weekly Quota Strip

![Gemini Tasks Kanban board with rolling 5h and weekly account quotas](../../docs/screenshots/gemini-tasks-board-masked.png)

Open **`/gemini-tasks`** (under **Google AI → Gemini Tasks**) to monitor and steer work using the Claude-Tasks-aligned warm-dark layout:

- **4-column Kanban board:** `Ready Pending`, `Blocked`, `Active` (`running` + `waiting_for_user`), and `Completed / Ended`. Switch between **Kanban**, **List**, **Graph**, and **Sessions** views or group by Project, Account, or Parallel Group.
- **Rolling 5h & Weekly Quota Strip:** displays remaining **5-hour** (`5h XX%`) and **weekly** (`wk YY%`) limits side-by-side for every signed-in Google account, color-tinted as headroom drops (`≤ 60%` yellow, `≤ 35%` orange, `≤ 15%` red). Hover any chip for exact used percentages, remaining credits, and reset timestamps.
- **`AG (N)` & `Refresh Usage`:** toggle Antigravity Web 5h/weekly quotas inline or live-refresh cached usage from connected accounts (`?refresh=1`).
- **Scheduler controls:** ships disabled in **`Dry-Run`** mode so you can preview ticks safely before arming live dispatch (`Scheduler: ON` + `Armed Live`). **`Reconcile`** refreshes `blocked ↔ pending` transitions immediately.
- **Sub-task & key deliverable callouts:** cards with sub-tasks show completion counts (`Steps 2/4`, `2 req left`) and highlight unfinished `key: true` deliverables right on the board (`★ Key: ...`).

---

## 2. Dependency DAG & Automatic 7-State Lifecycle

![Gemini Tasks dependency graph view](../../docs/screenshots/gemini-tasks-graph-masked.png)

Every task moves cleanly across 7 states, automatically reconciled whenever upstream tasks complete, report progress, fail, or release resource locks:

```mermaid
stateDiagram-v2
  [*] --> pending: Created (deps satisfied)
  [*] --> blocked: Created (unmet depends-on / lock)
  blocked --> pending: Upstream complete / lock released
  pending --> blocked: New unmet dep or sibling takes exclusiveKey
  pending --> running: Claimed or scheduler-dispatched
  running --> waiting_for_user: Needs approval or input
  waiting_for_user --> running: Resumed
  running --> blocked: External blocker reported
  running --> completed: All required sub-tasks done
  running --> failed: Error / unrecoverable failure
  pending --> cancelled: Cancelled
  blocked --> cancelled: Cancelled
```

- **`depends-on` (`completed` | `any-report`):** blocking upstream dependency; dependents automatically stay `blocked` until satisfied.
- **`soft-depends-on` / `relates-to`:** advisory handoff and ordering links (non-blocking).
- **`parallelGroup`:** marks independent tasks safe to dispatch simultaneously across accounts.
- **`exclusiveKey`:** prevents concurrent tasks from modifying the same branch or live resource (siblings move to `blocked` with `waiting-on-exclusive-lock`).

---

## 3. Task Detail, Enforced Sub-Tasks & Write-Own-Only Handoffs

![Gemini Tasks slide-over detail drawer showing sub-task dependencies and handoffs](../../docs/screenshots/gemini-tasks-detail-masked.png)

Clicking any card opens the slide-over detail drawer:

- **Individual Sub-Tasks (`st_1`, `st_2`, …) with Intra-Task Dependencies:**
  - Each sub-task carries `title`, optional `acceptance` criteria, `dependsOn` (other sub-task IDs within the same task), `required` (default `true`), `key` (highlights critical deliverables in UI & prompts), `origin` (`author` or `ai-decomposed`), and `evidence`.
  - **Enforced completion gate:** calling `gemini_task_report({ status: "completed" })` while any `required` sub-task is still unfinished fails with **`SUBTASKS_INCOMPLETE`** listing every remaining required item.
  - **Enforced intra-task ordering:** completing a sub-task before its `dependsOn` prerequisites finish fails with **`SUBTASK_DEPENDENCIES_UNMET`**. Cycles and self-dependencies are rejected with **`SUBTASK_CYCLE_DETECTED`** / **`SUBTASK_SELF_DEPENDENCY`**.
  - **Protected author requirements:** an AI cannot drop or downgrade an `author`-defined `required: true` sub-task to optional (`REQUIRED_SUBTASK_PROTECTED`).
  - **AI self-decomposition:** when a task starts with no sub-tasks (or unclear multi-step scope), the launch prompt instructs the AI to decompose it into concrete sub-tasks with `acceptance` and `dependsOn` via `gemini_task_report({ id, ownerToken, subtasks: [...] })`. Items created this way carry the **`AI`** badge (`origin: "ai-decomposed"`), and parent `progressPct` updates automatically as steps finish.
- **Read-all, write-own-only isolation:** any conversation can read peer tasks (`gemini_task_list`, `gemini_task_get`) to inspect `summary`, `handoff`, `commits`, and `artifacts`. Writes via `gemini_task_report` require the matching one-time `ownerToken` (`gtk_…`); only its SHA-256 `claimDigest` is stored (never returned on reads), and mismatched writes fail with `403 OWNER_MISMATCH`.
- **Silent-task summarization, stuck detection & auto-resume:** when an active task stops self-reporting past `staleReportMinutes` (or sits idle with an unchanged transcript past `stuckIdleMinutes`), the scheduler reads the transcript and uses a Summary Gemini Task to classify it as `progressing`, `completed`, `stuck` (with reason), `needs_user`, or `failed`. Resumable stuck tasks (`connector_disconnected`, `missing_connector_tag`, `transient_error`, `paused_mid_work`, `waiting_approval`) automatically resume in the same conversation with `@Lm Assist` re-verified; `rate_limit_5h` / `rate_limit_weekly` tasks defer until reset or fail over to an eligible account with a fresh `ownerToken` handoff prompt (`maxResumesPerTask: 3`, `resumeCooldownMinutes: 10`). Operators can also click **`Resume Stuck`** on the toolbar or **`Resume Now`** / **`Check & Resume`** in the detail drawer.

---

## 4. Quick MCP Recipes

### Create a task with chained, enforced sub-tasks

```json
gemini_task_create({
  "title": "Wire retry backoff into Hub WebSocket reconnect",
  "prompt": "Integrate retryWithBackoff() into HubClient reconnect loop and verify storm recovery.",
  "repo": "langmartai/lm-assist",
  "branch": "feat/auth-v2",
  "parallelGroup": "auth-v2",
  "exclusiveKey": "branch-auth-v2",
  "dependsOn": [{ "taskId": "gt_491a5591", "kind": "depends-on" }],
  "subtasks": [
    { "id": "st_1", "title": "Wire retryWithBackoff() into HubClient", "required": true, "key": true },
    { "id": "st_2", "title": "Expose maxBackoffMs option (default 30000ms)", "dependsOn": ["st_1"], "required": true },
    { "id": "st_3", "title": "Pass reconnect storm suite 50/50 cycles", "dependsOn": ["st_2"], "required": true, "key": true, "acceptance": "Zero dropped frames under rapid disconnect storm" }
  ]
})
```

### Manual pickup in Gemini chat or Antigravity

```text
@Lm Assist bootstrap
```

Then claim the highest-priority ready task and keep it updated with your one-time `ownerToken`:

```json
gemini_task_claim({ "pickNext": true, "runtime": "gemini-task" })

gemini_task_report({
  "id": "gt_1c679e46",
  "ownerToken": "gtk_...",
  "subtaskUpdates": [
    { "id": "st_1", "status": "completed", "evidence": "Integrated in hub-client.ts with exponential jitter" }
  ],
  "phase": "testing",
  "summary": "Wired retryWithBackoff into HubClient reconnect loop."
})
```

### Self-decompose an open-ended task right after claiming

```json
gemini_task_report({
  "id": "gt_66bf1de2",
  "ownerToken": "gtk_...",
  "subtasks": [
    { "id": "st_1", "title": "Add CSV serializer for 5h/weekly quota rows", "required": true },
    { "id": "st_2", "title": "Include reset timestamps in CSV columns", "dependsOn": ["st_1"], "required": true, "key": true, "acceptance": "ISO timestamps for fiveHourlyRefreshAt and weeklyRefreshAt" },
    { "id": "st_3", "title": "Add Vitest export assertion", "dependsOn": ["st_2"], "required": true }
  ]
})
```

---

## See Also

- Full technical reference & REST/MCP contract: [`docs/gemini-tasks.md`](../../docs/gemini-tasks.md)
- Gemini Web MCP connector setup (`@Lm Assist`): [`examples/gemini-mcp-connector-install/`](../gemini-mcp-connector-install/README.md)
- Autonomous Gemini workflow starter prompt: [`docs/gemini-autonomy-workflow.md`](../../docs/gemini-autonomy-workflow.md)
