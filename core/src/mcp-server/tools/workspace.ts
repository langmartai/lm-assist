/**
 * Non-Claude cross-platform workspace MCP tools (`workspace` category):
 *   shell_exec (admin) — run non-elevated powershell/cmd/bash/sh with exitCode/stdout/stderr
 *   fs_write   (write) — atomic file write (cwd-allowlist + secret-path guarded)
 *   fs_edit    (write) — exact-replace edit (atomic, secret-path guarded)
 *   fs_grep    (read)  — bounded text/regex search (skips node_modules/.git/secrets)
 *   git_query  (read)  — local status/diff/log/branches/show (argv, no shell)
 *   git_mutate (write) — local checkout/stage/commit/push (refuses --force)
 *   http_probe (read)  — bounded http/https request with header redaction
 *   web_check  (read)  — headless Chromium check (console/network/DOM/screenshot)
 */

import { ok, err, workerPostRaw, type McpToolResult } from './_passthrough';

function pretty(data: unknown): string {
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function formatRawErr(raw: { error?: { code?: string; message?: string } }): string {
  const code = raw.error?.code;
  const msg = raw.error?.message || 'request failed';
  return code ? `${code}: ${msg}` : msg;
}

async function callWorkspace(endpoint: string, body: Record<string, unknown>): Promise<McpToolResult> {
  const raw = await workerPostRaw(endpoint, body);
  if (!raw.success || raw.data === undefined) return err(formatRawErr(raw));
  return ok(pretty(raw.data));
}

// ─── Tool definitions (concise to respect connect-time byte budget) ──────────

export const shellExecToolDef = {
  name: 'shell_exec',
  description: 'Run a non-elevated command (powershell/cmd on Win, bash/sh on POSIX). Returns exitCode/stdout/stderr/timedOut/truncated. ADMIN.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      command: { type: 'string', description: 'Shell command.' },
      cwd: { type: 'string', description: 'Allowed working dir.' },
      shell: { type: 'string', enum: ['powershell', 'cmd', 'bash', 'sh'], description: 'Shell override.' },
      timeout_ms: { type: 'number', description: 'Max 300000 (def 60000).' },
      max_output_bytes: { type: 'number', description: 'Per-stream cap (def 65536).' },
    },
    required: ['command'],
  },
};

export const fsWriteToolDef = {
  name: 'fs_write',
  description: 'Atomically write a file inside allowed roots (secret paths refused). WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      path: { type: 'string', description: 'Absolute file path.' },
      content: { type: 'string', description: 'UTF-8 content.' },
      create_dirs: { type: 'boolean', description: 'Create parents (def true).' },
      overwrite: { type: 'boolean', description: 'Replace existing (def true).' },
    },
    required: ['path', 'content'],
  },
};

export const fsEditToolDef = {
  name: 'fs_edit',
  description: 'Exact-string replace in a text file (fails if missing or ambiguous unless replace_all=true). WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      path: { type: 'string', description: 'Absolute file path.' },
      target: { type: 'string', description: 'Exact text to match.' },
      replacement: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace all matches.' },
    },
    required: ['path', 'target', 'replacement'],
  },
};

export const fsGrepToolDef = {
  name: 'fs_grep',
  description: 'Search text/regex in allowed dir (skips .git/node_modules/dist/binaries/secrets). Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      path: { type: 'string', description: 'Absolute dir or file.' },
      pattern: { type: 'string', description: 'Substring or regex.' },
      regex: { type: 'boolean', description: 'Regex mode.' },
      ignore_case: { type: 'boolean', description: 'Case-insensitive.' },
      glob: { type: 'string', description: 'Filename glob (e.g. *.ts).' },
      max_matches: { type: 'number', description: 'Cap 1-500 (def 100).' },
    },
    required: ['path', 'pattern'],
  },
};

export const gitQueryToolDef = {
  name: 'git_query',
  description: 'Read local git repo (argv, no shell): status|diff|log|branches|show. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      cwd: { type: 'string', description: 'Repo path.' },
      action: { type: 'string', enum: ['status', 'diff', 'log', 'branches', 'show'], description: 'Git read op.' },
      limit: { type: 'number', description: 'log count (def 15).' },
      path: { type: 'string', description: 'Optional file filter.' },
      staged: { type: 'boolean', description: 'diff --staged.' },
      ref: { type: 'string', description: 'Ref for diff/show.' },
    },
    required: ['cwd', 'action'],
  },
};

export const gitMutateToolDef = {
  name: 'git_mutate',
  description: 'Local git write (no --force/--no-verify): checkout|stage|commit|push. WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      cwd: { type: 'string', description: 'Repo path.' },
      action: { type: 'string', enum: ['checkout', 'stage', 'commit', 'push'], description: 'Git write op.' },
      branch: { type: 'string', description: 'Branch name.' },
      base: { type: 'string', description: 'Base ref (create=true).' },
      create: { type: 'boolean', description: 'Create branch (-b).' },
      files: { type: 'array', items: { type: 'string' }, description: 'Paths to stage.' },
      message: { type: 'string', description: 'Commit message.' },
      remote: { type: 'string', description: 'Remote (def origin).' },
      set_upstream: { type: 'boolean', description: 'Push with -u.' },
    },
    required: ['cwd', 'action'],
  },
};

export const httpProbeToolDef = {
  name: 'http_probe',
  description: 'Bounded http/https request (status, redacted headers, body excerpt) to check APIs/services. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      url: { type: 'string', description: 'http(s) URL.' },
      method: { type: 'string', description: 'HTTP verb (def GET).' },
      headers: { type: 'object', description: 'Request headers.' },
      body: { type: 'string', description: 'Request body.' },
      timeout_ms: { type: 'number', description: 'Max 30000 (def 10000).' },
      max_bytes: { type: 'number', description: 'Body cap (def 32768).' },
      follow_redirects: { type: 'boolean', description: 'Follow redirects (def true).' },
    },
    required: ['url'],
  },
};

export const webCheckToolDef = {
  name: 'web_check',
  description: 'Headless Chromium check (console/page errors, failed requests, title, text, optional wait/fill/click/eval/screenshot). Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      url: { type: 'string', description: 'http(s) URL.' },
      wait_for: { type: 'string', description: 'CSS selector to wait for.' },
      click: { type: 'string', description: 'Selector to click.' },
      fill: { type: 'array', items: { type: 'object' }, description: '[{selector,value}].' },
      eval_expr: { type: 'string', description: 'JS expr to evaluate.' },
      screenshot_path: { type: 'string', description: 'Output PNG path.' },
      full_page: { type: 'boolean', description: 'Full-page capture.' },
      timeout_ms: { type: 'number', description: 'Max 60000 (def 20000).' },
    },
    required: ['url'],
  },
};

export const WORKSPACE_TOOL_DEFS = [
  shellExecToolDef,
  fsWriteToolDef,
  fsEditToolDef,
  fsGrepToolDef,
  gitQueryToolDef,
  gitMutateToolDef,
  httpProbeToolDef,
  webCheckToolDef,
] as const;

// ─── Handlers ────────────────────────────────────────────────────────────────

export const WORKSPACE_HANDLERS: Record<
  string,
  (args: Record<string, unknown>) => Promise<McpToolResult>
> = {
  shell_exec: (a) =>
    callWorkspace('/workspace/shell-exec', {
      command: a.command,
      cwd: a.cwd,
      shell: a.shell,
      timeoutMs: a.timeout_ms,
      maxOutputBytes: a.max_output_bytes,
    }),
  fs_write: (a) =>
    callWorkspace('/workspace/fs-write', {
      path: a.path,
      content: a.content,
      createDirs: a.create_dirs,
      overwrite: a.overwrite,
    }),
  fs_edit: (a) =>
    callWorkspace('/workspace/fs-edit', {
      path: a.path,
      target: a.target,
      replacement: a.replacement,
      replaceAll: a.replace_all,
    }),
  fs_grep: (a) =>
    callWorkspace('/workspace/fs-grep', {
      path: a.path,
      pattern: a.pattern,
      regex: a.regex,
      ignoreCase: a.ignore_case,
      glob: a.glob,
      maxMatches: a.max_matches,
    }),
  git_query: (a) =>
    callWorkspace('/workspace/git-query', {
      cwd: a.cwd,
      action: a.action,
      limit: a.limit,
      path: a.path,
      staged: a.staged,
      ref: a.ref,
    }),
  git_mutate: (a) =>
    callWorkspace('/workspace/git-mutate', {
      cwd: a.cwd,
      action: a.action,
      branch: a.branch,
      base: a.base,
      create: a.create,
      files: a.files,
      message: a.message,
      remote: a.remote,
      setUpstream: a.set_upstream,
    }),
  http_probe: (a) =>
    callWorkspace('/workspace/http-probe', {
      url: a.url,
      method: a.method,
      headers: a.headers,
      body: a.body,
      timeoutMs: a.timeout_ms,
      maxBytes: a.max_bytes,
      followRedirects: a.follow_redirects,
    }),
  web_check: (a) =>
    callWorkspace('/workspace/web-check', {
      url: a.url,
      waitFor: a.wait_for,
      click: a.click,
      fill: a.fill,
      evalExpr: a.eval_expr,
      screenshotPath: a.screenshot_path,
      fullPage: a.full_page,
      timeoutMs: a.timeout_ms,
    }),
};
