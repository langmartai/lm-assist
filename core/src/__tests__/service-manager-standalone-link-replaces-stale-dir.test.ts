import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureStandaloneAssetLink } from '../service-manager';

test('ensureStandaloneAssetLink replaces stale plain directory with link and cleans backup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-assist-link-stale-'));
  try {
    const src = path.join(root, 'web', '.next', 'static');
    const dest = path.join(root, 'web', '.next', 'standalone', 'web', '.next', 'static');
    fs.mkdirSync(path.join(src, 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(src, 'chunks', 'old.js'), 'old');
    fs.writeFileSync(path.join(src, 'chunks', 'new-79e33b.js'), 'new');

    // Simulate an upgrade leaving behind a plain directory with stale chunks only.
    fs.mkdirSync(path.join(dest, 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'chunks', 'old.js'), 'stale');

    const result = ensureStandaloneAssetLink(src, dest);
    assert.equal(result, 'replaced');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(dest, 'chunks', 'new-79e33b.js'), 'utf8'), 'new');
    const siblings = fs.readdirSync(path.dirname(dest));
    assert.deepEqual(siblings, ['static']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
