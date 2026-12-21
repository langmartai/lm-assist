/**
 * Lightweight per-account Colab SSH tunnel cache (`~/.lm-assist/gemini-web/colab-ssh.json`).
 *
 * Stores only public connection metadata (tunnel hostname, port, provider, local
 * private key *path*, endpoint, timestamp) — never private key contents or tokens.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getGeminiDataDir, sanitizeGeminiProfile } from '../utils/gemini-web-accounts';

export interface ColabSshEntry {
  profile: string;
  host: string;
  provider: 'cloudflared' | 'ngrok';
  sshPort: number | null;
  sshKeyPath: string | null;
  endpoint: string | null;
  updatedAt: string;
}

interface ColabSshStoreFile {
  version: 1;
  entries: Record<string, ColabSshEntry>;
}

export function getColabSshStoreFile(): string {
  return path.join(getGeminiDataDir(), 'colab-ssh.json');
}

function loadStore(): ColabSshStoreFile {
  try {
    const raw = JSON.parse(fs.readFileSync(getColabSshStoreFile(), 'utf-8')) as Partial<ColabSshStoreFile>;
    if (raw && typeof raw.entries === 'object' && raw.entries !== null) {
      return { version: 1, entries: raw.entries as Record<string, ColabSshEntry> };
    }
  } catch {
    /* absent or corrupt -> empty */
  }
  return { version: 1, entries: {} };
}

function saveStore(store: ColabSshStoreFile): void {
  const dir = getGeminiDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = getColabSshStoreFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

export function getColabSshEntry(profile: string): ColabSshEntry | null {
  const key = sanitizeGeminiProfile(profile).toLowerCase();
  const store = loadStore();
  return Object.hasOwn(store.entries, key) ? store.entries[key] : null;
}

export function listColabSshEntries(): Record<string, ColabSshEntry> {
  return loadStore().entries;
}

export function saveColabSshEntry(entry: Omit<ColabSshEntry, 'updatedAt'>): ColabSshEntry {
  const store = loadStore();
  const key = sanitizeGeminiProfile(entry.profile).toLowerCase();
  const saved: ColabSshEntry = { ...entry, updatedAt: new Date().toISOString() };
  store.entries[key] = saved;
  saveStore(store);
  return saved;
}

export function clearColabSshEntry(profile: string): boolean {
  const store = loadStore();
  const key = sanitizeGeminiProfile(profile).toLowerCase();
  if (!Object.hasOwn(store.entries, key)) return false;
  delete store.entries[key];
  saveStore(store);
  return true;
}
