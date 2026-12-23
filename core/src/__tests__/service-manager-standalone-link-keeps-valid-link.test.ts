import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureStandaloneAssetLink } from '../service-manager';

test('ensureStandaloneAssetLink keeps an existing valid link unchanged', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-assist-link-valid-'));
  try {
    const src = path.join(root, 'web', '.next', 'static');
    const dest = path.join(root, 'web', '.next', 'standalone', 'web', '.next', 'static');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');

    const result = ensureStandaloneAssetLink(src, dest);
    assert.equal(result, 'linked');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), true);
    assert.equal(fs.realpathSync(dest), fs.realpathSync(src));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
