/**
 * list_projects tool — list projects from BOTH indexed local code sessions and
 * local git/GitHub repositories discovered on disk, sorted by recency.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getSessionCache } from '../../session-cache';
import { getProjectSettings } from '../../project-settings';
import { configuredRoots } from '../../utils/cwd-allowlist';
import { getDataDir } from '../../utils/path-utils';
import { parseOriginRepo } from '../../utils/repo-id';

export { listProjectsToolDef } from './definitions';

export type ProjectScope = '24h' | '3d' | '7d' | '30d' | 'all';
export type ProjectSource = 'all' | 'sessions' | 'repos';

const SCOPE_MS: Record<ProjectScope, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  'all': Infinity,
};

const VALID_SOURCES = new Set<ProjectSource>(['all', 'sessions', 'repos']);
const HOME_WORKSPACE_SUBDIRS = ['code', 'projects', 'repos', 'src', 'dev', 'work', 'github'];

export interface DiscoveredGitRepo {
  path: string;
  repo?: string;
  lastMtime: number;
  isWorktree: boolean;
}

export interface ProjectEntry {
  cwd: string;
  sessions: number;
  isGit: boolean;
  isWorktree: boolean;
  repo?: string;
  lastMtime: number;
}

function normalizeKey(p: string, platform: NodeJS.Platform = process.platform): string {
  const cleaned = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function fmtRelative(ms: number, now: number = Date.now()): string {
  const age = now - ms;
  if (age < 60_000) return 'just now';
  if (age < 3600_000) return `${Math.floor(age / 60_000)}m ago`;
  if (age < 86400_000) return `${Math.floor(age / 3600_000)}h ago`;
  if (age < 30 * 86400_000) return `${Math.floor(age / 86400_000)}d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Inspect `<dir>/.git` without spawning git subprocesses.
 * Handles both standard `.git` directories and linked worktree `.git` files.
 */
export function resolveGitRepoInfo(dir: string): { repo?: string; lastMtime: number; isWorktree: boolean } | null {
  const gitPath = path.join(dir, '.git');
  let st: fs.Stats;
  try {
    st = fs.statSync(gitPath);
  } catch {
    return null;
  }

  let gitDir = gitPath;
  let commonDir = gitPath;
  const isWorktree = st.isFile();

  if (isWorktree) {
    try {
      const txt = fs.readFileSync(gitPath, 'utf8');
      const m = txt.match(/gitdir:\s*(.+)/i);
      if (!m) return null;
      gitDir = path.resolve(dir, m[1].trim());
      commonDir = gitDir;
      const commonFile = path.join(gitDir, 'commondir');
      if (fs.existsSync(commonFile)) {
        const rel = fs.readFileSync(commonFile, 'utf8').trim();
        if (rel) commonDir = path.resolve(gitDir, rel);
      }
    } catch {
      return null;
    }
  } else if (!st.isDirectory()) {
    return null;
  }

  let repo: string | undefined;
  try {
    const cfg = fs.readFileSync(path.join(commonDir, 'config'), 'utf8');
    repo = parseOriginRepo(cfg) ?? undefined;
  } catch {
    // Local git repo without readable config/origin remote
  }

  let lastMtime = 0;
  const candidates = [
    dir,
    path.join(gitDir, 'FETCH_HEAD'),
    path.join(gitDir, 'HEAD'),
    path.join(gitDir, 'index'),
    path.join(gitDir, 'logs', 'HEAD'),
  ];
  if (commonDir !== gitDir) {
    candidates.push(path.join(commonDir, 'FETCH_HEAD'));
  }
  for (const candidate of candidates) {
    try {
      const m = fs.statSync(candidate).mtimeMs;
      if (m > lastMtime) lastMtime = m;
    } catch {
      // Missing metadata file is normal (e.g. unborn repo or no FETCH_HEAD)
    }
  }

  return { repo, lastMtime, isWorktree };
}

/**
 * Candidate directories to scan (depth 1) for local git repos, plus
 * `<dataDir>/github-workdirs` (depth 2: `<owner>/<repo>`).
 */
export function defaultRepoRoots(opts: {
  home?: string;
  platform?: NodeJS.Platform;
  systemDrive?: string;
  extraRoots?: string[];
  dataDir?: string;
} = {}): { roots: string[]; githubWorkdirsDir: string } {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? os.homedir();
  const dataDir = opts.dataDir ?? getDataDir();
  const extraRoots = opts.extraRoots ?? configuredRoots({ dataDir });
  const raw: string[] = [...extraRoots, home];

  if (platform === 'win32') {
    const drive = opts.systemDrive ?? (process.env.SystemDrive || 'C:');
    raw.push(`${drive}\\home`);
  }
  for (const sub of HOME_WORKSPACE_SUBDIRS) {
    raw.push(path.join(home, sub));
  }

  const seen = new Set<string>();
  const roots: string[] = [];
  for (const r of raw) {
    if (!r) continue;
    const key = normalizeKey(r, platform);
    if (seen.has(key)) continue;
    try {
      if (fs.statSync(r).isDirectory()) {
        seen.add(key);
        roots.push(r);
      }
    } catch {
      // Root doesn't exist or isn't readable on this node
    }
  }

  return { roots, githubWorkdirsDir: path.join(dataDir, 'github-workdirs') };
}

/** Scan candidate roots for local git repositories (never throws). */
export function discoverLocalGitRepos(opts: {
  roots?: string[];
  githubWorkdirsDir?: string;
  home?: string;
  platform?: NodeJS.Platform;
  systemDrive?: string;
  extraRoots?: string[];
  dataDir?: string;
} = {}): DiscoveredGitRepo[] {
  const platform = opts.platform ?? process.platform;
  const defaults = (opts.roots && opts.githubWorkdirsDir !== undefined)
    ? { roots: opts.roots, githubWorkdirsDir: opts.githubWorkdirsDir }
    : defaultRepoRoots(opts);
  const roots = opts.roots ?? defaults.roots;
  const githubWorkdirsDir = opts.githubWorkdirsDir ?? defaults.githubWorkdirsDir;

  const byKey = new Map<string, DiscoveredGitRepo>();
  const visit = (dir: string) => {
    const key = normalizeKey(dir, platform);
    if (byKey.has(key)) return;
    const info = resolveGitRepoInfo(dir);
    if (!info) return;
    byKey.set(key, {
      path: dir,
      repo: info.repo,
      lastMtime: info.lastMtime,
      isWorktree: info.isWorktree,
    });
  };

  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      visit(path.join(root, entry.name));
    }
  }

  // Managed scratch clones from github_mutate live at <githubWorkdirsDir>/<owner>/<repo>
  if (githubWorkdirsDir) {
    let owners: fs.Dirent[] = [];
    try {
      owners = fs.readdirSync(githubWorkdirsDir, { withFileTypes: true });
    } catch {
      // Directory doesn't exist — normal when no managed clone has been run
    }
    for (const owner of owners) {
      if (!owner.isDirectory() || owner.name.startsWith('.')) continue;
      const ownerDir = path.join(githubWorkdirsDir, owner.name);
      let repos: fs.Dirent[] = [];
      try {
        repos = fs.readdirSync(ownerDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const repo of repos) {
        if (!repo.isDirectory() || repo.name.startsWith('.')) continue;
        visit(path.join(ownerDir, repo.name));
      }
    }
  }

  return Array.from(byKey.values());
}

/** Pure aggregation helper combining session-backed projects and local git repos. */
export function aggregateProjects(opts: {
  sessions: Array<{ cwd?: string; fileMtime?: number }>;
  repos: DiscoveredGitRepo[];
  excludedPaths?: string[];
  scope?: ProjectScope;
  source?: ProjectSource;
  limit?: number;
  now?: number;
  platform?: NodeJS.Platform;
}): ProjectEntry[] {
  const platform = opts.platform ?? process.platform;
  const scope = opts.scope ?? '30d';
  const source = opts.source ?? 'all';
  const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 100);
  const now = opts.now ?? Date.now();
  const cutoff = scope === 'all' ? 0 : now - SCOPE_MS[scope];
  const excluded = new Set((opts.excludedPaths ?? []).map((p) => normalizeKey(p, platform)));

  const byKey = new Map<string, ProjectEntry>();

  if (source !== 'repos') {
    for (const s of opts.sessions) {
      if (!s.cwd || !s.fileMtime || s.fileMtime < cutoff) continue;
      const key = normalizeKey(s.cwd, platform);
      if (excluded.has(key)) continue;
      const prev = byKey.get(key);
      if (prev) {
        prev.sessions += 1;
        if (s.fileMtime > prev.lastMtime) prev.lastMtime = s.fileMtime;
      } else {
        byKey.set(key, {
          cwd: s.cwd,
          sessions: 1,
          isGit: false,
          isWorktree: false,
          lastMtime: s.fileMtime,
        });
      }
    }
  }

  if (source !== 'sessions') {
    for (const r of opts.repos) {
      if (!r.lastMtime || r.lastMtime < cutoff) continue;
      const key = normalizeKey(r.path, platform);
      if (excluded.has(key)) continue;
      const prev = byKey.get(key);
      if (prev) {
        prev.isGit = true;
        prev.isWorktree = r.isWorktree;
        if (r.repo) prev.repo = r.repo;
        if (r.lastMtime > prev.lastMtime) prev.lastMtime = r.lastMtime;
      } else {
        byKey.set(key, {
          cwd: r.path,
          sessions: 0,
          isGit: true,
          isWorktree: r.isWorktree,
          repo: r.repo,
          lastMtime: r.lastMtime,
        });
      }
    }
  } else {
    // Still enrich session entries with owner/repo when their cwd is a git repo
    for (const entry of byKey.values()) {
      const info = resolveGitRepoInfo(entry.cwd);
      if (info) {
        entry.isGit = true;
        entry.isWorktree = info.isWorktree;
        if (info.repo) entry.repo = info.repo;
      }
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.lastMtime - a.lastMtime)
    .slice(0, limit);
}

export async function handleListProjects(args: Record<string, unknown>): Promise<{
  content: Array<{ type: string; text: string }>;
}> {
  const rawScope = (args.scope as string) || '30d';
  const scope: ProjectScope = rawScope in SCOPE_MS ? (rawScope as ProjectScope) : '30d';
  const rawSource = (args.source as string) || 'all';
  const source: ProjectSource = VALID_SOURCES.has(rawSource as ProjectSource)
    ? (rawSource as ProjectSource)
    : 'all';
  const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
  const now = Date.now();

  let sessions: Array<{ cwd?: string; fileMtime?: number }> = [];
  if (source !== 'repos') {
    const cache = getSessionCache();
    sessions = cache.getAllSessionsFromCache().map((s) => ({
      cwd: s.cacheData?.cwd,
      fileMtime: s.cacheData?.fileMtime,
    }));
  }

  const repos = source !== 'sessions' ? discoverLocalGitRepos() : [];
  const { excludedPaths } = getProjectSettings();

  const projects = aggregateProjects({
    sessions,
    repos,
    excludedPaths,
    scope,
    source,
    limit,
    now,
  });

  if (projects.length === 0) {
    const hint = source !== 'sessions'
      ? '\nTip: use github_query(action="repo/list") for remote GitHub repos not cloned locally.'
      : '';
    return {
      content: [{ type: 'text', text: `No projects with activity within scope=${scope} (source=${source}).${hint}` }],
    };
  }

  const lines: string[] = [
    `Projects (${projects.length}, scope=${scope}, source=${source}, sorted by recency):`,
    '',
  ];
  for (const p of projects) {
    const repoTag = p.repo ? `  [${p.repo}]` : '';
    lines.push(`${p.cwd}${repoTag}`);
    const meta: string[] = [];
    if (p.sessions > 0) meta.push(`${p.sessions} session${p.sessions === 1 ? '' : 's'}`);
    if (p.isGit) meta.push(p.isWorktree ? 'git worktree' : 'git repo');
    meta.push(`last ${fmtRelative(p.lastMtime, now)}`);
    lines.push(`  ${meta.join('  ·  ')}`);
    if (p.sessions > 0) {
      lines.push(`  → list_recent_sessions(project="${p.cwd}")`);
    } else {
      lines.push(`  → fs_list(path="${p.cwd}")`);
    }
  }
  if (source !== 'sessions') {
    lines.push('');
    lines.push('Tip: use github_query(action="repo/list") for remote GitHub repos not cloned locally.');
  }

  return { content: [{ type: 'text', text: lines.join('\n') }] };
}
