import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, LM_ASSIST_TOOL_NAMES } from '../mcp-server/configure';
import { toolsInCategory } from '../mcp-server/registry/categories';
import { CLAUDE_TOOL_LABELS } from '../mcp-server/registry/claude-labels';

test('every advertised Claude-only tool has an explicit [Claude...] prefix and annotations.title with zero orphans', () => {
  const advertised = new Set(LM_ASSIST_TOOL_NAMES);

  // Zero orphan keys in CLAUDE_TOOL_LABELS.
  for (const name of Object.keys(CLAUDE_TOOL_LABELS)) {
    assert.ok(advertised.has(name), `CLAUDE_TOOL_LABELS contains non-advertised tool "${name}"`);
  }

  const claudeCategories = ['memory', 'mission', 'worker', 'agent', 'ccr', 'claudeai', 'auth', 'backup'];
  const expected = new Set<string>([
    'search', 'detail', 'feedback',
    'terminal_prompt', 'terminal_slash', 'terminal_interrupt',
    'windows_terminal_list', 'windows_terminal_capture', 'windows_terminal_state',
    'windows_terminal_create', 'windows_terminal_send', 'windows_terminal_restart',
    'windows_terminal_auto_handle', 'windows_terminal_close',
  ]);
  for (const cat of claudeCategories) {
    for (const tool of toolsInCategory(cat)) {
      if (advertised.has(tool)) expected.add(tool);
    }
  }
  for (const tool of toolsInCategory('session')) {
    if (tool !== 'list_projects' && advertised.has(tool)) expected.add(tool);
  }

  for (const name of expected) {
    assert.ok(Object.hasOwn(CLAUDE_TOOL_LABELS, name), `missing CLAUDE_TOOL_LABELS entry for "${name}"`);
  }

  const defsByName = new Map(LM_ASSIST_TOOL_DEFS.map((d) => [d.name, d]));
  for (const name of Object.keys(CLAUDE_TOOL_LABELS)) {
    const def = defsByName.get(name) as { description?: string; annotations?: { title?: string } } | undefined;
    assert.ok(def, `missing tool def for "${name}"`);
    assert.match(def.description ?? '', /^\[claude/i, `${name} description must start with [Claude...] / [claude.ai]`);
    assert.match(def.annotations?.title ?? '', /claude/i, `${name} annotations.title must mention Claude`);
  }
});
