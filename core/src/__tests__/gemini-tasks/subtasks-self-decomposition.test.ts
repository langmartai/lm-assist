import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGeminiTask,
  createGeminiTask,
  reportGeminiTask,
  type GeminiTasksPort,
} from '../../gemini-tasks/store';
import {
  buildGeminiTaskLaunchPrompt,
  buildSummaryPrompt,
  computeTaskReadiness,
  parseSummaryResponse,
  type GeminiTaskDoc,
} from '../../gemini-tasks/model';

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

test('AI self-decomposes task without subtasks, launch prompt guides it, and summary parser extracts subtaskUpdates', async () => {
  const port = memPort();
  const actor = { kind: 'gemini-conversation' as const, id: 'c_ai', channel: 'mcp' as const, at: 1 };

  const created = await createGeminiTask(
    { title: 'Refactor auth retries', prompt: 'Refactor retries safely across clients.' },
    actor,
    {},
    port,
    () => 'gt_dec001',
  );
  const claimed = await claimGeminiTask(created.doc.name, { runtime: 'gemini-task', account: 'acc1' }, actor, port);

  // Task without subtasks encourages self-decomposition in launch prompt
  const emptyPrompt = buildGeminiTaskLaunchPrompt(
    claimed.doc,
    claimed.ownerToken,
    computeTaskReadiness(claimed.doc, [claimed.doc]),
  );
  assert.match(emptyPrompt, /break it down into concrete sub-tasks/i);

  // AI self-decomposes with dependsOn + key item
  const decomposed = await reportGeminiTask(
    created.doc.name,
    claimed.ownerToken,
    {
      subtasks: [
        { id: 'st_1', title: 'Extract retry helper', acceptance: 'Shared helper exported', required: true, key: true },
        { id: 'st_2', title: 'Add backoff unit tests', dependsOn: ['st_1'], required: true },
      ],
    },
    actor,
    port,
  );
  assert.equal(decomposed.doc.subtasks.length, 2);
  assert.equal(decomposed.doc.subtasks[0].origin, 'ai-decomposed');
  assert.equal(decomposed.doc.progressPct, 0);

  // Launch prompt now lists checklist & enforcement rule
  const checklistPrompt = buildGeminiTaskLaunchPrompt(
    decomposed.doc,
    claimed.ownerToken,
    computeTaskReadiness(decomposed.doc, [decomposed.doc]),
  );
  assert.match(checklistPrompt, /\[KEY\]/);
  assert.match(checklistPrompt, /after: st_1/);

  // Summary prompt & parser handle subtaskUpdates cleanly
  const sumPrompt = buildSummaryPrompt(decomposed.doc, [{ role: 'assistant', text: 'Extracted retry helper' }]);
  assert.match(sumPrompt, /st_1/);
  const parsed = parseSummaryResponse(
    JSON.stringify({
      inferredStatus: 'running',
      progressPct: 50,
      phase: 'testing',
      summary: 'Helper extracted; writing unit tests',
      subtaskUpdates: [
        { id: 'st_1', status: 'done', evidence: 'Exported retryWithBackoff' },
        { id: 'st_2', status: 'in_progress' },
      ],
    }),
  );
  assert.equal(parsed.parsedJson, true);
  assert.equal(parsed.subtaskUpdates.length, 2);
  assert.equal(parsed.subtaskUpdates[0].status, 'completed');
  assert.equal(parsed.subtaskUpdates[1].status, 'in_progress');
});
