---
name: gemini-task-orchestrate
description: >-
  Check the lm-assist Gemini Task System, inspect rolling 5h and weekly account usage
  and @Lm Assist connector health, kick off or arm the gemini-task-scheduler to assign
  tasks to work, and monitor task progress, silent summarization, stuck-task recovery,
  and quota headroom. Use when the user asks to check, start, kick off, dispatch,
  monitor, resume, or check usage for lm-assist Gemini tasks.
---

# Orchestrate, Dispatch & Monitor Gemini Tasks

Run the operational lifecycle for the **shared auto-tracked task system** (`gemini_task_*` + `gemini-task-scheduler`): pre-flight health and rolling `5h`/`weekly` quota checks, dry-run preview, kicking off or arming the scheduler, monitoring active work & stuck recovery, and reporting usage.

For full config defaults, the 4-pass tick pipeline, stuck-reason recovery strategies, and REST endpoints, see [references/scheduler-and-monitoring.md](./references/scheduler-and-monitoring.md).

## Workflow

### 1. Pre-Flight Snapshot (Queue, Scheduler, Usage & Connectors)
For a fast local terminal snapshot, run [scripts/check-gemini-tasks.mjs](./scripts/check-gemini-tasks.mjs):

```bash
node skills/gemini-task-orchestrate/scripts/check-gemini-tasks.mjs --refresh
```

(Add `--json` for structured output, `--port 3200` for dev, or `--ready-only` to focus on dispatchable tasks.)

Or call the MCP tools directly:
1. `gemini_task_manage({ action: "scheduler-status" })` — confirm `enabled`, `config.dryRun`, `intervalMinutes`, concurrency caps, and quota thresholds (`maxFiveHourUsedPct`, `maxWeeklyUsedPct`).
2. `gemini_task_manage({ action: "accounts-capacity", refresh: true })` — inspect every Gemini and Antigravity Web account's remaining `5h` % and `weekly` %, reset timestamps, `activeTaskCount`, `eligible`, and `reasons`.
3. `gemini_web_query({ action: "connectors", account: "<profile>" })` — confirm `@Lm Assist` is online on each eligible Gemini account before live dispatch.
4. `gemini_task_list()`, `gemini_task_list({ readyOnly: true })`, and `gemini_task_manage({ action: "active-sessions" })` — review queued, blocked, running, waiting, and untracked sessions.

### 2. Reconcile & Dry-Run Preview
Always reconcile dependency/lock states and preview routing before dispatching live work:
1. `gemini_task_manage({ action: "reconcile" })` — refreshes `blocked ↔ pending` transitions across `depends-on` edges and `exclusiveKey` locks.
2. `gemini_task_manage({ action: "dispatch", dryRun: true })` — previews exact task-to-account routing without creating Gemini conversations.
   - To preview the full 4-pass scheduler tick (Summarize+Stuck → Resume → Reconcile → Dispatch), call:
     `scheduler_jobs({ action: "test", id: "gemini-task-scheduler", dry_run: true })`.

### 3. Kick Off Scheduler to Assign Tasks
Choose the safest mode matching the user's intent (confirm before leaving live auto-dispatch armed if the user only asked for a check):

- **Option A — Controlled One-Shot Dispatch** (keeps background ticks disabled):
  - All ready tasks (up to `maxDispatchesPerTick`):
    `gemini_task_manage({ action: "dispatch", dryRun: false })`
  - Single specific task:
    `gemini_task_manage({ action: "dispatch", dryRun: false, id: "<gt_id>" })`
- **Option B — Arm Continuous Background Scheduler**:
  1. Enable and arm `gemini-task-scheduler`:
     ```json
     scheduler_jobs({
       "action": "update",
       "id": "gemini-task-scheduler",
       "auto_run": true,
       "interval_minutes": 3,
       "config": { "dryRun": false, "autoResumeStuck": true }
     })
     ```
  2. Trigger the first live pass immediately:
     `scheduler_jobs({ action: "run", id: "gemini-task-scheduler", dry_run: false })`
- **Pause / Disarm Safely**:
  `scheduler_jobs({ action: "pause", id: "gemini-task-scheduler" })` and optionally reset `config: { dryRun: true }`.

### 4. Monitor Work, Stuck Recovery & Usage
1. **Task & Sub-Task Progress**:
   - `gemini_task_list()` and `gemini_task_get({ id })` — track `status`, `phase`, `progressPct`, `subtaskSummary` (`Steps X/Y`), `keySubtasks`, `handoff`, `commits`, and `filesChanged`.
2. **Silent-Task Summarization & Stuck Detection**:
   - `gemini_task_manage({ action: "sync-summarize", dryRun: false })` (add `forceSummarize: true, id: "<gt_id>"` to inspect one task immediately).
3. **Stuck Task Diagnosis & Resume**:
   - When `progressState === "stuck"` or `stuckReason !== "none"`:
     - Preview first: `gemini_task_manage({ action: "resume", id: "<gt_id>", checkFirst: true, dryRun: true })`
     - Execute recovery: `gemini_task_manage({ action: "resume", id: "<gt_id>", checkFirst: false, dryRun: false })`
     - If `stuckReason === "needs_user_input"`, do **not** auto-resume — present the exact question to the user.
4. **Usage & Scheduler Health**:
   - `gemini_task_manage({ action: "accounts-capacity", refresh: true })`
   - `antigravity_web_query({ action: "rate-limits", all: true, preferCache: true })`
   - `scheduler_jobs({ action: "logs", id: "gemini-task-scheduler" })`
   - Flag any account approaching `85%` used (`15%` remaining) on the rolling `5h` window or `92%` used (`8%` remaining) on the `weekly` window.
5. **Periodic Monitoring**:
   - When the user asks to monitor over time, use the `schedule` tool (never a shell `sleep` loop) to re-check status and usage until all tasks complete or block on human input.

### 5. Operator Controls & Status Report Format
Use `gemini_task_manage` for recovery adjustments: `release`, `reassign`, `raw-update`, `link` / `unlink`, `remove` / `restore`.

When reporting back to the user, refer to tasks and accounts by readable names/titles (not bare handle IDs in prose) and include:
- **Scheduler**: enabled/disabled, `dryRun` vs armed live, interval, last run status.
- **Usage**: per-account `5h` remaining %, `weekly` remaining %, reset time, active task count, eligibility.
- **Tasks**: active / ready / blocked / stuck / completed counts, sub-task progress (`Steps X/Y`), any stuck reason or blocker.
- **Next Actions**: clear recommendation (dispatch, resume, wait for quota reset, answer user-input gate, or pause scheduler).
