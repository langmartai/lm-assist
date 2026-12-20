import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityHeader } from '../mcp-server/mcp-session-resolver';
import type { EffectiveProfile } from '../mcp-server/registry/profiles';

test('identityHeader omits claude.ai, Claude Code, and set_role sections for gemini profile', () => {
  const candidates = {
    claudeAi: { id: 'ai-123', label: 'chat', updatedAt: '2026-12-20T00:00:00Z' },
    claudeCode: { id: 'cc-456', label: 'C:\\repo', updatedAt: '2026-12-20T00:00:00Z' },
    resolvedAt: Date.now(),
  };
  const gemini: EffectiveProfile = { name: 'gemini', source: 'pin', pin: 'gemini' };
  const admin: EffectiveProfile = { name: 'admin', source: 'node-default' };

  const gText = identityHeader(candidates, gemini);
  assert.match(gText, /profile `gemini`/);
  assert.doesNotMatch(gText, /claude\.ai|Claude Code|set_role|ai-123|cc-456/i);

  const aText = identityHeader(candidates, admin);
  assert.match(aText, /claude\.ai CONVERSATION/);
  assert.match(aText, /Claude Code SESSION/);
  assert.match(aText, /set_role/);
});
