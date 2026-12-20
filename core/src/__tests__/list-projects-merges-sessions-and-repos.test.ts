import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateProjects } from '../mcp-server/tools/list-projects';

test('list_projects merges session and git repo entries for the same path case-insensitively on win32', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const rows = aggregateProjects({
    sessions: [
      { cwd: 'c:\\home\\lm-assist', fileMtime: now - 10 * 86400_000 },
      { cwd: 'C:/home/lm-assist/', fileMtime: now - 5 * 86400_000 },
    ],
    repos: [
      {
        path: 'C:\\home\\lm-assist',
        repo: 'langmartai/lm-assist',
        lastMtime: now - 3600_000,
        isWorktree: false,
      },
    ],
    scope: '30d',
    source: 'all',
    now,
    platform: 'win32',
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].sessions, 2);
  assert.equal(rows[0].isGit, true);
  assert.equal(rows[0].repo, 'langmartai/lm-assist');
  assert.equal(rows[0].lastMtime, now - 3600_000);
});
