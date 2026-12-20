import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateProjects } from '../mcp-server/tools/list-projects';

test('list_projects respects source=all|sessions|repos filter', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const sessions = [{ cwd: '/work/mission-control', fileMtime: now - 2 * 86400_000 }];
  const repos = [
    { path: '/work/gen1', repo: 'owner/gen1', lastMtime: now - 86400_000, isWorktree: false },
  ];

  const all = aggregateProjects({ sessions, repos, scope: '30d', source: 'all', now, platform: 'linux' });
  assert.deepEqual(all.map((p) => p.cwd), ['/work/gen1', '/work/mission-control']);

  const onlySessions = aggregateProjects({ sessions, repos, scope: '30d', source: 'sessions', now, platform: 'linux' });
  assert.deepEqual(onlySessions.map((p) => p.cwd), ['/work/mission-control']);

  const onlyRepos = aggregateProjects({ sessions, repos, scope: '30d', source: 'repos', now, platform: 'linux' });
  assert.deepEqual(onlyRepos.map((p) => p.cwd), ['/work/gen1']);
});
