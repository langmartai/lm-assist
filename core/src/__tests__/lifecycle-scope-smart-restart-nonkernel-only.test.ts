import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSmartRestart, type RemoteComponentView } from '../lifecycle-scope';

const COMPS: RemoteComponentView[] = [
  { id: 'lm-kernel', kind: 'kernel-builtin', required: true, enabled: true, activation: 'always-on', statefulness: 'stateful', state: 'ready', pid: 100, generation: 0, hasEntry: false },
  { id: 'scheduler-mission', kind: 'service', required: false, enabled: true, activation: 'on-demand', statefulness: 'stateful', state: 'ready', pid: 201, generation: 1, hasEntry: true },
  { id: 'data-knowledge', kind: 'service', required: false, enabled: true, activation: 'on-demand', statefulness: 'stateful', state: 'ready', pid: 202, generation: 1, hasEntry: true },
  { id: 'browser-bridges', kind: 'service', required: false, enabled: true, activation: 'on-demand', statefulness: 'stateless', state: 'stopped', pid: null, generation: 0, hasEntry: true },
];

test('planSmartRestart keeps lm-kernel alive and hot-restarts active workers on non-kernel change', () => {
  const plan = planSmartRestart({
    coreRunning: true,
    coreHealthy: true,
    coreRole: 'lm-kernel',
    componentsApiAvailable: true,
    components: COMPS,
    webRunning: true,
    kernelChanged: false,
    nonKernelChanged: true,
    webChanged: false,
  });

  assert.equal(plan.mode, 'microkernel');
  assert.equal(plan.restartKernel, false);
  assert.equal(plan.restartWeb, false);
  assert.equal(plan.startWeb, false);
  assert.deepEqual(plan.restartComponents, ['scheduler-mission', 'data-knowledge']);
  assert.match(plan.skipKernelReason || '', /lm-kernel/i);
});
