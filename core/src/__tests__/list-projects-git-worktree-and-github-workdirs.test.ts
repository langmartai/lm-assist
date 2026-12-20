import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { discoverLocalGitRepos } from '../mcp-server/tools/list-projects';

test('list_projects resolves linked git worktrees and depth-2 github-workdirs clones', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lma-lp-wt-'));
  try {
    const rootsDir = path.join(tmp, 'roots');
    const mainGit = path.join(tmp, 'main-repo', '.git');
    const wtMeta = path.join(mainGit, 'worktrees', 'feat');
    fs.mkdirSync(wtMeta, { recursive: true });
    fs.writeFileSync(
      path.join(mainGit, 'config'),
      '[remote "origin"]\n\turl = git@github.com:langmartai/lm-assist.git\n',
    );
    fs.writeFileSync(path.join(wtMeta, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtMeta, 'HEAD'), 'ref: refs/heads/feat\n');

    const wtDir = path.join(rootsDir, 'lm-assist-feat');
    fs.mkdirSync(wtDir, { recursive: true });
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtMeta}\n`);

    const ghWorkdirs = path.join(tmp, 'github-workdirs');
    const scratchGit = path.join(ghWorkdirs, 'acme', 'widget', '.git');
    fs.mkdirSync(scratchGit, { recursive: true });
    fs.writeFileSync(
      path.join(scratchGit, 'config'),
      '[remote "origin"]\n\turl = https://github.com/acme/widget.git\n',
    );
    fs.writeFileSync(path.join(scratchGit, 'HEAD'), 'ref: refs/heads/main\n');

    const repos = discoverLocalGitRepos({ roots: [rootsDir], githubWorkdirsDir: ghWorkdirs });
    const byRepo = new Map(repos.map((r) => [r.repo, r]));

    assert.equal(repos.length, 2);
    assert.equal(byRepo.get('langmartai/lm-assist')?.isWorktree, true);
    assert.equal(byRepo.get('langmartai/lm-assist')?.path, wtDir);
    assert.equal(byRepo.get('acme/widget')?.isWorktree, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
