/**
 * Boot auto-opener & continuous watchdog for registered Gemini Web Chrome profiles.
 *
 * When lm-assist Core starts (including after a Windows restart via
 * `LmAssistCoreInteractive`), this daemon checks every registered profile in
 * `~/.lm-assist/gemini-web/accounts.json` and launches any enabled profile
 * whose CDP port is not already reachable, reusing its persistent Chrome
 * `user-data-dir` so existing Google sign-in cookies stay logged in.
 *
 * After the initial boot pass, a periodic watchdog (default every 30s,
 * configurable via `LM_ASSIST_GEMINI_WATCHDOG_INTERVAL_MS`, `0` to disable)
 * re-checks enabled profiles and automatically restores Chrome if a managed
 * Gemini browser window was closed or crashed.
 *
 * Safeguards:
 *   - Skips accounts with `autoOpen === false` or missing profile directories.
 *   - Probes `http://127.0.0.1:<port>/json/version` first so already-open
 *     browsers are never relaunched or disturbed.
 *   - Staggers launches (default 2.5s) to avoid CPU/GPU spikes at logon.
 *   - Per-profile exponential backoff (60s..10m) on consecutive launch failures.
 *   - Disabled in `NODE_ENV=test`, via `LM_ASSIST_GEMINI_AUTO_OPEN=0|false|no|off`,
 *     or on headless Linux hosts with no X11/Wayland display.
 */

import * as fs from 'node:fs';
import { httpGetJSON } from './browser-control';
import { listGeminiAccounts } from './gemini-web-accounts';
import { geminiWebLogin, type GeminiWebLoginError, type GeminiWebLoginResult } from './gemini-web-login';
import { getGeminiAntigravitySyncDaemon } from './gemini-antigravity-sync';

const DEFAULT_INITIAL_DELAY_MS = 5_000;
const DEFAULT_STAGGER_MS = 2_500;
const DEFAULT_WATCHDOG_INTERVAL_MS = 30_000;
const DEFAULT_FAILURE_BACKOFF_BASE_MS = 60_000;
const DEFAULT_FAILURE_BACKOFF_MAX_MS = 10 * 60_000;
const PROBE_TIMEOUT_MS = 600;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface GeminiAutoOpenAccountResult {
  profile: string;
  port: number;
  status: 'opened' | 'already-running' | 'skipped' | 'failed';
  loggedIn?: boolean;
  reason?: string;
}

export interface GeminiAutoOpenRunSummary {
  startedAt: string;
  finishedAt: string;
  accountsChecked: number;
  opened: number;
  alreadyRunning: number;
  skipped: number;
  failed: number;
  results: GeminiAutoOpenAccountResult[];
}

export interface GeminiAutoOpenDeps {
  listAccounts?: typeof listGeminiAccounts;
  isPortReachable?: (port: number) => Promise<boolean>;
  login?: (opts: { profile: string; port: number }) => Promise<GeminiWebLoginResult | GeminiWebLoginError>;
  onOpened?: () => Promise<void> | void;
  hasDisplay?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function isGeminiAutoOpenDisabledByEnv(): boolean {
  const raw = (process.env.LM_ASSIST_GEMINI_AUTO_OPEN || '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return true;
  if (process.env.NODE_ENV === 'test') return true;
  return false;
}

function defaultHasDisplay(): boolean {
  if (process.platform !== 'linux') return true;
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return true;
  try {
    return fs.existsSync('/tmp/.X11-unix/X0');
  } catch {
    return false;
  }
}

async function defaultIsPortReachable(port: number): Promise<boolean> {
  try {
    await httpGetJSON(`http://127.0.0.1:${port}/json/version`, PROBE_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

function resolveDelayMs(override: number | undefined, envKey: string, fallback: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.floor(override);
  }
  const envVal = parseInt(process.env[envKey] || '', 10);
  if (Number.isFinite(envVal) && envVal >= 0) return envVal;
  return fallback;
}

export class GeminiWebAutoStartDaemon {
  private readonly initialDelayMs: number;
  private readonly staggerMs: number;
  private readonly watchdogIntervalMs: number;
  private readonly failureBackoffBaseMs: number;
  private readonly deps: Required<GeminiAutoOpenDeps>;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<GeminiAutoOpenRunSummary> | null = null;
  private lastSummary: GeminiAutoOpenRunSummary | null = null;
  private readonly failureState = new Map<string, { count: number; nextRetryAt: number }>();
  private started = false;

  constructor(opts: {
    initialDelayMs?: number;
    staggerMs?: number;
    watchdogIntervalMs?: number;
    failureBackoffBaseMs?: number;
    deps?: GeminiAutoOpenDeps;
  } = {}) {
    this.initialDelayMs = resolveDelayMs(
      opts.initialDelayMs,
      'LM_ASSIST_GEMINI_AUTO_OPEN_DELAY_MS',
      DEFAULT_INITIAL_DELAY_MS,
    );
    this.staggerMs = resolveDelayMs(
      opts.staggerMs,
      'LM_ASSIST_GEMINI_AUTO_OPEN_STAGGER_MS',
      DEFAULT_STAGGER_MS,
    );
    this.watchdogIntervalMs = resolveDelayMs(
      opts.watchdogIntervalMs,
      'LM_ASSIST_GEMINI_WATCHDOG_INTERVAL_MS',
      DEFAULT_WATCHDOG_INTERVAL_MS,
    );
    this.failureBackoffBaseMs =
      typeof opts.failureBackoffBaseMs === 'number' && Number.isFinite(opts.failureBackoffBaseMs) && opts.failureBackoffBaseMs >= 0
        ? Math.floor(opts.failureBackoffBaseMs)
        : DEFAULT_FAILURE_BACKOFF_BASE_MS;
    this.deps = {
      listAccounts: opts.deps?.listAccounts ?? listGeminiAccounts,
      isPortReachable: opts.deps?.isPortReachable ?? defaultIsPortReachable,
      login: opts.deps?.login ?? ((o) => geminiWebLogin({ profile: o.profile, port: o.port })),
      onOpened: opts.deps?.onOpened ?? (() => {
        void getGeminiAntigravitySyncDaemon().syncOnce().catch(() => { /* best-effort */ });
      }),
      hasDisplay: opts.deps?.hasDisplay ?? defaultHasDisplay,
      sleep: opts.deps?.sleep ?? sleep,
      now: opts.deps?.now ?? (() => Date.now()),
    };
  }

  start(): void {
    if (this.started || isGeminiAutoOpenDisabledByEnv()) return;
    if (!this.deps.hasDisplay()) return;
    this.started = true;

    this.bootTimer = setTimeout(() => {
      this.bootTimer = null;
      void this.runOnce()
        .then((summary) => {
          if (summary.accountsChecked > 0) {
            console.log(
              `[GeminiAutoOpen] boot: opened=${summary.opened} alreadyRunning=${summary.alreadyRunning} skipped=${summary.skipped} failed=${summary.failed}`,
            );
          }
        })
        .catch((err) => {
          console.warn('[GeminiAutoOpen] boot run failed:', (err as Error)?.message || err);
        })
        .finally(() => {
          this.armWatchdog();
        });
    }, this.initialDelayMs);
    if (this.bootTimer.unref) this.bootTimer.unref();
  }

  private armWatchdog(): void {
    if (!this.started || this.watchdogIntervalMs <= 0 || this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => {
      if (!this.started || this.inFlight) return;
      void this.runOnce()
        .then((summary) => {
          if (summary.opened > 0 || summary.failed > 0) {
            console.log(
              `[GeminiAutoOpen] watchdog restore: opened=${summary.opened} alreadyRunning=${summary.alreadyRunning} skipped=${summary.skipped} failed=${summary.failed}`,
            );
          }
        })
        .catch((err) => {
          console.warn('[GeminiAutoOpen] watchdog tick failed:', (err as Error)?.message || err);
        });
    }, this.watchdogIntervalMs);
    if (this.watchdogTimer.unref) this.watchdogTimer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  clearBackoff(profile?: string): void {
    if (profile) this.failureState.delete(profile.toLowerCase());
    else this.failureState.clear();
  }

  getStatus(): {
    running: boolean;
    disabled: boolean;
    hasDisplay: boolean;
    initialDelayMs: number;
    staggerMs: number;
    watchdogIntervalMs: number;
    inFlight: boolean;
    lastSummary: GeminiAutoOpenRunSummary | null;
  } {
    return {
      running: this.started,
      disabled: isGeminiAutoOpenDisabledByEnv(),
      hasDisplay: this.deps.hasDisplay(),
      initialDelayMs: this.initialDelayMs,
      staggerMs: this.staggerMs,
      watchdogIntervalMs: this.watchdogIntervalMs,
      inFlight: this.inFlight !== null,
      lastSummary: this.lastSummary,
    };
  }

  async runOnce(opts?: { ignoreBackoff?: boolean }): Promise<GeminiAutoOpenRunSummary> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.execute(opts).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private recordFailure(profileKey: string): void {
    if (this.failureBackoffBaseMs <= 0) return;
    const prev = this.failureState.get(profileKey);
    const count = (prev?.count ?? 0) + 1;
    const delay = Math.min(
      this.failureBackoffBaseMs * Math.pow(2, count - 1),
      DEFAULT_FAILURE_BACKOFF_MAX_MS,
    );
    this.failureState.set(profileKey, { count, nextRetryAt: this.deps.now() + delay });
  }

  private async execute(opts?: { ignoreBackoff?: boolean }): Promise<GeminiAutoOpenRunSummary> {
    const startedAt = new Date().toISOString();
    const { accounts } = this.deps.listAccounts();
    const results: GeminiAutoOpenAccountResult[] = [];
    let opened = 0;
    let alreadyRunning = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < accounts.length; i++) {
      const acc = accounts[i];
      const profileKey = acc.profile.toLowerCase();
      if (acc.enabled === false) {
        skipped += 1;
        results.push({ profile: acc.profile, port: acc.port, status: 'skipped', reason: 'account_disabled' });
        continue;
      }
      if (acc.autoOpen === false) {
        skipped += 1;
        results.push({ profile: acc.profile, port: acc.port, status: 'skipped', reason: 'disabled' });
        continue;
      }
      if (!acc.existsOnDisk) {
        skipped += 1;
        results.push({ profile: acc.profile, port: acc.port, status: 'skipped', reason: 'missing_profile_dir' });
        continue;
      }

      const reachable = await this.deps.isPortReachable(acc.port);
      if (reachable) {
        this.failureState.delete(profileKey);
        alreadyRunning += 1;
        results.push({ profile: acc.profile, port: acc.port, status: 'already-running' });
        continue;
      }

      if (!opts?.ignoreBackoff) {
        const failInfo = this.failureState.get(profileKey);
        if (failInfo && this.deps.now() < failInfo.nextRetryAt) {
          skipped += 1;
          results.push({ profile: acc.profile, port: acc.port, status: 'skipped', reason: 'backoff' });
          continue;
        }
      }

      if (opened > 0 && this.staggerMs > 0) {
        await this.deps.sleep(this.staggerMs);
      }

      try {
        const res = await this.deps.login({ profile: acc.profile, port: acc.port });
        if (res.ok) {
          this.failureState.delete(profileKey);
          opened += 1;
          results.push({
            profile: acc.profile,
            port: acc.port,
            status: 'opened',
            loggedIn: res.loggedIn,
          });
        } else {
          this.recordFailure(profileKey);
          failed += 1;
          results.push({
            profile: acc.profile,
            port: acc.port,
            status: 'failed',
            reason: `${res.code}: ${res.message}`,
          });
        }
      } catch (err) {
        this.recordFailure(profileKey);
        failed += 1;
        results.push({
          profile: acc.profile,
          port: acc.port,
          status: 'failed',
          reason: (err as Error)?.message || String(err),
        });
      }
    }

    if (opened > 0) {
      try {
        await this.deps.onOpened();
      } catch {
        /* best-effort post-open sync */
      }
    }

    const summary: GeminiAutoOpenRunSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      accountsChecked: accounts.length,
      opened,
      alreadyRunning,
      skipped,
      failed,
      results,
    };
    this.lastSummary = summary;
    return summary;
  }
}

let singleton: GeminiWebAutoStartDaemon | null = null;

export function getGeminiWebAutoStartDaemon(): GeminiWebAutoStartDaemon {
  if (!singleton) singleton = new GeminiWebAutoStartDaemon();
  return singleton;
}
