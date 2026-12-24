import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimGeminiTask, createGeminiTask, rawUpdateGeminiTask, reportGeminiTask, type GeminiTasksPort } from '../../gemini-tasks/store';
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

test('scheduler raw write can update any task, release stranded runs, and reassign with fresh token', async () => {
  const port = memPort();
  const sched = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };

  const created = await createGeminiTask({ title: 'Task R', prompt: 'Do R' }, sched, {}, port, () => 'gt_rrrr1111');
  const firstClaim = await claimGeminiTask(created.doc.name, { runtime: 'gemini-task', account: 'acc1' }, sched, port);

  // Scheduler writes summary without ownerToken
  const summarized = await rawUpdateGeminiTask(
    created.doc.name,
    {
      summary: 'Summarized from transcript',
      progressPct: 45,
      appendUpdate: { source: 'scheduler-summary', by: 'gemini-task-scheduler', summary: 'Summarized from transcript' },
    },
    sched,
    port,
  );
  assert.equal(summarized.doc.lastSummarySource, 'scheduler-summary');
  assert.equal(summarized.doc.progressPct, 45);

  // Reassign mints a new ownerToken and invalidates the old one
  const reassigned = await rawUpdateGeminiTask(
    created.doc.name,
    { reassign: { runtime: 'gemini-chat', account: 'acc2', dispatchedBy: 'scheduler' } },
    sched,
    port,
  );
  assert.ok(reassigned.ownerToken);
  assert.notEqual(reassigned.ownerToken, firstClaim.ownerToken);

  await assert.rejects(
    () => reportGeminiTask(created.doc.name, firstClaim.ownerToken, { summary: 'stale' }, sched, port),
    (err: Error & { code?: string }) => err.code === 'OWNER_MISMATCH',
  );

  // Release clears assignment and returns task to pending
  const released = await rawUpdateGeminiTask(created.doc.name, { releaseToPending: true }, sched, port);
  assert.equal(released.doc.status, 'pending');
  assert.equal(released.doc.assignment, null);
});
