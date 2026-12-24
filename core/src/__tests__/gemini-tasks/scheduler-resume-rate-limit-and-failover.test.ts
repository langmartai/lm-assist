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
  runResumeStuckTasksPass,
  type DispatchRequest,
  type GeminiTaskSchedulerDeps,
  type ResumeGeminiRequest,
} from '../../gemini-tasks/scheduler-engine';
import type { AccountCapacityInput } from '../../gemini-tasks/capacity';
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

test('rate_limit_5h defers then recovers in same conv, and rate_limit_weekly fails over to another account with fresh token', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  const t1 = await createGeminiTask({ title: '5h task', prompt: 'Do 5h work', preferredAccount: 'acc1' }, actor, {}, port, () => 'gt_q5001');
  await claimGeminiTask(t1.doc.name, { runtime: 'gemini-task', account: 'acc1', conversationId: 'c_q5' }, actor, port, undefined, 1_000);
  await rawUpdateGeminiTask(
    t1.doc.name,
    { progressState: 'stuck', stuckReason: 'rate_limit_5h', resumable: true, suggestedResumeStrategy: 'wait_for_quota_reset' },
    actor,
    port,
  );

  const t2 = await createGeminiTask({ title: 'Weekly task', prompt: 'Do weekly work' }, actor, {}, port, () => 'gt_qw001');
  await claimGeminiTask(t2.doc.name, { runtime: 'gemini-task', account: 'acc1', conversationId: 'c_qw' }, actor, port, undefined, 1_000);
  await rawUpdateGeminiTask(
    t2.doc.name,
    { progressState: 'stuck', stuckReason: 'rate_limit_weekly', resumable: true, suggestedResumeStrategy: 'failover_new_account', summary: 'Half done.' },
    actor,
    port,
  );

  let acc1FiveH = 98;
  const resumedSame: ResumeGeminiRequest[] = [];
  const dispatchedFailover: DispatchRequest[] = [];
  const accounts = (): AccountCapacityInput[] => [
    {
      profile: 'acc1',
      loggedIn: true,
      cachedUsage: {
        lastUpdated: new Date().toISOString(),
        data: {
          usageLimits: {
            fiveHourly: { percentUsed: acc1FiveH, windowRefreshesAt: '2026-12-25T10:00:00Z' },
            weekly: { percentUsed: 99, windowRefreshesAt: '2026-12-30T10:00:00Z' },
          },
        },
      },
    },
    {
      profile: 'acc2',
      loggedIn: true,
      cachedUsage: {
        lastUpdated: new Date().toISOString(),
        data: {
          usageLimits: {
            fiveHourly: { percentUsed: 5 },
            weekly: { percentUsed: 12 },
          },
        },
      },
    },
  ];

  const deps: GeminiTaskSchedulerDeps = {
    now: () => 10 * 60_000,
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port);
      return { doc: r.doc, ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}) };
    },
    discoverGeminiAccounts: async () => accounts(),
    checkAccountConnector: async () => ({ ok: true, displayName: 'Lm Assist' }),
    resumeInGemini: async (req) => {
      resumedSame.push(req);
      return { ok: true, conversationId: req.convId };
    },
    dispatchToGemini: async (req) => {
      dispatchedFailover.push(req);
      return { ok: true, conversationId: 'c_failover_new' };
    },
  };

  // Run 1: t1 (pinned to acc1, 5h=98%) defers; t2 (weekly=99%) fails over to acc2
  const r1 = await runResumeStuckTasksPass({ dryRun: false, allowAccountFailover: true }, deps);
  assert.equal(r1.deferred.length, 1);
  assert.equal(r1.deferred[0].taskId, 'gt_q5001');
  assert.equal(r1.resumed.length, 1);
  assert.equal(r1.resumed[0].taskId, 'gt_qw001');
  assert.equal(r1.resumed[0].strategy, 'failover_new_account');
  assert.equal(r1.resumed[0].account, 'acc2');
  assert.equal(dispatchedFailover.length, 1);
  assert.match(dispatchedFailover[0].prompt, /Half done\./);

  const t1Deferred = (await listGeminiTaskDocs(port)).find((d) => d.name === 'gt_q5001')!;
  assert.equal(t1Deferred.status, 'blocked');
  assert.equal(t1Deferred.phase, 'waiting-5h-reset');
  assert.ok(t1Deferred.assignment?.resumeAfterAt);

  // Simulate quota reset on acc1 (5h=10, weekly=10) -> force clear resumeAfterAt / advance time
  acc1FiveH = 10;
  await rawUpdateGeminiTask('gt_q5001', { assignmentPatch: { resumeAfterAt: 0 } }, actor, port);
  const depsRecovered: GeminiTaskSchedulerDeps = {
    ...deps,
    discoverGeminiAccounts: async () => [
      {
        profile: 'acc1',
        loggedIn: true,
        cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 10 }, weekly: { percentUsed: 10 } } } },
      },
    ],
  };
  const r2 = await runResumeStuckTasksPass({ dryRun: false }, depsRecovered);
  assert.equal(r2.resumed.length, 1);
  assert.equal(r2.resumed[0].taskId, 'gt_q5001');
  assert.equal(resumedSame[0].convId, 'c_q5');
});
