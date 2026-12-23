import { test, beforeEach, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  getGeminiAntigravityCacheDir,
  getCachedEntry,
  setCachedEntry,
  listCachedAccountKeys,
  resolveAccountCacheKey,
  updateCachedGeminiConversationTitle,
  removeCachedGeminiConversation,
  readCachedBootstrapSnapshots,
} from '../utils/gemini-antigravity-cache';
import { upsertGeminiAccount } from '../utils/gemini-web-accounts';
import { geminiWebCdpAction } from '../utils/gemini-web-cdp';
import { antigravityWebAction } from '../antigravity/antigravity-web-cdp';
import { GeminiAntigravitySyncDaemon } from '../utils/gemini-antigravity-sync';
import { buildGeminiBootstrapPage, formatCachedWebSnapshotBlock } from '../mcp-server/tools/gemini-guide';

let tmpCacheDir = '';
let tmpGeminiDir = '';
const origCacheEnv = process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR;
const origGeminiEnv = process.env.LM_ASSIST_GEMINI_WEB_DIR;

beforeEach(() => {
  tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-ga-cache-'));
  tmpGeminiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-gw-acct-'));
  process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR = tmpCacheDir;
  process.env.LM_ASSIST_GEMINI_WEB_DIR = tmpGeminiDir;
});

afterEach(() => {
  if (origCacheEnv === undefined) delete process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR;
  else process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR = origCacheEnv;
  if (origGeminiEnv === undefined) delete process.env.LM_ASSIST_GEMINI_WEB_DIR;
  else process.env.LM_ASSIST_GEMINI_WEB_DIR = origGeminiEnv;
  try { fs.rmSync(tmpCacheDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(tmpGeminiDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('cache directory is independent from claudeai-cache', () => {
  delete process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR;
  const defDir = getGeminiAntigravityCacheDir();
  assert.match(defDir, /gemini-antigravity-cache$/);
  assert.doesNotMatch(defDir, /claudeai-cache/);
  process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR = tmpCacheDir;
  assert.equal(getGeminiAntigravityCacheDir(), tmpCacheDir);
});

test('per-account cache stores lastUpdated and keeps accounts isolated', () => {
  const k1 = resolveAccountCacheKey({ profile: 'work', email: 'work@example.com', port: 9225 });
  const k2 = resolveAccountCacheKey({ profile: 'personal', email: 'me@example.com', port: 9226 });

  const e1 = setCachedEntry('antigravity', k1, 'rate-limits', { planName: 'Pro', summary: { totalModels: 5, rateLimitedModels: 0 } }, {
    profile: 'work',
    email: 'work@example.com',
    port: 9225,
  });
  const e2 = setCachedEntry('antigravity', k2, 'rate-limits', { planName: 'Ultra', summary: { totalModels: 5, rateLimitedModels: 1 } }, {
    profile: 'personal',
    email: 'me@example.com',
    port: 9226,
  });

  assert.ok(Date.parse(e1.lastUpdated) > 0);
  assert.ok(Date.parse(e2.lastUpdated) > 0);
  assert.deepEqual(listCachedAccountKeys('antigravity'), ['personal', 'work']);

  const r1 = getCachedEntry<{ planName: string }>('antigravity', k1, 'rate-limits');
  const r2 = getCachedEntry<{ planName: string }>('antigravity', k2, 'rate-limits');
  assert.equal(r1?.data.planName, 'Pro');
  assert.equal(r2?.data.planName, 'Ultra');
});

test('Gemini conversation cache updates title on rename and removes on delete', () => {
  const key = 'work';
  setCachedEntry('gemini', key, 'conversations', {
    ok: true,
    conversations: [
      { id: 'c_abc123', title: 'Old Title' },
      { id: 'c_def456', title: 'Keep Me' },
    ],
  }, { profile: 'work' });
  setCachedEntry('gemini', key, 'conversation', {
    ok: true,
    conversationId: 'c_abc123',
    title: 'Old Title',
    turns: [{ prompt: 'hi', response: 'hello' }],
  }, { profile: 'work', itemId: 'c_abc123' });

  updateCachedGeminiConversationTitle(key, 'c_abc123', 'New Title');
  const listAfterRename = getCachedEntry<{ conversations: Array<{ id: string; title: string }> }>('gemini', key, 'conversations');
  assert.equal(listAfterRename?.data.conversations[0].title, 'New Title');
  const itemAfterRename = getCachedEntry<{ title: string }>('gemini', key, 'conversation', 'c_abc123');
  assert.equal(itemAfterRename?.data.title, 'New Title');

  removeCachedGeminiConversation(key, 'c_abc123');
  const listAfterDelete = getCachedEntry<{ conversations: Array<{ id: string; title: string }> }>('gemini', key, 'conversations');
  assert.equal(listAfterDelete?.data.conversations.length, 1);
  assert.equal(listAfterDelete?.data.conversations[0].id, 'c_def456');
  assert.equal(getCachedEntry('gemini', key, 'conversation', 'c_abc123'), null);
});

test('geminiWebCdpAction falls back to cache when CDP is unreachable and supports cacheOnly', async () => {
  upsertGeminiAccount({ profile: 'acct1', port: 19991, email: 'a1@example.com', makeDefault: true });
  setCachedEntry('gemini', 'acct1', 'conversations', {
    ok: true,
    conversations: [
      { id: 'c_11111111', title: 'Chat One' },
      { id: 'c_22222222', title: 'Chat Two' },
    ],
  }, { profile: 'acct1', email: 'a1@example.com', port: 19991 });
  setCachedEntry('gemini', 'acct1', 'usage', {
    ok: true,
    usageLimits: { remaining: 80 },
  }, { profile: 'acct1', email: 'a1@example.com', port: 19991 });

  // Instant cacheOnly read (no live fetch)
  const cachedOnly = await geminiWebCdpAction('conversations', { account: 'acct1', limit: 1, cacheOnly: true });
  assert.equal(cachedOnly.ok, true);
  if (cachedOnly.ok) {
    const d = cachedOnly.data as { conversations: unknown[]; fromCache: boolean; stale: boolean; lastUpdated: string };
    assert.equal(d.fromCache, true);
    assert.equal(d.stale, false);
    assert.equal(d.conversations.length, 1);
    assert.ok(Date.parse(d.lastUpdated) > 0);
  }

  // Live call against unreachable port falls back to stale cache with liveError
  const fallback = await geminiWebCdpAction('usage', { account: 'acct1' });
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    const d = fallback.data as { usageLimits: { remaining: number }; fromCache: boolean; stale: boolean; lastUpdated: string; liveError: { code: string } };
    assert.equal(d.usageLimits.remaining, 80);
    assert.equal(d.fromCache, true);
    assert.equal(d.stale, true);
    assert.ok(Date.parse(d.lastUpdated) > 0);
    assert.ok(d.liveError?.code);
  }

  // cacheOnly miss returns CACHE_MISS
  const miss = await geminiWebCdpAction('models', { account: 'acct1', cacheOnly: true });
  assert.equal(miss.ok, false);
  if (!miss.ok) assert.equal(miss.code, 'CACHE_MISS');
});

test('antigravityWebAction falls back to per-account cache for rate-limits (single + all) and sessions', async () => {
  upsertGeminiAccount({ profile: 'acctA', port: 19992, email: 'a@example.com', makeDefault: true });
  upsertGeminiAccount({ profile: 'acctB', port: 19993, email: 'b@example.com' });

  setCachedEntry('antigravity', 'acctA', 'rate-limits', {
    profile: 'acctA',
    email: 'a@example.com',
    port: 19992,
    planName: 'Pro',
    summary: { totalModels: 4, rateLimitedModels: 0 },
    quotaGroups: [{ label: '5-hour', remainingPercent: 90 }],
    models: [],
  }, { profile: 'acctA', email: 'a@example.com', port: 19992 });

  setCachedEntry('antigravity', 'acctB', 'rate-limits', {
    profile: 'acctB',
    email: 'b@example.com',
    port: 19993,
    planName: 'Ultra',
    summary: { totalModels: 4, rateLimitedModels: 1 },
    quotaGroups: [{ label: '5-hour', remainingPercent: 0 }],
    models: [],
  }, { profile: 'acctB', email: 'b@example.com', port: 19993 });

  setCachedEntry('antigravity', 'acctA', 'sessions', {
    profile: 'acctA',
    email: 'a@example.com',
    port: 19992,
    machines: [],
    total: 2,
    sessions: [
      { title: 'Fix cache', project: 'lm-assist', machine: 'win-box', source: 'remote' },
      { title: 'Deploy site', project: 'web-app', machine: 'cloud', source: 'cloud' },
    ],
  }, { profile: 'acctA', email: 'a@example.com', port: 19992 });

  // Multi-account rate-limits fallback (ports unreachable -> both served from cache)
  const allRl = await antigravityWebAction('rate-limits', { all: true });
  assert.equal(allRl.ok, true);
  if (allRl.ok) {
    const d = allRl.data as {
      totals: { totalAccounts: number; cachedAccounts: number; healthyAccounts: number; rateLimitedAccounts: number };
      accounts: Array<{ profile: string; ok: boolean; fromCache: boolean; stale: boolean; lastUpdated: string }>;
    };
    assert.equal(d.totals.totalAccounts, 2);
    assert.equal(d.totals.cachedAccounts, 2);
    assert.equal(d.totals.healthyAccounts, 1);
    assert.equal(d.totals.rateLimitedAccounts, 1);
    assert.ok(d.accounts.every((a) => a.ok && a.fromCache && a.stale && Boolean(a.lastUpdated)));
  }

  // Sessions cacheOnly with project filter
  const sess = await antigravityWebAction('sessions', { account: 'acctA', project: 'lm-assist', cacheOnly: true });
  assert.equal(sess.ok, true);
  if (sess.ok) {
    const d = sess.data as { total: number; sessions: Array<{ title: string }>; fromCache: boolean; stale: boolean; lastUpdated: string };
    assert.equal(d.fromCache, true);
    assert.equal(d.stale, false);
    assert.equal(d.total, 1);
    assert.equal(d.sessions[0].title, 'Fix cache');
    assert.ok(Date.parse(d.lastUpdated) > 0);
  }
});

test('GeminiAntigravitySyncDaemon only syncs connected accounts with open tabs', async () => {
  const calls: string[] = [];
  const daemon = new GeminiAntigravitySyncDaemon({
    deps: {
      listAccounts: () => ({
        defaultProfile: 'a1',
        purposeDefaults: {},
        accounts: [
          { profile: 'a1', port: 9225, email: 'a1@example.com', label: null, profileDir: '', lastCheckedAt: null, lastLoggedIn: true, createdAt: '', isDefault: true, purposes: [], existsOnDisk: true },
          { profile: 'a2', port: 9226, email: 'a2@example.com', label: null, profileDir: '', lastCheckedAt: null, lastLoggedIn: true, createdAt: '', isDefault: false, purposes: [], existsOnDisk: true },
        ],
      }),
      listTargets: async (port) => {
        if (port === 9226) throw new Error('ECONNREFUSED');
        return [
          { id: 't1', type: 'page', title: 'Gemini', url: 'https://gemini.google.com/app', webSocketDebuggerUrl: '' },
          { id: 't2', type: 'page', title: 'Antigravity', url: 'https://antigravity.google.com/remote', webSocketDebuggerUrl: '' },
        ];
      },
      geminiAction: async (action, params) => {
        calls.push(`gemini:${action}:${params.account}`);
        return { ok: true };
      },
      antigravityAction: async (action, params) => {
        calls.push(`ag:${action}:${params.account}:openIfMissing=${params.openIfMissing}`);
        return { ok: true };
      },
    },
  });

  const summary = await daemon.syncOnce();
  assert.equal(summary.accountsChecked, 2);
  assert.equal(summary.accountsConnected, 1);
  assert.deepEqual(calls, [
    'gemini:conversations:a1',
    'gemini:usage:a1',
    'ag:rate-limits:a1:openIfMissing=false',
    'ag:sessions:a1:openIfMissing=false',
  ]);
});

test('bootstrap reads cached snapshot instantly without live CDP calls', () => {
  // Empty cache -> empty block
  assert.equal(formatCachedWebSnapshotBlock(readCachedBootstrapSnapshots(3)), '');

  setCachedEntry('antigravity', 'acctA', 'rate-limits', {
    planName: 'Pro',
    summary: { totalModels: 5, rateLimitedModels: 0 },
    quotaGroups: [],
  }, { profile: 'acctA', email: 'a@example.com', port: 9225 });
  setCachedEntry('gemini', 'acctA', 'conversations', {
    conversations: [{ id: 'c_1', title: 'Cached Gemini Chat' }],
  }, { profile: 'acctA', email: 'a@example.com', port: 9225 });

  const snapshots = readCachedBootstrapSnapshots(3);
  assert.equal(snapshots.length, 1);
  const block = formatCachedWebSnapshotBlock(snapshots);
  assert.match(block, /Cached Gemini & Antigravity Web snapshot/);
  assert.match(block, /a@example\.com/);
  assert.match(block, /5\/5 models available/);
  assert.match(block, /Cached Gemini Chat/);

  const page1 = buildGeminiBootstrapPage(1, { cachedWebSnapshot: block });
  assert.match(page1, /Cached Gemini Chat/);
});

test('GeminiAntigravitySyncDaemon skips active server API calls when browser DOM has no recent update', async () => {
  const calls: string[] = [];
  let geminiFp = 'url=https://gemini.google.com/app|top=Chat 1|msg=2';
  let agFp = 'url=https://antigravity.google.com/remote|h=Session A|len=420';

  const daemon = new GeminiAntigravitySyncDaemon({
    maxIdleRefreshMs: 30 * 60_000,
    rateLimitsTtlMs: 15 * 60_000,
    deps: {
      listAccounts: () => ({
        defaultProfile: 'a1',
        purposeDefaults: {},
        accounts: [
          { profile: 'a1', port: 9225, email: 'a1@example.com', label: null, profileDir: '', lastCheckedAt: null, lastLoggedIn: true, createdAt: '', isDefault: true, purposes: [], existsOnDisk: true },
        ],
      }),
      listTargets: async () => [
        { id: 't1', type: 'page', title: 'Gemini', url: 'https://gemini.google.com/app', webSocketDebuggerUrl: '' },
        { id: 't2', type: 'page', title: 'Antigravity', url: 'https://antigravity.google.com/remote', webSocketDebuggerUrl: '' },
      ],
      probeGeminiDom: async () => geminiFp,
      probeAntigravityDom: async () => agFp,
      geminiAction: async (action, params) => {
        calls.push(`gemini:${action}:${params.account}`);
        setCachedEntry('gemini', 'a1', action === 'conversations' ? 'conversations' : 'usage', { ok: true }, { profile: 'a1', port: 9225 });
        return { ok: true };
      },
      antigravityAction: async (action, params) => {
        calls.push(`ag:${action}:${params.account}`);
        setCachedEntry('antigravity', 'a1', action === 'rate-limits' ? 'rate-limits' : 'sessions', { ok: true }, { profile: 'a1', port: 9225 });
        return { ok: true };
      },
    },
  });

  // Pass 1: empty cache -> fetches all 4 resources
  await daemon.syncOnce();
  assert.deepEqual(calls, [
    'gemini:conversations:a1',
    'gemini:usage:a1',
    'ag:rate-limits:a1',
    'ag:sessions:a1',
  ]);

  // Pass 2: unchanged browser DOM + fresh cache -> ZERO active server API calls
  calls.length = 0;
  const s2 = await daemon.syncOnce();
  assert.deepEqual(calls, []);
  assert.equal(s2.results[0].geminiSkipped, 'no-browser-change');
  assert.equal(s2.results[0].antigravityRateLimitsSkipped, 'no-browser-change');
  assert.equal(s2.results[0].antigravitySessionsSkipped, 'no-browser-change');

  // Pass 3: only Gemini DOM changes -> only Gemini refreshes; Antigravity still skipped
  geminiFp = 'url=https://gemini.google.com/app|top=Chat 2|msg=3';
  const s3 = await daemon.syncOnce();
  assert.deepEqual(calls, ['gemini:conversations:a1', 'gemini:usage:a1']);
  assert.equal(s3.results[0].geminiSkipped, undefined);
  assert.equal(s3.results[0].antigravitySessionsSkipped, 'no-browser-change');

  // Pass 4: force:true bypasses passive skip and refreshes everything
  calls.length = 0;
  await daemon.syncOnce({ force: true });
  assert.deepEqual(calls, [
    'gemini:conversations:a1',
    'gemini:usage:a1',
    'ag:rate-limits:a1',
    'ag:sessions:a1',
  ]);
});
