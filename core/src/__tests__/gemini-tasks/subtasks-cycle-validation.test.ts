import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSubTasks } from '../../gemini-tasks/model';

test('subtask validation rejects intra-task cycles, self-dependencies, and missing dependency IDs', () => {
  const selfDep = normalizeSubTasks([
    { id: 'st_1', title: 'Self', dependsOn: ['st_1'] },
  ]);
  assert.equal(selfDep.ok, false);
  if (!selfDep.ok) assert.equal(selfDep.code, 'SUBTASK_SELF_DEPENDENCY');

  const missingDep = normalizeSubTasks([
    { id: 'st_1', title: 'Missing', dependsOn: ['st_99'] },
  ]);
  assert.equal(missingDep.ok, false);
  if (!missingDep.ok) assert.equal(missingDep.code, 'SUBTASK_DEPENDENCY_NOT_FOUND');

  const cycle = normalizeSubTasks([
    { id: 'st_1', title: 'First', dependsOn: ['st_2'] },
    { id: 'st_2', title: 'Second', dependsOn: ['st_3'] },
    { id: 'st_3', title: 'Third', dependsOn: ['st_1'] },
  ]);
  assert.equal(cycle.ok, false);
  if (!cycle.ok) assert.equal(cycle.code, 'SUBTASK_CYCLE_DETECTED');

  const valid = normalizeSubTasks([
    { id: 'st_1', title: 'Schema', key: true },
    { id: 'st_2', title: 'API', dependsOn: ['st_1'] },
    { id: 'st_3', title: 'UI', dependsOn: ['st_2'], required: false },
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.subtasks.length, 3);
    assert.equal(valid.subtasks[0].key, true);
    assert.equal(valid.subtasks[2].required, false);
  }
});
