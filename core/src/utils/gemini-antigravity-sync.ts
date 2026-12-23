/**
 * Background auto-sync daemon for Gemini Web and Antigravity Web CDP caches.
 *
 * Periodically inspects all registered accounts in `~/.lm-assist/gemini-web/accounts.json`.
 * For any account whose Chrome CDP port is already connected and has an open
 * `gemini.google.com` and/or `antigravity.google.com` tab, it first runs a cheap,
 * zero-server-API passive DOM fingerprint check against the open browser tab:
 *   - If the browser tab has NO recent update (unchanged DOM fingerprint) AND a
 *     fresh cached snapshot already exists on disk, active server fetches are SKIPPED.
 *   - If the cache is missing, the browser DOM changed, the idle/TTL ceiling elapsed,
 *     or `syncOnce({ force: true })` was requested, it refreshes:
 *       - Gemini Web: conversations list + usage/rate limits
 *       - Antigravity Web: rate limits (5h/weekly buckets) + web sessions list
 *
 * All results are persisted to the independent cache (`~/.lm-assist/gemini-antigravity-cache/`)
 * with `lastUpdated` timestamps so MCP calls can fall back to cached values when
 * browsers disconnect and `bootstrap` can return cached snapshots instantly.
 *
 * Never launches Chrome, never opens new tabs (`openIfMissing: false`), and never
 * overlaps concurrent sync runs.
 */

import { evalInTab, listTargets, type CDPTarget } from './browser-control';
import { listGeminiAccounts } from './gemini-web-accounts';
import { geminiWebCdpAction } from './gemini-web-cdp';
import { antigravityWebAction } from '../antigravity/antigravity-web-cdp';
import {
  getCachedEntry,
  isCacheFresh,
  resolveAccountCacheKey,
} from './gemini-antigravity-cache';

const DEFAULT_INTERVAL_MS = 5 * 60_000; // 5 minutes
const MIN_INTERVAL_MS = 30_000;
const DEFAULT_INITIAL_DELAY_MS = 15_000;
const DEFAULT_MAX_IDLE_REFRESH_MS = 30 * 60_000; // 30 minutes fallback ceiling when browser is idle
const DEFAULT_RATE_LIMITS_TTL_MS = 15 * 60_000; // 15 minutes ceiling for quota/rate-limits

export type SyncSkipReason = 'no-browser-change';

export interface WebCdpSyncAccountSummary {
  profile: string;
  port: number;
  connected: boolean;
  geminiConversations?: boolean;
  geminiUsage?: boolean;
  geminiSkipped?: SyncSkipReason;
  antigravityRateLimits?: boolean;
  antigravityRateLimitsSkipped?: SyncSkipReason;
  antigravitySessions?: boolean;
  antigravitySessionsSkipped?: SyncSkipReason;
}

export interface WebCdpSyncRunSummary {
  startedAt: string;
  finishedAt: string;
  forced?: boolean;
  accountsChecked: number;
  accountsConnected: number;
  results: WebCdpSyncAccountSummary[];
}

export interface WebCdpSyncDeps {
  listAccounts?: typeof listGeminiAccounts;
  listTargets?: (port: number) => Promise<CDPTarget[]>;
  probeGeminiDom?: (port: number, tabId: string) => Promise<string | null>;
  probeAntigravityDom?: (port: number, tabId: string) => Promise<string | null>;
  geminiAction?: (action: string, params: Record<string, unknown>) => Promise<{ ok: boolean }>;
  antigravityAction?: (action: 'rate-limits' | 'sessions', params: Record<string, unknown>) => Promise<{ ok: boolean }>;
}

/**
 * Passive, zero-server-API DOM fingerprint for an open gemini.google.com tab.
 * Captures current route, title, top sidebar conversation links, and visible turn count.
 */
export async function probeGeminiDomFingerprint(port: number, tabId: string): Promise<string | null> {
  const expression = `(() => {
    try {
      const path = String(location.pathname || '');
      const title = String(document.title || '').trim().slice(0, 120);
      const links = Array.from(document.querySelectorAll('a[href*="/app/"]'))
        .slice(0, 10)
        .map((a) => (a.getAttribute('href') || '') + '|' + (a.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60));
      const turns = document.querySelectorAll('model-response, user-query, [data-message-id]').length;
      return JSON.stringify({ p: path, t: title, l: links, n: turns });
    } catch {
      return null;
    }
  })()`;
  try {
    const ev = await evalInTab(port, tabId, { expression, timeoutMs: 3000 });
    return ev.ok && typeof ev.result === 'string' && ev.result.length > 0 ? ev.result : null;
  } catch {
    return null;
  }
}

/**
 * Passive, zero-server-API DOM fingerprint for an open antigravity.google.com tab.
 * Captures current route, title, and visible sidebar session links/labels.
 */
export async function probeAntigravityDomFingerprint(port: number, tabId: string): Promise<string | null> {
  const expression = `(() => {
    try {
      const path = String(location.pathname || '');
      const title = String(document.title || '').trim().slice(0, 120);
      const items = Array.from(document.querySelectorAll('a[href*="/remote"], a[href*="/session"], [data-session-id], nav a'))
        .slice(0, 15)
        .map((el) => (el.getAttribute('href') || el.getAttribute('data-session-id') || '') + '|' + (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60));
      return JSON.stringify({ p: path, t: title, i: items });
    } catch {
      return null;
    }
  })()`;
  try {
    const ev = await evalInTab(port, tabId, { expression, timeoutMs: 3000 });
    return ev.ok && typeof ev.result === 'string' && ev.result.length > 0 ? ev.result : null;
  } catch {
    return null;
  }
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

function resolveDurationMs(override: number | undefined, envKey: string, fallback: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = parseInt(process.env[envKey] || '', 10);
  if (Number.isFinite(envVal) && envVal > 0) return envVal;
  return fallback;
}

export class GeminiAntigravitySyncDaemon {
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly maxIdleRefreshMs: number;
  private readonly rateLimitsTtlMs: number;
  private readonly deps: Required<WebCdpSyncDeps>;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<WebCdpSyncRunSummary> | null = null;
  private lastSummary: WebCdpSyncRunSummary | null = null;
  private readonly lastGeminiFingerprint = new Map<string, string>();
  private readonly lastAntigravityFingerprint = new Map<string, string>();
  private started = false;

  constructor(opts: {
    intervalMs?: number;
    initialDelayMs?: number;
    maxIdleRefreshMs?: number;
    rateLimitsTtlMs?: number;
    deps?: WebCdpSyncDeps;
  } = {}) {
    this.intervalMs = resolveIntervalMs(opts.intervalMs);
    this.initialDelayMs = resolveInitialDelayMs(opts.initialDelayMs);
    this.maxIdleRefreshMs = resolveDurationMs(
      opts.maxIdleRefreshMs,
      'LM_ASSIST_WEB_CDP_SYNC_MAX_IDLE_MS',
      DEFAULT_MAX_IDLE_REFRESH_MS,
    );
    this.rateLimitsTtlMs = resolveDurationMs(
      opts.rateLimitsTtlMs,
      'LM_ASSIST_WEB_CDP_SYNC_RATE_LIMITS_TTL_MS',
      DEFAULT_RATE_LIMITS_TTL_MS,
    );
    this.deps = {
      listAccounts: opts.deps?.listAccounts ?? listGeminiAccounts,
      listTargets: opts.deps?.listTargets ?? listTargets,
      probeGeminiDom: opts.deps?.probeGeminiDom ?? probeGeminiDomFingerprint,
      probeAntigravityDom: opts.deps?.probeAntigravityDom ?? probeAntigravityDomFingerprint,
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
    maxIdleRefreshMs: number;
    rateLimitsTtlMs: number;
    inFlight: boolean;
    lastSummary: WebCdpSyncRunSummary | null;
  } {
    return {
      running: this.started,
      disabled: isSyncDisabledByEnv(),
      intervalMs: this.intervalMs,
      maxIdleRefreshMs: this.maxIdleRefreshMs,
      rateLimitsTtlMs: this.rateLimitsTtlMs,
      inFlight: this.inFlight !== null,
      lastSummary: this.lastSummary,
    };
  }

  async syncOnce(opts: { force?: boolean } = {}): Promise<WebCdpSyncRunSummary> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runSync(Boolean(opts.force)).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runSync(force: boolean): Promise<WebCdpSyncRunSummary> {
    const startedAt = new Date().toISOString();
    const reg = this.deps.listAccounts();
    const results: WebCdpSyncAccountSummary[] = [];

    for (const acc of reg.accounts) {
      if (acc.enabled === false) continue;
      const accountKey = resolveAccountCacheKey({ profile: acc.profile, email: acc.email, port: acc.port });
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
      const geminiTab = targets.find(
        (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?gemini\.google\.com(\/|$)/i.test(t.url || ''),
      );
      const antigravityTab = targets.find(
        (t) => t.type === 'page' && /^https?:\/\/([^/]+\.)?antigravity\.google\.com(\/|$)/i.test(t.url || ''),
      );

      if (geminiTab) {
        const geminiFp = force
          ? null
          : await this.deps.probeGeminiDom(acc.port, geminiTab.id).catch(() => null);
        const cachedConvs = getCachedEntry('gemini', accountKey, 'conversations');
        const cachedUsage = getCachedEntry('gemini', accountKey, 'usage');
        const prevFp = this.lastGeminiFingerprint.get(accountKey);
        const browserUnchanged = geminiFp !== null && prevFp === geminiFp;
        const cacheWarmAndFresh =
          cachedConvs !== null &&
          cachedUsage !== null &&
          isCacheFresh(cachedConvs, this.maxIdleRefreshMs) &&
          isCacheFresh(cachedUsage, this.maxIdleRefreshMs);

        if (!force && browserUnchanged && cacheWarmAndFresh) {
          row.geminiSkipped = 'no-browser-change';
        } else {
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
          if (geminiFp !== null) {
            this.lastGeminiFingerprint.set(accountKey, geminiFp);
          } else if (force) {
            const refreshedFp = await this.deps.probeGeminiDom(acc.port, geminiTab.id).catch(() => null);
            if (refreshedFp !== null) this.lastGeminiFingerprint.set(accountKey, refreshedFp);
          }
        }
      }

      if (antigravityTab) {
        const agFp = force
          ? null
          : await this.deps.probeAntigravityDom(acc.port, antigravityTab.id).catch(() => null);
        const cachedRl = getCachedEntry('antigravity', accountKey, 'rate-limits');
        const cachedSess = getCachedEntry('antigravity', accountKey, 'sessions');
        const prevAgFp = this.lastAntigravityFingerprint.get(accountKey);
        const agUnchanged = agFp !== null && prevAgFp === agFp;

        if (!force && agUnchanged && cachedRl !== null && isCacheFresh(cachedRl, this.rateLimitsTtlMs)) {
          row.antigravityRateLimitsSkipped = 'no-browser-change';
        } else {
          try {
            const rlRes = await this.deps.antigravityAction('rate-limits', {
              account: acc.profile,
              openIfMissing: false,
            });
            row.antigravityRateLimits = rlRes.ok;
          } catch {
            row.antigravityRateLimits = false;
          }
        }

        if (!force && agUnchanged && cachedSess !== null && isCacheFresh(cachedSess, this.maxIdleRefreshMs)) {
          row.antigravitySessionsSkipped = 'no-browser-change';
        } else {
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

        if (agFp !== null) {
          this.lastAntigravityFingerprint.set(accountKey, agFp);
        } else if (force) {
          const refreshedAgFp = await this.deps.probeAntigravityDom(acc.port, antigravityTab.id).catch(() => null);
          if (refreshedAgFp !== null) this.lastAntigravityFingerprint.set(accountKey, refreshedAgFp);
        }
      }

      results.push(row);
    }

    const summary: WebCdpSyncRunSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      ...(force ? { forced: true } : {}),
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
