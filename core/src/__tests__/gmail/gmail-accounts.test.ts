import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-accounts-test-'));
process.env.LM_ASSIST_GMAIL_DIR = tmpDir;

import {
  EXTRA_GMAIL_CDP_PORT_START,
  listGmailAccounts,
  recordGmailAccountStatusByPort,
  removeGmailAccount,
  resolveGmailAccount,
  setDefaultGmailAccount,
  setGmailAccountEnabled,
  upsertGmailAccount,
} from '../../gmail/accounts';
import { DEFAULT_LOGIN_PORT, resolveCdpBase, withGmailAccount } from '../../gmail/config';

test('Gmail accounts allocate 9224 for primary and 9240+ for extra accounts, defaulting to enabled=false', () => {
  const primary = upsertGmailAccount({ profile: 'gmail', email: 'primary@example.com' });
  assert.equal(primary.port, DEFAULT_LOGIN_PORT);
  assert.equal(primary.enabled, false);

  const work = upsertGmailAccount({ profile: 'work', email: 'work@example.com', label: 'Work' });
  assert.equal(work.port, EXTRA_GMAIL_CDP_PORT_START);
  assert.equal(work.enabled, false);

  const personal = upsertGmailAccount({ profile: 'personal', email: 'me@example.com' });
  assert.equal(personal.port, EXTRA_GMAIL_CDP_PORT_START + 1);
  assert.equal(personal.enabled, false);

  const listed = listGmailAccounts();
  assert.equal(listed.defaultProfile, 'gmail');
  assert.equal(listed.accounts.length, 3);
  assert.equal(listed.accounts.every((a) => a.enabled === false), true);

  // Enable only work and make it default
  const toggled = setGmailAccountEnabled('work@example.com', true);
  assert.equal(toggled?.enabled, true);
  const def = setDefaultGmailAccount('Work');
  assert.equal(def?.profile, 'work');

  const resolved = resolveGmailAccount({});
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.profile, 'work');
    assert.equal(resolved.port, EXTRA_GMAIL_CDP_PORT_START);
    assert.equal(resolved.enabled, true);
  }

  const resolvedDisabled = resolveGmailAccount({ account: 'personal' });
  assert.equal(resolvedDisabled.ok, true);
  if (resolvedDisabled.ok) {
    assert.equal(resolvedDisabled.enabled, false);
  }

  const unknown = resolveGmailAccount({ account: 'nonexistent' });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.code, 'ACCOUNT_NOT_FOUND');
  }

  const rawUnregisteredPort = resolveGmailAccount({ port: 9299 });
  assert.equal(rawUnregisteredPort.ok, true);
  if (rawUnregisteredPort.ok) {
    assert.equal(rawUnregisteredPort.enabled, false);
  }
});

test('Identity change on a Gmail profile clears stale sendAs aliases automatically', () => {
  const rec = upsertGmailAccount({
    profile: 'bindcheck',
    email: 'old@example.com',
    enabled: true,
    sendAs: [{ email: 'alias@old.example.com', name: 'Old', isDefault: true, alias: true }],
    defaultSendAs: 'alias@old.example.com',
    sendAsCheckedAt: 123456,
  });
  assert.equal(rec.sendAs?.length, 1);
  assert.equal(rec.defaultSendAs, 'alias@old.example.com');

  // Simulate live Chrome session signed into a different Google account on the same port
  const updated = recordGmailAccountStatusByPort(rec.port, {
    loggedIn: true,
    email: 'new@example.com',
  });
  assert.equal(updated?.email, 'new@example.com');
  assert.equal(updated?.sendAs, undefined);
  assert.equal(updated?.defaultSendAs, undefined);
  assert.equal(updated?.sendAsCheckedAt, undefined);
});

test('withGmailAccount routes resolveCdpBase() to the active account port', async () => {
  const baseA = await withGmailAccount({ port: 9241, profile: 'work' }, async () => resolveCdpBase());
  const baseB = await withGmailAccount({ port: 9242, profile: 'personal' }, async () => resolveCdpBase());
  assert.equal(baseA, 'http://localhost:9241');
  assert.equal(baseB, 'http://localhost:9242');
});

test('removeGmailAccount prevents disk resurrection and supports deleteProfileDir + re-add', () => {
  const dirKeep = path.join(tmpDir, 'login-profile', 'gm_keep');
  const dirDel = path.join(tmpDir, 'login-profile', 'gm_del');
  fs.mkdirSync(dirKeep, { recursive: true });
  fs.mkdirSync(dirDel, { recursive: true });

  upsertGmailAccount({ profile: 'gm_keep', email: 'keep@example.com' });
  upsertGmailAccount({ profile: 'gm_del', email: 'del@example.com' });

  const r1 = removeGmailAccount('gm_keep', { deleteProfileDir: false });
  assert.equal(r1?.profile, 'gm_keep');
  assert.equal(r1?.profileDirDeleted, false);
  assert.equal(fs.existsSync(dirKeep), true);
  assert.equal(listGmailAccounts().accounts.some((a) => a.profile === 'gm_keep'), false);

  // Re-adding works cleanly
  upsertGmailAccount({ profile: 'gm_keep', email: 'keep@example.com' });
  assert.equal(listGmailAccounts().accounts.some((a) => a.profile === 'gm_keep'), true);

  // Delete directory on disk
  const r2 = removeGmailAccount('gm_del', { deleteProfileDir: true });
  assert.equal(r2?.profile, 'gm_del');
  assert.equal(r2?.profileDirDeleted, true);
  assert.equal(fs.existsSync(dirDel), false);
  assert.equal(listGmailAccounts().accounts.some((a) => a.profile === 'gm_del'), false);
});
