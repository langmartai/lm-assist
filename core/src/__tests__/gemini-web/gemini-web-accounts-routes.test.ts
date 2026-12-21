import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

process.env.LM_ASSIST_GEMINI_WEB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-web-acc-routes-'));

import { createGeminiWebRoutes } from '../../routes/core/gemini-web.routes';
import { upsertGeminiAccount } from '../../utils/gemini-web-accounts';

const routes = createGeminiWebRoutes({} as never);

function callRoute(method: string, routePath: string, body: unknown = {}, query: Record<string, string> = {}) {
  const match = routes.find((r) => r.method === method && r.pattern.test(routePath));
  assert.ok(match, `No route matched ${method} ${routePath}`);
  const params = (routePath.match(match!.pattern)?.groups || {}) as Record<string, string>;
  return match!.handler(
    { method, path: routePath, params, query, body } as never,
    undefined as never,
  );
}

test('multi-account REST routes list, set default, remove, and fail closed on unknown accounts', async () => {
  upsertGeminiAccount({ profile: 'acctA', port: 59991, email: 'a@example.com' });
  upsertGeminiAccount({ profile: 'acctB', port: 59992, email: 'b@example.com' });

  const list = (await callRoute('GET', '/gemini-web/browser/accounts', {}, { probe: '0' })) as {
    success: boolean;
    data: { defaultProfile: string; accounts: Array<{ profile: string; port: number; isDefault: boolean }> };
  };
  assert.equal(list.success, true);
  assert.equal(list.data.accounts.length, 2);
  assert.equal(list.data.defaultProfile, 'acctA');

  const setDef = (await callRoute('POST', '/gemini-web/browser/accounts/default', { account: 'b@example.com' })) as {
    success: boolean;
    data: { defaultProfile: string };
  };
  assert.equal(setDef.success, true);
  assert.equal(setDef.data.defaultProfile, 'acctB');

  const unknown = (await callRoute('GET', '/gemini-web/browser/models', {}, { account: 'missing@example.com' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(unknown.success, false);
  assert.equal(unknown.error?.code, 'ACCOUNT_NOT_FOUND');

  const removed = (await callRoute('POST', '/gemini-web/browser/accounts/remove', { profile: 'acctA' })) as {
    success: boolean;
    data: { removed: { profile: string } };
  };
  assert.equal(removed.success, true);
  assert.equal(removed.data.removed.profile, 'acctA');
});
