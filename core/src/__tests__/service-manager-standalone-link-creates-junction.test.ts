import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureStandaloneAssetLink } from '../service-manager';

test('ensureStandaloneAssetLink creates link when destination does not exist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-assist-link-create-'));
  try {
    const src = path.join(root, 'web', '.next', 'static');
    const dest = path.join(root, 'web', '.next', 'standalone', 'web', '.next', 'static');
    fs.mkdirSync(path.join(src, 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(src, 'chunks', 'new-chunk.js'), 'console.log(1);');

    const result = ensureStandaloneAssetLink(src, dest);
    assert.equal(result, 'created');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(dest, 'chunks', 'new-chunk.js')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
