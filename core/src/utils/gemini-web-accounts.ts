/**
 * Persistent multi-account registry for Gemini Web (`~/.lm-assist/gemini-web/accounts.json`).
 *
 * Maps each isolated Chrome profile directory (`login-profile/<profile>`) to its
 * own dedicated CDP port (default range starting at 9225), tracks the default
 * account, and caches the last discovered Google email + login state.
 * Never stores passwords, cookies, or tokens.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const DEFAULT_GEMINI_CDP_PORT = 9225;

export function getGeminiDataDir(): string {
  const override = process.env.LM_ASSIST_GEMINI_WEB_DIR?.trim();
  return override || path.join(os.homedir(), '.lm-assist', 'gemini-web');
}

export function getGeminiLoginProfilesRoot(): string {
  return path.join(getGeminiDataDir(), 'login-profile');
}

export function getGeminiAccountsFile(): string {
  return path.join(getGeminiDataDir(), 'accounts.json');
}

/** Sanitize a profile name to a safe filesystem segment matching `geminiProfileDir`. */
export function sanitizeGeminiProfile(profile = 'default'): string {
  return String(profile || 'default').trim().replace(/[^\w.-]+/g, '_') || 'default';
}

export function geminiProfileDirPath(profile = 'default'): string {
  return path.join(getGeminiLoginProfilesRoot(), sanitizeGeminiProfile(profile));
}

export interface GeminiWebAccountRecord {
  profile: string;
  port: number;
  email: string | null;
  label: string | null;
  profileDir: string;
  lastCheckedAt: string | null;
  lastLoggedIn: boolean;
  /** Whether this account is active (checked, synced, and auto-opened). Default true when omitted. */
  enabled?: boolean;
  /** Whether Core should auto-open this Chrome profile on boot (default true when omitted). */
  autoOpen?: boolean;
  createdAt: string;
}

export interface GeminiAccountsRegistry {
  version: 1;
  defaultProfile: string | null;
  /** Optional purpose-specific default profile bindings (e.g. `{ "trade-chat": "trader" }`). */
  purposeDefaults?: Record<string, string>;
  /** Profiles explicitly removed by the user (prevents disk auto-discovery from resurrecting them). */
  removedProfiles?: string[];
  accounts: GeminiWebAccountRecord[];
}

const IGNORED_PROFILE_DIRS = new Set(['crashpad', 'shadercache', 'grshadercache']);
const PURPOSE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function emptyRegistry(): GeminiAccountsRegistry {
  return { version: 1, defaultProfile: null, purposeDefaults: {}, removedProfiles: [], accounts: [] };
}

function normalizePurposeName(purpose: string): string {
  return String(purpose || '').trim().toLowerCase();
}

export function loadGeminiAccountsRegistry(): GeminiAccountsRegistry {
  const file = getGeminiAccountsFile();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<GeminiAccountsRegistry>;
    const accounts: GeminiWebAccountRecord[] = Array.isArray(raw.accounts)
      ? raw.accounts
          .filter((a) => a && typeof a.profile === 'string' && typeof a.port === 'number' && a.port > 0)
          .map((a) => {
            const profile = sanitizeGeminiProfile(a.profile);
            return {
              profile,
              port: Math.floor(a.port),
              email: typeof a.email === 'string' && a.email.trim() ? a.email.trim() : null,
              label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : null,
              profileDir: typeof a.profileDir === 'string' && a.profileDir.trim()
                ? a.profileDir
                : geminiProfileDirPath(profile),
              lastCheckedAt: typeof a.lastCheckedAt === 'string' ? a.lastCheckedAt : null,
              lastLoggedIn: Boolean(a.lastLoggedIn),
              ...(typeof a.enabled === 'boolean' ? { enabled: a.enabled } : {}),
              ...(typeof a.autoOpen === 'boolean' ? { autoOpen: a.autoOpen } : {}),
              createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
            };
          })
      : [];
    const defaultProfile =
      typeof raw.defaultProfile === 'string' && raw.defaultProfile.trim()
        ? sanitizeGeminiProfile(raw.defaultProfile)
        : null;
    const purposeDefaults: Record<string, string> = {};
    if (raw.purposeDefaults && typeof raw.purposeDefaults === 'object' && !Array.isArray(raw.purposeDefaults)) {
      for (const [k, v] of Object.entries(raw.purposeDefaults)) {
        const nk = normalizePurposeName(k);
        if (nk && PURPOSE_NAME_RE.test(nk) && typeof v === 'string' && v.trim()) {
          purposeDefaults[nk] = sanitizeGeminiProfile(v);
        }
      }
    }
    const removedProfiles = Array.isArray(raw.removedProfiles)
      ? Array.from(
          new Set(
            raw.removedProfiles
              .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()))
              .map((p) => sanitizeGeminiProfile(p).toLowerCase()),
          ),
        )
      : [];
    return { version: 1, defaultProfile, purposeDefaults, removedProfiles, accounts };
  } catch {
    return emptyRegistry();
  }
}

export function saveGeminiAccountsRegistry(registry: GeminiAccountsRegistry): void {
  const dir = getGeminiDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = getGeminiAccountsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

/** Pick the lowest unused CDP port starting at `DEFAULT_GEMINI_CDP_PORT` (9225). */
export function allocateGeminiPort(accounts: ReadonlyArray<Pick<GeminiWebAccountRecord, 'port'>>): number {
  const used = new Set(accounts.map((a) => a.port));
  let port = DEFAULT_GEMINI_CDP_PORT;
  while (used.has(port)) port += 1;
  return port;
}

/**
 * List registered accounts merged with any profile directories already present
 * under `~/.lm-assist/gemini-web/login-profile/` (excluding Chrome `Crashpad` dirs).
 */
export function listGeminiAccounts(): {
  defaultProfile: string | null;
  purposeDefaults: Record<string, string>;
  accounts: Array<GeminiWebAccountRecord & { isDefault: boolean; purposes: string[]; existsOnDisk: boolean }>;
} {
  const reg = loadGeminiAccountsRegistry();
  const byProfile = new Map<string, GeminiWebAccountRecord>();
  for (const acc of reg.accounts) byProfile.set(acc.profile.toLowerCase(), acc);
  const removedSet = new Set((reg.removedProfiles || []).map((p) => p.toLowerCase()));

  const root = getGeminiLoginProfilesRoot();
  if (fs.existsSync(root)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (IGNORED_PROFILE_DIRS.has(ent.name.toLowerCase())) continue;
      const profile = sanitizeGeminiProfile(ent.name);
      if (byProfile.has(profile.toLowerCase())) continue;
      if (removedSet.has(profile.toLowerCase())) continue;
      const all = Array.from(byProfile.values());
      byProfile.set(profile.toLowerCase(), {
        profile,
        port: allocateGeminiPort(all),
        email: null,
        label: null,
        profileDir: path.join(root, ent.name),
        lastCheckedAt: null,
        lastLoggedIn: false,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const accounts = Array.from(byProfile.values()).sort((a, b) => a.port - b.port || a.profile.localeCompare(b.profile));
  const defaultProfile =
    reg.defaultProfile && accounts.some((a) => a.profile.toLowerCase() === reg.defaultProfile!.toLowerCase())
      ? reg.defaultProfile
      : (accounts[0]?.profile ?? null);

  const purposeDefaults: Record<string, string> = {};
  const purposesByProfile = new Map<string, string[]>();
  for (const [purpose, prof] of Object.entries(reg.purposeDefaults || {})) {
    const matched = accounts.find((a) => a.profile.toLowerCase() === prof.toLowerCase());
    if (!matched) continue;
    purposeDefaults[purpose] = matched.profile;
    const key = matched.profile.toLowerCase();
    const list = purposesByProfile.get(key) || [];
    list.push(purpose);
    purposesByProfile.set(key, list);
  }

  return {
    defaultProfile,
    purposeDefaults,
    accounts: accounts.map((a) => ({
      ...a,
      enabled: a.enabled !== false,
      autoOpen: a.autoOpen !== false,
      isDefault: defaultProfile !== null && a.profile.toLowerCase() === defaultProfile.toLowerCase(),
      purposes: purposesByProfile.get(a.profile.toLowerCase()) || [],
      existsOnDisk: fs.existsSync(a.profileDir),
    })),
  };
}

function findAccount(
  accounts: ReadonlyArray<GeminiWebAccountRecord>,
  key: string,
): GeminiWebAccountRecord | null {
  const raw = key.trim().toLowerCase();
  if (!raw) return null;
  const sanitized = sanitizeGeminiProfile(key).toLowerCase();
  return (
    accounts.find((a) => a.email && a.email.toLowerCase() === raw) ||
    accounts.find((a) => a.profile.toLowerCase() === raw || a.profile.toLowerCase() === sanitized) ||
    accounts.find((a) => a.label && a.label.toLowerCase() === raw) ||
    null
  );
}

/** Insert or update an account record in `accounts.json`. Auto-allocates a port if omitted. */
export function upsertGeminiAccount(input: {
  profile: string;
  port?: number;
  email?: string | null;
  label?: string | null;
  lastLoggedIn?: boolean;
  lastCheckedAt?: string | null;
  enabled?: boolean;
  autoOpen?: boolean;
  makeDefault?: boolean;
}): GeminiWebAccountRecord {
  const reg = loadGeminiAccountsRegistry();
  const profile = sanitizeGeminiProfile(input.profile);
  const idx = reg.accounts.findIndex((a) => a.profile.toLowerCase() === profile.toLowerCase());
  const existing = idx >= 0 ? reg.accounts[idx] : null;
  const explicitPort =
    typeof input.port === 'number' && Number.isFinite(input.port) && input.port > 0
      ? Math.floor(input.port)
      : undefined;
  const port = explicitPort ?? existing?.port ?? allocateGeminiPort(reg.accounts);

  const enabledVal =
    input.enabled !== undefined ? input.enabled : existing?.enabled;
  const autoOpenVal =
    input.autoOpen !== undefined ? input.autoOpen : existing?.autoOpen;
  const record: GeminiWebAccountRecord = {
    profile,
    port,
    email: input.email !== undefined ? (input.email ? input.email.trim() : null) : (existing?.email ?? null),
    label: input.label !== undefined ? (input.label ? input.label.trim() : null) : (existing?.label ?? null),
    profileDir: existing?.profileDir ?? geminiProfileDirPath(profile),
    lastCheckedAt: input.lastCheckedAt !== undefined ? input.lastCheckedAt : (existing?.lastCheckedAt ?? null),
    lastLoggedIn: input.lastLoggedIn !== undefined ? input.lastLoggedIn : (existing?.lastLoggedIn ?? false),
    ...(typeof enabledVal === 'boolean' ? { enabled: enabledVal } : {}),
    ...(typeof autoOpenVal === 'boolean' ? { autoOpen: autoOpenVal } : {}),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };

  if (idx >= 0) reg.accounts[idx] = record;
  else reg.accounts.push(record);

  if (Array.isArray(reg.removedProfiles) && reg.removedProfiles.length > 0) {
    const lc = record.profile.toLowerCase();
    reg.removedProfiles = reg.removedProfiles.filter((p) => p.toLowerCase() !== lc);
  }

  if (input.makeDefault || !reg.defaultProfile) {
    reg.defaultProfile = record.profile;
  }
  saveGeminiAccountsRegistry(reg);
  return record;
}

/** Update cached login status/email for whichever account owns `port`. */
export function recordGeminiAccountStatusByPort(
  port: number,
  status: { loggedIn: boolean; email?: string | null },
): void {
  const reg = loadGeminiAccountsRegistry();
  const idx = reg.accounts.findIndex((a) => a.port === port);
  if (idx < 0) return;
  const prev = reg.accounts[idx];
  const nextEmail = status.email ? status.email.trim() : prev.email;
  reg.accounts[idx] = {
    ...prev,
    email: nextEmail,
    lastLoggedIn: status.loggedIn,
    lastCheckedAt: new Date().toISOString(),
  };
  saveGeminiAccountsRegistry(reg);
}

/** Set the default Gemini Web account by profile name, email, or label. */
export function setDefaultGeminiAccount(key: string): GeminiWebAccountRecord | null {
  const reg = loadGeminiAccountsRegistry();
  const merged = listGeminiAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) return null;
  if (!reg.accounts.some((a) => a.profile.toLowerCase() === match.profile.toLowerCase())) {
    reg.accounts.push({
      profile: match.profile,
      port: match.port,
      email: match.email,
      label: match.label,
      profileDir: match.profileDir,
      lastCheckedAt: match.lastCheckedAt,
      lastLoggedIn: match.lastLoggedIn,
      createdAt: match.createdAt,
    });
  }
  reg.defaultProfile = match.profile;
  saveGeminiAccountsRegistry(reg);
  return match;
}

/** Set whether a Gemini Web account should auto-open on Core boot. */
export function setGeminiAccountAutoOpen(key: string, autoOpen: boolean): GeminiWebAccountRecord | null {
  const reg = loadGeminiAccountsRegistry();
  const merged = listGeminiAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) return null;
  const idx = reg.accounts.findIndex((a) => a.profile.toLowerCase() === match.profile.toLowerCase());
  const updated: GeminiWebAccountRecord = {
    profile: match.profile,
    port: match.port,
    email: match.email,
    label: match.label,
    profileDir: match.profileDir,
    lastCheckedAt: match.lastCheckedAt,
    lastLoggedIn: match.lastLoggedIn,
    enabled: match.enabled !== false,
    autoOpen: Boolean(autoOpen),
    createdAt: match.createdAt,
  };
  if (idx >= 0) reg.accounts[idx] = updated;
  else reg.accounts.push(updated);
  saveGeminiAccountsRegistry(reg);
  return updated;
}

/** Enable or disable a Gemini Web account. Disabled accounts are skipped by probing, sync, and auto-open. */
export function setGeminiAccountEnabled(key: string, enabled: boolean): GeminiWebAccountRecord | null {
  const reg = loadGeminiAccountsRegistry();
  const merged = listGeminiAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) return null;
  const idx = reg.accounts.findIndex((a) => a.profile.toLowerCase() === match.profile.toLowerCase());
  const updated: GeminiWebAccountRecord = {
    profile: match.profile,
    port: match.port,
    email: match.email,
    label: match.label,
    profileDir: match.profileDir,
    lastCheckedAt: match.lastCheckedAt,
    lastLoggedIn: match.lastLoggedIn,
    enabled: Boolean(enabled),
    autoOpen: match.autoOpen !== false,
    createdAt: match.createdAt,
  };
  if (idx >= 0) reg.accounts[idx] = updated;
  else reg.accounts.push(updated);
  saveGeminiAccountsRegistry(reg);
  return updated;
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Remove an account from `accounts.json`.
 * - Records the profile in `removedProfiles` when its profile directory still exists
 *   on disk so `listGeminiAccounts()` and the auto-restore watchdog do not resurrect it.
 * - When `opts.deleteProfileDir` is true, also deletes its isolated Chrome profile dir
 *   (guarded to only delete inside `~/.lm-assist/gemini-web/login-profile/`).
 */
export function removeGeminiAccount(
  key: string,
  opts: { deleteProfileDir?: boolean } = {},
): (GeminiWebAccountRecord & { profileDirDeleted?: boolean }) | null {
  const reg = loadGeminiAccountsRegistry();
  const merged = listGeminiAccounts().accounts;
  const match = findAccount(reg.accounts, key) || findAccount(merged, key);
  if (!match) return null;

  const lc = match.profile.toLowerCase();
  reg.accounts = reg.accounts.filter((a) => a.profile.toLowerCase() !== lc);
  if (reg.defaultProfile?.toLowerCase() === lc) {
    reg.defaultProfile = reg.accounts[0]?.profile ?? null;
  }
  if (reg.purposeDefaults) {
    for (const [purpose, prof] of Object.entries(reg.purposeDefaults)) {
      if (prof.toLowerCase() === lc) {
        delete reg.purposeDefaults[purpose];
      }
    }
  }

  let profileDirDeleted = false;
  if (opts.deleteProfileDir && match.profileDir && isPathInsideRoot(match.profileDir, getGeminiLoginProfilesRoot())) {
    try {
      if (fs.existsSync(match.profileDir)) {
        fs.rmSync(match.profileDir, { recursive: true, force: true });
      }
      profileDirDeleted = !fs.existsSync(match.profileDir);
    } catch {
      profileDirDeleted = false;
    }
  }

  const stillOnDisk = Boolean(match.profileDir && fs.existsSync(match.profileDir));
  const nextRemoved = new Set((reg.removedProfiles || []).map((p) => p.toLowerCase()));
  if (stillOnDisk) nextRemoved.add(lc);
  else nextRemoved.delete(lc);
  reg.removedProfiles = Array.from(nextRemoved);

  saveGeminiAccountsRegistry(reg);
  return { ...match, profileDirDeleted };
}

/**
 * Bind (or clear when `key` is null/empty) a named purpose (e.g. `"trade-chat"`)
 * to a specific Gemini Web account in `accounts.json`.
 */
export function setGeminiPurposeDefault(
  purpose: string,
  key: string | null,
):
  | { ok: true; purpose: string; profile: string | null; account: GeminiWebAccountRecord | null; purposeDefaults: Record<string, string> }
  | { ok: false; code: 'INVALID_PURPOSE' | 'ACCOUNT_NOT_FOUND'; message: string } {
  const normPurpose = normalizePurposeName(purpose);
  if (!normPurpose || !PURPOSE_NAME_RE.test(normPurpose)) {
    return {
      ok: false,
      code: 'INVALID_PURPOSE',
      message: 'purpose must be 1..64 chars matching /^[a-z0-9][a-z0-9._-]{0,63}$/i (e.g. "trade-chat").',
    };
  }
  const reg = loadGeminiAccountsRegistry();
  reg.purposeDefaults = { ...(reg.purposeDefaults || {}) };
  if (key === null || !key.trim()) {
    delete reg.purposeDefaults[normPurpose];
    saveGeminiAccountsRegistry(reg);
    return { ok: true, purpose: normPurpose, profile: null, account: null, purposeDefaults: reg.purposeDefaults };
  }
  const merged = listGeminiAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_FOUND',
      message: `Unknown Gemini Web account/profile "${key}". Register it with login first or check GET /gemini-web/browser/accounts.`,
    };
  }
  if (!reg.accounts.some((a) => a.profile.toLowerCase() === match.profile.toLowerCase())) {
    reg.accounts.push({
      profile: match.profile,
      port: match.port,
      email: match.email,
      label: match.label,
      profileDir: match.profileDir,
      lastCheckedAt: match.lastCheckedAt,
      lastLoggedIn: match.lastLoggedIn,
      createdAt: match.createdAt,
    });
  }
  reg.purposeDefaults[normPurpose] = match.profile;
  saveGeminiAccountsRegistry(reg);
  return {
    ok: true,
    purpose: normPurpose,
    profile: match.profile,
    account: match,
    purposeDefaults: reg.purposeDefaults,
  };
}

/** Return the bound profile for `purpose` (if any), or null. */
export function getGeminiPurposeDefault(purpose: string): string | null {
  const normPurpose = normalizePurposeName(purpose);
  if (!normPurpose) return null;
  const { purposeDefaults } = listGeminiAccounts();
  return purposeDefaults[normPurpose] ?? null;
}

/**
 * Resolve CDP port + optional profile record from explicit `port`, `account`/`profile`,
 * optional `purpose` binding (e.g. `"trade-chat"`), or the registry default.
 * Fails closed with `ACCOUNT_NOT_FOUND` when a named `account` does not match any
 * registered or discovered profile.
 */
export function resolveGeminiAccountPort(opts: {
  port?: number;
  account?: string;
  profile?: string;
  purpose?: string;
}):
  | { ok: true; port: number; profile: string | null; account: GeminiWebAccountRecord | null }
  | { ok: false; code: 'ACCOUNT_NOT_FOUND'; message: string } {
  if (typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0) {
    return { ok: true, port: Math.floor(opts.port), profile: opts.profile ?? null, account: null };
  }
  const key = (opts.account || opts.profile || '').trim();
  const { defaultProfile, purposeDefaults, accounts } = listGeminiAccounts();
  if (key) {
    const match = findAccount(accounts, key);
    if (!match) {
      return {
        ok: false,
        code: 'ACCOUNT_NOT_FOUND',
        message: `Unknown Gemini Web account/profile "${key}". Register it with login first or check GET /gemini-web/browser/accounts.`,
      };
    }
    return { ok: true, port: match.port, profile: match.profile, account: match };
  }
  const normPurpose = opts.purpose ? normalizePurposeName(opts.purpose) : '';
  const purposeProfile = normPurpose ? purposeDefaults[normPurpose] : undefined;
  if (purposeProfile) {
    const match = accounts.find((a) => a.profile.toLowerCase() === purposeProfile.toLowerCase()) ?? null;
    if (match) {
      return { ok: true, port: match.port, profile: match.profile, account: match };
    }
  }
  const def = defaultProfile
    ? accounts.find((a) => a.profile.toLowerCase() === defaultProfile.toLowerCase()) ?? null
    : null;
  return {
    ok: true,
    port: def?.port ?? DEFAULT_GEMINI_CDP_PORT,
    profile: def?.profile ?? null,
    account: def,
  };
}
