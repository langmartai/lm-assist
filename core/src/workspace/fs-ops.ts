/**
 * Workspace filesystem write, exact-replace edit, and bounded grep tools.
 *
 * Security boundaries:
 *   - Every target path must be absolute.
 *   - Resolved realpath (following parent symlinks when creating a new file)
 *     must pass `isCwdAllowed()` (home + configured cwd-roots).
 *   - Reuses `sensitiveReadReason()` from `file-transfer/fs-inspect.ts` to
 *     refuse writing, editing, or grepping credential/secret files & dotdirs.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { sensitiveReadReason } from '../file-transfer/fs-inspect';
import { describeCwdPolicy, isCwdAllowed } from '../utils/cwd-allowlist';
import {
  WorkspaceError,
  type FsEditOptions,
  type FsEditResult,
  type FsGrepMatch,
  type FsGrepOptions,
  type FsGrepResult,
  type FsWriteOptions,
  type FsWriteResult,
} from './types';

const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_MATCHES = 100;
const HARD_MAX_MATCHES = 500;
const DEFAULT_MAX_FILES = 5000;
const HARD_MAX_FILES = 20_000;
const MAX_LINE_CHARS = 240;

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'dist-test', '.next', 'build', 'coverage', '__pycache__', '.venv', 'venv',
]);

function clamp(raw: unknown, def: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

function assertAbsolute(p: string): string {
  const raw = String(p || '').trim();
  if (!raw || !path.isAbsolute(raw)) {
    throw new WorkspaceError('BAD_ARGS', `An absolute path is required (got "${raw}").`);
  }
  return path.resolve(raw);
}

/** Resolve the closest existing ancestor's realpath so symlinks cannot escape allowlists. */
function realpathForTarget(absPath: string): string {
  if (fs.existsSync(absPath)) return fs.realpathSync(absPath);
  const parts: string[] = [];
  let cur = absPath;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return absPath;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...parts);
}

function assertWorkspacePath(absPath: string): string {
  const resolved = assertAbsolute(absPath);
  const real = realpathForTarget(resolved);
  for (const candidate of [resolved, real]) {
    const reason = sensitiveReadReason(candidate);
    if (reason) {
      throw new WorkspaceError('PATH_BLOCKED', `Refused path "${resolved}": ${reason}`);
    }
  }
  if (!isCwdAllowed(real)) {
    throw new WorkspaceError(
      'CWD_NOT_ALLOWED',
      `Path "${real}" is outside the allowed roots: ${describeCwdPolicy()}`,
    );
  }
  return real;
}

async function atomicWriteFile(filePath: string, content: string): Promise<number> {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const buf = Buffer.from(content, 'utf8');
  await fsp.writeFile(tmp, buf);
  try {
    await fsp.rename(tmp, filePath);
  } catch (e) {
    try { await fsp.unlink(tmp); } catch { /* ignore */ }
    throw e;
  }
  return buf.length;
}

export async function fsWrite(opts: FsWriteOptions): Promise<FsWriteResult> {
  const real = assertWorkspacePath(opts.path);
  if (typeof opts.content !== 'string') {
    throw new WorkspaceError('BAD_ARGS', '`content` must be a string.');
  }
  const createDirs = opts.createDirs !== false;
  const overwrite = opts.overwrite !== false;
  const existed = fs.existsSync(real);
  if (existed) {
    const st = await fsp.lstat(real);
    if (st.isDirectory()) throw new WorkspaceError('BAD_ARGS', `"${real}" is a directory.`);
    if (!overwrite) throw new WorkspaceError('ALREADY_EXISTS', `File already exists: "${real}"`);
  }
  if (createDirs) {
    await fsp.mkdir(path.dirname(real), { recursive: true });
    // Re-check after mkdir in case anything surprising occurred.
    assertWorkspacePath(real);
  }
  const bytesWritten = await atomicWriteFile(real, opts.content);
  const lines = opts.content.length === 0 ? 0 : opts.content.split(/\r?\n/).length;
  return { path: real, bytesWritten, created: !existed, lines };
}

export async function fsEdit(opts: FsEditOptions): Promise<FsEditResult> {
  const real = assertWorkspacePath(opts.path);
  if (typeof opts.target !== 'string' || opts.target.length === 0) {
    throw new WorkspaceError('BAD_ARGS', '`target` must be a non-empty string.');
  }
  if (typeof opts.replacement !== 'string') {
    throw new WorkspaceError('BAD_ARGS', '`replacement` must be a string.');
  }
  let st: fs.Stats;
  try {
    st = await fsp.lstat(real);
  } catch {
    throw new WorkspaceError('NOT_FOUND', `File not found: "${real}"`);
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new WorkspaceError('BAD_ARGS', `"${real}" is not a regular file.`);
  }
  if (st.size > MAX_EDIT_BYTES) {
    throw new WorkspaceError('FILE_TOO_LARGE', `File exceeds ${MAX_EDIT_BYTES} byte edit limit.`);
  }
  const buf = await fsp.readFile(real);
  if (buf.includes(0)) {
    throw new WorkspaceError('BINARY_FILE', `Refusing to edit binary file: "${real}"`);
  }
  const orig = buf.toString('utf8');
  const count = orig.split(opts.target).length - 1;
  if (count === 0) {
    throw new WorkspaceError('NOT_FOUND', `Target text not found in "${real}".`);
  }
  if (count > 1 && !opts.replaceAll) {
    throw new WorkspaceError(
      'AMBIGUOUS',
      `Target text matched ${count} times in "${real}". Provide more context or set replaceAll=true.`,
    );
  }
  const updated = opts.replaceAll
    ? orig.split(opts.target).join(opts.replacement)
    : orig.replace(opts.target, () => opts.replacement);
  const bytesWritten = await atomicWriteFile(real, updated);
  return { path: real, replacements: opts.replaceAll ? count : 1, bytesWritten };
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, process.platform === 'win32' ? 'i' : '');
}

export async function fsGrep(opts: FsGrepOptions): Promise<FsGrepResult> {
  const root = assertWorkspacePath(opts.path);
  const pattern = typeof opts.pattern === 'string' ? opts.pattern : '';
  if (!pattern || pattern.length > 256) {
    throw new WorkspaceError('BAD_ARGS', '`pattern` must be 1–256 chars.');
  }
  let rootStat: fs.Stats;
  try {
    rootStat = await fsp.stat(root);
  } catch {
    throw new WorkspaceError('NOT_FOUND', `Path not found: "${root}"`);
  }

  let matcher: (line: string) => boolean;
  if (opts.regex) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, opts.ignoreCase ? 'i' : '');
    } catch (e) {
      throw new WorkspaceError('BAD_ARGS', `Invalid regex: ${e instanceof Error ? e.message : String(e)}`);
    }
    matcher = (line) => re.test(line);
  } else if (opts.ignoreCase) {
    const lower = pattern.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(lower);
  } else {
    matcher = (line) => line.includes(pattern);
  }

  const fileFilter = opts.glob ? globToRegExp(opts.glob.trim()) : null;
  const maxMatches = clamp(opts.maxMatches, DEFAULT_MAX_MATCHES, 1, HARD_MAX_MATCHES);
  const maxFiles = clamp(opts.maxFiles, DEFAULT_MAX_FILES, 1, HARD_MAX_FILES);

  const matches: FsGrepMatch[] = [];
  let filesScanned = 0;
  let truncated = false;

  const scanFile = async (filePath: string): Promise<void> => {
    if (matches.length >= maxMatches || filesScanned >= maxFiles) {
      truncated = true;
      return;
    }
    if (sensitiveReadReason(filePath)) return;
    if (fileFilter && !fileFilter.test(path.basename(filePath))) return;
    let st: fs.Stats;
    try {
      st = await fsp.lstat(filePath);
    } catch {
      return;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_GREP_FILE_BYTES) return;
    filesScanned++;
    let buf: Buffer;
    try {
      buf = await fsp.readFile(filePath);
    } catch {
      return;
    }
    if (buf.includes(0)) return;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (matcher(lines[i])) {
        const text = lines[i].length > MAX_LINE_CHARS ? lines[i].slice(0, MAX_LINE_CHARS - 1) + '…' : lines[i];
        matches.push({ path: filePath, line: i + 1, text });
        if (matches.length >= maxMatches) {
          truncated = true;
          return;
        }
      }
    }
  };

  if (rootStat.isFile()) {
    await scanFile(root);
    return { root, pattern, matches, filesScanned, truncated };
  }

  const stack: string[] = [root];
  while (stack.length > 0 && !truncated) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (truncated) break;
      const full = path.join(dir, ent.name);
      if (sensitiveReadReason(full)) continue;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        await scanFile(full);
      }
    }
  }

  return { root, pattern, matches, filesScanned, truncated };
}
