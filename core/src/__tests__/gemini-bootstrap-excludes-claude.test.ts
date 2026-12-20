import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-boot-'));
process.env.LM_ASSIST_ANTIGRAVITY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-boot-ag-'));
delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

import { GUIDE_HANDLERS } from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';
import { capToolResult } from '../mcp-server/result-cap';

_resetProfileCacheForTests();

test('gemini bootstrap delivers Gemini/Antigravity playbooks without Claude sections, auth block, or claude.ai mandate', async () => {
  const profile = resolveEffectiveProfile('gemini');
  const pages = await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
    const p1 = (await GUIDE_HANDLERS.bootstrap({})).content[0].text as string;
    const m = p1.match(/page 1 of (\d+)/i);
    const total = m ? parseInt(m[1], 10) : 1;
    const out = [p1];
    for (let i = 2; i <= total; i++) {
      out.push((await GUIDE_HANDLERS.bootstrap({ page: i })).content[0].text as string);
    }
    return out;
  });

  const full = pages.join('\n');
  for (const required of [
    'antigravity_list_sessions',
    'antigravity_get_session',
    'list_projects',
    'container_status',
    'colab_query',
    'elevated_exec',
    'vm_status',
    'desktop_screenshot',
    'github_query',
    'backlog_list',
    'GEMINI.md',
  ]) {
    assert.ok(full.includes(required), `gemini bootstrap must include "${required}"`);
  }

  // Only the factual exclusion notice mentions excluded category names — strip it before scanning body prose.
  const withoutNotice = full
    .replace(/Claude Code, claude\.ai, memory, rules, CCR, auth, mission, worker, agent, connector, backup, and UI-page surfaces are excluded\./g, '')
    .replace(/Separate from Claude Code sessions\./g, '')
    .replace(/\(no Claude Code terminal controllers\)/g, '')
    .replace(/non-Claude workspace/g, '')
    .replace(/🔒 Profile `gemini` excludes these categories:[^\n]*/g, '');

  assert.doesNotMatch(
    withoutNotice,
    /CLAUDE\.md|claude\.ai|Claude Code|list_claudeai_conversations|list_recent_sessions|session_dag|cc_sessions|search_memory|memory_cross_host|agent_execute|mission_create|set_role|auth_status|## Auth status|claudeai_login|windows_terminal_create|terminal_prompt|terminal_slash|terminal_interrupt/i,
  );

  for (const [i, page] of pages.entries()) {
    const { size } = capToolResult({ content: [{ type: 'text', text: page }] } as any, 'bootstrap');
    assert.equal(size.truncated, false, `gemini bootstrap page ${i + 1} must fit under ceiling`);
  }
});
