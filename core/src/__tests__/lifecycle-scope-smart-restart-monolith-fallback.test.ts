import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSmartRestart } from '../lifecycle-scope';

test('planSmartRestart falls back gracefully in monolithic mode without /components', () => {
  const webOnly = planSmartRestart({
    coreRunning: true,
    coreHealthy: true,
    coreRole: 'monolith',
    componentsApiAvailable: false,
    components: [],
    webRunning: true,
    kernelChanged: false,
    nonKernelChanged: false,
    webChanged: true,
  });
  assert.equal(webOnly.mode, 'monolith');
  assert.equal(webOnly.restartKernel, false);
  assert.equal(webOnly.restartWeb, true);

  const coreOnly = planSmartRestart({
    coreRunning: true,
    coreHealthy: true,
    coreRole: 'monolith',
    componentsApiAvailable: false,
    components: [],
    webRunning: true,
    kernelChanged: false,
    nonKernelChanged: true,
    webChanged: false,
  });
  assert.equal(coreOnly.restartKernel, true);
  assert.equal(coreOnly.restartWeb, false);

  const both = planSmartRestart({
    coreRunning: true,
    coreHealthy: true,
    coreRole: 'monolith',
    componentsApiAvailable: false,
    components: [],
    webRunning: true,
    kernelChanged: null,
    nonKernelChanged: null,
    webChanged: null,
  });
  assert.equal(both.restartKernel, true);
  assert.equal(both.restartWeb, true);
});
