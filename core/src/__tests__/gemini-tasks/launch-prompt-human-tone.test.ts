import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiTaskLaunchPrompt,
  buildSummaryPrompt,
  computeTaskReadiness,
  type GeminiTaskDoc,
} from '../../gemini-tasks/model';
import {
  formatGeminiTasksBlock,
  GEMINI_GUIDES,
  GEMINI_INSTRUCTIONS_BODY,
} from '../../mcp-server/tools/gemini-guide';
import { GEMINI_TASK_TOOL_DEFS } from '../../mcp-server/tools/gemini-tasks';

const FORBIDDEN_BOT_TERMS = /scheduler|automated|auto-dispatch|cron|dispatched by|passive progress summarizer|managed cross-conversation task/i;

function makeDoc(id: string, overrides: Partial<GeminiTaskDoc> = {}): GeminiTaskDoc {
  return {
    name: id,
    rev: 1,
    history: [],
    createdBy: { kind: 'user', channel: 'api', at: 1 },
    lastUpdatedBy: { kind: 'user', channel: 'api', at: 1 },
    createdAt: 1,
    updatedAt: 1,
    title: `Task ${id}`,
    prompt: 'Implement retry backoff in client.ts and run tests.',
    description: '',
    status: 'pending',
    priority: 'high',
    tags: [],
    project: 'lm-assist',
    repo: 'langmartai/lm-assist',
    branch: 'main',
    targetNode: '',
    targetRuntime: 'any',
    preferredAccount: '',
    geminiMode: 'task',
    model: '',
    thinkingLevel: '',
    connectorMention: 'Lm Assist',
    backlogId: '',
    parallelGroup: 'phase-1',
    exclusiveKey: '',
    dependencies: [],
    subtasks: [],
    assignment: null,
    phase: '',
    progressPct: null,
    summary: '',
    handoff: '',
    artifacts: [],
    commits: [],
    filesChanged: [],
    blockers: [],
    nextSteps: [],
    lastSelfReportAt: null,
    lastSummaryAt: null,
    lastSummarySource: 'none',
    updates: [],
    removed: false,
    ...overrides,
  };
}

test('AI-facing prompts, bootstrap, guide, and standard MCP tool descriptions stay natural and free of scheduler/bot phrasing', () => {
  const up = makeDoc('gt_up01', {
    title: 'Define retry types',
    status: 'completed',
    summary: 'Added RetryOptions type',
    handoff: 'Import RetryOptions from src/types.ts',
    commits: ['abc1234'],
  });
  const task = makeDoc('gt_main1', {
    title: 'Add retry backoff',
    dependencies: [{ taskId: 'gt_up01', kind: 'depends-on', requiredStatus: 'completed', note: 'Use RetryOptions' }],
  });
  const down = makeDoc('gt_dn01', {
    title: 'Add retry docs',
    status: 'pending',
    dependencies: [{ taskId: 'gt_main1', kind: 'depends-on', note: 'Need final API signature' }],
  });

  const readiness = computeTaskReadiness(task, [up, task, down]);
  const launchPrompt = buildGeminiTaskLaunchPrompt(task, 'gtk_0123456789abcdef0123456789abcdef', readiness);

  assert.doesNotMatch(launchPrompt, FORBIDDEN_BOT_TERMS);
  assert.match(launchPrompt, /bootstrap\(\)/);
  assert.match(launchPrompt, /Add retry backoff/);
  assert.match(launchPrompt, /gt_main1/);
  assert.match(launchPrompt, /gtk_0123456789abcdef0123456789abcdef/);
  assert.match(launchPrompt, /Implement retry backoff in client\.ts/);
  assert.match(launchPrompt, /Import RetryOptions from src\/types\.ts/);
  assert.match(launchPrompt, /Add retry docs/);
  assert.match(launchPrompt, /gemini_task_get/);
  assert.match(launchPrompt, /gemini_task_report/);

  const summaryPrompt = buildSummaryPrompt(task, [{ role: 'assistant', text: 'Tests pass now.' }]);
  assert.doesNotMatch(summaryPrompt, FORBIDDEN_BOT_TERMS);

  assert.doesNotMatch(GEMINI_INSTRUCTIONS_BODY, FORBIDDEN_BOT_TERMS);
  assert.doesNotMatch(GEMINI_GUIDES['gemini-tasks'], FORBIDDEN_BOT_TERMS);

  const block = formatGeminiTasksBlock([
    { id: 'gt_main1', title: 'Add retry backoff', status: 'pending', priority: 'high', ready: true, project: 'lm-assist' },
  ]);
  assert.doesNotMatch(block, FORBIDDEN_BOT_TERMS);

  for (const def of GEMINI_TASK_TOOL_DEFS) {
    if (def.name === 'gemini_task_manage') continue;
    assert.doesNotMatch(def.description, FORBIDDEN_BOT_TERMS, `${def.name} description`);
  }
});
