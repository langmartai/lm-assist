import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../mcp-server/configure';
import { categoryOf } from '../mcp-server/registry/categories';
import { applyProfileToToolDefs } from '../mcp-server/registry/profiles';
import { COLAB_WEB_HANDLERS } from '../mcp-server/tools/colab-web';

test('colab_web_query and colab_web_mutate are wired into catalog, scopes, colab category, and gemini profile', async () => {
  const names = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  assert.ok(names.includes('colab_web_query'));
  assert.ok(names.includes('colab_web_mutate'));

  assert.equal(TOOL_SCOPES.colab_web_query, 'read');
  assert.equal(TOOL_SCOPES.colab_web_mutate, 'write');

  assert.equal(categoryOf('colab_web_query'), 'colab');
  assert.equal(categoryOf('colab_web_mutate'), 'colab');

  const geminiNames = applyProfileToToolDefs(LM_ASSIST_TOOL_DEFS, 'gemini').map((d) => d.name);
  assert.ok(geminiNames.includes('colab_web_query'));
  assert.ok(geminiNames.includes('colab_web_mutate'));

  const badQ = await COLAB_WEB_HANDLERS.colab_web_query({ action: 'bogus' });
  assert.equal(badQ.isError, true);
  assert.match(badQ.content[0].text, /colab_web_query action must be one of/);

  const badM = await COLAB_WEB_HANDLERS.colab_web_mutate({ action: 'bogus' });
  assert.equal(badM.isError, true);
  assert.match(badM.content[0].text, /colab_web_mutate action must be one of/);
});
