import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  upsertGeminiAccount,
  listGeminiAccounts,
  setGeminiPurposeDefault,
  getGeminiPurposeDefault,
  resolveGeminiAccountPort,
  removeGeminiAccount,
} from '../utils/gemini-web-accounts';
import { geminiTurnsToChatMessages } from '../utils/gemini-web-cdp';

let tmpDir: string;
let prevEnv: string | undefined;

beforeEach(() => {
  prevEnv = process.env.LM_ASSIST_GEMINI_WEB_DIR;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-acct-test-'));
  process.env.LM_ASSIST_GEMINI_WEB_DIR = tmpDir;
});

afterEach(() => {
  if (prevEnv === undefined) delete process.env.LM_ASSIST_GEMINI_WEB_DIR;
  else process.env.LM_ASSIST_GEMINI_WEB_DIR = prevEnv;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('purposeDefaults bind, resolve with precedence, and clean up on account removal', () => {
  upsertGeminiAccount({ profile: 'alice', port: 9225, email: 'alice@example.com', makeDefault: true });
  upsertGeminiAccount({ profile: 'trader', port: 9226, email: 'trader@example.com' });

  // Before binding, purpose falls back to defaultProfile
  const before = resolveGeminiAccountPort({ purpose: 'trade-chat' });
  assert.ok(before.ok);
  assert.strictEqual(before.profile, 'alice');
  assert.strictEqual(before.port, 9225);

  // Bind trade-chat -> trader
  const bound = setGeminiPurposeDefault('trade-chat', 'trader@example.com');
  assert.ok(bound.ok);
  assert.strictEqual(bound.profile, 'trader');
  assert.strictEqual(getGeminiPurposeDefault('trade-chat'), 'trader');

  // Resolution precedence: explicit port > explicit account > purpose > defaultProfile
  const byPurpose = resolveGeminiAccountPort({ purpose: 'trade-chat' });
  assert.ok(byPurpose.ok);
  assert.strictEqual(byPurpose.profile, 'trader');
  assert.strictEqual(byPurpose.port, 9226);

  const byAccount = resolveGeminiAccountPort({ account: 'alice', purpose: 'trade-chat' });
  assert.ok(byAccount.ok);
  assert.strictEqual(byAccount.profile, 'alice');
  assert.strictEqual(byAccount.port, 9225);

  const byPort = resolveGeminiAccountPort({ port: 9299, account: 'alice', purpose: 'trade-chat' });
  assert.ok(byPort.ok);
  assert.strictEqual(byPort.port, 9299);

  // listGeminiAccounts exposes purposeDefaults & per-account purposes
  const listed = listGeminiAccounts();
  assert.deepStrictEqual(listed.purposeDefaults, { 'trade-chat': 'trader' });
  const traderRec = listed.accounts.find((a) => a.profile === 'trader');
  assert.deepStrictEqual(traderRec?.purposes, ['trade-chat']);

  // Removing trader cleans up purposeDefaults
  removeGeminiAccount('trader');
  assert.strictEqual(getGeminiPurposeDefault('trade-chat'), null);

  // Invalid purpose rejected
  const bad = setGeminiPurposeDefault('bad purpose!', 'alice');
  assert.strictEqual(bad.ok, false);
});

test('geminiTurnsToChatMessages reverses newest-first turns into chronological messages', () => {
  const turns = [
    { responseId: 'r_222', prompt: 'Second question', text: 'Second answer' },
    { responseId: 'r_111', prompt: 'First question', text: 'First answer' },
  ];
  const msgs = geminiTurnsToChatMessages(turns);
  assert.deepStrictEqual(msgs, [
    { uuid: 'r_111:human', sender: 'human', text: 'First question' },
    { uuid: 'r_111:assistant', sender: 'assistant', text: 'First answer', responseId: 'r_111' },
    { uuid: 'r_222:human', sender: 'human', text: 'Second question' },
    { uuid: 'r_222:assistant', sender: 'assistant', text: 'Second answer', responseId: 'r_222' },
  ]);
});
