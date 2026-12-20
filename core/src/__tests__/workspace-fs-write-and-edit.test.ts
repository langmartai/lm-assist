import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fsWrite, fsEdit, WorkspaceError } from '../workspace';

test('fsWrite and fsEdit handle atomic creation, overwrite guard, exact replace, ambiguity, and replaceAll', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fs-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  const file = path.join(tmp, 'sub', 'demo.txt');
  try {
    const w1 = await fsWrite({ path: file, content: 'alpha\nbeta\nalpha\n' });
    assert.equal(w1.created, true);
    assert.ok(w1.bytesWritten > 0);

    await assert.rejects(
      () => fsWrite({ path: file, content: 'x', overwrite: false }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'ALREADY_EXISTS',
    );

    await assert.rejects(
      () => fsEdit({ path: file, target: 'alpha', replacement: 'gamma' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'AMBIGUOUS',
    );

    const e1 = await fsEdit({ path: file, target: 'beta', replacement: 'BETA' });
    assert.equal(e1.replacements, 1);

    const e2 = await fsEdit({ path: file, target: 'alpha', replacement: 'A', replaceAll: true });
    assert.equal(e2.replacements, 2);
    assert.equal(fs.readFileSync(file, 'utf8'), 'A\nBETA\nA\n');

    await assert.rejects(
      () => fsEdit({ path: file, target: 'missing', replacement: 'x' }),
      (e: unknown) => e instanceof WorkspaceError && e.code === 'NOT_FOUND',
    );
  } finally {
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
