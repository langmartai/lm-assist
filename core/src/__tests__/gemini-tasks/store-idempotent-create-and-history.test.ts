import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiTask, listGeminiTaskDocs, rollbackGeminiTask, type GeminiTasksPort } from '../../gemini-tasks/store';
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

test('store creates tasks idempotently, preserves revision history, and supports rollback', async () => {
  const port = memPort();
  const actor = { kind: 'gemini-conversation' as const, id: 'c_1', channel: 'mcp' as const, at: 100 };

  const first = await createGeminiTask(
    { title: 'Add task queue endpoint', prompt: 'Implement POST /tasks', requestId: 'req-123' },
    actor,
    {},
    port,
    () => 'gt_1111aaaa',
    undefined,
    1000,
  );
  assert.equal(first.changed, true);
  assert.equal(first.doc.name, 'gt_1111aaaa');

  const retry = await createGeminiTask(
    { title: 'Add task queue endpoint', prompt: 'Implement POST /tasks', requestId: 'req-123' },
    actor,
    {},
    port,
    () => 'gt_2222bbbb',
    undefined,
    1001,
  );
  assert.equal(retry.changed, false);
  assert.equal(retry.idempotent?.reason, 'requestId');
  assert.equal(retry.doc.name, 'gt_1111aaaa');

  const exactDup = await createGeminiTask(
    { title: 'Add task queue endpoint', prompt: 'Implement POST /tasks' },
    actor,
    {},
    port,
    () => 'gt_3333cccc',
    undefined,
    1005,
  );
  assert.equal(exactDup.idempotent?.reason, 'exact-repeat');
  assert.equal((await listGeminiTaskDocs(port)).length, 1);

  const rb = await rollbackGeminiTask('gt_1111aaaa', 1, actor, port);
  assert.ok('doc' in rb);
});
