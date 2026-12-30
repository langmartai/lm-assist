/** Gemini-content registry routes — the `/gemini-content` management surface
 *  behind the `/gemini-playbooks` Web UI page. Mirrors `assist-content.routes.ts`
 *  with bare `{success,data}/{success,error}` handler envelopes (port-injected for
 *  tests) and shared dataset-origin write anchoring (`origin-anchor.ts`). */
import type { RouteHandler, RouteContext } from '../index';
import { wrapResponse, wrapError } from '../../api/helpers';
import {
  getGeminiContentDoc,
  listGeminiContentDocs,
  putGeminiContentDoc,
  rollbackGeminiContentDoc,
  GEMINI_CONTENT_REGISTRY_DATASET,
  type GeminiContentPort,
} from '../../mcp-server/registry/gemini-content-store';
import {
  getGeminiContentCatalog,
  GEMINI_CONTENT_GROUP_ORDER,
} from '../../mcp-server/registry/gemini-content-catalog';
import type { ContentUnit } from '../../mcp-server/registry/content-catalog';
import { invalidateGeminiContentOverlayCache } from '../../mcp-server/registry/gemini-content-live';
import type { GeminiContentDoc, GeminiContentState } from '../../mcp-server/registry/gemini-content-model';
import { coarseActor, type MissionActor } from '../../mission/mission-model';
import { thisNode } from '../../mission/mission-store';
import { anchorToOrigin, realOriginAnchor, type OriginAnchorDeps } from './origin-anchor';

interface Envelope { success: boolean; data?: unknown; error?: { code: string; message: string } }
const ok = <T>(data: T): Envelope => ({ success: true, data });
const fail = (code: string, message: string): Envelope => ({ success: false, error: { code, message } });

const GEMINI_CONTENT_ANCHOR_LABEL = 'gemini-content';

export function realGeminiContentOriginAnchor(): OriginAnchorDeps {
  return realOriginAnchor(GEMINI_CONTENT_REGISTRY_DATASET);
}

function apiActor(b: Record<string, unknown>): MissionActor {
  delete (b as Record<string, unknown>)._actor; // transport hint — never persisted
  return coarseActor('api', thisNode(), Date.now());
}

const bytes = (s: string | null | undefined): number => (s == null ? 0 : Buffer.byteLength(s, 'utf8'));

function unitRow(u: ContentUnit, doc: GeminiContentDoc | null) {
  return {
    id: u.id,
    group: u.group,
    key: u.key,
    title: u.title,
    renderedIn: u.renderedIn,
    hasBlurb: u.hasBlurb,
    defaultBytes: bytes(u.defaultBody),
    hasOverride: doc?.contentOverride != null,
    hasBlurbOverride: doc?.blurbOverride != null,
    ...(doc?.contentOverride != null ? { overrideBytes: bytes(doc.contentOverride) } : {}),
    ...(doc ? { rev: doc.rev, lastUpdatedBy: doc.lastUpdatedBy, updatedAt: doc.updatedAt } : {}),
  };
}

export async function handleGeminiContentList(port?: GeminiContentPort): Promise<Envelope> {
  const catalog = getGeminiContentCatalog();
  let docs: GeminiContentDoc[] = [];
  try { docs = await listGeminiContentDocs(port as GeminiContentPort); } catch { docs = []; }
  const byId = new Map(docs.map((d) => [d.name, d]));
  const units = [...catalog.values()].map((u) => unitRow(u, byId.get(u.id) ?? null));
  const orphanDocs = docs.filter((d) => !catalog.has(d.name));
  return ok({
    units,
    orphanDocs,
    groups: GEMINI_CONTENT_GROUP_ORDER,
    counts: {
      units: units.length,
      overridden: units.filter((r) => r.hasOverride || r.hasBlurbOverride).length,
      orphans: orphanDocs.length,
    },
  });
}

export async function handleGeminiContentOverlay(port?: GeminiContentPort): Promise<Envelope> {
  let docs: GeminiContentDoc[] = [];
  try { docs = await listGeminiContentDocs(port as GeminiContentPort); } catch { docs = []; }
  const byId: Record<string, GeminiContentState> = {};
  for (const d of docs) {
    byId[d.name] = {
      contentOverride: d.contentOverride ?? null,
      blurbOverride: d.blurbOverride ?? null,
    };
  }
  return ok({ byId });
}

export async function handleGeminiContentGet(id: string, port?: GeminiContentPort): Promise<Envelope> {
  const unit = getGeminiContentCatalog().get(id) ?? null;
  let doc: GeminiContentDoc | null = null;
  try { doc = await getGeminiContentDoc(id, port as GeminiContentPort); } catch { doc = null; }
  if (!unit && !doc) return fail('NOT_FOUND', `no gemini content unit or registry doc with id "${id}"`);
  if (!unit) {
    return ok({
      id,
      knownUnit: false,
      doc,
      defaultBody: null,
      defaultBlurb: null,
      effectiveBody: doc!.contentOverride,
      renderedIn: [],
    });
  }
  return ok({
    ...unitRow(unit, doc),
    knownUnit: true,
    defaultBody: unit.defaultBody,
    defaultBlurb: unit.defaultBlurb,
    doc,
    effectiveBody: doc?.contentOverride ?? unit.defaultBody,
    effectiveBlurb: doc?.blurbOverride ?? unit.defaultBlurb,
  });
}

export async function handleGeminiContentSet(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiContentPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-content/${encodeURIComponent(id)}`, b, GEMINI_CONTENT_ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? apiActor(b);
  const unit = getGeminiContentCatalog().get(id) ?? null;
  const input: { name: string; contentOverride?: string | null; blurbOverride?: string | null } = { name: id };
  if (b.contentOverride !== undefined) {
    if (b.contentOverride !== null && typeof b.contentOverride !== 'string') {
      return fail('INVALID_INPUT', 'contentOverride must be a string or null');
    }
    input.contentOverride = b.contentOverride as string | null;
  }
  if (b.blurbOverride !== undefined) {
    if (b.blurbOverride !== null && typeof b.blurbOverride !== 'string') {
      return fail('INVALID_INPUT', 'blurbOverride must be a string or null');
    }
    if (unit && !unit.hasBlurb && b.blurbOverride !== null) {
      return fail('NO_BLURB', `"${id}" has no index one-liner — blurbOverride does not apply to it`);
    }
    input.blurbOverride = b.blurbOverride as string | null;
  }
  try {
    const r = await putGeminiContentDoc(input, who, port as GeminiContentPort);
    invalidateGeminiContentOverlayCache();
    return ok({ doc: r.doc, changed: r.changed, knownUnit: unit != null });
  } catch (e) {
    return fail((e as { code?: string }).code ?? 'INVALID_INPUT', (e as Error).message);
  }
}

export async function handleGeminiContentHistory(
  id: string,
  _opts: Record<string, unknown>,
  port?: GeminiContentPort,
): Promise<Envelope> {
  let doc: GeminiContentDoc | null = null;
  try { doc = await getGeminiContentDoc(id, port as GeminiContentPort); } catch { doc = null; }
  return ok({ history: [...(doc?.history ?? [])].reverse() });
}

export async function handleGeminiContentRollback(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiContentPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-content/${encodeURIComponent(id)}/rollback`, b, GEMINI_CONTENT_ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? apiActor(b);
  const toRevRaw = b.toRev;
  const toRev = typeof toRevRaw === 'number' ? toRevRaw : parseInt(String(toRevRaw ?? ''), 10);
  if (Number.isNaN(toRev)) return fail('INVALID_INPUT', 'toRev (number) is required');
  try {
    const r = await rollbackGeminiContentDoc(id, toRev, who, port as GeminiContentPort);
    if ('error' in r) return fail(r.error.code, r.error.message);
    invalidateGeminiContentOverlayCache();
    return ok({ doc: r.doc });
  } catch (e) {
    return fail((e as { code?: string }).code ?? 'INVALID_INPUT', (e as Error).message);
  }
}

function toApi(e: Envelope, start: number) {
  return e.success
    ? wrapResponse(e.data, start)
    : wrapError(e.error?.code ?? 'ERROR', e.error?.message ?? 'error', start);
}

export function createGeminiContentRoutes(_ctx: RouteContext): RouteHandler[] {
  const wrapped = (run: (req: Parameters<RouteHandler['handler']>[0]) => Promise<Envelope>): RouteHandler['handler'] =>
    async (req) => { const start = Date.now(); return toApi(await run(req), start); };
  return [
    // literals MUST precede the /:id patterns
    { method: 'GET', pattern: /^\/gemini-content$/, handler: wrapped(() => handleGeminiContentList()) },
    { method: 'GET', pattern: /^\/gemini-content\/overlay$/, handler: wrapped(() => handleGeminiContentOverlay()) },
    { method: 'GET', pattern: /^\/gemini-content\/(?<id>[^/]+)\/history$/, handler: wrapped((req) => handleGeminiContentHistory(req.params.id, req.query ?? {})) },
    { method: 'POST', pattern: /^\/gemini-content\/(?<id>[^/]+)\/rollback$/, handler: wrapped((req) => handleGeminiContentRollback(req.params.id, (req.body || {}) as Record<string, unknown>, undefined, undefined, realGeminiContentOriginAnchor())) },
    { method: 'GET', pattern: /^\/gemini-content\/(?<id>[^/]+)$/, handler: wrapped((req) => handleGeminiContentGet(req.params.id)) },
    { method: 'POST', pattern: /^\/gemini-content\/(?<id>[^/]+)$/, handler: wrapped((req) => handleGeminiContentSet(req.params.id, (req.body || {}) as Record<string, unknown>, undefined, undefined, realGeminiContentOriginAnchor())) },
  ];
}
