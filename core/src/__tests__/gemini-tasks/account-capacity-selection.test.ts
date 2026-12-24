import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGeminiAccounts, selectBestAccountForTask } from '../../gemini-tasks/capacity';
import type { GeminiTaskDoc } from '../../gemini-tasks/model';

test('capacity selector picks highest headroom account, enforces caps, and respects explicit pins', () => {
  const runningTask = {
    name: 'gt_run1',
    removed: false,
    status: 'running',
    assignment: {
      runtime: 'gemini-task',
      account: 'acc-busy',
      claimedAt: 1,
      dispatchedBy: 'scheduler',
      ownerTokenHash: 'a'.repeat(64),
    },
  } as unknown as GeminiTaskDoc;

  const accounts = [
    {
      profile: 'acc-busy',
      loggedIn: true,
      cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 10 }, weekly: { percentUsed: 10 } } } },
    },
    {
      profile: 'acc-limited',
      loggedIn: true,
      cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 90 }, weekly: { percentUsed: 20 } } } },
    },
    {
      profile: 'acc-mid',
      loggedIn: true,
      cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 50 }, weekly: { percentUsed: 40 } } } },
    },
    {
      profile: 'acc-best',
      loggedIn: true,
      cachedUsage: { data: { usageLimits: { fiveHourly: { percentUsed: 15 }, weekly: { percentUsed: 25 } } } },
    },
  ];

  const cands = evaluateGeminiAccounts(accounts, [runningTask]);
  const pick = selectBestAccountForTask({ preferredAccount: '', targetNode: '' }, cands);
  assert.equal(pick.ok, true);
  if (pick.ok) {
    assert.equal(pick.account.profile, 'acc-best');
    assert.equal(pick.account.headroomPct, 75);
  }

  // Explicit pin to rate-limited account fails closed instead of silently switching accounts
  const pinned = selectBestAccountForTask({ preferredAccount: 'acc-limited', targetNode: '' }, cands);
  assert.equal(pinned.ok, false);
  if (!pinned.ok) {
    assert.match(pinned.reason, /5h-limit/);
  }
});
