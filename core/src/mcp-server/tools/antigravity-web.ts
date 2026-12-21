/**
 * Multi-account Google Antigravity Web CDP MCP tools (`antigravity` category):
 *   - `antigravity_web_query`  (read)  — accounts, status, rate-limits, machines, sessions, session
 *   - `antigravity_web_mutate` (write) — open, connect-machine, send, create, switch-model
 */

import { ok, err, workerGetRaw, workerPostRaw, type McpToolResult } from './_passthrough';
import { ANTIGRAVITY_WEB_READ_ACTIONS, ANTIGRAVITY_WEB_WRITE_ACTIONS } from '../../antigravity/antigravity-web-cdp';

function pretty(data: unknown): string {
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function fmtErr(raw: { error?: { code?: string; message?: string } | string }): string {
  if (!raw.error) return 'Antigravity Web request failed';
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

function pickDefined(a: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (a[k] !== undefined && a[k] !== null) out[k] = a[k];
  }
  return out;
}

// Keep descriptions/schemas concise to stay within the 330 KB catalog budget.
export const antigravityWebQueryToolDef = {
  name: 'antigravity_web_query',
  description: 'Read multi-account Antigravity Web (9225+): accounts, status, rate-limits (per-model quota/reset), machines (remote profiles), sessions, session. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...ANTIGRAVITY_WEB_READ_ACTIONS] },
      account: { type: 'string', description: 'Email/profile.' },
      port: { type: 'number' },
      all: { type: 'boolean' },
      probe: { type: 'boolean' },
      openIfMissing: { type: 'boolean' },
      machine: { type: 'string', description: 'Remote machine name or "cloud".' },
      instanceId: { type: 'string' },
      project: { type: 'string' },
      query: { type: 'string' },
      convId: { type: 'string' },
      href: { type: 'string' },
      url: { type: 'string' },
      limit: { type: 'number' },
      cacheOnly: { type: 'boolean', description: 'Return cached value only without live CDP fetch.' },
      preferCache: { type: 'boolean', description: 'Return cached value if present, else live fetch.' },
    },
    required: ['action'],
  },
};

export const antigravityWebMutateToolDef = {
  name: 'antigravity_web_mutate',
  description: 'Drive multi-account Antigravity Web: open, connect-machine (remote machine or cloud), send (input to session or new), create, switch-model. WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...ANTIGRAVITY_WEB_WRITE_ACTIONS] },
      account: { type: 'string', description: 'Email/profile.' },
      port: { type: 'number' },
      machine: { type: 'string', description: 'Remote machine name, instanceId, "cloud", or "all".' },
      instanceId: { type: 'string' },
      convId: { type: 'string' },
      href: { type: 'string' },
      url: { type: 'string' },
      createNew: { type: 'boolean' },
      prompt: { type: 'string' },
      model: { type: 'string' },
      waitForReply: { type: 'boolean' },
      timeoutMs: { type: 'number' },
    },
    required: ['action'],
  },
};

export const ANTIGRAVITY_WEB_TOOL_DEFS = [antigravityWebQueryToolDef, antigravityWebMutateToolDef] as const;

export async function handleAntigravityWebQuery(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(ANTIGRAVITY_WEB_READ_ACTIONS as readonly string[]).includes(action)) {
    return err(`antigravity_web_query action must be one of: ${ANTIGRAVITY_WEB_READ_ACTIONS.join(', ')}`);
  }
  const route = `/antigravity-web/${action}`;
  const raw = await workerGetRaw(
    `${route}${qs(pickDefined(args, ['account', 'port', 'all', 'probe', 'openIfMissing', 'machine', 'instanceId', 'project', 'query', 'convId', 'href', 'url', 'limit', 'cacheOnly', 'preferCache']))}`,
  );
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

export async function handleAntigravityWebMutate(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(ANTIGRAVITY_WEB_WRITE_ACTIONS as readonly string[]).includes(action)) {
    return err(`antigravity_web_mutate action must be one of: ${ANTIGRAVITY_WEB_WRITE_ACTIONS.join(', ')}`);
  }
  const route = `/antigravity-web/${action}`;
  const raw = await workerPostRaw(
    route,
    pickDefined(args, [
      'account', 'port', 'machine', 'instanceId', 'convId', 'href', 'url',
      'createNew', 'prompt', 'model', 'waitForReply', 'timeoutMs',
    ]),
  );
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

export const ANTIGRAVITY_WEB_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  antigravity_web_query: handleAntigravityWebQuery,
  antigravity_web_mutate: handleAntigravityWebMutate,
};
