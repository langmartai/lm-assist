/**
 * Types and error class for non-Claude cross-platform workspace tools
 * (`shell_exec`, `fs_write`, `fs_edit`, `fs_grep`, `git_query`, `git_mutate`,
 * `http_probe`, `web_check`).
 */

export type WorkspaceErrorCode =
  | 'BAD_ARGS'
  | 'CWD_NOT_ALLOWED'
  | 'PATH_BLOCKED'
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'AMBIGUOUS'
  | 'BINARY_FILE'
  | 'FILE_TOO_LARGE'
  | 'GIT_ERROR'
  | 'UNSUPPORTED_URL'
  | 'BROWSER_UNAVAILABLE'
  | 'EXEC_FAILED';

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;
  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

export interface ShellExecOptions {
  command: string;
  cwd?: string;
  shell?: 'powershell' | 'cmd' | 'bash' | 'sh';
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ShellExecResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
  shell: string;
  cwd: string;
}

export interface FsWriteOptions {
  path: string;
  content: string;
  createDirs?: boolean;
  overwrite?: boolean;
}

export interface FsWriteResult {
  path: string;
  bytesWritten: number;
  created: boolean;
  lines: number;
}

export interface FsEditOptions {
  path: string;
  target: string;
  replacement: string;
  replaceAll?: boolean;
}

export interface FsEditResult {
  path: string;
  replacements: number;
  bytesWritten: number;
}

export interface FsGrepOptions {
  path: string;
  pattern: string;
  regex?: boolean;
  ignoreCase?: boolean;
  glob?: string;
  maxMatches?: number;
  maxFiles?: number;
}

export interface FsGrepMatch {
  path: string;
  line: number;
  text: string;
}

export interface FsGrepResult {
  root: string;
  pattern: string;
  matches: FsGrepMatch[];
  filesScanned: number;
  truncated: boolean;
}

export type GitQueryAction = 'status' | 'diff' | 'log' | 'branches' | 'show';
export type GitMutateAction = 'checkout' | 'stage' | 'commit' | 'push';

export interface GitQueryOptions {
  cwd: string;
  action: GitQueryAction;
  limit?: number;
  path?: string;
  staged?: boolean;
  ref?: string;
}

export interface GitMutateOptions {
  cwd: string;
  action: GitMutateAction;
  branch?: string;
  base?: string;
  create?: boolean;
  files?: string[];
  message?: string;
  remote?: string;
  setUpstream?: boolean;
}

export interface GitCommandResult {
  action: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface HttpProbeOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  followRedirects?: boolean;
}

export interface HttpProbeResult {
  url: string;
  finalUrl: string;
  status: number;
  statusText: string;
  ok: boolean;
  durationMs: number;
  contentType: string | null;
  headers: Record<string, string>;
  body: string;
  bytesReturned: number;
  truncated: boolean;
}

export interface WebCheckOptions {
  url: string;
  waitFor?: string;
  click?: string;
  fill?: Array<{ selector: string; value: string }>;
  evalExpr?: string;
  timeoutMs?: number;
  viewport?: { width: number; height: number };
  screenshotPath?: string;
  fullPage?: boolean;
  maxTextChars?: number;
}

export interface WebCheckResult {
  available: boolean;
  reason?: string;
  url: string;
  finalUrl?: string;
  status?: number | null;
  title?: string;
  textExcerpt?: string;
  evalResult?: unknown;
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  failedRequests: Array<{ url: string; status?: number; failure?: string }>;
  screenshotPath?: string;
  durationMs: number;
}
