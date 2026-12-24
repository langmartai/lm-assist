import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  handleGeminiTaskCreate,
  handleGeminiTaskRawUpdate,
} from '../../routes/core/gemini-tasks.routes';
import {
  detectDeterministicStuckHints,
  formatTaskDomEnrichment,
  isOpaqueActionCardStub,
  type GeminiTaskDoc,
} from '../../gemini-tasks/model';
import type { GeminiTasksPort } from '../../gemini-tasks/store';

function memPort(): GeminiTasksPort {
  const map = new Map<string, GeminiTaskDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => map.get(name) ?? null,
    list: async () => [...map.values()],
    put: async (d) => {
      map.set(d.name, d);
    },
  };
}

test('POST /raw forwards stuck fields and DOM enrichment classifies action cards vs generating tasks', async () => {
  const port = memPort();
  const actor = { kind: 'user' as const, channel: 'api' as const, at: 1 };
  const created = await handleGeminiTaskCreate(
    { title: 'Raw stuck field test', prompt: 'Do work' },
    port,
    actor,
  );
  assert.equal(created.success, true);
  const id = (created.data as { item: { id: string } }).item.id;

  const updated = await handleGeminiTaskRawUpdate(
    id,
    {
      progressState: 'stuck',
      stuckReason: 'weekly-limit',
      stuckDetail: 'Account hit weekly cap',
      resumable: true,
      suggestedResumeStrategy: 'failover-new-account',
      suggestedResumePrompt: 'Continue from commit abc123',
      stuckDetectedAt: 123456,
    },
    port,
    actor,
  );
  assert.equal(updated.success, true);
  const item = (updated.data as { item: Record<string, unknown> }).item;
  assert.equal(item.progressState, 'stuck');
  assert.equal(item.stuckReason, 'rate_limit_weekly');
  assert.equal(item.stuckDetail, 'Account hit weekly cap');
  assert.equal(item.resumable, true);
  assert.equal(item.suggestedResumeStrategy, 'failover_new_account');
  assert.equal(item.suggestedResumePrompt, 'Continue from commit abc123');
  assert.equal(item.stuckDetectedAt, 123456);

  // Action card stub detection & DOM enrichment
  assert.equal(isOpaqueActionCardStub('http://googleusercontent.com/action_card_content/92037cd5-5e04'), true);
  assert.equal(isOpaqueActionCardStub(''), true);
  assert.equal(isOpaqueActionCardStub('Real assistant summary text'), false);

  const pausedText = formatTaskDomEnrichment({
    taskHeader: 'Waiting for your confirmation',
    taskDone: false,
    isGenerating: false,
    taskSteps: [{ text: 'Bootstrapping workspace', done: true }, { text: 'Reporting progress', done: false }],
    approvalButtons: ["Don't allow", 'Allow once', 'Always allow'],
  });
  const pausedHints = detectDeterministicStuckHints([{ role: 'assistant', text: pausedText }]);
  assert.equal(pausedHints.hintReason, 'waiting_approval');
  assert.equal(pausedHints.hintStrategy, 'same_conversation_with_tag');

  const activeText = formatTaskDomEnrichment({
    taskHeader: 'Running tests',
    taskDone: false,
    isGenerating: true,
    taskSteps: [{ text: 'Running unit tests', done: false }],
  });
  const activeHints = detectDeterministicStuckHints([{ role: 'assistant', text: activeText }]);
  assert.equal(activeHints.hintReason, 'none');
});
