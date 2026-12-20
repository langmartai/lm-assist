/**
 * Non-elevated cross-platform shell command runner (`shell_exec`).
 *
 * Uses normal Core user privileges (never UAC/elevated), enforces the shared
 * `cwd-allowlist` policy on the resolved realpath, caps execution time (killing
 * the process tree on timeout via `tree-kill`), and bounds stdout/stderr on
 * UTF-8 byte boundaries so large outputs cannot corrupt or overflow responses.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import treeKill from 'tree-kill';
import { describeCwdPolicy, isCwdAllowed } from '../utils/cwd-allowlist';
import { WorkspaceError, type ShellExecOptions, type ShellExecResult } from './types';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;

function clamp(raw: unknown, def: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** Resolve and validate a working directory against the shared cwd allowlist. */
export function resolveAllowedCwd(rawCwd?: string): string {
  const candidate = rawCwd && String(rawCwd).trim() ? path.resolve(String(rawCwd).trim()) : os.homedir();
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new WorkspaceError('NOT_FOUND', `Working directory does not exist: "${candidate}"`);
  }
  const st = fs.statSync(real);
  if (!st.isDirectory()) {
    throw new WorkspaceError('BAD_ARGS', `Working directory is not a directory: "${real}"`);
  }
  if (!isCwdAllowed(real)) {
    throw new WorkspaceError(
      'CWD_NOT_ALLOWED',
      `Working directory "${real}" is outside the allowed roots: ${describeCwdPolicy()}`,
    );
  }
  return real;
}

function resolveShell(requested?: string): { name: string; bin: string; args: (cmd: string) => string[]; verbatim?: boolean } {
  const isWin = process.platform === 'win32';
  const pick = (requested || '').trim().toLowerCase() || (isWin ? 'powershell' : 'bash');
  switch (pick) {
    case 'powershell':
      return {
        name: 'powershell',
        bin: isWin ? 'powershell.exe' : 'pwsh',
        // Preserve native command exit codes (PowerShell -Command otherwise collapses non-zero native exits to 1).
        args: (cmd) => [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `${cmd}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`,
        ],
      };
    case 'cmd':
      if (!isWin) throw new WorkspaceError('BAD_ARGS', 'shell="cmd" is Windows-only.');
      return {
        name: 'cmd',
        bin: 'cmd.exe',
        args: (cmd) => ['/d', '/s', '/c', `"${cmd}"`],
        verbatim: true,
      };
    case 'bash':
      return {
        name: 'bash',
        bin: 'bash',
        args: (cmd) => (isWin ? ['-c', cmd] : ['-lc', cmd]),
      };
    case 'sh':
      return {
        name: 'sh',
        bin: 'sh',
        args: (cmd) => ['-c', cmd],
      };
    default:
      throw new WorkspaceError('BAD_ARGS', `Unsupported shell "${pick}". Use powershell|cmd|bash|sh.`);
  }
}

class BoundedBuffer {
  private chunks: Buffer[] = [];
  private total = 0;
  truncated = false;
  constructor(private readonly cap: number) {}
  push(chunk: Buffer): void {
    if (this.total >= this.cap) {
      this.truncated = true;
      return;
    }
    const remaining = this.cap - this.total;
    if (chunk.length <= remaining) {
      this.chunks.push(chunk);
      this.total += chunk.length;
    } else {
      this.chunks.push(chunk.subarray(0, remaining));
      this.total += remaining;
      this.truncated = true;
    }
  }
  toString(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

export async function shellExec(opts: ShellExecOptions): Promise<ShellExecResult> {
  const command = typeof opts.command === 'string' ? opts.command : '';
  if (!command.trim()) {
    throw new WorkspaceError('BAD_ARGS', '`command` is required.');
  }
  const cwd = resolveAllowedCwd(opts.cwd);
  const sh = resolveShell(opts.shell);
  const timeoutMs = clamp(opts.timeoutMs, DEFAULT_TIMEOUT_MS, 1000, MAX_TIMEOUT_MS);
  const maxBytes = clamp(opts.maxOutputBytes, DEFAULT_MAX_BYTES, 1024, MAX_OUTPUT_BYTES);

  const stdoutBuf = new BoundedBuffer(maxBytes);
  const stderrBuf = new BoundedBuffer(maxBytes);
  const t0 = Date.now();
  let timedOut = false;

  return new Promise<ShellExecResult>((resolve, reject) => {
    let settled = false;
    const child = spawn(sh.bin, sh.args(command), {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: sh.verbatim === true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        treeKill(child.pid, 'SIGKILL', () => { /* best effort */ });
      } else {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (d: Buffer) => stdoutBuf.push(d));
    child.stderr?.on('data', (d: Buffer) => stderrBuf.push(d));

    child.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new WorkspaceError('EXEC_FAILED', `Failed spawning ${sh.bin}: ${err.message}`));
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        exitCode: code,
        signal: signal || null,
        stdout: stdoutBuf.toString(),
        stderr: stderrBuf.toString(),
        truncated: stdoutBuf.truncated || stderrBuf.truncated,
        timedOut,
        durationMs: Date.now() - t0,
        shell: sh.name,
        cwd,
      });
    });
  });
}
