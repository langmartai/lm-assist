import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiBootstrapPage,
  buildGeminiGuideResponse,
  formatGeminiTasksBlock,
  GEMINI_BOOTSTRAP_ORDER,
} from '../../mcp-server/tools/gemini-guide';

test('Gemini bootstrap and guide expose shared auto-tracked task system cleanly without scheduler or Claude terminology', () => {
  assert.ok(GEMINI_BOOTSTRAP_ORDER.includes('gemini-tasks'));

  const block = formatGeminiTasksBlock([
    { id: 'gt_aaa1', title: 'Implement login retry', status: 'running', priority: 'high', ready: false, runtime: 'gemini-task', account: 'alice', progressPct: 50, phase: 'testing' },
    { id: 'gt_bbb2', title: 'Add webhook docs', status: 'pending', priority: 'med', ready: true, project: 'lm-assist' },
    { id: 'gt_ccc3', title: 'Deploy staging', status: 'blocked', priority: 'low', ready: false, blockedByIds: ['gt_aaa1'] },
  ]);
  assert.match(block, /Shared Auto-Tracked Task System/);
  assert.match(block, /Active \(1\)/);
  assert.match(block, /Ready pending.*\(1\)/);
  assert.match(block, /Blocked \(waiting on dependencies\/lock\): \*\*1\*\*/);
  assert.match(block, /ownerToken/);

  const page1 = buildGeminiBootstrapPage(1, { geminiTasks: block });
  assert.match(page1, /gemini_task_claim/);
  assert.match(page1, /Implement login retry/);

  const topic = buildGeminiGuideResponse('gemini-tasks');
  assert.match(topic, /Shared Auto-Tracked Task System/);
  assert.match(topic, /OWNER_MISMATCH/);
  assert.match(topic, /gemini_task_report/);
  assert.doesNotMatch(topic, /scheduler|automated|auto-dispatch|cron|Summary Gemini Task/i);
  assert.doesNotMatch(topic, /CLAUDE\.md|claude\.ai|Claude Code|mission_create|set_role/i);
});
