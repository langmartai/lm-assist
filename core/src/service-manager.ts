/**
 * Cross-platform Service Manager for lm-assist
 *
 * Pure Node.js replacement for core.sh — works on Windows, macOS, and Linux
 * without requiring bash. Uses existing deps: tree-kill, find-process.
 */

import { spawn, execSync, execFileSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';
import * as os from 'os';
import { rotateNow } from './utils/log-rotate';
import { readTmuxServerPid, describeTmuxServerChange, type TmuxServerChange } from './terminal/tmux-server-guard';
import { planWindowsStart, windowsDriveHealth, describeRedirectOutcome, INTERACTIVE_TASK, type WindowsStartFacts } from './windows-session-guard';
import {
  callComponentAction,
  computeBuildFingerprint,
  detectBuildChanges,
  fetchComponents,
  planSmartRestart,
  probeCoreHealth,
  readApiToken,
  readRuntimeFingerprint,
  resolveLiveCoreDistDir,
  writeRuntimeFingerprint,
  type BuildChanges,
  type ComponentActionResult,
  type CoreHealthInfo,
  type ParsedLifecycleScope,
  type RemoteComponentView,
  type SmartRestartPlan,
} from './lifecycle-scope';

// ─── Paths ──────────────────────────────────────────────────

const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..');

function findNpmPackage(): string | null {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'lm-assist'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'lm-assist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'core', 'dist', 'cli.js'))) {
      return candidate;
    }
  }
  return null;
}

/** Always returns the npm package path (prod). Dev mode no longer switches this. */
function getRepoRoot(): string {
  if (DEFAULT_REPO_ROOT.includes('node_modules')) {
    return DEFAULT_REPO_ROOT;
  }
  return findNpmPackage() || DEFAULT_REPO_ROOT;
}

/** Centralized runtime dir for PID files and logs — consistent regardless of npm vs repo */
function getRuntimeDir(): string {
  const dir = path.join(os.homedir(), '.cache', 'lm-assist');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getCoreDir(): string { return path.join(getRepoRoot(), 'core'); }
function getWebDir(): string { return path.join(getRepoRoot(), 'web'); }
function getCliJs(): string { return path.join(getCoreDir(), 'dist', 'cli.js'); }

// Prod PID/log files
function getCorePidFile(): string { return path.join(getRuntimeDir(), 'core-prod.pid'); }
function getWebPidFile(): string { return path.join(getRuntimeDir(), 'web-prod.pid'); }
function getCoreLog(): string { return path.join(getRuntimeDir(), 'core-prod.log'); }
function getWebLog(): string { return path.join(getRuntimeDir(), 'web-prod.log'); }

// Dev PID/log files
function getDevCorePidFile(): string { return path.join(getRuntimeDir(), 'core-dev.pid'); }
function getDevWebPidFile(): string { return path.join(getRuntimeDir(), 'web-dev.pid'); }
function getDevCoreLog(): string { return path.join(getRuntimeDir(), 'core-dev.log'); }
function getDevWebLog(): string { return path.join(getRuntimeDir(), 'web-dev.log'); }

/** Migrate old PID/log files (core.pid → core-prod.pid, etc.) on first access */
function migrateRuntimeFiles(): void {
  const dir = getRuntimeDir();
  const renames: [string, string][] = [
    ['core.pid', 'core-prod.pid'],
    ['web.pid', 'web-prod.pid'],
    ['core.log', 'core-prod.log'],
    ['web.log', 'web-prod.log'],
  ];
  for (const [oldName, newName] of renames) {
    const oldPath = path.join(dir, oldName);
    const newPath = path.join(dir, newName);
    try {
      if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
        fs.renameSync(oldPath, newPath);
      }
    } catch {
      // Non-fatal
    }
  }
}

// Run migration on module load
migrateRuntimeFiles();

// ─── Config ──────────────────────────────────────────────────

export interface ServiceConfig {
  apiPort?: number;
  webPort?: number;
  projectPath?: string;
  /** Optional launch mode override for Core (`'kernel'` runs `cli.js kernel --connect-hub`). */
  mode?: 'auto' | 'kernel' | 'legacy';
}

function loadEnv(rootDir?: string): Record<string, string> {
  const envFile = path.join(rootDir || getRepoRoot(), '.env');
  const vars: Record<string, string> = {};
  try {
    const content = fs.readFileSync(envFile, 'utf-8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      // Strip surrounding quotes
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch {
    // .env is optional
  }
  return vars;
}

/** Default prod ports (getRepoRoot always returns npm path now) */
function getDefaultPorts(): { api: string; web: string } {
  const repoRoot = getRepoRoot();
  const isDevRepo = !repoRoot.includes('node_modules');
  return isDevRepo ? { api: '3200', web: '3948' } : { api: '3100', web: '3848' };
}

const DEV_API_PORT = 3200;
const DEV_WEB_PORT = 3948;

function getConfig(cfg?: ServiceConfig) {
  const env = loadEnv();
  const defaults = getDefaultPorts();
  return {
    apiPort: cfg?.apiPort || parseInt(process.env.API_PORT || env.API_PORT || defaults.api, 10),
    webPort: cfg?.webPort || parseInt(process.env.WEB_PORT || env.WEB_PORT || defaults.web, 10),
    projectPath: cfg?.projectPath || process.env.LM_ASSIST_PROJECT || env.LM_ASSIST_PROJECT || os.homedir(),
  };
}

// ─── Port / Health Utilities ──────────────────────────────────────────────────

function checkPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(2000);
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
    sock.connect(port, '127.0.0.1');
  });
}

/**
 * The Windows session a SPECIFIC pid runs in. `null` = unknown.
 *
 * `status` must ask about the RUNNING CORE, not about itself: run over SSH the
 * CLI always sits in session 0 while Core may be correctly in session 1, so
 * probing `$PID` there reports the wrong process entirely.
 */
function windowsSessionOfPid(pid: number): number | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('powershell',
      ['-NoProfile', '-Command', `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).SessionId`],
      { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const n = parseInt(String(out).trim(), 10);
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * Probe the Windows session layout in ONE PowerShell call.
 *
 * Memoized: a process never changes Windows session, and the interactive session
 * / task registration do not change between a start and its own status line.
 */
let winFactsCache: WindowsStartFacts | null = null;
function windowsStartFacts(): WindowsStartFacts {
  if (winFactsCache) return winFactsCache;
  if (process.platform !== 'win32') {
    winFactsCache = { isWindows: false, mySessionId: null, interactiveSessionId: null, taskName: null };
    return winFactsCache;
  }
  let mySessionId: number | null = null;
  let interactiveSessionId: number | null = null;
  let taskName: string | null = null;
  try {
    // explorer.exe only runs in an interactive desktop session, so its SessionId
    // is the cheapest reliable "is anyone logged on, and where".
    const ps = '$me=(Get-Process -Id $PID).SessionId; '
      + '$ex=(Get-Process explorer -ErrorAction SilentlyContinue | Select-Object -First 1).SessionId; '
      + `$t=(Get-ScheduledTask -TaskName ${INTERACTIVE_TASK} -ErrorAction SilentlyContinue).TaskName; `
      + 'ConvertTo-Json @{ me=$me; ex=$ex; task=$t } -Compress';
    // execFileSync with an argv array — no shell, so nothing here is re-parsed
    // for metacharacters and the script needs no quote-escaping dance.
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps],
      { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const j = JSON.parse(String(out).trim()) as { me?: number; ex?: number; task?: string };
    if (typeof j.me === 'number') mySessionId = j.me;
    if (typeof j.ex === 'number') interactiveSessionId = j.ex;
    if (typeof j.task === 'string' && j.task) taskName = j.task;
  } catch {
    // Unknown, and the planner treats unknown as "do not block".
  }
  winFactsCache = { isWindows: true, mySessionId, interactiveSessionId, taskName };
  return winFactsCache;
}

function isManagedBySystemd(unit: string): boolean {
  if (process.platform === 'win32') return false;
  const q = (cmd: string): string => {
    try {
      return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (e: any) {
      return ((e && e.stdout) || '').toString().trim();
    }
  };
  const active = q(`systemctl is-active ${unit}`);
  if (active === 'active' || active === 'activating') return true;
  const enabled = q(`systemctl is-enabled ${unit}`);
  return enabled === 'enabled' || enabled === 'enabled-runtime' || enabled === 'static';
}

async function checkHealth(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForHealth(port: number, timeoutMs: number = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealth(port)) return true;
    await sleep(2000);
  }
  return false;
}

async function waitForPort(port: number, timeoutMs: number = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkPort(port)) return true;
    await sleep(2000);
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── PID Management ──────────────────────────────────────────────────

function readPid(pidFile: string): number | null {
  try {
    const pid = parseInt(fs.readFileSync(pidFile, 'utf-8').trim(), 10);
    return isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

function writePid(pidFile: string, pid: number): void {
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, String(pid), 'utf-8');
}

function removePid(pidFile: string): void {
  try {
    fs.unlinkSync(pidFile);
  } catch {
    // ignore
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function killByPid(pid: number): Promise<void> {
  try {
    const treeKill = require('tree-kill') as (pid: number, signal?: string, callback?: (err?: Error) => void) => void;
    await new Promise<void>((resolve) => {
      treeKill(pid, 'SIGTERM', (err) => {
        if (err) {
          treeKill(pid, 'SIGKILL', () => resolve());
        } else {
          resolve();
        }
      });
    });
  } catch {
    // tree-kill failed — use process.kill directly (works on Windows unlike taskkill from Git Bash)
    try { process.kill(pid, 'SIGTERM'); } catch { /* already dead */ }
  }
  // Verify the process is actually dead
  if (isPidAlive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
  }
}

/**
 * Who is actually LISTENING on this port? `null` when nothing is, or on failure.
 *
 * 🔴 Not the PID FILE. The file only reflects a Core the CLI started; a Core
 * launched any other way — the scheduled task, a bare `node cli.js`, whatever
 * someone did by hand — leaves it stale. Those are exactly the Cores the
 * session-0 warning exists for, so resolving from the port is the only reading
 * that is true regardless of how Core got there.
 */
async function pidOnPort(port: number): Promise<number | null> {
  try {
    const fpModule = require('find-process');
    const findProcess = (fpModule.default || fpModule) as (type: string, value: number) => Promise<Array<{ pid: number }>>;
    const list = await findProcess('port', port);
    return list.length && typeof list[0].pid === 'number' ? list[0].pid : null;
  } catch {
    return null;
  }
}

async function killByPort(port: number): Promise<void> {
  try {
    const fpModule = require('find-process');
    const findProcess = (fpModule.default || fpModule) as (type: string, value: number) => Promise<Array<{ pid: number }>>;
    const list = await findProcess('port', port);
    for (const proc of list) {
      await killByPid(proc.pid);
    }
  } catch {
    // find-process failed — use process.kill with netstat-parsed PIDs on Windows
    if (process.platform === 'win32') {
      killByPortNetstat(port);
    }
  }
}

/** Windows fallback: find PIDs by port using netstat, kill with process.kill */
function killByPortNetstat(port: number): void {
  try {
    const output = execSync(`netstat -ano`, { encoding: 'utf-8', timeout: 5000 });
    const pids = new Set<number>();
    for (const line of output.split('\n')) {
      if (line.includes(`:${port}`) && line.includes('LISTENING')) {
        const parts = line.trim().split(/\s+/);
        const pid = parseInt(parts[parts.length - 1], 10);
        if (pid > 0) pids.add(pid);
      }
    }
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
    }
  } catch { /* netstat failed */ }
}

/** Find the PID of a process listening on a given port (used on Windows to resolve actual node PID) */
async function findPidByPort(port: number): Promise<number | null> {
  try {
    const fpModule = require('find-process');
    const findProcess = (fpModule.default || fpModule) as (type: string, value: number) => Promise<Array<{ pid: number }>>;
    const list = await findProcess('port', port);
    if (list.length > 0) return list[0].pid;
  } catch {
    // Fallback: parse netstat
    try {
      const output = execSync('netstat -ano', { encoding: 'utf-8', timeout: 5000 });
      for (const line of output.split('\n')) {
        if (line.includes(`:${port}`) && line.includes('LISTENING')) {
          const parts = line.trim().split(/\s+/);
          const pid = parseInt(parts[parts.length - 1], 10);
          if (pid > 0) return pid;
        }
      }
    } catch { /* netstat failed */ }
  }
  return null;
}

// ─── Spawn Helpers ──────────────────────────────────────────────────

function spawnDetached(
  command: string,
  args: string[],
  logFile: string,
  env?: Record<string, string>,
  cwd?: string,
): ChildProcess {
  // Cap the log before (re)attaching to it. The old process is dead, so nothing
  // holds the file — a plain rewrite works on every platform (the in-process
  // rotator can't truncate Windows' cmd append handle, so this start-time pass is
  // what bounds the log there). Keeps the recent tail; best-effort.
  try { rotateNow(logFile); } catch { /* never block startup on log rotation */ }

  // On Windows, detached processes still get killed when an SSH session closes
  // because they remain in the session's Job Object. Use WMI to spawn outside the job.
  if (process.platform === 'win32') {
    return spawnDetachedWin32(command, args, logFile, env, cwd);
  }

  const logFd = fs.openSync(logFile, 'a');
  const child = spawn(command, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: { ...process.env, ...env },
    cwd: cwd || getRepoRoot(),
  });
  child.on('error', () => {}); // prevent unhandled rejection on spawn failure
  child.unref();
  // Close the fd in the parent so we don't hold the file open
  fs.closeSync(logFd);
  return child;
}

/**
 * Windows-specific detached spawn using WMI.
 *
 * On Windows, SSH (OpenSSH) tracks spawned processes via a Job Object and kills
 * them all when the session closes — even with detached: true. WMI's Win32_Process.Create()
 * spawns the process via the WMI service (outside the SSH session's job), so it survives.
 *
 * Creates a temporary .cmd wrapper that sets env vars, changes dir, and redirects output,
 * then launches it via WMI. Falls back to regular spawn if WMI is unavailable.
 */
function spawnDetachedWin32(
  command: string,
  args: string[],
  logFile: string,
  env?: Record<string, string>,
  cwd?: string,
): ChildProcess {
  const workDir = cwd || getRepoRoot();
  const batchFile = path.join(getRuntimeDir(), `lm-start-${Date.now()}.cmd`);

  // Build batch file: set env, cd, run command, self-delete
  const lines: string[] = ['@echo off'];
  if (env) {
    for (const [key, val] of Object.entries(env)) {
      lines.push(`set "${key}=${val}"`);
    }
  }
  lines.push(`cd /d "${workDir}"`);
  const cmdLine = `"${command}" ${args.map(a => `"${a}"`).join(' ')}`;
  lines.push(`${cmdLine} >> "${logFile}" 2>&1`);
  // Self-delete the batch file after the process exits
  lines.push(`(goto) 2>nul & del "%~f0"`);
  fs.writeFileSync(batchFile, lines.join('\r\n'), 'utf-8');

  // Try WMI to spawn outside the SSH session's job object.
  // All inputs are internal paths (getRuntimeDir, logFile, etc.) — not user-supplied.
  try {
    const escapedBatch = batchFile.replace(/\\/g, '\\\\').replace(/'/g, "''");
    const psCmd = `$r = ([wmiclass]'Win32_Process').Create('cmd.exe /c ""${escapedBatch}""'); if($r.ReturnValue -eq 0){ $r.ProcessId } else { throw 'WMI Create failed' }`;
    const output = execSync(`powershell -NoProfile -NonInteractive -Command "${psCmd}"`, {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 15000,
    });
    const pid = parseInt(output.trim(), 10);
    // Return a duck-typed object with pid (startCore/startWeb only use child.pid)
    return { pid: isNaN(pid) ? undefined : pid } as any;
  } catch {
    // WMI unavailable — fall back to regular detached spawn (may not survive SSH close)
    try { fs.unlinkSync(batchFile); } catch { /* ignore */ }
    const logFd = fs.openSync(logFile, 'a');
    const child = spawn(command, args, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      env: { ...process.env, ...env },
      cwd: workDir,
    });
    child.on('error', () => {});
    child.unref();
    fs.closeSync(logFd);
    return child;
  }
}

// ─── Start Functions ──────────────────────────────────────────────────

/**
 * Start Core through the interactive scheduled task, then PROVE where it landed.
 *
 * Session 0 can trigger a task, and the task's principal decides the session — so
 * an SSH `lm-assist start` can self-correct instead of just printing advice.
 * The verification is the point: `schtasks` returning SUCCESS only means the task
 * was triggered, never that Core came up, and certainly not that it came up
 * somewhere it can drive from.
 */
async function startCoreViaInteractiveTask(
  plan: { taskName?: string; message: string | null }, apiPort: number,
): Promise<{ success: boolean; message: string }> {
  const task = plan.taskName ?? INTERACTIVE_TASK;
  if (plan.message) console.log(`  ${plan.message}`);
  try {
    execFileSync('schtasks', ['/run', '/tn', task],
      { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch (e) {
    return { success: false, message: `could not trigger "${task}": ${(e as Error).message}. Run \`schtasks /run /tn ${task}\` manually.` };
  }
  const healthy = await waitForHealth(apiPort, 60_000);
  const livePid = healthy ? await pidOnPort(apiPort) : null;
  return describeRedirectOutcome(healthy, livePid ? windowsSessionOfPid(livePid) : null, task);
}

function resolveLaunchSubcommand(
  coreDir: string,
  requestedMode?: 'auto' | 'kernel' | 'legacy',
): 'kernel' | 'serve' {
  const mode = requestedMode && requestedMode !== 'auto'
    ? requestedMode
    : (process.env.LM_ASSIST_MODE === 'kernel' ? 'kernel' : 'legacy');
  if (mode === 'kernel' && fs.existsSync(path.join(coreDir, 'dist', 'kernel', 'index.js'))) {
    return 'kernel';
  }
  return 'serve';
}

async function recordRuntimeFingerprintForEnv(
  envKind: 'prod' | 'dev',
  apiPort: number,
  rootDir: string,
  parts?: { kernel?: boolean; nonKernel?: boolean; web?: boolean },
): Promise<void> {
  try {
    const health = await probeCoreHealth(apiPort);
    if (!health) return;
    const { coreDistDir, coreSrcDir } = resolveLiveCoreDistDir(health, rootDir);
    const webDir = path.join(rootDir, 'web');
    const fp = computeBuildFingerprint({ coreDistDir, coreSrcDir, webDir });
    const coreStartedAtMs = health.uptimeMs !== null ? Date.now() - health.uptimeMs : null;
    const existing = readRuntimeFingerprint(envKind);
    const sameCore =
      existing !== null &&
      ((existing.corePid !== null && health.pid !== null && existing.corePid === health.pid) ||
        (existing.coreStartedAtMs !== null && coreStartedAtMs !== null && Math.abs(existing.coreStartedAtMs - coreStartedAtMs) <= 10_000));

    // When only a subset of the system was restarted (e.g. only non-kernel workers or Web),
    // preserve the existing hashes for slices that were NOT restarted so pending changes are
    // never silently masked.
    if (parts && (!parts.kernel || !parts.nonKernel || !parts.web)) {
      if (!sameCore || !existing) {
        // Without a matching baseline for the still-running kernel, skip recording rather
        // than stamping un-restarted kernel files as live.
        return;
      }
      writeRuntimeFingerprint(envKind, {
        ...existing,
        nonKernelHash: parts.nonKernel ? fp.nonKernelHash : existing.nonKernelHash,
        webBuildId: parts.web ? fp.webBuildId : existing.webBuildId,
        coreHash: (parts.kernel && parts.nonKernel) ? fp.coreHash : existing.coreHash,
        recordedAt: new Date().toISOString(),
      });
      return;
    }

    writeRuntimeFingerprint(envKind, {
      version: 1,
      envKind,
      corePid: health.pid,
      coreStartedAtMs,
      coreDistDir,
      webDir,
      kernelHash: fp.kernelHash,
      nonKernelHash: fp.nonKernelHash,
      coreHash: fp.coreHash,
      webBuildId: fp.webBuildId,
      recordedAt: new Date().toISOString(),
    });
  } catch { /* best effort */ }
}

export async function startCore(config?: ServiceConfig): Promise<{ success: boolean; message: string }> {
  const { apiPort, webPort, projectPath } = getConfig(config);

  // Already running?
  if (await checkHealth(apiPort)) {
    return { success: true, message: `Core API already running on port ${apiPort}` };
  }

  // Not health-responsive yet. If a systemd unit manages lm-assist on this host, defer to it
  // rather than spawn a competing CLI instance: the systemd service runs `serve` directly with
  // no PID file, so it is invisible to the health check above during its startup/restart window,
  // and a second instance crash-loops on EADDRINUSE.
  if (isManagedBySystemd('lm-assist')) {
    return { success: false, message: `lm-assist core is managed by systemd ('lm-assist.service') - use \`sudo systemctl restart lm-assist\` instead of the CLI (running both spawns a duplicate that crash-loops on EADDRINUSE).` };
  }
  // The Windows counterpart. Its failure mode is the opposite of the systemd one:
  // nothing crashes, Core just silently cannot drive anything (Session 0 isolation).
  const winPlan = planWindowsStart(windowsStartFacts());
  if (winPlan.action === 'redirect') return await startCoreViaInteractiveTask(winPlan, apiPort);
  if (winPlan.action === 'refuse') return { success: false, message: winPlan.message! };
  if (winPlan.action === 'warn') console.warn(winPlan.message);
  // Port held by some other (non-systemd) instance - don't spawn a duplicate.
  if (await checkPort(apiPort)) {
    return { success: true, message: `Core API already running on port ${apiPort} (another instance holds the port).` };
  }

  // Check if cli.js exists
  if (!fs.existsSync(getCliJs())) {
    return { success: false, message: `Core not built. Run: npm run build:core (cli.js not found at ${getCliJs()})` };
  }

  // Build environment variables to forward
  const forwardEnv: Record<string, string> = {};
  const dotenv = loadEnv();
  const envKeys = ['ANTHROPIC_API_KEY', 'TIER_AGENT_HUB_URL', 'TIER_AGENT_API_KEY', 'API_PORT', 'WEB_PORT', 'LM_HTTPS', 'LM_HTTPS_PORT'];
  for (const key of envKeys) {
    const val = process.env[key] || dotenv[key];
    if (val) forwardEnv[key] = val;
  }
  // The voice relay's tuning knobs (VOICE_CHROME_IDLE_MS, VOICE_CHROME_SETTLE_MS,
  // VOICE_PRIMED_PAGE, …) are read by Core at runtime, so they must reach the CHILD.
  // Forwarded by PREFIX rather than by name: this list silently dropped anything not
  // spelled out, so a knob set in .env looked applied but never was (a 4h idle timeout
  // set to stop the voice browser being torn down had no effect at all).
  for (const [key, val] of Object.entries({ ...dotenv, ...process.env })) {
    if (key.startsWith('VOICE_') && val) forwardEnv[key] = String(val);
    // Harness provider fallback (LM_HARNESS_BASE_URL / _API_KEY / _MODEL) — also by
    // PREFIX, for the same reason as VOICE_ above.
    if (key.startsWith('LM_HARNESS_') && val) forwardEnv[key] = String(val);
  }
  forwardEnv.API_PORT = String(apiPort);
  // The HTTPS terminator (LM_HTTPS=1) proxies to the web port — make sure the core
  // process knows the actual one even when only defaults are in play.
  if (!forwardEnv.WEB_PORT) forwardEnv.WEB_PORT = String(webPort);

  const subcommand = resolveLaunchSubcommand(getCoreDir(), config?.mode);
  const cliArgs = subcommand === 'kernel'
    ? [getCliJs(), 'kernel', '--port', String(apiPort), '--connect-hub']
    : [getCliJs(), 'serve', '--port', String(apiPort), '--project', projectPath];
  if (subcommand === 'kernel') {
    forwardEnv.ASSIST_WEB_PORT = String(webPort);
    forwardEnv.LM_KERNEL_CONNECT_HUB = 'true';
  }

  const child = spawnDetached(
    process.execPath,
    cliArgs,
    getCoreLog(),
    forwardEnv,
    getCoreDir(),
  );

  if (child.pid) {
    writePid(getCorePidFile(), child.pid);
  }

  // Poll for health
  const healthy = await waitForHealth(apiPort, 30_000);
  if (healthy) {
    // On Windows WMI spawn, the initial PID is cmd.exe — resolve actual node PID by port
    if (process.platform === 'win32') {
      const nodePid = await findPidByPort(apiPort);
      if (nodePid) writePid(getCorePidFile(), nodePid);
    }
    await recordRuntimeFingerprintForEnv('prod', apiPort, getRepoRoot());
    const label = subcommand === 'kernel' ? 'Core Kernel (lm-kernel)' : 'Core API';
    return { success: true, message: `${label} started on port ${apiPort}` };
  }
  return { success: false, message: `Core API did not become healthy within 30s. Check ${getCoreLog()}` };
}

export type StandaloneAssetLinkStatus = 'created' | 'linked' | 'replaced' | 'skipped' | 'error';

function removeLinkEntry(linkPath: string): void {
  try {
    fs.unlinkSync(linkPath);
  } catch {
    // On some Windows environments, removing a junction requires rmdir rather than unlink.
    fs.rmdirSync(linkPath);
  }
}

function sameRealPath(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * Ensures `dest` inside Next.js standalone output is a directory link (junction
 * on Windows, symlink elsewhere) pointing at `src`.
 *
 * Unlike a simple `!fs.existsSync(dest)` check, this replaces:
 *   - stale plain directories left behind by upgrades or partial copies, and
 *   - broken or mis-targeted symlinks/junctions.
 *
 * Uses a rename-then-link swap with rollback so `dest` is never left missing
 * if link creation fails.
 */
export function ensureStandaloneAssetLink(
  src: string,
  dest: string,
  platform: NodeJS.Platform = process.platform,
): StandaloneAssetLinkStatus {
  if (!fs.existsSync(src)) return 'skipped';

  const linkType = platform === 'win32' ? 'junction' : 'dir';
  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(dest);
  } catch (err: any) {
    if (err?.code !== 'ENOENT') return 'error';
  }

  if (!stat) {
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.symlinkSync(src, dest, linkType);
      return 'created';
    } catch {
      return 'error';
    }
  }

  if (stat.isSymbolicLink()) {
    if (sameRealPath(dest, src)) return 'linked';
    try {
      removeLinkEntry(dest);
      fs.symlinkSync(src, dest, linkType);
      return 'replaced';
    } catch {
      return 'error';
    }
  }

  // Guard against src and dest resolving to the same directory.
  if (sameRealPath(dest, src)) return 'linked';

  const backup = `${dest}.lm-bak-${process.pid}-${Date.now()}`;
  try {
    fs.renameSync(dest, backup);
  } catch {
    return 'error';
  }

  try {
    fs.symlinkSync(src, dest, linkType);
  } catch {
    try {
      fs.renameSync(backup, dest);
    } catch {
      // Leave backup in place rather than deleting the only remaining copy.
    }
    return 'error';
  }

  try {
    fs.rmSync(backup, { recursive: true, force: true });
  } catch {
    // Non-fatal: link is already active.
  }
  return 'replaced';
}

export async function startWeb(config?: ServiceConfig): Promise<{ success: boolean; message: string }> {
  const { webPort } = getConfig(config);

  // Already running?
  if (await checkPort(webPort)) {
    return { success: true, message: `Web already running on port ${webPort}` };
  }

  // Try standalone server first (preferred for npm installs)
  const standaloneServer = path.join(getWebDir(), '.next', 'standalone', 'web', 'server.js');
  const hasStandalone = fs.existsSync(standaloneServer);

  if (!hasStandalone && !fs.existsSync(path.join(getWebDir(), '.next'))) {
    return { success: false, message: `Web not built. Run: npm run build:web (.next not found)` };
  }

  const { apiPort } = getConfig(config);
  const dotenv = loadEnv();
  const webEnv: Record<string, string> = {
    PORT: String(webPort),
    HOSTNAME: '0.0.0.0',
    NEXT_PUBLIC_LOCAL_API_PORT: String(apiPort),
    // Read at REQUEST time by web/src/app/layout.tsx and injected as
    // window.__LM_LOCAL_API_PORT__ so one build can serve both prod (:3100)
    // and dev (:3200). Without this the client falls back to the BUILD-time
    // baked NEXT_PUBLIC_LOCAL_API_PORT and a dev web would talk to the prod
    // core (wrong platform). Must be set per-instance.
    LM_LOCAL_API_PORT: String(apiPort),
  };
  // Forward relevant env vars
  for (const key of ['NEXT_PUBLIC_LOCAL_API_PORT', 'GATEWAY_TYPE1_URL']) {
    const val = process.env[key] || dotenv[key];
    if (val) webEnv[key] = val;
  }

  let child: ChildProcess;

  if (hasStandalone) {
    // Link static and public assets into standalone dir (standalone doesn't bundle them)
    // and replace stale plain directories or broken/mis-targeted links after upgrades.
    ensureStandaloneAssetLink(
      path.join(getWebDir(), '.next', 'static'),
      path.join(getWebDir(), '.next', 'standalone', 'web', '.next', 'static'),
    );
    ensureStandaloneAssetLink(
      path.join(getWebDir(), 'public'),
      path.join(getWebDir(), '.next', 'standalone', 'web', 'public'),
    );

    child = spawnDetached(process.execPath, [standaloneServer], getWebLog(), webEnv, getWebDir());
  } else {
    // Fallback: npx next start
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    child = spawnDetached(npxCmd, ['next', 'start', '-p', String(webPort)], getWebLog(), webEnv, getWebDir());
  }

  if (child.pid) {
    writePid(getWebPidFile(), child.pid);
  }

  // Poll for port
  const ready = await waitForPort(webPort, 30_000);
  if (ready) {
    // On Windows WMI spawn, the initial PID is cmd.exe — resolve actual node PID by port
    if (process.platform === 'win32') {
      const nodePid = await findPidByPort(webPort);
      if (nodePid) writePid(getWebPidFile(), nodePid);
    }
    await recordRuntimeFingerprintForEnv('prod', apiPort, getRepoRoot());
    return { success: true, message: `Web started on port ${webPort}` };
  }
  return { success: false, message: `Web did not start within 30s. Check ${getWebLog()}` };
}

export async function startAll(config?: ServiceConfig): Promise<{ core: { success: boolean; message: string }; web: { success: boolean; message: string } }> {
  const coreResult = await startCore(config);
  const webResult = await startWeb(config);
  return { core: coreResult, web: webResult };
}

// ─── Stop Functions ──────────────────────────────────────────────────

export async function stopCore(config?: ServiceConfig): Promise<{ success: boolean; message: string }> {
  const { apiPort } = getConfig(config);

  let stopped = false;

  // Kill by PID file
  const pid = readPid(getCorePidFile());
  if (pid && isPidAlive(pid)) {
    await killByPid(pid);
    stopped = true;
    await sleep(1000);
  }

  // Kill anything still on the port
  if (await checkPort(apiPort)) {
    await killByPort(apiPort);
    stopped = true;
    await sleep(1000);
  }

  // Final verification: if port is still open, use taskkill fallback (Windows)
  if (stopped && await checkPort(apiPort) && process.platform === 'win32') {
    killByPortNetstat(apiPort);
    await sleep(1000);
  }

  removePid(getCorePidFile());

  if (stopped) {
    const stillRunning = await checkPort(apiPort);
    if (stillRunning) {
      return { success: false, message: `Core API stop attempted but port ${apiPort} is still in use` };
    }
    return { success: true, message: 'Core API stopped' };
  }
  return { success: true, message: 'Core API was not running' };
}

export async function stopWeb(config?: ServiceConfig): Promise<{ success: boolean; message: string }> {
  const { webPort } = getConfig(config);

  let stopped = false;

  // Kill by PID file
  const pid = readPid(getWebPidFile());
  if (pid && isPidAlive(pid)) {
    await killByPid(pid);
    stopped = true;
    await sleep(1000);
  }

  // Kill anything still on the port
  if (await checkPort(webPort)) {
    await killByPort(webPort);
    stopped = true;
    await sleep(1000);
  }

  // Final verification: if port is still open, use taskkill fallback (Windows)
  if (stopped && await checkPort(webPort) && process.platform === 'win32') {
    killByPortNetstat(webPort);
    await sleep(1000);
  }

  removePid(getWebPidFile());

  if (stopped) {
    const stillRunning = await checkPort(webPort);
    if (stillRunning) {
      return { success: false, message: `Web stop attempted but port ${webPort} is still in use` };
    }
    return { success: true, message: 'Web stopped' };
  }
  return { success: true, message: 'Web was not running' };
}

export async function stopAll(config?: ServiceConfig): Promise<{ core: { success: boolean; message: string }; web: { success: boolean; message: string } }> {
  const webResult = await stopWeb(config);
  const coreResult = await stopCore(config);
  return { core: coreResult, web: webResult };
}

// ─── Status ──────────────────────────────────────────────────

export interface ServiceStatus {
  core: { running: boolean; healthy: boolean; port: number; pid: number | null };
  web: { running: boolean; port: number; pid: number | null };
  /** Present and false ONLY when Core cannot drive sessions (Windows session 0). */
  driveable?: boolean;
  /** Why driving is impossible, and how to fix it. Set with `driveable:false`. */
  driveWarning?: string | null;
}

export async function status(config?: ServiceConfig): Promise<ServiceStatus> {
  const { apiPort, webPort } = getConfig(config);

  const coreRunning = await checkPort(apiPort);
  const coreHealthy = coreRunning ? await checkHealth(apiPort) : false;
  const corePid = readPid(getCorePidFile());

  const webRunning = await checkPort(webPort);
  const webPid = readPid(getWebPidFile());

  // The PERSISTENT half of the session-0 guard. The start-time refusal is seen
  // once, by whoever ran the command; a Core already running in session 0 looks
  // perfectly healthy forever. Surfacing it here is how the next person finds out.
  //
  // 🔴 Ask about the RUNNING CORE's session, not this process's. Run over SSH the
  // CLI is always in session 0 while Core may be correctly in session 1 — probing
  // ourselves would warn on a healthy node and stay silent on a stranded one.
  const base = windowsStartFacts();
  // Resolve the Core pid from the PORT, not the pid file — see pidOnPort. A Core
  // started outside the CLI (scheduled task, bare node) leaves the file stale,
  // and those are precisely the ones worth warning about.
  const livePid = coreRunning ? await pidOnPort(apiPort) : null;
  const drive = windowsDriveHealth({ ...base, mySessionId: livePid ? windowsSessionOfPid(livePid) : null });

  return {
    core: { running: coreRunning, healthy: coreHealthy, port: apiPort, pid: corePid },
    web: { running: webRunning, port: webPort, pid: webPid },
    ...(drive.driveable ? {} : { driveable: false, driveWarning: drive.reason }),
  };
}

// ─── Restart ──────────────────────────────────────────────────

async function resolvePreservedCoreMode(
  apiPort: number,
  requested?: 'auto' | 'kernel' | 'legacy',
): Promise<'kernel' | 'legacy' | 'auto'> {
  if (requested && requested !== 'auto') return requested;
  const health = await probeCoreHealth(apiPort);
  if (health?.role === 'lm-kernel') return 'kernel';
  return 'auto';
}

export async function restartCore(config?: ServiceConfig): Promise<{ core: { success: boolean; message: string }; tmux: TmuxServerChange }> {
  const { apiPort } = getConfig(config);
  const mode = await resolvePreservedCoreMode(apiPort, config?.mode);
  const before = readTmuxServerPid();
  await stopCore(config);
  await sleep(2000);
  const core = await startCore({ ...config, mode });
  const tmux = describeTmuxServerChange(before, readTmuxServerPid());
  return { core, tmux };
}

export async function restartWeb(config?: ServiceConfig): Promise<{ success: boolean; message: string }> {
  await stopWeb(config);
  await sleep(1000);
  return startWeb(config);
}

export async function restartAll(config?: ServiceConfig): Promise<{ core: { success: boolean; message: string }; web: { success: boolean; message: string }; tmux: TmuxServerChange }> {
  // Sample the tmux server pid across the restart. On 2026-07-28 a restart on prod
  // reaped the tmux server and every Claude Code pane on the node, and still
  // reported success — nothing in this path was watching the thing that died.
  const { apiPort } = getConfig(config);
  const mode = await resolvePreservedCoreMode(apiPort, config?.mode);
  const before = readTmuxServerPid();
  await stopAll(config);
  await sleep(2000);
  const started = await startAll({ ...config, mode });
  const tmux = describeTmuxServerChange(before, readTmuxServerPid());
  return { ...started, tmux };
}

// ─── Log Helpers ──────────────────────────────────────────────────

export function getLogPath(service: 'core' | 'web'): string {
  return service === 'core' ? getCoreLog() : getWebLog();
}

export function readLog(service: 'core' | 'web', lines: number = 100): string {
  const logPath = getLogPath(service);
  try {
    const content = fs.readFileSync(logPath, 'utf-8');
    const allLines = content.split('\n');
    return allLines.slice(-lines).join('\n');
  } catch {
    return `No log found at ${logPath}`;
  }
}

// ─── Component Info ──────────────────────────────────────────────────

export interface ComponentInfo {
  api: { port: number; url: string; source: string; path: string };
  web: { port: number; url: string; source: string; path: string };
  mcp: { installed: boolean; source: string | null; location: string | null };
  hook: { installed: boolean; source: string | null; location: string | null };
  statusline: { installed: boolean; source: string | null; location: string | null };
}

export function getComponentInfo(config?: ServiceConfig): ComponentInfo {
  const { apiPort, webPort } = getConfig(config);
  const repoRoot = getRepoRoot();
  const settingsFile = path.join(os.homedir(), '.claude', 'settings.json');
  const pluginsFile = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json');

  // Determine source label: "dev-repo" if running from a git repo, "npm" if from node_modules
  const isDevRepo = !repoRoot.includes('node_modules');
  const sourceLabel = isDevRepo ? 'dev-repo' : 'npm';

  // Find plugin install path
  let pluginInstallPath: string | null = null;
  try {
    const pluginsData = JSON.parse(fs.readFileSync(pluginsFile, 'utf-8'));
    const entries = pluginsData?.plugins?.['lm-assist@langmartai'];
    if (Array.isArray(entries) && entries.length > 0) {
      pluginInstallPath = entries[0].installPath || null;
    }
  } catch {}

  // MCP: check plugin .mcp.json, then settings.json
  let mcp: ComponentInfo['mcp'] = { installed: false, source: null, location: null };
  if (pluginInstallPath) {
    try {
      const mcpJson = JSON.parse(fs.readFileSync(path.join(pluginInstallPath, '.mcp.json'), 'utf-8'));
      const srv = mcpJson?.mcpServers?.['lm-assist'];
      if (srv) {
        const args = srv.args || [];
        const mcpPath = args.find((a: string) => a.includes('mcp-server')) || `${srv.command} ${args.join(' ')}`;
        mcp = { installed: true, source: 'plugin', location: mcpPath };
      }
    } catch {}
  }
  if (!mcp.installed) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
      const mcpEntry = settings?.mcpServers?.['lm-assist'] || settings?.mcpServers?.['lm-assist-context'];
      if (mcpEntry) {
        const args = mcpEntry.args || [];
        const mcpPath = args.find((a: string) => a.includes('mcp-server')) || args.join(' ');
        mcp = { installed: true, source: 'settings', location: mcpPath };
      }
    } catch {}
  }

  // Hook: check plugin hooks/hooks.json, then settings.json
  let hook: ComponentInfo['hook'] = { installed: false, source: null, location: null };
  if (pluginInstallPath) {
    try {
      const hooksJson = JSON.parse(fs.readFileSync(path.join(pluginInstallPath, 'hooks', 'hooks.json'), 'utf-8'));
      const uph = hooksJson?.hooks?.UserPromptSubmit || [];
      for (const entry of uph) {
        const hookCmd = (entry.hooks || []).find((h: any) =>
          typeof h.command === 'string' && h.command.includes('context-inject')
        );
        if (hookCmd) {
          // Resolve ${CLAUDE_PLUGIN_ROOT} to actual path
          const cmd = hookCmd.command.replace('${CLAUDE_PLUGIN_ROOT}', pluginInstallPath);
          hook = { installed: true, source: 'plugin', location: cmd };
          break;
        }
      }
    } catch {}
  }
  if (!hook.installed) {
    try {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
      const uph = settings?.hooks?.UserPromptSubmit || [];
      for (const entry of uph) {
        const hookCmd = (entry.hooks || []).find((h: any) =>
          typeof h.command === 'string' && h.command.includes('context-inject')
        );
        if (hookCmd) {
          hook = { installed: true, source: 'settings', location: hookCmd.command };
          break;
        }
      }
    } catch {}
  }

  // Statusline: check settings.json statusLine field
  let statusline: ComponentInfo['statusline'] = { installed: false, source: null, location: null };
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    const sl = settings?.statusLine;
    if (sl && typeof sl.command === 'string' && sl.command.includes('statusline')) {
      // Determine source by checking if path points to dev repo or npm
      const slSource = sl.command.includes('node_modules') ? 'npm' : 'dev-repo';
      statusline = { installed: true, source: slSource, location: sl.command };
    }
  } catch {}

  // Determine source labels for MCP and Hook based on resolved paths
  if (mcp.installed && mcp.location) {
    mcp.source = mcp.location.includes('node_modules') ? 'npm' : 'dev-repo';
  }
  if (hook.installed && hook.location) {
    hook.source = hook.location.includes('node_modules') ? 'npm' : 'dev-repo';
  }

  return {
    api: { port: apiPort, url: `http://localhost:${apiPort}`, source: sourceLabel, path: path.join(repoRoot, 'core', 'dist', 'cli.js') },
    web: { port: webPort, url: `http://localhost:${webPort}`, source: sourceLabel, path: path.join(repoRoot, 'web') },
    mcp,
    hook,
    statusline,
  };
}

// ─── Dev Instance Functions ──────────────────────────────────────────────────
// When devModeEnabled is true, these run a second set of services from the dev repo
// on ports 3200 (API) and 3948 (Web), alongside the prod instance.

/** Read devModeEnabled + devRepoPath from ~/.claude-code-config.json */
export function getDevConfig(): { enabled: boolean; repoPath: string | null } {
  try {
    const cfgPath = path.join(os.homedir(), '.claude-code-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    return {
      enabled: !!cfg.devModeEnabled,
      repoPath: cfg.devRepoPath || null,
    };
  } catch {
    return { enabled: false, repoPath: null };
  }
}

export async function startDevCore(devRepoPath: string, mode?: 'auto' | 'kernel' | 'legacy'): Promise<{ success: boolean; message: string }> {
  const devCoreDir = path.join(devRepoPath, 'core');
  const devCliJs = path.join(devCoreDir, 'dist', 'cli.js');
  if (await checkHealth(DEV_API_PORT)) {
    return { success: true, message: `Dev Core API already running on port ${DEV_API_PORT}` };
  }
  if (!fs.existsSync(devCliJs)) {
    return { success: false, message: `Dev core not built. Run: cd ${devRepoPath} && ./core.sh build (cli.js not found at ${devCliJs})` };
  }
  const forwardEnv: Record<string, string> = {};
  const dotenv = loadEnv(devRepoPath);
  for (const key of ['ANTHROPIC_API_KEY', 'TIER_AGENT_HUB_URL', 'TIER_AGENT_API_KEY']) {
    const val = process.env[key] || dotenv[key];
    if (val) forwardEnv[key] = val;
  }
  // Harness provider fallback, forwarded by PREFIX (see startCore).
  for (const [key, val] of Object.entries({ ...dotenv, ...process.env })) {
    if (key.startsWith('LM_HARNESS_') && val) forwardEnv[key] = String(val);
  }
  forwardEnv.API_PORT = String(DEV_API_PORT);

  const subcommand = resolveLaunchSubcommand(devCoreDir, mode);
  const cliArgs = subcommand === 'kernel'
    ? [devCliJs, 'kernel', '--port', String(DEV_API_PORT), '--connect-hub']
    : [devCliJs, 'serve', '--port', String(DEV_API_PORT), '--project', os.homedir()];
  if (subcommand === 'kernel') {
    forwardEnv.ASSIST_WEB_PORT = String(DEV_WEB_PORT);
    forwardEnv.LM_KERNEL_CONNECT_HUB = 'true';
  }

  const child = spawnDetached(
    process.execPath,
    cliArgs,
    getDevCoreLog(),
    forwardEnv,
    devCoreDir,
  );
  if (child.pid) writePid(getDevCorePidFile(), child.pid);

  const healthy = await waitForHealth(DEV_API_PORT, 30_000);
  if (healthy) {
    if (process.platform === 'win32') {
      const nodePid = await findPidByPort(DEV_API_PORT);
      if (nodePid) writePid(getDevCorePidFile(), nodePid);
    }
    await recordRuntimeFingerprintForEnv('dev', DEV_API_PORT, devRepoPath);
    const label = subcommand === 'kernel' ? 'Dev Core Kernel (lm-kernel)' : 'Dev Core API';
    return { success: true, message: `${label} started on port ${DEV_API_PORT}` };
  }
  return { success: false, message: `Dev Core API did not become healthy within 30s. Check ${getDevCoreLog()}` };
}

export async function startDevWeb(devRepoPath: string): Promise<{ success: boolean; message: string }> {
  const devWebDir = path.join(devRepoPath, 'web');
  if (await checkPort(DEV_WEB_PORT)) {
    return { success: true, message: `Dev Web already running on port ${DEV_WEB_PORT}` };
  }
  const standaloneServer = path.join(devWebDir, '.next', 'standalone', 'web', 'server.js');
  const hasStandalone = fs.existsSync(standaloneServer);

  if (!hasStandalone && !fs.existsSync(path.join(devWebDir, '.next'))) {
    return { success: false, message: `Dev web not built. Run: cd ${devRepoPath}/web && npx next build` };
  }
  const devDotenv = loadEnv(devRepoPath);
  const webEnv: Record<string, string> = {
    PORT: String(DEV_WEB_PORT),
    HOSTNAME: '0.0.0.0',
    NEXT_PUBLIC_LOCAL_API_PORT: String(DEV_API_PORT),
    LM_LOCAL_API_PORT: String(DEV_API_PORT),
  };
  for (const key of ['NEXT_PUBLIC_LOCAL_API_PORT', 'GATEWAY_TYPE1_URL']) {
    const val = process.env[key] || devDotenv[key];
    if (val) webEnv[key] = val;
  }

  let child: ChildProcess;
  if (hasStandalone) {
    ensureStandaloneAssetLink(
      path.join(devWebDir, '.next', 'static'),
      path.join(devWebDir, '.next', 'standalone', 'web', '.next', 'static'),
    );
    ensureStandaloneAssetLink(
      path.join(devWebDir, 'public'),
      path.join(devWebDir, '.next', 'standalone', 'web', 'public'),
    );
    child = spawnDetached(process.execPath, [standaloneServer], getDevWebLog(), webEnv, devWebDir);
  } else {
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    child = spawnDetached(npxCmd, ['next', 'start', '-p', String(DEV_WEB_PORT)], getDevWebLog(), webEnv, devWebDir);
  }
  if (child.pid) writePid(getDevWebPidFile(), child.pid);

  const ready = await waitForPort(DEV_WEB_PORT, 30_000);
  if (ready) {
    if (process.platform === 'win32') {
      const nodePid = await findPidByPort(DEV_WEB_PORT);
      if (nodePid) writePid(getDevWebPidFile(), nodePid);
    }
    await recordRuntimeFingerprintForEnv('dev', DEV_API_PORT, devRepoPath);
    return { success: true, message: `Dev Web started on port ${DEV_WEB_PORT}` };
  }
  return { success: false, message: `Dev Web did not start within 30s. Check ${getDevWebLog()}` };
}

export async function stopDevCore(): Promise<{ success: boolean; message: string }> {
  let coreStopped = false;
  const corePid = readPid(getDevCorePidFile());
  if (corePid && isPidAlive(corePid)) {
    await killByPid(corePid);
    coreStopped = true;
    await sleep(1000);
  }
  if (await checkPort(DEV_API_PORT)) {
    await killByPort(DEV_API_PORT);
    coreStopped = true;
    await sleep(1000);
  }
  removePid(getDevCorePidFile());
  return coreStopped
    ? (await checkPort(DEV_API_PORT)
        ? { success: false, message: `Dev Core API stop attempted but port ${DEV_API_PORT} is still in use` }
        : { success: true, message: 'Dev Core API stopped' })
    : { success: true, message: 'Dev Core API was not running' };
}

export async function stopDevWeb(): Promise<{ success: boolean; message: string }> {
  let webStopped = false;
  const webPid = readPid(getDevWebPidFile());
  if (webPid && isPidAlive(webPid)) {
    await killByPid(webPid);
    webStopped = true;
    await sleep(1000);
  }
  if (await checkPort(DEV_WEB_PORT)) {
    await killByPort(DEV_WEB_PORT);
    webStopped = true;
    await sleep(1000);
  }
  removePid(getDevWebPidFile());
  return webStopped
    ? (await checkPort(DEV_WEB_PORT)
        ? { success: false, message: `Dev Web stop attempted but port ${DEV_WEB_PORT} is still in use` }
        : { success: true, message: 'Dev Web stopped' })
    : { success: true, message: 'Dev Web was not running' };
}

export async function restartDevCore(devRepoPath: string, mode?: 'auto' | 'kernel' | 'legacy'): Promise<{ core: { success: boolean; message: string }; tmux: TmuxServerChange }> {
  const resolved = await resolvePreservedCoreMode(DEV_API_PORT, mode);
  const before = readTmuxServerPid();
  await stopDevCore();
  await sleep(2000);
  const core = await startDevCore(devRepoPath, resolved);
  const tmux = describeTmuxServerChange(before, readTmuxServerPid());
  return { core, tmux };
}

export async function restartDevWeb(devRepoPath: string): Promise<{ success: boolean; message: string }> {
  await stopDevWeb();
  await sleep(1000);
  return startDevWeb(devRepoPath);
}

export async function startDevAll(devRepoPath: string): Promise<{ core: { success: boolean; message: string }; web: { success: boolean; message: string } }> {
  const coreResult = await startDevCore(devRepoPath);
  const webResult = await startDevWeb(devRepoPath);
  return { core: coreResult, web: webResult };
}

export async function stopDevAll(): Promise<{ core: { success: boolean; message: string }; web: { success: boolean; message: string } }> {
  const webResult = await stopDevWeb();
  const coreResult = await stopDevCore();
  return { core: coreResult, web: webResult };
}

export interface DevServiceStatus {
  core: { running: boolean; healthy: boolean; port: number; pid: number | null };
  web: { running: boolean; port: number; pid: number | null };
}

export async function devStatus(): Promise<DevServiceStatus> {
  const coreRunning = await checkPort(DEV_API_PORT);
  const coreHealthy = coreRunning ? await checkHealth(DEV_API_PORT) : false;
  const corePid = readPid(getDevCorePidFile());

  const webRunning = await checkPort(DEV_WEB_PORT);
  const webPid = readPid(getDevWebPidFile());

  return {
    core: { running: coreRunning, healthy: coreHealthy, port: DEV_API_PORT, pid: corePid },
    web: { running: webRunning, port: DEV_WEB_PORT, pid: webPid },
  };
}

export function getDevLogPath(service: 'core' | 'web'): string {
  return service === 'core' ? getDevCoreLog() : getDevWebLog();
}

export function readDevLog(service: 'core' | 'web', lines: number = 100): string {
  const logPath = getDevLogPath(service);
  try {
    const content = fs.readFileSync(logPath, 'utf-8');
    const allLines = content.split('\n');
    return allLines.slice(-lines).join('\n');
  } catch {
    return `No dev log found at ${logPath}`;
  }
}

// ─── Scoped & Smart Lifecycle Entrypoints ───────────────────

export interface ScopedLifecycleOptions {
  env?: 'prod' | 'dev';
  devRepoPath?: string;
}

export interface ScopedActionResult {
  env: 'prod' | 'dev';
  action: 'start' | 'stop' | 'restart';
  mode: ParsedLifecycleScope['mode'];
  dryRun: boolean;
  success: boolean;
  coreRole: string | null;
  componentsApiAvailable: boolean;
  reasons: string[];
  kernel?: { action: 'started' | 'stopped' | 'restarted' | 'kept' | 'skipped'; success: boolean; message: string };
  web?: { action: 'started' | 'stopped' | 'restarted' | 'kept' | 'skipped'; success: boolean; message: string };
  hub?: { action: 'connected' | 'disconnected' | 'restarted' | 'skipped'; success: boolean; message: string };
  componentResults: ComponentActionResult[];
  plan?: SmartRestartPlan;
  changes?: BuildChanges;
  tmux?: TmuxServerChange;
  notes: string[];
}

export interface ScopedStatusResult {
  env: 'prod' | 'dev';
  apiPort: number;
  webPort: number;
  core: {
    running: boolean;
    healthy: boolean;
    port: number;
    pid: number | null;
    role: string | null;
    version: string | null;
    uptimeMs: number | null;
    runningFrom: string | null;
    mcpEnabled: boolean | null;
  };
  web: { running: boolean; port: number; pid: number | null };
  driveable?: boolean;
  driveWarning?: string | null;
  componentsAvailable: boolean;
  components: RemoteComponentView[];
  componentCounts: {
    total: number;
    ready: number;
    stopped: number;
    disabled: number;
    unhealthy: number;
  } | null;
  changes?: BuildChanges;
  filter: {
    includeKernel: boolean;
    includeNonKernel: boolean;
    includeWeb: boolean;
    components: string[];
    all: boolean;
  };
}

interface EnvTarget {
  env: 'prod' | 'dev';
  apiPort: number;
  webPort: number;
  rootDir: string;
  startCore: (mode?: 'auto' | 'kernel' | 'legacy') => Promise<{ success: boolean; message: string }>;
  stopCore: () => Promise<{ success: boolean; message: string }>;
  restartCore: (mode?: 'auto' | 'kernel' | 'legacy') => Promise<{ core: { success: boolean; message: string }; tmux: TmuxServerChange }>;
  startWeb: () => Promise<{ success: boolean; message: string }>;
  stopWeb: () => Promise<{ success: boolean; message: string }>;
  restartWeb: () => Promise<{ success: boolean; message: string }>;
}

function makeEnvTarget(opts?: ScopedLifecycleOptions): EnvTarget {
  const env = opts?.env || 'prod';
  if (env === 'dev') {
    const repoPath = opts?.devRepoPath || getDevConfig().repoPath || getRepoRoot();
    return {
      env: 'dev',
      apiPort: DEV_API_PORT,
      webPort: DEV_WEB_PORT,
      rootDir: repoPath,
      startCore: (mode) => startDevCore(repoPath, mode),
      stopCore: () => stopDevCore(),
      restartCore: (mode) => restartDevCore(repoPath, mode),
      startWeb: () => startDevWeb(repoPath),
      stopWeb: () => stopDevWeb(),
      restartWeb: () => restartDevWeb(repoPath),
    };
  }
  const cfg = getConfig();
  return {
    env: 'prod',
    apiPort: cfg.apiPort,
    webPort: cfg.webPort,
    rootDir: getRepoRoot(),
    startCore: (mode) => startCore({ mode }),
    stopCore: () => stopCore(),
    restartCore: (mode) => restartCore({ mode }),
    startWeb: () => startWeb(),
    stopWeb: () => stopWeb(),
    restartWeb: () => restartWeb(),
  };
}

async function callHubEndpoint(apiPort: number, endpoint: '/hub/connect' | '/hub/disconnect' | '/hub/reconnect'): Promise<{ success: boolean; message: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${apiPort}${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...readApiToken() },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || json?.success === false) {
      const msg = typeof json?.error === 'string' ? json.error : json?.error?.message || `HTTP ${res.status}`;
      return { success: false, message: msg };
    }
    return { success: true, message: endpoint === '/hub/disconnect' ? 'Hub disconnected' : endpoint === '/hub/connect' ? 'Hub connected' : 'Hub reconnected' };
  } catch (err) {
    return { success: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function isWebComponentActive(components: RemoteComponentView[]): boolean {
  return components.some(
    (c) => c.id === 'web-ui' && (c.state === 'ready' || c.state === 'starting' || c.state === 'unhealthy'),
  );
}

function isRunningState(state: string): boolean {
  return state === 'ready' || state === 'starting' || state === 'unhealthy' || state === 'draining';
}

function selectOptionalWorkers(
  components: RemoteComponentView[],
  opts: { mode: 'running' | 'active' | 'always-on' | 'all-optional'; excludeWebUi?: boolean },
): string[] {
  return components
    .filter((c) => {
      if (c.required || !c.enabled || !c.hasEntry) return false;
      if (opts.excludeWebUi && c.id === 'web-ui') return false;
      if (opts.mode === 'all-optional') return true;
      if (opts.mode === 'always-on') return c.activation === 'always-on';
      if (opts.mode === 'running') return isRunningState(c.state);
      return isRunningState(c.state) || c.activation === 'always-on';
    })
    .map((c) => c.id);
}

async function runComponentBatch(
  apiPort: number,
  components: RemoteComponentView[],
  ids: string[],
  action: 'start' | 'stop' | 'restart' | 'rebuild',
): Promise<ComponentActionResult[]> {
  const results: ComponentActionResult[] = [];
  for (const id of ids) {
    const comp = components.find((c) => c.id === id);
    if (!comp) {
      results.push({ ok: false, id, action, error: `Unknown component "${id}"` });
      continue;
    }
    if (comp.required && !comp.hasEntry) {
      results.push({
        ok: false,
        id,
        action,
        error: `Component "${id}" is kernel-resident (in-process) — use the "kernel" target instead`,
      });
      continue;
    }
    results.push(await callComponentAction(apiPort, id, action));
  }
  return results;
}

export async function startScoped(
  scope: ParsedLifecycleScope,
  opts?: ScopedLifecycleOptions,
): Promise<ScopedActionResult> {
  const envTarget = makeEnvTarget(opts);
  const res: ScopedActionResult = {
    env: envTarget.env,
    action: 'start',
    mode: scope.mode,
    dryRun: scope.dryRun,
    success: true,
    coreRole: null,
    componentsApiAvailable: false,
    reasons: [],
    componentResults: [],
    notes: [],
  };

  const health = await probeCoreHealth(envTarget.apiPort);
  const compResp = health ? await fetchComponents(envTarget.apiPort) : { available: false, components: [] as RemoteComponentView[] };
  res.coreRole = health?.role ?? null;
  res.componentsApiAvailable = compResp.available;

  const isDefaultOrAll = scope.mode === 'default' || scope.mode === 'all';
  const wantKernel = isDefaultOrAll || scope.includeKernel;
  const wantWeb = isDefaultOrAll || scope.includeWeb;
  const wantAllNonKernel = scope.includeAllNonKernelComponents;
  const wantExplicitComps = scope.components.length > 0;
  const wantHub = scope.includeHub;

  if (wantKernel) {
    if (scope.dryRun) {
      res.kernel = { action: 'started', success: true, message: `[dry-run] Would start Core (${scope.coreMode}) on port ${envTarget.apiPort}` };
    } else {
      const k = await envTarget.startCore(scope.coreMode);
      res.kernel = { action: 'started', success: k.success, message: k.message };
      if (!k.success) res.success = false;
    }
  }

  // Re-probe components if we just started kernel
  let activeComps = compResp;
  if (!scope.dryRun && wantKernel && res.kernel?.success && (wantAllNonKernel || wantExplicitComps)) {
    const postHealth = await probeCoreHealth(envTarget.apiPort);
    res.coreRole = postHealth?.role ?? res.coreRole;
    if (postHealth) {
      activeComps = await fetchComponents(envTarget.apiPort);
      res.componentsApiAvailable = activeComps.available;
    }
  }

  const webCompActive = isWebComponentActive(activeComps.components);
  if (wantWeb && !(wantAllNonKernel && webCompActive)) {
    if (scope.dryRun) {
      res.web = { action: 'started', success: true, message: `[dry-run] Would start Web on port ${envTarget.webPort}` };
    } else {
      const w = await envTarget.startWeb();
      res.web = { action: 'started', success: w.success, message: w.message };
      if (!w.success) res.success = false;
    }
  }

  if (wantAllNonKernel || wantExplicitComps) {
    if (!activeComps.available) {
      if (wantExplicitComps) {
        res.success = false;
        res.notes.push(`Cannot start component(s) ${scope.components.join(', ')}: Core API has no /components endpoint or is not running.`);
      } else {
        res.notes.push('Core API has no /components endpoint (monolithic mode) — optional components are built into Core.');
      }
    } else {
      const ids = wantExplicitComps
        ? scope.components
        : selectOptionalWorkers(activeComps.components, {
            mode: scope.includeStopped ? 'all-optional' : 'always-on',
            excludeWebUi: !wantWeb || !webCompActive,
          });
      if (ids.length === 0) {
        res.notes.push('No stopped always-on optional components to start (on-demand workers start automatically on first request; pass --all-components to start all).');
      } else if (scope.dryRun) {
        res.notes.push(`[dry-run] Would start component(s): ${ids.join(', ')}`);
      } else {
        res.componentResults = await runComponentBatch(envTarget.apiPort, activeComps.components, ids, 'start');
        if (res.componentResults.some((r) => !r.ok)) res.success = false;
      }
    }
  }

  if (wantHub) {
    if (scope.dryRun) {
      res.hub = { action: 'connected', success: true, message: '[dry-run] Would connect Hub client' };
    } else {
      const h = await callHubEndpoint(envTarget.apiPort, '/hub/connect');
      res.hub = { action: 'connected', success: h.success, message: h.message };
      if (!h.success) res.success = false;
    }
  }

  return res;
}

export async function stopScoped(
  scope: ParsedLifecycleScope,
  opts?: ScopedLifecycleOptions,
): Promise<ScopedActionResult> {
  const envTarget = makeEnvTarget(opts);
  const res: ScopedActionResult = {
    env: envTarget.env,
    action: 'stop',
    mode: scope.mode,
    dryRun: scope.dryRun,
    success: true,
    coreRole: null,
    componentsApiAvailable: false,
    reasons: [],
    componentResults: [],
    notes: [],
  };

  const health = await probeCoreHealth(envTarget.apiPort);
  const compResp = health ? await fetchComponents(envTarget.apiPort) : { available: false, components: [] as RemoteComponentView[] };
  res.coreRole = health?.role ?? null;
  res.componentsApiAvailable = compResp.available;

  const isDefaultOrAll = scope.mode === 'default' || scope.mode === 'all';
  const wantKernel = isDefaultOrAll || scope.includeKernel;
  const wantWeb = isDefaultOrAll || scope.includeWeb;
  const wantAllNonKernel = scope.includeAllNonKernelComponents;
  const wantExplicitComps = scope.components.length > 0;
  const wantHub = scope.includeHub;

  const webCompActive = isWebComponentActive(compResp.components);

  if (wantAllNonKernel || wantExplicitComps) {
    if (!compResp.available) {
      if (wantExplicitComps) {
        res.success = false;
        res.notes.push(`Cannot stop component(s) ${scope.components.join(', ')}: Core API has no /components endpoint or is not running.`);
      } else {
        res.notes.push('Core API has no /components endpoint (monolithic mode) — leaving Core running.');
      }
    } else {
      const ids = wantExplicitComps
        ? scope.components
        : selectOptionalWorkers(compResp.components, {
            mode: 'running',
            excludeWebUi: !wantWeb || !webCompActive,
          });
      if (ids.length === 0) {
        res.notes.push('No running optional components to stop.');
      } else if (scope.dryRun) {
        res.notes.push(`[dry-run] Would stop component(s): ${ids.join(', ')}`);
      } else {
        res.componentResults = await runComponentBatch(envTarget.apiPort, compResp.components, ids, 'stop');
        if (res.componentResults.some((r) => !r.ok)) res.success = false;
      }
    }
  }

  if (wantWeb && !(wantAllNonKernel && webCompActive)) {
    if (scope.dryRun) {
      res.web = { action: 'stopped', success: true, message: `[dry-run] Would stop Web on port ${envTarget.webPort}` };
    } else {
      const w = await envTarget.stopWeb();
      res.web = { action: 'stopped', success: w.success, message: w.message };
      if (!w.success) res.success = false;
    }
  }

  if (wantHub) {
    if (scope.dryRun) {
      res.hub = { action: 'disconnected', success: true, message: '[dry-run] Would disconnect Hub client' };
    } else {
      const h = await callHubEndpoint(envTarget.apiPort, '/hub/disconnect');
      res.hub = { action: 'disconnected', success: h.success, message: h.message };
      if (!h.success) res.success = false;
    }
  }

  if (wantKernel) {
    if (scope.dryRun) {
      res.kernel = { action: 'stopped', success: true, message: `[dry-run] Would stop Core on port ${envTarget.apiPort}` };
    } else {
      const k = await envTarget.stopCore();
      res.kernel = { action: 'stopped', success: k.success, message: k.message };
      if (!k.success) res.success = false;
    }
  } else if (health?.role === 'lm-kernel' && (wantAllNonKernel || wantExplicitComps || wantWeb)) {
    res.kernel = { action: 'kept', success: true, message: 'lm-kernel kept running (Hub/MCP preserved)' };
  }

  return res;
}

export async function restartScoped(
  scope: ParsedLifecycleScope,
  opts?: ScopedLifecycleOptions,
): Promise<ScopedActionResult> {
  const envTarget = makeEnvTarget(opts);
  const res: ScopedActionResult = {
    env: envTarget.env,
    action: 'restart',
    mode: scope.mode,
    dryRun: scope.dryRun,
    success: true,
    coreRole: null,
    componentsApiAvailable: false,
    reasons: [],
    componentResults: [],
    notes: [],
  };

  const health = await probeCoreHealth(envTarget.apiPort);
  const coreRunning = await checkPort(envTarget.apiPort);
  const coreHealthy = !!health?.ok;
  const webRunning = await checkPort(envTarget.webPort);
  const compResp = health ? await fetchComponents(envTarget.apiPort) : { available: false, components: [] as RemoteComponentView[] };
  res.coreRole = health?.role ?? null;
  res.componentsApiAvailable = compResp.available;

  const isSmart = scope.mode === 'default' || scope.mode === 'smart';
  const compAction: 'restart' | 'rebuild' = scope.rebuild ? 'rebuild' : 'restart';

  if (isSmart) {
    const { coreDistDir, coreSrcDir } = resolveLiveCoreDistDir(health, envTarget.rootDir);
    const webDir = path.join(envTarget.rootDir, 'web');
    const currentFp = computeBuildFingerprint({ coreDistDir, coreSrcDir, webDir });
    const baseline = readRuntimeFingerprint(envTarget.env);
    const coreStartedAtMs = health && health.uptimeMs !== null ? Date.now() - health.uptimeMs : null;
    const changes = detectBuildChanges(currentFp, baseline, {
      corePid: health?.pid ?? null,
      coreStartedAtMs,
    });
    const plan = planSmartRestart({
      coreRunning,
      coreHealthy,
      coreRole: health?.role ?? null,
      componentsApiAvailable: compResp.available,
      components: compResp.components,
      webRunning,
      kernelChanged: changes.kernelChanged,
      nonKernelChanged: changes.nonKernelChanged,
      webChanged: changes.webChanged,
      includeStopped: scope.includeStopped,
    });
    res.changes = changes;
    res.plan = plan;
    res.reasons = [...plan.reasons];

    if (plan.restartKernel) {
      if (scope.dryRun) {
        res.kernel = { action: 'restarted', success: true, message: `[dry-run] Would restart Core (${health?.role || scope.coreMode}) on port ${envTarget.apiPort}` };
      } else {
        const k = await envTarget.restartCore(scope.coreMode);
        res.kernel = { action: 'restarted', success: k.core.success, message: k.core.message };
        res.tmux = k.tmux;
        if (!k.core.success || (k.tmux && !k.tmux.ok)) res.success = false;
      }
    } else if (plan.skipKernelReason) {
      res.kernel = { action: 'kept', success: true, message: plan.skipKernelReason };
    }

    if (plan.restartComponents.length > 0) {
      if (scope.dryRun) {
        res.notes.push(`[dry-run] Would ${compAction} component(s): ${plan.restartComponents.join(', ')}`);
      } else if (compResp.available) {
        res.componentResults = await runComponentBatch(envTarget.apiPort, compResp.components, plan.restartComponents, compAction);
        if (res.componentResults.some((r) => !r.ok)) res.success = false;
      }
    }

    if (plan.restartWeb) {
      if (scope.dryRun) {
        res.web = { action: 'restarted', success: true, message: `[dry-run] Would restart Web on port ${envTarget.webPort}` };
      } else {
        const w = await envTarget.restartWeb();
        res.web = { action: 'restarted', success: w.success, message: w.message };
        if (!w.success) res.success = false;
      }
    } else if (plan.startWeb) {
      if (scope.dryRun) {
        res.web = { action: 'started', success: true, message: `[dry-run] Would start Web on port ${envTarget.webPort}` };
      } else {
        const w = await envTarget.startWeb();
        res.web = { action: 'started', success: w.success, message: w.message };
        if (!w.success) res.success = false;
      }
    } else if (webRunning) {
      res.web = { action: 'kept', success: true, message: 'Web UI kept running' };
    }

    if (!scope.dryRun && res.success) {
      await recordRuntimeFingerprintForEnv(envTarget.env, envTarget.apiPort, envTarget.rootDir, {
        kernel: plan.restartKernel,
        nonKernel: plan.restartKernel || (plan.restartComponents.length > 0 && changes.nonKernelChanged === true),
        web: plan.restartWeb || plan.startWeb || plan.restartComponents.includes('web-ui'),
      });
    }
    return res;
  }

  // Explicit scoped restart
  const wantKernel = scope.mode === 'all' || scope.includeKernel;
  const wantWeb = scope.mode === 'all' || scope.includeWeb;
  const wantAllNonKernel = scope.includeAllNonKernelComponents;
  const wantExplicitComps = scope.components.length > 0;
  const wantHub = scope.includeHub;
  const webCompActive = isWebComponentActive(compResp.components);

  if (wantKernel) {
    if (scope.dryRun) {
      res.kernel = { action: 'restarted', success: true, message: `[dry-run] Would restart Core (${health?.role || scope.coreMode}) on port ${envTarget.apiPort}` };
    } else {
      const k = await envTarget.restartCore(scope.coreMode);
      res.kernel = { action: 'restarted', success: k.core.success, message: k.core.message };
      res.tmux = k.tmux;
      if (!k.core.success || (k.tmux && !k.tmux.ok)) res.success = false;
    }
  } else if (health?.role === 'lm-kernel') {
    res.kernel = { action: 'kept', success: true, message: 'lm-kernel kept running (Hub/MCP preserved)' };
  }

  if (!wantKernel && (wantAllNonKernel || wantExplicitComps)) {
    if (!compResp.available) {
      if (wantExplicitComps) {
        res.success = false;
        res.notes.push(`Cannot ${compAction} component(s) ${scope.components.join(', ')}: Core API has no /components endpoint or is not running.`);
      } else {
        res.notes.push('Core API has no /components endpoint (monolithic mode) — skipping optional component workers.');
      }
    } else {
      const ids = wantExplicitComps
        ? scope.components
        : selectOptionalWorkers(compResp.components, {
            mode: scope.includeStopped ? 'all-optional' : 'active',
            excludeWebUi: !wantWeb || !webCompActive,
          });
      if (ids.length === 0) {
        res.notes.push('No active optional components to restart (on-demand workers load fresh code on next request; pass --all-components to restart all).');
      } else if (scope.dryRun) {
        res.notes.push(`[dry-run] Would ${compAction} component(s): ${ids.join(', ')}`);
      } else {
        res.componentResults = await runComponentBatch(envTarget.apiPort, compResp.components, ids, compAction);
        if (res.componentResults.some((r) => !r.ok)) res.success = false;
      }
    }
  }

  if (wantWeb && !(wantAllNonKernel && webCompActive)) {
    if (scope.dryRun) {
      res.web = { action: 'restarted', success: true, message: `[dry-run] Would restart Web on port ${envTarget.webPort}` };
    } else {
      const w = await envTarget.restartWeb();
      res.web = { action: 'restarted', success: w.success, message: w.message };
      if (!w.success) res.success = false;
    }
  }

  if (wantHub) {
    if (scope.dryRun) {
      res.hub = { action: 'restarted', success: true, message: '[dry-run] Would reconnect Hub client' };
    } else {
      const h = await callHubEndpoint(envTarget.apiPort, '/hub/reconnect');
      res.hub = { action: 'restarted', success: h.success, message: h.message };
      if (!h.success) res.success = false;
    }
  }

  if (!scope.dryRun && res.success) {
    await recordRuntimeFingerprintForEnv(envTarget.env, envTarget.apiPort, envTarget.rootDir, {
      kernel: wantKernel,
      nonKernel: wantKernel || (wantAllNonKernel && res.componentResults.every((r) => r.ok)),
      web: wantWeb,
    });
  }
  return res;
}

export async function statusScoped(
  scope: ParsedLifecycleScope,
  opts?: ScopedLifecycleOptions,
): Promise<ScopedStatusResult> {
  const envTarget = makeEnvTarget(opts);
  const coreRunning = await checkPort(envTarget.apiPort);
  const health = coreRunning ? await probeCoreHealth(envTarget.apiPort) : null;
  const coreHealthy = !!health?.ok;
  const corePidFile = envTarget.env === 'dev' ? getDevCorePidFile() : getCorePidFile();
  const webPidFile = envTarget.env === 'dev' ? getDevWebPidFile() : getWebPidFile();
  const livePid = coreRunning ? await pidOnPort(envTarget.apiPort) : null;
  const corePid = health?.pid ?? livePid ?? readPid(corePidFile);
  const webRunning = await checkPort(envTarget.webPort);
  const webPid = webRunning ? (await pidOnPort(envTarget.webPort)) ?? readPid(webPidFile) : readPid(webPidFile);

  const compResp = coreHealthy ? await fetchComponents(envTarget.apiPort) : { available: false, components: [] as RemoteComponentView[] };

  let changes: BuildChanges | undefined;
  if (coreHealthy) {
    try {
      const { coreDistDir, coreSrcDir } = resolveLiveCoreDistDir(health, envTarget.rootDir);
      const webDir = path.join(envTarget.rootDir, 'web');
      const fp = computeBuildFingerprint({ coreDistDir, coreSrcDir, webDir });
      const baseline = readRuntimeFingerprint(envTarget.env);
      const coreStartedAtMs = health?.uptimeMs !== null && health?.uptimeMs !== undefined
        ? Date.now() - health.uptimeMs
        : null;
      changes = detectBuildChanges(fp, baseline, {
        corePid: health?.pid ?? null,
        coreStartedAtMs,
      });
    } catch { /* non-fatal */ }
  }

  let driveable: boolean | undefined;
  let driveWarning: string | null | undefined;
  if (envTarget.env === 'prod') {
    const base = windowsStartFacts();
    const drive = windowsDriveHealth({ ...base, mySessionId: livePid ? windowsSessionOfPid(livePid) : null });
    if (!drive.driveable) {
      driveable = false;
      driveWarning = drive.reason;
    }
  }

  const all = scope.mode === 'default' || scope.mode === 'all' || scope.mode === 'smart';
  return {
    env: envTarget.env,
    apiPort: envTarget.apiPort,
    webPort: envTarget.webPort,
    core: {
      running: coreRunning,
      healthy: coreHealthy,
      port: envTarget.apiPort,
      pid: corePid,
      role: health?.role ?? null,
      version: health?.version ?? null,
      uptimeMs: health?.uptimeMs ?? null,
      runningFrom: health?.runningFrom ?? null,
      mcpEnabled: health?.mcpEnabled ?? null,
    },
    web: { running: webRunning, port: envTarget.webPort, pid: webPid },
    ...(driveable === false ? { driveable, driveWarning } : {}),
    componentsAvailable: compResp.available,
    components: compResp.components,
    componentCounts: compResp.counts
      ? {
          total: compResp.counts.total,
          ready: compResp.counts.ready,
          stopped: compResp.counts.stopped,
          disabled: compResp.counts.disabled,
          unhealthy: compResp.counts.unhealthy,
        }
      : health?.components ?? null,
    changes,
    filter: {
      includeKernel: all || scope.includeKernel,
      includeNonKernel: all || scope.includeAllNonKernelComponents,
      includeWeb: all || scope.includeWeb,
      components: scope.components,
      all,
    },
  };
}
