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
  type ResumeGeminiRequest,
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

test('scheduler detects connector_disconnected, defers while connector down, then resumes same conv with @Lm Assist', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  const created = await createGeminiTask({ title: 'Disconnected task', prompt: 'Finish edits' }, actor, {}, port, () => 'gt_con1111');
  await claimGeminiTask(
    created.doc.name,
    { runtime: 'gemini-task', account: 'acc1', conversationId: 'c_same1' },
    actor,
    port,
    undefined,
    1_000,
  );

  let connectorOnline = false;
  const resumedReqs: ResumeGeminiRequest[] = [];
  const deps: GeminiTaskSchedulerDeps = {
    now: () => 20 * 60_000,
    actor: () => actor,
    listTasks: () => listGeminiTaskDocs(port),
    rawUpdate: async (id, patch, a) => {
      const r = await rawUpdateGeminiTask(id, patch, a, port);
      return { doc: r.doc, ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}) };
    },
    readTaskConversation: async () => ({
      ok: true,
      turns: [
        { role: 'user', text: 'Finish edits' },
        { role: 'assistant', text: 'Error: Lm Assist connector disconnected during restart (502).' },
      ],
      totalTurns: 2,
      lastId: 'r_conn1',
    }),
    runSummaryGeminiTurn: async () => ({
      ok: true,
      conversationId: 'c_sum1',
      text: JSON.stringify({
        inferredStatus: 'running',
        progressState: 'stuck',
        stuckReason: 'connector_disconnected',
        stuckDetail: 'Connector dropped during restart',
        resumable: true,
        resumeStrategy: 'same_conversation_with_tag',
        summary: 'Interrupted by connector restart.',
      }),
    }),
    checkAccountConnector: async () =>
      connectorOnline ? { ok: true, displayName: 'Lm Assist' } : { ok: false, reason: 'connector offline' },
    resumeInGemini: async (req) => {
      resumedReqs.push(req);
      return { ok: true, conversationId: req.convId, mentionsApplied: [{ name: 'Lm Assist', matched: 'Lm Assist', ok: true, chipVerified: true }] };
    },
  };

  // Pass 1 detects stuck
  const sum = await runMonitorAndSummarizePass({ dryRun: false, staleReportMinutes: 10 }, deps);
  assert.equal(sum.summarized.length, 1);
  assert.equal(sum.summarized[0].progressState, 'stuck');
  assert.equal(sum.summarized[0].stuckReason, 'connector_disconnected');

  // Pass 2 while connector offline -> defers cleanly without incrementing resumeCount
  const res1 = await runResumeStuckTasksPass({ dryRun: false }, deps);
  assert.equal(res1.deferred.length, 1);
  assert.equal(res1.resumed.length, 0);
  assert.equal((await listGeminiTaskDocs(port))[0].assignment?.resumeCount ?? 0, 0);

  // Connector comes back online -> resumes in SAME conversation with @Lm Assist required
  connectorOnline = true;
  const res2 = await runResumeStuckTasksPass({ dryRun: false }, deps);
  assert.equal(res2.resumed.length, 1);
  assert.equal(resumedReqs.length, 1);
  assert.equal(resumedReqs[0].convId, 'c_same1');
  assert.equal(resumedReqs[0].attachConnector, true);
  assert.equal(resumedReqs[0].requireMentions, true);
  assert.equal(resumedReqs[0].connectorMention, 'Lm Assist');

  const after = (await listGeminiTaskDocs(port))[0];
  assert.equal(after.status, 'running');
  assert.equal(after.progressState, 'progressing');
  assert.equal(after.stuckReason, 'none');
  assert.equal(after.assignment?.resumeCount, 1);
  assert.equal(after.assignment?.lastResumeStrategy, 'same_conversation_with_tag');
});
