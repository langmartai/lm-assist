/**
 * Pure model for the Cross-Gemini & Antigravity Execution Task System (`gemini-tasks`).
 *
 * Distinct from:
 *  - Backlog (`bl_*`): design notes, ideas, bugs, feature proposals.
 *  - Claude Missions (`mission_*`): Claude Code executor missions.
 *
 * Zero IO imports (safe inside the stdio MCP binary's import graph).
 */
import type { OverlayChange, OverlayDoc, Validation } from '../mcp-server/registry/doc-model';

export const GEMINI_TASKS_DATASET = 'gemini-tasks';
export const GEMINI_TASKS_HISTORY_CAP = 20;

export const MAX_TITLE_CHARS = 300;
export const MAX_PROMPT_BYTES = 32768;
export const MAX_DESCRIPTION_BYTES = 16384;
export const MAX_SUMMARY_BYTES = 16384;
export const MAX_HANDOFF_BYTES = 16384;
export const MAX_TAGS = 20;
export const MAX_TAG_CHARS = 40;
export const MAX_DEPS = 50;
export const MAX_DEP_NOTE_CHARS = 500;
export const MAX_UPDATES = 100;
export const MAX_UPDATE_NOTE_CHARS = 4000;
export const MAX_LIST_ITEMS = 100;
export const MAX_LIST_ITEM_CHARS = 500;
export const MAX_SUBTASKS = 40;
export const MAX_SUBTASK_TITLE_CHARS = 240;
export const MAX_SUBTASK_ACCEPTANCE_CHARS = 2000;
export const MAX_SUBTASK_EVIDENCE_CHARS = 1000;
export const MAX_STUCK_DETAIL_CHARS = 1000;
export const MAX_RESUME_PROMPT_CHARS = 2000;
export const MAX_REQUEST_ID_CHARS = 128;
export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
export const DUPLICATE_SIMILARITY = 0.5;
export const MIN_SHARED_TITLE_TOKENS = 3;
export const MAX_DUPLICATE_HINTS = 3;
export const DEFAULT_CONNECTOR_MENTION = 'Lm Assist';
export const SUMMARY_TRANSCRIPT_CHAR_BUDGET = 12_000;

export const GEMINI_TASK_STATUSES = [
  'pending',
  'running',
  'waiting_for_user',
  'blocked',
  'completed',
  'failed',
  'cancelled',
] as const;
export type GeminiTaskStatus = (typeof GEMINI_TASK_STATUSES)[number];

export const GEMINI_TASK_PRIORITIES = ['low', 'med', 'high', 'critical'] as const;
export type GeminiTaskPriority = (typeof GEMINI_TASK_PRIORITIES)[number];

export const GEMINI_TASK_RUNTIMES = [
  'gemini-task',
  'gemini-chat',
  'antigravity-local',
  'antigravity-web',
] as const;
export type GeminiTaskRuntime = (typeof GEMINI_TASK_RUNTIMES)[number];

export const GEMINI_TASK_TARGET_RUNTIMES = ['any', ...GEMINI_TASK_RUNTIMES] as const;
export type GeminiTaskTargetRuntime = (typeof GEMINI_TASK_TARGET_RUNTIMES)[number];

export const GEMINI_TASK_DEP_KINDS = ['depends-on', 'soft-depends-on', 'relates-to'] as const;
export type GeminiTaskDepKind = (typeof GEMINI_TASK_DEP_KINDS)[number];

export const GEMINI_TASK_DEP_REQUIRED = ['completed', 'any-report'] as const;
export type GeminiTaskDepRequired = (typeof GEMINI_TASK_DEP_REQUIRED)[number];

export const GEMINI_TASK_SUMMARY_SOURCES = ['none', 'self-report', 'scheduler-summary', 'operator'] as const;
export type GeminiTaskSummarySource = (typeof GEMINI_TASK_SUMMARY_SOURCES)[number];

export const GEMINI_TASK_UPDATE_SOURCES = [
  'self-report',
  'scheduler-summary',
  'scheduler-dispatch',
  'scheduler-resume',
  'claim',
  'operator',
] as const;
export type GeminiTaskUpdateSource = (typeof GEMINI_TASK_UPDATE_SOURCES)[number];

export const GEMINI_TASK_PROGRESS_STATES = [
  'unknown',
  'progressing',
  'completed',
  'stuck',
  'needs_user',
  'failed',
] as const;
export type GeminiTaskProgressState = (typeof GEMINI_TASK_PROGRESS_STATES)[number];

export const GEMINI_TASK_STUCK_REASONS = [
  'none',
  'connector_disconnected',
  'missing_connector_tag',
  'rate_limit_5h',
  'rate_limit_weekly',
  'transient_error',
  'paused_mid_work',
  'waiting_approval',
  'needs_user_input',
  'unknown',
] as const;
export type GeminiTaskStuckReason = (typeof GEMINI_TASK_STUCK_REASONS)[number];

export const GEMINI_TASK_RESUME_STRATEGIES = [
  'none',
  'same_conversation',
  'same_conversation_with_tag',
  'wait_for_quota_reset',
  'failover_new_account',
  'needs_human',
] as const;
export type GeminiTaskResumeStrategy = (typeof GEMINI_TASK_RESUME_STRATEGIES)[number];

export const GEMINI_TASK_MODES = ['task', 'chat'] as const;
export type GeminiTaskMode = (typeof GEMINI_TASK_MODES)[number];

export const GEMINI_SUBTASK_STATUSES = [
  'pending',
  'in_progress',
  'blocked',
  'completed',
  'skipped',
  'failed',
] as const;
export type GeminiSubTaskStatus = (typeof GEMINI_SUBTASK_STATUSES)[number];

export const GEMINI_SUBTASK_ORIGINS = ['author', 'ai-decomposed'] as const;
export type GeminiSubTaskOrigin = (typeof GEMINI_SUBTASK_ORIGINS)[number];

export interface GeminiSubTask {
  id: string;
  title: string;
  acceptance?: string;
  status: GeminiSubTaskStatus;
  dependsOn: string[];
  required: boolean;
  key?: boolean;
  origin?: GeminiSubTaskOrigin;
  evidence?: string;
  updatedAt?: number;
}

export interface HydratedSubTask extends GeminiSubTask {
  unmetDeps: string[];
  ready: boolean;
  effectiveBlocked: boolean;
}

export interface SubTaskSummary {
  total: number;
  completed: number;
  inProgress: number;
  pendingReady: number;
  blocked: number;
  failed: number;
  skipped: number;
  requiredTotal: number;
  requiredRemaining: number;
  keyTotal: number;
  keyRemaining: number;
  percentComplete: number | null;
  incompleteRequired: Array<{ id: string; title: string; status: GeminiSubTaskStatus; key: boolean }>;
  nextReadyIds: string[];
}

export interface KeySubTaskPreview {
  id: string;
  title: string;
  status: GeminiSubTaskStatus;
  required: boolean;
  ready: boolean;
}

export interface GeminiTaskDep {
  taskId: string;
  kind: GeminiTaskDepKind;
  requiredStatus?: GeminiTaskDepRequired;
  note?: string;
}

export interface GeminiTaskAssignment {
  runtime: GeminiTaskRuntime;
  account?: string | null;
  node?: string | null;
  conversationId?: string | null;
  sessionId?: string | null;
  mode?: GeminiTaskMode | null;
  url?: string | null;
  claimedAt: number;
  dispatchedAt?: number | null;
  dispatchedBy: 'scheduler' | 'user' | 'self';
  /** SHA-256 hex digest of the one-time ownerToken. Deliberately named without
   *  "token"/"secret"/"key" so `data/redaction.ts` does not replace it with `«redacted»`. */
  claimDigest: string;
  lastObservedDigest?: string | null;
  lastObservedTurnCount?: number | null;
  lastObservedAt?: number | null;
  lastDigestChangedAt?: number | null;
  lastIdleCheckAt?: number | null;
  resumeCount?: number;
  lastResumeAt?: number | null;
  lastResumeReason?: GeminiTaskStuckReason | null;
  lastResumeStrategy?: GeminiTaskResumeStrategy | null;
  resumeAfterAt?: number | null;
}

/** Public view of assignment with `claimDigest` permanently stripped. */
export type PublicGeminiTaskAssignment = Omit<GeminiTaskAssignment, 'claimDigest'>;

export interface GeminiTaskUpdate {
  at: number;
  source: GeminiTaskUpdateSource;
  by: string;
  status?: GeminiTaskStatus;
  phase?: string;
  progressPct?: number | null;
  summary?: string;
  handoff?: string;
  note?: string;
  summaryConvId?: string | null;
}

export type GeminiTaskState = {
  title: string;
  prompt: string;
  description: string;
  status: GeminiTaskStatus;
  priority: GeminiTaskPriority;
  tags: string[];
  project: string;
  repo: string;
  branch: string;
  targetNode: string;
  targetRuntime: GeminiTaskTargetRuntime;
  preferredAccount: string;
  geminiMode: GeminiTaskMode;
  model: string;
  thinkingLevel: string;
  connectorMention: string;
  backlogId: string;
  parallelGroup: string;
  exclusiveKey: string;
  dependencies: GeminiTaskDep[];
  subtasks: GeminiSubTask[];
  assignment: GeminiTaskAssignment | null;
  phase: string;
  progressPct: number | null;
  summary: string;
  handoff: string;
  artifacts: string[];
  commits: string[];
  filesChanged: string[];
  blockers: string[];
  nextSteps: string[];
  lastSelfReportAt: number | null;
  lastSummaryAt: number | null;
  lastSummarySource: GeminiTaskSummarySource;
  progressState?: GeminiTaskProgressState;
  stuckReason?: GeminiTaskStuckReason;
  stuckDetail?: string;
  resumable?: boolean;
  suggestedResumeStrategy?: GeminiTaskResumeStrategy;
  suggestedResumePrompt?: string;
  stuckDetectedAt?: number | null;
  updates: GeminiTaskUpdate[];
  removed: boolean;
  requestId?: string;
};

export type GeminiTaskChange = OverlayChange<GeminiTaskState>;
export type GeminiTaskDoc = OverlayDoc<GeminiTaskState>;

// ── IDs & Owner-Token Cryptography ─────────────────────────────────────────

const ID_RE = /^gt_[a-z0-9]{4,16}$/;
const OWNER_TOKEN_RE = /^gtk_[a-f0-9]{16,128}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function validateGeminiTaskId(id: string): Validation {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `invalid task id "${id}" (want gt_<4-16 lowercase [a-z0-9]>)`,
    };
  }
  return { ok: true };
}

export function genGeminiTaskId(rand?: () => string): string {
  if (rand) return `gt_${rand()}`;
  const { randomBytes } = require('crypto') as typeof import('crypto');
  return `gt_${randomBytes(4).toString('hex')}`;
}

export function mintOwnerToken(rand?: () => string): string {
  if (rand) return `gtk_${rand()}`;
  const { randomBytes } = require('crypto') as typeof import('crypto');
  return `gtk_${randomBytes(16).toString('hex')}`;
}

export function hashOwnerToken(token: string): string {
  const { createHash } = require('crypto') as typeof import('crypto');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyOwnerToken(candidate: unknown, storedHash: string | null | undefined): boolean {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  if (typeof storedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const { timingSafeEqual } = require('crypto') as typeof import('crypto');
  const gotHex = hashOwnerToken(candidate.trim());
  const a = Buffer.from(gotHex, 'hex');
  const b = Buffer.from(storedHash.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isOwnerTokenFormat(token: unknown): boolean {
  return typeof token === 'string' && OWNER_TOKEN_RE.test(token.trim());
}

// ── Shared Equality / Summary Helpers ──────────────────────────────────────

export const jsonEq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const countOf = (v: unknown): string => `n:${Array.isArray(v) ? v.length : 0}`;
export const presenceOf = (v: unknown): string => (v ? 'set' : 'none');

// ── Enum Normalization (Coerce Plausible Synonyms, Refuse Loudly) ──────────

const canon = (v: unknown): string | null =>
  typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '') || null : null;

const STATUS_ALIASES: Record<string, GeminiTaskStatus> = {
  queued: 'pending',
  open: 'pending',
  todo: 'pending',
  ready: 'pending',
  unassigned: 'pending',
  'not-started': 'pending',
  active: 'running',
  'in-progress': 'running',
  inprogress: 'running',
  wip: 'running',
  doing: 'running',
  working: 'running',
  started: 'running',
  waiting: 'waiting_for_user',
  'waiting-for-user': 'waiting_for_user',
  'needs-input': 'waiting_for_user',
  'need-approval': 'waiting_for_user',
  paused: 'waiting_for_user',
  stuck: 'blocked',
  hold: 'blocked',
  'on-hold': 'blocked',
  done: 'completed',
  complete: 'completed',
  finished: 'completed',
  shipped: 'completed',
  merged: 'completed',
  delivered: 'completed',
  error: 'failed',
  errored: 'failed',
  broken: 'failed',
  crashed: 'failed',
  canceled: 'cancelled',
  aborted: 'cancelled',
  dropped: 'cancelled',
};

const PRIORITY_ALIASES: Record<string, GeminiTaskPriority> = {
  medium: 'med',
  normal: 'med',
  moderate: 'med',
  mid: 'med',
  middle: 'med',
  m: 'med',
  p2: 'med',
  '2': 'med',
  important: 'high',
  major: 'high',
  h: 'high',
  p1: 'high',
  '1': 'high',
  urgent: 'critical',
  blocker: 'critical',
  blocking: 'critical',
  crit: 'critical',
  highest: 'critical',
  emergency: 'critical',
  asap: 'critical',
  p0: 'critical',
  '0': 'critical',
  minor: 'low',
  trivial: 'low',
  lowest: 'low',
  l: 'low',
  p3: 'low',
  '3': 'low',
};

const RUNTIME_ALIASES: Record<string, GeminiTaskRuntime> = {
  task: 'gemini-task',
  'gemini-tasks': 'gemini-task',
  gemini: 'gemini-task',
  chat: 'gemini-chat',
  'gemini-web': 'gemini-chat',
  conversation: 'gemini-chat',
  antigravity: 'antigravity-local',
  'ag-local': 'antigravity-local',
  'agy-local': 'antigravity-local',
  'agy': 'antigravity-local',
  'ag-web': 'antigravity-web',
  'agy-web': 'antigravity-web',
};

const TARGET_RUNTIME_ALIASES: Record<string, GeminiTaskTargetRuntime> = {
  ...RUNTIME_ALIASES,
  auto: 'any',
  default: 'any',
  either: 'any',
};

const DEP_KIND_ALIASES: Record<string, GeminiTaskDepKind> = {
  depends: 'depends-on',
  'depends_on': 'depends-on',
  after: 'depends-on',
  requires: 'depends-on',
  hard: 'depends-on',
  blocking: 'depends-on',
  soft: 'soft-depends-on',
  'soft-depends': 'soft-depends-on',
  optional: 'soft-depends-on',
  relates: 'relates-to',
  related: 'relates-to',
  info: 'relates-to',
};

function coerceEnum<T extends string>(v: unknown, allowed: readonly T[], aliases: Record<string, T>): T | null {
  const c = canon(v);
  if (c === null) return null;
  if ((allowed as readonly string[]).includes(c)) return c as T;
  const underscored = c.replace(/-/g, '_');
  if ((allowed as readonly string[]).includes(underscored)) return underscored as T;
  return aliases[c] ?? null;
}

export const normalizeTaskStatus = (v: unknown): GeminiTaskStatus | null =>
  coerceEnum(v, GEMINI_TASK_STATUSES, STATUS_ALIASES);
export const normalizeTaskPriority = (v: unknown): GeminiTaskPriority | null =>
  coerceEnum(v, GEMINI_TASK_PRIORITIES, PRIORITY_ALIASES);
export const normalizeRuntime = (v: unknown): GeminiTaskRuntime | null =>
  coerceEnum(v, GEMINI_TASK_RUNTIMES, RUNTIME_ALIASES);
export const normalizeTargetRuntime = (v: unknown): GeminiTaskTargetRuntime | null =>
  coerceEnum(v, GEMINI_TASK_TARGET_RUNTIMES, TARGET_RUNTIME_ALIASES);
const SUBTASK_STATUS_ALIASES: Record<string, GeminiSubTaskStatus> = {
  queued: 'pending',
  open: 'pending',
  todo: 'pending',
  ready: 'pending',
  'not-started': 'pending',
  active: 'in_progress',
  running: 'in_progress',
  wip: 'in_progress',
  doing: 'in_progress',
  working: 'in_progress',
  started: 'in_progress',
  'in-progress': 'in_progress',
  inprogress: 'in_progress',
  stuck: 'blocked',
  hold: 'blocked',
  'on-hold': 'blocked',
  done: 'completed',
  complete: 'completed',
  finished: 'completed',
  shipped: 'completed',
  merged: 'completed',
  verified: 'completed',
  skip: 'skipped',
  na: 'skipped',
  'n-a': 'skipped',
  omitted: 'skipped',
  error: 'failed',
  errored: 'failed',
  broken: 'failed',
};

export const normalizeSubTaskStatus = (v: unknown): GeminiSubTaskStatus | null =>
  coerceEnum(v, GEMINI_SUBTASK_STATUSES, SUBTASK_STATUS_ALIASES);

const PROGRESS_STATE_ALIASES: Record<string, GeminiTaskProgressState> = {
  working: 'progressing',
  active: 'progressing',
  'in-progress': 'progressing',
  running: 'progressing',
  progress: 'progressing',
  done: 'completed',
  complete: 'completed',
  finished: 'completed',
  stalled: 'stuck',
  blocked: 'stuck',
  halted: 'stuck',
  stopped: 'stuck',
  error: 'failed',
  errored: 'failed',
  'needs-input': 'needs_user',
  'waiting-for-user': 'needs_user',
  'waiting-user': 'needs_user',
  human: 'needs_user',
};

const STUCK_REASON_ALIASES: Record<string, GeminiTaskStuckReason> = {
  'connector-down': 'connector_disconnected',
  'mcp-disconnected': 'connector_disconnected',
  'lm-assist-disconnected': 'connector_disconnected',
  disconnected: 'connector_disconnected',
  'server-restart': 'connector_disconnected',
  'no-connector-tag': 'missing_connector_tag',
  'missing-tag': 'missing_connector_tag',
  'missing-mention': 'missing_connector_tag',
  '5h-limit': 'rate_limit_5h',
  'five-hour-limit': 'rate_limit_5h',
  'quota-5h': 'rate_limit_5h',
  'rate-limit': 'rate_limit_5h',
  'weekly-limit': 'rate_limit_weekly',
  'quota-weekly': 'rate_limit_weekly',
  timeout: 'transient_error',
  'network-error': 'transient_error',
  'temporary-error': 'transient_error',
  paused: 'paused_mid_work',
  incomplete: 'paused_mid_work',
  'stopped-early': 'paused_mid_work',
  approval: 'waiting_approval',
  'needs-approval': 'waiting_approval',
  'user-input': 'needs_user_input',
  clarification: 'needs_user_input',
};

const RESUME_STRATEGY_ALIASES: Record<string, GeminiTaskResumeStrategy> = {
  continue: 'same_conversation',
  'same-conv': 'same_conversation',
  'attach-connector': 'same_conversation_with_tag',
  'retag': 'same_conversation_with_tag',
  'with-tag': 'same_conversation_with_tag',
  'same-conv-tag': 'same_conversation_with_tag',
  wait: 'wait_for_quota_reset',
  'wait-reset': 'wait_for_quota_reset',
  'wait-quota': 'wait_for_quota_reset',
  failover: 'failover_new_account',
  'switch-account': 'failover_new_account',
  'new-account': 'failover_new_account',
  human: 'needs_human',
  manual: 'needs_human',
};

export const normalizeProgressState = (v: unknown): GeminiTaskProgressState | null =>
  coerceEnum(v, GEMINI_TASK_PROGRESS_STATES, PROGRESS_STATE_ALIASES);
export const normalizeStuckReason = (v: unknown): GeminiTaskStuckReason | null =>
  coerceEnum(v, GEMINI_TASK_STUCK_REASONS, STUCK_REASON_ALIASES);
export const normalizeResumeStrategy = (v: unknown): GeminiTaskResumeStrategy | null =>
  coerceEnum(v, GEMINI_TASK_RESUME_STRATEGIES, RESUME_STRATEGY_ALIASES);

export const validateProgressState = enumValidator('progressState', GEMINI_TASK_PROGRESS_STATES);
export const validateStuckReason = enumValidator('stuckReason', GEMINI_TASK_STUCK_REASONS);
export const validateResumeStrategy = enumValidator('suggestedResumeStrategy', GEMINI_TASK_RESUME_STRATEGIES);
export const validateBoolean = (name: string) => (v: unknown): Validation =>
  typeof v === 'boolean' ? { ok: true } : fail('INVALID_INPUT', `${name} must be a boolean`);

export const normalizeDepKind = (v: unknown): GeminiTaskDepKind | null =>
  coerceEnum(v, GEMINI_TASK_DEP_KINDS, DEP_KIND_ALIASES);

// ── Field Validators ───────────────────────────────────────────────────────

const fail = (code: string, message: string): Validation => ({ ok: false, code, message });

function enumValidator(name: string, allowed: readonly string[]): (v: unknown) => Validation {
  return (v) =>
    typeof v === 'string' && allowed.includes(v)
      ? { ok: true }
      : fail('INVALID_INPUT', `${name} ${JSON.stringify(v)} is not valid — must be one of: ${allowed.join(', ')}`);
}

function boundedStringValidator(name: string, maxBytes: number, allowEmpty = true): (v: unknown) => Validation {
  return (v) => {
    if (typeof v !== 'string') return fail('INVALID_INPUT', `${name} must be a string`);
    if (!allowEmpty && v.trim().length === 0) return fail('INVALID_INPUT', `${name} must be non-empty`);
    if (Buffer.byteLength(v, 'utf8') > maxBytes) {
      return fail('FIELD_TOO_LARGE', `${name} exceeds ${maxBytes} bytes`);
    }
    return { ok: true };
  };
}

export function validateTitle(v: unknown): Validation {
  if (typeof v !== 'string') return fail('INVALID_INPUT', 'title must be a string');
  if (v.trim().length === 0) return fail('INVALID_INPUT', 'title must be non-empty');
  if (v.length > MAX_TITLE_CHARS) return fail('TITLE_TOO_LARGE', `title exceeds ${MAX_TITLE_CHARS} chars`);
  return { ok: true };
}

export const validatePrompt = boundedStringValidator('prompt', MAX_PROMPT_BYTES, false);
export const validateDescription = boundedStringValidator('description', MAX_DESCRIPTION_BYTES, true);
export const validateSummary = boundedStringValidator('summary', MAX_SUMMARY_BYTES, true);
export const validateHandoff = boundedStringValidator('handoff', MAX_HANDOFF_BYTES, true);
export const validateShortString = (name: string, maxChars = 300) => (v: unknown): Validation => {
  if (typeof v !== 'string') return fail('INVALID_INPUT', `${name} must be a string`);
  if (v.length > maxChars) return fail('INVALID_INPUT', `${name} exceeds ${maxChars} chars`);
  return { ok: true };
};
export const validateStuckDetail = validateShortString('stuckDetail', MAX_STUCK_DETAIL_CHARS);
export const validateResumePrompt = validateShortString('suggestedResumePrompt', MAX_RESUME_PROMPT_CHARS);

export const validateStatus = enumValidator('status', GEMINI_TASK_STATUSES);
export const validatePriority = enumValidator('priority', GEMINI_TASK_PRIORITIES);
export const validateTargetRuntime = enumValidator('targetRuntime', GEMINI_TASK_TARGET_RUNTIMES);
export const validateGeminiMode = enumValidator('geminiMode', GEMINI_TASK_MODES);
export const validateSummarySource = enumValidator('lastSummarySource', GEMINI_TASK_SUMMARY_SOURCES);

export function validateTags(v: unknown): Validation {
  if (!Array.isArray(v)) return fail('INVALID_INPUT', 'tags must be an array of strings');
  if (v.length > MAX_TAGS) return fail('INVALID_INPUT', `tags exceeds max ${MAX_TAGS}`);
  for (const t of v) {
    if (typeof t !== 'string' || !t.trim() || t.length > MAX_TAG_CHARS) {
      return fail('INVALID_INPUT', `each tag must be a non-empty string ≤${MAX_TAG_CHARS} chars`);
    }
  }
  return { ok: true };
}

export function normalizeTags(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = s.split(',');
      }
    } else {
      list = s.split(',');
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const t = String(item ?? '').trim().toLowerCase().slice(0, MAX_TAG_CHARS);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function normalizeStringList(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) list = parsed;
        else list = [s];
      } catch {
        list = s.split('\n');
      }
    } else {
      list = s.includes('\n') ? s.split('\n') : s.split(',');
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const s = String(item ?? '').trim().slice(0, MAX_LIST_ITEM_CHARS);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

export function validateStringList(name: string) {
  return (v: unknown): Validation => {
    if (!Array.isArray(v)) return fail('INVALID_INPUT', `${name} must be an array of strings`);
    if (v.length > MAX_LIST_ITEMS) return fail('INVALID_INPUT', `${name} exceeds max ${MAX_LIST_ITEMS}`);
    for (const item of v) {
      if (typeof item !== 'string' || item.length > MAX_LIST_ITEM_CHARS) {
        return fail('INVALID_INPUT', `each ${name} entry must be a string ≤${MAX_LIST_ITEM_CHARS} chars`);
      }
    }
    return { ok: true };
  };
}

export function validateDependencies(v: unknown): Validation {
  if (!Array.isArray(v)) return fail('INVALID_INPUT', 'dependencies must be an array');
  if (v.length > MAX_DEPS) return fail('INVALID_INPUT', `dependencies exceeds max ${MAX_DEPS}`);
  for (const d of v) {
    if (!d || typeof d !== 'object') return fail('INVALID_INPUT', 'each dependency must be an object');
    const dep = d as Partial<GeminiTaskDep>;
    const vid = validateGeminiTaskId(String(dep.taskId ?? ''));
    if (!vid.ok) return fail('INVALID_INPUT', `dependency.taskId: ${vid.message}`);
    if (!(GEMINI_TASK_DEP_KINDS as readonly string[]).includes(String(dep.kind ?? ''))) {
      return fail(
        'INVALID_INPUT',
        `dependency.kind ${JSON.stringify(dep.kind)} must be one of: ${GEMINI_TASK_DEP_KINDS.join(', ')}`,
      );
    }
    if (
      dep.requiredStatus !== undefined &&
      !(GEMINI_TASK_DEP_REQUIRED as readonly string[]).includes(dep.requiredStatus)
    ) {
      return fail(
        'INVALID_INPUT',
        `dependency.requiredStatus ${JSON.stringify(dep.requiredStatus)} must be one of: ${GEMINI_TASK_DEP_REQUIRED.join(', ')}`,
      );
    }
    if (dep.note !== undefined && (typeof dep.note !== 'string' || dep.note.length > MAX_DEP_NOTE_CHARS)) {
      return fail('INVALID_INPUT', `dependency.note must be a string ≤${MAX_DEP_NOTE_CHARS} chars`);
    }
  }
  return { ok: true };
}

export function normalizeDependencies(raw: unknown): { ok: true; deps: GeminiTaskDep[] } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, deps: [] };
  let items: unknown[] = [];
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return { ok: true, deps: [] };
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        items = Array.isArray(parsed) ? parsed : [s];
      } catch {
        items = s.split(',').map((x) => x.trim()).filter(Boolean);
      }
    } else {
      items = s.split(',').map((x) => x.trim()).filter(Boolean);
    }
  } else {
    return { ok: false, message: 'dependsOn / dependencies must be an array of task IDs or dependency objects' };
  }

  const out: GeminiTaskDep[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let taskId = '';
    let kind: GeminiTaskDepKind = 'depends-on';
    let requiredStatus: GeminiTaskDepRequired | undefined;
    let note: string | undefined;

    if (typeof item === 'string') {
      taskId = item.trim();
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      taskId = String(obj.taskId ?? obj.id ?? obj.to ?? '').trim();
      if (obj.kind !== undefined) {
        const k = normalizeDepKind(obj.kind);
        if (!k) {
          return {
            ok: false,
            message: `dependency.kind ${JSON.stringify(obj.kind)} is not valid — must be one of: ${GEMINI_TASK_DEP_KINDS.join(', ')}`,
          };
        }
        kind = k;
      }
      if (obj.requiredStatus !== undefined) {
        const rs = String(obj.requiredStatus).trim().toLowerCase();
        if (!(GEMINI_TASK_DEP_REQUIRED as readonly string[]).includes(rs)) {
          return {
            ok: false,
            message: `dependency.requiredStatus ${JSON.stringify(obj.requiredStatus)} is not valid — must be one of: ${GEMINI_TASK_DEP_REQUIRED.join(', ')}`,
          };
        }
        requiredStatus = rs as GeminiTaskDepRequired;
      }
      if (typeof obj.note === 'string' && obj.note.trim()) {
        note = obj.note.trim().slice(0, MAX_DEP_NOTE_CHARS);
      }
    } else {
      return { ok: false, message: 'each dependency must be a task ID string or object' };
    }

    const vid = validateGeminiTaskId(taskId);
    if (!vid.ok) return { ok: false, message: vid.message };
    if (seen.has(taskId)) continue;
    seen.add(taskId);
    const dep: GeminiTaskDep = { taskId, kind };
    if (kind === 'depends-on' && requiredStatus) dep.requiredStatus = requiredStatus;
    if (note) dep.note = note;
    out.push(dep);
    if (out.length >= MAX_DEPS) break;
  }
  return { ok: true, deps: out };
}

export function validateAssignment(v: unknown): Validation {
  if (v === null) return { ok: true };
  if (!v || typeof v !== 'object') return fail('INVALID_INPUT', 'assignment must be an object or null');
  const a = v as Partial<GeminiTaskAssignment>;
  if (!(GEMINI_TASK_RUNTIMES as readonly string[]).includes(String(a.runtime ?? ''))) {
    return fail('INVALID_INPUT', `assignment.runtime must be one of: ${GEMINI_TASK_RUNTIMES.join(', ')}`);
  }
  if (typeof a.claimDigest !== 'string' || !/^[a-f0-9]{64}$/i.test(a.claimDigest)) {
    return fail('INVALID_INPUT', 'assignment.claimDigest must be a 64-char sha256 hex string');
  }
  if (typeof a.claimedAt !== 'number' || !Number.isFinite(a.claimedAt)) {
    return fail('INVALID_INPUT', 'assignment.claimedAt must be a finite number');
  }
  return { ok: true };
}

export function validateProgressPct(v: unknown): Validation {
  if (v === null) return { ok: true };
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
    return fail('INVALID_INPUT', 'progressPct must be null or a number between 0 and 100');
  }
  return { ok: true };
}

export function validateNullableTimestamp(name: string) {
  return (v: unknown): Validation => {
    if (v === null) return { ok: true };
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return fail('INVALID_INPUT', `${name} must be null or a finite timestamp`);
    }
    return { ok: true };
  };
}

export function validateUpdates(v: unknown): Validation {
  if (!Array.isArray(v)) return fail('INVALID_INPUT', 'updates must be an array');
  if (v.length > MAX_UPDATES) return fail('INVALID_INPUT', `updates exceeds max ${MAX_UPDATES}`);
  for (const item of v) {
    if (!item || typeof item !== 'object') return fail('INVALID_INPUT', 'each update must be an object');
    const u = item as Partial<GeminiTaskUpdate>;
    if (typeof u.at !== 'number' || !Number.isFinite(u.at)) return fail('INVALID_INPUT', 'update.at must be a number');
    if (!(GEMINI_TASK_UPDATE_SOURCES as readonly string[]).includes(String(u.source ?? ''))) {
      return fail('INVALID_INPUT', `update.source must be one of: ${GEMINI_TASK_UPDATE_SOURCES.join(', ')}`);
    }
    if (typeof u.by !== 'string') return fail('INVALID_INPUT', 'update.by must be a string');
  }
  return { ok: true };
}

export function validateRemoved(v: unknown): Validation {
  return typeof v === 'boolean' ? { ok: true } : fail('INVALID_INPUT', 'removed must be a boolean');
}

export function validateRequestId(v: unknown): Validation {
  if (typeof v !== 'string' || !REQUEST_ID_RE.test(v)) {
    return fail('INVALID_INPUT', `requestId must be ≤${MAX_REQUEST_ID_CHARS} chars of [A-Za-z0-9._:-]`);
  }
  return { ok: true };
}

export function validateRequestIdField(v: unknown): Validation {
  if (v === '') return { ok: true };
  return validateRequestId(v);
}

// ── Sub-Task Validation, Dependency DAG & Hydration ────────────────────────

const SUBTASK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function validateSubTaskId(id: string): Validation {
  if (typeof id !== 'string' || !SUBTASK_ID_RE.test(id)) {
    return fail(
      'INVALID_INPUT',
      `invalid subtask id "${id}" (want 1-32 chars [a-z0-9_-], starting with [a-z0-9])`,
    );
  }
  return { ok: true };
}

export function detectSubTaskCycle(subtasks: readonly Pick<GeminiSubTask, 'id' | 'dependsOn'>[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const st of subtasks) {
    adj.set(st.id, Array.isArray(st.dependsOn) ? st.dependsOn : []);
  }
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    stack.push(id);
    onStack.add(id);
    for (const dep of adj.get(id) ?? []) {
      if (dep === id) return [id, id];
      if (onStack.has(dep)) {
        const idx = stack.indexOf(dep);
        return [...stack.slice(idx), dep];
      }
      if (visited.has(dep) || !adj.has(dep)) continue;
      const hit = dfs(dep);
      if (hit) return hit;
    }
    stack.pop();
    onStack.delete(id);
    visited.add(id);
    return null;
  };

  for (const st of subtasks) {
    if (!visited.has(st.id)) {
      const hit = dfs(st.id);
      if (hit) return hit;
    }
  }
  return null;
}

export function validateSubTasksWithData(
  v: unknown,
): Validation | { ok: false; code: string; message: string; data?: unknown } {
  if (!Array.isArray(v)) return fail('INVALID_INPUT', 'subtasks must be an array');
  if (v.length > MAX_SUBTASKS) return fail('INVALID_INPUT', `subtasks exceeds max ${MAX_SUBTASKS}`);
  const ids = new Set<string>();
  for (const item of v) {
    if (!item || typeof item !== 'object') return fail('INVALID_INPUT', 'each subtask must be an object');
    const st = item as Partial<GeminiSubTask>;
    const vid = validateSubTaskId(String(st.id ?? ''));
    if (!vid.ok) return vid;
    if (ids.has(st.id!)) {
      return fail('INVALID_INPUT', `duplicate subtask id "${st.id}"`);
    }
    ids.add(st.id!);
    if (typeof st.title !== 'string' || !st.title.trim()) {
      return fail('INVALID_INPUT', `subtask "${st.id}" title must be a non-empty string`);
    }
    if (st.title.length > MAX_SUBTASK_TITLE_CHARS) {
      return fail('INVALID_INPUT', `subtask "${st.id}" title exceeds ${MAX_SUBTASK_TITLE_CHARS} chars`);
    }
    if (!(GEMINI_SUBTASK_STATUSES as readonly string[]).includes(String(st.status ?? ''))) {
      return fail(
        'INVALID_INPUT',
        `subtask "${st.id}" status ${JSON.stringify(st.status)} must be one of: ${GEMINI_SUBTASK_STATUSES.join(', ')}`,
      );
    }
    if (st.acceptance !== undefined && (typeof st.acceptance !== 'string' || st.acceptance.length > MAX_SUBTASK_ACCEPTANCE_CHARS)) {
      return fail('INVALID_INPUT', `subtask "${st.id}" acceptance must be a string ≤${MAX_SUBTASK_ACCEPTANCE_CHARS} chars`);
    }
    if (st.evidence !== undefined && (typeof st.evidence !== 'string' || st.evidence.length > MAX_SUBTASK_EVIDENCE_CHARS)) {
      return fail('INVALID_INPUT', `subtask "${st.id}" evidence must be a string ≤${MAX_SUBTASK_EVIDENCE_CHARS} chars`);
    }
    if (typeof st.required !== 'boolean') {
      return fail('INVALID_INPUT', `subtask "${st.id}" required must be a boolean`);
    }
    if (st.key !== undefined && typeof st.key !== 'boolean') {
      return fail('INVALID_INPUT', `subtask "${st.id}" key must be a boolean`);
    }
    if (st.origin !== undefined && !(GEMINI_SUBTASK_ORIGINS as readonly string[]).includes(st.origin)) {
      return fail('INVALID_INPUT', `subtask "${st.id}" origin must be one of: ${GEMINI_SUBTASK_ORIGINS.join(', ')}`);
    }
    if (!Array.isArray(st.dependsOn)) {
      return fail('INVALID_INPUT', `subtask "${st.id}" dependsOn must be an array`);
    }
  }
  for (const item of v as GeminiSubTask[]) {
    for (const dep of item.dependsOn) {
      if (dep === item.id) {
        return {
          ok: false,
          code: 'SUBTASK_SELF_DEPENDENCY',
          message: `subtask "${item.id}" cannot depend on itself`,
        };
      }
      if (!ids.has(dep)) {
        return {
          ok: false,
          code: 'SUBTASK_DEPENDENCY_NOT_FOUND',
          message: `subtask "${item.id}" depends on unknown subtask "${dep}"`,
        };
      }
    }
  }
  const cycle = detectSubTaskCycle(v as GeminiSubTask[]);
  if (cycle) {
    return {
      ok: false,
      code: 'SUBTASK_CYCLE_DETECTED',
      message: `subtask dependency cycle detected: ${cycle.join(' -> ')}`,
      data: { cycle },
    };
  }
  return { ok: true };
}

export function validateSubTasks(v: unknown): Validation {
  const r = validateSubTasksWithData(v);
  if (r.ok) return r;
  return { ok: false, code: r.code, message: r.message };
}

export function nextSubTaskId(used: ReadonlySet<string>): string {
  let n = 1;
  while (used.has(`st_${n}`)) n++;
  return `st_${n}`;
}

export function normalizeSubTasks(
  raw: unknown,
  opts: { defaultOrigin?: GeminiSubTaskOrigin; now?: number } = {},
): { ok: true; subtasks: GeminiSubTask[] } | { ok: false; code: string; message: string; data?: unknown } {
  if (raw === undefined || raw === null) return { ok: true, subtasks: [] };
  let items: unknown[] = [];
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return { ok: true, subtasks: [] };
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (!Array.isArray(parsed)) {
          return { ok: false, code: 'INVALID_INPUT', message: 'subtasks must be an array' };
        }
        items = parsed;
      } catch {
        return { ok: false, code: 'INVALID_INPUT', message: 'subtasks JSON string is invalid' };
      }
    } else {
      items = s.split('\n').map((line) => line.trim()).filter(Boolean);
    }
  } else {
    return { ok: false, code: 'INVALID_INPUT', message: 'subtasks must be an array of titles or objects' };
  }

  if (items.length > MAX_SUBTASKS) {
    return { ok: false, code: 'INVALID_INPUT', message: `subtasks exceeds max ${MAX_SUBTASKS}` };
  }

  const defaultOrigin: GeminiSubTaskOrigin = opts.defaultOrigin ?? 'author';
  const now = opts.now ?? Date.now();
  const used = new Set<string>();
  const out: GeminiSubTask[] = [];

  for (const item of items) {
    if (typeof item === 'string') {
      const title = item.trim().slice(0, MAX_SUBTASK_TITLE_CHARS);
      if (!title) continue;
      const id = nextSubTaskId(used);
      used.add(id);
      out.push({
        id,
        title,
        status: 'pending',
        dependsOn: [],
        required: true,
        key: false,
        origin: defaultOrigin,
        updatedAt: now,
      });
      continue;
    }
    if (!item || typeof item !== 'object') {
      return { ok: false, code: 'INVALID_INPUT', message: 'each subtask must be a string title or object' };
    }
    const obj = item as Record<string, unknown>;
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().toLowerCase() : '';
    const id = rawId || nextSubTaskId(used);
    const vid = validateSubTaskId(id);
    if (!vid.ok) return vid;
    if (used.has(id)) {
      return { ok: false, code: 'INVALID_INPUT', message: `duplicate subtask id "${id}"` };
    }
    used.add(id);

    const title = String(obj.title ?? '').trim().slice(0, MAX_SUBTASK_TITLE_CHARS);
    if (!title) {
      return { ok: false, code: 'INVALID_INPUT', message: `subtask "${id}" requires a non-empty title` };
    }

    let status: GeminiSubTaskStatus = 'pending';
    if (obj.status !== undefined && obj.status !== null && obj.status !== '') {
      const ns = normalizeSubTaskStatus(obj.status);
      if (!ns) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `subtask "${id}" status ${JSON.stringify(obj.status)} must be one of: ${GEMINI_SUBTASK_STATUSES.join(', ')}`,
        };
      }
      status = ns;
    }

    let dependsOn: string[] = [];
    if (obj.dependsOn !== undefined && obj.dependsOn !== null) {
      const depArr = Array.isArray(obj.dependsOn)
        ? obj.dependsOn
        : typeof obj.dependsOn === 'string' && obj.dependsOn.trim()
          ? obj.dependsOn.split(',')
          : [];
      const seenDep = new Set<string>();
      for (const d of depArr) {
        const clean = String(d ?? '').trim().toLowerCase();
        if (!clean || seenDep.has(clean)) continue;
        seenDep.add(clean);
        dependsOn.push(clean);
      }
    }

    const origin: GeminiSubTaskOrigin =
      obj.origin === 'author' || obj.origin === 'ai-decomposed' ? obj.origin : defaultOrigin;
    const required = obj.required === undefined ? true : Boolean(obj.required);
    const key = obj.key === undefined ? false : Boolean(obj.key);
    const acceptance =
      typeof obj.acceptance === 'string' && obj.acceptance.trim()
        ? obj.acceptance.trim().slice(0, MAX_SUBTASK_ACCEPTANCE_CHARS)
        : undefined;
    const evidence =
      typeof obj.evidence === 'string' && obj.evidence.trim()
        ? obj.evidence.trim().slice(0, MAX_SUBTASK_EVIDENCE_CHARS)
        : undefined;
    const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : now;

    out.push({
      id,
      title,
      ...(acceptance !== undefined ? { acceptance } : {}),
      status,
      dependsOn,
      required,
      key,
      origin,
      ...(evidence !== undefined ? { evidence } : {}),
      updatedAt,
    });
  }

  const check = validateSubTasksWithData(out);
  if (!check.ok) return check;
  return { ok: true, subtasks: out };
}

export function isSubTaskDepSatisfied(depStatus: GeminiSubTaskStatus | undefined): boolean {
  return depStatus === 'completed' || depStatus === 'skipped';
}

export function checkSubTaskCompletionDependencies(
  subtasks: readonly GeminiSubTask[],
  completedIds?: ReadonlySet<string>,
): { ok: true } | { ok: false; code: 'SUBTASK_DEPENDENCIES_UNMET'; message: string; data: { subtaskId: string; unmetDeps: string[] } } {
  const byId = new Map<string, GeminiSubTask>();
  for (const st of subtasks) byId.set(st.id, st);
  for (const st of subtasks) {
    if (st.status !== 'completed') continue;
    if (completedIds && !completedIds.has(st.id)) continue;
    const unmet = st.dependsOn.filter((depId) => !isSubTaskDepSatisfied(byId.get(depId)?.status));
    if (unmet.length > 0) {
      return {
        ok: false,
        code: 'SUBTASK_DEPENDENCIES_UNMET',
        message: `subtask "${st.id}" (${st.title}) cannot be marked completed while upstream subtask dependencies are unmet: ${unmet.join(', ')}`,
        data: { subtaskId: st.id, unmetDeps: unmet },
      };
    }
  }
  return { ok: true };
}

export function mergeSubTaskUpdates(
  existing: readonly GeminiSubTask[],
  updates: ReadonlyArray<Partial<GeminiSubTask> & { id?: string }>,
  opts: {
    defaultOrigin: GeminiSubTaskOrigin;
    allowModifyAuthorRequired: boolean;
    enforceCompletionDeps?: boolean;
    now: number;
  },
): { ok: true; subtasks: GeminiSubTask[] } | { ok: false; code: string; message: string; data?: unknown } {
  const next: GeminiSubTask[] = existing.map((s) => ({ ...s, dependsOn: [...s.dependsOn] }));
  const idxById = new Map<string, number>();
  const used = new Set<string>();
  next.forEach((s, i) => {
    idxById.set(s.id, i);
    used.add(s.id);
  });
  const newlyCompleted = new Set<string>();

  for (const raw of updates) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, code: 'INVALID_INPUT', message: 'each subtaskUpdate must be an object' };
    }
    const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().toLowerCase() : '';
    const existingIdx = rawId ? idxById.get(rawId) : undefined;

    let nextStatus: GeminiSubTaskStatus | undefined;
    if (raw.status !== undefined) {
      const ns = normalizeSubTaskStatus(raw.status);
      if (!ns) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `subtask status ${JSON.stringify(raw.status)} must be one of: ${GEMINI_SUBTASK_STATUSES.join(', ')}`,
        };
      }
      nextStatus = ns;
    }

    let nextDependsOn: string[] | undefined;
    if (raw.dependsOn !== undefined) {
      const depSource = raw.dependsOn as unknown;
      const depArr = Array.isArray(depSource)
        ? depSource
        : typeof depSource === 'string' && depSource.trim()
          ? depSource.split(',')
          : [];
      const seenDep = new Set<string>();
      nextDependsOn = [];
      for (const d of depArr) {
        const clean = String(d ?? '').trim().toLowerCase();
        if (!clean || seenDep.has(clean)) continue;
        seenDep.add(clean);
        nextDependsOn.push(clean);
      }
    }

    if (existingIdx !== undefined) {
      const prev = next[existingIdx];
      const isProtectedAuthorReq = prev.origin !== 'ai-decomposed' && prev.required !== false;
      if (!opts.allowModifyAuthorRequired && isProtectedAuthorReq && raw.required === false) {
        return {
          ok: false,
          code: 'REQUIRED_SUBTASK_PROTECTED',
          message: `cannot mark author-required subtask "${prev.id}" (${prev.title}) as optional`,
        };
      }
      const updated: GeminiSubTask = {
        ...prev,
        ...(typeof raw.title === 'string' && raw.title.trim()
          ? { title: raw.title.trim().slice(0, MAX_SUBTASK_TITLE_CHARS) }
          : {}),
        ...(raw.acceptance !== undefined
          ? raw.acceptance && String(raw.acceptance).trim()
            ? { acceptance: String(raw.acceptance).trim().slice(0, MAX_SUBTASK_ACCEPTANCE_CHARS) }
            : {}
          : {}),
        ...(nextStatus !== undefined ? { status: nextStatus } : {}),
        ...(nextDependsOn !== undefined ? { dependsOn: nextDependsOn } : {}),
        ...(raw.required !== undefined ? { required: Boolean(raw.required) } : {}),
        ...(raw.key !== undefined ? { key: Boolean(raw.key) } : {}),
        ...(raw.evidence !== undefined
          ? raw.evidence && String(raw.evidence).trim()
            ? { evidence: String(raw.evidence).trim().slice(0, MAX_SUBTASK_EVIDENCE_CHARS) }
            : {}
          : {}),
        updatedAt: opts.now,
      };
      if (raw.acceptance === '') delete updated.acceptance;
      if (raw.evidence === '') delete updated.evidence;
      next[existingIdx] = updated;
      if (prev.status !== 'completed' && updated.status === 'completed') {
        newlyCompleted.add(updated.id);
      }
    } else {
      const id = rawId || nextSubTaskId(used);
      const vid = validateSubTaskId(id);
      if (!vid.ok) return vid;
      const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, MAX_SUBTASK_TITLE_CHARS) : '';
      if (!title) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `subtask "${id}" does not exist and title is required to create it`,
        };
      }
      if (next.length >= MAX_SUBTASKS) {
        return { ok: false, code: 'INVALID_INPUT', message: `subtasks exceeds max ${MAX_SUBTASKS}` };
      }
      const created: GeminiSubTask = {
        id,
        title,
        ...(typeof raw.acceptance === 'string' && raw.acceptance.trim()
          ? { acceptance: raw.acceptance.trim().slice(0, MAX_SUBTASK_ACCEPTANCE_CHARS) }
          : {}),
        status: nextStatus ?? 'pending',
        dependsOn: nextDependsOn ?? [],
        required: raw.required === undefined ? true : Boolean(raw.required),
        key: raw.key === undefined ? false : Boolean(raw.key),
        origin: raw.origin === 'author' || raw.origin === 'ai-decomposed' ? raw.origin : opts.defaultOrigin,
        ...(typeof raw.evidence === 'string' && raw.evidence.trim()
          ? { evidence: raw.evidence.trim().slice(0, MAX_SUBTASK_EVIDENCE_CHARS) }
          : {}),
        updatedAt: opts.now,
      };
      idxById.set(id, next.length);
      used.add(id);
      next.push(created);
      if (created.status === 'completed') newlyCompleted.add(created.id);
    }
  }

  const check = validateSubTasksWithData(next);
  if (!check.ok) return check;
  if (opts.enforceCompletionDeps !== false && newlyCompleted.size > 0) {
    const depCheck = checkSubTaskCompletionDependencies(next, newlyCompleted);
    if (!depCheck.ok) return depCheck;
  }
  return { ok: true, subtasks: next };
}

export function hydrateSubTasks(rawSubtasks: readonly GeminiSubTask[] | undefined | null): {
  subtasks: HydratedSubTask[];
  summary: SubTaskSummary;
} {
  const list = Array.isArray(rawSubtasks) ? rawSubtasks : [];
  const byId = new Map<string, GeminiSubTask>();
  for (const st of list) byId.set(st.id, st);

  let completed = 0;
  let inProgress = 0;
  let pendingReady = 0;
  let blocked = 0;
  let failed = 0;
  let skipped = 0;
  let requiredTotal = 0;
  let keyTotal = 0;
  let keyRemaining = 0;
  const incompleteRequired: SubTaskSummary['incompleteRequired'] = [];
  const nextReadyIds: string[] = [];

  const hydrated: HydratedSubTask[] = list.map((st) => {
    const deps: string[] = Array.isArray(st.dependsOn) ? st.dependsOn : [];
    const unmetDeps = deps.filter((depId: string) => !isSubTaskDepSatisfied(byId.get(depId)?.status));
    const ready = st.status === 'pending' && unmetDeps.length === 0;
    const effectiveBlocked = st.status === 'blocked' || (st.status === 'pending' && unmetDeps.length > 0);
    const isRequired = st.required !== false;
    const isKey = Boolean(st.key);

    if (st.status === 'completed') completed++;
    else if (st.status === 'skipped') skipped++;
    else if (st.status === 'failed') failed++;
    else if (st.status === 'in_progress') inProgress++;
    else if (effectiveBlocked) blocked++;
    else if (ready) {
      pendingReady++;
      nextReadyIds.push(st.id);
    }

    if (isRequired) {
      requiredTotal++;
      if (!isSubTaskDepSatisfied(st.status)) {
        incompleteRequired.push({ id: st.id, title: st.title, status: st.status, key: isKey });
      }
    }
    if (isKey) {
      keyTotal++;
      if (!isSubTaskDepSatisfied(st.status)) keyRemaining++;
    }

    return {
      ...st,
      dependsOn: deps,
      required: isRequired,
      key: isKey,
      unmetDeps,
      ready,
      effectiveBlocked,
    };
  });

  const total = list.length;
  const percentComplete = total === 0 ? null : Math.round(((completed + skipped) / total) * 100);
  return {
    subtasks: hydrated,
    summary: {
      total,
      completed,
      inProgress,
      pendingReady,
      blocked,
      failed,
      skipped,
      requiredTotal,
      requiredRemaining: incompleteRequired.length,
      keyTotal,
      keyRemaining,
      percentComplete,
      incompleteRequired,
      nextReadyIds,
    },
  };
}

export function pickKeySubTaskPreviews(hydrated: readonly HydratedSubTask[], limit = 3): KeySubTaskPreview[] {
  const unfinishedKey = hydrated.filter((s) => s.key && !isSubTaskDepSatisfied(s.status));
  const pool =
    unfinishedKey.length > 0
      ? unfinishedKey
      : hydrated.filter((s) => s.required && !isSubTaskDepSatisfied(s.status) && (s.status === 'in_progress' || s.ready));
  return pool.slice(0, limit).map((s) => ({
    id: s.id,
    title: s.title,
    status: s.status,
    required: s.required,
    ready: s.ready,
  }));
}

export function appendCapped<T>(arr: readonly T[], entry: T, cap: number): T[] {
  return [...arr, entry].slice(-cap);
}

// ── Idempotency & Duplicate Detection ──────────────────────────────────────

export function normalizeTitleKey(title: unknown): string {
  return String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with',
  'is', 'are', 'be', 'not', 'so', 'at', 'by', 'it', 'that', 'this',
]);

const stem = (t: string): string => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);

function titleTokens(title: unknown): Set<string> {
  return new Set(
    normalizeTitleKey(title)
      .split(' ')
      .filter((t) => t.length > 1 && !STOPWORDS.has(t))
      .map(stem),
  );
}

export function titleSimilarity(a: unknown, b: unknown): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  if (shared === 0) return 0;
  const dice = (2 * shared) / (ta.size + tb.size);
  const overlap = shared / Math.min(ta.size, tb.size);
  return Math.max(dice, overlap);
}

export function findIdempotentMatch(
  docs: readonly GeminiTaskDoc[],
  input: { requestId?: string; title: string; prompt?: string; now: number },
): { doc: GeminiTaskDoc; reason: 'requestId' | 'exact-repeat' } | null {
  if (input.requestId) {
    const hit = docs.find((d) => d.requestId && d.requestId === input.requestId);
    if (hit) return { doc: hit, reason: 'requestId' };
  }
  const titleKey = normalizeTitleKey(input.title);
  const promptTrim = (input.prompt ?? '').trim();
  const hit = docs.find(
    (d) =>
      !d.removed &&
      input.now - d.createdAt <= DUPLICATE_WINDOW_MS &&
      normalizeTitleKey(d.title) === titleKey &&
      d.prompt.trim() === promptTrim,
  );
  return hit ? { doc: hit, reason: 'exact-repeat' } : null;
}

export function findPossibleDuplicates(
  docs: readonly GeminiTaskDoc[],
  title: string,
): Array<{ id: string; title: string; score: number }> {
  const ta = titleTokens(title);
  const scored: Array<{ id: string; title: string; score: number }> = [];
  for (const d of docs) {
    if (d.removed) continue;
    const tb = titleTokens(d.title);
    let shared = 0;
    for (const t of ta) if (tb.has(t)) shared++;
    if (shared < MIN_SHARED_TITLE_TOKENS) continue;
    const score = titleSimilarity(title, d.title);
    if (score >= DUPLICATE_SIMILARITY) scored.push({ id: d.name, title: d.title, score: Number(score.toFixed(2)) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, MAX_DUPLICATE_HINTS);
}

// ── DAG, Readiness & Cycle Detection ───────────────────────────────────────

export function refuseSelfDependencies(name: string, next: GeminiTaskState): Validation {
  if (next.dependencies.some((d) => d.taskId === name)) {
    return fail('SELF_DEPENDENCY', `task ${name} cannot depend on itself`);
  }
  return { ok: true };
}

/**
 * Check whether setting `candidateDeps` on `fromId` introduces a self-edge or
 * cycle across directed dependency edges (`depends-on` and `soft-depends-on`).
 * Returns the cycle path array if a cycle is detected, or `null` if acyclic.
 */
export function detectDependencyCycle(
  docs: readonly GeminiTaskDoc[],
  fromId: string,
  candidateDeps: readonly GeminiTaskDep[],
): string[] | null {
  const adj = new Map<string, string[]>();
  for (const d of docs) {
    if (d.removed) continue;
    adj.set(
      d.name,
      d.dependencies
        .filter((dep) => dep.kind === 'depends-on' || dep.kind === 'soft-depends-on')
        .map((dep) => dep.taskId),
    );
  }
  adj.set(
    fromId,
    candidateDeps
      .filter((dep) => dep.kind === 'depends-on' || dep.kind === 'soft-depends-on')
      .map((dep) => dep.taskId),
  );

  // Quick self-edge check
  if ((adj.get(fromId) ?? []).includes(fromId)) {
    return [fromId, fromId];
  }

  const stack: string[] = [fromId];
  const onStack = new Set<string>([fromId]);
  const visited = new Set<string>();

  const dfs = (node: string): string[] | null => {
    for (const nxt of adj.get(node) ?? []) {
      if (onStack.has(nxt)) {
        const idx = stack.indexOf(nxt);
        return [...stack.slice(idx), nxt];
      }
      if (visited.has(nxt)) continue;
      stack.push(nxt);
      onStack.add(nxt);
      const hit = dfs(nxt);
      if (hit) return hit;
      stack.pop();
      onStack.delete(nxt);
      visited.add(nxt);
    }
    return null;
  };

  return dfs(fromId);
}

export function isDependencySatisfied(dep: GeminiTaskDep, upstream: GeminiTaskDoc | undefined): boolean {
  if (dep.kind === 'relates-to' || dep.kind === 'soft-depends-on') return true;
  if (!upstream || upstream.removed) return false;
  const req = dep.requiredStatus ?? 'completed';
  if (req === 'any-report') {
    return (
      upstream.status === 'completed' ||
      upstream.summary.trim().length > 0 ||
      upstream.updates.some((u) => u.source === 'self-report' || u.source === 'scheduler-summary')
    );
  }
  return upstream.status === 'completed';
}

export interface HydratedDependency {
  taskId: string;
  kind: GeminiTaskDepKind;
  requiredStatus: GeminiTaskDepRequired;
  note?: string;
  exists: boolean;
  removed: boolean;
  satisfied: boolean;
  title: string | null;
  status: GeminiTaskStatus | 'missing';
  phase: string;
  progressPct: number | null;
  summary: string;
  handoff: string;
  artifacts: string[];
  commits: string[];
  filesChanged: string[];
  lastSelfReportAt: number | null;
  lastSummaryAt: number | null;
  updatedAt: number | null;
}

export interface BlockedByEntry {
  taskId: string;
  title: string;
  status: GeminiTaskStatus | 'missing';
  requiredStatus: GeminiTaskDepRequired;
  summary: string;
  handoff: string;
}

export interface DependentEntry {
  taskId: string;
  title: string;
  status: GeminiTaskStatus;
  kind: GeminiTaskDepKind;
  note?: string;
}

export interface TaskReadiness {
  ready: boolean;
  blockedBy: BlockedByEntry[];
  dependencies: HydratedDependency[];
  dependents: DependentEntry[];
  exclusiveConflict: { taskId: string; title: string; status: GeminiTaskStatus } | null;
}

export function computeTaskReadiness(doc: GeminiTaskDoc, allDocs: readonly GeminiTaskDoc[]): TaskReadiness {
  const byId = new Map<string, GeminiTaskDoc>();
  for (const d of allDocs) byId.set(d.name, d);

  const dependencies: HydratedDependency[] = doc.dependencies.map((dep) => {
    const up = byId.get(dep.taskId);
    const req: GeminiTaskDepRequired = dep.requiredStatus ?? 'completed';
    const satisfied = isDependencySatisfied(dep, up);
    if (!up) {
      return {
        taskId: dep.taskId,
        kind: dep.kind,
        requiredStatus: req,
        ...(dep.note ? { note: dep.note } : {}),
        exists: false,
        removed: false,
        satisfied,
        title: null,
        status: 'missing',
        phase: '',
        progressPct: null,
        summary: '',
        handoff: '',
        artifacts: [],
        commits: [],
        filesChanged: [],
        lastSelfReportAt: null,
        lastSummaryAt: null,
        updatedAt: null,
      };
    }
    return {
      taskId: dep.taskId,
      kind: dep.kind,
      requiredStatus: req,
      ...(dep.note ? { note: dep.note } : {}),
      exists: true,
      removed: up.removed,
      satisfied,
      title: up.title,
      status: up.status,
      phase: up.phase,
      progressPct: up.progressPct,
      summary: up.summary,
      handoff: up.handoff,
      artifacts: up.artifacts,
      commits: up.commits,
      filesChanged: up.filesChanged,
      lastSelfReportAt: up.lastSelfReportAt,
      lastSummaryAt: up.lastSummaryAt,
      updatedAt: up.updatedAt,
    };
  });

  const blockedBy: BlockedByEntry[] = dependencies
    .filter((d) => d.kind === 'depends-on' && !d.satisfied)
    .map((d) => ({
      taskId: d.taskId,
      title: d.title ?? `(missing ${d.taskId})`,
      status: d.status,
      requiredStatus: d.requiredStatus,
      summary: d.summary,
      handoff: d.handoff,
    }));

  const dependents: DependentEntry[] = [];
  for (const other of allDocs) {
    if (other.removed || other.name === doc.name) continue;
    for (const dep of other.dependencies) {
      if (dep.taskId === doc.name) {
        dependents.push({
          taskId: other.name,
          title: other.title,
          status: other.status,
          kind: dep.kind,
          ...(dep.note ? { note: dep.note } : {}),
        });
      }
    }
  }

  let exclusiveConflict: TaskReadiness['exclusiveConflict'] = null;
  if (doc.exclusiveKey && doc.exclusiveKey.trim()) {
    const key = doc.exclusiveKey.trim();
    const conflict = allDocs.find(
      (other) =>
        !other.removed &&
        other.name !== doc.name &&
        other.exclusiveKey.trim() === key &&
        (other.status === 'running' || other.status === 'waiting_for_user'),
    );
    if (conflict) {
      exclusiveConflict = { taskId: conflict.name, title: conflict.title, status: conflict.status };
    }
  }

  const ready =
    !doc.removed &&
    doc.status === 'pending' &&
    blockedBy.length === 0 &&
    !exclusiveConflict;

  return { ready, blockedBy, dependencies, dependents, exclusiveConflict };
}

export const AUTO_BLOCKED_PHASES = [
  'waiting-on-dependencies',
  'blocked-by-failed-dependency',
  'waiting-on-exclusive-lock',
] as const;

export interface AutoDependencyStateDecision {
  action: 'none' | 'block' | 'unblock' | 'refresh-blockers';
  targetStatus: GeminiTaskStatus;
  targetPhase: string;
  targetBlockers: string[];
  reason: string;
}

/**
 * Pure state-transition evaluator for unassigned `pending`/`blocked` tasks.
 * Keeps `status`, `phase`, and `blockers` automatically synchronized with upstream
 * dependency satisfaction and active `exclusiveKey` locks.
 */
export function evaluateAutoDependencyState(
  doc: GeminiTaskDoc,
  allDocs: readonly GeminiTaskDoc[],
): AutoDependencyStateDecision {
  const noop: AutoDependencyStateDecision = {
    action: 'none',
    targetStatus: doc.status,
    targetPhase: doc.phase,
    targetBlockers: doc.blockers,
    reason: '',
  };
  if (doc.removed || doc.assignment || (doc.status !== 'pending' && doc.status !== 'blocked')) {
    return noop;
  }

  const readiness = computeTaskReadiness({ ...doc, status: 'pending' }, allDocs);
  if (readiness.blockedBy.length > 0 || readiness.exclusiveConflict !== null) {
    const hasFailedUpstream = readiness.blockedBy.some(
      (b) => b.status === 'failed' || b.status === 'cancelled' || b.status === 'missing',
    );
    const targetPhase = hasFailedUpstream
      ? 'blocked-by-failed-dependency'
      : readiness.blockedBy.length > 0
        ? 'waiting-on-dependencies'
        : 'waiting-on-exclusive-lock';
    const targetBlockers: string[] = [];
    for (const b of readiness.blockedBy) {
      if (b.status === 'failed' || b.status === 'cancelled' || b.status === 'missing') {
        targetBlockers.push(`Upstream dependency ${b.taskId} (${b.status}): ${b.title}`);
      } else {
        targetBlockers.push(
          `Waiting on dependency ${b.taskId} (${b.status}, needs ${b.requiredStatus}): ${b.title}`,
        );
      }
    }
    if (readiness.exclusiveConflict) {
      const c = readiness.exclusiveConflict;
      targetBlockers.push(
        `Waiting on exclusive resource "${doc.exclusiveKey}" held by ${c.taskId} (${c.status}): ${c.title}`,
      );
    }
    const reason = targetBlockers.join('; ');
    if (doc.status !== 'blocked') {
      return { action: 'block', targetStatus: 'blocked', targetPhase, targetBlockers, reason };
    }
    if (doc.phase !== targetPhase || !jsonEq(doc.blockers, targetBlockers)) {
      return { action: 'refresh-blockers', targetStatus: 'blocked', targetPhase, targetBlockers, reason };
    }
    return noop;
  }

  const depManaged =
    doc.dependencies.some((d) => d.kind === 'depends-on') ||
    doc.exclusiveKey.trim().length > 0 ||
    (AUTO_BLOCKED_PHASES as readonly string[]).includes(doc.phase);
  if (doc.status === 'blocked' && depManaged) {
    return {
      action: 'unblock',
      targetStatus: 'pending',
      targetPhase: 'ready',
      targetBlockers: [],
      reason: 'All upstream dependencies and resource locks satisfied',
    };
  }
  return noop;
}

// ── Sanitization & API Serialization ───────────────────────────────────────

export function sanitizeAssignment(a: GeminiTaskAssignment | null | undefined): PublicGeminiTaskAssignment | null {
  if (!a || typeof a !== 'object') return null;
  const copy = { ...a } as Record<string, unknown>;
  delete copy.claimDigest;
  delete copy.ownerTokenHash;
  return copy as PublicGeminiTaskAssignment;
}

function sanitizeHistoryState(state: GeminiTaskState): Omit<GeminiTaskState, 'assignment'> & { assignment: PublicGeminiTaskAssignment | null } {
  return {
    ...state,
    assignment: sanitizeAssignment(state.assignment),
  };
}

export function sanitizeHistory(history: readonly GeminiTaskChange[]): Array<{
  rev: number;
  at: number;
  actor: GeminiTaskChange['actor'];
  changes: Record<string, { from: unknown; to: unknown }>;
  state: ReturnType<typeof sanitizeHistoryState>;
}> {
  return history.map((h) => {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [k, v] of Object.entries(h.changes || {})) {
      if (k === 'assignment') {
        const scrub = (x: unknown) =>
          x && typeof x === 'object' ? sanitizeAssignment(x as GeminiTaskAssignment) : x;
        changes[k] = { from: scrub(v.from), to: scrub(v.to) };
      } else {
        changes[k] = v;
      }
    }
    return {
      rev: h.rev,
      at: h.at,
      actor: h.actor,
      changes,
      state: sanitizeHistoryState(h.state),
    };
  });
}

export function toListRow(doc: GeminiTaskDoc, allDocs: readonly GeminiTaskDoc[]) {
  const readiness = computeTaskReadiness(doc, allDocs);
  const { subtasks: hSubs, summary: subtaskSummary } = hydrateSubTasks(doc.subtasks);
  const keySubtasks = pickKeySubTaskPreviews(hSubs, 3);
  const summaryExcerpt = doc.summary.length > 300 ? `${doc.summary.slice(0, 299)}…` : doc.summary;
  return {
    id: doc.name,
    rev: doc.rev,
    title: doc.title,
    status: doc.status,
    priority: doc.priority,
    ready: readiness.ready,
    project: doc.project,
    repo: doc.repo,
    branch: doc.branch,
    targetNode: doc.targetNode,
    targetRuntime: doc.targetRuntime,
    preferredAccount: doc.preferredAccount,
    geminiMode: doc.geminiMode,
    connectorMention: doc.connectorMention,
    backlogId: doc.backlogId,
    parallelGroup: doc.parallelGroup,
    exclusiveKey: doc.exclusiveKey,
    tags: doc.tags,
    assignment: sanitizeAssignment(doc.assignment),
    phase: doc.phase,
    progressPct: doc.progressPct,
    summaryExcerpt,
    hasHandoff: Boolean(doc.handoff.trim()),
    blockedByCount: readiness.blockedBy.length,
    blockedByIds: readiness.blockedBy.map((b) => b.taskId),
    exclusiveConflict: readiness.exclusiveConflict,
    dependenciesCount: doc.dependencies.length,
    dependentsCount: readiness.dependents.length,
    subtaskSummary,
    subtasksCount: subtaskSummary.total,
    subtasksCompleted: subtaskSummary.completed,
    requiredSubtasksRemaining: subtaskSummary.requiredRemaining,
    keySubtasks,
    lastSelfReportAt: doc.lastSelfReportAt,
    lastSummaryAt: doc.lastSummaryAt,
    lastSummarySource: doc.lastSummarySource,
    progressState: doc.progressState ?? 'unknown',
    stuckReason: doc.stuckReason ?? 'none',
    stuckDetail: doc.stuckDetail ?? '',
    resumable: Boolean(doc.resumable),
    suggestedResumeStrategy: doc.suggestedResumeStrategy ?? 'none',
    suggestedResumePrompt: doc.suggestedResumePrompt ?? '',
    stuckDetectedAt: doc.stuckDetectedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    removed: doc.removed,
  };
}

export function toApiTask(
  doc: GeminiTaskDoc,
  allDocs: readonly GeminiTaskDoc[],
  opts: { includeHistory?: boolean; updatesLimit?: number } = {},
) {
  const readiness = computeTaskReadiness(doc, allDocs);
  const { subtasks, summary: subtaskSummary } = hydrateSubTasks(doc.subtasks);
  const updatesLimit =
    typeof opts.updatesLimit === 'number' && opts.updatesLimit > 0 ? opts.updatesLimit : doc.updates.length;
  const updates = doc.updates.slice(-updatesLimit);
  return {
    id: doc.name,
    rev: doc.rev,
    title: doc.title,
    prompt: doc.prompt,
    description: doc.description,
    status: doc.status,
    priority: doc.priority,
    ready: readiness.ready,
    tags: doc.tags,
    project: doc.project,
    repo: doc.repo,
    branch: doc.branch,
    targetNode: doc.targetNode,
    targetRuntime: doc.targetRuntime,
    preferredAccount: doc.preferredAccount,
    geminiMode: doc.geminiMode,
    model: doc.model,
    thinkingLevel: doc.thinkingLevel,
    connectorMention: doc.connectorMention,
    backlogId: doc.backlogId,
    parallelGroup: doc.parallelGroup,
    exclusiveKey: doc.exclusiveKey,
    assignment: sanitizeAssignment(doc.assignment),
    phase: doc.phase,
    progressPct: doc.progressPct,
    summary: doc.summary,
    handoff: doc.handoff,
    artifacts: doc.artifacts,
    commits: doc.commits,
    filesChanged: doc.filesChanged,
    blockers: doc.blockers,
    nextSteps: doc.nextSteps,
    lastSelfReportAt: doc.lastSelfReportAt,
    lastSummaryAt: doc.lastSummaryAt,
    lastSummarySource: doc.lastSummarySource,
    progressState: doc.progressState ?? 'unknown',
    stuckReason: doc.stuckReason ?? 'none',
    stuckDetail: doc.stuckDetail ?? '',
    resumable: Boolean(doc.resumable),
    suggestedResumeStrategy: doc.suggestedResumeStrategy ?? 'none',
    suggestedResumePrompt: doc.suggestedResumePrompt ?? '',
    stuckDetectedAt: doc.stuckDetectedAt ?? null,
    updatesCount: doc.updates.length,
    updates,
    dependencies: readiness.dependencies,
    dependents: readiness.dependents,
    blockedBy: readiness.blockedBy,
    exclusiveConflict: readiness.exclusiveConflict,
    readiness,
    subtasks,
    subtaskSummary,
    createdBy: doc.createdBy,
    lastUpdatedBy: doc.lastUpdatedBy,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    removed: doc.removed,
    ...(opts.includeHistory ? { history: sanitizeHistory(doc.history) } : {}),
  };
}

export function buildGeminiTaskGraph(
  docs: readonly GeminiTaskDoc[],
  opts: { includeRemoved?: boolean } = {},
) {
  const active = docs.filter((d) => opts.includeRemoved || !d.removed);
  const includedIds = new Set(active.map((d) => d.name));
  const nodes = active.map((d) => {
    const r = computeTaskReadiness(d, docs);
    const { summary: st } = hydrateSubTasks(d.subtasks);
    return {
      id: d.name,
      title: d.title,
      status: d.status,
      priority: d.priority,
      ready: r.ready,
      runtime: d.assignment?.runtime ?? (d.targetRuntime === 'any' ? null : d.targetRuntime),
      account: d.assignment?.account ?? (d.preferredAccount || null),
      project: d.project || d.repo || null,
      parallelGroup: d.parallelGroup || null,
      exclusiveKey: d.exclusiveKey || null,
      progressPct: d.progressPct,
      blockedByCount: r.blockedBy.length,
      dependentsCount: r.dependents.length,
      subtasksTotal: st.total,
      subtasksCompleted: st.completed,
      requiredSubtasksRemaining: st.requiredRemaining,
      keySubtasksCount: st.keyTotal,
      updatedAt: d.updatedAt,
      removed: d.removed,
    };
  });
  const edges: Array<{ from: string; to: string; kind: GeminiTaskDepKind; requiredStatus?: GeminiTaskDepRequired; note?: string; satisfied: boolean }> = [];
  for (const d of active) {
    const r = computeTaskReadiness(d, docs);
    for (const dep of r.dependencies) {
      if (!includedIds.has(dep.taskId)) continue;
      edges.push({
        from: d.name,
        to: dep.taskId,
        kind: dep.kind,
        ...(dep.kind === 'depends-on' ? { requiredStatus: dep.requiredStatus } : {}),
        ...(dep.note ? { note: dep.note } : {}),
        satisfied: dep.satisfied,
      });
    }
  }
  return { nodes, edges };
}

// ── Priority Sorting ───────────────────────────────────────────────────────

const PRIORITY_RANK: Record<GeminiTaskPriority, number> = {
  critical: 0,
  high: 1,
  med: 2,
  low: 3,
};

export function compareTasksByPriority(a: GeminiTaskDoc, b: GeminiTaskDoc): number {
  const pa = PRIORITY_RANK[a.priority] ?? 9;
  const pb = PRIORITY_RANK[b.priority] ?? 9;
  if (pa !== pb) return pa - pb;
  return a.createdAt - b.createdAt;
}

// ── Prompt Builders & Summary Parser ───────────────────────────────────────

export function buildGeminiTaskLaunchPrompt(
  task: GeminiTaskDoc,
  ownerToken: string,
  readiness: TaskReadiness,
): string {
  const lines: string[] = [
    `Please call \`bootstrap()\` first, then work on this task end-to-end:`,
    '',
    `**${task.title}**`,
    `- Task: \`${task.name}\` · Update key: \`${ownerToken}\``,
  ];
  const targetParts = [
    task.targetNode ? `node=${task.targetNode}` : '',
    task.repo ? `repo=${task.repo}` : '',
    task.project ? `project=${task.project}` : '',
    task.branch ? `branch=${task.branch}` : '',
  ].filter(Boolean);
  if (targetParts.length > 0) {
    lines.push(`- Target: ${targetParts.join(' · ')}`);
  }
  if (task.backlogId) lines.push(`- Related backlog item: \`${task.backlogId}\``);
  if (task.parallelGroup) lines.push(`- Parallel track: \`${task.parallelGroup}\``);
  if (task.exclusiveKey) lines.push(`- Shared resource scope: \`${task.exclusiveKey}\``);

  lines.push('', task.prompt.trim());

  const { subtasks: hSubs, summary: stSummary } = hydrateSubTasks(task.subtasks);
  if (hSubs.length > 0) {
    lines.push(
      '',
      `Sub-task checklist & dependencies (${stSummary.completed}/${stSummary.total} completed, ${stSummary.requiredRemaining} required remaining):`,
    );
    for (const st of hSubs) {
      const tags = [
        st.key ? '[KEY]' : '',
        st.required ? '[required]' : '[optional]',
        st.dependsOn.length > 0 ? `after: ${st.dependsOn.join(', ')}` : '',
      ].filter(Boolean).join(' ');
      lines.push(`- \`${st.id}\` (${st.status}) ${tags}: **${st.title}**`);
      if (st.acceptance) lines.push(`  - Acceptance: ${st.acceptance}`);
    }
    lines.push(
      'Update each sub-task in dependency order using `gemini_task_report({ id, ownerToken, subtaskUpdates: [{ id, status, evidence }] })`. All required sub-tasks must be `completed` (or `skipped`) before marking this task `completed`.',
    );
  } else {
    lines.push(
      '',
      'Before coding, if this task has multiple deliverables or any unclear steps, break it down into concrete sub-tasks with dependencies via `gemini_task_report({ id, ownerToken, subtasks: [{ id: "st_1", title, acceptance, dependsOn: [], required: true, key: true|false }] })`, and check each off with `evidence` as you finish so nothing is missed.',
    );
  }

  if (readiness.dependencies.length > 0) {
    lines.push('', 'Context from related/upstream tasks (you can re-check latest updates anytime with `gemini_task_get`):');
    for (const dep of readiness.dependencies) {
      lines.push(
        `- \`${dep.taskId}\` (${dep.kind}, ${dep.status}${dep.satisfied ? ', ready' : ', in progress'}): **${dep.title ?? 'missing'}**`,
      );
      if (dep.note) lines.push(`  - Note: ${dep.note}`);
      if (dep.summary) lines.push(`  - Summary: ${dep.summary.slice(0, 600)}`);
      if (dep.handoff) lines.push(`  - Handoff: ${dep.handoff.slice(0, 600)}`);
      if (dep.commits.length > 0) lines.push(`  - Commits: ${dep.commits.slice(-5).join(', ')}`);
      if (dep.artifacts.length > 0) lines.push(`  - Artifacts: ${dep.artifacts.slice(-5).join(', ')}`);
    }
  }

  if (readiness.dependents.length > 0) {
    lines.push('', 'Follow-up tasks waiting on your output (please include clear handoff notes for them when reporting):');
    for (const dn of readiness.dependents) {
      lines.push(`- \`${dn.taskId}\` (${dn.kind}, ${dn.status}): **${dn.title}**`);
      if (dn.note) lines.push(`  - What they need: ${dn.note}`);
    }
  }

  lines.push(
    '',
    `Please keep task \`${task.name}\` up to date in the task system using \`gemini_task_report\` (with \`id: "${task.name}"\` and \`ownerToken: "${ownerToken}"\`) as you start, hit milestones, run into blockers, or finish — include a clear summary, handoff notes, commits, and changed files. Feel free to read any other task with \`gemini_task_get\` / \`gemini_task_list\` for coordination, and only write updates to your own task record.`,
  );
  return lines.join('\n');
}

export interface SummaryTranscriptTurn {
  role: 'user' | 'assistant' | 'system';
  text: string;
  at?: string | null;
}

export interface AccountQuotaHint {
  fiveHourlyUsedPct?: number | null;
  weeklyUsedPct?: number | null;
  fiveHourlyRefreshAt?: string | null;
  weeklyRefreshAt?: string | null;
}

export interface DeterministicStuckHints {
  hintReason: GeminiTaskStuckReason;
  hintStrategy: GeminiTaskResumeStrategy;
  hintDetail: string;
  signals: string[];
}

export function isOpaqueActionCardStub(text: string | null | undefined): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  const stripped = trimmed.replace(/https?:\/\/googleusercontent\.com\/action_card_content\/[^\s]+/gi, '').trim();
  return stripped.length === 0;
}

export function formatTaskDomEnrichment(dom: {
  taskHeader?: string | null;
  taskDone?: boolean;
  isGenerating?: boolean;
  taskSteps?: Array<{ text: string; done?: boolean }>;
  waitingForUser?: string | null;
  approvalButtons?: string[];
  lastText?: string;
}): string {
  const parts: string[] = [
    `[Gemini Task UI state] generating=${Boolean(dom.isGenerating)} done=${Boolean(dom.taskDone)}`,
  ];
  if (dom.taskHeader) parts.push(`Header: ${dom.taskHeader}`);
  if (Array.isArray(dom.taskSteps) && dom.taskSteps.length > 0) {
    parts.push(`Steps: ${dom.taskSteps.map((s) => `${s.done ? '[done]' : '[open]'} ${s.text}`).join(' | ')}`);
  }
  if (dom.waitingForUser) parts.push(`Waiting banner: ${dom.waitingForUser}`);
  if (Array.isArray(dom.approvalButtons) && dom.approvalButtons.length > 0) {
    parts.push(`Approval buttons visible: ${dom.approvalButtons.join(', ')}`);
  }
  if (dom.lastText && !isOpaqueActionCardStub(dom.lastText)) {
    parts.push(`Rendered text: ${dom.lastText.slice(0, 1200)}`);
  }
  return parts.join('\n');
}

export function detectDeterministicStuckHints(
  turns: readonly SummaryTranscriptTurn[],
  quota?: AccountQuotaHint | null,
): DeterministicStuckHints {
  const signals: string[] = [];
  let hintReason: GeminiTaskStuckReason = 'none';
  let hintStrategy: GeminiTaskResumeStrategy = 'none';
  let hintDetail = '';

  const tailText = turns
    .filter((t) => t.role === 'assistant' || t.role === 'system')
    .slice(-2)
    .map((t) => t.text || '')
    .join('\n');

  // Actively executing Gemini Task UI -> never flag as stuck.
  if (/\[Gemini Task UI state\][^\n]*generating=true/i.test(tailText)) {
    return { hintReason: 'none', hintStrategy: 'none', hintDetail: '', signals: ['task actively generating'] };
  }

  const setHint = (reason: GeminiTaskStuckReason, strategy: GeminiTaskResumeStrategy, detail: string) => {
    signals.push(detail);
    if (hintReason === 'none') {
      hintReason = reason;
      hintStrategy = strategy;
      hintDetail = detail;
    }
  };

  if (
    /Approval buttons visible:/i.test(tailText) ||
    /Waiting banner:/i.test(tailText) ||
    /googleusercontent\.com\/action_card_content\//i.test(tailText)
  ) {
    setHint(
      'waiting_approval',
      'same_conversation_with_tag',
      'Gemini Task paused on tool approval / action card',
    );
  }

  if (
    /5[- ]?hour(?:ly)?\s+(?:usage\s+)?limit|reached your (?:5[- ]?hour|current|usage) limit|try again in \d+\s*(?:hour|hr|minute|min)/i.test(tailText) ||
    (typeof quota?.fiveHourlyUsedPct === 'number' && quota.fiveHourlyUsedPct >= 95)
  ) {
    setHint(
      'rate_limit_5h',
      'wait_for_quota_reset',
      quota?.fiveHourlyRefreshAt
        ? `5-hour usage limit reached (resets ${quota.fiveHourlyRefreshAt})`
        : '5-hour usage limit reached',
    );
  }
  if (
    /weekly\s+(?:usage\s+)?limit|exceeded.*weekly/i.test(tailText) ||
    (typeof quota?.weeklyUsedPct === 'number' && quota.weeklyUsedPct >= 95)
  ) {
    setHint(
      'rate_limit_weekly',
      'failover_new_account',
      quota?.weeklyRefreshAt
        ? `Weekly usage limit reached (resets ${quota.weeklyRefreshAt})`
        : 'Weekly usage limit reached',
    );
  }
  if (
    /\b(?:econnrefused|econnreset|etimedout|502|503|504|bad gateway|service unavailable)\b|(?:connector|mcp|lm[- ]?assist).{0,40}(?:disconnect|unavailable|unreachable|offline|restart|drop|lost|failed to (?:call|connect|reach))|failed to call (?:mcp|tool)|server (?:was )?restarted/i.test(
      tailText,
    )
  ) {
    setHint(
      'connector_disconnected',
      'same_conversation_with_tag',
      'Lm Assist connector appears disconnected or interrupted',
    );
  }
  if (
    /don'?t have access to (?:your )?(?:local|machine|files|tools|mcp|terminal)|(?:attach|mention|tag|enable|select).{0,35}(?:@?lm[- ]?assist|connector|mcp)|no mcp tools (?:are )?available/i.test(
      tailText,
    )
  ) {
    setHint(
      'missing_connector_tag',
      'same_conversation_with_tag',
      'Missing @Lm Assist connector attachment in conversation',
    );
  }
  if (
    /something went wrong|network error|temporarily unavailable|connection (?:lost|timed out)|request timed out/i.test(
      tailText,
    )
  ) {
    setHint('transient_error', 'same_conversation_with_tag', 'Transient network or response error interrupted turn');
  }
  if (
    /(?:would you like|shall i|do you want) me to (?:continue|proceed|go ahead|implement|apply|run|finish)|let me know if you(?:'d| would) like me to (?:continue|proceed|finish)/i.test(
      tailText,
    )
  ) {
    setHint('paused_mid_work', 'same_conversation_with_tag', 'Paused mid-work waiting for confirmation to continue');
  }

  return { hintReason, hintStrategy, hintDetail, signals };
}

export interface SummaryPromptContext {
  idleMinutes?: number | null;
  accountQuotaNote?: string;
  detectedSignals?: string[];
}

export function buildSummaryPrompt(
  task: GeminiTaskDoc,
  turns: readonly SummaryTranscriptTurn[],
  ctx: SummaryPromptContext = {},
): string {
  const { subtasks: hSubs } = hydrateSubTasks(task.subtasks);
  const subtaskBlock =
    hSubs.length > 0
      ? [
          '',
          `Existing sub-tasks (include optional "subtaskUpdates" only when clearly supported by the transcript):`,
          ...hSubs.map(
            (s) => `- ${s.id} [${s.status}]${s.key ? ' [KEY]' : ''}${s.dependsOn.length ? ` (after ${s.dependsOn.join(',')})` : ''}: ${s.title}`,
          ),
        ]
      : [];
  const signalBlock: string[] = [];
  if (typeof ctx.idleMinutes === 'number' && Number.isFinite(ctx.idleMinutes) && ctx.idleMinutes > 0) {
    signalBlock.push(`Minutes since last new conversation turn: ${Math.round(ctx.idleMinutes)}`);
  }
  if (ctx.accountQuotaNote) {
    signalBlock.push(`Current account quota note: ${ctx.accountQuotaNote}`);
  }
  if (Array.isArray(ctx.detectedSignals) && ctx.detectedSignals.length > 0) {
    signalBlock.push(`Observed signals: ${ctx.detectedSignals.join('; ')}`);
  }

  const header = [
    `Please inspect the progress of the engineering task below based on the recent conversation notes — judge whether it is actively progressing, completed, stuck (and why), waiting on user input, or failed — and reply with ONLY valid JSON matching this schema (no tool calls needed):`,
    `{`,
    `  "inferredStatus": "running" | "waiting_for_user" | "blocked" | "completed" | "failed",`,
    `  "progressState": "progressing" | "completed" | "stuck" | "needs_user" | "failed",`,
    `  "stuckReason": "none" | "connector_disconnected" | "missing_connector_tag" | "rate_limit_5h" | "rate_limit_weekly" | "transient_error" | "paused_mid_work" | "waiting_approval" | "needs_user_input" | "unknown",`,
    `  "stuckDetail": "short explanation if stuck or needs_user, else empty string",`,
    `  "resumable": true or false,`,
    `  "resumeStrategy": "none" | "same_conversation" | "same_conversation_with_tag" | "wait_for_quota_reset" | "failover_new_account" | "needs_human",`,
    `  "resumeHint": "brief natural follow-up instruction if resumable, else empty string",`,
    `  "progressPct": 0..100 or null,`,
    `  "phase": "short current phase",`,
    `  "summary": "concise 2-4 sentence summary of what has actually been done",`,
    `  "handoff": "concrete outputs, file paths, APIs, commits, or decisions downstream tasks need (empty string if none)",`,
    `  "blockers": ["array of active blockers or empty"],`,
    `  "nextSteps": ["array of remaining steps or empty"],`,
    `  "subtaskUpdates": [{"id": "st_1", "status": "in_progress|blocked|completed|failed|skipped", "evidence": "short note"}]`,
    `}`,
    '',
    `Task ID: ${task.name}`,
    `Task Title: ${task.title}`,
    `Current Recorded Status: ${task.status}`,
    task.phase ? `Current Phase: ${task.phase}` : '',
    ...signalBlock,
    ...subtaskBlock,
    '',
    `--- TRANSCRIPT EXCERPT (most recent turns) ---`,
  ]
    .filter(Boolean)
    .join('\n');

  const chunks: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    const text = (t.text || '').trim();
    if (!text) continue;
    const line = `[${t.role.toUpperCase()}${t.at ? ` ${t.at}` : ''}]: ${text}`;
    const room = SUMMARY_TRANSCRIPT_CHAR_BUDGET - used;
    if (room <= 0) break;
    if (line.length > room) {
      chunks.push(`${line.slice(0, Math.max(0, room - 1))}…`);
      used = SUMMARY_TRANSCRIPT_CHAR_BUDGET;
      break;
    }
    chunks.push(line);
    used += line.length + 2;
  }
  chunks.reverse();

  return `${header}\n${chunks.join('\n\n') || '(no transcript text available)'}\n--- END TRANSCRIPT ---`;
}

export interface ParsedSummaryResponse {
  inferredStatus: Exclude<GeminiTaskStatus, 'pending' | 'cancelled'> | null;
  progressState: GeminiTaskProgressState;
  stuckReason: GeminiTaskStuckReason;
  stuckDetail: string;
  resumable: boolean;
  resumeStrategy: GeminiTaskResumeStrategy;
  resumeHint: string;
  progressPct: number | null;
  phase: string;
  summary: string;
  handoff: string;
  blockers: string[];
  nextSteps: string[];
  subtaskUpdates: Array<{ id: string; status: GeminiSubTaskStatus; evidence?: string }>;
  parsedJson: boolean;
}

const SUMMARY_STATUSES = new Set(['running', 'waiting_for_user', 'blocked', 'completed', 'failed']);

function defaultStrategyForReason(reason: GeminiTaskStuckReason): GeminiTaskResumeStrategy {
  switch (reason) {
    case 'connector_disconnected':
    case 'missing_connector_tag':
    case 'transient_error':
    case 'paused_mid_work':
    case 'waiting_approval':
    case 'unknown':
      return 'same_conversation_with_tag';
    case 'rate_limit_5h':
      return 'wait_for_quota_reset';
    case 'rate_limit_weekly':
      return 'failover_new_account';
    case 'needs_user_input':
      return 'needs_human';
    default:
      return 'none';
  }
}

export function parseSummaryResponse(
  rawText: string,
  fallbackHints?: DeterministicStuckHints | null,
): ParsedSummaryResponse {
  const trimmed = String(rawText || '').trim();
  const hasHint = Boolean(fallbackHints && fallbackHints.hintReason !== 'none');
  const emptyFallback = (): ParsedSummaryResponse => ({
    inferredStatus: null,
    progressState: hasHint ? 'stuck' : 'unknown',
    stuckReason: hasHint ? fallbackHints!.hintReason : 'none',
    stuckDetail: hasHint ? fallbackHints!.hintDetail : '',
    resumable: hasHint ? fallbackHints!.hintReason !== 'needs_user_input' : false,
    resumeStrategy: hasHint ? fallbackHints!.hintStrategy : 'none',
    resumeHint: '',
    progressPct: null,
    phase: '',
    summary: trimmed.slice(0, 1200),
    handoff: '',
    blockers: [],
    nextSteps: [],
    subtaskUpdates: [],
    parsedJson: false,
  });
  if (!trimmed) return emptyFallback();

  let jsonCandidate = trimmed;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    jsonCandidate = fenced[1].trim();
  } else {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) jsonCandidate = trimmed.slice(start, end + 1);
  }

  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(jsonCandidate);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return emptyFallback();
    parsed = obj as Record<string, unknown>;
  } catch {
    return emptyFallback();
  }

  const rawStatus = parsed.inferredStatus ?? parsed.status;
  const normStatus = rawStatus !== undefined ? normalizeTaskStatus(rawStatus) : null;
  const inferredStatus =
    normStatus && SUMMARY_STATUSES.has(normStatus)
      ? (normStatus as Exclude<GeminiTaskStatus, 'pending' | 'cancelled'>)
      : null;

  let progressPct: number | null = null;
  if (typeof parsed.progressPct === 'number' && Number.isFinite(parsed.progressPct)) {
    progressPct = Math.max(0, Math.min(100, Math.round(parsed.progressPct)));
  }

  const phase = typeof parsed.phase === 'string' ? parsed.phase.trim().slice(0, 200) : '';
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, MAX_SUMMARY_BYTES) : '';
  const handoff = typeof parsed.handoff === 'string' ? parsed.handoff.trim().slice(0, MAX_HANDOFF_BYTES) : '';
  const blockers = Array.isArray(parsed.blockers) ? normalizeStringList(parsed.blockers) : [];
  const nextSteps = Array.isArray(parsed.nextSteps) ? normalizeStringList(parsed.nextSteps) : [];
  const subtaskUpdates: ParsedSummaryResponse['subtaskUpdates'] = [];
  if (Array.isArray(parsed.subtaskUpdates)) {
    for (const item of parsed.subtaskUpdates) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim().toLowerCase() : '';
      const ns = normalizeSubTaskStatus(rec.status);
      if (!id || !validateSubTaskId(id).ok || !ns) continue;
      const evidence =
        typeof rec.evidence === 'string' && rec.evidence.trim()
          ? rec.evidence.trim().slice(0, MAX_SUBTASK_EVIDENCE_CHARS)
          : undefined;
      subtaskUpdates.push({ id, status: ns, ...(evidence ? { evidence } : {}) });
    }
  }

  const rawProgState = parsed.progressState !== undefined ? normalizeProgressState(parsed.progressState) : null;
  const rawReason = parsed.stuckReason !== undefined ? normalizeStuckReason(parsed.stuckReason) : null;
  const rawStrat = parsed.resumeStrategy !== undefined ? normalizeResumeStrategy(parsed.resumeStrategy) : null;
  let stuckDetail =
    typeof parsed.stuckDetail === 'string' ? parsed.stuckDetail.trim().slice(0, MAX_STUCK_DETAIL_CHARS) : '';
  const resumeHint =
    typeof parsed.resumeHint === 'string' ? parsed.resumeHint.trim().slice(0, MAX_RESUME_PROMPT_CHARS) : '';

  let progressState: GeminiTaskProgressState = rawProgState ?? 'unknown';
  let stuckReason: GeminiTaskStuckReason = rawReason ?? 'none';

  if (progressState === 'unknown') {
    if (inferredStatus === 'completed') progressState = 'completed';
    else if (inferredStatus === 'failed') progressState = 'failed';
    else if (stuckReason !== 'none') {
      progressState = stuckReason === 'needs_user_input' ? 'needs_user' : 'stuck';
    } else if (hasHint) {
      progressState = 'stuck';
      stuckReason = fallbackHints!.hintReason;
      if (!stuckDetail) stuckDetail = fallbackHints!.hintDetail;
    } else if (inferredStatus === 'waiting_for_user') {
      progressState = 'needs_user';
    } else if (inferredStatus === 'blocked') {
      progressState = 'stuck';
      if (stuckReason === 'none') stuckReason = 'unknown';
    } else if (inferredStatus === 'running') {
      progressState = 'progressing';
    }
  } else if (progressState === 'stuck' && stuckReason === 'none') {
    stuckReason = hasHint ? fallbackHints!.hintReason : 'unknown';
    if (!stuckDetail && hasHint) stuckDetail = fallbackHints!.hintDetail;
  }

  let resumeStrategy: GeminiTaskResumeStrategy =
    rawStrat && rawStrat !== 'none'
      ? rawStrat
      : progressState === 'stuck'
        ? defaultStrategyForReason(stuckReason)
        : progressState === 'needs_user'
          ? 'needs_human'
          : 'none';

  const resumable =
    typeof parsed.resumable === 'boolean'
      ? parsed.resumable
      : progressState === 'stuck' && stuckReason !== 'needs_user_input' && resumeStrategy !== 'needs_human';

  if (progressState === 'completed' || progressState === 'progressing' || progressState === 'failed') {
    stuckReason = 'none';
    stuckDetail = '';
    resumeStrategy = 'none';
  }

  return {
    inferredStatus,
    progressState,
    stuckReason,
    stuckDetail,
    resumable: progressState === 'stuck' ? resumable : false,
    resumeStrategy,
    resumeHint,
    progressPct,
    phase,
    summary: summary || trimmed.slice(0, 1200),
    handoff,
    blockers,
    nextSteps,
    subtaskUpdates,
    parsedJson: true,
  };
}

export function buildGeminiTaskResumePrompt(
  task: GeminiTaskDoc,
  opts: {
    reason: GeminiTaskStuckReason;
    customMessage?: string;
    connectorMention?: string;
    newOwnerToken?: string;
  },
): string {
  const mention = (opts.connectorMention || task.connectorMention || DEFAULT_CONNECTOR_MENTION).trim();
  const openers: Record<GeminiTaskStuckReason, string> = {
    connector_disconnected: `Looks like the ${mention} connector was briefly disconnected (it is back online now). Please check the current repo/task state and continue from where you left off.`,
    missing_connector_tag: `I attached ${mention} so you have full tool access to continue. Please check your current state and carry the work through to completion.`,
    rate_limit_5h: `The 5-hour usage window has reset — please pick up from where you stopped and continue finishing this task.`,
    rate_limit_weekly: `Usage quota is available again — please continue from where you stopped and finish the remaining work.`,
    transient_error: `Looks like there was a temporary interruption on the previous turn. Please verify where things stand and continue finishing the task.`,
    paused_mid_work: `Yes, please go ahead and continue implementing the remaining steps until the task is fully complete and verified.`,
    waiting_approval: `Please go ahead and proceed with the next safe implementation and verification steps to complete this task.`,
    needs_user_input: `Please review the note below and continue working on this task.`,
    unknown: `Please check the current state of this task and continue working through the remaining steps to completion.`,
    none: `Please continue working through the remaining steps to finish this task.`,
  };

  const lines: string[] = [openers[opts.reason] ?? openers.unknown];

  const extra = (opts.customMessage || task.suggestedResumePrompt || '').trim();
  if (extra) {
    lines.push('', extra);
  }

  const { subtasks: hSubs, summary: stSummary } = hydrateSubTasks(task.subtasks);
  if (hSubs.length > 0 && stSummary.incompleteRequired.length > 0) {
    lines.push('', `Remaining required sub-tasks (${stSummary.incompleteRequired.length} left):`);
    for (const s of stSummary.incompleteRequired) {
      lines.push(`- \`${s.id}\` (${s.status})${s.key ? ' [KEY]' : ''}: **${s.title}**`);
    }
    lines.push(
      'Please update each sub-task in order using `gemini_task_report` (`subtaskUpdates`) with `evidence` before marking the task `completed`.',
    );
  }

  if (opts.newOwnerToken) {
    lines.push(
      '',
      `Keep task \`${task.name}\` updated via \`gemini_task_report\` using \`id: "${task.name}"\` and \`ownerToken: "${opts.newOwnerToken}"\`.`,
    );
  } else {
    lines.push(
      '',
      `Please keep task \`${task.name}\` updated via \`gemini_task_report\` with your progress, summary, handoff notes, and final completion status.`,
    );
  }
  return lines.join('\n');
}

export function buildGeminiTaskFailoverPrompt(
  task: GeminiTaskDoc,
  newOwnerToken: string,
  readiness: TaskReadiness,
  opts: { fromAccount?: string | null; reason?: GeminiTaskStuckReason; customMessage?: string } = {},
): string {
  const lines: string[] = [
    `Please call \`bootstrap()\` first, then pick up and finish this task from where it left off:`,
    '',
    `**${task.title}**`,
    `- Task: \`${task.name}\` · Update key: \`${newOwnerToken}\``,
  ];
  const targetParts = [
    task.targetNode ? `node=${task.targetNode}` : '',
    task.repo ? `repo=${task.repo}` : '',
    task.project ? `project=${task.project}` : '',
    task.branch ? `branch=${task.branch}` : '',
  ].filter(Boolean);
  if (targetParts.length > 0) lines.push(`- Target: ${targetParts.join(' · ')}`);
  if (task.summary) lines.push('', '**Work completed so far:**', task.summary.trim());
  if (task.handoff) lines.push('', '**Handoff notes:**', task.handoff.trim());
  if (task.commits.length > 0) lines.push(`- Commits so far: ${task.commits.slice(-5).join(', ')}`);
  if (task.filesChanged.length > 0) lines.push(`- Files touched so far: ${task.filesChanged.slice(-10).join(', ')}`);
  if (task.artifacts.length > 0) lines.push(`- Artifacts: ${task.artifacts.slice(-5).join(', ')}`);

  lines.push('', '**Original task instructions:**', task.prompt.trim());

  if (opts.customMessage && opts.customMessage.trim()) {
    lines.push('', opts.customMessage.trim());
  } else if (opts.reason === 'rate_limit_weekly' || opts.reason === 'rate_limit_5h') {
    lines.push('', 'The previous account hit its usage limit mid-way, so please inspect existing changes first rather than redoing finished work.');
  }

  const { subtasks: hSubs, summary: stSummary } = hydrateSubTasks(task.subtasks);
  if (hSubs.length > 0) {
    lines.push(
      '',
      `Sub-task checklist (${stSummary.completed}/${stSummary.total} completed, ${stSummary.requiredRemaining} required remaining):`,
    );
    for (const st of hSubs) {
      const tags = [
        st.key ? '[KEY]' : '',
        st.required ? '[required]' : '[optional]',
        st.dependsOn.length > 0 ? `after: ${st.dependsOn.join(', ')}` : '',
      ].filter(Boolean).join(' ');
      lines.push(`- \`${st.id}\` (${st.status}) ${tags}: **${st.title}**`);
      if (st.acceptance) lines.push(`  - Acceptance: ${st.acceptance}`);
    }
  }

  if (readiness.dependencies.length > 0) {
    lines.push('', 'Context from related/upstream tasks:');
    for (const dep of readiness.dependencies) {
      lines.push(`- \`${dep.taskId}\` (${dep.kind}, ${dep.status}): **${dep.title ?? 'missing'}**`);
      if (dep.handoff) lines.push(`  - Handoff: ${dep.handoff.slice(0, 600)}`);
    }
  }

  lines.push(
    '',
    `Please keep task \`${task.name}\` up to date via \`gemini_task_report\` (with \`id: "${task.name}"\` and \`ownerToken: "${newOwnerToken}"\`) as you progress and when you finish.`,
  );
  return lines.join('\n');
}
