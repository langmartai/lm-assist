import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimGeminiTask, createGeminiTask, listGeminiTaskDocs, rawUpdateGeminiTask, type GeminiTasksPort } from '../../gemini-tasks/store';
import { runMonitorAndSummarizePass, type GeminiTaskSchedulerDeps } from '../../gemini-tasks/scheduler-engine';
import type { GeminiTaskDoc } from '../../gemini-tasks/model';

function memPort(): GeminiTasksPort {
  const map = new Map<string, GeminiTaskDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => map.get(name) ?? null,
    list: async () => [...map.values()],
    put: async (d) => { map.set(d.name, d); },
  };
}

test('scheduler summarizes silent running tasks via Summary Gemini Task and skips unchanged digests', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  const created = await createGeminiTask({ title: 'Silent task', prompt: 'Do work' }, actor, {}, port, () => 'gt_sum11111');
  await claimGeminiTask(
    created.doc.name,
    { runtime: 'gemini-task', account: 'acc1', conversationId: 'c_silent1' },
    actor,
    port,
    undefined,
    1_000,
  );

  let summaryCalls = 0;
  const deps: GeminiTaskSchedulerDeps = {
    now: () => 20 * 60_000, // 20m elapsed, staleReportMinutes=10
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port);
      return { doc: r.doc };
    },
    readTaskConversation: async () => ({
      ok: true,
      turns: [
        { role: 'user', text: 'Implement feature X' },
        { role: 'assistant', text: 'Done implementing feature X and all tests passed.' },
      ],
      totalTurns: 2,
      lastId: 'r_99',
    }),
    runSummaryGeminiTurn: async () => {
      summaryCalls += 1;
      return {
        ok: true,
        conversationId: 'c_summary_bot',
        text: JSON.stringify({
          inferredStatus: 'completed',
          progressPct: 100,
          phase: 'complete',
          summary: 'Feature X implemented and tests passed.',
          handoff: 'Ready for downstream integration.',
          blockers: [],
          nextSteps: [],
        }),
      };
    },
  };

  const pass1 = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 10 }, deps);
  assert.equal(pass1.summarized.length, 1);
  assert.equal(summaryCalls, 1);
  const updated = (await listGeminiTaskDocs(port))[0];
  assert.equal(updated.status, 'completed');
  assert.equal(updated.lastSummarySource, 'scheduler-summary');
  assert.equal(updated.progressPct, 100);
  assert.equal(updated.handoff, 'Ready for downstream integration.');

  // Running again with unchanged transcript skips summary call (re-mark running to test digest check)
  await rawUpdateGeminiTask(created.doc.name, { status: 'running' }, actor, port);
  const pass2 = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 10 }, deps);
  assert.equal(summaryCalls, 1);
  assert.equal(pass2.skipped.length, 1);
  assert.match(pass2.skipped[0].reason, /no new transcript changes/);
});
