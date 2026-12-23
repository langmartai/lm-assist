/**
 * Background auto-sync daemon for Gemini Web and Antigravity Web CDP caches.
 *
 * Periodically inspects all registered accounts in `~/.lm-assist/gemini-web/accounts.json`.
 * For any account whose Chrome CDP port is already connected and has an open
 * `gemini.google.com` and/or `antigravity.google.com` tab, it refreshes:
 *   - Gemini Web: conversations list + usage/rate limits
 *   - Antigravity Web: rate limits (5h/weekly buckets) + web sessions list
 *
 * All results are persisted to the independent cache (`~/.lm-assist/gemini-antigravity-cache/`)
 * with `lastUpdated` timestamps so MCP calls can fall back to cached values when
 * browsers disconnect and `bootstrap` can return cached snapshots instantly.
 *
 * Never launches Chrome, never opens new tabs (`openIfMissing: false`), and never
 * overlaps concurrent sync runs.
 */

import { listTargets, type CDPTarget } from './browser-control';
import { listGeminiAccounts } from './gemini-web-accounts';
import { geminiWebCdpAction } from './gemini-web-cdp';
import { antigravityWebAction } from '../antigravity/antigravity-web-cdp';

const DEFAULT_INTERVAL_MS = 5 * 60_000; // 5 minutes
const MIN_INTERVAL_MS = 30_000;
const DEFAULT_INITIAL_DELAY_MS = 15_000;

export interface WebCdpSyncAccountSummary {
  profile: string;
  port: number;
  connected: boolean;
  geminiConversations?: boolean;
  geminiUsage?: boolean;
  antigravityRateLimits?: boolean;
  antigravitySessions?: boolean;
}

export interface WebCdpSyncRunSummary {
  startedAt: string;
  finishedAt: string;
  accountsChecked: number;
  accountsConnected: number;
  results: WebCdpSyncAccountSummary[];
}

export interface WebCdpSyncDeps {
  listAccounts?: typeof listGeminiAccounts;
  listTargets?: (port: number) => Promise<CDPTarget[]>;
  geminiAction?: (action: string, params: Record<string, unknown>) => Promise<{ ok: boolean }>;
  antigravityAction?: (action: 'rate-limits' | 'sessions', params: Record<string, unknown>) => Promise<{ ok: boolean }>;
}

function isSyncDisabledByEnv(): boolean {
  const raw = (process.env.LM_ASSIST_WEB_CDP_SYNC_DISABLED || '').trim().toLowerCase();
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  if (process.env.NODE_ENV === 'test') return true;
  return false;
}

function resolveIntervalMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.max(MIN_INTERVAL_MS, Math.floor(override));
  }
  const envVal = parseInt(process.env.LM_ASSIST_WEB_CDP_SYNC_INTERVAL_MS || '', 10);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.max(MIN_INTERVAL_MS, envVal);
  }
  return DEFAULT_INTERVAL_MS;
}

function resolveInitialDelayMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.floor(override);
  }
  const envVal = parseInt(process.env.LM_ASSIST_WEB_CDP_SYNC_INITIAL_DELAY_MS || '', 10);
  if (Number.isFinite(envVal) && envVal >= 0) return envVal;
  return DEFAULT_INITIAL_DELAY_MS;
}

export class GeminiAntigravitySyncDaemon {
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly deps: Required<WebCdpSyncDeps>;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<WebCdpSyncRunSummary> | null = null;
  private lastSummary: WebCdpSyncRunSummary | null = null;
  private started = false;

  constructor(opts: { intervalMs?: number; initialDelayMs?: number; deps?: WebCdpSyncDeps } = {}) {
    this.intervalMs = resolveIntervalMs(opts.intervalMs);
    this.initialDelayMs = resolveInitialDelayMs(opts.initialDelayMs);
    this.deps = {
      listAccounts: opts.deps?.listAccounts ?? listGeminiAccounts,
      listTargets: opts.deps?.listTargets ?? listTargets,
      geminiAction: opts.deps?.geminiAction ?? geminiWebCdpAction,
      antigravityAction: opts.deps?.antigravityAction ?? antigravityWebAction,
    };
  }

  start(): void {
    if (this.started || isSyncDisabledByEnv()) return;
    this.started = true;

    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.syncOnce().catch(() => { /* best-effort background sync */ });
    }, this.initialDelayMs);
    if (this.initialTimer.unref) this.initialTimer.unref();

    this.periodicTimer = setInterval(() => {
      void this.syncOnce().catch(() => { /* best-effort background sync */ });
    }, this.intervalMs);
    if (this.periodicTimer.unref) this.periodicTimer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  getStatus(): {
    running: boolean;
    disabled: boolean;
    intervalMs: number;
    inFlight: boolean;
    lastSummary: WebCdpSyncRunSummary | null;
  } {
    return {
      running: this.started,
      disabled: isSyncDisabledByEnv(),
      intervalMs: this.intervalMs,
      inFlight: this.inFlight !== null,
      lastSummary: this.lastSummary,
    };
  }

  async syncOnce(): Promise<WebCdpSyncRunSummary> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runSync().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runSync(): Promise<WebCdpSyncRunSummary> {
    const startedAt = new Date().toISOString();
    const reg = this.deps.listAccounts();
    const results: WebCdpSyncAccountSummary[] = [];

    for (const acc of reg.accounts) {
      if (acc.enabled === false) continue;
      const row: WebCdpSyncAccountSummary = {
        profile: acc.profile,
        port: acc.port,
        connected: false,
      };
      let targets: CDPTarget[];
      try {
        targets = await this.deps.listTargets(acc.port);
      } catch {
        results.push(row);
        continue;
      }

      row.connected = true;
      const hasGeminiTab = targets.some(
        (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''),
      );
      const hasAntigravityTab = targets.some(
        (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?antigravity\.google\.com(\/|$)/i.test(t.url || ''),
      );

      if (hasGeminiTab) {
        try {
          const convRes = await this.deps.geminiAction('conversations', {
            account: acc.profile,
            limit: 30,
          });
          row.geminiConversations = convRes.ok;
        } catch {
          row.geminiConversations = false;
        }
        try {
          const usageRes = await this.deps.geminiAction('usage', {
            account: acc.profile,
          });
          row.geminiUsage = usageRes.ok;
        } catch {
          row.geminiUsage = false;
        }
      }

      if (hasAntigravityTab) {
        try {
          const rlRes = await this.deps.antigravityAction('rate-limits', {
            account: acc.profile,
            openIfMissing: false,
          });
          row.antigravityRateLimits = rlRes.ok;
        } catch {
          row.antigravityRateLimits = false;
        }
        try {
          const sessRes = await this.deps.antigravityAction('sessions', {
            account: acc.profile,
            openIfMissing: false,
          });
          row.antigravitySessions = sessRes.ok;
        } catch {
          row.antigravitySessions = false;
        }
      }

      results.push(row);
    }

    const summary: WebCdpSyncRunSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      accountsChecked: reg.accounts.length,
      accountsConnected: results.filter((r) => r.connected).length,
      results,
    };
    this.lastSummary = summary;
    return summary;
  }
}

let singleton: GeminiAntigravitySyncDaemon | null = null;

export function getGeminiAntigravitySyncDaemon(): GeminiAntigravitySyncDaemon {
  if (!singleton) singleton = new GeminiAntigravitySyncDaemon();
  return singleton;
}
