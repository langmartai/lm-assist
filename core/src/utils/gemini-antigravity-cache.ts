/**
 * Independent on-disk cache for Gemini Web and Antigravity Web CDP results.
 *
 * Completely independent from `claudeai-cache.ts` (`~/.lm-assist/claudeai-cache`).
 * Stores per-account snapshots under `~/.lm-assist/gemini-antigravity-cache/`
 * (override via `LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR`) with `lastUpdated`
 * ISO-8601 timestamps on every entry.
 *
 * Layout:
 *   <cacheDir>/<accountKey>/<service>/<resource>.json
 *   <cacheDir>/<accountKey>/<service>/<resource>/<itemId>.json
 *
 * All writes are atomic (unique temp file + rename) and safe under concurrent
 * multi-account sync ticks on both Windows and Linux.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sanitizeGeminiProfile } from './gemini-web-accounts';

export type WebCdpCacheService = 'gemini' | 'antigravity';

export interface WebCdpCacheEntry<T = unknown> {
  version: 1;
  service: WebCdpCacheService;
  accountKey: string;
  profile: string | null;
  email: string | null;
  port: number | null;
  resource: string;
  itemId: string | null;
  lastUpdated: string;
  data: T;
}

export interface WebCdpCacheMeta {
  profile?: string | null;
  email?: string | null;
  port?: number | null;
  itemId?: string | null;
  lastUpdated?: string;
}

export interface CacheAnnotation {
  fromCache: boolean;
  stale: boolean;
  lastUpdated: string;
  liveError?: { code: string; message: string };
}

export function getGeminiAntigravityCacheDir(): string {
  const override = process.env.LM_ASSIST_GEMINI_ANTIGRAVITY_CACHE_DIR?.trim();
  return override || path.join(os.homedir(), '.lm-assist', 'gemini-antigravity-cache');
}

function sanitizeSegment(raw: string, fallback = 'default'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^\w.-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || fallback;
}

/**
 * Derive a stable, filesystem-safe per-account cache key.
 * Prefers the registered profile name, then email, then `port-<N>`.
 */
export function resolveAccountCacheKey(input: {
  profile?: string | null;
  email?: string | null;
  port?: number | null;
}): string {
  if (typeof input.profile === 'string' && input.profile.trim()) {
    return sanitizeSegment(sanitizeGeminiProfile(input.profile), 'default');
  }
  if (typeof input.email === 'string' && input.email.trim()) {
    return sanitizeSegment(input.email.toLowerCase(), 'default');
  }
  if (typeof input.port === 'number' && Number.isFinite(input.port) && input.port > 0) {
    return `port-${Math.floor(input.port)}`;
  }
  return 'default';
}

function entryFilePath(
  service: WebCdpCacheService,
  accountKey: string,
  resource: string,
  itemId?: string | null,
): string {
  const root = getGeminiAntigravityCacheDir();
  const accSeg = sanitizeSegment(accountKey, 'default');
  const resSeg = sanitizeSegment(resource, 'item');
  if (itemId && itemId.trim()) {
    const itemSeg = sanitizeSegment(itemId, 'item');
    return path.join(root, accSeg, service, resSeg, `${itemSeg}.json`);
  }
  return path.join(root, accSeg, service, `${resSeg}.json`);
}

function atomicWriteJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmp = `${filePath}.${suffix}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Windows EPERM/EEXIST fallback if target is momentarily locked
    try {
      fs.copyFileSync(tmp, filePath);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    if (!fs.existsSync(filePath)) throw err;
  }
}

export function getCachedEntry<T = unknown>(
  service: WebCdpCacheService,
  accountKey: string,
  resource: string,
  itemId?: string | null,
): WebCdpCacheEntry<T> | null {
  const fp = entryFilePath(service, accountKey, resource, itemId);
  if (!fs.existsSync(fp)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8')) as Partial<WebCdpCacheEntry<T>>;
    if (!parsed || typeof parsed.lastUpdated !== 'string' || !('data' in parsed)) return null;
    return {
      version: 1,
      service,
      accountKey: parsed.accountKey || accountKey,
      profile: parsed.profile ?? null,
      email: parsed.email ?? null,
      port: typeof parsed.port === 'number' ? parsed.port : null,
      resource: parsed.resource || resource,
      itemId: parsed.itemId ?? itemId ?? null,
      lastUpdated: parsed.lastUpdated,
      data: parsed.data as T,
    };
  } catch {
    return null;
  }
}

export function setCachedEntry<T = unknown>(
  service: WebCdpCacheService,
  accountKey: string,
  resource: string,
  data: T,
  meta: WebCdpCacheMeta = {},
): WebCdpCacheEntry<T> {
  const entry: WebCdpCacheEntry<T> = {
    version: 1,
    service,
    accountKey,
    profile: meta.profile ?? null,
    email: meta.email ?? null,
    port: typeof meta.port === 'number' && Number.isFinite(meta.port) ? Math.floor(meta.port) : null,
    resource,
    itemId: meta.itemId ?? null,
    lastUpdated: meta.lastUpdated || new Date().toISOString(),
    data,
  };
  const fp = entryFilePath(service, accountKey, resource, meta.itemId);
  try {
    atomicWriteJson(fp, entry);
  } catch {
    // Cache persistence is best-effort and must never break a live response.
  }
  return entry;
}

export function deleteCachedEntry(
  service: WebCdpCacheService,
  accountKey: string,
  resource: string,
  itemId?: string | null,
): boolean {
  const fp = entryFilePath(service, accountKey, resource, itemId);
  if (!fs.existsSync(fp)) return false;
  try {
    fs.unlinkSync(fp);
    return true;
  } catch {
    return false;
  }
}

/**
 * List all accountKeys that have cached data on disk (optionally filtered by service).
 */
export function listCachedAccountKeys(service?: WebCdpCacheService): string[] {
  const root = getGeminiAntigravityCacheDir();
  if (!fs.existsSync(root)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const keys: string[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (service) {
      if (!fs.existsSync(path.join(root, ent.name, service))) continue;
    }
    keys.push(ent.name);
  }
  return keys.sort();
}

/**
 * Attach `lastUpdated`, `fromCache`, `stale` (and optional `liveError`) to an
 * object payload without mutating the original object.
 */
export function annotateCachePayload<T>(data: T, ann: CacheAnnotation): Record<string, unknown> & CacheAnnotation {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return {
      ...(data as Record<string, unknown>),
      lastUpdated: ann.lastUpdated,
      fromCache: ann.fromCache,
      stale: ann.stale,
      ...(ann.liveError ? { liveError: ann.liveError } : {}),
    };
  }
  return {
    value: data,
    lastUpdated: ann.lastUpdated,
    fromCache: ann.fromCache,
    stale: ann.stale,
    ...(ann.liveError ? { liveError: ann.liveError } : {}),
  };
}

/**
 * Check whether a cached entry is within an optional maxAgeMs window.
 */
export function isCacheFresh(entry: Pick<WebCdpCacheEntry, 'lastUpdated'>, maxAgeMs?: number): boolean {
  if (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return true;
  const ts = Date.parse(entry.lastUpdated);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= maxAgeMs;
}

/**
 * Keep Gemini conversation cache coherent after a rename mutation.
 */
export function updateCachedGeminiConversationTitle(
  accountKey: string,
  convId: string,
  title: string,
): void {
  const bare = convId.replace(/^c_/, '');
  const listEntry = getCachedEntry<Record<string, unknown>>('gemini', accountKey, 'conversations');
  if (listEntry && listEntry.data && Array.isArray(listEntry.data.conversations)) {
    let changed = false;
    const updated = (listEntry.data.conversations as Array<Record<string, unknown>>).map((c) => {
      const id = typeof c?.id === 'string' ? c.id : typeof c?.conversationId === 'string' ? c.conversationId : '';
      if (id === convId || id === bare || id === `c_${bare}`) {
        changed = true;
        return { ...c, title };
      }
      return c;
    });
    if (changed) {
      setCachedEntry('gemini', accountKey, 'conversations', { ...listEntry.data, conversations: updated }, {
        profile: listEntry.profile,
        email: listEntry.email,
        port: listEntry.port,
      });
    }
  }

  const itemEntry = getCachedEntry<Record<string, unknown>>('gemini', accountKey, 'conversation', convId);
  if (itemEntry && itemEntry.data && typeof itemEntry.data === 'object') {
    setCachedEntry('gemini', accountKey, 'conversation', { ...itemEntry.data, title }, {
      profile: itemEntry.profile,
      email: itemEntry.email,
      port: itemEntry.port,
      itemId: convId,
    });
  }
}

/**
 * Keep Gemini conversation cache coherent after a delete mutation.
 */
export function removeCachedGeminiConversation(accountKey: string, convId: string): void {
  const bare = convId.replace(/^c_/, '');
  deleteCachedEntry('gemini', accountKey, 'conversation', convId);
  deleteCachedEntry('gemini', accountKey, 'conversation', bare);
  const listEntry = getCachedEntry<Record<string, unknown>>('gemini', accountKey, 'conversations');
  if (listEntry && listEntry.data && Array.isArray(listEntry.data.conversations)) {
    const filtered = (listEntry.data.conversations as Array<Record<string, unknown>>).filter((c) => {
      const id = typeof c?.id === 'string' ? c.id : typeof c?.conversationId === 'string' ? c.conversationId : '';
      return id !== convId && id !== bare && id !== `c_${bare}`;
    });
    if (filtered.length !== listEntry.data.conversations.length) {
      setCachedEntry('gemini', accountKey, 'conversations', { ...listEntry.data, conversations: filtered }, {
        profile: listEntry.profile,
        email: listEntry.email,
        port: listEntry.port,
      });
    }
  }
}

export interface CachedBootstrapAccountSnapshot {
  accountKey: string;
  profile: string | null;
  email: string | null;
  port: number | null;
  antigravityRateLimits: {
    lastUpdated: string;
    planName: string | null;
    summary: Record<string, unknown> | null;
    quotaGroups: Array<Record<string, unknown>>;
  } | null;
  antigravitySessions: {
    lastUpdated: string;
    total: number;
    sessions: Array<{ title: string; project?: string | null; machine?: string | null; convId?: string | null; href?: string | null }>;
  } | null;
  geminiConversations: {
    lastUpdated: string;
    conversations: Array<{ id?: string; title?: string; updatedAt?: string }>;
  } | null;
  geminiUsage: {
    lastUpdated: string;
    data: Record<string, unknown>;
  } | null;
}

/**
 * Instant, zero-CDP snapshot of all cached Gemini Web + Antigravity Web data
 * across all accounts — designed for `bootstrap` so it never blocks on live CDP.
 */
export function readCachedBootstrapSnapshots(maxItemsPerAccount = 3): CachedBootstrapAccountSnapshot[] {
  const keys = listCachedAccountKeys();
  const out: CachedBootstrapAccountSnapshot[] = [];
  for (const accountKey of keys) {
    const rl = getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'rate-limits');
    const agSess = getCachedEntry<Record<string, unknown>>('antigravity', accountKey, 'sessions');
    const gemConvs = getCachedEntry<Record<string, unknown>>('gemini', accountKey, 'conversations');
    const gemUsage = getCachedEntry<Record<string, unknown>>('gemini', accountKey, 'usage');

    if (!rl && !agSess && !gemConvs && !gemUsage) continue;

    const meta = rl || agSess || gemConvs || gemUsage!;
    const rawSessions = Array.isArray(agSess?.data?.sessions)
      ? (agSess!.data.sessions as Array<Record<string, unknown>>)
      : [];
    const rawConvs = Array.isArray(gemConvs?.data?.conversations)
      ? (gemConvs!.data.conversations as Array<Record<string, unknown>>)
      : [];

    out.push({
      accountKey,
      profile: meta.profile || accountKey,
      email: rl?.email || agSess?.email || gemConvs?.email || gemUsage?.email || null,
      port: rl?.port ?? agSess?.port ?? gemConvs?.port ?? gemUsage?.port ?? null,
      antigravityRateLimits: rl
        ? {
            lastUpdated: rl.lastUpdated,
            planName: typeof rl.data?.planName === 'string' ? rl.data.planName : null,
            summary: (rl.data?.summary && typeof rl.data.summary === 'object' ? rl.data.summary : null) as Record<string, unknown> | null,
            quotaGroups: Array.isArray(rl.data?.quotaGroups) ? (rl.data.quotaGroups as Array<Record<string, unknown>>) : [],
          }
        : null,
      antigravitySessions: agSess
        ? {
            lastUpdated: agSess.lastUpdated,
            total: typeof agSess.data?.total === 'number' ? agSess.data.total : rawSessions.length,
            sessions: rawSessions.slice(0, maxItemsPerAccount).map((s) => ({
              title: typeof s?.title === 'string' ? s.title : '(untitled)',
              project: typeof s?.project === 'string' ? s.project : null,
              machine: typeof s?.machine === 'string' ? s.machine : null,
              convId: typeof s?.convId === 'string' ? s.convId : null,
              href: typeof s?.href === 'string' ? s.href : null,
            })),
          }
        : null,
      geminiConversations: gemConvs
        ? {
            lastUpdated: gemConvs.lastUpdated,
            conversations: rawConvs.slice(0, maxItemsPerAccount).map((c) => ({
              id: typeof c?.id === 'string' ? c.id : typeof c?.conversationId === 'string' ? c.conversationId : undefined,
              title: typeof c?.title === 'string' ? c.title : '(untitled)',
              updatedAt: typeof c?.updatedAt === 'string' ? c.updatedAt : undefined,
            })),
          }
        : null,
      geminiUsage: gemUsage
        ? {
            lastUpdated: gemUsage.lastUpdated,
            data: (gemUsage.data && typeof gemUsage.data === 'object' ? gemUsage.data : {}) as Record<string, unknown>,
          }
        : null,
    });
  }
  return out;
}
