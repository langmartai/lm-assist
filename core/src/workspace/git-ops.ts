/**
 * Local git query & mutate tools (`git_query`, `git_mutate`).
 *
 * Uses `execFile('git', argv)` exclusively — zero shell string interpolation.
 * Enforces `resolveAllowedCwd()`, rejects leading `-` flag injection on refs,
 * branches, remotes, and file paths, and refuses destructive operations
 * (`--force`, `reset --hard`, `clean -fd`, `--no-verify`).
 */

import { execFile } from 'child_process';
import { resolveAllowedCwd } from './shell-exec';
import {
  WorkspaceError,
  type GitCommandResult,
  type GitMutateOptions,
  type GitQueryOptions,
} from './types';

const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/@-]{0,127}$/;
const SAFE_REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

function truncateUtf8(s: string, cap = MAX_OUTPUT_BYTES): { text: string; truncated: boolean } {
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= cap) return { text: s, truncated: false };
  return { text: buf.subarray(0, cap).toString('utf8') + '\n…[truncated]', truncated: true };
}

function assertSafeRef(value: string | undefined, label: string): string {
  const v = String(value || '').trim();
  if (!v || !SAFE_REF_RE.test(v) || v.includes('..') || v.startsWith('-')) {
    throw new WorkspaceError('BAD_ARGS', `Invalid ${label}: "${v}"`);
  }
  return v;
}

function assertSafeRelPath(value: string): string {
  const v = String(value || '').trim();
  if (!v || v.startsWith('-') || v.includes('\0')) {
    throw new WorkspaceError('BAD_ARGS', `Invalid repo path: "${v}"`);
  }
  return v;
}

async function runGit(cwd: string, argv: string[], action: string): Promise<GitCommandResult> {
  return new Promise<GitCommandResult>((resolve, reject) => {
    execFile(
      'git',
      argv,
      { cwd, windowsHide: true, timeout: DEFAULT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = truncateUtf8(String(stdout || ''));
        const errOut = truncateUtf8(String(stderr || ''));
        if (err && typeof (err as any).code === 'string' && (err as any).code === 'ENOENT') {
          reject(new WorkspaceError('GIT_ERROR', 'git binary not found on PATH.'));
          return;
        }
        const exitCode = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        resolve({
          action,
          cwd,
          exitCode,
          stdout: out.text,
          stderr: errOut.text,
          truncated: out.truncated || errOut.truncated,
        });
      },
    );
  });
}

export async function gitQuery(opts: GitQueryOptions): Promise<GitCommandResult> {
  const cwd = resolveAllowedCwd(opts.cwd);
  const action = String(opts.action || '').trim();
  switch (action) {
    case 'status':
      return runGit(cwd, ['status', '--porcelain=v1', '-b'], action);
    case 'diff': {
      const argv = ['diff'];
      if (opts.staged) argv.push('--staged');
      if (opts.ref) argv.push(assertSafeRef(opts.ref, 'ref'));
      if (opts.path) argv.push('--', assertSafeRelPath(opts.path));
      return runGit(cwd, argv, action);
    }
    case 'log': {
      const limit = Math.min(Math.max(Math.floor(Number(opts.limit) || 15), 1), 100);
      const argv = ['log', '-n', String(limit), '--pretty=format:%h %ad %an %s', '--date=short'];
      if (opts.path) argv.push('--', assertSafeRelPath(opts.path));
      return runGit(cwd, argv, action);
    }
    case 'branches':
      return runGit(cwd, ['branch', '-a', '--format=%(HEAD) %(refname:short) %(upstream:short)'], action);
    case 'show': {
      const ref = assertSafeRef(opts.ref || 'HEAD', 'ref');
      return runGit(cwd, ['show', '--stat', '--summary', ref], action);
    }
    default:
      throw new WorkspaceError('BAD_ARGS', `Unknown git_query action "${action}". Use status|diff|log|branches|show.`);
  }
}

export async function gitMutate(opts: GitMutateOptions): Promise<GitCommandResult> {
  const cwd = resolveAllowedCwd(opts.cwd);
  const action = String(opts.action || '').trim();
  switch (action) {
    case 'checkout': {
      const branch = assertSafeRef(opts.branch, 'branch');
      const argv = opts.create ? ['checkout', '-b', branch] : ['checkout', branch];
      if (opts.create && opts.base) argv.push(assertSafeRef(opts.base, 'base'));
      return runGit(cwd, argv, action);
    }
    case 'stage': {
      if (!Array.isArray(opts.files) || opts.files.length === 0) {
        throw new WorkspaceError('BAD_ARGS', '`files` must be a non-empty array of paths.');
      }
      const files = opts.files.map(assertSafeRelPath);
      return runGit(cwd, ['add', '--', ...files], action);
    }
    case 'commit': {
      const message = String(opts.message || '').trim();
      if (!message) throw new WorkspaceError('BAD_ARGS', '`message` is required for commit.');
      if (Array.isArray(opts.files) && opts.files.length > 0) {
        const files = opts.files.map(assertSafeRelPath);
        const addRes = await runGit(cwd, ['add', '--', ...files], 'stage');
        if (addRes.exitCode !== 0) return addRes;
      }
      return runGit(cwd, ['commit', '-m', message], action);
    }
    case 'push': {
      const remote = String(opts.remote || 'origin').trim();
      if (!SAFE_REMOTE_RE.test(remote)) {
        throw new WorkspaceError('BAD_ARGS', `Invalid remote name: "${remote}"`);
      }
      const argv = ['push'];
      if (opts.setUpstream) argv.push('-u');
      argv.push(remote);
      if (opts.branch) argv.push(assertSafeRef(opts.branch, 'branch'));
      return runGit(cwd, argv, action);
    }
    default:
      throw new WorkspaceError('BAD_ARGS', `Unknown git_mutate action "${action}". Use checkout|stage|commit|push.`);
  }
}
