import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiTask, listGeminiTaskDocs, claimGeminiTask, rawUpdateGeminiTask, type GeminiTasksPort } from '../../gemini-tasks/store';
import { runDispatchPass, type GeminiTaskSchedulerDeps } from '../../gemini-tasks/scheduler-engine';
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

test('scheduler skips account lacking @Lm Assist connector, fails over, and rolls back on dispatch error', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  await createGeminiTask({ title: 'Build API', prompt: 'Implement endpoint' }, actor, {}, port, () => 'gt_disp1111');

  const dispatchedTo: string[] = [];
  let shouldFail = false;

  const deps: GeminiTaskSchedulerDeps = {
    now: () => 5000,
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    claimTask: async (id, info, a) => {
      const r = await claimGeminiTask(id, info, a, port);
      return { doc: r.doc, ownerToken: r.ownerToken };
    },
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port);
      return { doc: r.doc };
    },
    discoverGeminiAccounts: async () => [
      { profile: 'no-connector', loggedIn: true, cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 5 } } } } },
      { profile: 'with-connector', loggedIn: true, cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 30 } } } } },
    ],
    checkAccountConnector: async (acc) =>
      acc.profile === 'with-connector' ? { ok: true } : { ok: false, reason: 'missing' },
    dispatchToGemini: async (req) => {
      dispatchedTo.push(req.account.profile);
      assert.equal(req.requireMentions, true);
      assert.equal(req.connectorMention, 'Lm Assist');
      if (shouldFail) return { ok: false, code: 'CONNECTOR_MENTION_FAILED', message: 'popup closed' };
      return { ok: true, conversationId: 'c_abc123', url: 'https://gemini.google.com/app/abc123' };
    },
  };

  // First: failover works and launches on with-connector
  const okPass = await runDispatchPass({ dryRun: false, requireConnector: true }, deps);
  assert.equal(okPass.dispatched.length, 1);
  assert.deepEqual(dispatchedTo, ['with-connector']);
  const afterOk = (await listGeminiTaskDocs(port))[0];
  assert.equal(afterOk.status, 'running');
  assert.equal(afterOk.assignment?.conversationId, 'c_abc123');

  // Second: release and fail dispatch -> rolls back cleanly to pending
  await rawUpdateGeminiTask(afterOk.name, { releaseToPending: true }, actor, port);
  shouldFail = true;
  const failPass = await runDispatchPass({ dryRun: false, requireConnector: true }, deps);
  assert.equal(failPass.errors.length, 1);
  const afterFail = (await listGeminiTaskDocs(port))[0];
  assert.equal(afterFail.status, 'pending');
  assert.equal(afterFail.assignment, null);
});
