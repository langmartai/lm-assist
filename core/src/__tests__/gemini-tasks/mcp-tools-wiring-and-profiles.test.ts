import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../../mcp-server/configure';
import { CATEGORY_ORDER, toolsInCategory } from '../../mcp-server/registry/categories';
import { PROFILE_DEFINITIONS, resolveProfileTools } from '../../mcp-server/registry/profiles';
import { CLAUDE_TOOL_LABELS } from '../../mcp-server/registry/claude-labels';
import { TOPIC_TOOLS } from '../../mcp-server/tool-topics';

test('gemini-tasks MCP tools are wired in catalog, scopes, topics, gemini profile, and excluded from Claude labels', () => {
  const expected = [
    'gemini_task_list',
    'gemini_task_get',
    'gemini_task_create',
    'gemini_task_claim',
    'gemini_task_report',
    'gemini_task_manage',
  ];
  assert.ok(CATEGORY_ORDER.includes('gemini-tasks'));
  assert.deepEqual(toolsInCategory('gemini-tasks'), expected);
  assert.deepEqual(TOPIC_TOOLS['gemini-tasks'], expected);

  const allNames = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  const geminiKeep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, allNames);
  for (const name of expected) {
    assert.ok(allNames.includes(name), `${name} advertised`);
    assert.ok(TOOL_SCOPES[name], `${name} has scope`);
    assert.ok(geminiKeep.has(name), `${name} included in gemini profile`);
    assert.equal(CLAUDE_TOOL_LABELS[name], undefined, `${name} must NOT be labeled as Claude`);
  }
  assert.equal(TOOL_SCOPES.gemini_task_list, 'read');
  assert.equal(TOOL_SCOPES.gemini_task_get, 'read');
  assert.equal(TOOL_SCOPES.gemini_task_report, 'write');
  assert.equal(TOOL_SCOPES.gemini_task_manage, 'admin');
});
