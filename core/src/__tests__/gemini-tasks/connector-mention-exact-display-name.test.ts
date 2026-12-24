import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGeminiTask,
  listGeminiTaskDocs,
  claimGeminiTask,
  rawUpdateGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import { runDispatchPass, type GeminiTaskSchedulerDeps } from '../../gemini-tasks/scheduler-engine';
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

test('runDispatchPass defaults blank connectorMention to Lm Assist, forwards exact displayName, records mentionsApplied, and rolls back on CONNECTOR_MENTION_FAILED', async () => {
  const port = memPort();
  const actor = { kind: 'controller' as const, id: 'gemini-task-scheduler', channel: 'controller' as const, at: 1 };
  const created = await createGeminiTask(
    { title: 'Verify exact connector mention', prompt: 'Inspect task and report.', connectorMention: '   ' },
    actor,
    {},
    port,
    () => 'gt_ment1111',
  );
  // Ensure whitespace-only connectorMention is tested even if create trims it
  const doc = created.doc;
  await port.put({ ...doc, connectorMention: '   ' });

  let checkedName: string | null = null;
  let dispatchedMention: string | null = null;
  let dispatchedRequireMentions: boolean | null = null;
  let failMention = false;

  const deps: GeminiTaskSchedulerDeps = {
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
    discoverGeminiAccounts: async () => [
      {
        profile: 'acc-1',
        loggedIn: true,
        cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 10 } } } },
      },
    ],
    checkAccountConnector: async (_acc, name) => {
      checkedName = name;
      return { ok: true, displayName: 'Lm Assist (Main)' };
    },
    dispatchToGemini: async (req) => {
      dispatchedMention = req.connectorMention;
      dispatchedRequireMentions = req.requireMentions;
      if (failMention) {
        return {
          ok: false,
          code: 'CONNECTOR_MENTION_FAILED',
          message: 'Failed to attach and verify required @ mention connector(s): Lm Assist (Main)',
        };
      }
      return {
        ok: true,
        conversationId: 'c_verified123',
        url: 'https://gemini.google.com/app/verified123',
        mentionsApplied: [{ name: 'Lm Assist (Main)', matched: 'Lm Assist (Main)', ok: true, chipVerified: true }],
      };
    },
  };

  const pass1 = await runDispatchPass({ dryRun: false, requireConnector: true, defaultConnectorMention: '   ' }, deps);
  assert.equal(checkedName, 'Lm Assist');
  assert.equal(dispatchedMention, 'Lm Assist (Main)');
  assert.equal(dispatchedRequireMentions, true);
  assert.equal(pass1.dispatched.length, 1);
  assert.deepEqual(pass1.dispatched[0].mentionsApplied, [
    { name: 'Lm Assist (Main)', matched: 'Lm Assist (Main)', ok: true, chipVerified: true },
  ]);

  await rawUpdateGeminiTask(doc.name, { releaseToPending: true }, actor, port);
  failMention = true;
  const pass2 = await runDispatchPass({ dryRun: false, requireConnector: true }, deps);
  assert.equal(pass2.errors.length, 1);
  assert.match(pass2.errors[0].error, /CONNECTOR_MENTION_FAILED/);
  const after = (await listGeminiTaskDocs(port))[0];
  assert.equal(after.status, 'pending');
  assert.equal(after.assignment, null);
});
