/**
 * Built-in scheduled job handler for the Cross-Gemini & Antigravity Task System.
 *
 * Ships DISABLED + `dryRun: true` following the repository's built-in job safety policy
 * (operators enable and arm `dryRun: false` from `/gemini-tasks` or `/scheduler`).
 */
import type { ScheduledJobs } from './scheduled-jobs';
import {
  DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG,
  runGeminiTaskSchedulerTick,
  type GeminiTaskSchedulerConfig,
} from '../gemini-tasks/scheduler-engine';

export const GEMINI_TASK_SCHEDULER_JOB_ID = 'gemini-task-scheduler';

export { DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG };

export function registerGeminiTaskScheduler(scheduler: ScheduledJobs): void {
  scheduler.registerHandler(GEMINI_TASK_SCHEDULER_JOB_ID, async (config, ctx) => {
    const tick = await runGeminiTaskSchedulerTick(config as GeminiTaskSchedulerConfig, ctx);
    return tick.outcome;
  });
}
