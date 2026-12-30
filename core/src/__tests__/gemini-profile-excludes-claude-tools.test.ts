import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PROFILE_DEFINITIONS, resolveProfileTools, profileNeedsExtTools, isNarrowedProfile,
} from '../mcp-server/registry/profiles';
import { LM_ASSIST_TOOL_DEFS } from '../mcp-server/configure';
import { toolsInCategory } from '../mcp-server/registry/categories';

const AVAILABLE = [
  ...LM_ASSIST_TOOL_DEFS.map((d) => d.name),
  'ext__langmart__models_list',
  'ext__other__tool',
];

test('gemini profile excludes Claude surfaces, unrelated connectors, and ext plugins', () => {
  const keep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, AVAILABLE);

  const excludedCategories = [
    'memory', 'ccr', 'claudeai', 'auth', 'mission', 'worker', 'agent',
    'whatsapp', 'linkedin', 'gmail', 'backup',
  ];
  for (const cat of excludedCategories) {
    for (const tool of toolsInCategory(cat)) {
      assert.ok(!keep.has(tool), `gemini must exclude "${tool}" from category "${cat}"`);
    }
  }

  for (const tool of toolsInCategory('ui')) {
    assert.ok(keep.has(tool), `gemini must include Universal UI tool "${tool}"`);
  }

  for (const tool of toolsInCategory('session')) {
    if (tool === 'list_projects') continue;
    assert.ok(!keep.has(tool), `gemini must exclude session tool "${tool}"`);
  }

  const excludedClaudeLinkedTools = [
    'search', 'detail', 'feedback',
    'windows_terminal_list', 'windows_terminal_capture', 'windows_terminal_state',
    'windows_terminal_create', 'windows_terminal_send', 'windows_terminal_restart',
    'windows_terminal_auto_handle', 'windows_terminal_close',
    'terminal_prompt', 'terminal_slash', 'terminal_interrupt',
    'browser_task', 'list_executions', 'get_execution', 'agent_abort',
  ];
  for (const tool of excludedClaudeLinkedTools) {
    assert.ok(!keep.has(tool), `gemini must exclude Claude-linked tool "${tool}"`);
  }

  assert.ok(!keep.has('ext__langmart__models_list'), 'gemini must exclude ext__langmart plugin tools');
  assert.ok(!keep.has('ext__other__tool'), 'gemini must exclude third-party plugin tools');
  assert.equal(profileNeedsExtTools('gemini'), false);
  assert.equal(isNarrowedProfile('gemini'), true);
});
