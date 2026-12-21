import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-web-accounts-'));
process.env.LM_ASSIST_GEMINI_WEB_DIR = tmpDir;

import {
  listGeminiAccounts,
  removeGeminiAccount,
  resolveGeminiAccountPort,
  setDefaultGeminiAccount,
  upsertGeminiAccount,
} from '../../utils/gemini-web-accounts';

test('multi-account registry allocates ports, discovers login-profile dirs, resolves email/profile, and fails closed', () => {
  // Pre-existing profile dir + ignored Crashpad dir
  fs.mkdirSync(path.join(tmpDir, 'login-profile', 'existingUser'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'login-profile', 'Crashpad'), { recursive: true });

  const discovered = listGeminiAccounts();
  assert.equal(discovered.accounts.length, 1);
  assert.equal(discovered.accounts[0].profile, 'existingUser');
  assert.equal(discovered.accounts[0].port, 9225);

  const a1 = upsertGeminiAccount({ profile: 'alice', email: 'alice@example.com' });
  const a2 = upsertGeminiAccount({ profile: 'bob', email: 'bob@example.com' });
  assert.equal(a1.port, 9225);
  assert.equal(a2.port, 9226);

  const rByEmail = resolveGeminiAccountPort({ account: 'bob@example.com' });
  assert.equal(rByEmail.ok, true);
  if (rByEmail.ok) assert.equal(rByEmail.port, 9226);

  const rUnknown = resolveGeminiAccountPort({ account: 'nobody@example.com' });
  assert.equal(rUnknown.ok, false);
  if (!rUnknown.ok) assert.equal(rUnknown.code, 'ACCOUNT_NOT_FOUND');

  const def = setDefaultGeminiAccount('bob@example.com');
  assert.equal(def?.profile, 'bob');
  const rDefault = resolveGeminiAccountPort({});
  assert.equal(rDefault.ok, true);
  if (rDefault.ok) assert.equal(rDefault.port, 9226);

  const diskDir = path.join(tmpDir, 'login-profile', 'existingUser');
  upsertGeminiAccount({ profile: 'existingUser', port: 9227 });
  const removed = removeGeminiAccount('existingUser');
  assert.equal(removed?.profile, 'existingUser');
  assert.equal(fs.existsSync(diskDir), true, 'removing from registry must not delete Chrome user-data-dir');
});
