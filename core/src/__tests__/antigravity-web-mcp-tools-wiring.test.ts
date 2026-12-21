import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../mcp-server/configure';
import { categoryOf } from '../mcp-server/registry/categories';
import { applyProfileToToolDefs } from '../mcp-server/registry/profiles';
import { ANTIGRAVITY_WEB_HANDLERS } from '../mcp-server/tools/antigravity-web';

test('antigravity_web_query and antigravity_web_mutate are wired into catalog, scopes, antigravity category, and gemini profile', async () => {
  const names = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  assert.ok(names.includes('antigravity_web_query'));
  assert.ok(names.includes('antigravity_web_mutate'));

  assert.equal(TOOL_SCOPES.antigravity_web_query, 'read');
  assert.equal(TOOL_SCOPES.antigravity_web_mutate, 'write');

  assert.equal(categoryOf('antigravity_web_query'), 'antigravity');
  assert.equal(categoryOf('antigravity_web_mutate'), 'antigravity');

  const geminiNames = applyProfileToToolDefs(LM_ASSIST_TOOL_DEFS, 'gemini').map((d) => d.name);
  assert.ok(geminiNames.includes('antigravity_web_query'));
  assert.ok(geminiNames.includes('antigravity_web_mutate'));
  // Coexists with read-only local session tools
  assert.ok(geminiNames.includes('antigravity_list_sessions'));
  assert.ok(geminiNames.includes('antigravity_get_session'));
  assert.ok(geminiNames.includes('antigravity_search_sessions'));

  const badQ = await ANTIGRAVITY_WEB_HANDLERS.antigravity_web_query({ action: 'bogus' });
  assert.equal(badQ.isError, true);
  assert.match(badQ.content[0].text, /antigravity_web_query action must be one of/);

  const badM = await ANTIGRAVITY_WEB_HANDLERS.antigravity_web_mutate({ action: 'bogus' });
  assert.equal(badM.isError, true);
  assert.match(badM.content[0].text, /antigravity_web_mutate action must be one of/);
});
