import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS } from '../mcp-server/configure';
import { PROFILE_DEFINITIONS, resolveProfileTools } from '../mcp-server/registry/profiles';
import { isClaudeOnlyTool } from '../mcp-server/registry/claude-labels';

test('gemini profile advertises zero Claude-labeled tools and session_status distinguishes both ecosystems', () => {
  const available = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  const geminiTools = resolveProfileTools(PROFILE_DEFINITIONS.gemini, available);

  for (const def of LM_ASSIST_TOOL_DEFS) {
    if (!geminiTools.has(def.name)) continue;
    assert.equal(isClaudeOnlyTool(def.name), false, `gemini tool "${def.name}" must not be marked Claude-only`);
    const desc = (def as { description?: string }).description ?? '';
    assert.doesNotMatch(desc, /^\[claude/i, `gemini tool "${def.name}" must not start with [Claude...] prefix`);
  }

  const sessionStatus = LM_ASSIST_TOOL_DEFS.find((d) => d.name === 'session_status') as { description?: string } | undefined;
  assert.ok(sessionStatus, 'session_status must exist');
  assert.match(sessionStatus.description ?? '', /gemini/i, 'session_status must describe gemini profile behavior');
  assert.match(sessionStatus.description ?? '', /antigravity/i, 'session_status must mention Antigravity');
  assert.match(sessionStatus.description ?? '', /claude code/i, 'session_status must mention Claude Code');
  assert.match(sessionStatus.description ?? '', /claude\.ai/i, 'session_status must mention claude.ai');
});
