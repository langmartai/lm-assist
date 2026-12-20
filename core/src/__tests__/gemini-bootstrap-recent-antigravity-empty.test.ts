import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const agDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-empty-ag-'));
process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-empty-data-'));
process.env.LM_ASSIST_ANTIGRAVITY_DIR = agDir;
delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

import { GUIDE_HANDLERS } from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';

_resetProfileCacheForTests();

test('gemini bootstrap renders clean empty continuation notice when no local Antigravity sessions exist', async () => {
  try {
    const profile = resolveEffectiveProfile('gemini');
    const boot = await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
      return (await GUIDE_HANDLERS.bootstrap({})).content[0].text as string;
    });
    assert.match(boot, /## Recent Antigravity work — offer to continue/);
    assert.match(boot, /No recent local Antigravity sessions were found/);
    assert.match(boot, /page 1 of 1/i);
  } finally {
    fs.rmSync(agDir, { recursive: true, force: true });
  }
});
