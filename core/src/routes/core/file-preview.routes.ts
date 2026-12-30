/**
 * Core File Preview Routes — selected-file whitelist preview for Universal UI.
 *
 * Security boundary:
 *   - POST   /file-preview/sets                      (Core/MCP only — NOT granted to UI pane)
 *   - GET    /file-preview/sets                      (Core/MCP only — NOT granted to UI pane)
 *   - DELETE /file-preview/sets/:setId               (Core/MCP only — NOT granted to UI pane)
 *   - POST   /file-preview/handoff/consume           (Core/MCP only — NOT granted to UI pane)
 *   - GET    /file-preview/sets/:setId               (UI pane granted, exact:true, GET)
 *   - GET    /file-preview/sets/:setId/items/:itemId (UI pane granted, exact:true, GET)
 *   - POST   /file-preview/sets/:setId/handoff       (UI pane granted, exact:true, POST)
 *   - POST   /file-preview/sets/:setId/comments      (UI pane granted, exact:true, POST)
 *
 * Zero-leakage guarantees on pane-facing routes:
 *   - No original filenames, folder names, or absolute disk paths in JSON,
 *     Content-Disposition, ETag, or error responses.
 *   - Errors map strictly to fixed codes/messages: SET_NOT_FOUND,
 *     ITEM_UNAVAILABLE, INTERNAL_ERROR.
 */

import * as os from 'os';
import type { RouteHandler, RouteContext, ParsedRequest } from '../index';
import {
  FilePreviewError,
  FilePreviewStore,
  getFilePreviewStore,
  sanitizedDownloadFilename,
  type FilePreviewKind,
  type PreviewItemInput,
} from '../../file-preview/store';
import type { UiOriginInput } from '../../ui-pages/origin';
import {
  PreviewHandoffStore,
  getPreviewHandoffStore,
  type HandoffItemInput,
  type RegionAnnotation,
} from '../../file-preview/handoff';
import {
  saveFileComments,
  type PhotoCommentInput,
} from '../../file-preview/comments';
import { sensitiveReadReason } from '../../file-transfer/fs-inspect';
import { addressingFor, listReportableUis, rememberAddressing } from '../../ui-pages/manager';
import { gatewayCall, readUiAddress } from '../../ui-pages/gateway-client';
import { loadServicePorts } from '../../hub-client/hub-config';
import { mintEntryToken } from '../../ui-pages/local-tier/token';

export const FILE_PREVIEW_UI_ID = 'assist-file-preview';

function firstLanIp(): string | null {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}

function localUiPortOf(ports: ReturnType<typeof loadServicePorts>): number | null {
  if (ports.localUiPort) return ports.localUiPort;
  return ports.uiWebPort ? ports.uiWebPort + 1 : null;
}

async function resolvePreviewUrls(setId: string): Promise<{ url: string | null; localUrl: string | null }> {
  let origin: string | null = addressingFor(FILE_PREVIEW_UI_ID).origin || null;

  // If origin isn't cached yet, ask the gateway overview once and cache it.
  if (!origin) {
    try {
      const ov = await gatewayCall('GET', '/registry/uis/overview');
      const rows = ((ov.data as { uis?: Array<{ uiId?: string; uiKey?: string; origin?: string }> })?.uis) || [];
      const hit = rows.find((r) => r.uiId === FILE_PREVIEW_UI_ID);
      if (hit) {
        const addr = readUiAddress(hit);
        if (addr.origin) {
          rememberAddressing(FILE_PREVIEW_UI_ID, addr);
          origin = addr.origin;
        }
      }
    } catch {
      // Gateway unavailable or node not registered — leave url null, localUrl may still work
    }
  }

  const url = origin ? `${origin.replace(/\/$/, '')}/?set=${encodeURIComponent(setId)}` : null;

  let localUrl: string | null = null;
  try {
    const ports = loadServicePorts();
    const localPort = localUiPortOf(ports);
    const ip = firstLanIp();
    if (ports.uiWebPort && localPort && ip && listReportableUis().some((u) => u.uiId === FILE_PREVIEW_UI_ID)) {
      const token = mintEntryToken(FILE_PREVIEW_UI_ID);
      localUrl = `http://${ip}:${localPort}/ui/${FILE_PREVIEW_UI_ID}/?lt=${token}&set=${encodeURIComponent(setId)}`;
    }
  } catch {
    // Non-fatal: local serving tier may not be configured
  }

  return { url, localUrl };
}

function handleError(e: unknown): { success: false; httpStatus: number; error: { code: string; message: string; details?: unknown } } {
  if (e instanceof FilePreviewError) {
    return {
      success: false,
      httpStatus: e.httpStatus,
      error: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) },
    };
  }
  return {
    success: false,
    httpStatus: 500,
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  };
}

/**
 * Strictly sanitized error handler for public / pane-facing routes.
 * Never leaks Node.js ENOENT/EACCES messages, file paths, or stack details.
 */
function handlePublicError(e: unknown): { success: false; httpStatus: number; error: { code: string; message: string } } {
  if (e instanceof FilePreviewError) {
    if (e.code === 'SET_NOT_FOUND') {
      return {
        success: false,
        httpStatus: 404,
        error: { code: 'SET_NOT_FOUND', message: 'Preview set not found or expired' },
      };
    }
    if (e.code === 'ITEM_UNAVAILABLE') {
      return {
        success: false,
        httpStatus: e.httpStatus || 404,
        error: { code: 'ITEM_UNAVAILABLE', message: 'Preview item unavailable' },
      };
    }
    if (e.code === 'INVALID_ANNOTATION' || e.code === 'INVALID_COMMENT' || e.code === 'INVALID_ITEMS') {
      return {
        success: false,
        httpStatus: 400,
        error: { code: e.code, message: e.message },
      };
    }
  }
  return {
    success: false,
    httpStatus: 500,
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  };
}

export interface FilePreviewRouteDeps {
  store?: FilePreviewStore;
  handoffStore?: PreviewHandoffStore;
  resolveUrls?: (setId: string) => Promise<{ url: string | null; localUrl: string | null }>;
}

export function createFilePreviewRoutes(_ctx: RouteContext, deps: FilePreviewRouteDeps = {}): RouteHandler[] {
  const getStore = () => deps.store ?? getFilePreviewStore();
  const getHandoffStore = () => deps.handoffStore ?? getPreviewHandoffStore();
  const getUrls = deps.resolveUrls ?? resolvePreviewUrls;

  return [
    {
      method: 'POST',
      pattern: /^\/file-preview\/sets$/,
      handler: async (req: ParsedRequest) => {
        try {
          const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const paths = Array.isArray(b.paths) ? b.paths.map(String) : undefined;
          const items = Array.isArray(b.items)
            ? b.items
                .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object')
                .map((it): PreviewItemInput => ({
                  path: String(it.path ?? ''),
                  ...(typeof it.label === 'string' ? { label: it.label } : {}),
                }))
            : undefined;
          const title = typeof b.title === 'string' ? b.title : undefined;
          const ttlSec = typeof b.ttlSec === 'number' ? b.ttlSec : undefined;
          const allowedKinds = Array.isArray(b.allowedKinds)
            ? (b.allowedKinds.map(String) as FilePreviewKind[])
            : undefined;
          const stripMetadata = typeof b.stripMetadata === 'boolean' ? b.stripMetadata : undefined;
          let origin: UiOriginInput | undefined;
          if (b.origin && typeof b.origin === 'object' && !Array.isArray(b.origin)) {
            origin = { ...(b.origin as UiOriginInput) };
          }
          if (typeof b.aiIntent === 'string' && b.aiIntent.trim()) {
            origin = origin ? { ...origin, aiIntent: origin.aiIntent ?? b.aiIntent } : { aiIntent: b.aiIntent };
          }

          const { set, rejected } = await getStore().createSet({
            paths,
            items,
            title,
            ttlSec,
            allowedKinds,
            stripMetadata,
            ...(origin ? { origin } : {}),
          });
          const { url, localUrl } = await getUrls(set.setId);
          return {
            success: true,
            data: {
              ...set,
              uiId: FILE_PREVIEW_UI_ID,
              url,
              localUrl,
              rejected,
            },
          };
        } catch (e) {
          return handleError(e);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/file-preview\/sets$/,
      handler: async (req: ParsedRequest) => {
        try {
          const q = req.query || {};
          const conversationKey = typeof q.conversationKey === 'string' && q.conversationKey.trim() ? q.conversationKey.trim() : undefined;
          const taskId = typeof q.taskId === 'string' && q.taskId.trim() ? q.taskId.trim() : undefined;
          const surface = typeof q.surface === 'string' && q.surface.trim() ? q.surface.trim() : undefined;
          const includeExpired = q.includeExpired === '1' || q.includeExpired === 'true';
          const sets =
            conversationKey || taskId || surface || includeExpired
              ? getStore().listSetsByOrigin({ conversationKey, taskId, surface, includeExpired })
              : getStore().listSets();
          return { success: true, data: { sets } };
        } catch (e) {
          return handleError(e);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/file-preview\/sets\/(?<setId>[a-zA-Z0-9_-]+)$/,
      handler: async (req: ParsedRequest) => {
        try {
          const set = getStore().getSet(req.params.setId);
          if (!set) {
            return {
              success: false,
              httpStatus: 404,
              error: { code: 'SET_NOT_FOUND', message: 'Preview set not found or expired' },
            };
          }
          return { success: true, data: set };
        } catch (e) {
          return handlePublicError(e);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/file-preview\/sets\/(?<setId>[a-zA-Z0-9_-]+)\/items\/(?<itemId>[a-zA-Z0-9_-]+)$/,
      handler: async (req: ParsedRequest) => {
        try {
          const { buffer, item } = await getStore().readItem(req.params.setId, req.params.itemId);
          const isDownload = req.query?.download === '1' || req.query?.download === 'true';
          const contentDisposition = isDownload
            ? `attachment; filename="${sanitizedDownloadFilename(item)}"`
            : 'inline';
          const headers: Record<string, string> = {
            'Content-Type': item.mime,
            'Content-Length': String(buffer.length),
            'Content-Disposition': contentDisposition,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=300',
          };
          // Prevent script execution if an SVG is ever opened directly
          if (item.mime === 'image/svg+xml') {
            headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
          }

          if (req.raw?.res && !req.raw.res.headersSent) {
            req.raw.res.writeHead(200, headers);
            req.raw.res.end(buffer);
            return { success: true };
          }
          return {
            success: true,
            binary: true,
            data: buffer,
            headers,
          };
        } catch (e) {
          return handlePublicError(e);
        }
      },
    },
    {
      method: 'POST',
      pattern: /^\/file-preview\/sets\/(?<setId>[a-zA-Z0-9_-]+)\/comments$/,
      handler: async (req: ParsedRequest) => {
        try {
          const store = getStore();
          const set = store.getSet(req.params.setId);
          if (!set) {
            throw new FilePreviewError('SET_NOT_FOUND', 'Preview set not found or expired', 404);
          }

          const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const itemId = typeof b.itemId === 'string' ? b.itemId.trim() : '';
          if (!itemId) {
            throw new FilePreviewError('INVALID_ITEMS', 'itemId is required', 400);
          }

          const realPath = store.getItemRealPath(req.params.setId, itemId);
          if (!realPath) {
            throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 404);
          }

          // Re-check secret gate before persisting against the whitelisted file
          if (sensitiveReadReason(realPath)) {
            throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 403);
          }

          const hasComments = Object.prototype.hasOwnProperty.call(b, 'comments') && b.comments !== undefined;
          const hasAnnotations = Object.prototype.hasOwnProperty.call(b, 'annotations') && b.annotations !== undefined;

          const saved = saveFileComments(realPath, {
            ...(hasComments ? { comments: b.comments as PhotoCommentInput[] } : {}),
            ...(hasAnnotations ? { annotations: b.annotations as RegionAnnotation[] } : {}),
          });

          return {
            success: true,
            data: {
              itemId,
              comments: saved.comments,
              annotations: saved.annotations,
              updatedAt: saved.updatedAt,
            },
          };
        } catch (e) {
          return handlePublicError(e);
        }
      },
    },
    {
      method: 'POST',
      pattern: /^\/file-preview\/sets\/(?<setId>[a-zA-Z0-9_-]+)\/handoff$/,
      handler: async (req: ParsedRequest) => {
        try {
          const store = getStore();
          const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const prompt = typeof b.prompt === 'string' ? b.prompt : '';
          const items = Array.isArray(b.items) ? (b.items as HandoffItemInput[]) : [];
          const ttlSec = typeof b.ttlSec === 'number' ? b.ttlSec : undefined;

          const result = getHandoffStore().createHandoff(
            { setId: req.params.setId, prompt, items, ttlSec },
            store,
          );

          // Persist any submitted annotations/comments (preserving existing values for omitted fields)
          for (const entry of items) {
            if (!entry || typeof entry.itemId !== 'string') continue;
            const hasAnns = Array.isArray(entry.annotations) && entry.annotations.length > 0;
            const hasComments = Array.isArray(entry.comments);
            if (!hasAnns && !hasComments) continue;
            const realPath = store.getItemRealPath(req.params.setId, entry.itemId.trim());
            if (!realPath || sensitiveReadReason(realPath)) continue;
            try {
              saveFileComments(realPath, {
                ...(hasAnns ? { annotations: entry.annotations } : {}),
                ...(hasComments ? { comments: entry.comments } : {}),
              });
            } catch (persistErr) {
              const msg = persistErr instanceof Error ? persistErr.message : String(persistErr);
              console.warn(`[file-preview/routes] Failed to persist handoff notes: ${msg}`);
            }
          }

          return { success: true, data: result };
        } catch (e) {
          return handlePublicError(e);
        }
      },
    },
    {
      method: 'POST',
      pattern: /^\/file-preview\/handoff\/consume$/,
      handler: async (req: ParsedRequest) => {
        try {
          const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const code = typeof b.code === 'string' ? b.code : '';
          const includeAnnotatedOverlay = typeof b.includeAnnotatedOverlay === 'boolean'
            ? b.includeAnnotatedOverlay
            : undefined;
          const includeOriginal = typeof b.includeOriginal === 'boolean'
            ? b.includeOriginal
            : undefined;

          const result = await getHandoffStore().consumeHandoff(
            code,
            { includeAnnotatedOverlay, includeOriginal },
            getStore(),
          );
          return { success: true, data: result };
        } catch (e) {
          return handleError(e);
        }
      },
    },
    {
      method: 'DELETE',
      pattern: /^\/file-preview\/sets\/(?<setId>[a-zA-Z0-9_-]+)$/,
      handler: async (req: ParsedRequest) => {
        try {
          const deleted = getStore().deleteSet(req.params.setId);
          return { success: true, data: { setId: req.params.setId, deleted } };
        } catch (e) {
          return handleError(e);
        }
      },
    },
  ];
}
