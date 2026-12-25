---
name: gemini-task-decompose
description: >-
  Decompose an implementation goal, feature, bugfix, or multi-step engineering request
  into structured tasks and enforced sub-task DAGs in the lm-assist Gemini Task System
  (gemini_task_*). Use when the user asks to break down implementation work, queue
  parallel or sequential Gemini/Antigravity tasks, or convert a backlog/design spec
  into executable tasks with dependencies and acceptance criteria.
---

# Decompose Implementation Tasks (`gemini-tasks`)

Break concrete engineering work into executable `gt_…` implementation tasks in the **shared auto-tracked task system** (`gemini_task_*`), distinct from `backlog_*` (ideas/design/bugs). Each task gets a clear human-style implementation prompt, cross-task dependency edges, concurrency controls (`parallelGroup` / `exclusiveKey`), and an enforced `subtasks[]` checklist DAG.

For exact field limits, enums, error codes, and JSON plan templates, see [references/task-schema-and-patterns.md](./references/task-schema-and-patterns.md).

## Workflow

### 1. Orient & Avoid Duplicates
Gather host, repo, and queue context before designing the breakdown:
- `list_nodes()` — confirm target `hostId` and platform (`win32` vs `linux`).
- `list_projects({ source: "repos", scope: "all" })` — confirm checkout path and `owner/repo`.
- `gemini_task_list()` and `gemini_task_list({ view: "graph" })` — check active/pending work so you link to existing tasks rather than duplicating them.
- If decomposing a backlog item, call `backlog_get({ id })` and pass its `bl_…` ID as `backlogId` on the created tasks.

### 2. Design the Task DAG & Enforced Sub-Tasks
Split the work into **smallest independently verifiable** implementation tasks:
- **Parallelizable tasks**: omit blocking edges between independent tasks and assign a shared `parallelGroup` (e.g., `"auth-v2"`).
- **Sequential tasks**: add `dependsOn: [{ taskId, kind: "depends-on", requiredStatus: "completed" | "any-report", note }]`. Use `soft-depends-on` for advisory handoffs and `relates-to` for informational links.
- **Shared mutable resources**: set `exclusiveKey: "<repo>:<branch-or-deploy-target>"` whenever two tasks would edit the same branch, restart the same service, or contend for the same live environment.
- **Natural human implementation prompt**: write every `prompt` as clear, direct engineering instructions (scope, exact target files/paths, build/test commands, verification criteria, and expected handoff notes). Do **not** mention automated schedulers, cron jobs, or bot dispatch phrasing inside the task prompt.
- **Enforced sub-tasks (`subtasks[]`)**: attach concrete checklist items (`id: "st_1"`, `title`, `acceptance`, intra-task `dependsOn`, `required: true`, and `key: true` on critical deliverables). Required sub-tasks block `status="completed"` with `SUBTASKS_INCOMPLETE`, and intra-task `dependsOn` enforces step order (`SUBTASK_DEPENDENCIES_UNMET`).
- **Targeting & idempotency**: set `connectorMention: "Lm Assist"`, `targetRuntime` (`"gemini-task"`, `"any"`, or `"antigravity-local"` when host-local execution is required), `priority` (`low|med|high|critical`), `project`, `repo`, `branch`, `targetNode`, `tags`, and a stable `requestId` per task so retries never duplicate tasks.

### 3. Validate the Plan Locally Before Creating
Write the proposed plan JSON (array of task objects or `{ "tasks": [...] }`, using temporary local `ref` labels for cross-task `dependsOn` before real `gt_…` IDs exist) and run [scripts/validate-task-plan.mjs](./scripts/validate-task-plan.mjs):

```bash
node skills/gemini-task-decompose/scripts/validate-task-plan.mjs <plan.json>
```

Confirm exit code `0` (`valid: true`). Fix every reported error (missing fields, cycles across tasks or sub-tasks, broken `dependsOn` refs, robotic prompt phrasing, over-limit counts/lengths) and note the printed `creationOrder`.

### 4. Create Tasks in Topological Order
1. Call `gemini_task_create(...)` for root tasks first (no local-ref `dependsOn`). Record each returned `item.id` (`gt_…`).
2. Call `gemini_task_create(...)` for downstream tasks, replacing each local `ref` in `dependsOn` with the created `gt_…` ID.
   - If you need to wire or adjust an edge afterward, use `gemini_task_manage({ action: "link", id, taskId, kind, requiredStatus, note })`.
3. Never set `claim: true` on tasks meant to be picked up by another conversation or the scheduler; only set `claim: true` when the current conversation will execute that task right away.

### 5. Reconcile & Verify Graph Readiness
1. Run `gemini_task_manage({ action: "reconcile" })` so dependency and `exclusiveKey` states are evaluated immediately.
2. Call `gemini_task_list({ view: "graph" })` and `gemini_task_get({ id })` on a root and downstream task to confirm:
   - Root tasks have `status: "pending"` and `ready: true`.
   - Dependent tasks initialized to `status: "blocked"` (`phase: "waiting-on-dependencies"` with expected `blockedByIds`).
   - Sub-task counts, `key` flags, and intra-task `dependsOn` edges match the validated plan.
3. Summarize the created tasks by title, dependencies, parallel groups, and key deliverables. When the user is ready to assign and track execution, hand off to the `gemini-task-orchestrate` skill.
