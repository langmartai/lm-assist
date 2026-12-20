/**
 * Antigravity session REST routes — separate from Claude Code `/sessions/*`.
 *
 *   GET /antigravity-sessions       → list local Antigravity desktop (and CLI) sessions
 *   GET /antigravity-sessions/:id   → session summary, conversation, steps, artifacts, subagents
 */

import type { RouteHandler, RouteContext, ParsedRequest } from '../index';
import {
  AntigravityError,
  getAntigravitySession,
  listAntigravitySessions,
  searchAntigravitySessions,
} from '../../antigravity';

function fail(e: unknown): { success: false; error: { code: string; message: string } } {
  if (e instanceof AntigravityError) {
    return { success: false, error: { code: e.code, message: e.message } };
  }
  return {
    success: false,
    error: { code: 'READ_FAILED', message: e instanceof Error ? e.message : String(e) },
  };
}

function truthy(v: unknown): boolean {
  return v === true || v === '1' || v === 'true' || v === 'yes';
}

function optInt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

export function createAntigravitySessionsRoutes(_ctx: RouteContext): RouteHandler[] {
  return [
    {
      method: 'GET',
      pattern: /^\/antigravity-sessions$/,
      handler: async (req: ParsedRequest) => {
        try {
          const data = listAntigravitySessions({
            scope: req.query.scope,
            project: req.query.project,
            query: req.query.query,
            app: req.query.app,
            includeSubagents: truthy(req.query.includeSubagents),
            limit: optInt(req.query.limit),
            offset: optInt(req.query.offset),
          });
          return { success: true, data };
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-sessions\/search$/,
      handler: async (req: ParsedRequest) => {
        try {
          const data = await searchAntigravitySessions({
            query: req.query.query || req.query.q || '',
            scope: req.query.scope,
            project: req.query.project,
            app: req.query.app,
            includeSubagents: truthy(req.query.includeSubagents),
            limit: optInt(req.query.limit),
          });
          return { success: true, data };
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/antigravity-sessions\/(?<id>[^/]+)$/,
      handler: async (req: ParsedRequest) => {
        try {
          const id = decodeURIComponent(req.params.id || '');
          const data = await getAntigravitySession(id, {
            section: req.query.section,
            offset: optInt(req.query.offset),
            limit: optInt(req.query.limit),
            full: truthy(req.query.full),
            maxChars: optInt(req.query.maxChars),
            includeThinking: truthy(req.query.includeThinking),
            includeToolCalls: truthy(req.query.includeToolCalls),
          });
          return { success: true, data };
        } catch (e) {
          return fail(e);
        }
      },
    },
  ];
}
