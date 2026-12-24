import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGeminiTask,
  createGeminiTask,
  reportGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import { normalizeSubTasks, toApiTask, toListRow, type GeminiTaskDoc } from '../../gemini-tasks/model';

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

test('required subtasks enforce completion gate, dependency ordering, and author protection', async () => {
  const port = memPort();
  const actor = { kind: 'gemini-conversation' as const, id: 'c_1', channel: 'mcp' as const, at: 1 };
  const norm = normalizeSubTasks(
    [
      { id: 'st_1', title: 'Implement API', required: true, key: true, acceptance: 'Route returns 200' },
      { id: 'st_2', title: 'Run unit tests', required: true, dependsOn: ['st_1'] },
      { id: 'st_3', title: 'Optional polish', required: false, dependsOn: ['st_2'] },
    ],
    { defaultOrigin: 'author' },
  );
  assert.equal(norm.ok, true);
  if (!norm.ok) return;

  const created = await createGeminiTask(
    { title: 'Ship feature', prompt: 'Build and test feature', subtasks: norm.subtasks },
    actor,
    {},
    port,
    () => 'gt_enf001',
  );
  const claimed = await claimGeminiTask(created.doc.name, { runtime: 'gemini-task', account: 'acc1' }, actor, port);

  // Cannot mark parent completed while required subtasks remain incomplete
  await assert.rejects(
    () => reportGeminiTask(created.doc.name, claimed.ownerToken, { status: 'completed' }, actor, port),
    (err: Error & { code?: string }) => err.code === 'SUBTASKS_INCOMPLETE',
  );

  // Cannot complete st_2 before its prerequisite st_1
  await assert.rejects(
    () =>
      reportGeminiTask(
        created.doc.name,
        claimed.ownerToken,
        { subtaskUpdates: [{ id: 'st_2', status: 'completed' }] },
        actor,
        port,
      ),
    (err: Error & { code?: string }) => err.code === 'SUBTASK_DEPENDENCIES_UNMET',
  );

  // Cannot downgrade author-required subtask to optional
  await assert.rejects(
    () =>
      reportGeminiTask(
        created.doc.name,
        claimed.ownerToken,
        { subtaskUpdates: [{ id: 'st_1', required: false }] },
        actor,
        port,
      ),
    (err: Error & { code?: string }) => err.code === 'REQUIRED_SUBTASK_PROTECTED',
  );

  // Cannot drop author-required subtask via full replace
  await assert.rejects(
    () =>
      reportGeminiTask(
        created.doc.name,
        claimed.ownerToken,
        { subtasks: [{ id: 'st_2', title: 'Only st_2' }] },
        actor,
        port,
      ),
    (err: Error & { code?: string }) => err.code === 'REQUIRED_SUBTASK_PROTECTED',
  );

  // Complete st_1 then st_2 (leaving optional st_3 pending) -> parent completion succeeds
  const afterSt1 = await reportGeminiTask(
    created.doc.name,
    claimed.ownerToken,
    { subtaskUpdates: [{ id: 'st_1', status: 'completed', evidence: 'Added route + schema' }] },
    actor,
    port,
  );
  assert.equal(afterSt1.doc.progressPct, 33);
  const apiMid = toApiTask(afterSt1.doc, [afterSt1.doc]);
  assert.equal(apiMid.subtaskSummary.requiredRemaining, 1);
  assert.deepEqual(apiMid.subtaskSummary.nextReadyIds, ['st_2']);
  const rowMid = toListRow(afterSt1.doc, [afterSt1.doc]);
  assert.equal(rowMid.subtasksCompleted, 1);
  assert.equal(rowMid.subtasksCount, 3);
  assert.equal(rowMid.keySubtasks[0]?.id, 'st_2');

  const done = await reportGeminiTask(
    created.doc.name,
    claimed.ownerToken,
    {
      status: 'completed',
      subtaskUpdates: [{ id: 'st_2', status: 'completed', evidence: 'All tests green' }],
    },
    actor,
    port,
  );
  assert.equal(done.doc.status, 'completed');
  assert.equal(done.doc.progressPct, 67);
});
