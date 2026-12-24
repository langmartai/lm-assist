import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashOwnerToken,
  mintOwnerToken,
  normalizeDepKind,
  normalizeRuntime,
  normalizeTargetRuntime,
  normalizeTaskPriority,
  normalizeTaskStatus,
  sanitizeAssignment,
  verifyOwnerToken,
  parseSummaryResponse,
} from '../../gemini-tasks/model';

test('model validates, coerces enums, hashes owner tokens, strips hashes, and parses summaries', () => {
  assert.equal(normalizeTaskStatus('done'), 'completed');
  assert.equal(normalizeTaskStatus('in-progress'), 'running');
  assert.equal(normalizeTaskStatus('waiting'), 'waiting_for_user');
  assert.equal(normalizeTaskStatus('queued'), 'pending');
  assert.equal(normalizeTaskStatus('spicy-invalid'), null);

  assert.equal(normalizeTaskPriority('medium'), 'med');
  assert.equal(normalizeTaskPriority('urgent'), 'critical');
  assert.equal(normalizeTaskPriority('p1'), 'high');
  assert.equal(normalizeTaskPriority('p3'), 'low');
  assert.equal(normalizeTaskPriority('bogus'), null);

  assert.equal(normalizeRuntime('gemini'), 'gemini-task');
  assert.equal(normalizeRuntime('chat'), 'gemini-chat');
  assert.equal(normalizeRuntime('agy'), 'antigravity-local');
  assert.equal(normalizeTargetRuntime('auto'), 'any');
  assert.equal(normalizeDepKind('requires'), 'depends-on');
  assert.equal(normalizeDepKind('optional'), 'soft-depends-on');

  const tok = mintOwnerToken();
  const hash = hashOwnerToken(tok);
  assert.match(tok, /^gtk_[a-f0-9]{32}$/);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(verifyOwnerToken(tok, hash), true);
  assert.equal(verifyOwnerToken('gtk_' + '0'.repeat(32), hash), false);
  assert.equal(verifyOwnerToken('', hash), false);

  const sanitized = sanitizeAssignment({
    runtime: 'gemini-task',
    account: 'alice',
    claimedAt: 1,
    dispatchedBy: 'scheduler',
    ownerTokenHash: hash,
  });
  assert.equal((sanitized as Record<string, unknown>).ownerTokenHash, undefined);

  const parsed = parseSummaryResponse('```json\n{"inferredStatus":"completed","progressPct":140,"phase":"done","summary":"All tests green","handoff":"Commit abc","blockers":[],"nextSteps":[]}\n```');
  assert.equal(parsed.parsedJson, true);
  assert.equal(parsed.inferredStatus, 'completed');
  assert.equal(parsed.progressPct, 100);
  assert.equal(parsed.handoff, 'Commit abc');

  const fallback = parseSummaryResponse('Working on tests now, almost finished.');
  assert.equal(fallback.parsedJson, false);
  assert.equal(fallback.inferredStatus, null);
  assert.match(fallback.summary, /Working on tests/);
});
