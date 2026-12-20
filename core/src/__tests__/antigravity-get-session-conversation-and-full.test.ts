import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getAntigravitySession } from '../antigravity';

test('getAntigravitySession reads compact and full JSONL transcripts with pagination, usage, thinking, tool calls, and skips malformed lines', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-detail-jsonl-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const logsDir = path.join(desktopDir, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, 'annotations', `${id}.pbtxt`), 'title:"Transcript Test"');

  const compactLines = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-20T10:00:00Z',
      content: '<USER_REQUEST>\nFirst question\n</USER_REQUEST>\n<ADDITIONAL_METADATA>noise</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-20T10:00:01Z',
      model: 'gemini-test',
      input_tokens: 100,
      cache_read_tokens: 20,
      output_tokens: 30,
      thinking: 'Considering tools',
      tool_calls: [{ name: 'read_file', args: { Path: 'C:\\a.ts' } }],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-20T10:00:02Z',
      content: 'short…',
      truncated_fields: ['content'],
    }),
    JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-20T10:00:03Z',
      model: 'gemini-test',
      input_tokens: 50,
      output_tokens: 15,
      content: 'Final answer',
    }),
    '{partial-unclosed-line',
  ];
  const fullLines = [...compactLines];
  fullLines[2] = JSON.stringify({
    step_index: 2,
    source: 'MODEL',
    type: 'GENERIC',
    status: 'DONE',
    created_at: '2026-12-20T10:00:02Z',
    content: 'FULL UNTRUNCATED FILE CONTENT',
  });
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), compactLines.join('\n'));
  fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), fullLines.join('\n'));

  const dataDirs = { antigravity: desktopDir };
  const conv = await getAntigravitySession(id, { dataDirs, disableSqlite: true, section: 'conversation' });
  assert.equal(conv.transcriptSource, 'jsonl');
  assert.equal(conv.stats.stepLines, 4);
  assert.equal(conv.stats.userPrompts, 1);
  assert.equal(conv.stats.truncatedSteps, 1);
  assert.deepEqual(conv.stats.usage, {
    inputTokens: 150,
    cacheReadTokens: 20,
    outputTokens: 45,
    models: ['gemini-test'],
  });
  // Empty tool-only planner turn skipped when includeToolCalls/includeThinking are false.
  assert.equal(conv.conversation?.total, 2);
  assert.equal(conv.conversation?.items[0].text, 'First question');
  assert.equal(conv.conversation?.items[1].text, 'Final answer');
  assert.ok(conv.warnings.some((w) => w.includes('malformed')));

  const withTools = await getAntigravitySession(id, {
    dataDirs, disableSqlite: true, section: 'conversation',
    includeThinking: true, includeToolCalls: true, offset: 1, limit: 1,
  });
  assert.equal(withTools.conversation?.total, 3);
  assert.equal(withTools.conversation?.items[0].thinking, 'Considering tools');
  assert.equal(withTools.conversation?.items[0].toolCalls?.[0].name, 'read_file');
  assert.equal(withTools.conversation?.hasMore, true);

  const fullSteps = await getAntigravitySession(id, {
    dataDirs, disableSqlite: true, section: 'steps', full: true, offset: 2, limit: 1,
  });
  assert.equal(fullSteps.transcriptSource, 'jsonl-full');
  assert.equal(fullSteps.steps?.items[0].content, 'FULL UNTRUNCATED FILE CONTENT');

  fs.rmSync(tmp, { recursive: true, force: true });
});
