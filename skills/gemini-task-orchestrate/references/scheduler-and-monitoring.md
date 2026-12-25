# Gemini Task Scheduler, Stuck Recovery & Monitoring Reference

Authoritative reference matching `core/src/gemini-tasks/scheduler-engine.ts` and `core/src/routes/core/gemini-tasks.routes.ts`.

## Default `gemini-task-scheduler` Config

Ships **disabled** with `dryRun: true`.

| Config Key | Default | Meaning |
|---|---|---|
| `dryRun` | `true` | Preview ticks without launching or resuming tasks |
| `maxConcurrentTotal` | `3` | Global cap on active tasks across all accounts |
| `maxConcurrentPerAccount` | `1` | Active tasks allowed per Gemini / Antigravity account |
| `maxFiveHourUsedPct` | `85` | Skip account when rolling 5h usage exceeds 85% |
| `maxWeeklyUsedPct` | `92` | Skip account when rolling weekly usage exceeds 92% |
| `maxDailyUsedPct` | `95` | Skip account when bounded daily cap exceeds 95% |
| `maxDispatchesPerTick` | `2` | Max ready tasks dispatched per tick |
| `maxSummariesPerTick` | `2` | Max silent tasks summarized per tick |
| `staleReportMinutes` | `10` | Minutes since last report before transcript summarization |
| `stuckIdleMinutes` | `15` | Minutes with unchanged transcript before stuck re-check |
| `requireConnector` | `true` | Verify `@Lm Assist` connector before dispatching to Gemini |
| `defaultConnectorMention` | `"Lm Assist"` | Display name matched when attaching the connector chip |
| `summaryMode` | `"chat"` | Mode used for the Summary Gemini Task (no connector needed) |
| `allowStatusTransition` | `true` | Allow summary pass to update inferred task status |
| `autoResumeStuck` | `true` | Automatically resume eligible stuck tasks (respects `dryRun`) |
| `maxResumesPerTask` | `3` | Circuit breaker; escalates to `waiting_for_user` after 3 tries |
| `resumeCooldownMinutes` | `10` | Minimum cooldown between automatic resume attempts |
| `maxResumesPerTick` | `2` | Max stuck tasks resumed per tick |
| `allowAccountFailover` | `true` | Fail over to another eligible account on quota exhaustion |
| `attachConnectorOnResume` | `true` | Re-attach `@Lm Assist` chip when resuming in-place |

## 4-Pass Scheduler Tick

1. **Monitor & Summarize (`summarize`)**: reads live transcripts for stale/idle assigned tasks (`running`, `waiting_for_user`, `blocked`), skips unchanged SHA-256 digests unless idle past `stuckIdleMinutes`, and runs a Summary Gemini Task to extract progress, `subtaskUpdates`, `progressState`, and `stuckReason`.
2. **Resume Stuck (`resume`)**: applies recovery strategy for resumable stuck tasks while enforcing cooldown, circuit breaker, and `@Lm Assist` availability.
3. **Reconcile (`reconcile`)**: evaluates all `depends-on` edges (`completed` / `any-report`) and `exclusiveKey` locks to move tasks between `blocked` and `pending` (`ready: true`).
4. **Dispatch (`dispatch`)**: picks highest-priority ready `pending` tasks, selects the highest-headroom eligible account, verifies `@Lm Assist`, claims the task (minting a fresh `ownerToken`), and sends the task non-blockingly (`waitForReply: false`, `requireMentions: true`). Releases back to `pending` on any launch/mention failure.

## Stuck Reasons & Recovery Strategies

| `stuckReason` | Strategy | Behavior |
|---|---|---|
| `connector_disconnected` | `same_conversation_with_tag` | Defers if `@Lm Assist` is offline; resumes same conv with verified tag once online |
| `missing_connector_tag` | `same_conversation_with_tag` | Re-attaches `@Lm Assist` chip in the same conversation |
| `rate_limit_5h` | `failover_new_account` / `wait_for_quota_reset` | Fails over with fresh `ownerToken` handoff or defers until `5h` reset |
| `rate_limit_weekly` | `failover_new_account` / `wait_for_quota_reset` | Fails over with fresh `ownerToken` handoff or defers until `weekly` reset |
| `transient_error` | `same_conversation` / `same_conversation_with_tag` | Continues in the same conversation |
| `paused_mid_work` | `same_conversation_with_tag` | Nudges to finish remaining required sub-tasks (also guards premature `completed`) |
| `waiting_approval` | `same_conversation_with_tag` | Surfaces approval state; continues once approved |
| `needs_user_input` | `needs_human` | Never auto-resumed; escalate question to the user |

## Scheduler MCP Recipes

```json
// Inspect status & logs
gemini_task_manage({ "action": "scheduler-status" })
scheduler_jobs({ "action": "logs", "id": "gemini-task-scheduler" })

// Dry-run full 4-pass tick without modifying state
scheduler_jobs({ "action": "test", "id": "gemini-task-scheduler", "dry_run": true })

// Arm continuous scheduler (every 3 minutes, live mode)
scheduler_jobs({
  "action": "update",
  "id": "gemini-task-scheduler",
  "auto_run": true,
  "interval_minutes": 3,
  "config": {
    "dryRun": false,
    "maxConcurrentTotal": 3,
    "maxConcurrentPerAccount": 1,
    "maxFiveHourUsedPct": 85,
    "maxWeeklyUsedPct": 92,
    "autoResumeStuck": true
  }
})

// Pause safely
scheduler_jobs({ "action": "pause", "id": "gemini-task-scheduler" })
```

## REST API Quick Reference

- `GET /gemini-tasks/scheduler/status`
- `POST /gemini-tasks/scheduler/run` (`{ mode: "all"|"reconcile"|"dispatch"|"summarize"|"resume", dryRun, taskId, forceSummarize, forceResume }`)
- `GET /gemini-tasks/capacity?refresh=1`
- `GET /gemini-tasks?status=&readyOnly=&project=&account=&tag=`
- `GET /gemini-tasks/graph`
- `GET /gemini-tasks/active-sessions`
- `GET /gemini-tasks/:id`
- `POST /gemini-tasks/:id/resume` (`{ dryRun, force, checkFirst, strategy, message, account, attachConnector }`)
- `PUT /scheduler/jobs/gemini-task-scheduler` (`{ enabled, intervalMinutes, config }`)
