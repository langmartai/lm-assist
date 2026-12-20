import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkspaceUris } from '../antigravity';

test('parseWorkspaceUris decodes Windows percent-encoded and POSIX file URIs', () => {
  assert.deepEqual(
    parseWorkspaceUris('["file:///c%3A/home/lm-assist","file:///C:/home/automation","file:///home/dev/repo"]'),
    ['c:/home/lm-assist', 'C:/home/automation', '/home/dev/repo'],
  );
  assert.deepEqual(parseWorkspaceUris('not-json'), []);
  assert.deepEqual(parseWorkspaceUris(''), []);
});
