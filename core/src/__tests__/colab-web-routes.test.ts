import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

process.env.LM_ASSIST_GEMINI_WEB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'colab-web-routes-'));

import { createColabWebRoutes } from '../routes/core/colab-web.routes';
import { upsertGeminiAccount } from '../utils/gemini-web-accounts';

const routes = createColabWebRoutes({} as never);

function callRoute(method: string, routePath: string, body: unknown = {}, query: Record<string, string> = {}) {
  const match = routes.find((r: { method: string; pattern: RegExp }) => r.method === method && r.pattern.test(routePath));
  assert.ok(match, `No route matched ${method} ${routePath}`);
  return match!.handler(
    { method, path: routePath, params: {}, query, body } as never,
    undefined as never,
  );
}

test('colab-web REST routes enforce account lookup, input validation, and closed CDP port errors', async () => {
  upsertGeminiAccount({ profile: 'alice', port: 59994, email: 'alice@example.com' });

  const accounts = (await callRoute('GET', '/colab-web/accounts', {}, { probe: '0' })) as {
    success: boolean;
    data: { accounts: Array<{ profile: string; port: number }> };
  };
  assert.equal(accounts.success, true);
  assert.equal(accounts.data.accounts[0].profile, 'alice');

  const unknown = (await callRoute('GET', '/colab-web/status', {}, { account: 'nope@example.com' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(unknown.success, false);
  assert.equal(unknown.error?.code, 'ACCOUNT_NOT_FOUND');

  const closed = (await callRoute('GET', '/colab-web/usage', {}, { account: 'alice@example.com' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(closed.success, false);
  assert.equal(closed.error?.code, 'DEBUG_PORT_UNREACHABLE');

  const badExec = (await callRoute('POST', '/colab-web/exec-cell', { account: 'alice', code: '   ' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(badExec.success, false);
  assert.equal(badExec.error?.code, 'MISSING_CODE');

  const badKey = (await callRoute('POST', '/colab-web/ssh/setup', {
    account: 'alice',
    publicKey: '-----BEGIN OPENSSH PRIVATE KEY-----',
  })) as { success: boolean; error?: { code: string } };
  assert.equal(badKey.success, false);
  assert.equal(badKey.error?.code, 'INVALID_PUBLIC_KEY');

  const missingNgrok = (await callRoute('POST', '/colab-web/ssh/setup', {
    account: 'alice',
    provider: 'ngrok',
    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyDataForTest u@h',
  })) as { success: boolean; error?: { code: string } };
  assert.equal(missingNgrok.success, false);
  assert.equal(missingNgrok.error?.code, 'MISSING_NGROK_TOKEN');
});
