import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-bprof-'));
process.env.LM_ASSIST_ANTIGRAVITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-bprof-ag-'));
delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

import {
  GUIDE_HANDLERS, bootstrapProfileView,
} from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';
import { capToolResult } from '../mcp-server/result-cap';

_resetProfileCacheForTests();

const MANDATE = /FIRST[^\n]*`list_claudeai_conversations`|`list_claudeai_conversations` FIRST|start with `list_claudeai_conversations`/;

test('gemini bootstrap view omits Claude/excluded playbooks, swaps mandate, and fits result cap', async () => {
  const view = bootstrapProfileView('gemini');
  assert.ok(view, 'gemini is narrowed and must produce a bootstrap view');
  assert.equal(view.claudeAiListed, false);

  for (const omitted of ['agents', 'knowledge', 'missions', 'ccr', 'claude-ai', 'roles', 'account', 'login', 'ui-pages']) {
    assert.ok(view.omitted.includes(omitted), `gemini bootstrap must omit "${omitted}"`);
  }
  for (const hidden of ['agent', 'mission', 'worker', 'memory', 'ccr', 'claudeai', 'auth', 'whatsapp', 'linkedin', 'gmail', 'backup', 'ui']) {
    assert.ok(view.hiddenCategories.includes(hidden), `gemini bootstrap view must list "${hidden}" as hidden`);
  }
  for (const kept of ['files', 'github', 'nodes', 'terminals', 'data', 'desktop', 'vm', 'clusters', 'machine-access']) {
    assert.ok(!view.omitted.includes(kept), `gemini bootstrap must keep "${kept}"`);
  }

  const profile = resolveEffectiveProfile('gemini');
  const pages = await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
    const first = (await GUIDE_HANDLERS.bootstrap({})).content[0].text as string;
    const n = parseInt(first.match(/page 1 of (\d+)/i)?.[1] ?? '1', 10);
    const out = [first];
    for (let p = 2; p <= n; p++) {
      out.push((await GUIDE_HANDLERS.bootstrap({ page: p })).content[0].text as string);
    }
    return out;
  });

  assert.doesNotMatch(pages.join('\n'), MANDATE, 'gemini bootstrap must not mandate list_claudeai_conversations');
  for (const [i, page] of pages.entries()) {
    const { size } = capToolResult({ content: [{ type: 'text', text: page }] } as any, 'bootstrap');
    assert.equal(size.truncated, false, `gemini bootstrap page ${i + 1} must fit under ceiling`);
  }
});
