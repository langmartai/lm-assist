import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const agDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-recent-ag-'));
process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-recent-data-'));
process.env.LM_ASSIST_ANTIGRAVITY_DIR = agDir;
delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

import { GUIDE_HANDLERS } from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';
import { capToolResult } from '../mcp-server/result-cap';

_resetProfileCacheForTests();

test('gemini bootstrap auto-retrieves the 5 most recent Antigravity sessions as continuation options', async () => {
  const baseMs = Date.now() - 60_000;
  for (let i = 1; i <= 6; i++) {
    const hex = String(i).repeat(8);
    const id = `${hex}-1111-4111-8111-${String(i).repeat(12)}`;
    const logsDir = path.join(agDir, 'brain', id, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(path.join(agDir, 'annotations'), { recursive: true });
    const annPath = path.join(agDir, 'annotations', `${id}.pbtxt`);
    const trPath = path.join(logsDir, 'transcript.jsonl');
    fs.writeFileSync(annPath, `title:"Project Task ${i}"`);
    fs.writeFileSync(
      trPath,
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: new Date(baseMs - (6 - i) * 3600_000).toISOString(),
        content: `<USER_REQUEST>Continue task number ${i}</USER_REQUEST>`,
      }) + '\n',
    );
    const mtime = new Date(baseMs - (6 - i) * 3600_000);
    fs.utimesSync(annPath, mtime, mtime);
    fs.utimesSync(trPath, mtime, mtime);
  }

  try {
    const profile = resolveEffectiveProfile('gemini');
    const boot = await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
      return (await GUIDE_HANDLERS.bootstrap({})).content[0].text as string;
    });

    assert.match(boot, /## Recent Antigravity work — offer to continue/);
    assert.match(boot, /numbered continuation options/i);
    for (let i = 2; i <= 6; i++) {
      assert.match(boot, new RegExp(`\\*\\*Project Task ${i}\\*\\*`), `session ${i} must appear`);
      assert.match(boot, new RegExp(`Continue task number ${i}`), `last prompt ${i} must appear`);
      assert.match(boot, new RegExp(`antigravity_get_session\\(\\{ id: "${String(i).repeat(8)}`));
    }
    assert.doesNotMatch(boot, /\*\*Project Task 1\*\*/, '6th oldest session must be omitted');
    assert.match(boot, /page 1 of 1/i, 'must stay single-page');
    const { size } = capToolResult({ content: [{ type: 'text', text: boot }] } as any, 'bootstrap');
    assert.equal(size.truncated, false);
  } finally {
    fs.rmSync(agDir, { recursive: true, force: true });
  }
});
