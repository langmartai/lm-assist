/**
 * Non-Claude cross-platform workspace REST routes:
 *   POST /workspace/shell-exec
 *   POST /workspace/fs-write
 *   POST /workspace/fs-edit
 *   POST /workspace/fs-grep
 *   POST /workspace/git-query
 *   POST /workspace/git-mutate
 *   POST /workspace/http-probe
 *   POST /workspace/web-check
 */

import type { RouteHandler, RouteContext, ParsedRequest } from '../index';
import {
  WorkspaceError,
  fsEdit,
  fsGrep,
  fsWrite,
  gitMutate,
  gitQuery,
  httpProbe,
  shellExec,
  webCheck,
} from '../../workspace';

function fail(e: unknown): { success: false; error: { code: string; message: string } } {
  if (e instanceof WorkspaceError) {
    return { success: false, error: { code: e.code, message: e.message } };
  }
  return {
    success: false,
    error: { code: 'EXEC_FAILED', message: e instanceof Error ? e.message : String(e) },
  };
}

function bodyOf(req: ParsedRequest): Record<string, any> {
  return (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
}

export function createWorkspaceRoutes(_ctx: RouteContext): RouteHandler[] {
  return [
    {
      method: 'POST',
      pattern: /^\/workspace\/shell-exec$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await shellExec({
              command: b.command,
              cwd: b.cwd,
              shell: b.shell,
              timeoutMs: b.timeoutMs,
              maxOutputBytes: b.maxOutputBytes,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/fs-write$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await fsWrite({
              path: b.path,
              content: b.content,
              createDirs: b.createDirs,
              overwrite: b.overwrite,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/fs-edit$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await fsEdit({
              path: b.path,
              target: b.target,
              replacement: b.replacement,
              replaceAll: b.replaceAll,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/fs-grep$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await fsGrep({
              path: b.path,
              pattern: b.pattern,
              regex: b.regex,
              ignoreCase: b.ignoreCase,
              glob: b.glob,
              maxMatches: b.maxMatches,
              maxFiles: b.maxFiles,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/git-query$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await gitQuery({
              cwd: b.cwd,
              action: b.action,
              limit: b.limit,
              path: b.path,
              staged: b.staged,
              ref: b.ref,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/git-mutate$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await gitMutate({
              cwd: b.cwd,
              action: b.action,
              branch: b.branch,
              base: b.base,
              create: b.create,
              files: b.files,
              message: b.message,
              remote: b.remote,
              setUpstream: b.setUpstream,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/http-probe$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await httpProbe({
              url: b.url,
              method: b.method,
              headers: b.headers,
              body: b.body,
              timeoutMs: b.timeoutMs,
              maxBytes: b.maxBytes,
              followRedirects: b.followRedirects,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
    {
      method: 'POST',
      pattern: /^\/workspace\/web-check$/,
      handler: async (req) => {
        try {
          const b = bodyOf(req);
          return {
            success: true,
            data: await webCheck({
              url: b.url,
              waitFor: b.waitFor,
              click: b.click,
              fill: b.fill,
              evalExpr: b.evalExpr,
              timeoutMs: b.timeoutMs,
              viewport: b.viewport,
              screenshotPath: b.screenshotPath,
              fullPage: b.fullPage,
              maxTextChars: b.maxTextChars,
            }),
          };
        } catch (e) { return fail(e); }
      },
    },
  ];
}
