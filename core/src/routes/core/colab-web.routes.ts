/**
 * Multi-account Google Colab Web CDP REST routes (`/colab-web/*`).
 *
 * Separate from CLI-based `/colab/*` routes so Windows and Linux hosts can
 * control Colab directly via the signed-in Chrome browsers tracked in
 * `~/.lm-assist/gemini-web/accounts.json` (ports 9225+).
 */

import type { RouteHandler, RouteContext } from '../index';
import { colabWebAction } from '../../colab/colab-web-cdp';

function queryOpts(q: Record<string, string | undefined>): Record<string, unknown> {
  const port = typeof q.port === 'string' ? parseInt(q.port, 10) : NaN;
  return {
    ...(Number.isFinite(port) && port > 0 ? { port } : {}),
    ...(typeof q.account === 'string' && q.account.trim() ? { account: q.account.trim() } : {}),
    ...(typeof q.profile === 'string' && q.profile.trim() ? { profile: q.profile.trim() } : {}),
    ...(q.openIfMissing !== undefined ? { openIfMissing: q.openIfMissing !== '0' && q.openIfMissing !== 'false' } : {}),
    ...(q.probe !== undefined ? { probe: q.probe !== '0' && q.probe !== 'false' } : {}),
    ...(q.cleanupCell !== undefined ? { cleanupCell: q.cleanupCell !== '0' && q.cleanupCell !== 'false' } : {}),
  };
}

function wrap(res: Awaited<ReturnType<typeof colabWebAction>>) {
  if (!res.ok) {
    return {
      success: false,
      error: { code: res.code, message: res.message },
      ...(res.data !== undefined ? { data: res.data } : {}),
    };
  }
  return { success: true, data: res.data };
}

export function createColabWebRoutes(_ctx: RouteContext): RouteHandler[] {
  return [
    {
      method: 'GET',
      pattern: /^\/colab-web\/accounts$/,
      handler: async (req) => wrap(await colabWebAction('accounts', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/colab-web\/credits$/,
      handler: async (req) => wrap(await colabWebAction('credits', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/colab-web\/status$/,
      handler: async (req) => wrap(await colabWebAction('status', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/colab-web\/sessions$/,
      handler: async (req) => wrap(await colabWebAction('sessions', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/colab-web\/usage$/,
      handler: async (req) => wrap(await colabWebAction('usage', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/colab-web\/ssh\/status$/,
      handler: async (req) => wrap(await colabWebAction('ssh-status', queryOpts(req.query || {}))),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/open$/,
      handler: async (req) => wrap(await colabWebAction('open', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/connect$/,
      handler: async (req) => wrap(await colabWebAction('connect', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/change-runtime$/,
      handler: async (req) => wrap(await colabWebAction('change-runtime', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/disconnect$/,
      handler: async (req) => wrap(await colabWebAction('disconnect', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/exec-cell$/,
      handler: async (req) => wrap(await colabWebAction('exec-cell', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/ssh\/setup$/,
      handler: async (req) => wrap(await colabWebAction('ssh-setup', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/colab-web\/ssh\/exec$/,
      handler: async (req) => wrap(await colabWebAction('ssh-exec', (req.body || {}) as Record<string, unknown>)),
    },
  ];
}
