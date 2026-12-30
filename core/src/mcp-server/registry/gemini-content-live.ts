/** Core-side (in-process) Gemini content-overlay provider: mirrors `content-live.ts`
 *  for `gemini-content-registry`. Small TTL cache over the store, fail-OPEN
 *  (null ⇒ pure code defaults), immediate invalidation on `/gemini-content` write
 *  or rollback (plus `bumpToolsRev()`), and a synchronous `peekCached()` seam so
 *  synchronous `getLmAssistInstructions(profile)` can serve cached `bootstrap.instructions`
 *  overrides without changing its sync contract. */
import type { GeminiContentDoc, GeminiContentState } from './gemini-content-model';
import { listGeminiContentDocs } from './gemini-content-store';
import { peekDataService } from '../../data/data-service';
import { bumpToolsRev } from './tools-rev';

function listGeminiDocsIfServiceUp(): Promise<GeminiContentDoc[]> {
  const svc = peekDataService();
  if (!svc || !svc.isEnabled()) return Promise.resolve([]);
  return listGeminiContentDocs();
}

export interface GeminiContentOverlayProvider {
  /** id → delta state for every stored doc; null on store failure (fail-open). */
  get(): Promise<ReadonlyMap<string, GeminiContentState> | null>;
  /** Non-blocking read of the currently cached map (null when cold or stale). */
  peekCached?(): ReadonlyMap<string, GeminiContentState> | null;
  invalidate(): void;
}

export function createLiveGeminiContentOverlayProvider(opts?: {
  ttlMs?: number;
  list?: typeof listGeminiContentDocs;
}): GeminiContentOverlayProvider {
  const ttl = opts?.ttlMs ?? 1500;
  const list = opts?.list ?? listGeminiDocsIfServiceUp;
  let cached: { at: number; map: ReadonlyMap<string, GeminiContentState> | null } | null = null;
  return {
    async get() {
      const now = Date.now();
      if (cached && now - cached.at < ttl && ttl > 0) return cached.map;
      let map: ReadonlyMap<string, GeminiContentState> | null;
      try {
        const docs = await list();
        map = new Map(docs.map((d) => [d.name, {
          contentOverride: d.contentOverride ?? null,
          blurbOverride: d.blurbOverride ?? null,
        }]));
      } catch {
        map = null; // fail-open; cached below so a broken store isn't hammered
      }
      cached = { at: now, map };
      return map;
    },
    peekCached() {
      if (!cached) return null;
      if (ttl > 0 && Date.now() - cached.at >= ttl) return null;
      return cached.map;
    },
    invalidate() {
      cached = null;
    },
  };
}

let shared: GeminiContentOverlayProvider = createLiveGeminiContentOverlayProvider();

/** The provider instance the Gemini bootstrap/guide handlers + routes share (one cache). */
export function sharedGeminiContentOverlay(): GeminiContentOverlayProvider {
  return shared;
}

/** Synchronous read of a cached Gemini content override (e.g. `bootstrap.instructions`).
 *  Returns null when cache is cold, expired, or has no override for `id`. Never throws. */
export function peekCachedGeminiContentOverride(id: string): string | null {
  try {
    const map = shared.peekCached?.();
    const hit = map?.get(id)?.contentOverride;
    return typeof hit === 'string' && hit.length > 0 ? hit : null;
  } catch {
    return null;
  }
}

/** Called by the /gemini-content write routes after a local write or rollback lands. */
export function invalidateGeminiContentOverlayCache(): void {
  shared.invalidate();
  bumpToolsRev();
}

/** Test-only seam: swap the shared instance (restore it in a finally). */
export function _replaceSharedGeminiContentOverlayForTests(p: GeminiContentOverlayProvider): void {
  shared = p;
}
