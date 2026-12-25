import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLifecycleArgs } from '../lifecycle-scope';

test('parseLifecycleArgs parses targets, flags, aliases, and rejects conflicts', () => {
  assert.equal(parseLifecycleArgs([]).mode, 'default');
  assert.equal(parseLifecycleArgs(['--smart']).mode, 'smart');

  const nk = parseLifecycleArgs(['non-kernel', '--dry-run', '--rebuild']);
  assert.equal(nk.ok, true);
  assert.equal(nk.mode, 'non-kernel');
  assert.equal(nk.includeAllNonKernelComponents, true);
  assert.equal(nk.includeWeb, true);
  assert.equal(nk.includeKernel, false);
  assert.equal(nk.dryRun, true);
  assert.equal(nk.rebuild, true);

  const single = parseLifecycleArgs(['scheduler-mission', '--json']);
  assert.equal(single.ok, true);
  assert.deepEqual(single.components, ['scheduler-mission']);
  assert.equal(single.json, true);

  const only = parseLifecycleArgs(['--only=kernel,web', '--mode=kernel', '--prod']);
  assert.equal(only.ok, true);
  assert.equal(only.mode, 'custom');
  assert.equal(only.includeKernel, true);
  assert.equal(only.includeWeb, true);
  assert.equal(only.coreMode, 'kernel');
  assert.equal(only.envFilter, 'prod');

  const conflict = parseLifecycleArgs(['--smart', '--kernel']);
  assert.equal(conflict.ok, false);
  assert.match(conflict.error || '', /smart/i);

  const bothEnv = parseLifecycleArgs(['--dev', '--prod']);
  assert.equal(bothEnv.ok, false);

  const badFlag = parseLifecycleArgs(['--bogus']);
  assert.equal(badFlag.ok, false);
});
