import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiTaskFailoverPrompt,
  buildGeminiTaskResumePrompt,
  buildSummaryPrompt,
  computeTaskReadiness,
  detectDeterministicStuckHints,
  parseSummaryResponse,
  type GeminiTaskDoc,
} from '../../gemini-tasks/model';

const FORBIDDEN_BOT_TERMS = /scheduler|automated|auto-dispatch|cron|dispatched by|passive progress summarizer|managed cross-conversation task/i;

function makeDoc(overrides: Partial<GeminiTaskDoc> = {}): GeminiTaskDoc {
  return {
    name: 'gt_stk001',
    rev: 1,
    history: [],
    createdBy: { kind: 'user', channel: 'api', at: 1 },
    lastUpdatedBy: { kind: 'user', channel: 'api', at: 1 },
    createdAt: 1,
    updatedAt: 1,
    title: 'Wire retry backoff',
    prompt: 'Integrate retryWithBackoff and verify unit tests.',
    description: '',
    status: 'running',
    priority: 'high',
    tags: [],
    project: 'lm-assist',
    repo: 'langmartai/lm-assist',
    branch: 'main',
    targetNode: '',
    targetRuntime: 'gemini-task',
    preferredAccount: '',
    geminiMode: 'task',
    model: '',
    thinkingLevel: '',
    connectorMention: 'Lm Assist',
    backlogId: '',
    parallelGroup: '',
    exclusiveKey: '',
    dependencies: [],
    subtasks: [
      { id: 'st_1', title: 'Export helper', status: 'completed', dependsOn: [], required: true, key: true },
      { id: 'st_2', title: 'Pass tests', status: 'in_progress', dependsOn: ['st_1'], required: true, key: true },
    ],
    assignment: {
      runtime: 'gemini-task',
      account: 'acc1',
      conversationId: 'c_123',
      claimedAt: 1,
      dispatchedBy: 'scheduler',
      claimDigest: 'a'.repeat(64),
    },
    phase: 'testing',
    progressPct: 50,
    summary: 'Helper exported; running tests.',
    handoff: 'retryWithBackoff lives in client.ts',
    artifacts: [],
    commits: ['abc1234'],
    filesChanged: ['client.ts'],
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

test('stuck detection heuristics, summary schema parsing, and resume/failover prompts stay human-natural', () => {
  const connHints = detectDeterministicStuckHints([
    { role: 'assistant', text: 'Failed to call MCP tool: Lm Assist connector disconnected (502 Bad Gateway).' },
  ]);
  assert.equal(connHints.hintReason, 'connector_disconnected');
  assert.equal(connHints.hintStrategy, 'same_conversation_with_tag');

  const tagHints = detectDeterministicStuckHints([
    { role: 'assistant', text: "I don't have access to your local machine tools. Please attach @Lm Assist." },
  ]);
  assert.equal(tagHints.hintReason, 'missing_connector_tag');

  const q5Hints = detectDeterministicStuckHints(
    [{ role: 'assistant', text: 'Working...' }],
    { fiveHourlyUsedPct: 98, fiveHourlyRefreshAt: '2026-12-25T10:00:00Z' },
  );
  assert.equal(q5Hints.hintReason, 'rate_limit_5h');
  assert.equal(q5Hints.hintStrategy, 'wait_for_quota_reset');

  const doc = makeDoc();
  const sumPrompt = buildSummaryPrompt(doc, [{ role: 'assistant', text: '502 Bad Gateway' }], {
    idleMinutes: 22,
    accountQuotaNote: '5h used 10%',
    detectedSignals: connHints.signals,
  });
  assert.match(sumPrompt, /progressState/);
  assert.match(sumPrompt, /stuckReason/);
  assert.match(sumPrompt, /Minutes since last new conversation turn: 22/);
  assert.doesNotMatch(sumPrompt, FORBIDDEN_BOT_TERMS);

  // Explicit JSON classification
  const parsed = parseSummaryResponse(
    JSON.stringify({
      inferredStatus: 'running',
      progressState: 'stuck',
      stuckReason: 'connector-down',
      stuckDetail: 'Restart interrupted tool call',
      resumable: true,
      resumeStrategy: 'same_conversation_with_tag',
      resumeHint: 'Re-run unit tests and report results.',
      summary: 'Interrupted during tests.',
    }),
  );
  assert.equal(parsed.progressState, 'stuck');
  assert.equal(parsed.stuckReason, 'connector_disconnected');
  assert.equal(parsed.resumable, true);
  assert.equal(parsed.resumeStrategy, 'same_conversation_with_tag');

  // Non-JSON fallback uses deterministic hints
  const fallbackParsed = parseSummaryResponse('raw unstructured note', connHints);
  assert.equal(fallbackParsed.parsedJson, false);
  assert.equal(fallbackParsed.progressState, 'stuck');
  assert.equal(fallbackParsed.stuckReason, 'connector_disconnected');
  assert.equal(fallbackParsed.resumable, true);

  // Resume & failover prompts stay natural and free of bot/scheduler terminology
  const resumePrompt = buildGeminiTaskResumePrompt(doc, {
    reason: 'connector_disconnected',
    connectorMention: 'Lm Assist',
  });
  assert.doesNotMatch(resumePrompt, FORBIDDEN_BOT_TERMS);
  assert.match(resumePrompt, /st_2/);
  assert.match(resumePrompt, /gemini_task_report/);

  const failoverPrompt = buildGeminiTaskFailoverPrompt(
    doc,
    'gtk_0123456789abcdef0123456789abcdef',
    computeTaskReadiness(doc, [doc]),
    { fromAccount: 'acc1', reason: 'rate_limit_weekly' },
  );
  assert.doesNotMatch(failoverPrompt, FORBIDDEN_BOT_TERMS);
  assert.match(failoverPrompt, /Helper exported; running tests/);
  assert.match(failoverPrompt, /gtk_0123456789abcdef0123456789abcdef/);
  assert.match(failoverPrompt, /st_2/);
});
