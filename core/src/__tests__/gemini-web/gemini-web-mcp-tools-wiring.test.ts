import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../../mcp-server/configure';
import { categoryOf } from '../../mcp-server/registry/categories';
import { applyProfileToToolDefs } from '../../mcp-server/registry/profiles';
import { GEMINI_WEB_HANDLERS } from '../../mcp-server/tools/gemini-web';

test('gemini_web_query and gemini_web_mutate are wired into catalog, scopes, category, and gemini profile', async () => {
  const names = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  assert.ok(names.includes('gemini_web_query'));
  assert.ok(names.includes('gemini_web_mutate'));

  assert.equal(TOOL_SCOPES.gemini_web_query, 'read');
  assert.equal(TOOL_SCOPES.gemini_web_mutate, 'write');

  assert.equal(categoryOf('gemini_web_query'), 'gemini-web');
  assert.equal(categoryOf('gemini_web_mutate'), 'gemini-web');

  const geminiNames = applyProfileToToolDefs(LM_ASSIST_TOOL_DEFS, 'gemini').map((d) => d.name);
  assert.ok(geminiNames.includes('gemini_web_query'));
  assert.ok(geminiNames.includes('gemini_web_mutate'));

  const badQ = await GEMINI_WEB_HANDLERS.gemini_web_query({ action: 'bogus' });
  assert.equal(badQ.isError, true);
  assert.match(badQ.content[0].text, /gemini_web_query action must be one of/);

  const badM = await GEMINI_WEB_HANDLERS.gemini_web_mutate({ action: 'bogus' });
  assert.equal(badM.isError, true);
  assert.match(badM.content[0].text, /gemini_web_mutate action must be one of/);

  const missingConv = await GEMINI_WEB_HANDLERS.gemini_web_query({ action: 'conversation' });
  assert.equal(missingConv.isError, true);
  assert.match(missingConv.content[0].text, /MISSING_CONV_ID/);
});
