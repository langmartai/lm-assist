import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { gitQuery, gitMutate, WorkspaceError } from '../workspace';

test('gitQuery and gitMutate operate on a temp repo and reject flag injection', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-git-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmp, windowsHide: true });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp, windowsHide: true });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmp, windowsHide: true });
    fs.writeFileSync(path.join(tmp, 'hello.txt'), 'v1\n');

    const st0 = await gitQuery({ cwd: tmp, action: 'status' });
    assert.equal(st0.exitCode, 0);
    assert.match(st0.stdout, /hello\.txt/);

    const c1 = await gitMutate({ cwd: tmp, action: 'commit', files: ['hello.txt'], message: 'init' });
    assert.equal(c1.exitCode, 0);

    const co = await gitMutate({ cwd: tmp, action: 'checkout', branch: 'feat/test', create: true });
    assert.equal(co.exitCode, 0);

    fs.writeFileSync(path.join(tmp, 'hello.txt'), 'v2\n');
    const diff = await gitQuery({ cwd: tmp, action: 'diff' });
    assert.match(diff.stdout, /\+v2/);

    const log = await gitQuery({ cwd: tmp, action: 'log', limit: 5 });
    assert.match(log.stdout, /init/);

    const branches = await gitQuery({ cwd: tmp, action: 'branches' });
    assert.match(branches.stdout, /feat\/test/);

    const show = await gitQuery({ cwd: tmp, action: 'show', ref: 'HEAD' });
    assert.equal(show.exitCode, 0);

    await assert.rejects(
      () => gitMutate({ cwd: tmp, action: 'checkout', branch: '--force' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'BAD_ARGS',
    );
    await assert.rejects(
      () => gitMutate({ cwd: tmp, action: 'push', remote: '--delete' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'BAD_ARGS',
    );
  } finally {
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
