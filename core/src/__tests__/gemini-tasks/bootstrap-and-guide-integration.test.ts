import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiBootstrapPage,
  buildGeminiGuideResponse,
  formatGeminiTasksBlock,
  GEMINI_BOOTSTRAP_ORDER,
} from '../../mcp-server/tools/gemini-guide';

test('Gemini bootstrap and guide expose gemini-tasks cleanly with zero Claude terminology', () => {
  assert.ok(GEMINI_BOOTSTRAP_ORDER.includes('gemini-tasks'));

  const block = formatGeminiTasksBlock([
    { id: 'gt_aaa1', title: 'Implement login retry', status: 'running', priority: 'high', ready: false, runtime: 'gemini-task', account: 'alice', progressPct: 50, phase: 'testing' },
    { id: 'gt_bbb2', title: 'Add webhook docs', status: 'pending', priority: 'med', ready: true, project: 'lm-assist' },
    { id: 'gt_ccc3', title: 'Deploy staging', status: 'pending', priority: 'low', ready: false, blockedByIds: ['gt_aaa1'] },
  ]);
  assert.match(block, /Active \(1\)/);
  assert.match(block, /Ready pending.*\(1\)/);
  assert.match(block, /Blocked pending.*1/);
  assert.match(block, /ownerToken/);

  const page1 = buildGeminiBootstrapPage(1, { geminiTasks: block });
  assert.match(page1, /gemini_task_claim/);
  assert.match(page1, /Implement login retry/);

  const topic = buildGeminiGuideResponse('gemini-tasks');
  assert.match(topic, /Write-Own-Only/);
  assert.match(topic, /OWNER_MISMATCH/);
  assert.match(topic, /Summary Gemini Task/);
  assert.doesNotMatch(topic, /CLAUDE\.md|claude\.ai|Claude Code|mission_create|set_role/i);
});
