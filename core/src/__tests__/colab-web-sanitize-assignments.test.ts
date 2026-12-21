import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeColabAssignments } from '../colab/colab-web-cdp';

test('sanitizeColabAssignments drops runtimeProxyInfo tokens and unknown secret fields', () => {
  const raw = [
    {
      endpoint: 'm-s-abc123',
      variant: 0,
      machineShape: 0,
      accelerator: 'NONE',
      runtimeProxyInfo: { token: 'SECRET_TOKEN_VALUE', url: 'https://proxy.example' },
      extraSecret: 'SHOULD_NOT_LEAK',
    },
    null,
    'bad-item',
  ];
  const clean = sanitizeColabAssignments(raw);
  assert.equal(clean.length, 1);
  assert.deepEqual(clean[0], {
    endpoint: 'm-s-abc123',
    variant: 0,
    machineShape: 0,
    accelerator: 'NONE',
  });
  const serialized = JSON.stringify(clean);
  assert.ok(!serialized.includes('runtimeProxyInfo'));
  assert.ok(!serialized.includes('SECRET_TOKEN_VALUE'));
  assert.ok(!serialized.includes('SHOULD_NOT_LEAK'));
  assert.deepEqual(sanitizeColabAssignments(null), []);
});
