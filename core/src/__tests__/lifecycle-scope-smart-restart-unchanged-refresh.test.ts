import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSmartRestart, type RemoteComponentView } from '../lifecycle-scope';

const COMPS: RemoteComponentView[] = [
  { id: 'lm-kernel', kind: 'kernel-builtin', required: true, enabled: true, activation: 'always-on', statefulness: 'stateful', state: 'ready', pid: 100, generation: 0, hasEntry: false },
  { id: 'scheduler-mission', kind: 'service', required: false, enabled: true, activation: 'on-demand', statefulness: 'stateful', state: 'ready', pid: 201, generation: 1, hasEntry: true },
  { id: 'terminal', kind: 'service', required: false, enabled: true, activation: 'on-demand', statefulness: 'stateful', state: 'stopped', pid: null, generation: 0, hasEntry: true },
];

test('planSmartRestart refreshes active non-kernel layer and preserves lm-kernel when no changes detected', () => {
  const plan = planSmartRestart({
    coreRunning: true,
    coreHealthy: true,
    coreRole: 'lm-kernel',
    componentsApiAvailable: true,
    components: COMPS,
    webRunning: true,
    kernelChanged: false,
    nonKernelChanged: false,
    webChanged: false,
  });

  assert.equal(plan.mode, 'microkernel');
  assert.equal(plan.restartKernel, false);
  assert.deepEqual(plan.restartComponents, ['scheduler-mission']);
  assert.equal(plan.restartWeb, true);
  assert.match(plan.skipKernelReason || '', /unchanged/i);
});
