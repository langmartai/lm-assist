import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

test('validate-task-plan accepts a valid parallel + sequential DAG with enforced subtasks', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const script = path.join(root, 'skills', 'gemini-task-decompose', 'scripts', 'validate-task-plan.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-plan-valid-'));
  const planFile = path.join(tmpDir, 'plan.json');
  try {
    fs.writeFileSync(
      planFile,
      JSON.stringify({
        tasks: [
          {
            ref: 'api',
            requestId: 'feat-api-1',
            title: 'Implement REST endpoint',
            prompt: 'Add GET /items with validation and unit tests. Verify npm run build passes.',
            priority: 'high',
            parallelGroup: 'items-v1',
            exclusiveKey: 'repo:items',
            targetRuntime: 'gemini-task',
            subtasks: [
              { id: 'st_1', title: 'Add route handler', required: true },
              { id: 'st_2', title: 'Add unit tests', dependsOn: ['st_1'], required: true, key: true },
            ],
          },
          {
            ref: 'ui',
            requestId: 'feat-ui-1',
            title: 'Wire UI panel',
            prompt: 'Connect the ItemsPanel component to GET /items and add a render test.',
            priority: 'med',
            targetRuntime: 'any',
            dependsOn: [{ taskId: 'api', kind: 'depends-on', requiredStatus: 'completed', note: 'Needs endpoint' }],
            subtasks: [{ id: 'st_1', title: 'Update ItemsPanel and verify render test', required: true, key: true }],
          },
        ],
      }),
    );

    const out = execFileSync(process.execPath, [script, planFile, '--json'], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.valid, true);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.creationOrder, ['api', 'ui']);
    assert.equal(parsed.stats.totalTasks, 2);
    assert.equal(parsed.stats.rootTasks, 1);
    assert.equal(parsed.stats.dependentTasks, 1);
    assert.equal(parsed.stats.totalSubtasks, 3);
    assert.equal(parsed.stats.keySubtasks, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
