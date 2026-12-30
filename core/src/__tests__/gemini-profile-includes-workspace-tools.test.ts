import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PROFILE_DEFINITIONS, resolveProfileTools, unmatchedSelectors } from '../mcp-server/registry/profiles';
import { PROTECTED_TOOLS } from '../mcp-server/registry/model';
import { LM_ASSIST_TOOL_DEFS } from '../mcp-server/configure';
import { toolsInCategory } from '../mcp-server/registry/categories';

const AVAILABLE = LM_ASSIST_TOOL_DEFS.map((d) => d.name);

test('gemini profile includes expected non-Claude workspace, node, file/dir, GitHub, Colab, desktop, elevated, VM, container, and generic terminal tools', () => {
  const def = PROFILE_DEFINITIONS.gemini;
  assert.ok(def, 'gemini profile must exist');
  assert.deepEqual(unmatchedSelectors(def, AVAILABLE), [], 'all gemini selectors must resolve');

  const keep = resolveProfileTools(def, AVAILABLE);
  for (const p of PROTECTED_TOOLS) {
    assert.ok(keep.has(p), `gemini must keep protected tool "${p}"`);
  }

  const expectedCategories = [
    'backlog', 'transfer', 'fleet', 'cluster',
    'data', 'machine-access', 'github', 'colab', 'desktop', 'elevated', 'vm', 'container', 'antigravity', 'workspace', 'gemini-web', 'gemini-tasks',
  ];
  for (const cat of expectedCategories) {
    const tools = toolsInCategory(cat);
    assert.ok(tools.length > 0, `category "${cat}" must be non-empty`);
    for (const tool of tools) {
      assert.ok(keep.has(tool), `gemini must include "${tool}" from category "${cat}"`);
    }
  }

  for (const tool of [
    'list_projects',
    'preview_files',
    'preview_consume_handoff',
    'terminal_list', 'terminal_capture', 'terminal_send', 'terminal_open_tab', 'windows_terminal_launch',
  ]) {
    assert.ok(keep.has(tool), `gemini must include "${tool}"`);
  }
  assert.equal(keep.size, 120, `expected 120 tools in gemini profile, got ${keep.size}`);
});
