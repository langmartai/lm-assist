import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGeminiTask,
  createGeminiTask,
  listGeminiTaskDocs,
  rawUpdateGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import { runGeminiTaskSchedulerTick, type GeminiTaskSchedulerDeps } from '../../gemini-tasks/scheduler-engine';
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

test('scheduler auto-manages blocked/pending/running/completed states and unblocks+dispatches downstream task in the same tick', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  let clock = 1000;

  const t1 = (
    await createGeminiTask(
      { title: 'Task 1 upstream', prompt: 'Produce API contract', exclusiveKey: 'repo-main', priority: 'high' },
      actor,
      {},
      port,
      () => 'gt_chain01',
      undefined,
      clock,
    )
  ).doc;
  const t2 = (
    await createGeminiTask(
      {
        title: 'Task 2 downstream',
        prompt: 'Consume API contract',
        priority: 'high',
        dependencies: [{ taskId: t1.name, kind: 'depends-on', requiredStatus: 'completed' }],
      },
      actor,
      {},
      port,
      () => 'gt_chain02',
      undefined,
      clock,
    )
  ).doc;
  const t3 = (
    await createGeminiTask(
      { title: 'Task 3 locked sibling', prompt: 'Needs repo-main', exclusiveKey: 'repo-main', priority: 'low' },
      actor,
      {},
      port,
      () => 'gt_chain03',
      undefined,
      clock,
    )
  ).doc;
  const tF = (
    await createGeminiTask(
      { title: 'Task F failed upstream', prompt: 'Fails', status: 'failed' },
      actor,
      {},
      port,
      () => 'gt_chain0f',
      undefined,
      clock,
    )
  ).doc;
  const tF2 = (
    await createGeminiTask(
      {
        title: 'Task F2 blocked by failed',
        prompt: 'Waits on F',
        dependencies: [{ taskId: tF.name, kind: 'depends-on', requiredStatus: 'completed' }],
      },
      actor,
      {},
      port,
      () => 'gt_chainf2',
      undefined,
      clock,
    )
  ).doc;

  // Initial auto-computed states on create
  assert.equal(t1.status, 'pending');
  assert.equal(t2.status, 'blocked');
  assert.equal(t2.phase, 'waiting-on-dependencies');
  assert.equal(t3.status, 'pending');
  assert.equal(tF2.status, 'blocked');
  assert.equal(tF2.phase, 'blocked-by-failed-dependency');

  const dispatched: Array<{ taskId: string; prompt: string }> = [];
  const deps: GeminiTaskSchedulerDeps = {
    now: () => clock,
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    claimTask: async (id, info, a) => {
      const r = await claimGeminiTask(id, info, a, port, undefined, clock);
      return { doc: r.doc, ownerToken: r.ownerToken };
    },
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port, undefined, clock);
      return { doc: r.doc };
    },
    discoverGeminiAccounts: async () => [
      { profile: 'acc1', loggedIn: true, cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 10 } } } } },
    ],
    checkAccountConnector: async () => ({ ok: true, displayName: 'Lm Assist' }),
    dispatchToGemini: async (req) => {
      dispatched.push({ taskId: req.task.name, prompt: req.prompt });
      return {
        ok: true,
        conversationId: `c_${req.task.name}`,
        url: `https://gemini.google.com/app/${req.task.name}`,
        mentionsApplied: [{ name: 'Lm Assist', matched: 'Lm Assist', ok: true, chipVerified: true }],
      };
    },
    readTaskConversation: async () => ({
      ok: true,
      turns: [
        { role: 'user', text: 'Produce API contract' },
        { role: 'assistant', text: 'All done. Handoff: API_V2_READY' },
      ],
      totalTurns: 2,
      lastId: 'r_done1',
    }),
    runSummaryGeminiTurn: async () => ({
      ok: true,
      conversationId: 'c_sum1',
      text: JSON.stringify({
        inferredStatus: 'completed',
        progressPct: 100,
        phase: 'done',
        summary: 'API contract produced.',
        handoff: 'API_V2_READY',
        blockers: [],
        nextSteps: [],
      }),
    }),
  };

  // Tick 1: dispatches ONLY Task 1, locks Task 3 -> blocked (waiting-on-exclusive-lock), keeps Task 2 & Task F2 blocked
  const tick1 = await runGeminiTaskSchedulerTick({ mode: 'all', dryRun: false, maxDispatchesPerTick: 3 }, {}, deps);
  assert.deepEqual(
    tick1.dispatch?.dispatched.map((d) => d.taskId),
    [t1.name],
  );
  let all = new Map((await listGeminiTaskDocs(port)).map((d) => [d.name, d]));
  assert.equal(all.get(t1.name)?.status, 'running');
  assert.equal(all.get(t2.name)?.status, 'blocked');
  assert.equal(all.get(t3.name)?.status, 'blocked');
  assert.equal(all.get(t3.name)?.phase, 'waiting-on-exclusive-lock');
  assert.equal(all.get(tF2.name)?.status, 'blocked');
  assert.equal(all.get(tF2.name)?.phase, 'blocked-by-failed-dependency');

  // Tick 2 (after 15m silent): Pass 1 summarizes Task 1 -> completed; Pass 2 reconciles Task 2 & Task 3 -> pending;
  // Pass 3 dispatches Task 2 in the VERY SAME TICK with Task 1's handoff in its prompt!
  clock += 15 * 60_000;
  const tick2 = await runGeminiTaskSchedulerTick(
    { mode: 'all', dryRun: false, staleReportMinutes: 10, maxDispatchesPerTick: 1 },
    {},
    deps,
  );
  assert.equal(tick2.summarize?.summarized.length, 1);
  assert.equal(tick2.dispatch?.dispatched.length, 1);
  assert.equal(tick2.dispatch?.dispatched[0].taskId, t2.name);
  assert.match(dispatched[1].prompt, /API_V2_READY/);

  all = new Map((await listGeminiTaskDocs(port)).map((d) => [d.name, d]));
  assert.equal(all.get(t1.name)?.status, 'completed');
  assert.equal(all.get(t2.name)?.status, 'running');
  assert.equal(all.get(t3.name)?.status, 'pending');
  assert.equal(all.get(tF2.name)?.status, 'blocked');
  assert.equal(all.get(tF2.name)?.phase, 'blocked-by-failed-dependency');
});
