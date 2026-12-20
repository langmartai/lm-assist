/**
 * Types for reading local Antigravity desktop (and CLI) session storage.
 *
 * Kept strictly separate from Claude Code session types so Gemini / Antigravity
 * support evolves independently without touching Claude modules.
 */

export type AntigravityScope = '24h' | '3d' | '7d' | '30d' | 'all';
export type AntigravityAppFilter = 'desktop' | 'cli' | 'all';
export type AntigravityAppId = 'antigravity' | 'antigravity-cli';
export type AntigravityStorageFormat = 'db' | 'pb' | 'transcript-only' | 'metadata-only';
export type AntigravitySection = 'summary' | 'conversation' | 'steps' | 'artifacts' | 'subagents' | 'all';
export type AntigravityTranscriptSource = 'jsonl' | 'jsonl-full' | 'fts' | 'none';
export type AntigravitySqliteDriver = 'better-sqlite3' | 'node:sqlite' | 'none';

export type AntigravityErrorCode =
  | 'BAD_ID'
  | 'NOT_FOUND'
  | 'BAD_ARGS'
  | 'READ_FAILED';

export class AntigravityError extends Error {
  readonly code: AntigravityErrorCode;
  constructor(code: AntigravityErrorCode, message: string) {
    super(message);
    this.name = 'AntigravityError';
    this.code = code;
  }
}

export interface AntigravityAnnotation {
  title?: string;
  lastUserViewMs?: number;
  lastUserViewAt?: string;
  planExecute?: boolean;
}

export interface AntigravityStorageInfo {
  format: AntigravityStorageFormat;
  appDir: string;
  hasTranscript: boolean;
  hasFullTranscript: boolean;
  hasAnnotation: boolean;
  artifactCount: number;
}

export interface AntigravitySessionSummary {
  id: string;
  title: string;
  preview: string;
  app: AntigravityAppId;
  status: string;
  source: string;
  projectId: string;
  stepCount: number;
  lastModifiedMs: number | null;
  lastModifiedAt: string | null;
  lastUserInputAt: string | null;
  lastUserInputStepIndex: number | null;
  lastUserViewAt: string | null;
  workspaces: string[];
  project: string | null;
  repo: string | null;
  parentConversationId: string | null;
  nestingDepth: number;
  agentName: string | null;
  killed: boolean;
  planExecute: boolean;
  childCount: number;
  storage: AntigravityStorageInfo;
}

export interface AntigravityListOptions {
  scope?: AntigravityScope | string;
  project?: string;
  query?: string;
  app?: AntigravityAppFilter | string;
  includeSubagents?: boolean;
  limit?: number;
  offset?: number;
  /** Override root directories (for tests). */
  dataDirs?: Partial<Record<AntigravityAppId, string>>;
  /** Disable SQLite reader (for testing filesystem fallback). */
  disableSqlite?: boolean;
  /** Override "now" epoch ms (for deterministic tests). */
  nowMs?: number;
}

export interface AntigravityListResult {
  sessions: AntigravitySessionSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  scope: AntigravityScope;
  app: AntigravityAppFilter;
  sqliteDriver: AntigravitySqliteDriver;
  roots: Array<{ app: AntigravityAppId; dir: string; exists: boolean }>;
  warnings: string[];
}

export interface AntigravityArtifact {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
  ext: string;
}

export interface AntigravitySubagentSummary {
  id: string;
  agentName: string | null;
  status: string;
  stepCount: number;
  lastModifiedAt: string | null;
  title: string;
  nestingDepth: number;
}

export interface AntigravityToolCallSummary {
  name: string;
  argsPreview?: string;
}

export interface AntigravityConversationTurn {
  role: 'user' | 'assistant';
  stepIndex: number;
  createdAt: string | null;
  text: string;
  model?: string;
  thinking?: string;
  toolCalls?: AntigravityToolCallSummary[];
  truncated?: boolean;
  truncatedFields?: string[];
  chunkIndex?: number;
}

export interface AntigravityStepEntry {
  stepIndex: number;
  source: string;
  type: string;
  status: string;
  createdAt: string | null;
  model?: string;
  inputTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  exitCode?: number;
  error?: string;
  content?: string;
  thinking?: string;
  toolCalls?: AntigravityToolCallSummary[];
  truncated?: boolean;
  truncatedFields?: string[];
}

export interface AntigravityTokenUsage {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  models: string[];
}

export interface AntigravityPage<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export interface AntigravityDetailOptions {
  section?: AntigravitySection | string;
  offset?: number;
  limit?: number;
  full?: boolean;
  maxChars?: number;
  includeThinking?: boolean;
  includeToolCalls?: boolean;
  /** Override root directories (for tests). */
  dataDirs?: Partial<Record<AntigravityAppId, string>>;
  /** Disable SQLite reader (for testing filesystem fallback). */
  disableSqlite?: boolean;
}

export interface AntigravitySessionDetail {
  session: AntigravitySessionSummary;
  section: AntigravitySection;
  transcriptSource: AntigravityTranscriptSource;
  sqliteDriver: AntigravitySqliteDriver;
  stats: {
    stepLines: number;
    conversationTurns: number;
    userPrompts: number;
    truncatedSteps: number;
    usage: AntigravityTokenUsage | null;
  };
  recentPrompts?: Array<{ stepIndex: number; createdAt: string | null; text: string }>;
  conversation?: AntigravityPage<AntigravityConversationTurn>;
  steps?: AntigravityPage<AntigravityStepEntry>;
  artifacts?: AntigravityArtifact[];
  subagents?: AntigravitySubagentSummary[];
  warnings: string[];
}

export interface AntigravitySearchOptions {
  query: string;
  scope?: AntigravityScope | string;
  project?: string;
  app?: AntigravityAppFilter | string;
  includeSubagents?: boolean;
  limit?: number;
  dataDirs?: Partial<Record<AntigravityAppId, string>>;
  disableSqlite?: boolean;
  nowMs?: number;
}

export interface AntigravitySearchHit {
  sessionId: string;
  title: string;
  app: AntigravityAppId;
  project: string | null;
  repo: string | null;
  lastModifiedAt: string | null;
  stepCount: number;
  source: 'fts' | 'jsonl';
  field: 'user' | 'assistant' | 'title' | 'transcript';
  snippet: string;
}

export interface AntigravitySearchResult {
  query: string;
  hits: AntigravitySearchHit[];
  total: number;
  searchSource: 'fts' | 'jsonl-fallback' | 'none';
  sqliteDriver: AntigravitySqliteDriver;
  warnings: string[];
}
