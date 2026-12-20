import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fsWrite, fsEdit, fsGrep, WorkspaceError } from '../workspace';

test('fsWrite, fsEdit, and fsGrep refuse credential and secret paths', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sec-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  try {
    const envFile = path.join(tmp, '.env');
    const sshKey = path.join(tmp, '.ssh', 'id_rsa');
    fs.writeFileSync(envFile, 'SECRET=123\n');

    await assert.rejects(
      () => fsWrite({ path: envFile, content: 'hack' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'PATH_BLOCKED',
    );
    await assert.rejects(
      () => fsEdit({ path: envFile, target: '123', replacement: '456' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'PATH_BLOCKED',
    );
    await assert.rejects(
      () => fsWrite({ path: sshKey, content: 'key' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'PATH_BLOCKED',
    );
    const grepRes = await fsGrep({ path: tmp, pattern: 'SECRET' });
    assert.equal(grepRes.matches.length, 0, 'fsGrep must skip .env files');
  } finally {
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
