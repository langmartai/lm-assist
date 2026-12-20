/**
 * Local Antigravity desktop (and CLI) session reader.
 *
 * Reads Antigravity's local session storage on disk:
 *   - `<root>/conversation_summaries.db` (SQLite, read-only): summary rows +
 *     optional `conversations_fts` fallback for legacy `.pb` conversations.
 *   - `<root>/annotations/<uuid>.pbtxt`: title, last_user_view_time, plan_execute.
 *   - `<root>/conversations/<uuid>.db|.pb`: presence/format detection.
 *   - `<root>/brain/<uuid>/.system_generated/logs/transcript.jsonl` (and
 *     `transcript_full.jsonl` when `full: true`): structured step log.
 *   - `<root>/brain/<uuid>/*`: top-level artifacts.
 *
 * Kept strictly separate from Claude Code session code. Never reads credential
 * or account files (`oauth_creds.json`, `google_accounts.json`, `user_settings.pb`,
 * or `raw_summary` blobs).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { repoOf } from '../utils/repo-id';
import { openReadonlySqlite, probeSqliteDriver } from './sqlite-reader';
import {
  AntigravityError,
  type AntigravityAnnotation,
  type AntigravityAppFilter,
  type AntigravityAppId,
  type AntigravityArtifact,
  type AntigravityConversationTurn,
  type AntigravityDetailOptions,
  type AntigravityListOptions,
  type AntigravityListResult,
  type AntigravityScope,
  type AntigravitySearchHit,
  type AntigravitySearchOptions,
  type AntigravitySearchResult,
  type AntigravitySection,
  type AntigravitySessionDetail,
  type AntigravitySessionSummary,
  type AntigravitySqliteDriver,
  type AntigravityStepEntry,
  type AntigravityStorageFormat,
  type AntigravitySubagentSummary,
  type AntigravityTokenUsage,
  type AntigravityToolCallSummary,
  type AntigravityTranscriptSource,
} from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SCOPE_MS: Record<AntigravityScope, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  'all': Infinity,
};

const VALID_SECTIONS = new Set<AntigravitySection>([
  'summary', 'conversation', 'steps', 'artifacts', 'subagents', 'all',
]);

const ARTIFACT_SKIP_DIRS = new Set([
  '.system_generated',
  '.user_uploaded',
  'scratch',
  'browser_sandbox',
  'browser_evidence',
]);

const SQL_SUMMARIES = `
  SELECT
    conversation_id,
    title,
    preview,
    step_count,
    CAST(last_modified_time AS TEXT) AS last_modified_time,
    workspace_uris,
    status,
    source,
    project_id,
    agent_name,
    parent_conversation_id,
    nesting_depth,
    killed,
    CAST(last_user_input_time AS TEXT) AS last_user_input_time,
    last_user_input_step_index,
    app_data_dir
  FROM conversation_summaries
`;

const SQL_FTS_CHUNKS = `
  SELECT
    chunk_index,
    chunk_first_step,
    chunk_last_step,
    user_body,
    agent_body
  FROM conversations_fts
  WHERE conversation_id = ? AND chunk_index >= 0
  ORDER BY chunk_index ASC
`;

interface RawSummaryRow {
  conversation_id: string;
  title?: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string;
  workspace_uris?: string;
  status?: string;
  source?: string;
  project_id?: string;
  agent_name?: string;
  parent_conversation_id?: string;
  nesting_depth?: number;
  killed?: number | boolean;
  last_user_input_time?: string;
  last_user_input_step_index?: number;
  app_data_dir?: string;
}

interface RawFtsRow {
  chunk_index: number;
  chunk_first_step: number;
  chunk_last_step: number;
  user_body?: string;
  agent_body?: string;
}

interface RawTranscriptLine {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: Array<{ name?: string; args?: unknown }>;
  truncated_fields?: string[];
  thinking?: string;
  exit_code?: number;
  error?: string;
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

export function isValidConversationId(id: string): boolean {
  return typeof id === 'string' && UUID_RE.test(id.trim());
}

/** Resolve default Antigravity desktop and CLI data directories. */
export function resolveAntigravityRoots(
  override?: Partial<Record<AntigravityAppId, string>>,
): Record<AntigravityAppId, string | undefined> {
  if (override) {
    return {
      antigravity: override.antigravity,
      'antigravity-cli': override['antigravity-cli'],
    };
  }
  const envDesktop = (process.env.LM_ASSIST_ANTIGRAVITY_DIR || '').trim();
  const envCli = (process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR || '').trim();
  if (envDesktop || envCli) {
    return {
      antigravity: envDesktop || undefined,
      'antigravity-cli': envCli || undefined,
    };
  }
  const home = os.homedir();
  return {
    antigravity: path.join(home, '.gemini', 'antigravity'),
    'antigravity-cli': path.join(home, '.gemini', 'antigravity-cli'),
  };
}

/**
 * Parse Antigravity SQLite timestamps such as:
 *   "2026-12-20 22:42:57.278988+00:00"
 *   "2026-12-20 15:30:58.3889333+00:00"
 *   "0001-01-01 00:00:00+00:00" (sentinel -> null)
 */
export function parseAntigravityTime(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  // Convert "YYYY-MM-DD HH:MM:SS..." to ISO "YYYY-MM-DDTHH:MM:SS..."
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) {
    s = s.replace(' ', 'T');
  }
  // Truncate sub-millisecond fractional digits (Go writes 6-7 digits).
  s = s.replace(/(\.\d{3})\d+/, '$1');
  // Normalize trailing "+00:00" / "-05:00" (already valid ISO) or bare " UTC".
  s = s.replace(/\s+UTC$/i, 'Z');
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < 2000) return null;
  return ms;
}

function toIso(ms: number | null): string | null {
  return ms !== null && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Unescape a protobuf text-format quoted string literal. */
function unescapePbString(raw: string): string {
  return raw.replace(/\\(["\\nrt])/g, (_m, ch: string) => {
    switch (ch) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      default: return ch;
    }
  });
}

/** Parse `<root>/annotations/<uuid>.pbtxt` contents. */
export function parseAnnotationPbtxt(text: string): AntigravityAnnotation {
  if (!text || typeof text !== 'string') return {};
  const out: AntigravityAnnotation = {};
  const titleMatch = text.match(/\btitle:\s*"((?:\\.|[^"\\])*)"/);
  if (titleMatch) out.title = unescapePbString(titleMatch[1]);
  const viewMatch = text.match(/\blast_user_view_time:\s*\{([^}]*)\}/);
  if (viewMatch) {
    const secMatch = viewMatch[1].match(/\bseconds:\s*(\d+)/);
    const nanosMatch = viewMatch[1].match(/\bnanos:\s*(\d+)/);
    if (secMatch) {
      const sec = Number(secMatch[1]);
      const nanos = nanosMatch ? Number(nanosMatch[1]) : 0;
      const ms = sec * 1000 + Math.floor(nanos / 1_000_000);
      if (Number.isFinite(ms) && new Date(ms).getUTCFullYear() >= 2000) {
        out.lastUserViewMs = ms;
        out.lastUserViewAt = new Date(ms).toISOString();
      }
    }
  }
  const planMatch = text.match(/\bplan_execute:\s*(true|false)\b/);
  if (planMatch) out.planExecute = planMatch[1] === 'true';
  return out;
}

/** Decode a single `file://` workspace URI into a local path string. */
function decodeWorkspaceUri(uri: string): string | null {
  if (!uri || typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  let rest = trimmed.replace(/^file:\/\//i, '');
  // Strip optional empty/localhost host segment (file:///path or file://localhost/path).
  if (rest.startsWith('localhost/')) rest = rest.slice('localhost'.length);
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // Keep partially decoded string if percent-encoding is malformed.
  }
  // Windows URI form: "/c:/home/repo" -> "c:/home/repo".
  if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);
  return rest || null;
}

/** Parse JSON array column `workspace_uris` into decoded local paths. */
export function parseWorkspaceUris(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      const decoded = decodeWorkspaceUri(String(item || ''));
      if (decoded) out.push(decoded);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Extract the real user prompt from Antigravity's `USER_INPUT` content block,
 * stripping `<ADDITIONAL_METADATA>` and `<USER_SETTINGS_CHANGE>` envelopes.
 */
export function extractUserPrompt(content: string | undefined): string {
  if (!content || typeof content !== 'string') return '';
  const m = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (m) return m[1].trim();
  return content
    .replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/i, '')
    .trim();
}

function clipText(text: string | undefined, maxChars: number): { text: string; clipped: boolean } {
  if (!text) return { text: '', clipped: false };
  if (text.length <= maxChars) return { text, clipped: false };
  return { text: text.slice(0, maxChars) + `\n…[truncated, ${text.length - maxChars} more chars]`, clipped: true };
}

function summarizeToolCalls(
  raw: RawTranscriptLine['tool_calls'],
  maxChars: number,
): AntigravityToolCallSummary[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const argCap = Math.min(maxChars, 500);
  return raw.map((tc) => {
    const name = typeof tc?.name === 'string' ? tc.name : 'unknown';
    let argsPreview: string | undefined;
    if (tc?.args !== undefined && tc?.args !== null) {
      try {
        const s = typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args);
        argsPreview = s.length > argCap ? s.slice(0, argCap) + '…' : s;
      } catch {
        argsPreview = String(tc.args).slice(0, argCap);
      }
    }
    return argsPreview ? { name, argsPreview } : { name };
  });
}

function normalizeScope(raw: unknown): AntigravityScope {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return s in SCOPE_MS ? (s as AntigravityScope) : '30d';
}

function normalizeAppFilter(raw: unknown): AntigravityAppFilter {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'cli' || s === 'all' || s === 'desktop') return s;
  return 'desktop';
}

function normalizeSection(raw: unknown): AntigravitySection {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return VALID_SECTIONS.has(s as AntigravitySection) ? (s as AntigravitySection) : 'summary';
}

function normalizeAppId(raw: string | undefined, fallback: AntigravityAppId): AntigravityAppId {
  return raw === 'antigravity-cli' ? 'antigravity-cli' : raw === 'antigravity' ? 'antigravity' : fallback;
}

function clampInt(raw: unknown, def: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

// ─── Filesystem inspection helpers ───────────────────────────────────────────

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function safeLstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function readAnnotation(appDir: string, id: string): { ann: AntigravityAnnotation; exists: boolean } {
  const file = path.join(appDir, 'annotations', `${id}.pbtxt`);
  if (!isInsideDir(appDir, file)) return { ann: {}, exists: false };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ann: parseAnnotationPbtxt(raw), exists: true };
  } catch {
    return { ann: {}, exists: false };
  }
}

function isPrimaryArtifactName(name: string): boolean {
  if (!name || name.startsWith('.')) return false;
  if (ARTIFACT_SKIP_DIRS.has(name)) return false;
  if (/\.metadata\.json$/i.test(name)) return false;
  if (/\.resolved(?:\.\d+)?$/i.test(name)) return false;
  return true;
}

function listArtifactsInDir(appDir: string, id: string): AntigravityArtifact[] {
  const brainDir = path.join(appDir, 'brain', id);
  if (!isInsideDir(appDir, brainDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: AntigravityArtifact[] = [];
  for (const ent of entries) {
    if (!isPrimaryArtifactName(ent.name)) continue;
    const full = path.join(brainDir, ent.name);
    if (!isInsideDir(brainDir, full)) continue;
    const lst = safeLstat(full);
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue;
    out.push({
      name: ent.name,
      path: full,
      size: lst.size,
      modifiedAt: new Date(lst.mtimeMs).toISOString(),
      ext: path.extname(ent.name).toLowerCase(),
    });
  }
  return out.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
}

function transcriptPaths(appDir: string, id: string): { compact: string; full: string } {
  const logsDir = path.join(appDir, 'brain', id, '.system_generated', 'logs');
  return {
    compact: path.join(logsDir, 'transcript.jsonl'),
    full: path.join(logsDir, 'transcript_full.jsonl'),
  };
}

function detectStorage(appDir: string, id: string): {
  format: AntigravityStorageFormat;
  hasTranscript: boolean;
  hasFullTranscript: boolean;
  hasAnnotation: boolean;
  artifactCount: number;
  fallbackMtimeMs: number | null;
} {
  const dbStat = safeStat(path.join(appDir, 'conversations', `${id}.db`));
  const pbStat = safeStat(path.join(appDir, 'conversations', `${id}.pb`));
  const tPaths = transcriptPaths(appDir, id);
  const trStat = safeStat(tPaths.compact);
  const tfStat = safeStat(tPaths.full);
  const annStat = safeStat(path.join(appDir, 'annotations', `${id}.pbtxt`));
  const artifacts = listArtifactsInDir(appDir, id);

  let format: AntigravityStorageFormat = 'metadata-only';
  if (dbStat?.isFile()) format = 'db';
  else if (pbStat?.isFile()) format = 'pb';
  else if (trStat?.isFile() || tfStat?.isFile()) format = 'transcript-only';

  const mtimes = [dbStat?.mtimeMs, pbStat?.mtimeMs, trStat?.mtimeMs, tfStat?.mtimeMs, annStat?.mtimeMs]
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const fallbackMtimeMs = mtimes.length > 0 ? Math.max(...mtimes) : null;

  return {
    format,
    hasTranscript: !!trStat?.isFile(),
    hasFullTranscript: !!tfStat?.isFile(),
    hasAnnotation: !!annStat?.isFile(),
    artifactCount: artifacts.length,
    fallbackMtimeMs,
  };
}

function resolveRepoMeta(workspaces: string[]): { project: string | null; repo: string | null } {
  if (workspaces.length === 0) return { project: null, repo: null };
  const rid = repoOf(workspaces[0]);
  return {
    project: rid?.project ?? null,
    repo: rid?.repo ?? null,
  };
}

function sessionHasFiles(appDir: string, id: string): boolean {
  return !!(
    safeStat(path.join(appDir, 'conversations', `${id}.db`)) ||
    safeStat(path.join(appDir, 'conversations', `${id}.pb`)) ||
    safeStat(path.join(appDir, 'brain', id)) ||
    safeStat(path.join(appDir, 'annotations', `${id}.pbtxt`))
  );
}

// ─── Inventory loading (SQLite + filesystem fallback/merge) ─────────────────

interface CollectedInventory {
  sessions: AntigravitySessionSummary[];
  sqliteDriver: AntigravitySqliteDriver;
  roots: Array<{ app: AntigravityAppId; dir: string; exists: boolean }>;
  warnings: string[];
  appDirs: Record<AntigravityAppId, string | undefined>;
}

function buildSummaryFromRow(
  row: RawSummaryRow,
  fallbackApp: AntigravityAppId,
  appDirs: Record<AntigravityAppId, string | undefined>,
): AntigravitySessionSummary {
  const id = String(row.conversation_id).trim();
  const app = normalizeAppId(row.app_data_dir, fallbackApp);
  const resolvedDir =
    appDirs[app] ??
    appDirs[fallbackApp] ??
    appDirs.antigravity ??
    appDirs['antigravity-cli'] ??
    '';

  const { ann } = resolvedDir ? readAnnotation(resolvedDir, id) : { ann: {} as AntigravityAnnotation };
  const storage = resolvedDir
    ? detectStorage(resolvedDir, id)
    : {
        format: 'metadata-only' as AntigravityStorageFormat,
        hasTranscript: false,
        hasFullTranscript: false,
        hasAnnotation: false,
        artifactCount: 0,
        fallbackMtimeMs: null,
      };

  const workspaces = parseWorkspaceUris(row.workspace_uris);
  const { project, repo } = resolveRepoMeta(workspaces);
  const modifiedMs = parseAntigravityTime(row.last_modified_time) ?? storage.fallbackMtimeMs;
  const lastUserInputMs = parseAntigravityTime(row.last_user_input_time);
  const title = (row.title || '').trim() || (ann.title || '').trim() || (row.preview || '').trim();
  const preview = (row.preview || '').trim();
  const parentId = (row.parent_conversation_id || '').trim() || null;

  return {
    id,
    title,
    preview,
    app,
    status: (row.status || '').trim() || 'UNKNOWN',
    source: (row.source || '').trim(),
    projectId: (row.project_id || '').trim(),
    stepCount: Number.isFinite(Number(row.step_count)) ? Number(row.step_count) : 0,
    lastModifiedMs: modifiedMs,
    lastModifiedAt: toIso(modifiedMs),
    lastUserInputAt: toIso(lastUserInputMs),
    lastUserInputStepIndex:
      typeof row.last_user_input_step_index === 'number' && row.last_user_input_step_index >= 0
        ? row.last_user_input_step_index
        : null,
    lastUserViewAt: ann.lastUserViewAt ?? null,
    workspaces,
    project,
    repo,
    parentConversationId: parentId,
    nestingDepth: Number.isFinite(Number(row.nesting_depth)) ? Number(row.nesting_depth) : 0,
    agentName: (row.agent_name || '').trim() || null,
    killed: row.killed === 1 || row.killed === true,
    planExecute: ann.planExecute ?? false,
    childCount: 0,
    storage: {
      format: storage.format,
      appDir: resolvedDir,
      hasTranscript: storage.hasTranscript,
      hasFullTranscript: storage.hasFullTranscript,
      hasAnnotation: storage.hasAnnotation,
      artifactCount: storage.artifactCount,
    },
  };
}

function buildSummaryFromDisk(app: AntigravityAppId, appDir: string, id: string): AntigravitySessionSummary {
  const { ann } = readAnnotation(appDir, id);
  const storage = detectStorage(appDir, id);
  const modifiedMs = storage.fallbackMtimeMs ?? ann.lastUserViewMs ?? null;
  return {
    id,
    title: (ann.title || '').trim(),
    preview: '',
    app,
    status: 'LOCAL_FILE',
    source: '',
    projectId: '',
    stepCount: 0,
    lastModifiedMs: modifiedMs,
    lastModifiedAt: toIso(modifiedMs),
    lastUserInputAt: null,
    lastUserInputStepIndex: null,
    lastUserViewAt: ann.lastUserViewAt ?? null,
    workspaces: [],
    project: null,
    repo: null,
    parentConversationId: null,
    nestingDepth: 0,
    agentName: null,
    killed: false,
    planExecute: ann.planExecute ?? false,
    childCount: 0,
    storage: {
      format: storage.format,
      appDir,
      hasTranscript: storage.hasTranscript,
      hasFullTranscript: storage.hasFullTranscript,
      hasAnnotation: storage.hasAnnotation,
      artifactCount: storage.artifactCount,
    },
  };
}

function preferCandidate(existing: AntigravitySessionSummary, candidate: AntigravitySessionSummary): AntigravitySessionSummary {
  const eMod = existing.lastModifiedMs ?? 0;
  const cMod = candidate.lastModifiedMs ?? 0;
  if (cMod !== eMod) return cMod > eMod ? candidate : existing;
  if (candidate.stepCount !== existing.stepCount) return candidate.stepCount > existing.stepCount ? candidate : existing;
  const eHas = existing.storage.appDir ? sessionHasFiles(existing.storage.appDir, existing.id) : false;
  const cHas = candidate.storage.appDir ? sessionHasFiles(candidate.storage.appDir, candidate.id) : false;
  if (cHas && !eHas) return candidate;
  if (candidate.title && !existing.title) return candidate;
  return existing;
}

function collectDiskIds(appDir: string): Set<string> {
  const ids = new Set<string>();
  const scan = (subdir: string, stripExt?: RegExp) => {
    const dir = path.join(appDir, subdir);
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const candidate = stripExt ? name.replace(stripExt, '') : name;
      if (isValidConversationId(candidate)) ids.add(candidate.toLowerCase());
    }
  };
  scan('conversations', /\.(db|pb)$/i);
  scan('brain');
  scan('annotations', /\.pbtxt$/i);
  return ids;
}

function collectInventory(opts: {
  dataDirs?: Partial<Record<AntigravityAppId, string>>;
  disableSqlite?: boolean;
}): CollectedInventory {
  const appDirs = resolveAntigravityRoots(opts.dataDirs);
  const warnings: string[] = [];
  const roots: Array<{ app: AntigravityAppId; dir: string; exists: boolean }> = [];
  const byId = new Map<string, AntigravitySessionSummary>();
  let driver: AntigravitySqliteDriver = opts.disableSqlite ? 'none' : probeSqliteDriver();

  if (opts.disableSqlite) {
    warnings.push('SQLite reader disabled; using filesystem fallback (annotations + brain transcripts).');
  } else if (driver === 'none') {
    warnings.push('No SQLite driver available; using filesystem fallback (annotations + brain transcripts).');
  }

  for (const app of ['antigravity', 'antigravity-cli'] as AntigravityAppId[]) {
    const dir = appDirs[app];
    if (!dir) continue;
    const exists = fs.existsSync(dir);
    roots.push({ app, dir, exists });
    if (!exists) continue;

    // 1. Read summary DB when available.
    if (!opts.disableSqlite && driver !== 'none') {
      const dbPath = path.join(dir, 'conversation_summaries.db');
      const opened = openReadonlySqlite(dbPath);
      if (opened.driver !== 'none') driver = opened.driver;
      if (opened.error) {
        warnings.push(`${app}: summary DB unavailable (${opened.error}); using filesystem scan.`);
      }
      if (opened.db) {
        try {
          const rows = opened.db.all<RawSummaryRow>(SQL_SUMMARIES);
          for (const row of rows) {
            if (!isValidConversationId(row.conversation_id)) continue;
            const key = row.conversation_id.toLowerCase();
            const summary = buildSummaryFromRow(row, app, appDirs);
            const prev = byId.get(key);
            byId.set(key, prev ? preferCandidate(prev, summary) : summary);
          }
        } catch (e) {
          warnings.push(`${app}: failed reading conversation_summaries (${e instanceof Error ? e.message : String(e)}).`);
        } finally {
          opened.db.close();
        }
      }
    }

    // 2. Merge any sessions present on disk but absent from the summary DB.
    for (const id of collectDiskIds(dir)) {
      if (byId.has(id)) continue;
      byId.set(id, buildSummaryFromDisk(app, dir, id));
    }
  }

  // Compute subagent childCount across ALL discovered sessions before filtering.
  const childCounts = new Map<string, number>();
  for (const s of byId.values()) {
    if (!s.parentConversationId) continue;
    const pk = s.parentConversationId.toLowerCase();
    childCounts.set(pk, (childCounts.get(pk) || 0) + 1);
  }
  for (const s of byId.values()) {
    s.childCount = childCounts.get(s.id.toLowerCase()) || 0;
  }

  return {
    sessions: [...byId.values()],
    sqliteDriver: driver,
    roots,
    warnings,
    appDirs,
  };
}

// ─── Transcript streaming & FTS fallback ─────────────────────────────────────

interface TranscriptReadResult {
  source: AntigravityTranscriptSource;
  stepLines: number;
  conversationTurns: number;
  userPrompts: number;
  truncatedSteps: number;
  usage: AntigravityTokenUsage | null;
  recentPrompts: Array<{ stepIndex: number; createdAt: string | null; text: string }>;
  conversationPage: AntigravityConversationTurn[];
  stepsPage: AntigravityStepEntry[];
  warnings: string[];
}

async function readJsonlTranscript(
  filePath: string,
  sourceLabel: 'jsonl' | 'jsonl-full',
  opts: {
    needConversation: boolean;
    needSteps: boolean;
    offset: number;
    limit: number;
    maxChars: number;
    includeThinking: boolean;
    includeToolCalls: boolean;
  },
): Promise<TranscriptReadResult> {
  const warnings: string[] = [];
  let stepLines = 0;
  let conversationTurns = 0;
  let userPrompts = 0;
  let truncatedSteps = 0;
  let malformedLines = 0;

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let hasUsage = false;
  const models = new Set<string>();

  const recentPrompts: Array<{ stepIndex: number; createdAt: string | null; text: string }> = [];
  const conversationPage: AntigravityConversationTurn[] = [];
  const stepsPage: AntigravityStepEntry[] = [];

  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj: RawTranscriptLine;
      try {
        obj = JSON.parse(line) as RawTranscriptLine;
      } catch {
        malformedLines++;
        continue;
      }

      const stepIdx = typeof obj.step_index === 'number' ? obj.step_index : stepLines;
      const createdAt = typeof obj.created_at === 'string' ? obj.created_at : null;
      const type = typeof obj.type === 'string' ? obj.type : 'UNKNOWN';
      const source = typeof obj.source === 'string' ? obj.source : 'UNKNOWN';
      const status = typeof obj.status === 'string' ? obj.status : 'UNKNOWN';
      const truncatedFields = Array.isArray(obj.truncated_fields)
        ? obj.truncated_fields.filter((f): f is string => typeof f === 'string')
        : [];
      if (truncatedFields.length > 0) truncatedSteps++;

      if (type === 'PLANNER_RESPONSE') {
        if (typeof obj.model === 'string' && obj.model.trim()) models.add(obj.model.trim());
        if (typeof obj.input_tokens === 'number' && Number.isFinite(obj.input_tokens)) {
          inputTokens += obj.input_tokens;
          hasUsage = true;
        }
        if (typeof obj.cache_read_tokens === 'number' && Number.isFinite(obj.cache_read_tokens)) {
          cacheReadTokens += obj.cache_read_tokens;
          hasUsage = true;
        }
        if (typeof obj.output_tokens === 'number' && Number.isFinite(obj.output_tokens)) {
          outputTokens += obj.output_tokens;
          hasUsage = true;
        }
      }

      // Collect step entry if inside requested page.
      if (opts.needSteps && stepLines >= opts.offset && stepsPage.length < opts.limit) {
        const contentClipped = clipText(obj.content, opts.maxChars);
        const thinkingClipped = opts.includeThinking && obj.thinking
          ? clipText(obj.thinking, opts.maxChars)
          : undefined;
        const toolCalls = summarizeToolCalls(obj.tool_calls, opts.maxChars);
        const entry: AntigravityStepEntry = {
          stepIndex: stepIdx,
          source,
          type,
          status,
          createdAt,
          ...(obj.model ? { model: obj.model } : {}),
          ...(typeof obj.input_tokens === 'number' ? { inputTokens: obj.input_tokens } : {}),
          ...(typeof obj.cache_read_tokens === 'number' ? { cacheReadTokens: obj.cache_read_tokens } : {}),
          ...(typeof obj.output_tokens === 'number' ? { outputTokens: obj.output_tokens } : {}),
          ...(typeof obj.exit_code === 'number' ? { exitCode: obj.exit_code } : {}),
          ...(obj.error ? { error: clipText(String(obj.error), opts.maxChars).text } : {}),
          ...(obj.content ? { content: contentClipped.text } : {}),
          ...(thinkingClipped?.text ? { thinking: thinkingClipped.text } : {}),
          ...(toolCalls ? { toolCalls } : {}),
          ...(truncatedFields.length > 0 || contentClipped.clipped ? { truncated: true } : {}),
          ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
        };
        stepsPage.push(entry);
      }
      stepLines++;

      // Collect conversation turn (USER_INPUT + PLANNER_RESPONSE).
      if (type === 'USER_INPUT') {
        const promptText = extractUserPrompt(obj.content);
        if (promptText) {
          userPrompts++;
          const clippedPrompt = clipText(promptText, 240).text.replace(/\s+/g, ' ').trim();
          recentPrompts.push({ stepIndex: stepIdx, createdAt, text: clippedPrompt });
          if (recentPrompts.length > 5) recentPrompts.shift();

          if (opts.needConversation && conversationTurns >= opts.offset && conversationPage.length < opts.limit) {
            const c = clipText(promptText, opts.maxChars);
            conversationPage.push({
              role: 'user',
              stepIndex: stepIdx,
              createdAt,
              text: c.text,
              ...(truncatedFields.length > 0 || c.clipped ? { truncated: true } : {}),
              ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
            });
          }
          conversationTurns++;
        }
      } else if (type === 'PLANNER_RESPONSE') {
        const replyText = typeof obj.content === 'string' ? obj.content.trim() : '';
        const thinkingText = opts.includeThinking && typeof obj.thinking === 'string' ? obj.thinking.trim() : '';
        const toolCalls = opts.includeToolCalls ? summarizeToolCalls(obj.tool_calls, opts.maxChars) : undefined;
        if (replyText || thinkingText || (toolCalls && toolCalls.length > 0)) {
          if (opts.needConversation && conversationTurns >= opts.offset && conversationPage.length < opts.limit) {
            const c = clipText(replyText, opts.maxChars);
            const th = thinkingText ? clipText(thinkingText, opts.maxChars) : undefined;
            conversationPage.push({
              role: 'assistant',
              stepIndex: stepIdx,
              createdAt,
              text: c.text,
              ...(obj.model ? { model: obj.model } : {}),
              ...(th?.text ? { thinking: th.text } : {}),
              ...(toolCalls ? { toolCalls } : {}),
              ...(truncatedFields.length > 0 || c.clipped ? { truncated: true } : {}),
              ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
            });
          }
          conversationTurns++;
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  if (malformedLines > 0) {
    warnings.push(`Skipped ${malformedLines} malformed JSONL line(s) (possibly mid-write).`);
  }

  return {
    source: sourceLabel,
    stepLines,
    conversationTurns,
    userPrompts,
    truncatedSteps,
    usage: hasUsage
      ? {
          inputTokens,
          cacheReadTokens,
          outputTokens,
          models: [...models],
        }
      : null,
    recentPrompts,
    conversationPage,
    stepsPage,
    warnings,
  };
}

function readFtsFallback(
  id: string,
  primaryDir: string,
  appDirs: Record<AntigravityAppId, string | undefined>,
  disableSqlite: boolean,
  maxChars: number,
  offset: number,
  limit: number,
): TranscriptReadResult | null {
  if (disableSqlite) return null;
  const candidateDirs = [
    primaryDir,
    appDirs.antigravity,
    appDirs['antigravity-cli'],
  ].filter((d, i, arr): d is string => !!d && arr.indexOf(d) === i);

  for (const dir of candidateDirs) {
    const dbPath = path.join(dir, 'conversation_summaries.db');
    const opened = openReadonlySqlite(dbPath);
    if (!opened.db) continue;
    try {
      const rows = opened.db.all<RawFtsRow>(SQL_FTS_CHUNKS, id);
      if (rows.length === 0) continue;

      const allTurns: AntigravityConversationTurn[] = [];
      const recentPrompts: Array<{ stepIndex: number; createdAt: string | null; text: string }> = [];
      let userPrompts = 0;

      for (const row of rows) {
        const u = (row.user_body || '').trim();
        const a = (row.agent_body || '').trim();
        if (u) {
          userPrompts++;
          const clippedPrompt = clipText(u, 240).text.replace(/\s+/g, ' ').trim();
          recentPrompts.push({ stepIndex: row.chunk_first_step, createdAt: null, text: clippedPrompt });
          if (recentPrompts.length > 5) recentPrompts.shift();
          const c = clipText(u, maxChars);
          allTurns.push({
            role: 'user',
            stepIndex: row.chunk_first_step,
            createdAt: null,
            text: c.text,
            chunkIndex: row.chunk_index,
            ...(c.clipped ? { truncated: true } : {}),
          });
        }
        if (a) {
          const c = clipText(a, maxChars);
          allTurns.push({
            role: 'assistant',
            stepIndex: row.chunk_last_step,
            createdAt: null,
            text: c.text,
            chunkIndex: row.chunk_index,
            ...(c.clipped ? { truncated: true } : {}),
          });
        }
      }

      return {
        source: 'fts',
        stepLines: 0,
        conversationTurns: allTurns.length,
        userPrompts,
        truncatedSteps: 0,
        usage: null,
        recentPrompts,
        conversationPage: allTurns.slice(offset, offset + limit),
        stepsPage: [],
        warnings: ['No JSONL transcript present; conversation loaded from conversations_fts index.'],
      };
    } catch {
      // Try next DB.
    } finally {
      opened.db.close();
    }
  }
  return null;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * List locally stored Antigravity sessions (desktop by default, optional CLI or all).
 */
export function listAntigravitySessions(opts: AntigravityListOptions = {}): AntigravityListResult {
  const scope = normalizeScope(opts.scope);
  const appFilter = normalizeAppFilter(opts.app);
  const includeSubagents = opts.includeSubagents === true;
  const limit = clampInt(opts.limit, 20, 1, 100);
  const offset = clampInt(opts.offset, 0, 0, 100_000);
  const projectFilter = typeof opts.project === 'string' ? opts.project.trim().toLowerCase() : '';
  const queryFilter = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const cutoff = scope === 'all' ? 0 : nowMs - SCOPE_MS[scope];

  const inv = collectInventory({
    dataDirs: opts.dataDirs,
    disableSqlite: opts.disableSqlite,
  });

  const filtered = inv.sessions
    .filter((s) => {
      if (appFilter === 'desktop' && s.app !== 'antigravity') return false;
      if (appFilter === 'cli' && s.app !== 'antigravity-cli') return false;
      if (!includeSubagents && (s.parentConversationId || s.nestingDepth > 0)) return false;
      if (scope !== 'all') {
        if (s.lastModifiedMs === null || s.lastModifiedMs < cutoff) return false;
      }
      if (projectFilter) {
        const hay = [s.project || '', s.repo || '', ...s.workspaces].join(' ').toLowerCase();
        if (!hay.includes(projectFilter)) return false;
      }
      if (queryFilter) {
        const hay = [s.id, s.title, s.preview, s.project || '', s.repo || '', ...s.workspaces, s.agentName || '']
          .join(' ')
          .toLowerCase();
        if (!hay.includes(queryFilter)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.lastModifiedMs ?? 0) - (a.lastModifiedMs ?? 0) || b.id.localeCompare(a.id));

  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit);

  return {
    sessions: page,
    total,
    offset,
    limit,
    hasMore: offset + page.length < total,
    scope,
    app: appFilter,
    sqliteDriver: inv.sqliteDriver,
    roots: inv.roots,
    warnings: inv.warnings,
  };
}

/**
 * Read detailed metadata, conversation turns, steps, artifacts, or subagents
 * for one Antigravity session by UUID.
 */
export async function getAntigravitySession(
  rawId: string,
  opts: AntigravityDetailOptions = {},
): Promise<AntigravitySessionDetail> {
  const id = String(rawId || '').trim();
  if (!isValidConversationId(id)) {
    throw new AntigravityError('BAD_ID', `Invalid Antigravity session id "${id}". Expected a UUID.`);
  }
  const section = normalizeSection(opts.section);
  const offset = clampInt(opts.offset, 0, 0, 1_000_000);
  const limit = clampInt(opts.limit, 20, 1, 200);
  const maxChars = clampInt(opts.maxChars, 4000, 200, 20_000);
  const full = opts.full === true;
  const includeThinking = opts.includeThinking === true;
  const includeToolCalls = opts.includeToolCalls === true || section === 'steps' || section === 'all';

  const inv = collectInventory({
    dataDirs: opts.dataDirs,
    disableSqlite: opts.disableSqlite,
  });

  const session = inv.sessions.find((s) => s.id.toLowerCase() === id.toLowerCase());
  if (!session) {
    throw new AntigravityError('NOT_FOUND', `Antigravity session "${id}" not found locally.`);
  }

  const warnings = [...inv.warnings];
  const appDir = session.storage.appDir;

  // Subagents referencing this session.
  const subagents: AntigravitySubagentSummary[] = inv.sessions
    .filter((s) => s.parentConversationId && s.parentConversationId.toLowerCase() === session.id.toLowerCase())
    .sort((a, b) => (b.lastModifiedMs ?? 0) - (a.lastModifiedMs ?? 0))
    .map((s) => ({
      id: s.id,
      agentName: s.agentName,
      status: s.status,
      stepCount: s.stepCount,
      lastModifiedAt: s.lastModifiedAt,
      title: s.title,
      nestingDepth: s.nestingDepth,
    }));

  // Artifacts in brain/<id>/.
  const needArtifacts = section === 'summary' || section === 'artifacts' || section === 'all';
  const artifacts = needArtifacts && appDir ? listArtifactsInDir(appDir, session.id) : undefined;

  // Transcript / conversation / steps.
  const needTranscript = section === 'summary' || section === 'conversation' || section === 'steps' || section === 'all';
  let transcript: TranscriptReadResult = {
    source: 'none',
    stepLines: 0,
    conversationTurns: 0,
    userPrompts: 0,
    truncatedSteps: 0,
    usage: null,
    recentPrompts: [],
    conversationPage: [],
    stepsPage: [],
    warnings: [],
  };

  if (needTranscript && appDir) {
    const tPaths = transcriptPaths(appDir, session.id);
    const useFull = full && fs.existsSync(tPaths.full);
    const chosen = useFull ? tPaths.full : fs.existsSync(tPaths.compact) ? tPaths.compact : fs.existsSync(tPaths.full) ? tPaths.full : null;
    if (full && !useFull && chosen) {
      warnings.push('transcript_full.jsonl not found; fell back to compact transcript.jsonl.');
    }
    if (chosen && isInsideDir(appDir, chosen)) {
      const sourceLabel: 'jsonl' | 'jsonl-full' = chosen === tPaths.full ? 'jsonl-full' : 'jsonl';
      try {
        transcript = await readJsonlTranscript(chosen, sourceLabel, {
          needConversation: section === 'conversation' || section === 'all',
          needSteps: section === 'steps' || section === 'all',
          offset,
          limit,
          maxChars,
          includeThinking,
          includeToolCalls,
        });
      } catch (e) {
        warnings.push(`Failed reading transcript (${e instanceof Error ? e.message : String(e)}).`);
      }
    } else {
      const fts = readFtsFallback(
        session.id,
        appDir,
        inv.appDirs,
        opts.disableSqlite === true,
        maxChars,
        offset,
        limit,
      );
      if (fts) transcript = fts;
    }
    warnings.push(...transcript.warnings);
  }

  const out: AntigravitySessionDetail = {
    session,
    section,
    transcriptSource: transcript.source,
    sqliteDriver: inv.sqliteDriver,
    stats: {
      stepLines: transcript.stepLines,
      conversationTurns: transcript.conversationTurns,
      userPrompts: transcript.userPrompts,
      truncatedSteps: transcript.truncatedSteps,
      usage: transcript.usage,
    },
    warnings,
  };

  if (section === 'summary' || section === 'all') {
    out.recentPrompts = transcript.recentPrompts;
  }
  if (section === 'conversation' || section === 'all') {
    out.conversation = {
      items: transcript.conversationPage,
      total: transcript.conversationTurns,
      offset,
      limit,
      hasMore: offset + transcript.conversationPage.length < transcript.conversationTurns,
    };
  }
  if (section === 'steps' || section === 'all') {
    out.steps = {
      items: transcript.stepsPage,
      total: transcript.stepLines,
      offset,
      limit,
      hasMore: offset + transcript.stepsPage.length < transcript.stepLines,
    };
  }
  if (needArtifacts) {
    out.artifacts = artifacts || [];
  }
  if (section === 'summary' || section === 'subagents' || section === 'all') {
    out.subagents = subagents;
  }

  return out;
}

// ─── Full-text search across Antigravity sessions ────────────────────────────

const SQL_FTS_SEARCH = `
  SELECT
    conversation_id,
    chunk_index,
    title,
    user_body,
    agent_body,
    bm25(conversations_fts) AS rank
  FROM conversations_fts
  WHERE conversations_fts MATCH ?
  ORDER BY rank ASC
  LIMIT ?
`;

interface RawFtsSearchRow {
  conversation_id: string;
  chunk_index: number;
  title?: string;
  user_body?: string;
  agent_body?: string;
  rank?: number;
}

/** Build a safe FTS5 MATCH query by double-quoting every whitespace-separated term. */
export function buildSafeFtsQuery(raw: string): string {
  const terms = String(raw || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '""'))
    .filter(Boolean)
    .slice(0, 12);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t}"`).join(' ');
}

function makeSnippet(text: string, terms: string[], maxLen = 220): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let hitIdx = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (hitIdx < 0 || i < hitIdx)) hitIdx = i;
  }
  if (hitIdx < 0) return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
  const start = Math.max(0, hitIdx - 60);
  const end = Math.min(clean.length, start + maxLen);
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

/**
 * Search across local Antigravity sessions using `conversations_fts` (BM25),
 * falling back to streaming `transcript.jsonl` scan when SQLite/FTS is
 * unavailable. Deduplicates to the best hit per session.
 */
export async function searchAntigravitySessions(
  opts: AntigravitySearchOptions,
): Promise<AntigravitySearchResult> {
  const query = String(opts.query || '').trim();
  if (!query) {
    throw new AntigravityError('BAD_ARGS', '`query` is required.');
  }
  const scope = normalizeScope(opts.scope ?? 'all');
  const appFilter = normalizeAppFilter(opts.app ?? 'all');
  const includeSubagents = opts.includeSubagents === true;
  const limit = clampInt(opts.limit, 15, 1, 50);
  const projectFilter = typeof opts.project === 'string' ? opts.project.trim().toLowerCase() : '';
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const cutoff = scope === 'all' ? 0 : nowMs - SCOPE_MS[scope];
  const terms = query.split(/\s+/).filter(Boolean).slice(0, 12);

  const inv = collectInventory({ dataDirs: opts.dataDirs, disableSqlite: opts.disableSqlite });
  const warnings = [...inv.warnings];
  const sessionById = new Map<string, AntigravitySessionSummary>();
  for (const s of inv.sessions) sessionById.set(s.id.toLowerCase(), s);

  const passesFilter = (s: AntigravitySessionSummary): boolean => {
    if (appFilter === 'desktop' && s.app !== 'antigravity') return false;
    if (appFilter === 'cli' && s.app !== 'antigravity-cli') return false;
    if (!includeSubagents && (s.parentConversationId || s.nestingDepth > 0)) return false;
    if (scope !== 'all' && (s.lastModifiedMs === null || s.lastModifiedMs < cutoff)) return false;
    if (projectFilter) {
      const hay = [s.project || '', s.repo || '', ...s.workspaces].join(' ').toLowerCase();
      if (!hay.includes(projectFilter)) return false;
    }
    return true;
  };

  // 1. Try conversations_fts when SQLite is available.
  const ftsQuery = buildSafeFtsQuery(query);
  if (!opts.disableSqlite && inv.sqliteDriver !== 'none' && ftsQuery) {
    const seen = new Set<string>();
    const hits: AntigravitySearchHit[] = [];
    let ftsWorked = false;
    for (const app of ['antigravity', 'antigravity-cli'] as AntigravityAppId[]) {
      const dir = inv.appDirs[app];
      if (!dir) continue;
      const opened = openReadonlySqlite(path.join(dir, 'conversation_summaries.db'));
      if (!opened.db) continue;
      try {
        const rows = opened.db.all<RawFtsSearchRow>(SQL_FTS_SEARCH, ftsQuery, limit * 8);
        ftsWorked = true;
        for (const r of rows) {
          if (hits.length >= limit) break;
          const key = String(r.conversation_id || '').toLowerCase();
          if (!key || seen.has(key)) continue;
          const s = sessionById.get(key);
          if (!s || !passesFilter(s)) continue;
          seen.add(key);

          const u = r.user_body || '';
          const a = r.agent_body || '';
          const t = r.title || s.title || '';
          const lowerTerms = terms.map((x) => x.toLowerCase());
          let field: AntigravitySearchHit['field'] = 'assistant';
          let srcText = a || u || t;
          if (u && lowerTerms.some((lt) => u.toLowerCase().includes(lt))) {
            field = 'user';
            srcText = u;
          } else if (a && lowerTerms.some((lt) => a.toLowerCase().includes(lt))) {
            field = 'assistant';
            srcText = a;
          } else if (t && lowerTerms.some((lt) => t.toLowerCase().includes(lt))) {
            field = 'title';
            srcText = t;
          }

          hits.push({
            sessionId: s.id,
            title: s.title,
            app: s.app,
            project: s.project,
            repo: s.repo,
            lastModifiedAt: s.lastModifiedAt,
            stepCount: s.stepCount,
            source: 'fts',
            field,
            snippet: makeSnippet(srcText, terms),
          });
        }
      } catch (e) {
        warnings.push(`${app}: FTS search unavailable (${e instanceof Error ? e.message : String(e)}).`);
      } finally {
        opened.db.close();
      }
    }
    if (ftsWorked) {
      return {
        query,
        hits,
        total: hits.length,
        searchSource: 'fts',
        sqliteDriver: inv.sqliteDriver,
        warnings,
      };
    }
  }

  // 2. Filesystem JSONL transcript fallback (newest first, bounded).
  const lowerTerms = terms.map((x) => x.toLowerCase());
  const candidates = inv.sessions
    .filter(passesFilter)
    .sort((a, b) => (b.lastModifiedMs ?? 0) - (a.lastModifiedMs ?? 0))
    .slice(0, 100);
  const hits: AntigravitySearchHit[] = [];

  for (const s of candidates) {
    if (hits.length >= limit) break;
    const tPaths = transcriptPaths(s.storage.appDir, s.id);
    const chosen = fs.existsSync(tPaths.compact) ? tPaths.compact : fs.existsSync(tPaths.full) ? tPaths.full : null;
    if (!chosen || !isInsideDir(s.storage.appDir, chosen)) continue;
    const stream = fs.createReadStream(chosen, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const rawLine of rl) {
        if (!rawLine.trim()) continue;
        let obj: RawTranscriptLine;
        try { obj = JSON.parse(rawLine) as RawTranscriptLine; } catch { continue; }
        const txt = obj.type === 'USER_INPUT' ? extractUserPrompt(obj.content) : (obj.content || '');
        if (!txt) continue;
        const lower = txt.toLowerCase();
        if (lowerTerms.every((lt) => lower.includes(lt))) {
          hits.push({
            sessionId: s.id,
            title: s.title,
            app: s.app,
            project: s.project,
            repo: s.repo,
            lastModifiedAt: s.lastModifiedAt,
            stepCount: s.stepCount,
            source: 'jsonl',
            field: obj.type === 'USER_INPUT' ? 'user' : obj.type === 'PLANNER_RESPONSE' ? 'assistant' : 'transcript',
            snippet: makeSnippet(txt, terms),
          });
          break;
        }
      }
    } catch {
      // skip unreadable transcript
    } finally {
      rl.close();
      stream.destroy();
    }
  }

  return {
    query,
    hits,
    total: hits.length,
    searchSource: hits.length > 0 ? 'jsonl-fallback' : 'none',
    sqliteDriver: inv.sqliteDriver,
    warnings,
  };
}
