/**
 * Selected-File Remote Preview MCP tool (`preview_files`).
 *
 * Creates a short-lived, whitelist-only, zero-leakage preview set on the target
 * node (`POST /file-preview/sets`) and returns a direct Universal UI link
 * (`assist-file-preview` via `ui-gateway` on langmart.ai, plus optional LAN
 * `localUrl`) so the user can view selected photos or documents in any browser
 * (Desktop / iPad / Mobile) without exposing filenames, paths, or sibling files.
 */

import { ok, err, workerPost, workerPostRaw } from './_passthrough';
import type { McpToolResult } from '../configure';
import { currentMcpContext } from '../principal-context';
import { resolveCallerCandidates } from '../mcp-session-resolver';
import {
  buildSurfaceReturnUrl,
  type UiOriginContext,
  type UiOriginInput,
  type UiOriginSurface,
} from '../../ui-pages/origin';

export const FILE_PREVIEW_UI_ID = 'assist-file-preview';
export const DEFAULT_ONE_TIME_ENTRY_TTL_SEC = 300;
export const DEFAULT_MULTI_TIME_ENTRY_TTL_SEC = 3600;
export const DEFAULT_MULTI_TIME_MAX_USES = 10;

export type PreviewAccessMode = 'multi-time' | 'one-time' | 'owner';

export interface PreviewGrantRule {
  service: 'node';
  pathPrefix: string;
  verbs: string[];
  exact: true;
}

/**
 * Build a strict single-set grantOverride for one-time browser access so the
 * minted session can ONLY read, fetch items from, and handoff THIS exact setId.
 */
export function buildFilePreviewGrantOverride(setId: string): PreviewGrantRule[] {
  return [
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}`, verbs: ['GET'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/items/*`, verbs: ['GET'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/handoff`, verbs: ['POST'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/comments`, verbs: ['POST'], exact: true },
  ];
}

export const previewFilesToolDef = {
  name: 'preview_files',
  description:
    'Create a temporary, whitelist-only, zero-leak remote preview link (via Universal UI ' +
    '`assist-file-preview` on ui.langmart.ai) for SPECIFIC selected local files (photos/images ' +
    'today; architecture ready for markdown/text). By default (`accessMode: "multi-time"`), mints ' +
    'a bounded, revocable, multi-use no-OAuth internet entry URL (`mte_...`, default 10 uses / 1h) ' +
    'pinned strictly to this exact preview setId (works across multiple tabs/devices and survives ' +
    'chat-app HEAD prefetchers; zero access to other sets, other UIs, other node routes, or ' +
    'platform/model-call APIs; automatically falls back to single-use `one-time` or OAuth `url` ' +
    'if an older gateway lacks `/multi-time-entry`). Pass `accessMode: "one-time"` for strict ' +
    'single-click access or `accessMode: "owner"` for standard OAuth only. Never exposes full ' +
    'directories, sibling files, original filenames, or disk paths to the browser — `path -> itemId` ' +
    'stays in-memory on the target node Core with TTL expiry, and callers may supply optional opaque ' +
    '`label` aliases (defaulting to "Image 1" / "Item 1"). Refuses credential/secret paths and strips ' +
    'embedded JPEG/PNG/WebP EXIF/XMP/IPTC metadata by default. Returns `multiTimeUrl` (default ' +
    'primary link) or `oneTimeUrl`, `url` (standard OAuth fallback), optional LAN `localUrl`, ' +
    'expiry time, and sanitized manifest. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Absolute paths of the specific files to include in the preview set (1–200 files). Backward-compatible with `items`.',
      },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute file path on the target node.' },
            label: { type: 'string', description: 'Optional display alias shown in the UI (never falls back to original filename).' },
          },
          required: ['path'],
        },
        description: 'Optional list of `{ path, label? }` entries to include alongside or instead of `paths`.',
      },
      title: {
        type: 'string',
        description: 'Optional caller-supplied display title for the preview session (default "File Preview").',
      },
      ttlSec: {
        type: 'number',
        description: 'Optional lifetime in seconds (60–86400, default 1800 = 30 min).',
      },
      accessMode: {
        type: 'string',
        enum: ['multi-time', 'one-time', 'owner'],
        description: 'Internet access mode: "multi-time" (default, reusable bounded no-OAuth mte_... link), "one-time" (single-use ote_... link), or "owner" (OAuth only).',
      },
      maxUses: {
        type: 'number',
        description: 'Optional maximum redemptions for "multi-time" mode (gateway clamps 2–50, default 10).',
      },
      oneTimeAccess: {
        type: 'boolean',
        description: 'Legacy flag: when `accessMode` is omitted, `false` selects "owner" and explicit `true` selects "one-time". Default behavior without either flag is "multi-time".',
      },
      entryTtlSec: {
        type: 'number',
        description: 'Optional TTL in seconds for the entry URL (multi-time: 60–86400, default 3600; one-time: 30–900, default 300).',
      },
      allowedKinds: {
        type: 'array',
        items: { type: 'string', enum: ['image', 'markdown', 'text', 'pdf', 'video', 'audio', 'other'] },
        description: 'Optional filter restricting which file kinds are accepted (e.g. ["image"]).',
      },
      stripMetadata: {
        type: 'boolean',
        description: 'Optional flag to disable default EXIF/XMP/IPTC stripping on JPEG/PNG/WebP responses (default true).',
      },
      aiIntent: {
        type: 'string',
        description: 'Optional concise 1–2 line brief shown at the top of the preview pane explaining what you want the user to review, select, or annotate.',
      },
      origin: {
        type: 'object',
        description: 'Optional conversation provenance envelope (auto-populated from caller session context when available; strictly sanitized with zero paths/emails/secrets/UUIDs).',
        properties: {
          surface: {
            type: 'string',
            enum: ['gemini-web', 'antigravity', 'claude-code', 'claude-ai', 'cowork', 'mcp'],
          },
          conversationTitle: { type: 'string' },
          taskTitle: { type: 'string' },
          aiIntent: { type: 'string' },
          turnLabel: { type: 'string' },
          returnUrl: { type: 'string' },
          conversationKey: { type: 'string', description: 'Internal-only correlation key (never exposed to browser).' },
          taskId: { type: 'string', description: 'Internal-only linked task ID (never exposed to browser).' },
          strictExternalShare: { type: 'boolean', description: 'Redact titles to neutral labels and omit returnUrl for external sharing.' },
        },
      },
    },
  },
};

export const previewConsumeHandoffToolDef = {
  name: 'preview_consume_handoff',
  description:
    'Atomically consume a one-time `fpc_...` access code minted from the `assist-file-preview` UI ' +
    'and return the user prompt, sanitized item metadata, normalized `[0, 1]` region annotations ' +
    '(rect/point/lasso + per-annotation notes), and native multimodal MCP `image` blocks (annotated ' +
    'overlay with `#1/#2` labels and/or clean metadata-stripped original image). Single-use: repeated ' +
    'or concurrent calls fail closed with `CODE_CONSUMED` (410). Zero original filenames or disk paths.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      code: {
        type: 'string',
        description: 'One-time preview handoff access code (`fpc_<base64url>`).',
      },
      includeAnnotatedOverlay: {
        type: 'boolean',
        description: 'Include annotated overlay image block(s) with numbered #1/#2 regions when annotations exist (default true).',
      },
      includeOriginal: {
        type: 'boolean',
        description: 'Include clean metadata-stripped original image block(s) (default true).',
      },
    },
    required: ['code'],
  },
};

export const FILE_PREVIEW_TOOL_DEFS = [previewFilesToolDef, previewConsumeHandoffToolDef] as const;

interface PreviewSetResponse {
  setId: string;
  title: string;
  createdAt: string;
  expiresAt: string;
  ttlSec: number;
  count: number;
  kinds: Record<string, number>;
  uiId: string;
  url: string | null;
  localUrl: string | null;
  origin?: UiOriginContext;
  items: Array<{
    itemId: string;
    index: number;
    label: string;
    ext: string;
    kind: string;
    mime: string;
    size: number;
    width?: number;
    height?: number;
    comments?: Array<{ id: string; text: string; createdAt: string; updatedAt?: string }>;
    annotations?: Array<{
      index: number;
      kind: 'rect' | 'point' | 'lasso';
      bbox?: [number, number, number, number];
      points?: Array<[number, number]>;
      note?: string;
    }>;
  }>;
  rejected?: Array<{ path: string; reason: string }>;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

interface OneTimeUrlResponse {
  url?: string;
  expiresAt?: string | null;
  ttlSec?: number | null;
  singleUse?: boolean;
}

interface MultiTimeUrlResponse {
  linkId?: string | null;
  url?: string;
  expiresAt?: string | null;
  ttlSec?: number | null;
  maxUses?: number | null;
  singleUse?: boolean;
}

export interface PreviewFilesDeps {
  postPreviewSet?: (body: Record<string, unknown>) => Promise<PreviewSetResponse>;
  postMultiTimeUrl?: (body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  postOneTimeUrl?: (body: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  resolveCallerOrigin?: () => Promise<UiOriginInput | null>;
}

async function defaultResolveCallerOrigin(): Promise<UiOriginInput | null> {
  // Fast no-op when invoked outside a live MCP request (e.g. unit tests)
  if (!currentMcpContext()) return null;
  try {
    const candidates = await resolveCallerCandidates();
    const order: Array<{ key: 'geminiWeb' | 'antigravity' | 'claudeCode' | 'claudeAi'; surface: UiOriginSurface }> = [
      { key: 'geminiWeb', surface: 'gemini-web' },
      { key: 'antigravity', surface: 'antigravity' },
      { key: 'claudeCode', surface: 'claude-code' },
      { key: 'claudeAi', surface: 'claude-ai' },
    ];
    for (const entry of order) {
      const cand = candidates[entry.key];
      if (cand && cand.id) {
        const returnUrl = buildSurfaceReturnUrl(entry.surface, cand.id);
        return {
          surface: entry.surface,
          ...(cand.label ? { conversationTitle: cand.label } : {}),
          conversationKey: `${entry.surface}:${cand.id}`,
          ...(returnUrl ? { returnUrl } : {}),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function defaultPostMultiTimeUrl(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return workerPostRaw('/ui-pages/multi-time-url', body).then((res) => {
    const httpStatus = typeof res.httpStatus === 'number' ? res.httpStatus : res.success === false ? 500 : 200;
    return { status: httpStatus, body: res };
  });
}

function defaultPostOneTimeUrl(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return workerPostRaw('/ui-pages/one-time-url', body).then((res) => {
    const httpStatus = typeof res.httpStatus === 'number' ? res.httpStatus : res.success === false ? 500 : 200;
    return { status: httpStatus, body: res };
  });
}

function isGateway404(status: number, errMsg: string): boolean {
  return status === 404 || /\b404\b/.test(errMsg) || /not\s+found/i.test(errMsg);
}

function resolvePreviewAccessMode(args: Record<string, unknown>): PreviewAccessMode {
  const raw = typeof args.accessMode === 'string' ? args.accessMode.trim().toLowerCase() : '';
  if (raw === 'multi-time' || raw === 'one-time' || raw === 'owner') return raw;
  if (args.oneTimeAccess === false) return 'owner';
  if (args.oneTimeAccess === true) return 'one-time';
  return 'multi-time';
}

export function createPreviewFilesHandler(deps?: PreviewFilesDeps) {
  const postPreviewSet =
    deps?.postPreviewSet ?? ((body: Record<string, unknown>) => workerPost<PreviewSetResponse>('/file-preview/sets', body));
  const postMultiTimeUrl = deps?.postMultiTimeUrl ?? defaultPostMultiTimeUrl;
  const postOneTimeUrl = deps?.postOneTimeUrl ?? defaultPostOneTimeUrl;
  const resolveCallerOrigin = deps?.resolveCallerOrigin ?? defaultResolveCallerOrigin;

  return async function handlePreviewFiles(args: Record<string, unknown>): Promise<McpToolResult> {
    try {
      const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
      const items = Array.isArray(args.items)
        ? args.items
            .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object')
            .map((it) => ({
              path: String(it.path ?? ''),
              ...(typeof it.label === 'string' ? { label: it.label } : {}),
            }))
        : [];

      if (paths.length === 0 && items.length === 0) {
        return err('paths or items must be a non-empty array of absolute file paths');
      }

      const body: Record<string, unknown> = {};
      if (items.length > 0) body.items = items;
      if (paths.length > 0) body.paths = paths;
      if (typeof args.title === 'string' && args.title.trim()) body.title = args.title.trim();
      if (typeof args.ttlSec === 'number' && Number.isFinite(args.ttlSec)) body.ttlSec = args.ttlSec;
      if (Array.isArray(args.allowedKinds) && args.allowedKinds.length > 0) {
        body.allowedKinds = args.allowedKinds.map(String);
      }
      if (typeof args.stripMetadata === 'boolean') body.stripMetadata = args.stripMetadata;

      // Auto-populate origin from caller session context when available; merge explicit args over it.
      const autoOrigin = await resolveCallerOrigin().catch(() => null);
      const explicitOrigin =
        args.origin && typeof args.origin === 'object' && !Array.isArray(args.origin)
          ? (args.origin as UiOriginInput)
          : null;
      const explicitIntent =
        typeof args.aiIntent === 'string' && args.aiIntent.trim() ? args.aiIntent.trim() : undefined;

      if (autoOrigin || explicitOrigin || explicitIntent) {
        const merged: UiOriginInput = {
          ...(autoOrigin || {}),
          ...(explicitOrigin || {}),
        };
        if (explicitIntent && !explicitOrigin?.aiIntent) {
          merged.aiIntent = explicitIntent;
        }
        body.origin = merged;
      }

      const accessMode = resolvePreviewAccessMode(args);
      const maxUses =
        typeof args.maxUses === 'number' && Number.isFinite(args.maxUses)
          ? Math.trunc(args.maxUses)
          : DEFAULT_MULTI_TIME_MAX_USES;
      const entryTtlSec =
        typeof args.entryTtlSec === 'number' && Number.isFinite(args.entryTtlSec)
          ? Math.trunc(args.entryTtlSec)
          : accessMode === 'multi-time'
            ? DEFAULT_MULTI_TIME_ENTRY_TTL_SEC
            : DEFAULT_ONE_TIME_ENTRY_TTL_SEC;

      const d = await postPreviewSet(body);
      const grantOverride = buildFilePreviewGrantOverride(d.setId);

      let multiTimeUrl: string | null = null;
      let multiTimeLinkId: string | null = null;
      let multiTimeExpiresAt: string | null = null;
      let multiTimeTtlSec: number | null = null;
      let multiTimeMaxUses: number | null = null;
      let multiTimeNote: string | null = null;

      let oneTimeUrl: string | null = null;
      let oneTimeExpiresAt: string | null = null;
      let oneTimeTtlSec: number | null = null;
      let oneTimeNote: string | null = null;

      let tryOneTime = accessMode === 'one-time';

      if (accessMode === 'multi-time') {
        try {
          const mt = await postMultiTimeUrl({
            uiId: d.uiId || FILE_PREVIEW_UI_ID,
            params: { set: d.setId },
            ttlSec: entryTtlSec,
            maxUses,
            grantOverride,
          });
          const mtBody = mt.body || {};
          const mtData = (mtBody.data && typeof mtBody.data === 'object' ? mtBody.data : {}) as MultiTimeUrlResponse;
          if (mt.status < 300 && mtBody.success !== false && typeof mtData.url === 'string' && mtData.url) {
            multiTimeUrl = mtData.url;
            multiTimeLinkId = typeof mtData.linkId === 'string' ? mtData.linkId : null;
            multiTimeExpiresAt = typeof mtData.expiresAt === 'string' ? mtData.expiresAt : null;
            multiTimeTtlSec = typeof mtData.ttlSec === 'number' ? mtData.ttlSec : entryTtlSec;
            multiTimeMaxUses = typeof mtData.maxUses === 'number' ? mtData.maxUses : maxUses;
          } else {
            const rawErr =
              typeof mtBody.error === 'string'
                ? mtBody.error
                : mtBody.error && typeof mtBody.error === 'object' && typeof (mtBody.error as { message?: unknown }).message === 'string'
                  ? (mtBody.error as { message: string }).message
                  : `status ${mt.status}`;
            if (isGateway404(mt.status, rawErr)) {
              multiTimeNote = 'ui-gateway does not yet support /multi-time-entry (404) — falling back to one-time entry';
              tryOneTime = true;
            } else {
              multiTimeNote = `multi-time entry unavailable (${rawErr}) — falling back to standard OAuth url`;
            }
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (isGateway404(0, msg)) {
            multiTimeNote = 'ui-gateway does not yet support /multi-time-entry (404) — falling back to one-time entry';
            tryOneTime = true;
          } else {
            multiTimeNote = `multi-time entry unavailable (${msg}) — falling back to standard OAuth url`;
          }
        }
      }

      if (tryOneTime) {
        const otTtlInput =
          accessMode === 'one-time'
            ? entryTtlSec
            : Math.min(entryTtlSec, DEFAULT_ONE_TIME_ENTRY_TTL_SEC);
        try {
          const ot = await postOneTimeUrl({
            uiId: d.uiId || FILE_PREVIEW_UI_ID,
            params: { set: d.setId },
            ttlSec: otTtlInput,
            grantOverride,
          });
          const otBody = ot.body || {};
          const otData = (otBody.data && typeof otBody.data === 'object' ? otBody.data : {}) as OneTimeUrlResponse;
          if (ot.status < 300 && otBody.success !== false && typeof otData.url === 'string' && otData.url) {
            oneTimeUrl = otData.url;
            oneTimeExpiresAt = typeof otData.expiresAt === 'string' ? otData.expiresAt : null;
            oneTimeTtlSec = typeof otData.ttlSec === 'number' ? otData.ttlSec : otTtlInput;
          } else {
            const rawErr =
              typeof otBody.error === 'string'
                ? otBody.error
                : otBody.error && typeof otBody.error === 'object' && typeof (otBody.error as { message?: unknown }).message === 'string'
                  ? (otBody.error as { message: string }).message
                  : `status ${ot.status}`;
            if (isGateway404(ot.status, rawErr)) {
              oneTimeNote = 'ui-gateway does not yet support /one-time-entry (404) — falling back to standard OAuth url';
            } else {
              oneTimeNote = `one-time entry unavailable (${rawErr}) — falling back to standard OAuth url`;
            }
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (isGateway404(0, msg)) {
            oneTimeNote = 'ui-gateway does not yet support /one-time-entry (404) — falling back to standard OAuth url';
          } else {
            oneTimeNote = `one-time entry unavailable (${msg}) — falling back to standard OAuth url`;
          }
        }
      }

      const lines: string[] = [
        `Preview set ready: ${d.title} (${d.count} file${d.count === 1 ? '' : 's'})`,
        `setId: ${d.setId}  ·  expires: ${d.expiresAt} (${d.ttlSec}s)`,
      ];
      if (d.origin) {
        const taskPart = d.origin.taskTitle ? ` · task: ${d.origin.taskTitle}` : '';
        lines.push(`origin: ${d.origin.surface} — ${d.origin.conversationTitle}${taskPart} [${d.origin.handoffStatus}]`);
        if (d.origin.aiIntent) {
          lines.push(`aiIntent: ${d.origin.aiIntent}`);
        }
      }
      if (multiTimeUrl) {
        const mtParts = [
          'multi-use, no OAuth login',
          multiTimeMaxUses != null ? `maxUses=${multiTimeMaxUses}` : null,
          multiTimeLinkId ? `linkId=${multiTimeLinkId}` : null,
          multiTimeExpiresAt ? `expires ${multiTimeExpiresAt}` : null,
          multiTimeTtlSec ? `${multiTimeTtlSec}s` : null,
        ].filter(Boolean).join(' · ');
        lines.push(`multiTimeUrl: ${multiTimeUrl} (${mtParts})`);
      } else if (multiTimeNote) {
        lines.push(`multiTimeUrl: (${multiTimeNote})`);
      }
      if (oneTimeUrl) {
        const otMeta = oneTimeExpiresAt ? `, expires ${oneTimeExpiresAt}` : '';
        const otTtl = oneTimeTtlSec ? ` · ${oneTimeTtlSec}s` : '';
        lines.push(`oneTimeUrl: ${oneTimeUrl} (single-use, no OAuth login${otMeta}${otTtl})`);
      } else if (oneTimeNote) {
        lines.push(`oneTimeUrl: (${oneTimeNote})`);
      }
      if (d.url) {
        lines.push(`url: ${d.url}`);
      } else {
        lines.push('url: (assist-file-preview not registered on ui-gateway yet — deploy & register ui-apps/assist-file-preview)');
      }
      if (d.localUrl) {
        lines.push(`localUrl (LAN): ${d.localUrl}`);
      }
      lines.push('', 'Selected items (zero-leak sanitized labels):');
      for (const it of d.items) {
        const dim = it.width && it.height ? ` · ${it.width}×${it.height}` : '';
        lines.push(`  - #${it.index} ${it.label} [${it.kind}${dim}, ${fmtBytes(it.size)}] (itemId: ${it.itemId})`);
        if (Array.isArray(it.comments) && it.comments.length > 0) {
          lines.push(`      Saved comments (${it.comments.length}):`);
          for (const c of it.comments) {
            const ts = c.createdAt ? ` (${c.createdAt})` : '';
            lines.push(`        • ${c.text}${ts}`);
          }
        }
        if (Array.isArray(it.annotations) && it.annotations.length > 0) {
          lines.push(`      Saved annotations (${it.annotations.length}):`);
          for (const ann of it.annotations) {
            let geom = '';
            if (ann.kind === 'rect' && ann.bbox) {
              geom = `bbox=[${ann.bbox.map(fmtNorm).join(', ')}]`;
            } else if (ann.kind === 'point' && ann.points && ann.points[0]) {
              geom = `point=[${fmtNorm(ann.points[0][0])}, ${fmtNorm(ann.points[0][1])}]`;
            } else if (ann.kind === 'lasso' && ann.points) {
              const xs = ann.points.map((p) => p[0]);
              const ys = ann.points.map((p) => p[1]);
              const minX = Math.min(...xs);
              const minY = Math.min(...ys);
              const maxX = Math.max(...xs);
              const maxY = Math.max(...ys);
              geom = `lasso(${ann.points.length} pts, bounds=[${fmtNorm(minX)}, ${fmtNorm(minY)}, ${fmtNorm(maxX - minX)}, ${fmtNorm(maxY - minY)}])`;
            }
            const notePart = ann.note ? ` — note: "${ann.note}"` : '';
            lines.push(`        • #${ann.index} (${ann.kind}) ${geom}${notePart}`);
          }
        }
      }
      if (d.rejected && d.rejected.length > 0) {
        // Zero-leak: never echo original filenames or disk paths in the MCP response.
        lines.push('', `Rejected (${d.rejected.length}):`);
        for (let i = 0; i < d.rejected.length; i++) {
          const r = d.rejected[i];
          lines.push(`  - #${i + 1}: ${r.reason}`);
        }
      }
      return ok(lines.join('\n'));
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e));
    }
  };
}

const handlePreviewFiles = createPreviewFilesHandler();

export interface ConsumedHandoffResponse {
  prompt: string;
  setTitle: string;
  createdAt: string;
  expiresAt: string;
  itemCount: number;
  items: Array<{
    item: {
      itemId: string;
      index: number;
      label: string;
      ext: string;
      kind: string;
      mime: string;
      size: number;
      width?: number;
      height?: number;
    };
    annotations: Array<{
      index: number;
      kind: 'rect' | 'point' | 'lasso';
      bbox?: [number, number, number, number];
      points?: Array<[number, number]>;
      note?: string;
    }>;
    comments?: Array<{ id: string; text: string; createdAt: string; updatedAt?: string }>;
    mime: string;
    originalBase64?: string;
    annotatedBase64?: string;
    annotatedMime?: string;
    overlayError?: string;
  }>;
}

function fmtNorm(n: number): string {
  return Number(n.toFixed(4)).toString();
}

export function formatConsumedHandoffResult(d: ConsumedHandoffResponse): McpToolResult {
  const lines: string[] = [
    `Preview handoff consumed: ${d.setTitle} (${d.itemCount} item${d.itemCount === 1 ? '' : 's'})`,
  ];
  if (d.prompt) {
    lines.push('', `User prompt: ${d.prompt}`);
  }
  lines.push('', 'Items (zero-leak sanitized labels & normalized [0,1] coordinates):');

  const content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [];

  for (const entry of d.items) {
    const it = entry.item;
    const dim = it.width && it.height ? ` · ${it.width}×${it.height}` : '';
    lines.push(`- #${it.index} ${it.label} [${it.kind}${dim}, ${fmtBytes(it.size)}] (itemId: ${it.itemId})`);
    if (Array.isArray(entry.comments) && entry.comments.length > 0) {
      lines.push(`    Saved comments (${entry.comments.length}):`);
      for (const c of entry.comments) {
        const ts = c.createdAt ? ` (${c.createdAt})` : '';
        lines.push(`      • ${c.text}${ts}`);
      }
    }
    if (entry.annotations.length > 0) {
      for (const ann of entry.annotations) {
        let geom = '';
        if (ann.kind === 'rect' && ann.bbox) {
          geom = `bbox=[${ann.bbox.map(fmtNorm).join(', ')}]`;
        } else if (ann.kind === 'point' && ann.points && ann.points[0]) {
          geom = `point=[${fmtNorm(ann.points[0][0])}, ${fmtNorm(ann.points[0][1])}]`;
        } else if (ann.kind === 'lasso' && ann.points) {
          const xs = ann.points.map((p) => p[0]);
          const ys = ann.points.map((p) => p[1]);
          const minX = Math.min(...xs);
          const minY = Math.min(...ys);
          const maxX = Math.max(...xs);
          const maxY = Math.max(...ys);
          geom = `lasso(${ann.points.length} pts, bounds=[${fmtNorm(minX)}, ${fmtNorm(minY)}, ${fmtNorm(maxX - minX)}, ${fmtNorm(maxY - minY)}])`;
        }
        const notePart = ann.note ? ` — note: "${ann.note}"` : '';
        lines.push(`    Annotation #${ann.index} (${ann.kind}) ${geom}${notePart}`);
      }
    }
    if (entry.overlayError) {
      lines.push(`    Overlay unavailable: ${entry.overlayError}`);
    }
  }

  content.push({ type: 'text', text: lines.join('\n') });

  for (const entry of d.items) {
    const it = entry.item;
    if (entry.annotatedBase64) {
      content.push({
        type: 'text',
        text: `[Annotated overlay for #${it.index} ${it.label} (${entry.annotations.length} region${entry.annotations.length === 1 ? '' : 's'})]`,
      });
      content.push({
        type: 'image',
        data: entry.annotatedBase64,
        mimeType: entry.annotatedMime || 'image/png',
      });
    }
    if (entry.originalBase64) {
      content.push({
        type: 'text',
        text: `[Clean original for #${it.index} ${it.label}]`,
      });
      content.push({
        type: 'image',
        data: entry.originalBase64,
        mimeType: (entry.mime || 'image/png').split(';')[0].trim(),
      });
    }
  }

  return { content };
}

async function handlePreviewConsumeHandoff(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const code = typeof args.code === 'string' ? args.code.trim() : '';
    if (!code) {
      return err('code is required (expected fpc_...)');
    }

    const body: Record<string, unknown> = { code };
    if (typeof args.includeAnnotatedOverlay === 'boolean') {
      body.includeAnnotatedOverlay = args.includeAnnotatedOverlay;
    }
    if (typeof args.includeOriginal === 'boolean') {
      body.includeOriginal = args.includeOriginal;
    }

    const d = await workerPost<ConsumedHandoffResponse>('/file-preview/handoff/consume', body);
    return formatConsumedHandoffResult(d);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

export const FILE_PREVIEW_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  preview_files: handlePreviewFiles,
  preview_consume_handoff: handlePreviewConsumeHandoff,
};
