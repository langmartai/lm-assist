/** Pure Gemini content registry model: override-only docs over the Gemini MCP
 *  bootstrap / guide / initialize instructions content the code ships.
 *  Mirrors `content-model.ts` (Claude's `assist-content-registry`) using a
 *  dedicated fleet-synced dataset (`gemini-content-registry`) so Gemini and
 *  Claude playbooks evolve independently without cross-contamination.
 *  No IO — safe anywhere in the import graph. */
import {
  CONTENT_HISTORY_CAP,
  MAX_BLURB_OVERRIDE_BYTES,
  MAX_CONTENT_OVERRIDE_BYTES,
  validateBlurbOverride,
  validateContentId,
  validateContentOverride,
  type ContentChange,
  type ContentDoc,
  type ContentState,
} from './content-model';
import type { Validation } from './doc-model';

export type GeminiContentState = ContentState;
export type GeminiContentChange = ContentChange;
export type GeminiContentDoc = ContentDoc;

export const GEMINI_CONTENT_REGISTRY_DATASET = 'gemini-content-registry';
export const GEMINI_CONTENT_HISTORY_CAP = CONTENT_HISTORY_CAP;
export const MAX_GEMINI_CONTENT_OVERRIDE_BYTES = MAX_CONTENT_OVERRIDE_BYTES;
export const MAX_GEMINI_BLURB_OVERRIDE_BYTES = MAX_BLURB_OVERRIDE_BYTES;

export function validateGeminiContentId(id: string): Validation {
  return validateContentId(id);
}

export function validateGeminiContentOverride(v: string | null): Validation {
  return validateContentOverride(v);
}

export function validateGeminiBlurbOverride(v: string | null): Validation {
  return validateBlurbOverride(v);
}
