import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatLmAssistInstructions, LM_ASSIST_INSTRUCTIONS } from '../mcp-server/configure';
import { GEMINI_INSTRUCTIONS_BODY } from '../mcp-server/tools/gemini-guide';
import type { EffectiveProfile } from '../mcp-server/registry/profiles';

const GEMINI_PIN: EffectiveProfile = { name: 'gemini', source: 'pin', pin: 'gemini' };
const BASIC_PIN: EffectiveProfile = { name: 'basic', source: 'pin', pin: 'basic' };

test('gemini initialize instructions use Gemini body, exclude Claude terms, and fit before 2048 chars', () => {
  const out = formatLmAssistInstructions('assist-api.langmart.ai', 'node-1', GEMINI_PIN);
  assert.ok(out.endsWith(`\n\n${GEMINI_INSTRUCTIONS_BODY}`));
  assert.doesNotMatch(
    GEMINI_INSTRUCTIONS_BODY,
    /CLAUDE\.md|claude\.ai|Claude Code|cc_sessions|search_memory|memory_cross_host|guide\("ccr"\)|guide\("knowledge"\)|guide\("missions"\)|guide\("roles"\)|guide\("sessions"\)/i,
  );
  assert.match(GEMINI_INSTRUCTIONS_BODY, /antigravity_list_sessions/);
  assert.match(GEMINI_INSTRUCTIONS_BODY, /list_projects/);
  const firstClause = 'FIRST, call the bootstrap tool (no arguments), ONCE';
  assert.ok(out.indexOf(firstClause) > 0 && out.indexOf(firstClause) + firstClause.length <= 2048);

  const basic = formatLmAssistInstructions('assist-api.langmart.ai', 'node-1', BASIC_PIN);
  assert.ok(basic.endsWith(`\n\n${LM_ASSIST_INSTRUCTIONS}`), 'non-gemini profiles remain unchanged');
});
