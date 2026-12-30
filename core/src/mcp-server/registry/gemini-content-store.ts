/** Fleet-synced Gemini content store (dataset `gemini-content-registry`).
 *  Instantiates the shared generic overlay-doc store (`doc-store.ts`) with the
 *  same fleet-sync semantics as `assist-content-registry`: cache backend,
 *  cross-node-readable, syncMode:'full', scope:'fleet'; reads never create the
 *  dataset, writes are origin-anchored at the `/gemini-content` routes layer. */
import {
  GEMINI_CONTENT_HISTORY_CAP,
  GEMINI_CONTENT_REGISTRY_DATASET,
  validateGeminiBlurbOverride,
  validateGeminiContentId,
  validateGeminiContentOverride,
  type GeminiContentDoc,
  type GeminiContentState,
} from './gemini-content-model';
import { lenOf, type OverlayDocPort } from './doc-model';
import { createOverlayDocStore } from './doc-store';
import type { MissionActor } from '../../mission/mission-model';

export { GEMINI_CONTENT_REGISTRY_DATASET };

/** The seam the store reads/writes through. Tests inject an in-memory fake. */
export type GeminiContentPort = OverlayDocPort<GeminiContentState>;

const geminiContentStore = createOverlayDocStore<GeminiContentState>({
  dataset: GEMINI_CONTENT_REGISTRY_DATASET,
  datasetTitle: 'Gemini Content Registry (bootstrap/guide/instructions)',
  label: 'gemini-content',
  historyCap: GEMINI_CONTENT_HISTORY_CAP,
  validateName: validateGeminiContentId,
  fields: [
    {
      key: 'contentOverride',
      defaultValue: null,
      validate: (v) => validateGeminiContentOverride(v as string | null),
      summarize: (v) => lenOf(v as string | null),
    },
    {
      key: 'blurbOverride',
      defaultValue: null,
      validate: (v) => validateGeminiBlurbOverride(v as string | null),
      summarize: (v) => lenOf(v as string | null),
    },
  ],
});

export async function getGeminiContentDoc(id: string, port?: GeminiContentPort): Promise<GeminiContentDoc | null> {
  return geminiContentStore.get(id, port);
}

export async function listGeminiContentDocs(port?: GeminiContentPort): Promise<GeminiContentDoc[]> {
  return geminiContentStore.list(port);
}

export async function putGeminiContentDoc(
  input: { name: string; contentOverride?: string | null; blurbOverride?: string | null },
  actor: MissionActor,
  port?: GeminiContentPort,
): Promise<{ doc: GeminiContentDoc; changed: boolean }> {
  return geminiContentStore.put(input, actor, port);
}

/** Restore the full state of history entry `toRev` as a NEW revision. */
export async function rollbackGeminiContentDoc(
  id: string,
  toRev: number,
  actor: MissionActor,
  port?: GeminiContentPort,
): Promise<{ doc: GeminiContentDoc } | { error: { code: string; message: string } }> {
  return geminiContentStore.rollback(id, toRev, actor, port);
}
