/**
 * Persistent multi-account registry for Gmail (`~/.lm-assist/gmail[-dev]/accounts.json`).
 *
 * Maps each isolated Chrome profile directory (`login-profile/<profile>`) to its
 * own dedicated CDP port (9224 for the legacy/primary profile, 9240+ for
 * additional accounts so they never collide with Gemini Web's 9225+ range).
 *
 * All Gmail accounts default to `enabled: false` (opt-in) so disabled accounts
 * are never probed, kept-alive, or watched in the background.
 *
 * Binding hygiene: whenever a live browser session reports a different signed-in
 * email than the cached record for that profile, stale `sendAs` / `defaultSendAs`
 * cache fields are automatically cleared so aliases never bleed across accounts.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_LOGIN_PORT,
  GM_DATA_DIR,
  readGmailConfig,
  writeGmailConfig,
  type SendAsIdentity,
} from './config';

/** Starting port for additional Gmail accounts (avoids 9222 WA, 9223 LI, 9225-9239 Gemini). */
export const EXTRA_GMAIL_CDP_PORT_START = 9240;

const IGNORED_PROFILE_DIRS = new Set(['crashpad', 'shadercache', 'grshadercache']);

export interface GmailAccountRecord {
  profile: string;
  port: number;
  email: string | null;
  label: string | null;
  profileDir: string;
  /** Whether this Gmail account is active (probed, kept alive, watched). Defaults to FALSE. */
  enabled: boolean;
  lastCheckedAt: string | null;
  lastLoggedIn: boolean;
  sendAs?: SendAsIdentity[];
  defaultSendAs?: string | null;
  sendAsCheckedAt?: number;
  createdAt: string;
}

export interface GmailAccountsRegistry {
  version: 1;
  defaultProfile: string | null;
  /** Profiles explicitly removed by the user (prevents disk auto-discovery from resurrecting them). */
  removedProfiles?: string[];
  accounts: GmailAccountRecord[];
}

export function getGmailDataDir(): string {
  const override = process.env.LM_ASSIST_GMAIL_DIR?.trim();
  return override || GM_DATA_DIR;
}

export function getGmailLoginProfilesRoot(): string {
  return path.join(getGmailDataDir(), 'login-profile');
}

export function getGmailAccountsFile(): string {
  return path.join(getGmailDataDir(), 'accounts.json');
}

/** Sanitize a Gmail profile name to a safe filesystem segment matching `login.ts`. */
export function sanitizeGmailProfile(profile = 'gmail'): string {
  return String(profile || 'gmail').trim().replace(/[^\w.-]+/g, '_') || 'gmail';
}

export function gmailProfileDirPath(profile = 'gmail'): string {
  return path.join(getGmailLoginProfilesRoot(), sanitizeGmailProfile(profile));
}

function emptyRegistry(): GmailAccountsRegistry {
  return { version: 1, defaultProfile: null, removedProfiles: [], accounts: [] };
}

export function loadGmailAccountsRegistry(): GmailAccountsRegistry {
  const file = getGmailAccountsFile();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<GmailAccountsRegistry>;
    const accounts: GmailAccountRecord[] = Array.isArray(raw.accounts)
      ? raw.accounts
          .filter((a) => a && typeof a.profile === 'string' && typeof a.port === 'number' && a.port > 0)
          .map((a) => {
            const profile = sanitizeGmailProfile(a.profile);
            return {
              profile,
              port: Math.floor(a.port),
              email: typeof a.email === 'string' && a.email.trim() ? a.email.trim() : null,
              label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : null,
              profileDir:
                typeof a.profileDir === 'string' && a.profileDir.trim()
                  ? a.profileDir
                  : gmailProfileDirPath(profile),
              // Gmail accounts default to OFF unless explicitly enabled.
              enabled: a.enabled === true,
              lastCheckedAt: typeof a.lastCheckedAt === 'string' ? a.lastCheckedAt : null,
              lastLoggedIn: Boolean(a.lastLoggedIn),
              ...(Array.isArray(a.sendAs) ? { sendAs: a.sendAs } : {}),
              ...(a.defaultSendAs !== undefined ? { defaultSendAs: a.defaultSendAs } : {}),
              ...(typeof a.sendAsCheckedAt === 'number' ? { sendAsCheckedAt: a.sendAsCheckedAt } : {}),
              createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
            };
          })
      : [];
    const defaultProfile =
      typeof raw.defaultProfile === 'string' && raw.defaultProfile.trim()
        ? sanitizeGmailProfile(raw.defaultProfile)
        : null;
    const removedProfiles = Array.isArray(raw.removedProfiles)
      ? Array.from(
          new Set(
            raw.removedProfiles
              .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()))
              .map((p) => sanitizeGmailProfile(p).toLowerCase()),
          ),
        )
      : [];
    return { version: 1, defaultProfile, removedProfiles, accounts };
  } catch {
    return emptyRegistry();
  }
}

export function saveGmailAccountsRegistry(registry: GmailAccountsRegistry): void {
  const dir = getGmailDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = getGmailAccountsFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

/**
 * Allocate a CDP port for a Gmail profile:
 * - Legacy/primary profile (`gmail`) prefers `DEFAULT_LOGIN_PORT` (9224) if free.
 * - Additional accounts allocate from `EXTRA_GMAIL_CDP_PORT_START` (9240+) so they
 *   never collide with Gemini Web's 9225+ range.
 */
export function allocateGmailPort(
  accounts: ReadonlyArray<Pick<GmailAccountRecord, 'port'>>,
  profile?: string,
): number {
  const used = new Set(accounts.map((a) => a.port));
  const norm = sanitizeGmailProfile(profile || 'gmail').toLowerCase();
  if ((norm === 'gmail' || norm === 'default') && !used.has(DEFAULT_LOGIN_PORT)) {
    return DEFAULT_LOGIN_PORT;
  }
  if (!used.has(DEFAULT_LOGIN_PORT) && accounts.length === 0) {
    return DEFAULT_LOGIN_PORT;
  }
  let port = EXTRA_GMAIL_CDP_PORT_START;
  while (used.has(port)) port += 1;
  return port;
}

/**
 * List registered Gmail accounts merged with any profile directories already present
 * under `~/.lm-assist/gmail[-dev]/login-profile/` (excluding removedProfiles and
 * Chrome Crashpad dirs). All discovered/unregistered profiles default to `enabled: false`.
 */
export function listGmailAccounts(): {
  defaultProfile: string | null;
  accounts: Array<GmailAccountRecord & { isDefault: boolean; existsOnDisk: boolean }>;
} {
  const reg = loadGmailAccountsRegistry();
  const byProfile = new Map<string, GmailAccountRecord>();
  for (const acc of reg.accounts) byProfile.set(acc.profile.toLowerCase(), acc);
  const removedSet = new Set((reg.removedProfiles || []).map((p) => p.toLowerCase()));

  const legacyCfg = readGmailConfig();
  const root = getGmailLoginProfilesRoot();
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
      const profile = sanitizeGmailProfile(ent.name);
      const lc = profile.toLowerCase();
      if (byProfile.has(lc) || removedSet.has(lc)) continue;
      const all = Array.from(byProfile.values());
      const isLegacyPrimary = lc === 'gmail' || lc === (legacyCfg.profile || 'gmail').toLowerCase();
      byProfile.set(lc, {
        profile,
        port: allocateGmailPort(all, profile),
        email: isLegacyPrimary && legacyCfg.selfEmail ? legacyCfg.selfEmail : null,
        label: null,
        profileDir: path.join(root, ent.name),
        enabled: false,
        lastCheckedAt: null,
        lastLoggedIn: false,
        ...(isLegacyPrimary && Array.isArray(legacyCfg.sendAs) ? { sendAs: legacyCfg.sendAs } : {}),
        ...(isLegacyPrimary && legacyCfg.defaultSendAs !== undefined ? { defaultSendAs: legacyCfg.defaultSendAs } : {}),
        ...(isLegacyPrimary && typeof legacyCfg.sendAsCheckedAt === 'number'
          ? { sendAsCheckedAt: legacyCfg.sendAsCheckedAt }
          : {}),
        createdAt: new Date().toISOString(),
      });
    }
  }

  const accounts = Array.from(byProfile.values()).sort(
    (a, b) => a.port - b.port || a.profile.localeCompare(b.profile),
  );
  const defaultProfile =
    reg.defaultProfile && accounts.some((a) => a.profile.toLowerCase() === reg.defaultProfile!.toLowerCase())
      ? reg.defaultProfile
      : (accounts.find((a) => a.enabled)?.profile ?? accounts[0]?.profile ?? null);

  return {
    defaultProfile,
    accounts: accounts.map((a) => ({
      ...a,
      enabled: a.enabled === true,
      isDefault: defaultProfile !== null && a.profile.toLowerCase() === defaultProfile.toLowerCase(),
      existsOnDisk: fs.existsSync(a.profileDir),
    })),
  };
}

function findAccount(
  accounts: ReadonlyArray<GmailAccountRecord>,
  key: string,
): GmailAccountRecord | null {
  const raw = key.trim().toLowerCase();
  if (!raw) return null;
  const sanitized = sanitizeGmailProfile(key).toLowerCase();
  return (
    accounts.find((a) => a.email && a.email.toLowerCase() === raw) ||
    accounts.find((a) => a.profile.toLowerCase() === raw || a.profile.toLowerCase() === sanitized) ||
    accounts.find((a) => a.label && a.label.toLowerCase() === raw) ||
    null
  );
}

/**
 * Insert or update a Gmail account record in `accounts.json`.
 * - Defaults `enabled` to `false` for newly created accounts unless explicitly passed.
 * - Clears stale `sendAs` / `defaultSendAs` / `sendAsCheckedAt` whenever the bound
 *   `email` changes so another account's aliases never bleed over.
 */
export function upsertGmailAccount(input: {
  profile: string;
  port?: number;
  email?: string | null;
  label?: string | null;
  enabled?: boolean;
  lastLoggedIn?: boolean;
  lastCheckedAt?: string | null;
  sendAs?: SendAsIdentity[];
  defaultSendAs?: string | null;
  sendAsCheckedAt?: number;
  makeDefault?: boolean;
}): GmailAccountRecord {
  const reg = loadGmailAccountsRegistry();
  const profile = sanitizeGmailProfile(input.profile);
  const idx = reg.accounts.findIndex((a) => a.profile.toLowerCase() === profile.toLowerCase());
  const existing = idx >= 0 ? reg.accounts[idx] : null;
  const explicitPort =
    typeof input.port === 'number' && Number.isFinite(input.port) && input.port > 0
      ? Math.floor(input.port)
      : undefined;
  const port = explicitPort ?? existing?.port ?? allocateGmailPort(reg.accounts, profile);

  const nextEmail =
    input.email !== undefined ? (input.email ? input.email.trim() : null) : (existing?.email ?? null);
  const emailChanged =
    Boolean(nextEmail && existing?.email && nextEmail.toLowerCase() !== existing.email.toLowerCase());

  const record: GmailAccountRecord = {
    profile,
    port,
    email: nextEmail,
    label: input.label !== undefined ? (input.label ? input.label.trim() : null) : (existing?.label ?? null),
    profileDir: existing?.profileDir ?? gmailProfileDirPath(profile),
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? false),
    lastCheckedAt: input.lastCheckedAt !== undefined ? input.lastCheckedAt : (existing?.lastCheckedAt ?? null),
    lastLoggedIn: input.lastLoggedIn !== undefined ? input.lastLoggedIn : (existing?.lastLoggedIn ?? false),
    ...(!emailChanged
      ? {
          ...(input.sendAs !== undefined
            ? { sendAs: input.sendAs }
            : existing?.sendAs !== undefined
              ? { sendAs: existing.sendAs }
              : {}),
          ...(input.defaultSendAs !== undefined
            ? { defaultSendAs: input.defaultSendAs }
            : existing?.defaultSendAs !== undefined
              ? { defaultSendAs: existing.defaultSendAs }
              : {}),
          ...(input.sendAsCheckedAt !== undefined
            ? { sendAsCheckedAt: input.sendAsCheckedAt }
            : existing?.sendAsCheckedAt !== undefined
              ? { sendAsCheckedAt: existing.sendAsCheckedAt }
              : {}),
        }
      : {
          ...(input.sendAs !== undefined ? { sendAs: input.sendAs } : {}),
          ...(input.defaultSendAs !== undefined ? { defaultSendAs: input.defaultSendAs } : {}),
          ...(input.sendAsCheckedAt !== undefined ? { sendAsCheckedAt: input.sendAsCheckedAt } : {}),
        }),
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
  saveGmailAccountsRegistry(reg);

  // Keep legacy gmail.json in sync for the default account, invalidating stale sendAs on email change.
  if (reg.defaultProfile?.toLowerCase() === record.profile.toLowerCase() && nextEmail) {
    const legacy = readGmailConfig();
    const legacyChanged =
      Boolean(legacy.selfEmail && legacy.selfEmail.toLowerCase() !== nextEmail.toLowerCase());
    if (legacyChanged) {
      writeGmailConfig({
        profile: record.profile,
        selfEmail: nextEmail,
        sendAs: undefined,
        defaultSendAs: null,
        sendAsCheckedAt: undefined,
      });
    }
  }

  return record;
}

/** Update bound email & login state for the Gmail account owning `port` (invalidating stale sendAs if email changed). */
export function recordGmailAccountStatusByPort(
  port: number,
  status: { loggedIn: boolean; email?: string | null; sendAs?: SendAsIdentity[]; defaultSendAs?: string | null; sendAsCheckedAt?: number },
): GmailAccountRecord | null {
  const merged = listGmailAccounts().accounts;
  const match = merged.find((a) => a.port === port);
  if (!match) return null;
  return upsertGmailAccount({
    profile: match.profile,
    port: match.port,
    email: status.email !== undefined ? status.email : match.email,
    lastLoggedIn: status.loggedIn,
    lastCheckedAt: new Date().toISOString(),
    ...(status.sendAs !== undefined ? { sendAs: status.sendAs } : {}),
    ...(status.defaultSendAs !== undefined ? { defaultSendAs: status.defaultSendAs } : {}),
    ...(status.sendAsCheckedAt !== undefined ? { sendAsCheckedAt: status.sendAsCheckedAt } : {}),
  });
}

/** Enable or disable a Gmail account. Disabled accounts are skipped by probing, keep-alive, and arrival watch. */
export function setGmailAccountEnabled(key: string, enabled: boolean): GmailAccountRecord | null {
  const merged = listGmailAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) return null;
  return upsertGmailAccount({
    profile: match.profile,
    port: match.port,
    email: match.email,
    label: match.label,
    enabled: Boolean(enabled),
    lastLoggedIn: match.lastLoggedIn,
    lastCheckedAt: match.lastCheckedAt,
  });
}

/** Set the default Gmail account by profile name, email, or label. */
export function setDefaultGmailAccount(key: string): GmailAccountRecord | null {
  const merged = listGmailAccounts().accounts;
  const match = findAccount(merged, key);
  if (!match) return null;
  return upsertGmailAccount({
    profile: match.profile,
    port: match.port,
    email: match.email,
    label: match.label,
    enabled: match.enabled,
    lastLoggedIn: match.lastLoggedIn,
    lastCheckedAt: match.lastCheckedAt,
    makeDefault: true,
  });
}

function isPathInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Remove a Gmail account from `accounts.json`.
 * Records the profile in `removedProfiles` when its profile directory remains on disk,
 * or deletes the profile directory when `deleteProfileDir` is true.
 */
export function removeGmailAccount(
  key: string,
  opts: { deleteProfileDir?: boolean } = {},
): (GmailAccountRecord & { profileDirDeleted?: boolean }) | null {
  const reg = loadGmailAccountsRegistry();
  const merged = listGmailAccounts().accounts;
  const match = findAccount(reg.accounts, key) || findAccount(merged, key);
  if (!match) return null;

  const lc = match.profile.toLowerCase();
  reg.accounts = reg.accounts.filter((a) => a.profile.toLowerCase() !== lc);
  if (reg.defaultProfile?.toLowerCase() === lc) {
    reg.defaultProfile = reg.accounts.find((a) => a.enabled)?.profile ?? reg.accounts[0]?.profile ?? null;
  }

  let profileDirDeleted = false;
  if (opts.deleteProfileDir && match.profileDir && isPathInsideRoot(match.profileDir, getGmailLoginProfilesRoot())) {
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

  saveGmailAccountsRegistry(reg);
  return { ...match, profileDirDeleted };
}

/**
 * Resolve a Gmail account + CDP port from explicit `port`, `account`/`profile`, or
 * the registry default. Fails closed with `ACCOUNT_NOT_FOUND` when a named account
 * does not match any registered or discovered profile.
 */
export function resolveGmailAccount(opts: {
  port?: number;
  account?: string;
  profile?: string;
} = {}):
  | { ok: true; port: number; profile: string; enabled: boolean; account: GmailAccountRecord | null }
  | { ok: false; code: 'ACCOUNT_NOT_FOUND'; message: string } {
  const { defaultProfile, accounts } = listGmailAccounts();
  if (typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0) {
    const port = Math.floor(opts.port);
    const byPort = accounts.find((a) => a.port === port) ?? null;
    return {
      ok: true,
      port,
      profile: byPort?.profile ?? sanitizeGmailProfile(opts.profile || 'gmail'),
      enabled: byPort ? byPort.enabled : false,
      account: byPort,
    };
  }
  const key = (opts.account || opts.profile || '').trim();
  if (key) {
    const match = findAccount(accounts, key);
    if (!match) {
      return {
        ok: false,
        code: 'ACCOUNT_NOT_FOUND',
        message: `Unknown Gmail account/profile "${key}". Register it with /gmail/login first or check GET /gmail/accounts.`,
      };
    }
    return {
      ok: true,
      port: match.port,
      profile: match.profile,
      enabled: match.enabled,
      account: match,
    };
  }
  const def = defaultProfile
    ? accounts.find((a) => a.profile.toLowerCase() === defaultProfile.toLowerCase()) ?? null
    : null;
  return {
    ok: true,
    port: def?.port ?? DEFAULT_LOGIN_PORT,
    profile: def?.profile ?? 'gmail',
    enabled: def ? def.enabled : false,
    account: def,
  };
}
