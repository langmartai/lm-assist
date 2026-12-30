/**
 * Built-in scheduled job handler for the Cross-Gemini & Antigravity Task System.
 *
 * Architecture:
 *  - **Real-time event-driven dispatch** (`RealtimeGeminiTaskDispatcher`): subscribed to
 *    `onGeminiTasksChanged` (local mutations + cross-node `sync-apply` + scheduler arming).
 *    Detects and dispatches ready pending tasks immediately with debouncing and single-flight
 *    re-entrant coalescing whenever `job.enabled === true` and `config.dryRun === false`.
 *  - **Periodic tick** (`pollBrowserTaskUpdates`): reads active Gemini/Antigravity task
 *    updates from the browser via CDP (stale self-report detection, transcript summarization,
 *    stuck classification, and auto-resume). Does NOT perform routine new-task dispatch.
 *
 * Ships DISABLED + `dryRun: true` following the repository's built-in job safety policy
 * (operators enable and arm `dryRun: false` from `/gemini-tasks` or `/scheduler`).
 */
import type { ScheduledJobs } from './scheduled-jobs';
import {
  DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG,
  DEFAULT_REALTIME_DISPATCH_DEBOUNCE_MS,
  RealtimeGeminiTaskDispatcher,
  pollBrowserTaskUpdates,
  runGeminiTaskSchedulerTick,
  type GeminiTaskSchedulerConfig,
  type RealtimeDispatchStatus,
} from '../gemini-tasks/scheduler-engine';
import { onGeminiTasksChanged } from '../gemini-tasks/store';

export const GEMINI_TASK_SCHEDULER_JOB_ID = 'gemini-task-scheduler';

export { DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG };

let realtimeDispatcher: RealtimeGeminiTaskDispatcher | null = null;
let unsubscribeStore: (() => void) | null = null;
let activeScheduler: ScheduledJobs | null = null;

function ensureRealtimeDispatcher(scheduler?: ScheduledJobs): RealtimeGeminiTaskDispatcher {
  if (scheduler) activeScheduler = scheduler;
  if (!realtimeDispatcher) {
    realtimeDispatcher = new RealtimeGeminiTaskDispatcher({
      debounceMs: DEFAULT_REALTIME_DISPATCH_DEBOUNCE_MS,
      isEnabled: () => {
        if (!activeScheduler) return false;
        const job = activeScheduler.getJob(GEMINI_TASK_SCHEDULER_JOB_ID);
        return Boolean(job && job.enabled && !job.disabledByEnv);
      },
      getConfig: () => {
        if (!activeScheduler) return {};
        const job = activeScheduler.getJob(GEMINI_TASK_SCHEDULER_JOB_ID);
        return (job?.config || {}) as GeminiTaskSchedulerConfig;
      },
      onPassComplete: ({ reason, result }) => {
        if (result.dispatch.dispatched.length > 0 || result.dispatch.errors.length > 0) {
          console.log(`[gemini-task-scheduler] realtime dispatch (${reason}): ${result.outcome.result}`);
        }
      },
    });
  }
  return realtimeDispatcher;
}

export function getRealtimeGeminiTaskDispatcher(): RealtimeGeminiTaskDispatcher | null {
  return realtimeDispatcher;
}

export function getRealtimeGeminiTaskDispatcherStatus(): RealtimeDispatchStatus | null {
  return realtimeDispatcher ? realtimeDispatcher.getStatus() : null;
}

export function triggerGeminiTaskDispatch(reason: string): boolean {
  if (!realtimeDispatcher) return false;
  return realtimeDispatcher.trigger(reason);
}

export function registerGeminiTaskScheduler(scheduler: ScheduledJobs): void {
  const dispatcher = ensureRealtimeDispatcher(scheduler);

  // Wire local mutations + cross-node sync apply -> real-time debounced dispatch
  if (!unsubscribeStore) {
    unsubscribeStore = onGeminiTasksChanged((event) => {
      dispatcher.trigger(event.reason);
    });
  }

  // Periodic tick focuses on reading Gemini/Antigravity browser updates via CDP.
  // Explicit mode overrides (e.g. manual 'all' / 'dispatch' / 'reconcile') remain honored.
  scheduler.registerHandler(GEMINI_TASK_SCHEDULER_JOB_ID, async (config, ctx) => {
    const cfg = (config || {}) as GeminiTaskSchedulerConfig;
    const explicitMode = cfg.mode;
    if (explicitMode && explicitMode !== 'poll') {
      const tick = await runGeminiTaskSchedulerTick(cfg, ctx);
      return tick.outcome;
    }
    const polled = await pollBrowserTaskUpdates(cfg, ctx);
    return polled.outcome;
  });

  // Safety-net dispatch check on startup if already enabled and armed
  dispatcher.trigger('startup');
}
