import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGeminiTask,
  createGeminiTask,
  listGeminiTaskDocs,
  rawUpdateGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import {
  runMonitorAndSummarizePass,
  runResumeStuckTasksPass,
  type GeminiTaskSchedulerDeps,
} from '../../gemini-tasks/scheduler-engine';
import type { GeminiTaskDoc } from '../../gemini-tasks/model';

function memPort(): GeminiTasksPort {
  const map = new Map<string, GeminiTaskDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => map.get(name) ?? null,
    list: async () => [...map.values()],
    put: async (d) => {
      map.set(d.name, d);
    },
  };
}

test('idle unchanged digest triggers stuck check, premature completed is blocked by required subtasks, circuit breaker escalates, and needs_human never auto-resumes', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };

  const created = await createGeminiTask(
    {
      title: 'Idle task',
      prompt: 'Finish steps',
      subtasks: [
        { id: 'st_1', title: 'Required step', status: 'in_progress', dependsOn: [], required: true, key: true },
      ],
    },
    actor,
    {},
    port,
    () => 'gt_idl001',
  );
  await claimGeminiTask(created.doc.name, { runtime: 'gemini-task', account: 'acc1', conversationId: 'c_idle' }, actor, port, undefined, 1_000);

  let nowMs = 5 * 60_000;
  let summaryCalls = 0;
  const deps: GeminiTaskSchedulerDeps = {
    now: () => nowMs,
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port);
      return { doc: r.doc, ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}) };
    },
    readTaskConversation: async () => ({
      ok: true,
      turns: [{ role: 'assistant', text: 'I am all done!' }],
      totalTurns: 1,
      lastId: 'r_idle1',
    }),
    runSummaryGeminiTurn: async () => {
      summaryCalls += 1;
      return {
        ok: true,
        conversationId: 'c_sum',
        text: JSON.stringify({
          inferredStatus: 'completed',
          progressState: 'completed',
          summary: 'Claims done',
        }),
      };
    },
    checkAccountConnector: async () => ({ ok: true, displayName: 'Lm Assist' }),
    resumeInGemini: async (req) => ({ ok: true, conversationId: req.convId }),
  };

  // First pass: premature "completed" overridden to stuck because st_1 is still incomplete
  const p1 = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 1, stuckIdleMinutes: 15 }, deps);
  assert.equal(summaryCalls, 1);
  assert.equal(p1.summarized[0].progressState, 'stuck');
  assert.equal(p1.summarized[0].stuckReason, 'paused_mid_work');

  // Clear stuck to verify idle unchanged-digest re-check triggers after 15m
  await rawUpdateGeminiTask(created.doc.name, { progressState: 'progressing', stuckReason: 'none', resumable: false }, actor, port);
  nowMs = 10 * 60_000; // only 5m elapsed -> skipped
  const p2 = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 1, stuckIdleMinutes: 15 }, deps);
  assert.equal(summaryCalls, 1);
  assert.equal(p2.skipped.length, 1);

  nowMs = 25 * 60_000; // 20m elapsed -> triggers idle check!
  const p3 = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 1, stuckIdleMinutes: 15 }, deps);
  assert.equal(summaryCalls, 2);
  assert.equal(p3.summarized[0].progressState, 'stuck');

  // Cooldown guard skips resume within 10m
  await rawUpdateGeminiTask(created.doc.name, { assignmentPatch: { resumeCount: 1, lastResumeAt: nowMs - 2 * 60_000 } }, actor, port);
  const rCool = await runResumeStuckTasksPass({ dryRun: false, resumeCooldownMinutes: 10 }, deps);
  assert.equal(rCool.skipped.length, 1);
  assert.match(rCool.skipped[0].reason, /cooldown/);

  // Circuit breaker escalates when resumeCount >= maxResumesPerTask
  await rawUpdateGeminiTask(created.doc.name, { assignmentPatch: { resumeCount: 3 } }, actor, port);
  const rBreak = await runResumeStuckTasksPass({ dryRun: false, maxResumesPerTask: 3 }, deps);
  assert.equal(rBreak.escalatedToUser.length, 1);
  const esc = (await listGeminiTaskDocs(port))[0];
  assert.equal(esc.status, 'waiting_for_user');
  assert.equal(esc.progressState, 'needs_user');
  assert.equal(esc.resumable, false);

  // needs_user_input never auto-resumes even if resumable=true
  await rawUpdateGeminiTask(
    created.doc.name,
    { progressState: 'stuck', stuckReason: 'needs_user_input', resumable: true, suggestedResumeStrategy: 'needs_human', assignmentPatch: { resumeCount: 0 } },
    actor,
    port,
  );
  const rHuman = await runResumeStuckTasksPass({ dryRun: false }, deps);
  assert.equal(rHuman.skipped.length, 1);
  assert.equal(rHuman.resumed.length, 0);
});
