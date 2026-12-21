import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

process.env.LM_ASSIST_GEMINI_WEB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'colab-web-ssh-exec-'));

import { buildRemoteSshCommand, validateSshHost } from '../colab/colab-web-cdp';
import { createColabWebRoutes } from '../routes/core/colab-web.routes';
import { upsertGeminiAccount } from '../utils/gemini-web-accounts';

const routes = createColabWebRoutes({} as never);

function callPost(routePath: string, body: unknown) {
  const match = routes.find((r: { method: string; pattern: RegExp }) => r.method === 'POST' && r.pattern.test(routePath));
  assert.ok(match, `No route matched POST ${routePath}`);
  return match!.handler(
    { method: 'POST', path: routePath, params: {}, query: {}, body } as never,
    undefined as never,
  );
}

test('colab-web ssh-exec validates host, remote cwd quoting, command presence, and cached tunnel requirement', async () => {
  assert.equal(validateSshHost('abc-123.trycloudflare.com'), 'abc-123.trycloudflare.com');
  assert.equal(validateSshHost('0.tcp.ngrok.io'), '0.tcp.ngrok.io');
  assert.equal(validateSshHost('-oProxyCommand=evil'), null);
  assert.equal(validateSshHost('host; rm -rf /'), null);
  assert.equal(validateSshHost('host name'), null);
  assert.equal(validateSshHost(''), null);

  assert.equal(buildRemoteSshCommand('nvidia-smi'), 'nvidia-smi');
  assert.equal(
    buildRemoteSshCommand('ls -la', "/content/it's here"),
    "cd -- '/content/it'\\''s here' && ls -la",
  );

  upsertGeminiAccount({ profile: 'alice', port: 59993, email: 'alice@example.com' });

  const missingCmd = (await callPost('/colab-web/ssh/exec', { account: 'alice', command: '   ' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(missingCmd.success, false);
  assert.equal(missingCmd.error?.code, 'MISSING_COMMAND');

  const noTunnel = (await callPost('/colab-web/ssh/exec', { account: 'alice', command: 'echo hi' })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(noTunnel.success, false);
  assert.equal(noTunnel.error?.code, 'NO_SSH_TUNNEL');

  const badHost = (await callPost('/colab-web/ssh/exec', {
    account: 'alice',
    host: '-oProxyCommand=whoami',
    command: 'echo hi',
  })) as { success: boolean; error?: { code: string } };
  assert.equal(badHost.success, false);
  assert.equal(badHost.error?.code, 'INVALID_SSH_HOST');
});
