/**
 * Multi-account Google Antigravity Web CDP REST routes (`/antigravity-web/*`).
 *
 * Reuses the same signed-in Chrome profiles tracked in
 * `~/.lm-assist/gemini-web/accounts.json` (ports 9225+) so Windows and Linux
 * hosts can inspect Antigravity rate limits, list & connect remote machine
 * profiles, read sessions, and send input to sessions.
 */

import type { RouteHandler, RouteContext } from '../index';
import { antigravityWebAction } from '../../antigravity/antigravity-web-cdp';

function queryOpts(q: Record<string, string | undefined>): Record<string, unknown> {
  const port = typeof q.port === 'string' ? parseInt(q.port, 10) : NaN;
  const limit = typeof q.limit === 'string' ? parseInt(q.limit, 10) : NaN;
  return {
    ...(Number.isFinite(port) && port > 0 ? { port } : {}),
    ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    ...(typeof q.account === 'string' && q.account.trim() ? { account: q.account.trim() } : {}),
    ...(typeof q.profile === 'string' && q.profile.trim() ? { profile: q.profile.trim() } : {}),
    ...(typeof q.machine === 'string' && q.machine.trim() ? { machine: q.machine.trim() } : {}),
    ...(typeof q.instanceId === 'string' && q.instanceId.trim() ? { instanceId: q.instanceId.trim() } : {}),
    ...(typeof q.project === 'string' && q.project.trim() ? { project: q.project.trim() } : {}),
    ...(typeof q.query === 'string' && q.query.trim() ? { query: q.query.trim() } : {}),
    ...(typeof q.convId === 'string' && q.convId.trim() ? { convId: q.convId.trim() } : {}),
    ...(typeof q.href === 'string' && q.href.trim() ? { href: q.href.trim() } : {}),
    ...(typeof q.url === 'string' && q.url.trim() ? { url: q.url.trim() } : {}),
    ...(q.openIfMissing !== undefined ? { openIfMissing: q.openIfMissing !== '0' && q.openIfMissing !== 'false' } : {}),
    ...(q.probe !== undefined ? { probe: q.probe !== '0' && q.probe !== 'false' } : {}),
    ...(q.all !== undefined ? { all: q.all === '1' || q.all === 'true' } : {}),
    ...(q.cacheOnly !== undefined ? { cacheOnly: q.cacheOnly === '1' || q.cacheOnly === 'true' } : {}),
    ...(q.preferCache !== undefined ? { preferCache: q.preferCache === '1' || q.preferCache === 'true' } : {}),
  };
}

function wrap(res: Awaited<ReturnType<typeof antigravityWebAction>>) {
  if (!res.ok) {
    return {
      success: false,
      error: { code: res.code, message: res.message },
      ...(res.data !== undefined ? { data: res.data } : {}),
    };
  }
  return { success: true, data: res.data };
}

export function createAntigravityWebRoutes(_ctx: RouteContext): RouteHandler[] {
  return [
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/accounts$/,
      handler: async (req) => wrap(await antigravityWebAction('accounts', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/status$/,
      handler: async (req) => wrap(await antigravityWebAction('status', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/rate-limits$/,
      handler: async (req) => wrap(await antigravityWebAction('rate-limits', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/machines$/,
      handler: async (req) => wrap(await antigravityWebAction('machines', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/sessions$/,
      handler: async (req) => wrap(await antigravityWebAction('sessions', queryOpts(req.query || {}))),
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-web\/session$/,
      handler: async (req) => wrap(await antigravityWebAction('session', queryOpts(req.query || {}))),
    },
    {
      method: 'POST',
      pattern: /^\/antigravity-web\/open$/,
      handler: async (req) => wrap(await antigravityWebAction('open', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/antigravity-web\/connect-machine$/,
      handler: async (req) => wrap(await antigravityWebAction('connect-machine', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/antigravity-web\/send$/,
      handler: async (req) => wrap(await antigravityWebAction('send', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/antigravity-web\/create$/,
      handler: async (req) => wrap(await antigravityWebAction('create', (req.body || {}) as Record<string, unknown>)),
    },
    {
      method: 'POST',
      pattern: /^\/antigravity-web\/switch-model$/,
      handler: async (req) => wrap(await antigravityWebAction('switch-model', (req.body || {}) as Record<string, unknown>)),
    },
  ];
}
