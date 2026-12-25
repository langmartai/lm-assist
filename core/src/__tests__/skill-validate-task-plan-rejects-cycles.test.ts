import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

test('validate-task-plan rejects cross-task cycles, subtask cycles, and robotic prompt language', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const script = path.join(root, 'skills', 'gemini-task-decompose', 'scripts', 'validate-task-plan.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-plan-invalid-'));
  const planFile = path.join(tmpDir, 'bad-plan.json');
  try {
    fs.writeFileSync(
      planFile,
      JSON.stringify({
        tasks: [
          {
            ref: 'a',
            title: 'Task A',
            prompt: 'This is an automated prompt from the automated scheduler.',
            dependsOn: ['b'],
            subtasks: [
              { id: 'st_1', title: 'Step 1', dependsOn: ['st_2'], required: true },
              { id: 'st_2', title: 'Step 2', dependsOn: ['st_1'], required: true },
            ],
          },
          {
            ref: 'b',
            title: 'Task B',
            prompt: 'Follow up on Task A.',
            dependsOn: ['a'],
            subtasks: [{ id: 'st_1', title: 'Finish B', required: true, key: true }],
          },
        ],
      }),
    );

    const run = spawnSync(process.execPath, [script, planFile, '--json'], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.valid, false);
    const codes = new Set(parsed.errors.map((e: { code: string }) => e.code));
    assert.ok(codes.has('CYCLE_DETECTED'), 'should detect cross-task cycle');
    assert.ok(codes.has('SUBTASK_CYCLE_DETECTED'), 'should detect subtask cycle');
    assert.ok(codes.has('ROBOTIC_PROMPT_LANGUAGE'), 'should flag automated scheduler wording');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
