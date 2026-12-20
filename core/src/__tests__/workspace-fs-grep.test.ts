import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fsGrep } from '../workspace';

test('fsGrep supports substring, regex, glob filter, skips node_modules/.git/binary, and caps matches', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-grep-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), 'export const NeedleOne = 1;\nexport const needleTwo = 2;\n');
    fs.writeFileSync(path.join(tmp, 'src', 'b.js'), 'const NeedleJs = 3;\n');
    fs.writeFileSync(path.join(tmp, 'src', 'bin.dat'), Buffer.from([0, 1, 2, 78, 101, 101, 100, 108, 101]));
    fs.writeFileSync(path.join(tmp, 'node_modules', 'pkg', 'index.js'), 'NeedleIgnored\n');
    fs.writeFileSync(path.join(tmp, '.git', 'HEAD'), 'NeedleIgnored\n');

    const tsOnly = await fsGrep({ path: tmp, pattern: 'needle', ignoreCase: true, glob: '*.ts' });
    assert.equal(tsOnly.matches.length, 2);
    assert.ok(tsOnly.matches.every((m) => m.path.endsWith('a.ts')));

    const reRes = await fsGrep({ path: tmp, pattern: 'Needle(One|Js)', regex: true, maxMatches: 1 });
    assert.equal(reRes.matches.length, 1);
    assert.equal(reRes.truncated, true);
  } finally {
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
