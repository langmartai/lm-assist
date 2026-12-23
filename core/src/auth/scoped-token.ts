/**
 * Scoped, revocable API tokens — a narrow companion to the full rotating
 * api-token (see api-token.ts).
 *
 * WHY: embedded browser clients (e.g. an embedded chart-chat panel)
 * need to call a small slice of the core API directly from the page. The full
 * api-token must NEVER ship to a browser — it grants everything on the node.
 * A scoped token grants exactly one named scope's route allow-list, expires on
 * its own, and can be revoked individually, so its blast radius when leaked
 * from a page is "the routes in the scope until expiry/revocation" instead of
 * "the whole node".
 *
 * Mechanics:
 *  - Minted only by a full-token caller (POST /auth/scoped-tokens).
 *  - Sent by the browser in the SAME `x-api-key` header; the rest-server auth
 *    gate falls back to validateScopedRequest() when the ring token check fails.
 *    CORS reflects ANY origin on the scope routes only (isScopedRoute, used by
 *    auth/origin-policy.ts) so a foreign-origin embed keeps working; every
 *    other route is allow-listed to this machine's own web origins.
 *  - Persisted to `<dataDir>/scoped-tokens.json` (0600) so an open browser
 *    tab survives a core restart.
 *  - A scope is a fixed allow-list of (method, path-regex) pairs compiled in
 *    here — scopes are code, not data, so a leaked token can't be widened.
 *
 * Scopes:
 *  - 'claude-ai-chat': the minimal embedded-chat surface — create a
 *    conversation, run a completion (blocking or streaming), read the parsed
 *    transcript. Deliberately EXCLUDES listing conversations (privacy),
 *    deleting/renaming, via-chrome, and everything else on the node.
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { getDataDir } from '../utils/path-utils';

export type ScopeName = 'claude-ai-chat' | 'gemini-web-chat';

export interface ScopedToken {
  id: string;          // short handle for list/revoke (never secret)
  token: string;       // the secret — returned once at mint time
  scope: ScopeName;
  label?: string;      // free-form caller note ("trade-web chart chat")
  /** Conversation-name prefix this token may LIST (GET /claude-ai/conversations/named
   *  or GET /gemini-web/browser/conversations/named) and rename under.
   *  Bound at mint time so a leaked token can only ever enumerate its own
   *  app's conversations (e.g. "Chart chat — "), never the whole account.
   *  Tokens without one cannot use the named-list route at all. */
  listPrefix?: string;
  /** Optional Gemini Web account/profile pin for 'gemini-web-chat' tokens.
   *  When set, all Gemini requests using this token are restricted to this account. */
  geminiAccount?: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt?: number;
}

/** Public view — everything except the secret. */
export type ScopedTokenInfo = Omit<ScopedToken, 'token'>;

const TOKEN_PREFIX = 'lmsc_';
const DEFAULT_TTL_MS = 24 * 3600 * 1000;
const MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_TOKENS = 50;

const UUID_SEG = '[0-9a-fA-F-]{36}';
const GEMINI_CONV_SEG = '(?:c_)?[0-9a-fA-F]{8,32}';
const SCOPE_ROUTES: Record<ScopeName, Array<{ method: string; pattern: RegExp }>> = {
  'claude-ai-chat': [
    { method: 'POST', pattern: /^\/claude-ai\/conversations$/ },
    { method: 'POST', pattern: new RegExp(`^/claude-ai/conversations/${UUID_SEG}/completion$`) },
    { method: 'POST', pattern: new RegExp(`^/claude-ai/conversations/${UUID_SEG}/completion/stream$`) },
    { method: 'GET', pattern: new RegExp(`^/claude-ai/conversations/${UUID_SEG}/messages$`) },
    // Filtered list — the ROUTE further requires the token to carry a bound
    // listPrefix (see claude-ai.routes.ts); tokens without one get 403 there.
    { method: 'GET', pattern: /^\/claude-ai\/conversations\/named$/ },
  ],
  'gemini-web-chat': [
    // Account discovery, model listing, & connector listing (read-only) so embedded UI can
    // display/select accounts, available models, and @ mention connectors.
    { method: 'GET', pattern: /^\/gemini-web\/browser\/accounts$/ },
    { method: 'GET', pattern: /^\/gemini-web\/browser\/models$/ },
    { method: 'GET', pattern: /^\/gemini-web\/browser\/connectors$/ },
    // Prefix-filtered conversation list (requires bound listPrefix in route).
    { method: 'GET', pattern: /^\/gemini-web\/browser\/conversations\/named$/ },
    // Normalized transcript read (chronological ChatMessage[]).
    { method: 'GET', pattern: new RegExp(`^/gemini-web/browser/conversations/${GEMINI_CONV_SEG}/messages$`) },
    // Send (blocking or SSE streaming) and prefix-checked rename.
    { method: 'POST', pattern: /^\/gemini-web\/browser\/send$/ },
    { method: 'POST', pattern: /^\/gemini-web\/browser\/send\/stream$/ },
    { method: 'POST', pattern: new RegExp(`^/gemini-web/browser/conversations/${GEMINI_CONV_SEG}/rename$`) },
  ],
};

/** True when (method, path) is on ANY scope's route allow-list. CORS uses it to keep
 *  any-origin reflection for scoped-token embeds while allow-listing everything else. */
export function isScopedRoute(method: string, pathName: string): boolean {
  const m = (method || '').toUpperCase();
  for (const routes of Object.values(SCOPE_ROUTES)) {
    if (routes.some((r) => r.method === m && r.pattern.test(pathName))) return true;
  }
  return false;
}

export function isKnownScope(s: unknown): s is ScopeName {
  return typeof s === 'string' && Object.prototype.hasOwnProperty.call(SCOPE_ROUTES, s);
}

export function scopedTokenFilePath(): string {
  return path.join(getDataDir(), 'scoped-tokens.json');
}

// In-memory store per file path (multiple only under tests).
const stores = new Map<string, ScopedToken[]>();

function load(file: string): ScopedToken[] {
  let list = stores.get(file);
  if (list) return list;
  list = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(raw?.tokens)) {
      for (const t of raw.tokens) {
        if (t && typeof t.token === 'string' && isKnownScope(t.scope)
          && typeof t.expiresAt === 'number' && typeof t.id === 'string') {
          list.push({
            id: t.id, token: t.token, scope: t.scope,
            label: typeof t.label === 'string' ? t.label : undefined,
            listPrefix: typeof t.listPrefix === 'string' && t.listPrefix ? t.listPrefix : undefined,
            geminiAccount: typeof t.geminiAccount === 'string' && t.geminiAccount ? t.geminiAccount : undefined,
            createdAt: typeof t.createdAt === 'number' ? t.createdAt : 0,
            expiresAt: t.expiresAt,
            lastUsedAt: typeof t.lastUsedAt === 'number' ? t.lastUsedAt : undefined,
          });
        }
      }
    }
  } catch { /* absent/corrupt → empty */ }
  stores.set(file, list);
  return list;
}

function save(file: string, list: ScopedToken[]): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, tokens: list }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  } catch { /* best effort — in-memory store still authoritative this process */ }
}

function prune(list: ScopedToken[], now: number): ScopedToken[] {
  return list.filter((t) => t.expiresAt > now);
}

const publicInfo = (t: ScopedToken): ScopedTokenInfo => ({
  id: t.id, scope: t.scope, label: t.label, listPrefix: t.listPrefix,
  geminiAccount: t.geminiAccount,
  createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt,
});

export function mintScopedToken(
  opts: { scope: ScopeName; ttlMs?: number; label?: string; listPrefix?: string; geminiAccount?: string },
  file: string = scopedTokenFilePath(),
  now: number = Date.now(),
): ScopedToken {
  if (!isKnownScope(opts.scope)) throw new Error(`unknown scope: ${String(opts.scope)}`);
  if (opts.listPrefix !== undefined && (typeof opts.listPrefix !== 'string' || !opts.listPrefix.trim())) {
    throw new Error('listPrefix, when given, must be a non-empty string');
  }
  if (opts.geminiAccount !== undefined && (typeof opts.geminiAccount !== 'string' || !opts.geminiAccount.trim())) {
    throw new Error('geminiAccount, when given, must be a non-empty string');
  }
  const ttl = Math.min(Math.max(1_000, opts.ttlMs ?? DEFAULT_TTL_MS), MAX_TTL_MS);
  const list = prune(load(file), now);
  if (list.length >= MAX_TOKENS) {
    throw new Error(`scoped-token cap reached (${MAX_TOKENS}) — revoke old tokens first`);
  }
  const tok: ScopedToken = {
    id: `sct_${randomBytes(4).toString('hex')}`,
    token: TOKEN_PREFIX + randomBytes(32).toString('hex'),
    scope: opts.scope,
    label: opts.label?.slice(0, 120),
    listPrefix: opts.listPrefix?.slice(0, 80),
    geminiAccount: opts.geminiAccount?.trim().slice(0, 120),
    createdAt: now,
    expiresAt: now + ttl,
  };
  list.push(tok);
  stores.set(file, list);
  save(file, list);
  return tok;
}

export function listScopedTokens(file: string = scopedTokenFilePath(), now: number = Date.now()): ScopedTokenInfo[] {
  const list = prune(load(file), now);
  stores.set(file, list);
  return list.map(publicInfo);
}

export function revokeScopedToken(id: string, file: string = scopedTokenFilePath()): boolean {
  const list = load(file);
  const next = list.filter((t) => t.id !== id);
  if (next.length === list.length) return false;
  stores.set(file, next);
  save(file, next);
  return true;
}

/**
 * Gate check: does `token` authorize `method path`? Fast-fails on the prefix
 * so full-token traffic never pays a list scan. Updates lastUsedAt (throttled
 * to 60s so the file isn't rewritten per request).
 */
export function validateScopedRequest(
  token: string | undefined | null,
  method: string,
  pathName: string,
  file: string = scopedTokenFilePath(),
  now: number = Date.now(),
): boolean {
  if (!token || typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return false;
  const list = load(file);
  const hit = list.find((t) => t.token === token);
  if (!hit || hit.expiresAt <= now) return false;
  const routes = SCOPE_ROUTES[hit.scope];
  const allowed = routes.some((r) => r.method === method && r.pattern.test(pathName));
  if (allowed && (!hit.lastUsedAt || now - hit.lastUsedAt > 60_000)) {
    hit.lastUsedAt = now;
    save(file, list);
  }
  return allowed;
}

/**
 * Resolve a live scoped token to its public info (route-level checks that need
 * more than the gate's yes/no — e.g. the named-list route reading the token's
 * bound listPrefix). Returns null for non-scoped/unknown/expired tokens.
 */
export function scopedTokenFor(
  token: string | string[] | undefined | null,
  file: string = scopedTokenFilePath(),
  now: number = Date.now(),
): ScopedTokenInfo | null {
  const t = Array.isArray(token) ? token[0] : token;
  if (!t || typeof t !== 'string' || !t.startsWith(TOKEN_PREFIX)) return null;
  const hit = load(file).find((x) => x.token === t);
  if (!hit || hit.expiresAt <= now) return null;
  return publicInfo(hit);
}

/** Test hook — drop the in-memory cache for a file. */
export function __resetScopedTokens(file?: string): void {
  if (file) stores.delete(file); else stores.clear();
}
