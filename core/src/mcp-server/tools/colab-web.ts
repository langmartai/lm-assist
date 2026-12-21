/**
 * Multi-account Google Colab Web CDP MCP tools (`colab` category):
 *   - `colab_web_query`  (read)  — accounts, credits, status, sessions, usage, ssh-status
 *   - `colab_web_mutate` (write) — open, connect, change-runtime, disconnect, exec-cell, ssh-setup, ssh-exec
 */

import { ok, err, workerGetRaw, workerPostRaw, type McpToolResult } from './_passthrough';
import { COLAB_WEB_READ_ACTIONS, COLAB_WEB_WRITE_ACTIONS } from '../../colab/colab-web-cdp';

function pretty(data: unknown): string {
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function fmtErr(raw: { error?: { code?: string; message?: string } | string }): string {
  if (!raw.error) return 'Colab Web request failed';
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
export const colabWebQueryToolDef = {
  name: 'colab_web_query',
  description: 'Read multi-account Colab Web (9225+): accounts, credits (CCU balance/rate/GPUs), status, sessions, usage, ssh-status. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...COLAB_WEB_READ_ACTIONS] },
      account: { type: 'string', description: 'Email/profile.' },
      port: { type: 'number' },
      probe: { type: 'boolean' },
      openIfMissing: { type: 'boolean' },
    },
    required: ['action'],
  },
};

export const colabWebMutateToolDef = {
  name: 'colab_web_mutate',
  description: 'Control multi-account Colab Web: open, connect, change-runtime (GPU/TPU+connectAfter/sshAfter), disconnect, exec-cell, ssh-setup, ssh-exec. WRITE.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: { type: 'string', enum: [...COLAB_WEB_WRITE_ACTIONS] },
      account: { type: 'string', description: 'Email/profile.' },
      port: { type: 'number' },
      createNew: { type: 'boolean' },
      notebookUrl: { type: 'string' },
      accelerator: { type: 'string', description: 'cpu|t4|l4|g4|a100|h100|v5e-1|v6e-1' },
      gpu: { type: 'string' },
      highRam: { type: 'boolean' },
      connectAfter: { type: 'boolean' },
      sshAfter: { type: 'boolean' },
      deleteRuntime: { type: 'boolean' },
      all: { type: 'boolean' },
      code: { type: 'string' },
      command: { type: 'string' },
      cwd: { type: 'string' },
      host: { type: 'string' },
      provider: { type: 'string', enum: ['cloudflared', 'ngrok'] },
      publicKey: { type: 'string' },
      autoConnect: { type: 'boolean' },
      timeoutMs: { type: 'number' },
    },
    required: ['action'],
  },
};

export const COLAB_WEB_TOOL_DEFS = [colabWebQueryToolDef, colabWebMutateToolDef] as const;

export async function handleColabWebQuery(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(COLAB_WEB_READ_ACTIONS as readonly string[]).includes(action)) {
    return err(`colab_web_query action must be one of: ${COLAB_WEB_READ_ACTIONS.join(', ')}`);
  }
  const route = action === 'ssh-status' ? '/colab-web/ssh/status' : `/colab-web/${action}`;
  const raw = await workerGetRaw(`${route}${qs(pickDefined(args, ['account', 'port', 'probe', 'openIfMissing']))}`);
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

export async function handleColabWebMutate(args: Record<string, unknown>): Promise<McpToolResult> {
  const action = String(args.action || '').trim();
  if (!(COLAB_WEB_WRITE_ACTIONS as readonly string[]).includes(action)) {
    return err(`colab_web_mutate action must be one of: ${COLAB_WEB_WRITE_ACTIONS.join(', ')}`);
  }
  const route =
    action === 'ssh-setup'
      ? '/colab-web/ssh/setup'
      : action === 'ssh-exec'
        ? '/colab-web/ssh/exec'
        : `/colab-web/${action}`;
  const raw = await workerPostRaw(
    route,
    pickDefined(args, [
      'account', 'port', 'createNew', 'notebookUrl', 'accelerator', 'gpu', 'highRam',
      'connectAfter', 'sshAfter', 'deleteRuntime', 'all', 'code', 'command', 'cwd',
      'host', 'provider', 'publicKey', 'autoConnect', 'timeoutMs',
    ]),
  );
  if (!raw.success || raw.data === undefined) return err(fmtErr(raw));
  return ok(pretty(raw.data));
}

export const COLAB_WEB_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  colab_web_query: handleColabWebQuery,
  colab_web_mutate: handleColabWebMutate,
};
