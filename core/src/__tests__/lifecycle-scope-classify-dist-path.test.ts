import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDistPath } from '../lifecycle-scope';

test('classifyDistPath separates kernel-resident files from non-kernel worker/feature files', () => {
  // Kernel-resident
  assert.equal(classifyDistPath('cli.js'), 'kernel');
  assert.equal(classifyDistPath('kernel/kernel-server.js'), 'kernel');
  assert.equal(classifyDistPath('components/manager.js'), 'kernel');
  assert.equal(classifyDistPath('components/builtin-catalog.js'), 'kernel');
  assert.equal(classifyDistPath('hub-client/hub-client.js'), 'kernel');
  assert.equal(classifyDistPath('workspace/fs-ops.js'), 'kernel');
  assert.equal(classifyDistPath('mcp-server/configure.js'), 'kernel');
  assert.equal(classifyDistPath('routes/core/components.routes.js'), 'kernel');
  assert.equal(classifyDistPath('routes/core/hub.routes.ts'), 'kernel');
  assert.equal(classifyDistPath('./utils/log-rotate.js'), 'kernel');

  // Non-kernel workers and feature modules
  assert.equal(classifyDistPath('components/workers/scheduler-mission-worker.js'), 'non-kernel');
  assert.equal(classifyDistPath('components/workers/web-ui-worker.js'), 'non-kernel');
  assert.equal(classifyDistPath('gemini-tasks/scheduler-engine.js'), 'non-kernel');
  assert.equal(classifyDistPath('scheduler/scheduled-jobs.js'), 'non-kernel');
  assert.equal(classifyDistPath('sessions/cache.js'), 'non-kernel');
  assert.equal(classifyDistPath('routes/core/gemini-tasks.routes.js'), 'non-kernel');
  assert.equal(classifyDistPath('routes/core/scheduler.routes.js'), 'non-kernel');
  assert.equal(classifyDistPath('utils/gemini-web-cdp.js'), 'non-kernel');
  assert.equal(classifyDistPath('colab/colab-web-cdp.js'), 'non-kernel');
});
