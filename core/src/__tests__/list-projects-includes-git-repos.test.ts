import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { discoverLocalGitRepos, aggregateProjects } from '../mcp-server/tools/list-projects';

test('list_projects discovers local git/GitHub repos even without Claude Code sessions', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lma-lp-repos-'));
  try {
    const repoDir = path.join(root, 'my-app');
    const gitDir = path.join(repoDir, '.git');
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(
      path.join(gitDir, 'config'),
      '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/octocat/my-app.git\n',
    );
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');

    // Hidden directories and non-git directories should be ignored
    fs.mkdirSync(path.join(root, '.hidden-repo', '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, 'plain-folder'), { recursive: true });

    const repos = discoverLocalGitRepos({ roots: [root], githubWorkdirsDir: '' });
    assert.equal(repos.length, 1);
    assert.equal(repos[0].path, repoDir);
    assert.equal(repos[0].repo, 'octocat/my-app');
    assert.equal(repos[0].isWorktree, false);

    const rows = aggregateProjects({ sessions: [], repos, scope: 'all', source: 'all' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].cwd, repoDir);
    assert.equal(rows[0].sessions, 0);
    assert.equal(rows[0].isGit, true);
    assert.equal(rows[0].repo, 'octocat/my-app');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
