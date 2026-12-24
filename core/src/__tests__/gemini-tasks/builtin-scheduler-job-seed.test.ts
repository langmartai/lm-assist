import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBuiltinJobs } from '../../scheduler/scheduled-jobs';
import { GEMINI_TASK_SCHEDULER_JOB_ID } from '../../scheduler/gemini-task-scheduler';

test('gemini-task-scheduler built-in job ships DISABLED and dry-run by default', () => {
  const jobs = makeBuiltinJobs(Date.parse('2026-12-25T00:00:00Z'));
  const job = jobs.find((j) => j.id === GEMINI_TASK_SCHEDULER_JOB_ID);
  assert.ok(job, 'gemini-task-scheduler builtin must be seeded');
  assert.equal(job!.enabled, false, 'must ship disabled');
  assert.equal(job!.config.dryRun, true, 'must ship dryRun=true');
  assert.equal(job!.builtin, true);
  assert.equal(job!.type, GEMINI_TASK_SCHEDULER_JOB_ID);
});
