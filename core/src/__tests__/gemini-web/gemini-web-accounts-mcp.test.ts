import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS } from '../../mcp-server/configure';
import { GEMINI_WEB_READ_ACTIONS, GEMINI_WEB_WRITE_ACTIONS } from '../../utils/gemini-web-cdp';

test('gemini_web_query and gemini_web_mutate expose multi-account selector and actions', () => {
  const q = LM_ASSIST_TOOL_DEFS.find((d) => d.name === 'gemini_web_query');
  const m = LM_ASSIST_TOOL_DEFS.find((d) => d.name === 'gemini_web_mutate');
  assert.ok(q && m);

  assert.ok((q!.inputSchema.properties as Record<string, unknown>).account);
  assert.ok((m!.inputSchema.properties as Record<string, unknown>).account);

  assert.ok(GEMINI_WEB_READ_ACTIONS.includes('accounts'));
  assert.ok(GEMINI_WEB_WRITE_ACTIONS.includes('set-default'));
  assert.ok(GEMINI_WEB_WRITE_ACTIONS.includes('remove-account'));
});
