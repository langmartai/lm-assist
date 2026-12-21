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
    'Read Gemini Web (gemini.google.com) via the node Chrome CDP port (def 9225): ' +
    'overview, login-status, health-check, identify, models, conversations, conversation, ' +
    'attachments, download, usage, profile, gems, saved-info, scheduled-tasks, extensions, ' +
    'notebooks, subscription, turn. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...GEMINI_WEB_READ_ACTIONS] },
      port: { type: 'number', description: 'CDP port (def 9225).' },
      convId: { type: 'string', description: 'c_<hex> or <hex> for conversation/attachments.' },
      responseId: { type: 'string', description: 'r_<hex> or <hex> for turn.' },
      url: { type: 'string', description: 'Allowlisted Google attachment URL for download.' },
      limit: { type: 'number', description: 'Conversation list cap.' },
      cursor: { type: 'string', description: 'Pagination cursor.' },
      maxTurns: { type: 'number', description: 'Max turns for conversation/attachments.' },
    },
    required: ['action'],
  },
};

export const geminiWebMutateToolDef = {
  name: 'gemini_web_mutate',
  description:
    'Drive Gemini Web (gemini.google.com) via CDP (def 9225): login, install-idle-banner, ' +
    'send (text/image/video), create, rename, delete (DESTRUCTIVE), switch-model, select-tool, ' +
    'upload (25MiB max), process-file, rpc. WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...GEMINI_WEB_WRITE_ACTIONS] },
      port: { type: 'number', description: 'CDP port (def 9225).' },
      profile: { type: 'string', description: 'Login profile name.' },
      headless: { type: 'boolean' },
      convId: { type: 'string', description: 'Target conversation id.' },
      createNew: { type: 'boolean' },
      prompt: { type: 'string' },
      model: { type: 'string' },
      thinkingLevel: { description: 'low|medium|high or 1|4|2.' },
      tool: { type: 'string', description: 'image|video|music|canvas or label.' },
      title: { type: 'string', description: 'New title for rename.' },
      filename: { type: 'string' },
      contentBase64: { type: 'string' },
      mimeType: { type: 'string' },
      blobPath: { type: 'string' },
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
  switch (action) {
    case 'overview':
      return getRaw(`/gemini-web/browser/overview${qs({ port, limit: args.limit })}`);
    case 'login-status':
      return getRaw(`/gemini-web/browser/login/status${qs({ port })}`);
    case 'health-check':
      return getRaw(`/gemini-web/browser/health-check${qs({ port })}`);
    case 'identify':
      return getRaw(`/gemini-web/browser/identify${qs({ port })}`);
    case 'models':
      return getRaw(`/gemini-web/browser/models${qs({ port })}`);
    case 'conversations':
      return getRaw(`/gemini-web/browser/conversations${qs({ port, limit: args.limit, cursor: args.cursor })}`);
    case 'conversation': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return getRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}${qs({ port, maxTurns: args.maxTurns })}`);
    }
    case 'attachments': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return getRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}/attachments${qs({ port, maxTurns: args.maxTurns })}`);
    }
    case 'download':
      return postRaw('/gemini-web/browser/attachments/download', pickDefined(args, ['port', 'url']));
    case 'turn': {
      const id = requireStr(args, 'responseId');
      if (!id) return err('MISSING_RESPONSE_ID: responseId is required');
      return getRaw(`/gemini-web/browser/turns/${encodeURIComponent(id)}${qs({ port })}`);
    }
    default:
      return getRaw(`/gemini-web/browser/${action}${qs({ port })}`);
  }
}

export async function handleGeminiWebMutate(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(GEMINI_WEB_WRITE_ACTIONS as readonly string[]).includes(action)) {
    return err(`gemini_web_mutate action must be one of: ${GEMINI_WEB_WRITE_ACTIONS.join(', ')}`);
  }
  switch (action) {
    case 'login':
      return postRaw('/gemini-web/browser/login', pickDefined(args, ['port', 'profile', 'headless']));
    case 'install-idle-banner':
      return postRaw('/gemini-web/browser/install-idle-banner', pickDefined(args, ['port']));
    case 'send':
      return postRaw(
        '/gemini-web/browser/send',
        pickDefined(args, ['port', 'convId', 'createNew', 'prompt', 'model', 'thinkingLevel', 'tool', 'timeoutMs']),
      );
    case 'create':
      return postRaw(
        '/gemini-web/browser/conversations/create',
        pickDefined(args, ['port', 'prompt', 'model', 'thinkingLevel', 'tool', 'timeoutMs']),
      );
    case 'rename': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return postRaw(
        `/gemini-web/browser/conversations/${encodeURIComponent(id)}/rename`,
        pickDefined(args, ['port', 'title']),
      );
    }
    case 'delete': {
      const id = requireStr(args, 'convId');
      if (!id) return err('MISSING_CONV_ID: convId is required');
      return postRaw(`/gemini-web/browser/conversations/${encodeURIComponent(id)}/delete`, pickDefined(args, ['port']));
    }
    case 'switch-model':
      return postRaw('/gemini-web/browser/models/switch', pickDefined(args, ['port', 'model', 'thinkingLevel']));
    case 'select-tool':
      return postRaw('/gemini-web/browser/tools/select', pickDefined(args, ['port', 'tool']));
    case 'upload':
      return postRaw('/gemini-web/browser/attachments/upload', pickDefined(args, ['port', 'filename', 'contentBase64', 'mimeType']));
    case 'process-file':
      return postRaw('/gemini-web/browser/attachments/process-file', pickDefined(args, ['port', 'blobPath', 'filename', 'mimeType']));
    case 'rpc':
      return postRaw('/gemini-web/browser/rpc', pickDefined(args, ['port', 'rpcId', 'args']));
    default:
      return err(`UNKNOWN_ACTION: ${action}`);
  }
}

export const GEMINI_WEB_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  gemini_web_query: handleGeminiWebQuery,
  gemini_web_mutate: handleGeminiWebMutate,
};
