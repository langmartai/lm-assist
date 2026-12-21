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
  createdAt: string;
}

export interface GeminiAccountsRegistry {
  version: 1;
  defaultProfile: string | null;
  accounts: GeminiWebAccountRecord[];
}

const IGNORED_PROFILE_DIRS = new Set(['crashpad', 'shadercache', 'grshadercache']);

function emptyRegistry(): GeminiAccountsRegistry {
  return { version: 1, defaultProfile: null, accounts: [] };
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
              createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
            };
          })
      : [];
    const defaultProfile =
      typeof raw.defaultProfile === 'string' && raw.defaultProfile.trim()
        ? sanitizeGeminiProfile(raw.defaultProfile)
        : null;
    return { version: 1, defaultProfile, accounts };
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
  accounts: Array<GeminiWebAccountRecord & { isDefault: boolean; existsOnDisk: boolean }>;
} {
  const reg = loadGeminiAccountsRegistry();
  const byProfile = new Map<string, GeminiWebAccountRecord>();
  for (const acc of reg.accounts) byProfile.set(acc.profile.toLowerCase(), acc);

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

  return {
    defaultProfile,
    accounts: accounts.map((a) => ({
      ...a,
      isDefault: defaultProfile !== null && a.profile.toLowerCase() === defaultProfile.toLowerCase(),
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

  const record: GeminiWebAccountRecord = {
    profile,
    port,
    email: input.email !== undefined ? (input.email ? input.email.trim() : null) : (existing?.email ?? null),
    label: input.label !== undefined ? (input.label ? input.label.trim() : null) : (existing?.label ?? null),
    profileDir: existing?.profileDir ?? geminiProfileDirPath(profile),
    lastCheckedAt: input.lastCheckedAt !== undefined ? input.lastCheckedAt : (existing?.lastCheckedAt ?? null),
    lastLoggedIn: input.lastLoggedIn !== undefined ? input.lastLoggedIn : (existing?.lastLoggedIn ?? false),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };

  if (idx >= 0) reg.accounts[idx] = record;
  else reg.accounts.push(record);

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

/** Remove an account from `accounts.json` (leaves Chrome profile dir on disk untouched). */
export function removeGeminiAccount(key: string): GeminiWebAccountRecord | null {
  const reg = loadGeminiAccountsRegistry();
  const match = findAccount(reg.accounts, key);
  if (!match) return null;
  reg.accounts = reg.accounts.filter((a) => a.profile.toLowerCase() !== match.profile.toLowerCase());
  if (reg.defaultProfile?.toLowerCase() === match.profile.toLowerCase()) {
    reg.defaultProfile = reg.accounts[0]?.profile ?? null;
  }
  saveGeminiAccountsRegistry(reg);
  return match;
}

/**
 * Resolve CDP port + optional profile record from explicit `port`, `account`/`profile`,
 * or the registry default. Fails closed with `ACCOUNT_NOT_FOUND` when a named
 * `account` does not match any registered or discovered profile.
 */
export function resolveGeminiAccountPort(opts: {
  port?: number;
  account?: string;
  profile?: string;
}):
  | { ok: true; port: number; profile: string | null; account: GeminiWebAccountRecord | null }
  | { ok: false; code: 'ACCOUNT_NOT_FOUND'; message: string } {
  if (typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0) {
    return { ok: true, port: Math.floor(opts.port), profile: opts.profile ?? null, account: null };
  }
  const key = (opts.account || opts.profile || '').trim();
  const { defaultProfile, accounts } = listGeminiAccounts();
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
