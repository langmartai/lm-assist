import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateProjects } from '../mcp-server/tools/list-projects';

test('list_projects respects excludedPaths, scope window, and limit', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const repos = [
    { path: 'C:\\home\\recent-a', repo: 'o/a', lastMtime: now - 1 * 86400_000, isWorktree: false },
    { path: 'C:\\home\\recent-b', repo: 'o/b', lastMtime: now - 2 * 86400_000, isWorktree: false },
    { path: 'C:\\home\\excluded', repo: 'o/ex', lastMtime: now - 3600_000, isWorktree: false },
    { path: 'C:\\home\\old-repo', repo: 'o/old', lastMtime: now - 60 * 86400_000, isWorktree: false },
  ];

  const scoped = aggregateProjects({
    sessions: [],
    repos,
    excludedPaths: ['c:/home/excluded/'],
    scope: '30d',
    source: 'all',
    limit: 1,
    now,
    platform: 'win32',
  });
  assert.deepEqual(scoped.map((p) => p.repo), ['o/a']);

  const all = aggregateProjects({
    sessions: [],
    repos,
    excludedPaths: ['C:\\home\\excluded'],
    scope: 'all',
    source: 'all',
    limit: 20,
    now,
    platform: 'win32',
  });
  assert.deepEqual(all.map((p) => p.repo), ['o/a', 'o/b', 'o/old']);
});
