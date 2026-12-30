import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGeminiTask,
  createGeminiTask,
  emitGeminiTasksChanged,
  listGeminiTaskDocs,
  onGeminiTasksChanged,
  rawUpdateGeminiTask,
  reportGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import {
  RealtimeGeminiTaskDispatcher,
  dispatchReadyTasks,
  pollBrowserTaskUpdates,
  runGeminiTaskSchedulerTick,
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

function makeDeps(
  port: GeminiTasksPort,
  opts: {
    dispatched?: string[];
    readCount?: () => void;
    summarizeCount?: () => void;
    dispatchDelayMs?: number;
    accounts?: string[];
  } = {},
): GeminiTaskSchedulerDeps {
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  const accounts = opts.accounts ?? ['acct-a', 'acct-b'];
  return {
    now: () => 10_000,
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
    discoverGeminiAccounts: async () =>
      accounts.map((profile, idx) => ({
        profile,
        loggedIn: true,
        cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 10 + idx * 5 } } } },
      })),
    checkAccountConnector: async () => ({ ok: true }),
    dispatchToGemini: async (req) => {
      if (opts.dispatchDelayMs) {
        await new Promise((r) => setTimeout(r, opts.dispatchDelayMs));
      }
      opts.dispatched?.push(req.task.name);
      return { ok: true, conversationId: `c_${req.task.name}`, url: `https://gemini.google.com/app/${req.task.name}` };
    },
    readTaskConversation: async () => {
      opts.readCount?.();
      return { ok: true, turns: [{ role: 'assistant', text: 'Working on step 1' }], totalTurns: 1, lastId: 'r1' };
    },
    runSummaryGeminiTurn: async () => {
      opts.summarizeCount?.();
      return {
        ok: true,
        text: JSON.stringify({
          summary: 'Step 1 in progress',
          progressState: 'progressing',
          stuckReason: 'none',
          resumable: false,
        }),
        conversationId: 'c_sum',
      };
    },
  };
}

test('creating a ready task triggers immediate real-time dispatch without waiting for periodic interval', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'u1', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  const deps = makeDeps(port, { dispatched });

  const dispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 20,
    isEnabled: () => true,
    getConfig: () => ({ dryRun: false, maxConcurrentTotal: 2, maxConcurrentPerAccount: 1, maxDispatchesPerTick: 2 }),
    runDispatch: (cfg) => dispatchReadyTasks(cfg, deps),
  });
  const off = onGeminiTasksChanged((e) => dispatcher.trigger(e.reason));

  try {
    await createGeminiTask({ title: 'Immediate task', prompt: 'Do work' }, actor, {}, port, () => 'gt_rt0001');
    await new Promise((r) => setTimeout(r, 80));
    await dispatcher.flush();

    assert.deepEqual(dispatched, ['gt_rt0001']);
    const status = dispatcher.getStatus();
    assert.equal(status.lastTriggerReason, 'create');
    assert.equal(status.realtimeDispatchCount, 1);
    assert.equal(status.realtimeLaunchedCount, 1);
    assert.ok(status.lastRealtimeDispatchAt);
  } finally {
    off();
    dispatcher.dispose();
  }
});

test('completing an upstream task immediately triggers dispatch of newly unblocked downstream task', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'u1', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  const deps = makeDeps(port, { dispatched });

  const createdUp = await createGeminiTask(
    { title: 'Upstream', prompt: 'First' },
    actor,
    { claim: { runtime: 'gemini-task', account: 'acct-a' } },
    port,
    () => 'gt_up0001',
  );
  await createGeminiTask(
    { title: 'Downstream', prompt: 'Second', dependencies: [{ taskId: 'gt_up0001', kind: 'depends-on' }] },
    actor,
    {},
    port,
    () => 'gt_down01',
  );

  const dispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 10,
    isEnabled: () => true,
    getConfig: () => ({ dryRun: false, maxConcurrentTotal: 2, maxConcurrentPerAccount: 1, maxDispatchesPerTick: 2 }),
    runDispatch: (cfg) => dispatchReadyTasks(cfg, deps),
  });
  const off = onGeminiTasksChanged((e) => dispatcher.trigger(e.reason));

  try {
    await reportGeminiTask('gt_up0001', createdUp.ownerToken, { status: 'completed', summary: 'Done' }, actor, port);
    await new Promise((r) => setTimeout(r, 80));
    await dispatcher.flush();

    assert.deepEqual(dispatched, ['gt_down01']);
    assert.equal(dispatcher.getStatus().lastTriggerReason, 'report');
  } finally {
    off();
    dispatcher.dispose();
  }
});

test('cross-node sync-apply event triggers real-time dispatch', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'peer', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  const deps = makeDeps(port, { dispatched });

  // Simulate task already landed in local replica via sync-engine before listener fires
  await createGeminiTask({ title: 'Synced task', prompt: 'From peer node' }, actor, {}, port, () => 'gt_sync01');

  const dispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 10,
    isEnabled: () => true,
    getConfig: () => ({ dryRun: false, maxConcurrentTotal: 2, maxConcurrentPerAccount: 1, maxDispatchesPerTick: 2 }),
    runDispatch: (cfg) => dispatchReadyTasks(cfg, deps),
  });
  const off = onGeminiTasksChanged((e) => dispatcher.trigger(e.reason));

  try {
    emitGeminiTasksChanged('sync-apply', 'gt_sync01');
    await new Promise((r) => setTimeout(r, 80));
    await dispatcher.flush();

    assert.deepEqual(dispatched, ['gt_sync01']);
    assert.equal(dispatcher.getStatus().lastTriggerReason, 'sync-apply');
  } finally {
    off();
    dispatcher.dispose();
  }
});

test('burst creates coalesce via single-flight locking with zero double-dispatches and strict concurrency cap', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'u1', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  const deps = makeDeps(port, { dispatched, dispatchDelayMs: 30, accounts: ['acct-a', 'acct-b'] });

  let passStarts = 0;
  let maxConcurrentPasses = 0;
  let activePasses = 0;

  const dispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 0,
    isEnabled: () => true,
    getConfig: () => ({ dryRun: false, maxConcurrentTotal: 2, maxConcurrentPerAccount: 1, maxDispatchesPerTick: 2 }),
    runDispatch: async (cfg) => {
      passStarts += 1;
      activePasses += 1;
      if (activePasses > maxConcurrentPasses) maxConcurrentPasses = activePasses;
      try {
        return await dispatchReadyTasks(cfg, deps);
      } finally {
        activePasses -= 1;
      }
    },
  });
  const off = onGeminiTasksChanged((e) => dispatcher.trigger(e.reason));

  try {
    await Promise.all([
      createGeminiTask({ title: 'Burst 1', prompt: 'One' }, actor, {}, port, () => 'gt_brst01'),
      createGeminiTask({ title: 'Burst 2', prompt: 'Two' }, actor, {}, port, () => 'gt_brst02'),
      createGeminiTask({ title: 'Burst 3', prompt: 'Three' }, actor, {}, port, () => 'gt_brst03'),
    ]);
    await dispatcher.flush();
    await new Promise((r) => setTimeout(r, 50));
    await dispatcher.flush();

    // Never ran concurrent passes
    assert.equal(maxConcurrentPasses, 1);
    // Coalesced follow-up ran at most 2 passes (initial + 1 rerun)
    assert.ok(passStarts <= 2, `expected <= 2 passes, got ${passStarts}`);
    // Strict maxConcurrentTotal=2 enforced and zero duplicates
    assert.equal(dispatched.length, 2);
    assert.equal(new Set(dispatched).size, 2);
  } finally {
    off();
    dispatcher.dispose();
  }
});

test('disabled or dryRun=true scheduler suppresses real-time dispatch', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'u1', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  const deps = makeDeps(port, { dispatched });

  await createGeminiTask({ title: 'Wait task', prompt: 'Should not launch' }, actor, {}, port, () => 'gt_supp01');

  const disabledDispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 0,
    isEnabled: () => false,
    getConfig: () => ({ dryRun: false }),
    runDispatch: (cfg) => dispatchReadyTasks(cfg, deps),
  });
  assert.equal(disabledDispatcher.trigger('create'), false);
  await disabledDispatcher.flush();
  assert.equal(disabledDispatcher.getStatus().suppressedCount, 1);
  assert.equal(dispatched.length, 0);
  disabledDispatcher.dispose();

  const dryRunDispatcher = new RealtimeGeminiTaskDispatcher({
    debounceMs: 0,
    isEnabled: () => true,
    getConfig: () => ({ dryRun: true }),
    runDispatch: (cfg) => dispatchReadyTasks(cfg, deps),
  });
  assert.equal(dryRunDispatcher.trigger('create'), false);
  await dryRunDispatcher.flush();
  assert.equal(dryRunDispatcher.getStatus().suppressedCount, 1);
  assert.equal(dispatched.length, 0);
  dryRunDispatcher.dispose();
});

test('pollBrowserTaskUpdates and mode=poll run browser update reads without dispatching pending tasks', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, id: 'u1', channel: 'api' as const, at: 1 };
  const dispatched: string[] = [];
  let readCalls = 0;
  let summarizeCalls = 0;
  const deps = makeDeps(port, {
    dispatched,
    readCount: () => {
      readCalls += 1;
    },
    summarizeCount: () => {
      summarizeCalls += 1;
    },
  });

  // One running task needing browser update, one pending ready task
  await createGeminiTask(
    { title: 'Active task', prompt: 'Running' },
    actor,
    { claim: { runtime: 'gemini-task', account: 'acct-a', conversationId: 'c_live1' } },
    port,
    () => 'gt_live01',
  );
  await createGeminiTask({ title: 'Pending task', prompt: 'Ready' }, actor, {}, port, () => 'gt_pend01');

  const pollRes = await pollBrowserTaskUpdates({ dryRun: false, staleReportMinutes: 0 }, {}, deps);
  assert.equal(pollRes.summarize.checked, 1);
  assert.equal(pollRes.summarize.summarized.length, 1);
  assert.equal(readCalls, 1);
  assert.equal(summarizeCalls, 1);
  assert.deepEqual(dispatched, []);

  // mode: 'poll' via runGeminiTaskSchedulerTick also skips dispatch
  const tickRes = await runGeminiTaskSchedulerTick({ dryRun: false, mode: 'poll', forceSummarize: true }, {}, deps);
  assert.equal(tickRes.dispatch, null);
  assert.equal(tickRes.reconcile, null);
  assert.ok(tickRes.summarize);
  assert.deepEqual(dispatched, []);
});
