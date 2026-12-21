import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

process.env.LM_ASSIST_GEMINI_WEB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'colab-ssh-store-'));

import {
  clearColabSshEntry,
  getColabSshEntry,
  getColabSshStoreFile,
  listColabSshEntries,
  saveColabSshEntry,
} from '../colab/colab-ssh-store';

test('colab-ssh-store saves, looks up case-insensitively, lists, and clears tunnel entries', () => {
  assert.equal(getColabSshEntry('Alice'), null);
  assert.deepEqual(listColabSshEntries(), {});

  const saved = saveColabSshEntry({
    profile: 'Alice',
    host: 'demo-tunnel.trycloudflare.com',
    provider: 'cloudflared',
    sshPort: null,
    sshKeyPath: '/tmp/id_ed25519',
    endpoint: 'm-s-abc123',
  });
  assert.equal(saved.profile, 'Alice');
  assert.ok(saved.updatedAt);
  assert.ok(fs.existsSync(getColabSshStoreFile()));

  const got = getColabSshEntry('alice');
  assert.equal(got?.host, 'demo-tunnel.trycloudflare.com');
  assert.equal(got?.provider, 'cloudflared');
  assert.equal(got?.sshKeyPath, '/tmp/id_ed25519');
  assert.equal(got?.endpoint, 'm-s-abc123');

  const all = listColabSshEntries();
  assert.deepEqual(Object.keys(all), ['alice']);

  assert.equal(clearColabSshEntry('ALICE'), true);
  assert.equal(clearColabSshEntry('alice'), false);
  assert.equal(getColabSshEntry('alice'), null);
});
