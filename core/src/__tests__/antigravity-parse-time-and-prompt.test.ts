import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAntigravityTime, extractUserPrompt } from '../antigravity';

test('parseAntigravityTime parses high-precision timestamps and rejects sentinel dates, and extractUserPrompt strips metadata', () => {
  const ms = parseAntigravityTime('2026-12-20 22:42:57.2789883+00:00');
  assert.equal(ms, Date.parse('2026-12-20T22:42:57.278+00:00'));
  assert.equal(parseAntigravityTime('0001-01-01 00:00:00+00:00'), null);
  assert.equal(parseAntigravityTime(''), null);

  const wrapped = [
    '<USER_REQUEST>',
    'Add local session reader',
    '</USER_REQUEST>',
    '<ADDITIONAL_METADATA>',
    'The current local time is: 2026-12-21T06:41:23+08:00.',
    '</ADDITIONAL_METADATA>',
  ].join('\n');
  assert.equal(extractUserPrompt(wrapped), 'Add local session reader');
  assert.equal(extractUserPrompt('Plain prompt\n<ADDITIONAL_METADATA>\nextra'), 'Plain prompt');
});
