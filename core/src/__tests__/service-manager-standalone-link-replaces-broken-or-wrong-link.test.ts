import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureStandaloneAssetLink } from '../service-manager';

test('ensureStandaloneAssetLink replaces mis-targeted or dangling link without deleting old target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-assist-link-wrong-'));
  try {
    const src = path.join(root, 'web', '.next', 'static');
    const oldTarget = path.join(root, 'old-static');
    const dest = path.join(root, 'web', '.next', 'standalone', 'web', '.next', 'static');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'fresh.js'), 'fresh');
    fs.mkdirSync(oldTarget, { recursive: true });
    fs.writeFileSync(path.join(oldTarget, 'keep-me.js'), 'keep');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(oldTarget, dest, process.platform === 'win32' ? 'junction' : 'dir');

    // Mis-targeted link -> replaced; oldTarget contents untouched.
    assert.equal(ensureStandaloneAssetLink(src, dest), 'replaced');
    assert.equal(fs.realpathSync(dest), fs.realpathSync(src));
    assert.equal(fs.existsSync(path.join(oldTarget, 'keep-me.js')), true);

    // Dangling link -> also replaced.
    const gone = path.join(root, 'gone-static');
    fs.mkdirSync(gone, { recursive: true });
    fs.unlinkSync(dest);
    fs.symlinkSync(gone, dest, process.platform === 'win32' ? 'junction' : 'dir');
    fs.rmSync(gone, { recursive: true, force: true });

    assert.equal(ensureStandaloneAssetLink(src, dest), 'replaced');
    assert.equal(fs.realpathSync(dest), fs.realpathSync(src));
    assert.equal(fs.existsSync(path.join(dest, 'fresh.js')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
