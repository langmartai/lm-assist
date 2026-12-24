import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimGeminiTask, createGeminiTask, reportGeminiTask, type GeminiTasksPort } from '../../gemini-tasks/store';
import { toApiTask, type GeminiTaskDoc } from '../../gemini-tasks/model';

function memPort(): GeminiTasksPort {
  const map = new Map<string, GeminiTaskDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => map.get(name) ?? null,
    list: async () => [...map.values()],
    put: async (d) => { map.set(d.name, d); },
  };
}

test('ownerToken enforces strict write-own-only isolation and is never leaked on reads', async () => {
  const port = memPort();
  const actor = { kind: 'gemini-conversation' as const, id: 'c_a', channel: 'mcp' as const, at: 1 };

  const a = await createGeminiTask({ title: 'Task A', prompt: 'Do A' }, actor, {}, port, () => 'gt_aaaa1111');
  const b = await createGeminiTask({ title: 'Task B', prompt: 'Do B' }, actor, {}, port, () => 'gt_bbbb2222');

  const claimA = await claimGeminiTask(a.doc.name, { runtime: 'gemini-task', account: 'acc1' }, actor, port);
  const claimB = await claimGeminiTask(b.doc.name, { runtime: 'gemini-task', account: 'acc2' }, actor, port);

  // Task A reports to its own record -> allowed
  const okReport = await reportGeminiTask(
    a.doc.name,
    claimA.ownerToken,
    { status: 'running', phase: 'testing', progressPct: 60, summary: 'Unit tests running' },
    actor,
    port,
  );
  assert.equal(okReport.doc.progressPct, 60);
  assert.equal(okReport.doc.lastSummarySource, 'self-report');

  // Task A attempts to report to Task B using Task A's token -> OWNER_MISMATCH
  await assert.rejects(
    () => reportGeminiTask(b.doc.name, claimA.ownerToken, { status: 'completed', summary: 'Spoofed' }, actor, port),
    (err: Error & { code?: string }) => err.code === 'OWNER_MISMATCH',
  );

  // Task B attempts with empty token -> OWNER_MISMATCH
  await assert.rejects(
    () => reportGeminiTask(b.doc.name, '', { summary: 'No token' }, actor, port),
    (err: Error & { code?: string }) => err.code === 'OWNER_MISMATCH',
  );

  // Public API view never leaks claimDigest (in assignment or history)
  const pub = toApiTask(okReport.doc, [okReport.doc, claimB.doc], { includeHistory: true });
  assert.equal(JSON.stringify(pub).includes('claimDigest'), false);
  assert.equal(JSON.stringify(pub).includes('ownerTokenHash'), false);

  // Regression: data-service redactRecord must NOT clobber claimDigest on read
  const { redactRecord } = require('../../data/redaction') as typeof import('../../data/redaction');
  const redacted = redactRecord({ id: okReport.doc.name, version: 0, fields: { ...okReport.doc }, createdAt: '', updatedAt: '' });
  const roundTripped = (redacted.fields as { assignment: { claimDigest: string } }).assignment.claimDigest;
  assert.equal(roundTripped, okReport.doc.assignment!.claimDigest);
});
