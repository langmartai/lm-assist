import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureStandaloneAssetLink } from '../service-manager';

test('ensureStandaloneAssetLink skips when source directory is missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-assist-link-skip-'));
  try {
    const src = path.join(root, 'missing-static');
    const dest = path.join(root, 'standalone', 'static');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'untouched.js'), 'ok');

    const result = ensureStandaloneAssetLink(src, dest);
    assert.equal(result, 'skipped');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(dest, 'untouched.js')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
