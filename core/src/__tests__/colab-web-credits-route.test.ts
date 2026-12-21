import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

process.env.LM_ASSIST_GEMINI_WEB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'colab-web-credits-'));

import { saveColabSshEntry } from '../colab/colab-ssh-store';
import { colabWebMutateToolDef, colabWebQueryToolDef } from '../mcp-server/tools/colab-web';
import { createColabWebRoutes } from '../routes/core/colab-web.routes';
import { upsertGeminiAccount } from '../utils/gemini-web-accounts';

const routes = createColabWebRoutes({} as never);

function callGet(routePath: string, query: Record<string, string> = {}) {
  const match = routes.find((r: { method: string; pattern: RegExp }) => r.method === 'GET' && r.pattern.test(routePath));
  assert.ok(match, `No route matched GET ${routePath}`);
  return match!.handler(
    { method: 'GET', path: routePath, params: {}, query, body: {} } as never,
    undefined as never,
  );
}

test('colab-web credits route returns totals and cached SSH metadata, and MCP schemas expose new actions', async () => {
  upsertGeminiAccount({ profile: 'alice', port: 59992, email: 'alice@example.com' });
  upsertGeminiAccount({ profile: 'bob', port: 59991, email: 'bob@example.com' });
  saveColabSshEntry({
    profile: 'alice',
    host: 'alice-tunnel.trycloudflare.com',
    provider: 'cloudflared',
    sshPort: null,
    sshKeyPath: null,
    endpoint: 'm-s-alice',
  });

  const credits = (await callGet('/colab-web/credits', { probe: '0' })) as {
    success: boolean;
    data: {
      totals: { accounts: number; computeUnitsBalance: number; usageRatePerHour: number; activeAssignments: number };
      accounts: Array<{ profile: string; sshHost: string | null; sshProvider: string | null }>;
    };
  };
  assert.equal(credits.success, true);
  assert.equal(credits.data.totals.accounts, 2);
  assert.equal(credits.data.totals.computeUnitsBalance, 0);
  const alice = credits.data.accounts.find((a) => a.profile === 'alice');
  const bob = credits.data.accounts.find((a) => a.profile === 'bob');
  assert.equal(alice?.sshHost, 'alice-tunnel.trycloudflare.com');
  assert.equal(alice?.sshProvider, 'cloudflared');
  assert.equal(bob?.sshHost, null);

  assert.ok(colabWebQueryToolDef.inputSchema.properties.action.enum.includes('credits'));
  assert.ok(colabWebMutateToolDef.inputSchema.properties.action.enum.includes('ssh-exec'));
  for (const field of ['gpu', 'connectAfter', 'sshAfter', 'command', 'cwd', 'host']) {
    assert.ok(field in colabWebMutateToolDef.inputSchema.properties, `Missing MCP schema property ${field}`);
  }
});
