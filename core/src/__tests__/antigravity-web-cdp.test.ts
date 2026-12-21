import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAntigravityInstances,
  parseAntigravityModels,
  parseAntigravityUserProfile,
  summarizeRateLimits,
  parseAntigravityConvHref,
} from '../antigravity/antigravity-web-cdp';

test('parseAntigravityInstances extracts online/offline status, version, and lastSeenAt', () => {
  const raw = [
    [
      ['linux-117', ['linux-117', 'cli-1.5.32-v2', null, 1], 1, [1797880000, 0]],
      ['desktop-gdklatg-noble-ray', ['desktop-gdklatg-noble-ray', '2.42.0-v2', null, 1], 2, [1797800000, 0]],
      ['unknown-node', ['unknown-node', null], 0, null],
    ],
    10,
  ];
  const parsed = parseAntigravityInstances(raw);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    id: 'linux-117',
    name: 'linux-117',
    version: 'cli-1.5.32-v2',
    online: true,
    status: 'online',
    lastSeenAt: new Date(1797880000 * 1000).toISOString(),
  });
  assert.equal(parsed[1].online, false);
  assert.equal(parsed[1].status, 'offline');
  assert.equal(parsed[2].status, 'unknown');
  assert.equal(parsed[2].lastSeenAt, null);
  assert.deepEqual(parseAntigravityInstances(null), []);
});

test('parseAntigravityModels and summarizeRateLimits compute per-model quota and aggregate health', () => {
  const raw = [
    [
      [101, 'Gemini 2.5 Pro', null, 1, [0.85, [1797900000]], 'gemini-2.5-pro', 'Pro', 'Reasoning model'],
      [102, 'Claude Sonnet 4', null, 0, [0, [1797890000]], 'claude-sonnet-4', null, 'Coding model'],
      [103, 'Gemini 2.5 Flash', null, 0, [1, [1797950000]], 'gemini-2.5-flash', 'Fast', 'Quick model'],
    ],
    null,
    [],
  ];
  const models = parseAntigravityModels(raw);
  assert.equal(models.length, 3);
  assert.equal(models[0].isDefault, true);
  assert.equal(models[0].remainingPercent, 85);
  assert.equal(models[0].rateLimited, false);
  assert.equal(models[1].remainingPercent, 0);
  assert.equal(models[1].rateLimited, true);
  assert.equal(models[2].remainingPercent, 100);

  const summary = summarizeRateLimits(models);
  assert.equal(summary.totalModels, 3);
  assert.equal(summary.availableModels, 2);
  assert.equal(summary.rateLimitedModels, 1);
  assert.equal(summary.lowestRemainingPercent, 0);
  assert.equal(summary.earliestResetAt, new Date(1797890000 * 1000).toISOString());
});

test('parseAntigravityUserProfile parses email and plan tier', () => {
  const raw = ['alice@gmail.com', ['g1-pro-tier', 'Google AI Pro', 'Upgrade to Ultra', 'https://one.google.com']];
  const profile = parseAntigravityUserProfile(raw);
  assert.deepEqual(profile, {
    email: 'alice@gmail.com',
    planId: 'g1-pro-tier',
    planName: 'Google AI Pro',
    upgradeText: 'Upgrade to Ultra',
    upgradeUrl: 'https://one.google.com',
  });
  assert.deepEqual(parseAntigravityUserProfile(null), {
    email: null,
    planId: null,
    planName: null,
    upgradeText: null,
    upgradeUrl: null,
  });
});

test('parseAntigravityConvHref parses remote-control and cloud URLs', () => {
  assert.deepEqual(parseAntigravityConvHref('/remote/c/rc~linux-117~abc-123'), {
    source: 'remote-control',
    instanceId: 'linux-117',
    convId: 'abc-123',
    href: '/remote/c/rc~linux-117~abc-123',
  });
  assert.deepEqual(parseAntigravityConvHref('https://antigravity.google.com/remote/c/rc~win-1~xyz-9'), {
    source: 'remote-control',
    instanceId: 'win-1',
    convId: 'xyz-9',
    href: '/remote/c/rc~win-1~xyz-9',
  });
  assert.deepEqual(parseAntigravityConvHref('/remote/c/cloud-conv-42'), {
    source: 'cloud',
    instanceId: null,
    convId: 'cloud-conv-42',
    href: '/remote/c/cloud-conv-42',
  });
  assert.equal(parseAntigravityConvHref(''), null);
});
