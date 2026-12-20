/**
 * Read-only SQLite adapter for Antigravity session databases.
 *
 * Strategy:
 *   1. Prefer `better-sqlite3` when its native binding is compiled (production
 *      installs).
 *   2. Fall back to Node 22+'s built-in `node:sqlite` (`DatabaseSync`) when
 *      `better-sqlite3` has no compiled binary (e.g. dev checkouts or
 *      `--ignore-scripts` installs).
 *   3. Return null cleanly if neither driver is available so callers can
 *      degrade to `annotations/*.pbtxt` + `brain/<id>/.../transcript.jsonl`.
 *
 * Safety rules (live desktop DB may be open under WAL):
 *   - Open read-only against the real file (never `immutable=1`, never copy).
 *   - Execute one-shot `.all()` / `.get()` calls only — no open transactions.
 *   - Always close in `finally`.
 */

import * as fs from 'fs';
import type { AntigravitySqliteDriver } from './types';

export interface ReadonlySqliteDb {
  readonly driver: Exclude<AntigravitySqliteDriver, 'none'>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined;
  close(): void;
}

type SqliteDriverHandle =
  | { kind: 'better-sqlite3'; ctor: any }
  | { kind: 'node:sqlite'; ctor: any }
  | { kind: 'none' };

let cachedDriver: SqliteDriverHandle | null = null;

function resolveDriver(): SqliteDriverHandle {
  if (cachedDriver) return cachedDriver;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const BetterSqlite3 = require('better-sqlite3');
    // Force a quick in-memory check so a missing native .node binding fails here
    // rather than on every DB open call.
    const probe = new BetterSqlite3(':memory:', { readonly: false });
    probe.close();
    cachedDriver = { kind: 'better-sqlite3', ctor: BetterSqlite3 };
    return cachedDriver;
  } catch {
    // Fall through to node:sqlite
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodeSqlite = require('node:sqlite');
    if (nodeSqlite && typeof nodeSqlite.DatabaseSync === 'function') {
      cachedDriver = { kind: 'node:sqlite', ctor: nodeSqlite.DatabaseSync };
      return cachedDriver;
    }
  } catch {
    // Neither driver is available on this runtime.
  }
  cachedDriver = { kind: 'none' };
  return cachedDriver;
}

export function probeSqliteDriver(): AntigravitySqliteDriver {
  return resolveDriver().kind;
}

/**
 * Open an existing SQLite database read-only, or return null if the file is
 * missing, no driver is available, or opening fails.
 */
export function openReadonlySqlite(
  filePath: string,
): { db: ReadonlySqliteDb | null; driver: AntigravitySqliteDriver; error?: string } {
  const handle = resolveDriver();
  if (handle.kind === 'none') {
    return { db: null, driver: 'none', error: 'No SQLite driver available (better-sqlite3 / node:sqlite)' };
  }
  if (!fs.existsSync(filePath)) {
    return { db: null, driver: handle.kind };
  }
  try {
    if (handle.kind === 'better-sqlite3') {
      const raw = new handle.ctor(filePath, { readonly: true, fileMustExist: true });
      return {
        driver: 'better-sqlite3',
        db: {
          driver: 'better-sqlite3',
          all<T>(sql: string, ...params: unknown[]): T[] {
            return raw.prepare(sql).all(...params) as T[];
          },
          get<T>(sql: string, ...params: unknown[]): T | undefined {
            return raw.prepare(sql).get(...params) as T | undefined;
          },
          close() {
            raw.close();
          },
        },
      };
    }
    const raw = new handle.ctor(filePath, { readOnly: true });
    return {
      driver: 'node:sqlite',
      db: {
        driver: 'node:sqlite',
        all<T>(sql: string, ...params: unknown[]): T[] {
          return raw.prepare(sql).all(...params) as T[];
        },
        get<T>(sql: string, ...params: unknown[]): T | undefined {
          return raw.prepare(sql).get(...params) as T | undefined;
        },
        close() {
          raw.close();
        },
      },
    };
  } catch (e) {
    return {
      db: null,
      driver: handle.kind,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
