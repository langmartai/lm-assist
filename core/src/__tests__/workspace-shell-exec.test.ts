import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { shellExec, WorkspaceError } from '../workspace';

test('shellExec runs commands, captures stdout/stderr/exitCode, truncates, times out, and enforces cwd allowlist', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sh-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  try {
    const okRes = await shellExec({
      cwd: tmp,
      command: `node -e "console.log('hello'); console.error('warn'); process.exit(7)"`,
    });
    assert.equal(okRes.exitCode, 7);
    assert.match(okRes.stdout, /hello/);
    assert.match(okRes.stderr, /warn/);
    assert.equal(okRes.timedOut, false);

    const truncRes = await shellExec({
      cwd: tmp,
      command: `node -e "process.stdout.write('x'.repeat(5000))"`,
      maxOutputBytes: 1024,
    });
    assert.equal(truncRes.truncated, true);
    assert.equal(Buffer.byteLength(truncRes.stdout, 'utf8'), 1024);

    const timeoutRes = await shellExec({
      cwd: tmp,
      command: `node -e "setTimeout(() => {}, 10000)"`,
      timeoutMs: 1200,
    });
    assert.equal(timeoutRes.timedOut, true);

    const outside = path.resolve(process.platform === 'win32' ? 'C:\\Windows' : '/etc');
    if (fs.existsSync(outside) && !outside.toLowerCase().startsWith(os.homedir().toLowerCase())) {
      await assert.rejects(
        () => shellExec({ cwd: outside, command: 'echo no' }),
        (e: unknown) => e instanceof WorkspaceError && e.code === 'CWD_NOT_ALLOWED',
      );
    }
  } finally {
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
