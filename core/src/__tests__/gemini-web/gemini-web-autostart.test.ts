import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-web-autostart-'));
process.env.LM_ASSIST_GEMINI_WEB_DIR = tmpDir;

import {
  listGeminiAccounts,
  setGeminiAccountAutoOpen,
  upsertGeminiAccount,
} from '../../utils/gemini-web-accounts';
import {
  GeminiWebAutoStartDaemon,
  isGeminiAutoOpenDisabledByEnv,
} from '../../utils/gemini-web-autostart';

test('GeminiWebAutoStartDaemon opens closed accounts, skips already-running / opted-out / missing-dir, and triggers onOpened', async () => {
  // Create profile dirs for 3 accounts; leave 4th missing on disk
  for (const p of ['acc1', 'acc2', 'acc3']) {
    fs.mkdirSync(path.join(tmpDir, 'login-profile', p), { recursive: true });
  }
  upsertGeminiAccount({ profile: 'acc1', port: 9225, email: 'acc1@example.com' });
  upsertGeminiAccount({ profile: 'acc2', port: 9226, email: 'acc2@example.com' });
  upsertGeminiAccount({ profile: 'acc3', port: 9227, email: 'acc3@example.com' });
  upsertGeminiAccount({ profile: 'acc4', port: 9228, email: 'acc4@example.com' });

  // Opt acc3 out of auto-open
  const updated = setGeminiAccountAutoOpen('acc3@example.com', false);
  assert.equal(updated?.autoOpen, false);
  const listed = listGeminiAccounts().accounts;
  assert.equal(listed.find((a) => a.profile === 'acc1')?.autoOpen, true);
  assert.equal(listed.find((a) => a.profile === 'acc3')?.autoOpen, false);

  const launched: Array<{ profile: string; port: number }> = [];
  const sleeps: number[] = [];
  let onOpenedCalls = 0;

  const daemon = new GeminiWebAutoStartDaemon({
    initialDelayMs: 0,
    staggerMs: 123,
    deps: {
      isPortReachable: async (port) => port === 9225, // acc1 already running
      login: async ({ profile, port }) => {
        launched.push({ profile, port });
        return {
          ok: true,
          pid: 1000 + port,
          port,
          cdpUrl: `http://127.0.0.1:${port}`,
          profileDir: path.join(tmpDir, 'login-profile', profile),
          loggedIn: true,
          email: `${profile}@example.com`,
          policyName: null,
          modelCount: 3,
          pageUrl: 'https://gemini.google.com/app',
          note: 'ok',
        };
      },
      onOpened: () => {
        onOpenedCalls += 1;
      },
      hasDisplay: () => true,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
  });

  const summary = await daemon.runOnce();
  assert.equal(summary.accountsChecked, 4);
  assert.equal(summary.alreadyRunning, 1);
  assert.equal(summary.opened, 1);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.failed, 0);
  assert.deepEqual(launched, [{ profile: 'acc2', port: 9226 }]);
  assert.equal(onOpenedCalls, 1);
  assert.deepEqual(sleeps, []); // only 1 launched, so no inter-launch stagger wait needed

  assert.equal(summary.results.find((r) => r.profile === 'acc1')?.status, 'already-running');
  assert.equal(summary.results.find((r) => r.profile === 'acc2')?.status, 'opened');
  assert.equal(summary.results.find((r) => r.profile === 'acc3')?.reason, 'disabled');
  assert.equal(summary.results.find((r) => r.profile === 'acc4')?.reason, 'missing_profile_dir');
});

test('GeminiWebAutoStartDaemon staggers multiple launches and respects env disable flag', async () => {
  const prevEnv = process.env.LM_ASSIST_GEMINI_AUTO_OPEN;
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    process.env.LM_ASSIST_GEMINI_AUTO_OPEN = '0';
    assert.equal(isGeminiAutoOpenDisabledByEnv(), true);

    process.env.LM_ASSIST_GEMINI_AUTO_OPEN = '1';
    assert.equal(isGeminiAutoOpenDisabledByEnv(), false);
  } finally {
    if (prevEnv === undefined) delete process.env.LM_ASSIST_GEMINI_AUTO_OPEN;
    else process.env.LM_ASSIST_GEMINI_AUTO_OPEN = prevEnv;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }

  const sleeps: number[] = [];
  const daemon = new GeminiWebAutoStartDaemon({
    staggerMs: 500,
    deps: {
      listAccounts: () => ({
        defaultProfile: 'a',
        purposeDefaults: {},
        accounts: [
          { profile: 'a', port: 9225, email: null, label: null, profileDir: '/a', lastCheckedAt: null, lastLoggedIn: true, autoOpen: true, createdAt: '', isDefault: true, purposes: [], existsOnDisk: true },
          { profile: 'b', port: 9226, email: null, label: null, profileDir: '/b', lastCheckedAt: null, lastLoggedIn: true, autoOpen: true, createdAt: '', isDefault: false, purposes: [], existsOnDisk: true },
        ],
      }),
      isPortReachable: async () => false,
      login: async ({ profile, port }) => ({
        ok: true,
        pid: port,
        port,
        cdpUrl: `http://127.0.0.1:${port}`,
        profileDir: `/${profile}`,
        loggedIn: true,
        email: null,
        policyName: null,
        modelCount: 0,
        pageUrl: 'https://gemini.google.com/app',
        note: 'ok',
      }),
      onOpened: () => {},
      hasDisplay: () => true,
      sleep: async (ms) => { sleeps.push(ms); },
    },
  });

  const summary = await daemon.runOnce();
  assert.equal(summary.opened, 2);
  assert.deepEqual(sleeps, [500]);
});
