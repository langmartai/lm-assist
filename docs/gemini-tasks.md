# Cross-Gemini & Antigravity Execution Task System (`gemini-tasks`)

A fleet-synced, cross-conversation implementation task queue and scheduler for **Google Gemini** (Web Tasks & Chats) and **Antigravity** (Local & Web Sessions).

## Backlog vs. Gemini Tasks

| Surface | Dataset / ID | Purpose |
|---|---|---|
| **Backlog** (`backlog_*`, `/backlog`) | `backlog` (`bl_…`) | Ideas, design proposals, bugs, and future features not yet turned into implementation prompts |
| **Gemini Tasks** (`gemini_task_*`, `/gemini-tasks`) | `gemini-tasks` (`gt_…`) | Concrete implementation work: exact prompt, target repo/node/runtime, cross-task dependencies, **enforced sub-tasks with intra-task dependencies**, live progress, handoff context, and active/pending execution scheduling |

## Visual Tour

Illustrated walkthrough: [`examples/gemini-tasks/`](../examples/gemini-tasks/README.md).

| Board & 5h/Weekly Quotas | Dependency DAG | Task Detail & Sub-Tasks |
|---|---|---|
| ![Gemini Tasks Kanban board](./screenshots/gemini-tasks-board-masked.png) | ![Gemini Tasks dependency graph](./screenshots/gemini-tasks-graph-masked.png) | ![Gemini Tasks detail drawer](./screenshots/gemini-tasks-detail-masked.png) |

## Agent Skills

Two ready-to-use Antigravity / Claude Code skills live under [`skills/`](../skills/README.md) (auto-discovered via `.agents/skills.json` and `.claude-plugin/plugin.json`):

- [`gemini-task-decompose`](../skills/gemini-task-decompose/SKILL.md) — decompose implementation goals into dependency-ordered `gt_…` tasks with enforced `subtasks[]` DAGs, validated locally via `scripts/validate-task-plan.mjs`.
- [`gemini-task-orchestrate`](../skills/gemini-task-orchestrate/SKILL.md) — pre-flight check queue, rolling `5h`/`weekly` quotas, and `@Lm Assist` connectors; dry-run, kick off, or arm `gemini-task-scheduler`; monitor progress and recover stuck tasks (includes `scripts/check-gemini-tasks.mjs`).

## Core Guarantees

1. **Read-all, write-own-only isolation:**
   - Any Gemini conversation or Antigravity session can read any task (`gemini_task_list`, `gemini_task_get`) to inspect upstream handoffs, commits, artifacts, and blockers.
   - When a task is claimed or dispatched, Core mints a one-time `ownerToken` (`gtk_…`) and stores only its SHA-256 hex digest (`assignment.claimDigest`, deliberately named to avoid `data/redaction.ts` scrubbing and permanently stripped from all read/history responses).
   - `gemini_task_report` / `POST /gemini-tasks/:id/report` requires the matching `ownerToken` and refuses mismatched writes with HTTP `403` / `OWNER_MISMATCH`.
   - Only the scheduler and operator (`gemini_task_manage` / `POST /gemini-tasks/:id/raw`) have raw write authority across all tasks.

2. **Explicit 7-state lifecycle, dependency & concurrency management:**
   - States: `pending` (ready to pick up), `blocked` (waiting on unmet `depends-on` or an active `exclusiveKey` lock), `running`, `waiting_for_user`, `completed`, `failed`, and `cancelled`.
   - Automatic state reconciliation (`evaluateAutoDependencyState` / `reconcileTaskDependencyStates`): tasks created with unmet `depends-on` links initialize directly to `blocked` (`waiting-on-dependencies`, or `blocked-by-failed-dependency` if upstream failed/cancelled/missing). Whenever an upstream task completes, fails, reports an `any-report` summary, releases an `exclusiveKey`, or changes links/removal, dependents automatically transition between `blocked` and `pending` (`phase: "ready"`).
   - `depends-on` (`requiredStatus: "completed" | "any-report"`): blocking dependency.
   - `soft-depends-on`: advisory ordering and handoff link (non-blocking).
   - `relates-to`: informational link.
   - `parallelGroup`: groups independent tasks intended to run in parallel across accounts.
   - `exclusiveKey`: prevents two tasks sharing the same resource key (e.g. a branch or deploy target) from running concurrently.
   - Self-edges and cycles across directed edges are refused with `SELF_DEPENDENCY` / `CYCLE_DETECTED`.

3. **Two execution modes & 3-pass scheduler tick:**
   - **Scheduler-dispatched:** Built-in job `gemini-task-scheduler` (ships **disabled** + `dryRun: true`) runs three passes per tick: (1) **Monitor & Summarize** silent assigned tasks (`running`, `waiting_for_user`, `blocked`), (2) **Reconcile** dependency and `exclusiveKey` states (`blocked ↔ pending`), and (3) **Dispatch** unblocked `pending` tasks by priority to an eligible account with rolling 5h/weekly/daily quota headroom. On Gemini accounts, the scheduler verifies `@Lm Assist` is configured, forwards its exact `displayName`, claims the task, and launches a Gemini Task (`waitForReply: false`, `requireMentions: true`) with `userGesture: true` popup selection, post-click DOM chip verification, and a pre-submit integrity check before sending. Launch or mention-verification failures automatically release the task back to `pending`.
   - **Manual pickup via MCP:** A user starts a Gemini conversation or Antigravity session and calls `bootstrap()` → `gemini_task_claim({ pickNext: true, ... })` (or explicit `id`), receives the one-time `ownerToken` + prompt + dependency context, and reports progress back via `gemini_task_report`.

4. **Silent-task summarization, stuck detection & intelligent resume:**
   - The scheduler runs a 4-pass tick per cycle: (1) **Monitor & Summarize** silent or idle-stalled assigned tasks (including unchanged transcripts after `stuckIdleMinutes`), (2) **Resume Stuck** resumable tasks, (3) **Reconcile** dependency/lock states (`blocked ↔ pending`), and (4) **Dispatch** ready `pending` tasks.
   - Pass 1 passes the transcript excerpt, elapsed idle minutes, account `5h`/`weekly` quota notes, and deterministic signal hints into a **Summary Gemini Task** (no MCP connector required), returning `{ inferredStatus, progressState, stuckReason, stuckDetail, resumable, resumeStrategy, resumeHint, progressPct, phase, summary, handoff, blockers, nextSteps, subtaskUpdates }`.
   - Premature `completed` judgments are overridden to `stuck` (`paused_mid_work`) whenever required sub-tasks remain unfinished.
   - Supported stuck reasons & recovery strategies:
     - `connector_disconnected` / `missing_connector_tag`: verifies `@Lm Assist` is online (defers without burning attempts while offline), then resumes in the **same conversation** (`createNew: false`) with verified `@Lm Assist` chip attachment.
     - `rate_limit_5h` / `rate_limit_weekly`: resumes in the same conversation once quota resets, fails over to another eligible account with `@Lm Assist` and a fresh `ownerToken` handoff prompt (`failover_new_account`), or defers with `resumeAfterAt` (`waiting-5h-reset` / `waiting-weekly-reset`).
     - `transient_error` / `paused_mid_work` / `waiting_approval`: continues in the same conversation with `@Lm Assist` re-attached.
     - `needs_user_input`: never auto-resumed.
   - Safety guards: `maxResumesPerTask` (default `3`, escalates to `waiting_for_user`), `resumeCooldownMinutes` (default `10`), `maxResumesPerTick` (default `2`), and `autoResumeStuck` (default `true`, respects `dryRun: true`).

## Individual Sub-Tasks, Key Items & AI Self-Decomposition

Each task may carry up to `40` individual `subtasks[]` items with intra-task `dependsOn` references, `required` enforcement (default `true`), `key` UI/prompt highlights, `acceptance` criteria, `evidence`, and `origin` (`"author"` or `"ai-decomposed"`):

- **Validation & DAG integrity:** self-dependencies (`SUBTASK_SELF_DEPENDENCY`), missing target IDs (`SUBTASK_DEPENDENCY_NOT_FOUND`), and cycles (`SUBTASK_CYCLE_DETECTED`) are rejected on create, self-report, and raw update.
- **Intra-task ordering:** marking a sub-task `completed` while any of its `dependsOn` prerequisites are unfinished returns `409 SUBTASK_DEPENDENCIES_UNMET`.
- **Completion enforcement:** calling `gemini_task_report({ status: "completed" })` while any `required: true` sub-task is still incomplete returns `409 SUBTASKS_INCOMPLETE` listing every remaining item (`id`, `[KEY]`, `status`, `title`).
- **Author-required protection:** tasks reporting via `ownerToken` cannot drop or downgrade `origin: "author"` required sub-tasks (`403 REQUIRED_SUBTASK_PROTECTED`).
- **AI self-decomposition:** when a task starts with no sub-tasks (or ambiguous multi-step scope), the launch prompt directs the AI to decompose it via `gemini_task_report({ id, ownerToken, subtasks: [...] })` (tagged `origin: "ai-decomposed"`). Incremental updates via `subtaskUpdates` automatically recalculate parent `progressPct`.
- **Silent-task summary sync:** `buildSummaryPrompt` includes existing sub-tasks and `parseSummaryResponse` extracts optional `subtaskUpdates` supported by the transcript.

## REST API (`/gemini-tasks/*`, relayed through Hub & `scheduler-mission` worker)

- `GET /gemini-tasks` — list tasks (`status`, `readyOnly`, `runtime`, `account`, `project`, `tag`, `includeRemoved`)
- `GET /gemini-tasks/graph` — DAG `{ nodes, edges }`
- `GET /gemini-tasks/capacity` — ranked Gemini & Antigravity account headroom (`?refresh=1`)
- `GET /gemini-tasks/active-sessions` — observed cached Gemini & local Antigravity sessions with `trackedByTaskId`
- `GET /gemini-tasks/scheduler/status` — `gemini-task-scheduler` job status
- `POST /gemini-tasks/scheduler/run` — trigger tick (`mode: "all"|"reconcile"|"dispatch"|"summarize"|"resume"`, `dryRun`, `taskId`, `forceSummarize`, `forceResume`)
- `POST /gemini-tasks/:id/resume` — check/diagnose and resume a stuck or assigned task (`dryRun`, `force`, `checkFirst`, `strategy`, `message`, `account`, `attachConnector`)
- `POST /gemini-tasks` — create task (idempotent via `requestId`, optional `claim: true`)
- `POST /gemini-tasks/claim-next` — atomically pick & claim highest-priority ready task
- `GET /gemini-tasks/:id` / `GET /gemini-tasks/:id/history`
- `POST /gemini-tasks/:id/claim`
- `POST /gemini-tasks/:id/report` (ownerToken-verified write-own-only; `403 OWNER_MISMATCH`)
- `POST /gemini-tasks/:id/raw` (scheduler/operator raw update, release, reassign)
- `POST /gemini-tasks/:id/link` / `unlink` / `remove` / `rollback`

Reads never create the `gemini-tasks` dataset (prevents fleet split-brain); writes are origin-anchored through `realOriginAnchor('gemini-tasks')`.

## MCP Tools (`gemini-tasks` category, `gemini` profile)

- `gemini_task_list` (`read`) — paged list or `view="graph"` DAG
- `gemini_task_get` (`read`) — full task with hydrated dependencies & dependents (no `ownerToken`)
- `gemini_task_create` (`write`) — create task (optional `claim: true`)
- `gemini_task_claim` (`write`) — claim by `id` or `pickNext: true`, returns one-time `ownerToken`
- `gemini_task_report` (`write`) — write-own-only status/handoff report with `ownerToken`
- `gemini_task_manage` (`admin`) — scheduler/operator raw management (`raw-update`, `link`, `unlink`, `release`, `reassign`, `remove`, `restore`, `dispatch`, `reconcile`, `sync-summarize`, `scheduler-status`, `accounts-capacity`, `active-sessions`)

## Web UI (`/gemini-tasks`)

Accessible under **Google AI → Gemini Tasks** (Claude-Tasks-aligned warm-dark layout):
- **Scheduler & Rolling 5h/Weekly Quota Strip:** toggle/arm `gemini-task-scheduler` (`Dry-Run` / `Armed Live`), inspect separate **`5h XX% · wk YY%`** remaining quotas per Gemini account (hover for credits & reset timestamps), toggle **Antigravity Web** (`AG`) quotas, trigger live **`Refresh Usage`** (`?refresh=1`), preview tick, reconcile states, summarize silent tasks, or dispatch ready tasks.
- **Kanban / List / Graph / Sessions Views:** 4-column side-by-side Kanban (`Ready Pending`, `Blocked`, `Active`, `Completed / Ended`) with sub-task step counts (`Steps X/Y`) and highlighted `★ Key:` deliverables, filter rail (project/account/status/group-by), DAG dependency cards, and **Observed Sessions** with one-click **Adopt as Task**.
- **Slide-Over Detail Drawer:** interactive **Sub-Tasks** checklist (`KEY`, `REQ`, `AI`, intra-task `← st_...` dependency pills, acceptance/evidence, inline add/toggle/remove), implementation prompt, active assignment, handoff notes, upstream/downstream dependency links, raw operator override, and update timeline.
