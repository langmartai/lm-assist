/**
 * Gemini Web MCP tools (`gemini-web` category) — surface `/gemini-web/browser/*`
 * direct CDP routes over MCP using the same read/write split as `github_*` and `colab_*`:
 *   - `gemini_web_query`  (read)  — status, overview, models, conversations, turns, attachments,
 *                                   download, usage, profile, gems, saved-info, scheduled-tasks,
 *                                   extensions, notebooks, subscription, turn metadata, identify
 *   - `gemini_web_mutate` (write) — login, install-idle-banner, send, create, rename, delete,
 *                                   switch-model, select-tool, upload, process-file, rpc
 */

import { ok, err, workerGetRaw, workerPostRaw, type McpToolResult } from './_passthrough';
import { GEMINI_WEB_READ_ACTIONS, GEMINI_WEB_WRITE_ACTIONS } from '../../utils/gemini-web-cdp';

function pretty(data: unknown): string {
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function fmtErr(raw: { error?: { code?: string; message?: string } | string }): string {
  if (!raw.error) return 'Gemini Web request failed';
  if (typeof raw.error === 'string') return raw.error;
  return raw.error.code ? `${raw.error.code}: ${raw.error.message || 'request failed'}` : (raw.error.message || 'request failed');
}

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

async function getRaw(endpoint: string): Promise<McpToolResult> {
  const raw = await workerGetRaw(endpoint);
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

async function postRaw(endpoint: string, body: Record<string, unknown>): Promise<McpToolResult> {
  const raw = await workerPostRaw(endpoint, body);
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

function requireStr(a: Record<string, unknown>, key: string): string | null {
  const v = typeof a[key] === 'string' ? (a[key] as string).trim() : '';
  return v || null;
}

function pickDefined(a: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (a[k] !== undefined && a[k] !== null) out[k] = a[k];
  }
  return out;
}

// Keep schemas concise to respect the 330 KB connect-time tools/list budget.
export const geminiWebQueryToolDef = {
  name: 'gemini_web_query',
  description:
    'Read Gemini Web (multi-account CDP; pass account or port, def 9225): accounts, ' +
    'overview, login-status, health-check, identify, models, conversations, conversation, ' +
    'attachments, download, usage, profile, gems, saved-info, scheduled-tasks, extensions, ' +
    'connectors, notebooks, subscription, turn. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...GEMINI_WEB_READ_ACTIONS] },
      account: { type: 'string', description: 'Account email/profile.' },
      port: { type: 'number', description: 'CDP port override.' },
      convId: { type: 'string', description: 'c_<hex> or <hex> for conversation/attachments.' },
      responseId: { type: 'string', description: 'r_<hex> or <hex> for turn.' },
      url: { type: 'string', description: 'Allowlisted Google attachment/CDN URL or same-origin blob:https://gemini.google.com/... URL for download.' },
      savePath: { type: 'string', description: 'Optional absolute local file path for download; writes bytes directly to disk and returns compact metadata {ok,savedPath,bytes,contentType,width,height,sha256} (avoids 64KB base64 truncation).' },
      connector: { type: 'string', description: 'Connector display name, URL, or serverId filter (for connectors).' },
      includeTools: { type: 'boolean', description: 'Include per-tool permission list (for connectors).' },
      limit: { type: 'number', description: 'Conversation list cap.' },
      cursor: { type: 'string', description: 'Pagination cursor.' },
      maxTurns: { type: 'number', description: 'Max turns for conversation/attachments.' },
      cacheOnly: { type: 'boolean', description: 'Return cached value only without live CDP fetch.' },
      preferCache: { type: 'boolean', description: 'Return cached value if present, else live fetch.' },
    },
    required: ['action'],
  },
};

export const geminiWebMutateToolDef = {
  name: 'gemini_web_mutate',
  description:
    'Drive Gemini Web (multi-account CDP; pass account or port): login, set-default, ' +
    'set-auto-open, remove-account, install-idle-banner, send (text/image/video), create, rename, ' +
    'delete (DESTRUCTIVE), switch-mode (chat|task), switch-model, select-tool, upload (25MiB), process-file, ' +
    'refresh-connector (DevMode Sync schema), grant-connector-tools (Always allow/ask), rpc. WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...GEMINI_WEB_WRITE_ACTIONS] },
      account: { type: 'string', description: 'Account email/profile.' },
      port: { type: 'number', description: 'CDP port override.' },
      profile: { type: 'string', description: 'Login profile name.' },
      label: { type: 'string', description: 'Optional display label when adding/logging in an account.' },
      enabled: { type: 'boolean', description: 'Enable/disable checking, syncing, and auto-restoring this account (set-enabled).' },
      autoOpen: { type: 'boolean', description: 'Enable/disable auto-open & auto-restore watchdog for this account.' },
      deleteProfileDir: { type: 'boolean', description: 'For remove-account: also delete Chrome profile directory on disk.' },
      closeBrowser: { type: 'boolean', description: 'For remove-account: close running Chrome window (default true).' },
      headless: { type: 'boolean' },
      convId: { type: 'string', description: 'Target conversation id.' },
      createNew: { type: 'boolean' },
      mode: { type: 'string', enum: ['chat', 'task'], description: 'Composer mode (chat or task; applies to new conversations or switch-mode).' },
      prompt: { type: 'string' },
      mentions: { type: 'array', items: { type: 'string' }, description: 'Optional @ mention chip names inserted before the prompt (use ["Lm Assist"] for Gemini tasks that need Lm Assist MCP access).' },
      requireMentions: { type: 'boolean', description: 'When true and mentions is set, fail closed (CONNECTOR_MENTION_FAILED) if any @ mention connector chip cannot be attached and verified.' },
      model: { type: 'string' },
      thinkingLevel: { description: 'low|medium|high or 1|4|2.' },
      tool: { type: 'string', description: 'image|video|music|canvas or label.' },
      title: { type: 'string', description: 'New title for rename.' },
      filename: { type: 'string' },
      contentBase64: { type: 'string' },
      mimeType: { type: 'string' },
      blobPath: { type: 'string' },
      connector: { type: 'string', description: 'Custom connector name or URL (for refresh-connector / grant-connector-tools).' },
      serverId: { type: 'string', description: 'Custom connector serverId (for refresh-connector / grant-connector-tools).' },
      state: { type: 'string', enum: ['allow', 'ask'], description: 'Target tool permission state (default allow).' },
      tools: { type: 'array', items: { type: 'string' }, description: 'Optional subset of tool names to grant/update.' },
      rpcId: { type: 'string' },
      args: { type: 'array', items: {} },
      timeoutMs: { type: 'number' },
    },
    required: ['action'],
  },
};

export const GEMINI_WEB_TOOL_DEFS = [geminiWebQueryToolDef, geminiWebMutateToolDef] as const;

export async function handleGeminiWebQuery(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(GEMINI_WEB_READ_ACTIONS as readonly string[]).includes(action)) {
    return err(`gemini_web_query action must be one of: ${GEMINI_WEB_READ_ACTIONS.join(', ')}`);
  }
  const port = args.port;
  const account = args.account;
  const cacheOnly = args.cacheOnly;
  const preferCache = args.preferCache;
  switch (action) {
    case 'accounts':
      return getRaw('/gemini-web/browser/accounts');
    case 'overview':
      return getRaw(`/gemini-web/browser/overview${qs({ port, account, limit: args.limit, cacheOnly, preferCache })}`);
    case 'login-status':
      return getRaw(`/gemini-web/browser/login/status${qs({ port, account })}`);
    case 'health-check':
      return getRaw(`/gemini-web/browser/health-check${qs({ port, account })}`);
    case 'identify':
      return getRaw(`/gemini-web/browser/identify${qs({ port, account })}`);
    case 'models':
      return getRaw(`/gemini-web/browser/models${qs({ port, account, cacheOnly, preferCache })}`);
    case 'conversations':
      return getRaw(`/gemini-web/browser/conversations${qs({ port, account, limit: args.limit, cursor: args.cursor, cacheOnly, preferCache })}`);
    case 'conversation': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return getRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}${qs({ port, account, maxTurns: args.maxTurns, cacheOnly, preferCache })}`);
    }
    case 'attachments': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return getRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}/attachments${qs({ port, account, maxTurns: args.maxTurns })}`);
    }
    case 'download':
      return postRaw('/gemini-web/browser/attachments/download', pickDefined(args, ['port', 'account', 'url', 'savePath']));
    case 'connectors':
      return getRaw(`/gemini-web/browser/connectors${qs({ port, account, connector: args.connector, includeTools: args.includeTools })}`);
    case 'turn': {
      const id = requireStr(args, 'responseId');
      if (!id) return err('MISSING_RESPONSE_ID: responseId is required');
      return getRaw(`/gemini-web/browser/turns/${encodeURIComponent(id)}${qs({ port, account })}`);
    }
    default:
      return getRaw(`/gemini-web/browser/${action}${qs({ port, account, cacheOnly, preferCache })}`);
  }
}

export async function handleGeminiWebMutate(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(GEMINI_WEB_WRITE_ACTIONS as readonly string[]).includes(action)) {
    return err(`gemini_web_mutate action must be one of: ${GEMINI_WEB_WRITE_ACTIONS.join(', ')}`);
  }
  switch (action) {
    case 'login':
      return postRaw('/gemini-web/browser/login', pickDefined(args, ['port', 'account', 'profile', 'label', 'autoOpen', 'headless']));
    case 'set-default':
      return postRaw('/gemini-web/browser/accounts/default', pickDefined(args, ['account', 'profile']));
    case 'set-auto-open':
      return postRaw('/gemini-web/browser/accounts/auto-open', pickDefined(args, ['account', 'profile', 'autoOpen']));
    case 'set-enabled':
      return postRaw('/gemini-web/browser/accounts/enabled', pickDefined(args, ['account', 'profile', 'enabled']));
    case 'remove-account':
      return postRaw('/gemini-web/browser/accounts/remove', pickDefined(args, ['account', 'profile', 'deleteProfileDir', 'closeBrowser']));
    case 'install-idle-banner':
      return postRaw('/gemini-web/browser/install-idle-banner', pickDefined(args, ['port', 'account']));
    case 'send':
      return postRaw(
        '/gemini-web/browser/send',
        pickDefined(args, ['port', 'account', 'convId', 'createNew', 'mode', 'prompt', 'mentions', 'requireMentions', 'model', 'thinkingLevel', 'tool', 'timeoutMs']),
      );
    case 'create':
      return postRaw(
        '/gemini-web/browser/conversations/create',
        pickDefined(args, ['port', 'account', 'mode', 'prompt', 'mentions', 'requireMentions', 'model', 'thinkingLevel', 'tool', 'timeoutMs']),
      );
    case 'rename': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return postRaw(
        `/gemini-web/browser/conversations/${encodeURIComponent(id)}/rename`,
        pickDefined(args, ['port', 'account', 'title']),
      );
    }
    case 'delete': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return postRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}/delete`, pickDefined(args, ['port', 'account']));
    }
    case 'switch-mode':
      return postRaw('/gemini-web/browser/mode/switch', pickDefined(args, ['port', 'account', 'mode']));
    case 'switch-model':
      return postRaw('/gemini-web/browser/models/switch', pickDefined(args, ['port', 'account', 'model', 'thinkingLevel']));
    case 'select-tool':
      return postRaw('/gemini-web/browser/tools/select', pickDefined(args, ['port', 'account', 'tool']));
    case 'upload':
      return postRaw('/gemini-web/browser/attachments/upload', pickDefined(args, ['port', 'account', 'filename', 'contentBase64', 'mimeType']));
    case 'process-file':
      return postRaw('/gemini-web/browser/attachments/process-file', pickDefined(args, ['port', 'account', 'blobPath', 'filename', 'mimeType']));
    case 'refresh-connector':
      return postRaw('/gemini-web/browser/connectors/refresh', pickDefined(args, ['port', 'account', 'connector', 'serverId', 'timeoutMs']));
    case 'grant-connector-tools':
      return postRaw('/gemini-web/browser/connectors/grant-tools', pickDefined(args, ['port', 'account', 'connector', 'serverId', 'state', 'tools', 'timeoutMs']));
    case 'rpc':
      return postRaw('/gemini-web/browser/rpc', pickDefined(args, ['port', 'account', 'rpcId', 'args']));
    default:
      return err(`UNKNOWN_ACTION: ${action}`);
  }
}

export const GEMINI_WEB_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  gemini_web_query: handleGeminiWebQuery,
  gemini_web_mutate: handleGeminiWebMutate,
};
