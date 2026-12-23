import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withClaudeLabeling } from '../mcp-server/registry/claude-labels';

test('withClaudeLabeling leaves non-Claude tools untouched, preserves annotations, and is idempotent', () => {
  const nonClaude = {
    name: 'gemini_web_query',
    description: 'Query Gemini Web over CDP.',
    annotations: { readOnlyHint: true },
  };
  assert.equal(withClaudeLabeling(nonClaude), nonClaude, 'non-Claude def must be returned by reference');

  const claudeTool: { name: string; description?: string; annotations?: Record<string, unknown> } = {
    name: 'list_recent_sessions',
    description: 'List recent sessions.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
  const once = withClaudeLabeling(claudeTool);
  assert.notEqual(once, claudeTool, 'Claude def must be shallow-copied, never mutated');
  assert.equal(claudeTool.description, 'List recent sessions.');
  assert.equal(once.annotations?.readOnlyHint, true);
  assert.equal(once.annotations?.openWorldHint, false);
  assert.equal(once.annotations?.title, 'Claude Code: List recent sessions');
  assert.match(once.description ?? '', /^\[Claude Code\] List recent sessions\./);

  const twice = withClaudeLabeling(once);
  assert.equal(twice.description, once.description, 'applying withClaudeLabeling twice must be idempotent');
  assert.deepEqual(twice.annotations, once.annotations);
});
