import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-auto-'));
process.env.LM_ASSIST_ANTIGRAVITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-auto-ag-'));
delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

import { GUIDE_HANDLERS } from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';
import { capToolResult } from '../mcp-server/result-cap';

_resetProfileCacheForTests();

test('gemini bootstrap includes autopilot, host-execution, verified parameter examples, and aliases on a single page', async () => {
  const profile = resolveEffectiveProfile('gemini');
  await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
    const boot = (await GUIDE_HANDLERS.bootstrap({})).content[0].text as string;
    assert.match(boot, /page 1 of 1/i, 'gemini bootstrap should fit cleanly on one page');
    const { size } = capToolResult({ content: [{ type: 'text', text: boot }] } as any, 'bootstrap');
    assert.equal(size.truncated, false, 'gemini bootstrap must not truncate');

    for (const needle of [
      'Guide: autopilot',
      'Guide: host-execution',
      '"enter": true',
      'elevated_status',
      'windows_terminal_launch',
      'git/commit-push',
      'pr/create',
      'antigravity_get_session',
      'transfer_send_file',
      'open_port_forward',
      'desktop_click_text',
    ]) {
      assert.ok(boot.includes(needle), `gemini bootstrap must include "${needle}"`);
    }
    assert.doesNotMatch(boot, /terminal_send\([^)]*\bsubmit\b/, 'terminal_send uses enter, not submit');

    const autopilot = (await GUIDE_HANDLERS.guide({ topic: 'e2e' })).content[0].text as string;
    assert.match(autopilot, /Guide: autopilot/);
    const win = (await GUIDE_HANDLERS.guide({ topic: 'windows' })).content[0].text as string;
    assert.match(win, /Guide: host-execution/);
    const linux = (await GUIDE_HANDLERS.guide({ topic: 'linux' })).content[0].text as string;
    assert.match(linux, /Guide: host-execution/);
    const feature = (await GUIDE_HANDLERS.guide({ topic: 'feature' })).content[0].text as string;
    assert.match(feature, /Guide: autopilot/);
  });
});
