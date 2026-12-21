/**
 * Multi-account Google Antigravity Web (`antigravity.google.com/remote`) CDP controller.
 *
 * Reuses the same isolated Chrome profiles and CDP ports (9225+) tracked in
 * `~/.lm-assist/gemini-web/accounts.json` so all signed-in Google accounts can:
 *   - Query multi-account status, plan tier, and per-model Antigravity rate limits / quotas
 *   - List Remote Control machine profiles (online/offline, version, last seen) & connect to them
 *   - List and read web sessions (Remote Control + Cloud Remote Agents)
 *   - Send input to existing sessions or create new sessions on any connected machine or cloud
 *   - Switch active models
 *
 * Uses native Antigravity RPCs (`ListInstances`, `ListAvailableModels`, `GetUserProfile`,
 * `ListProjects`, `ListConversations`) with SAPISIDHASH inside the signed-in tab for fast,
 * locale-independent reads, combined with stable `data-testid` DOM selectors for interactive
 * machine switching, session navigation, and prompt submission.
 */

import { evalInTab, httpPutJSON, listTargets, navigateTab, sendCDP, type CDPTarget } from '../utils/browser-control';
import { listGeminiAccounts, resolveGeminiAccountPort, type GeminiWebAccountRecord } from '../utils/gemini-web-accounts';
import {
  annotateCachePayload,
  getCachedEntry,
  isCacheFresh,
  resolveAccountCacheKey,
  setCachedEntry,
} from '../utils/gemini-antigravity-cache';

function parseBoolOpt(v: unknown): boolean {
  return v === true || v === 'true' || v === '1';
}

function resolveAgCacheMeta(
  port: number,
  account: GeminiWebAccountRecord | null,
): { accountKey: string; profile: string | null; email: string | null; port: number } {
  let acc = account;
  if (!acc) {
    acc = listGeminiAccounts().accounts.find((a) => a.port === port) ?? null;
  }
  const profile = acc?.profile ?? null;
  const email = acc?.email ?? null;
  return {
    accountKey: resolveAccountCacheKey({ profile, email, port }),
    profile,
    email,
    port,
  };
}

interface AntigravitySessionItem {
  title: string;
  project?: string | null;
  machine?: string | null;
  instanceId?: string | null;
  source?: string | null;
  [key: string]: unknown;
}

function filterAntigravitySessions<T extends AntigravitySessionItem>(
  allSessions: T[],
  opts: Record<string, unknown>,
): { total: number; sessions: T[] } {
  let sessions = [...allSessions];
  const machineFilter = typeof opts.machine === 'string' ? opts.machine.trim().toLowerCase() : '';
  const instanceFilter = typeof opts.instanceId === 'string' ? opts.instanceId.trim().toLowerCase() : '';
  const projectFilter = typeof opts.project === 'string' ? opts.project.trim().toLowerCase() : '';
  const queryFilter = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? Math.min(200, Math.floor(opts.limit)) : 50;

  if (machineFilter) {
    sessions = sessions.filter(
      (s) =>
        (s.machine || '').toLowerCase().includes(machineFilter) ||
        (s.instanceId || '').toLowerCase() === machineFilter ||
        (machineFilter === 'cloud' && s.source === 'cloud'),
    );
  }
  if (instanceFilter) {
    sessions = sessions.filter((s) => (s.instanceId || '').toLowerCase() === instanceFilter);
  }
  if (projectFilter) {
    sessions = sessions.filter((s) => (s.project || '').toLowerCase().includes(projectFilter));
  }
  if (queryFilter) {
    sessions = sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(queryFilter) ||
        (s.project || '').toLowerCase().includes(queryFilter) ||
        (s.machine || '').toLowerCase().includes(queryFilter),
    );
  }
  return { total: sessions.length, sessions: sessions.slice(0, limit) };
}

async function evalTab(
  port: number,
  tabId: string,
  expr: string,
  timeoutMs?: number,
): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }> {
  const res = await evalInTab(port, tabId, { expression: expr, returnByValue: true, awaitPromise: true, timeoutMs });
  if (!res.ok) return res;
  return { ok: true, value: res.result };
}

export const ANTIGRAVITY_WEB_URL = 'https://antigravity.google.com/remote';
export const ANTIGRAVITY_WEB_API_KEY = 'AIzaSyCUicsvglkMf8CM2MPlGjopIcIxu3VJEDU';

export const ANTIGRAVITY_WEB_READ_ACTIONS = [
  'accounts',
  'status',
  'rate-limits',
  'machines',
  'sessions',
  'session',
] as const;

export const ANTIGRAVITY_WEB_WRITE_ACTIONS = [
  'open',
  'connect-machine',
  'send',
  'create',
  'switch-model',
] as const;

export type AntigravityWebReadAction = (typeof ANTIGRAVITY_WEB_READ_ACTIONS)[number];
export type AntigravityWebWriteAction = (typeof ANTIGRAVITY_WEB_WRITE_ACTIONS)[number];

export interface AntigravityWebError {
  ok: false;
  code: string;
  message: string;
  data?: unknown;
}

export interface AntigravityWebOk<T = Record<string, unknown>> {
  ok: true;
  data: T;
}

export type AntigravityWebResult<T = Record<string, unknown>> = AntigravityWebOk<T> | AntigravityWebError;

export interface AntigravityMachineProfile {
  id: string;
  name: string;
  version: string | null;
  online: boolean;
  status: 'online' | 'offline' | 'unknown';
  lastSeenAt: string | null;
}

export interface AntigravityModelQuota {
  id: number;
  label: string;
  slug: string | null;
  badge: string | null;
  description: string | null;
  isDefault: boolean;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetAt: string | null;
  rateLimited: boolean;
}

export interface AntigravityUserProfile {
  email: string | null;
  planId: string | null;
  planName: string | null;
  upgradeText: string | null;
  upgradeUrl: string | null;
}

export interface AntigravityQuotaBucket {
  id: string;
  label: string;
  window: '5h' | 'weekly' | string;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetAt: string | null;
  resetMessage: string | null;
  rateLimited: boolean;
}

export interface AntigravityQuotaGroup {
  name: string;
  modelsDescription: string | null;
  fiveHour: AntigravityQuotaBucket | null;
  weekly: AntigravityQuotaBucket | null;
  buckets: AntigravityQuotaBucket[];
}

export interface AntigravityQuotaSummary {
  groups: AntigravityQuotaGroup[];
  footnote: string | null;
}

export interface AntigravityRateLimitSummary {
  totalModels: number;
  availableModels: number;
  rateLimitedModels: number;
  lowestRemainingPercent: number | null;
  earliestResetAt: string | null;
  lowestFiveHourPercent: number | null;
  earliestFiveHourResetAt: string | null;
  lowestWeeklyPercent: number | null;
  earliestWeeklyResetAt: string | null;
}

export interface AntigravityParsedConvRef {
  source: 'remote-control' | 'cloud';
  instanceId: string | null;
  convId: string;
  href: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function epochToIso(sec: unknown): string | null {
  const n = typeof sec === 'string' ? Number(sec) : typeof sec === 'number' ? sec : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

/** Parse `devtools_jetski_boq_api_proto.ApiService/ListInstances` JSON-protobuf array. */
export function parseAntigravityInstances(raw: unknown): AntigravityMachineProfile[] {
  if (!Array.isArray(raw) || !Array.isArray(raw[0])) return [];
  const out: AntigravityMachineProfile[] = [];
  for (const row of raw[0]) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
    const id = row[0].trim();
    if (!id) continue;
    const meta = Array.isArray(row[1]) ? row[1] : [];
    const name = typeof meta[0] === 'string' && meta[0].trim() ? meta[0].trim() : id;
    const version = typeof meta[1] === 'string' && meta[1].trim() ? meta[1].trim() : null;
    const statusNum = typeof row[2] === 'number' ? row[2] : 0;
    const online = statusNum === 1;
    const status: AntigravityMachineProfile['status'] =
      statusNum === 1 ? 'online' : statusNum === 2 ? 'offline' : 'unknown';
    const tsTuple = Array.isArray(row[3]) ? row[3] : null;
    const lastSeenAt = tsTuple ? epochToIso(tsTuple[0]) : null;
    out.push({ id, name, version, online, status, lastSeenAt });
  }
  return out;
}

/** Parse `JetskiRemoteAgentProxyService/ListAvailableModels` JSON-protobuf array. */
export function parseAntigravityModels(raw: unknown): AntigravityModelQuota[] {
  if (!Array.isArray(raw) || !Array.isArray(raw[0])) return [];
  const out: AntigravityModelQuota[] = [];
  for (const row of raw[0]) {
    if (!Array.isArray(row) || typeof row[0] !== 'number' || typeof row[1] !== 'string') continue;
    const quotaTuple = Array.isArray(row[4]) ? row[4] : null;
    const frac =
      quotaTuple && typeof quotaTuple[0] === 'number' && Number.isFinite(quotaTuple[0])
        ? Math.max(0, Math.min(1, quotaTuple[0]))
        : null;
    const resetArr = quotaTuple && Array.isArray(quotaTuple[1]) ? quotaTuple[1] : null;
    const resetAt = resetArr ? epochToIso(resetArr[0]) : null;
    const remainingPercent = frac !== null ? Math.round(frac * 100) : null;
    out.push({
      id: row[0],
      label: row[1],
      slug: typeof row[5] === 'string' && row[5].trim() ? row[5].trim() : null,
      badge: typeof row[6] === 'string' && row[6].trim() ? row[6].trim() : null,
      description: typeof row[7] === 'string' && row[7].trim() ? row[7].trim() : null,
      isDefault: row[3] === 1 || row[3] === true,
      remainingFraction: frac,
      remainingPercent,
      resetAt,
      rateLimited: frac !== null ? frac <= 0 : false,
    });
  }
  return out;
}

/** Parse `JetskiRemoteAgentProxyService/GetUserProfile` JSON-protobuf array. */
export function parseAntigravityUserProfile(raw: unknown): AntigravityUserProfile {
  if (!Array.isArray(raw)) {
    return { email: null, planId: null, planName: null, upgradeText: null, upgradeUrl: null };
  }
  const email = typeof raw[0] === 'string' && raw[0].trim() ? raw[0].trim() : null;
  const tier = Array.isArray(raw[1]) ? raw[1] : [];
  return {
    email,
    planId: typeof tier[0] === 'string' && tier[0].trim() ? tier[0].trim() : null,
    planName: typeof tier[1] === 'string' && tier[1].trim() ? tier[1].trim() : null,
    upgradeText: typeof tier[2] === 'string' && tier[2].trim() ? tier[2].trim() : null,
    upgradeUrl: typeof tier[3] === 'string' && tier[3].trim() ? tier[3].trim() : null,
  };
}

/** Parse `JetskiRemoteAgentProxyService/GetUserQuotaSummary` JSON-protobuf array (5h + weekly buckets per model group). */
export function parseAntigravityQuotaSummary(raw: unknown): AntigravityQuotaSummary {
  if (!Array.isArray(raw) || !Array.isArray(raw[0])) {
    return { groups: [], footnote: null };
  }
  const groups: AntigravityQuotaGroup[] = [];
  let footnote: string | null = null;

  for (const section of raw[0]) {
    if (!Array.isArray(section)) continue;
    if (!footnote && typeof section[2] === 'string' && section[2].trim()) {
      footnote = section[2].trim();
    }
    const rawGroups = Array.isArray(section[1]) ? section[1] : [];
    for (const grp of rawGroups) {
      if (!Array.isArray(grp)) continue;
      const rawBuckets = Array.isArray(grp[0]) ? grp[0] : [];
      const name = typeof grp[1] === 'string' && grp[1].trim() ? grp[1].trim() : 'Models';
      const modelsDescription = typeof grp[2] === 'string' && grp[2].trim() ? grp[2].trim() : null;
      const buckets: AntigravityQuotaBucket[] = [];

      for (const b of rawBuckets) {
        if (!Array.isArray(b) || typeof b[0] !== 'string') continue;
        const id = b[0].trim();
        if (!id) continue;
        const label = typeof b[1] === 'string' && b[1].trim() ? b[1].trim() : id;
        const rawWindow = typeof b[2] === 'string' && b[2].trim() ? b[2].trim().toLowerCase() : '';
        const window: AntigravityQuotaBucket['window'] =
          rawWindow === '5h' || id.endsWith('-5h')
            ? '5h'
            : rawWindow === 'weekly' || id.endsWith('-weekly')
              ? 'weekly'
              : rawWindow || id;
        const frac =
          typeof b[3] === 'number' && Number.isFinite(b[3])
            ? Math.max(0, Math.min(1, b[3]))
            : null;
        const resetArr = Array.isArray(b[5]) ? b[5] : null;
        const resetAt = resetArr ? epochToIso(resetArr[0]) : null;
        const resetMessage = typeof b[6] === 'string' && b[6].trim() ? b[6].trim() : null;
        const remainingPercent = frac !== null ? Math.round(frac * 100) : null;
        buckets.push({
          id,
          label,
          window,
          remainingFraction: frac,
          remainingPercent,
          resetAt,
          resetMessage,
          rateLimited: frac !== null ? frac <= 0 : false,
        });
      }

      if (buckets.length === 0) continue;
      const fiveHour = buckets.find((b) => b.window === '5h') ?? null;
      const weekly = buckets.find((b) => b.window === 'weekly') ?? null;
      groups.push({ name, modelsDescription, fiveHour, weekly, buckets });
    }
  }

  return { groups, footnote };
}

/** Summarize model quotas and 5h/weekly quota groups into aggregate rate-limit health metrics. */
export function summarizeRateLimits(
  models: ReadonlyArray<AntigravityModelQuota>,
  quotaGroups: ReadonlyArray<AntigravityQuotaGroup> = [],
): AntigravityRateLimitSummary {
  let availableModels = 0;
  let rateLimitedModels = 0;
  let lowestRemainingPercent: number | null = null;
  let earliestResetMs: number | null = null;
  let lowestFiveHourPercent: number | null = null;
  let earliestFiveHourResetMs: number | null = null;
  let lowestWeeklyPercent: number | null = null;
  let earliestWeeklyResetMs: number | null = null;

  for (const m of models) {
    if (m.rateLimited) rateLimitedModels += 1;
    else availableModels += 1;
    if (m.remainingPercent !== null) {
      if (lowestRemainingPercent === null || m.remainingPercent < lowestRemainingPercent) {
        lowestRemainingPercent = m.remainingPercent;
      }
    }
    if (m.resetAt) {
      const ms = Date.parse(m.resetAt);
      if (Number.isFinite(ms) && (earliestResetMs === null || ms < earliestResetMs)) {
        earliestResetMs = ms;
      }
    }
  }

  for (const g of quotaGroups) {
    for (const b of g.buckets) {
      if (b.remainingPercent !== null) {
        if (lowestRemainingPercent === null || b.remainingPercent < lowestRemainingPercent) {
          lowestRemainingPercent = b.remainingPercent;
        }
      }
      if (b.window === '5h') {
        if (b.remainingPercent !== null && (lowestFiveHourPercent === null || b.remainingPercent < lowestFiveHourPercent)) {
          lowestFiveHourPercent = b.remainingPercent;
        }
        if (b.resetAt) {
          const ms = Date.parse(b.resetAt);
          if (Number.isFinite(ms) && (earliestFiveHourResetMs === null || ms < earliestFiveHourResetMs)) {
            earliestFiveHourResetMs = ms;
          }
        }
      } else if (b.window === 'weekly') {
        if (b.remainingPercent !== null && (lowestWeeklyPercent === null || b.remainingPercent < lowestWeeklyPercent)) {
          lowestWeeklyPercent = b.remainingPercent;
        }
        if (b.resetAt) {
          const ms = Date.parse(b.resetAt);
          if (Number.isFinite(ms) && (earliestWeeklyResetMs === null || ms < earliestWeeklyResetMs)) {
            earliestWeeklyResetMs = ms;
          }
        }
      }
    }
  }

  return {
    totalModels: models.length,
    availableModels,
    rateLimitedModels,
    lowestRemainingPercent,
    earliestResetAt: earliestResetMs !== null ? new Date(earliestResetMs).toISOString() : null,
    lowestFiveHourPercent,
    earliestFiveHourResetAt: earliestFiveHourResetMs !== null ? new Date(earliestFiveHourResetMs).toISOString() : null,
    lowestWeeklyPercent,
    earliestWeeklyResetAt: earliestWeeklyResetMs !== null ? new Date(earliestWeeklyResetMs).toISOString() : null,
  };
}

/** Parse an Antigravity Web conversation link or URL into its source, instanceId, and convId. */
export function parseAntigravityConvHref(input: string): AntigravityParsedConvRef | null {
  const raw = (input || '').trim();
  if (!raw) return null;
  let pathname = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      pathname = new URL(raw).pathname;
    }
  } catch {
    /* keep raw */
  }
  // Pattern 1: /remote/c/rc~<instanceId>~<convId>
  const mRc = pathname.match(/\/remote\/c\/rc~([^~/]+)~([^/?#]+)/i);
  if (mRc) {
    return {
      source: 'remote-control',
      instanceId: decodeURIComponent(mRc[1]),
      convId: decodeURIComponent(mRc[2]),
      href: `/remote/c/rc~${mRc[1]}~${mRc[2]}`,
    };
  }
  // Pattern 2: /remote/r/<instanceId>/c/<convId>
  const mRoute = pathname.match(/\/remote\/r\/([^/]+)\/c\/([^/?#]+)/i);
  if (mRoute) {
    return {
      source: 'remote-control',
      instanceId: decodeURIComponent(mRoute[1]),
      convId: decodeURIComponent(mRoute[2]),
      href: `/remote/c/rc~${mRoute[1]}~${mRoute[2]}`,
    };
  }
  // Pattern 3: /remote/c/<cloudConvId>
  const mCloud = pathname.match(/\/remote\/c\/([^/?#]+)/i);
  if (mCloud) {
    const id = decodeURIComponent(mCloud[1]);
    return {
      source: 'cloud',
      instanceId: null,
      convId: id,
      href: `/remote/c/${encodeURIComponent(id)}`,
    };
  }
  return null;
}

function isAntigravityHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === 'antigravity.google.com';
  } catch {
    return false;
  }
}

async function resolveAccountTarget(opts: Record<string, unknown>): Promise<
  | { ok: true; port: number; account: GeminiWebAccountRecord | null }
  | AntigravityWebError
> {
  const portOpt = typeof opts.port === 'number' && Number.isFinite(opts.port) ? opts.port : undefined;
  const accountOpt =
    typeof opts.account === 'string' && opts.account.trim()
      ? opts.account.trim()
      : typeof opts.profile === 'string' && opts.profile.trim()
        ? opts.profile.trim()
        : undefined;
  const resolved = resolveGeminiAccountPort({ account: accountOpt, port: portOpt });
  if (!resolved.ok) {
    return { ok: false, code: resolved.code, message: resolved.message };
  }
  return { ok: true, port: resolved.port, account: resolved.account };
}

async function findAntigravityTab(port: number): Promise<CDPTarget | null> {
  const targets = await listTargets(port);
  const pages = targets.filter((t) => t.type === 'page' && isAntigravityHost(t.url || ''));
  return pages.find((t) => (t.url || '').includes('/remote')) || pages[0] || null;
}

async function waitForAntigravityReady(port: number, tabId: string, timeoutMs = 15000): Promise<{ ready: boolean; loggedIn: boolean; url: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await evalTab(
        port,
        tabId,
        `(() => {
          const href = location.href;
          const loggedIn = /(?:^|;\\s*)(?:__Secure-3PAPISID|SAPISID)=/.test(document.cookie);
          const hasApp = Boolean(
            document.querySelector('[data-testid="new-conversation-button"]') ||
            document.querySelector('[data-testid="instance-selector-trigger"]') ||
            document.querySelector('[aria-label="Message input"]') ||
            document.querySelector('[data-testid="conversation-list-sidebar"]')
          );
          const needsLogin = /accounts\\.google\\.com/i.test(href);
          return { href, loggedIn, hasApp, needsLogin };
        })()`,
        5000,
      );
      if (res.ok && res.value && typeof res.value === 'object') {
        const v = res.value as { href: string; loggedIn: boolean; hasApp: boolean; needsLogin: boolean };
        if (v.needsLogin) return { ready: true, loggedIn: false, url: v.href };
        if (v.hasApp) return { ready: true, loggedIn: v.loggedIn, url: v.href };
      }
    } catch {
      /* tab navigating */
    }
    await sleep(450);
  }
  const tab = (await listTargets(port)).find((t) => t.id === tabId);
  return { ready: false, loggedIn: false, url: tab?.url || '' };
}

async function ensureAntigravityTab(
  port: number,
  opts: { openIfMissing?: boolean; url?: string; bringToFront?: boolean } = {},
): Promise<{ ok: true; tab: CDPTarget; created: boolean } | AntigravityWebError> {
  let targets: CDPTarget[];
  try {
    targets = await listTargets(port);
  } catch (e) {
    return {
      ok: false,
      code: 'CHROME_UNREACHABLE',
      message: `Chrome CDP on port ${port} is unreachable (${(e as Error).message}). Launch or sign in to this account first via gemini_web_mutate(action="login").`,
    };
  }

  let tab =
    targets.find((t) => t.type === 'page' && isAntigravityHost(t.url || '') && (t.url || '').includes('/remote')) ||
    targets.find((t) => t.type === 'page' && isAntigravityHost(t.url || '')) ||
    null;

  let created = false;
  const targetUrl = opts.url && isAntigravityHost(opts.url) ? opts.url : ANTIGRAVITY_WEB_URL;

  if (!tab) {
    if (opts.openIfMissing === false) {
      return {
        ok: false,
        code: 'NO_ANTIGRAVITY_TAB',
        message: `No antigravity.google.com tab is open on port ${port}. Call open or pass openIfMissing=true.`,
      };
    }
    try {
      tab = await httpPutJSON<CDPTarget>(
        `http://127.0.0.1:${port}/json/new?${encodeURIComponent(targetUrl)}`,
        8000,
      );
      created = true;
    } catch (e) {
      return {
        ok: false,
        code: 'OPEN_TAB_FAILED',
        message: `Failed to open Antigravity Web tab on port ${port}: ${(e as Error).message}`,
      };
    }
  } else if (opts.url && isAntigravityHost(opts.url) && tab.url !== opts.url) {
    await navigateTab(port, tab.id, { url: opts.url });
  }

  if (opts.bringToFront && tab.webSocketDebuggerUrl) {
    try {
      await sendCDP(tab.webSocketDebuggerUrl, 'Page.bringToFront', {}, 3000);
    } catch {
      /* non-fatal */
    }
  }

  if (created || (opts.url && isAntigravityHost(opts.url))) {
    await waitForAntigravityReady(port, tab.id, 14000);
    const refreshed = await findAntigravityTab(port);
    if (refreshed) tab = refreshed;
  }

  return { ok: true, tab, created };
}

/**
 * Run one or more Antigravity Web JSON-protobuf RPCs inside the signed-in tab
 * using SAPISIDHASH authentication.
 */
async function callAntigravityRpcs(
  port: number,
  tabId: string,
  calls: Array<{ key: string; url: string; body?: string }>,
): Promise<{ ok: true; results: Record<string, { status: number; ok: boolean; json: unknown }> } | AntigravityWebError> {
  const payload = JSON.stringify({ calls, apiKey: ANTIGRAVITY_WEB_API_KEY });
  const expr = `(async () => {
    const cfg = ${payload};
    const sapisid = (document.cookie.match(/(?:^|;\\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/) || [])[1] || '';
    if (!sapisid) {
      return { __error: 'NOT_LOGGED_IN', message: 'Google session cookie (SAPISID) missing — sign in to this Chrome profile first.' };
    }
    const ts = Math.floor(Date.now() / 1000);
    const origin = location.origin;
    const enc = new TextEncoder().encode(ts + ' ' + sapisid + ' ' + origin);
    const hashBuf = await crypto.subtle.digest('SHA-1', enc);
    const hashHex = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const auth = 'SAPISIDHASH ' + ts + '_' + hashHex;
    const headers = {
      'content-type': 'application/json+protobuf',
      'x-user-agent': 'grpc-web-javascript/0.1',
      'x-goog-api-key': cfg.apiKey,
      'authorization': auth,
      'x-goog-authuser': '0',
    };
    const out = {};
    await Promise.all(cfg.calls.map(async (c) => {
      try {
        const r = await fetch(c.url, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: c.body ?? '[]',
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch { json = text.slice(0, 500); }
        out[c.key] = { status: r.status, ok: r.ok, json };
      } catch (e) {
        out[c.key] = { status: 0, ok: false, json: String(e) };
      }
    }));
    return out;
  })()`;

  const ev = await evalTab(port, tabId, expr, 15000);
  if (!ev.ok) {
    return { ok: false, code: 'CDP_EVAL_FAILED', message: ev.error.message };
  }
  const val = ev.value as Record<string, unknown> | null;
  if (!val || typeof val !== 'object') {
    return { ok: false, code: 'EMPTY_RPC_RESPONSE', message: 'Empty response from Antigravity Web tab' };
  }
  if (val.__error === 'NOT_LOGGED_IN') {
    return { ok: false, code: 'NOT_LOGGED_IN', message: String(val.message || 'Not signed in') };
  }
  return { ok: true, results: val as Record<string, { status: number; ok: boolean; json: unknown }> };
}

/** Read current UI state (selected machine, project, model, sidebar sessions) from DOM. */
async function readAntigravityDomState(port: number, tabId: string): Promise<{
  href: string;
  title: string;
  selectedInstanceLabel: string | null;
  selectedLocationLabel: string | null;
  selectedProjectLabel: string | null;
  selectedModelLabel: string | null;
  sessions: Array<{
    id: string;
    convId: string;
    instanceId: string | null;
    source: 'remote-control' | 'cloud';
    machine: string | null;
    project: string | null;
    title: string;
    href: string;
    relativeTime: string | null;
    unread: boolean;
  }>;
}> {
  const expr = `(() => {
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const getText = (sel) => {
      const el = document.querySelector(sel);
      return el ? clean(el.innerText || el.getAttribute('aria-label') || '') || null : null;
    };
    const sessions = [];
    const seen = new Set();
    let currentProject = null;
    let currentMachine = null;
    const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]') || document.body;
    const nodes = sidebar.querySelectorAll('[data-testid="project-header-container"], [data-testid="conversation-row-sidebar"]');
    for (const node of nodes) {
      const tid = node.getAttribute('data-testid');
      if (tid === 'project-header-container') {
        const pname = node.querySelector('[data-testid="project-header-name"]');
        const pmach = node.querySelector('[data-testid="project-header-machine"]');
        currentProject = pname ? clean(pname.innerText) : null;
        currentMachine = pmach ? clean(pmach.innerText).replace(/^[·•\\-\\s]+/, '') : null;
      } else if (tid === 'conversation-row-sidebar') {
        const a = node.querySelector('a[href*="/remote/c/"], a[href*="/remote/r/"]');
        if (!a) continue;
        const href = a.getAttribute('href') || '';
        if (!href || seen.has(href)) continue;
        seen.add(href);
        const title = clean(a.getAttribute('aria-label') || a.innerText || 'Untitled Conversation');
        const fullRow = clean(node.innerText || '');
        let relativeTime = null;
        if (fullRow.startsWith(title)) {
          const rest = fullRow.slice(title.length).trim();
          if (rest && rest.length <= 20) relativeTime = rest;
        }
        const unread = Boolean(node.querySelector('[data-testid="status-unread-dot"]'));
        sessions.push({
          href,
          title,
          project: currentProject,
          machine: currentMachine,
          relativeTime,
          unread,
        });
      }
    }
    return {
      href: location.href,
      title: document.title,
      selectedInstanceLabel: getText('[data-testid="instance-selector-trigger"]'),
      selectedLocationLabel: getText('[data-testid="location-selector-trigger"]'),
      selectedProjectLabel: getText('[data-testid="project-selector-trigger"]'),
      selectedModelLabel: getText('[data-testid="model-selector-trigger"]'),
      sessions,
    };
  })()`;

  const ev = await evalTab(port, tabId, expr, 8000);
  const raw = (ev.ok && ev.value && typeof ev.value === 'object' ? ev.value : {}) as {
    href?: string;
    title?: string;
    selectedInstanceLabel?: string | null;
    selectedLocationLabel?: string | null;
    selectedProjectLabel?: string | null;
    selectedModelLabel?: string | null;
    sessions?: Array<{
      href: string;
      title: string;
      project: string | null;
      machine: string | null;
      relativeTime: string | null;
      unread: boolean;
    }>;
  };

  const sessions = (raw.sessions || []).map((s) => {
    const parsed = parseAntigravityConvHref(s.href);
    return {
      id: parsed ? (parsed.instanceId ? `rc~${parsed.instanceId}~${parsed.convId}` : parsed.convId) : s.href,
      convId: parsed?.convId || s.href,
      instanceId: parsed?.instanceId || null,
      source: parsed?.source || ('cloud' as const),
      machine: s.machine,
      project: s.project,
      title: s.title,
      href: parsed?.href || s.href,
      relativeTime: s.relativeTime,
      unread: Boolean(s.unread),
    };
  });

  return {
    href: raw.href || '',
    title: raw.title || '',
    selectedInstanceLabel: raw.selectedInstanceLabel ?? null,
    selectedLocationLabel: raw.selectedLocationLabel ?? null,
    selectedProjectLabel: raw.selectedProjectLabel ?? null,
    selectedModelLabel: raw.selectedModelLabel ?? null,
    sessions,
  };
}

async function fetchAccountSnapshot(
  port: number,
  opts: { openIfMissing?: boolean; includeDom?: boolean } = {},
): Promise<
  | {
      ok: true;
      tab: CDPTarget;
      profile: AntigravityUserProfile;
      machines: AntigravityMachineProfile[];
      models: AntigravityModelQuota[];
      quotaSummary: AntigravityQuotaSummary;
      rateLimitSummary: AntigravityRateLimitSummary;
      cloudConversationsRaw: unknown;
      dom?: Awaited<ReturnType<typeof readAntigravityDomState>>;
    }
  | AntigravityWebError
> {
  const tabRes = await ensureAntigravityTab(port, {
    openIfMissing: opts.openIfMissing !== false,
    bringToFront: false,
  });
  if (!tabRes.ok) return tabRes;

  const rpcRes = await callAntigravityRpcs(port, tabRes.tab.id, [
    { key: 'instances', url: 'https://antigravity.google.com/$rpc/devtools_jetski_boq_api_proto.ApiService/ListInstances' },
    { key: 'models', url: 'https://aicode.clients6.google.com/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService/ListAvailableModels' },
    { key: 'quota', url: 'https://aicode.clients6.google.com/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService/GetUserQuotaSummary' },
    { key: 'profile', url: 'https://aicode.clients6.google.com/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService/GetUserProfile' },
    { key: 'cloudConvs', url: 'https://aicode.clients6.google.com/$rpc/google.gca.aicode.v1alpha.JetskiRemoteAgentProxyService/ListConversations', body: '[null,50]' },
  ]);
  if (!rpcRes.ok) return rpcRes;

  const machines = rpcRes.results.instances?.ok ? parseAntigravityInstances(rpcRes.results.instances.json) : [];
  const models = rpcRes.results.models?.ok ? parseAntigravityModels(rpcRes.results.models.json) : [];
  const quotaSummary = rpcRes.results.quota?.ok
    ? parseAntigravityQuotaSummary(rpcRes.results.quota.json)
    : { groups: [], footnote: null };
  const profile = rpcRes.results.profile?.ok
    ? parseAntigravityUserProfile(rpcRes.results.profile.json)
    : { email: null, planId: null, planName: null, upgradeText: null, upgradeUrl: null };
  const rateLimitSummary = summarizeRateLimits(models, quotaSummary.groups);

  let dom: Awaited<ReturnType<typeof readAntigravityDomState>> | undefined;
  if (opts.includeDom) {
    dom = await readAntigravityDomState(port, tabRes.tab.id);
  }

  return {
    ok: true,
    tab: tabRes.tab,
    profile,
    machines,
    models,
    quotaSummary,
    rateLimitSummary,
    cloudConversationsRaw: rpcRes.results.cloudConvs?.ok ? rpcRes.results.cloudConvs.json : null,
    ...(dom ? { dom } : {}),
  };
}

/** Connect / select a remote machine profile (or 'cloud' / 'all') in the Antigravity Web UI. */
async function connectMachineInUi(
  port: number,
  tabId: string,
  targetMachine: string,
  machines: ReadonlyArray<AntigravityMachineProfile>,
): Promise<
  | {
      ok: true;
      mode: 'remote-control' | 'cloud' | 'all';
      machine: AntigravityMachineProfile | null;
      selectedInstanceLabel: string | null;
      selectedLocationLabel: string | null;
    }
  | AntigravityWebError
> {
  const query = targetMachine.trim().toLowerCase();
  const isCloud = query === 'cloud' || query === 'remote';
  const isAll = query === 'all' || query === 'all conversations';

  let matched: AntigravityMachineProfile | null = null;
  if (!isCloud && !isAll) {
    matched =
      machines.find((m) => m.id.toLowerCase() === query) ||
      machines.find((m) => m.name.toLowerCase() === query) ||
      machines.find((m) => m.name.toLowerCase().includes(query)) ||
      null;
    if (!matched) {
      return {
        ok: false,
        code: 'MACHINE_NOT_FOUND',
        message: `Remote machine "${targetMachine}" not found. Available machines: ${machines.map((m) => `${m.name} (${m.status})`).join(', ') || 'none'}.`,
        data: { machines },
      };
    }
    if (!matched.online) {
      return {
        ok: false,
        code: 'MACHINE_OFFLINE',
        message: `Remote machine "${matched.name}" (${matched.id}) is currently offline (last seen ${matched.lastSeenAt || 'unknown'}). Enable Remote Control or run \`agy remote-control start\` on that host.`,
        data: { machine: matched, machines },
      };
    }
  }

  // Bring tab to front briefly so menus render reliably
  const tab = (await listTargets(port)).find((t) => t.id === tabId);
  if (tab?.webSocketDebuggerUrl) {
    try {
      await sendCDP(tab.webSocketDebuggerUrl, 'Page.bringToFront', {}, 3000);
    } catch {
      /* non-fatal */
    }
  }

  const cfg = JSON.stringify({
    isCloud,
    isAll,
    machineId: matched?.id || null,
    machineName: matched?.name || null,
  });

  const expr = `(async () => {
    const cfg = ${cfg};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();

    // 1. Switch sidebar instance selector if present
    const instBtn = document.querySelector('[data-testid="instance-selector-trigger"]');
    if (instBtn) {
      instBtn.click();
      await wait(350);
      let item = null;
      if (cfg.isAll || cfg.isCloud) {
        item = document.querySelector('[data-testid="instance-selector-item-__remote_conversations__"]');
      } else if (cfg.machineId) {
        item = document.querySelector('[data-testid="instance-selector-item-' + cfg.machineId + '"]');
      }
      if (item && item.getAttribute('aria-disabled') !== 'true') {
        item.click();
        await wait(500);
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(200);
      }
    }

    // 2. Switch new-conversation location selector if present (when on /remote home)
    const locBtn = document.querySelector('[data-testid="location-selector-trigger"]');
    if (locBtn && !cfg.isAll) {
      locBtn.click();
      await wait(350);
      const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"]'));
      let target = null;
      if (cfg.isCloud) {
        target = document.querySelector('[data-testid="location-cloud"]') || items.find((el) => /^remote\\b/i.test(clean(el.innerText)));
      } else if (cfg.machineName) {
        const lower = cfg.machineName.toLowerCase();
        target = items.find((el) => clean(el.innerText).toLowerCase() === lower) ||
                 items.find((el) => clean(el.innerText).toLowerCase().includes(lower));
      }
      if (target && target.getAttribute('aria-disabled') !== 'true') {
        target.click();
        await wait(450);
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(200);
      }
    }

    const getText = (sel) => {
      const el = document.querySelector(sel);
      return el ? clean(el.innerText || el.getAttribute('aria-label') || '') || null : null;
    };
    return {
      selectedInstanceLabel: getText('[data-testid="instance-selector-trigger"]'),
      selectedLocationLabel: getText('[data-testid="location-selector-trigger"]'),
    };
  })()`;

  const ev = await evalTab(port, tabId, expr, 10000);
  if (!ev.ok) {
    return { ok: false, code: 'CONNECT_MACHINE_FAILED', message: ev.error.message };
  }
  const val = (ev.value || {}) as { selectedInstanceLabel?: string | null; selectedLocationLabel?: string | null };
  return {
    ok: true,
    mode: isCloud ? 'cloud' : isAll ? 'all' : 'remote-control',
    machine: matched,
    selectedInstanceLabel: val.selectedInstanceLabel ?? null,
    selectedLocationLabel: val.selectedLocationLabel ?? null,
  };
}

/** Switch the active model in the Antigravity Web composer. */
async function switchModelInUi(
  port: number,
  tabId: string,
  modelQuery: string,
): Promise<{ ok: true; selectedModel: string } | AntigravityWebError> {
  const cfg = JSON.stringify({ query: modelQuery.trim() });
  const expr = `(async () => {
    const cfg = ${cfg};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const trigger = document.querySelector('[data-testid="model-selector-trigger"]');
    if (!trigger) return { ok: false, error: 'Model selector trigger not found on current page.' };
    trigger.click();
    await wait(400);
    const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [role="menuitemradio"], button'));
    const q = cfg.query.toLowerCase();
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const qNorm = norm(q);
    const match =
      items.find((el) => clean(el.innerText).toLowerCase() === q) ||
      items.find((el) => norm(clean(el.innerText)) === qNorm) ||
      items.find((el) => clean(el.innerText).toLowerCase().includes(q)) ||
      items.find((el) => norm(clean(el.innerText)).includes(qNorm));
    if (!match) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { ok: false, error: 'Model "' + cfg.query + '" not found in model menu.' };
    }
    match.click();
    await wait(400);
    return { ok: true, selectedModel: clean(trigger.innerText || '') };
  })()`;

  const ev = await evalTab(port, tabId, expr, 10000);
  if (!ev.ok) return { ok: false, code: 'SWITCH_MODEL_FAILED', message: ev.error.message };
  const val = ev.value as { ok?: boolean; selectedModel?: string; error?: string } | null;
  if (!val?.ok) {
    return { ok: false, code: 'MODEL_NOT_FOUND', message: val?.error || 'Could not switch model' };
  }
  return { ok: true, selectedModel: val.selectedModel || modelQuery };
}

/** Read turns/messages of the currently open conversation in the Antigravity Web DOM. */
async function readOpenConversationDom(port: number, tabId: string): Promise<{
  url: string;
  convId: string | null;
  instanceId: string | null;
  source: 'remote-control' | 'cloud' | null;
  project: string | null;
  title: string | null;
  turns: Array<{ role: 'user' | 'agent'; text: string; timestamp: string | null }>;
  running: boolean;
  pendingActions: string[];
}> {
  const expr = `(() => {
    const clean = (s) => (s || '').replace(/\\r\\n/g, '\\n').trim();
    const crumbs = Array.from(document.querySelectorAll('[data-testid="breadcrumb-segment"]')).map((el) => clean(el.innerText));
    const view = document.querySelector('[data-testid="conversation-view"]') || document.body;
    const nodes = view.querySelectorAll('[data-testid="user-message"], [data-testid="agent-response"]');
    const turns = [];
    for (const node of nodes) {
      const tid = node.getAttribute('data-testid');
      if (tid === 'user-message') {
        const content = node.querySelector('[data-testid="user-message-content"]') || node.querySelector('[data-testid="user-message-bubble"]');
        const tsEl = node.querySelector('[data-testid="user-message-actions"]');
        const text = clean(content ? content.innerText : node.innerText);
        if (text) turns.push({ role: 'user', text, timestamp: tsEl ? clean(tsEl.innerText) || null : null });
      } else if (tid === 'agent-response') {
        const parts = Array.from(node.querySelectorAll('[data-testid="planner-response-text"]')).map((p) => clean(p.innerText)).filter(Boolean);
        const text = parts.length > 0 ? parts.join('\\n\\n') : clean(node.innerText.replace(/^Agent said\\s*/i, ''));
        const tsEl = node.querySelector('[data-testid="cascade-system-message-toolbar"]');
        if (text) turns.push({ role: 'agent', text, timestamp: tsEl ? clean(tsEl.innerText) || null : null });
      }
    }
    const stopBtn = document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="Cancel"]');
    const running = Boolean(stopBtn && !stopBtn.disabled);
    const pendingActions = Array.from(view.querySelectorAll('button')).map((b) => clean(b.innerText)).filter((t) => /^(Accept|Approve|Run|Allow|Reject|Deny|Continue|Proceed)$/i.test(t));
    return {
      url: location.href,
      project: crumbs.length >= 2 ? crumbs[0] : null,
      title: crumbs.length >= 2 ? crumbs[crumbs.length - 1] : (crumbs[0] || null),
      turns,
      running,
      pendingActions: Array.from(new Set(pendingActions)),
    };
  })()`;

  const ev = await evalTab(port, tabId, expr, 8000);
  const raw = (ev.ok && ev.value && typeof ev.value === 'object' ? ev.value : {}) as {
    url?: string;
    project?: string | null;
    title?: string | null;
    turns?: Array<{ role: 'user' | 'agent'; text: string; timestamp: string | null }>;
    running?: boolean;
    pendingActions?: string[];
  };
  const parsed = parseAntigravityConvHref(raw.url || '');
  return {
    url: raw.url || '',
    convId: parsed?.convId || null,
    instanceId: parsed?.instanceId || null,
    source: parsed?.source || null,
    project: raw.project ?? null,
    title: raw.title ?? null,
    turns: raw.turns || [],
    running: Boolean(raw.running),
    pendingActions: raw.pendingActions || [],
  };
}

/** Navigate to a specific conversation by convId, href, or full URL. */
async function openConversationInTab(
  port: number,
  tabId: string,
  target: { convId?: string; href?: string; url?: string; instanceId?: string },
): Promise<{ ok: true } | AntigravityWebError> {
  const rawTarget = (target.url || target.href || target.convId || '').trim();
  if (!rawTarget) {
    return { ok: false, code: 'MISSING_CONV_ID', message: 'Provide convId, href, or url to open a session.' };
  }

  // First try clicking matching sidebar link (fast SPA navigation, preserves WebSocket state)
  const clickExpr = `(() => {
    const q = ${JSON.stringify(rawTarget)};
    const links = Array.from(document.querySelectorAll('a[href*="/remote/c/"], a[href*="/remote/r/"]'));
    const match = links.find((a) => {
      const h = a.getAttribute('href') || '';
      return h === q || h.includes(q);
    });
    if (match) {
      match.click();
      return { clicked: true, href: match.getAttribute('href') };
    }
    return { clicked: false };
  })()`;
  const clicked = await evalTab(port, tabId, clickExpr, 5000);
  if (clicked.ok && (clicked.value as { clicked?: boolean })?.clicked) {
    await sleep(1600);
    return { ok: true };
  }

  // Fallback: direct navigation
  let navUrl = '';
  if (/^https:\/\/antigravity\.google\.com\//i.test(rawTarget)) {
    navUrl = rawTarget;
  } else if (rawTarget.startsWith('/remote/')) {
    navUrl = `https://antigravity.google.com${rawTarget}`;
  } else if (rawTarget.startsWith('rc~')) {
    navUrl = `https://antigravity.google.com/remote/c/${rawTarget}`;
  } else if (target.instanceId) {
    navUrl = `https://antigravity.google.com/remote/c/rc~${encodeURIComponent(target.instanceId)}~${encodeURIComponent(rawTarget)}`;
  } else {
    navUrl = `https://antigravity.google.com/remote/c/${encodeURIComponent(rawTarget)}`;
  }

  await navigateTab(port, tabId, { url: navUrl });
  await waitForAntigravityReady(port, tabId, 12000);
  await sleep(1200);
  return { ok: true };
}

/**
 * Main dispatcher for all Antigravity Web CDP read & write actions.
 * Shared by `/antigravity-web/*` REST routes and `antigravity_web_query` / `antigravity_web_mutate` MCP tools.
 */
export async function antigravityWebAction(
  action: AntigravityWebReadAction | AntigravityWebWriteAction,
  opts: Record<string, unknown> = {},
): Promise<AntigravityWebResult> {
  const cacheOnly = parseBoolOpt(opts.cacheOnly);
  const preferCache = parseBoolOpt(opts.preferCache);
  const noCache = parseBoolOpt(opts.noCache);
  const maxAgeMs =
    typeof opts.maxAgeMs === 'number' && Number.isFinite(opts.maxAgeMs) && opts.maxAgeMs > 0
      ? opts.maxAgeMs
      : undefined;

  // ── Multi-account overview: accounts ──────────────────────────────────────
  if (action === 'accounts') {
    const reg = listGeminiAccounts();
    const probe = opts.probe !== false && !cacheOnly;
    const openIfMissing = opts.openIfMissing === true;
    const results = await Promise.all(
      reg.accounts.map(async (acc) => {
        const accountKey = resolveAccountCacheKey({ profile: acc.profile, email: acc.email, port: acc.port });
        if (!probe) {
          const cachedRl = !noCache ? getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'rate-limits') : null;
          return {
            profile: acc.profile,
            email: cachedRl?.email || acc.email,
            label: acc.label,
            port: acc.port,
            isDefault: acc.isDefault,
            lastLoggedIn: acc.lastLoggedIn,
            ...(cachedRl
              ? {
                  planName: cachedRl.data?.planName ?? null,
                  rateLimitSummary: cachedRl.data?.summary ?? null,
                  quotaGroups: cachedRl.data?.quotaGroups ?? [],
                  lastUpdated: cachedRl.lastUpdated,
                  fromCache: true,
                }
              : {}),
          };
        }
        const snap = await fetchAccountSnapshot(acc.port, { openIfMissing, includeDom: false });
        if (!snap.ok) {
          const cachedRl = !noCache ? getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'rate-limits') : null;
          return {
            profile: acc.profile,
            email: cachedRl?.email || acc.email,
            label: acc.label,
            port: acc.port,
            isDefault: acc.isDefault,
            reachable: snap.code !== 'CHROME_UNREACHABLE',
            hasTab: snap.code !== 'NO_ANTIGRAVITY_TAB' && snap.code !== 'CHROME_UNREACHABLE',
            loggedIn: snap.code !== 'NOT_LOGGED_IN' && snap.code !== 'CHROME_UNREACHABLE',
            errorCode: snap.code,
            error: snap.message,
            ...(cachedRl
              ? {
                  planName: cachedRl.data?.planName ?? null,
                  rateLimitSummary: cachedRl.data?.summary ?? null,
                  quotaGroups: cachedRl.data?.quotaGroups ?? [],
                  lastUpdated: cachedRl.lastUpdated,
                  fromCache: true,
                  stale: true,
                }
              : {}),
          };
        }
        const rlPayload = {
          profile: acc.profile,
          email: snap.profile.email || acc.email,
          label: acc.label,
          port: acc.port,
          planId: snap.profile.planId,
          planName: snap.profile.planName,
          upgradeText: snap.profile.upgradeText,
          upgradeUrl: snap.profile.upgradeUrl,
          summary: snap.rateLimitSummary,
          quotaGroups: snap.quotaSummary.groups,
          quotaFootnote: snap.quotaSummary.footnote,
          models: snap.models,
        };
        const savedRl = !noCache
          ? setCachedEntry('antigravity', accountKey, 'rate-limits', rlPayload, {
              profile: acc.profile,
              email: snap.profile.email || acc.email,
              port: acc.port,
            })
          : null;
        return {
          profile: acc.profile,
          email: snap.profile.email || acc.email,
          label: acc.label,
          port: acc.port,
          isDefault: acc.isDefault,
          reachable: true,
          hasTab: true,
          loggedIn: true,
          planId: snap.profile.planId,
          planName: snap.profile.planName,
          onlineMachines: snap.machines.filter((m) => m.online).length,
          totalMachines: snap.machines.length,
          machines: snap.machines,
          rateLimitSummary: snap.rateLimitSummary,
          quotaGroups: snap.quotaSummary.groups,
          pageUrl: snap.tab.url,
          lastUpdated: savedRl?.lastUpdated || new Date().toISOString(),
          fromCache: false,
          stale: false,
        };
      }),
    );
    return {
      ok: true,
      data: {
        defaultProfile: reg.defaultProfile,
        count: results.length,
        accounts: results,
      },
    };
  }

  // ── Aggregate or single-account rate-limits ───────────────────────────────
  if (action === 'rate-limits') {
    const hasExplicitAccount =
      (typeof opts.account === 'string' && opts.account.trim() !== '') ||
      (typeof opts.profile === 'string' && opts.profile.trim() !== '') ||
      (typeof opts.port === 'number' && Number.isFinite(opts.port));

    if (hasExplicitAccount && opts.all !== true) {
      const target = await resolveAccountTarget(opts);
      if (!target.ok) return target;
      const meta = resolveAgCacheMeta(target.port, target.account);

      if (!noCache && (cacheOnly || preferCache)) {
        const cached = getCachedEntry<Record<string, unknown>>('antigravity', meta.accountKey, 'rate-limits');
        if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
          return {
            ok: true,
            data: annotateCachePayload(cached.data, {
              fromCache: true,
              stale: false,
              lastUpdated: cached.lastUpdated,
            }),
          };
        }
        if (cacheOnly) {
          return {
            ok: false,
            code: 'CACHE_MISS',
            message: `No cached Antigravity rate-limits for account "${meta.accountKey}".`,
          };
        }
      }

      const snap = await fetchAccountSnapshot(target.port, {
        openIfMissing: opts.openIfMissing !== false,
        includeDom: false,
      });
      if (!snap.ok) {
        if (!noCache) {
          const cached = getCachedEntry<Record<string, unknown>>('antigravity', meta.accountKey, 'rate-limits');
          if (cached) {
            return {
              ok: true,
              data: annotateCachePayload(cached.data, {
                fromCache: true,
                stale: true,
                lastUpdated: cached.lastUpdated,
                liveError: { code: snap.code, message: snap.message },
              }),
            };
          }
        }
        return snap;
      }

      const payload = {
        profile: target.account?.profile || meta.profile || null,
        email: snap.profile.email || target.account?.email || meta.email || null,
        label: target.account?.label || null,
        port: target.port,
        planId: snap.profile.planId,
        planName: snap.profile.planName,
        upgradeText: snap.profile.upgradeText,
        upgradeUrl: snap.profile.upgradeUrl,
        summary: snap.rateLimitSummary,
        quotaGroups: snap.quotaSummary.groups,
        quotaFootnote: snap.quotaSummary.footnote,
        models: snap.models,
      };
      const saved = !noCache
        ? setCachedEntry('antigravity', meta.accountKey, 'rate-limits', payload, {
            profile: payload.profile,
            email: payload.email,
            port: target.port,
          })
        : null;
      return {
        ok: true,
        data: annotateCachePayload(payload, {
          fromCache: false,
          stale: false,
          lastUpdated: saved?.lastUpdated || new Date().toISOString(),
        }),
      };
    }

    const reg = listGeminiAccounts();
    const openIfMissing = opts.openIfMissing !== false;
    const perAccount = await Promise.all(
      reg.accounts.map(async (acc) => {
        const accountKey = resolveAccountCacheKey({ profile: acc.profile, email: acc.email, port: acc.port });
        if (!noCache && (cacheOnly || preferCache)) {
          const cached = getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'rate-limits');
          if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
            return {
              ...cached.data,
              profile: acc.profile,
              email: cached.email || acc.email,
              label: acc.label,
              port: acc.port,
              isDefault: acc.isDefault,
              ok: true,
              lastUpdated: cached.lastUpdated,
              fromCache: true,
              stale: false,
            };
          }
          if (cacheOnly) {
            return {
              profile: acc.profile,
              email: acc.email,
              label: acc.label,
              port: acc.port,
              isDefault: acc.isDefault,
              ok: false,
              errorCode: 'CACHE_MISS',
              error: `No cached Antigravity rate-limits for account "${accountKey}".`,
              planName: null,
              summary: null,
              quotaGroups: [],
              models: [],
            };
          }
        }

        const snap = await fetchAccountSnapshot(acc.port, { openIfMissing, includeDom: false });
        if (!snap.ok) {
          if (!noCache) {
            const cached = getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'rate-limits');
            if (cached) {
              return {
                ...cached.data,
                profile: acc.profile,
                email: cached.email || acc.email,
                label: acc.label,
                port: acc.port,
                isDefault: acc.isDefault,
                ok: true,
                lastUpdated: cached.lastUpdated,
                fromCache: true,
                stale: true,
                liveError: { code: snap.code, message: snap.message },
              };
            }
          }
          return {
            profile: acc.profile,
            email: acc.email,
            label: acc.label,
            port: acc.port,
            isDefault: acc.isDefault,
            ok: false,
            errorCode: snap.code,
            error: snap.message,
            planName: null,
            summary: null,
            quotaGroups: [],
            models: [],
          };
        }
        const payload = {
          profile: acc.profile,
          email: snap.profile.email || acc.email,
          label: acc.label,
          port: acc.port,
          isDefault: acc.isDefault,
          ok: true,
          planId: snap.profile.planId,
          planName: snap.profile.planName,
          summary: snap.rateLimitSummary,
          quotaGroups: snap.quotaSummary.groups,
          quotaFootnote: snap.quotaSummary.footnote,
          models: snap.models,
        };
        const saved = !noCache
          ? setCachedEntry('antigravity', accountKey, 'rate-limits', payload, {
              profile: acc.profile,
              email: payload.email,
              port: acc.port,
            })
          : null;
        return {
          ...payload,
          lastUpdated: saved?.lastUpdated || new Date().toISOString(),
          fromCache: false,
          stale: false,
        };
      }),
    );

    const healthyAccounts = perAccount.filter((a) => a.ok && ((a.summary as { rateLimitedModels?: number } | null)?.rateLimitedModels ?? 0) === 0).length;
    const rateLimitedAccounts = perAccount.filter((a) => a.ok && ((a.summary as { rateLimitedModels?: number } | null)?.rateLimitedModels ?? 0) > 0).length;
    const cachedAccounts = perAccount.filter((a) => a.ok && (a as { fromCache?: boolean }).fromCache === true).length;

    return {
      ok: true,
      data: {
        defaultProfile: reg.defaultProfile,
        totals: {
          totalAccounts: perAccount.length,
          reachableAccounts: perAccount.filter((a) => a.ok && !(a as { fromCache?: boolean }).fromCache).length,
          cachedAccounts,
          healthyAccounts,
          rateLimitedAccounts,
        },
        accounts: perAccount,
      },
    };
  }

  // ── Single-account actions ────────────────────────────────────────────────
  const target = await resolveAccountTarget(opts);
  if (!target.ok) return target;
  const { port, account } = target;
  const cacheMeta = resolveAgCacheMeta(port, account);

  if (action === 'open') {
    const url = typeof opts.url === 'string' && opts.url.trim() ? opts.url.trim() : ANTIGRAVITY_WEB_URL;
    const tabRes = await ensureAntigravityTab(port, { openIfMissing: true, url, bringToFront: true });
    if (!tabRes.ok) return tabRes;
    return {
      ok: true,
      data: {
        profile: account?.profile || null,
        email: account?.email || null,
        port,
        tabId: tabRes.tab.id,
        url: tabRes.tab.url,
        title: tabRes.tab.title || '',
        created: tabRes.created,
      },
    };
  }

  if (action === 'status') {
    if (!noCache && (cacheOnly || preferCache)) {
      const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'status');
      if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
        return {
          ok: true,
          data: annotateCachePayload(cached.data, {
            fromCache: true,
            stale: false,
            lastUpdated: cached.lastUpdated,
          }),
        };
      }
      if (cacheOnly) {
        return { ok: false, code: 'CACHE_MISS', message: `No cached Antigravity status for account "${cacheMeta.accountKey}".` };
      }
    }
    const snap = await fetchAccountSnapshot(port, {
      openIfMissing: opts.openIfMissing !== false,
      includeDom: true,
    });
    if (!snap.ok) {
      if (!noCache) {
        const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'status');
        if (cached) {
          return {
            ok: true,
            data: annotateCachePayload(cached.data, {
              fromCache: true,
              stale: true,
              lastUpdated: cached.lastUpdated,
              liveError: { code: snap.code, message: snap.message },
            }),
          };
        }
      }
      return snap;
    }
    const payload = {
      profile: account?.profile || cacheMeta.profile || null,
      email: snap.profile.email || account?.email || cacheMeta.email || null,
      label: account?.label || null,
      port,
      pageUrl: snap.dom?.href || snap.tab.url,
      planId: snap.profile.planId,
      planName: snap.profile.planName,
      selectedInstance: snap.dom?.selectedInstanceLabel || null,
      selectedLocation: snap.dom?.selectedLocationLabel || null,
      selectedProject: snap.dom?.selectedProjectLabel || null,
      selectedModel: snap.dom?.selectedModelLabel || null,
      machines: snap.machines,
      onlineMachines: snap.machines.filter((m) => m.online).length,
      rateLimitSummary: snap.rateLimitSummary,
      quotaGroups: snap.quotaSummary.groups,
      quotaFootnote: snap.quotaSummary.footnote,
      sessionCount: snap.dom?.sessions.length ?? 0,
    };
    const saved = !noCache
      ? setCachedEntry('antigravity', cacheMeta.accountKey, 'status', payload, {
          profile: payload.profile,
          email: payload.email,
          port,
        })
      : null;
    return {
      ok: true,
      data: annotateCachePayload(payload, {
        fromCache: false,
        stale: false,
        lastUpdated: saved?.lastUpdated || new Date().toISOString(),
      }),
    };
  }

  if (action === 'machines') {
    if (!noCache && (cacheOnly || preferCache)) {
      const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'machines');
      if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
        return {
          ok: true,
          data: annotateCachePayload(cached.data, {
            fromCache: true,
            stale: false,
            lastUpdated: cached.lastUpdated,
          }),
        };
      }
      if (cacheOnly) {
        return { ok: false, code: 'CACHE_MISS', message: `No cached Antigravity machines for account "${cacheMeta.accountKey}".` };
      }
    }
    const snap = await fetchAccountSnapshot(port, {
      openIfMissing: opts.openIfMissing !== false,
      includeDom: true,
    });
    if (!snap.ok) {
      if (!noCache) {
        const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'machines');
        if (cached) {
          return {
            ok: true,
            data: annotateCachePayload(cached.data, {
              fromCache: true,
              stale: true,
              lastUpdated: cached.lastUpdated,
              liveError: { code: snap.code, message: snap.message },
            }),
          };
        }
      }
      return snap;
    }
    const selectedLoc = (snap.dom?.selectedLocationLabel || '').toLowerCase();
    const selectedInst = (snap.dom?.selectedInstanceLabel || '').toLowerCase();
    const machines = snap.machines.map((m) => ({
      ...m,
      isSelected:
        m.name.toLowerCase() === selectedLoc ||
        m.name.toLowerCase() === selectedInst,
    }));
    const payload = {
      profile: account?.profile || cacheMeta.profile || null,
      email: snap.profile.email || account?.email || cacheMeta.email || null,
      port,
      selectedInstance: snap.dom?.selectedInstanceLabel || null,
      selectedLocation: snap.dom?.selectedLocationLabel || null,
      onlineCount: machines.filter((m) => m.online).length,
      totalCount: machines.length,
      machines,
      cloudAvailable: true,
    };
    const saved = !noCache
      ? setCachedEntry('antigravity', cacheMeta.accountKey, 'machines', payload, {
          profile: payload.profile,
          email: payload.email,
          port,
        })
      : null;
    return {
      ok: true,
      data: annotateCachePayload(payload, {
        fromCache: false,
        stale: false,
        lastUpdated: saved?.lastUpdated || new Date().toISOString(),
      }),
    };
  }

  if (action === 'connect-machine') {
    const machineArg =
      typeof opts.machine === 'string' && opts.machine.trim()
        ? opts.machine.trim()
        : typeof opts.instanceId === 'string' && opts.instanceId.trim()
          ? opts.instanceId.trim()
          : '';
    if (!machineArg) {
      return {
        ok: false,
        code: 'MISSING_MACHINE',
        message: 'Provide `machine` (machine name, instanceId, "cloud", or "all") to connect.',
      };
    }
    const snap = await fetchAccountSnapshot(port, { openIfMissing: true, includeDom: false });
    if (!snap.ok) return snap;
    const conn = await connectMachineInUi(port, snap.tab.id, machineArg, snap.machines);
    if (!conn.ok) return conn;
    const domAfter = await readAntigravityDomState(port, snap.tab.id);
    return {
      ok: true,
      data: {
        profile: account?.profile || null,
        email: snap.profile.email || account?.email || null,
        port,
        mode: conn.mode,
        connectedMachine: conn.machine,
        selectedInstance: domAfter.selectedInstanceLabel,
        selectedLocation: domAfter.selectedLocationLabel,
        selectedProject: domAfter.selectedProjectLabel,
        sessions: domAfter.sessions,
      },
    };
  }

  if (action === 'sessions') {
    if (!noCache && (cacheOnly || preferCache)) {
      const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'sessions');
      if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
        const rawList = Array.isArray(cached.data?.sessions) ? (cached.data.sessions as AntigravitySessionItem[]) : [];
        const filtered = filterAntigravitySessions(rawList, opts);
        return {
          ok: true,
          data: annotateCachePayload(
            { ...cached.data, total: filtered.total, sessions: filtered.sessions },
            { fromCache: true, stale: false, lastUpdated: cached.lastUpdated },
          ),
        };
      }
      if (cacheOnly) {
        return { ok: false, code: 'CACHE_MISS', message: `No cached Antigravity sessions for account "${cacheMeta.accountKey}".` };
      }
    }

    const snap = await fetchAccountSnapshot(port, {
      openIfMissing: opts.openIfMissing !== false,
      includeDom: true,
    });
    if (!snap.ok) {
      if (!noCache) {
        const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'sessions');
        if (cached) {
          const rawList = Array.isArray(cached.data?.sessions) ? (cached.data.sessions as AntigravitySessionItem[]) : [];
          const filtered = filterAntigravitySessions(rawList, opts);
          return {
            ok: true,
            data: annotateCachePayload(
              { ...cached.data, total: filtered.total, sessions: filtered.sessions },
              {
                fromCache: true,
                stale: true,
                lastUpdated: cached.lastUpdated,
                liveError: { code: snap.code, message: snap.message },
              },
            ),
          };
        }
      }
      return snap;
    }

    const allSessions = [...(snap.dom?.sessions || [])];
    const basePayload = {
      profile: account?.profile || cacheMeta.profile || null,
      email: snap.profile.email || account?.email || cacheMeta.email || null,
      port,
      selectedInstance: snap.dom?.selectedInstanceLabel || null,
      selectedLocation: snap.dom?.selectedLocationLabel || null,
      machines: snap.machines,
      total: allSessions.length,
      sessions: allSessions,
    };
    const saved = !noCache
      ? setCachedEntry('antigravity', cacheMeta.accountKey, 'sessions', basePayload, {
          profile: basePayload.profile,
          email: basePayload.email,
          port,
        })
      : null;

    const filtered = filterAntigravitySessions(allSessions, opts);
    return {
      ok: true,
      data: annotateCachePayload(
        { ...basePayload, total: filtered.total, sessions: filtered.sessions },
        {
          fromCache: false,
          stale: false,
          lastUpdated: saved?.lastUpdated || new Date().toISOString(),
        },
      ),
    };
  }

  if (action === 'session') {
    const convId = typeof opts.convId === 'string' ? opts.convId.trim() : undefined;
    const href = typeof opts.href === 'string' ? opts.href.trim() : undefined;
    const url = typeof opts.url === 'string' ? opts.url.trim() : undefined;
    const instanceId = typeof opts.instanceId === 'string' ? opts.instanceId.trim() : undefined;
    const parsedTarget = parseAntigravityConvHref(url || href || '');
    const sessionCacheId = convId || parsedTarget?.convId || href || url || 'current';

    if (!noCache && (cacheOnly || preferCache)) {
      const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'session', sessionCacheId);
      if (cached && (cacheOnly || isCacheFresh(cached, maxAgeMs))) {
        return {
          ok: true,
          data: annotateCachePayload(cached.data, {
            fromCache: true,
            stale: false,
            lastUpdated: cached.lastUpdated,
          }),
        };
      }
      if (cacheOnly) {
        return {
          ok: false,
          code: 'CACHE_MISS',
          message: `No cached Antigravity session "${sessionCacheId}" for account "${cacheMeta.accountKey}".`,
        };
      }
    }

    const tabRes = await ensureAntigravityTab(port, { openIfMissing: true, bringToFront: true });
    if (!tabRes.ok) {
      if (!noCache) {
        const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'session', sessionCacheId);
        if (cached) {
          return {
            ok: true,
            data: annotateCachePayload(cached.data, {
              fromCache: true,
              stale: true,
              lastUpdated: cached.lastUpdated,
              liveError: { code: tabRes.code, message: tabRes.message },
            }),
          };
        }
      }
      return tabRes;
    }

    if (convId || href || url) {
      const openRes = await openConversationInTab(port, tabRes.tab.id, { convId, href, url, instanceId });
      if (!openRes.ok) {
        if (!noCache) {
          const cached = getCachedEntry<Record<string, unknown>>('antigravity', cacheMeta.accountKey, 'session', sessionCacheId);
          if (cached) {
            return {
              ok: true,
              data: annotateCachePayload(cached.data, {
                fromCache: true,
                stale: true,
                lastUpdated: cached.lastUpdated,
                liveError: { code: openRes.code, message: openRes.message },
              }),
            };
          }
        }
        return openRes;
      }
    }

    const conv = await readOpenConversationDom(port, tabRes.tab.id);
    const payload = {
      profile: account?.profile || cacheMeta.profile || null,
      email: account?.email || cacheMeta.email || null,
      port,
      ...conv,
    };
    const canonicalId = conv.convId || sessionCacheId;
    const saved = !noCache
      ? setCachedEntry('antigravity', cacheMeta.accountKey, 'session', payload, {
          profile: payload.profile,
          email: payload.email,
          port,
          itemId: canonicalId,
        })
      : null;
    if (!noCache && canonicalId !== sessionCacheId) {
      setCachedEntry('antigravity', cacheMeta.accountKey, 'session', payload, {
        profile: payload.profile,
        email: payload.email,
        port,
        itemId: sessionCacheId,
        lastUpdated: saved?.lastUpdated,
      });
    }
    return {
      ok: true,
      data: annotateCachePayload(payload, {
        fromCache: false,
        stale: false,
        lastUpdated: saved?.lastUpdated || new Date().toISOString(),
      }),
    };
  }

  if (action === 'switch-model') {
    const model = typeof opts.model === 'string' ? opts.model.trim() : '';
    if (!model) {
      return { ok: false, code: 'MISSING_MODEL', message: 'Provide `model` name or slug to switch to.' };
    }
    const tabRes = await ensureAntigravityTab(port, { openIfMissing: true, bringToFront: true });
    if (!tabRes.ok) return tabRes;
    const sw = await switchModelInUi(port, tabRes.tab.id, model);
    if (!sw.ok) return sw;
    return {
      ok: true,
      data: {
        profile: account?.profile || null,
        email: account?.email || null,
        port,
        selectedModel: sw.selectedModel,
      },
    };
  }

  if (action === 'create' || action === 'send') {
    const prompt = typeof opts.prompt === 'string' ? opts.prompt.trim() : '';
    if (action === 'send' && !prompt) {
      return { ok: false, code: 'MISSING_PROMPT', message: 'Provide `prompt` text to send to the Antigravity session.' };
    }
    const createNew = action === 'create' || opts.createNew === true || (!opts.convId && !opts.href && !opts.url);
    const tabRes = await ensureAntigravityTab(port, { openIfMissing: true, bringToFront: true });
    if (!tabRes.ok) return tabRes;
    const tabId = tabRes.tab.id;

    // 1. Navigate to new conversation or existing conversation
    if (createNew) {
      const clickNew = await evalTab(
        port,
        tabId,
        `(() => {
          const btn = document.querySelector('[data-testid="new-conversation-button"]');
          if (btn) { btn.click(); return true; }
          return false;
        })()`,
        5000,
      );
      if (clickNew.ok && clickNew.value) {
        await sleep(900);
      } else {
        await navigateTab(port, tabId, { url: ANTIGRAVITY_WEB_URL });
        await waitForAntigravityReady(port, tabId, 12000);
      }
    } else {
      const openRes = await openConversationInTab(port, tabId, {
        convId: typeof opts.convId === 'string' ? opts.convId : undefined,
        href: typeof opts.href === 'string' ? opts.href : undefined,
        url: typeof opts.url === 'string' ? opts.url : undefined,
        instanceId: typeof opts.instanceId === 'string' ? opts.instanceId : undefined,
      });
      if (!openRes.ok) return openRes;
    }

    // 2. Optionally connect/select remote machine (or cloud)
    const machineArg =
      typeof opts.machine === 'string' && opts.machine.trim()
        ? opts.machine.trim()
        : typeof opts.instanceId === 'string' && opts.instanceId.trim() && createNew
          ? opts.instanceId.trim()
          : '';
    let connectedMachine: AntigravityMachineProfile | null = null;
    if (machineArg) {
      const rpcRes = await callAntigravityRpcs(port, tabId, [
        { key: 'instances', url: 'https://antigravity.google.com/$rpc/devtools_jetski_boq_api_proto.ApiService/ListInstances' },
      ]);
      if (!rpcRes.ok) return rpcRes;
      const machines = rpcRes.results.instances?.ok ? parseAntigravityInstances(rpcRes.results.instances.json) : [];
      const conn = await connectMachineInUi(port, tabId, machineArg, machines);
      if (!conn.ok) return conn;
      connectedMachine = conn.machine;
    }

    // 3. Optionally switch model
    let selectedModel: string | null = null;
    if (typeof opts.model === 'string' && opts.model.trim()) {
      const sw = await switchModelInUi(port, tabId, opts.model.trim());
      if (!sw.ok) return sw;
      selectedModel = sw.selectedModel;
    }

    // If `create` with no prompt, stop here and return composer ready state
    if (!prompt) {
      const dom = await readAntigravityDomState(port, tabId);
      return {
        ok: true,
        data: {
          profile: account?.profile || null,
          email: account?.email || null,
          port,
          created: true,
          sent: false,
          url: dom.href,
          selectedLocation: dom.selectedLocationLabel,
          selectedProject: dom.selectedProjectLabel,
          selectedModel: selectedModel || dom.selectedModelLabel,
          connectedMachine,
        },
      };
    }

    // 4. Snapshot existing agent turns count before sending
    const beforeConv = await readOpenConversationDom(port, tabId);
    const prevAgentTurns = beforeConv.turns.filter((t) => t.role === 'agent').length;

    // 5. Focus composer and insert text using execCommand + InputEvent, then click send
    const submitExpr = `(async () => {
      const text = ${JSON.stringify(prompt)};
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const box =
        document.querySelector('[role="combobox"][aria-label="Message input"][contenteditable="true"]') ||
        document.querySelector('[aria-label="Message input"][contenteditable="true"]') ||
        document.querySelector('[contenteditable="true"][role="combobox"]');
      if (!box) return { ok: false, error: 'Message input composer not found on page.' };
      box.focus();
      await wait(120);
      // Clear any existing draft
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(box);
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.execCommand('delete', false);
      const inserted = document.execCommand('insertText', false, text);
      if (!inserted || !(box.innerText || '').trim()) {
        box.textContent = text;
        box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
      await wait(250);
      const sendBtn = document.querySelector('[data-testid="send-button"]');
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
        return { ok: true, via: 'send-button' };
      }
      // Fallback: press Enter in composer
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      return { ok: true, via: 'enter-key' };
    })()`;

    const submitEv = await evalTab(port, tabId, submitExpr, 10000);
    if (!submitEv.ok) {
      return { ok: false, code: 'SEND_FAILED', message: submitEv.error.message };
    }
    const subVal = submitEv.value as { ok?: boolean; error?: string; via?: string } | null;
    if (!subVal?.ok) {
      return { ok: false, code: 'SEND_FAILED', message: subVal?.error || 'Failed to submit prompt' };
    }

    const waitForReply = opts.waitForReply !== false;
    const timeoutMs =
      typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
        ? Math.max(3000, Math.min(180000, Math.floor(opts.timeoutMs)))
        : 45000;

    if (!waitForReply) {
      await sleep(1200);
      const after = await readOpenConversationDom(port, tabId);
      return {
        ok: true,
        data: {
          profile: account?.profile || null,
          email: account?.email || null,
          port,
          sent: true,
          via: subVal.via,
          waitForReply: false,
          url: after.url,
          convId: after.convId,
          instanceId: after.instanceId,
          title: after.title,
          project: after.project,
          running: after.running,
          connectedMachine,
          selectedModel,
        },
      };
    }

    // 6. Wait for agent response to appear and settle
    const deadline = Date.now() + timeoutMs;
    let lastAgentText = '';
    let stableTicks = 0;
    let latest = await readOpenConversationDom(port, tabId);

    while (Date.now() < deadline) {
      await sleep(1000);
      latest = await readOpenConversationDom(port, tabId);
      const agentTurns = latest.turns.filter((t) => t.role === 'agent');
      const hasNewAgent = agentTurns.length > prevAgentTurns;
      const currentText = hasNewAgent ? agentTurns[agentTurns.length - 1].text : '';

      if (hasNewAgent && !latest.running) {
        if (currentText && currentText === lastAgentText) {
          stableTicks += 1;
          if (stableTicks >= 2) break;
        } else {
          lastAgentText = currentText;
          stableTicks = 0;
        }
      } else if (hasNewAgent) {
        lastAgentText = currentText;
        stableTicks = 0;
      }
      if (latest.pendingActions.length > 0 && !latest.running) {
        break;
      }
    }

    const agentTurns = latest.turns.filter((t) => t.role === 'agent');
    const reply = agentTurns.length > prevAgentTurns ? agentTurns[agentTurns.length - 1].text : null;

    return {
      ok: true,
      data: {
        profile: account?.profile || null,
        email: account?.email || null,
        port,
        sent: true,
        via: subVal.via,
        url: latest.url,
        convId: latest.convId,
        instanceId: latest.instanceId,
        source: latest.source,
        title: latest.title,
        project: latest.project,
        connectedMachine,
        selectedModel,
        running: latest.running,
        pendingActions: latest.pendingActions,
        turnsCount: latest.turns.length,
        reply,
      },
    };
  }

  return { ok: false, code: 'UNKNOWN_ACTION', message: `Unknown antigravity-web action: ${String(action)}` };
}
