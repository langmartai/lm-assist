/**
 * One-Time Access Code Handoff Store for Selected-File Remote Preview.
 *
 * Security model:
 *   - Purely in-memory with automatic TTL cleanup (default 600s).
 *   - High-entropy (>=128-bit) opaque code: `fpc_<base64url>` (18 random bytes = 144 bits).
 *   - Strict `maxUses: 1`: `consumeHandoff(code)` atomically transitions the code
 *     to consumed BEFORE performing any async file I/O so concurrent or repeated
 *     reads always fail closed with `CODE_CONSUMED` (410).
 *   - Expired codes return `CODE_EXPIRED` (410); unknown codes return `CODE_NOT_FOUND` (404).
 *   - All annotation coordinates are validated strictly in normalized `[0, 1]` range.
 *   - Preserves strict zero filename/path leakage and EXIF/XMP/IPTC stripping.
 */

import * as crypto from 'crypto';
import {
  FilePreviewError,
  FilePreviewStore,
  getFilePreviewStore,
  type PreviewItemMeta,
} from './store';
import { renderAnnotatedOverlay } from './overlay';
import { loadFileComments, validateComments, type PhotoComment } from './comments';

export type AnnotationKind = 'rect' | 'point' | 'lasso';

export interface RegionAnnotation {
  index: number;
  kind: AnnotationKind;
  bbox?: [number, number, number, number];
  points?: Array<[number, number]>;
  note?: string;
}

export interface HandoffItemInput {
  itemId: string;
  annotations?: RegionAnnotation[];
  comments?: Array<{ id?: string; text: string; createdAt?: string; updatedAt?: string }>;
}

export interface CreateHandoffInput {
  setId: string;
  prompt?: string;
  items: HandoffItemInput[];
  ttlSec?: number;
}

export interface CreateHandoffResult {
  code: string;
  expiresAt: string;
  ttlSec: number;
  itemCount: number;
  handoffText: string;
}

export interface ConsumeHandoffOptions {
  includeAnnotatedOverlay?: boolean;
  includeOriginal?: boolean;
}

export interface ConsumedHandoffItem {
  item: PreviewItemMeta;
  annotations: RegionAnnotation[];
  comments?: PhotoComment[];
  mime: string;
  originalBase64?: string;
  annotatedBase64?: string;
  annotatedMime?: string;
  overlayError?: string;
}

export interface ConsumeHandoffResult {
  prompt: string;
  setTitle: string;
  createdAt: string;
  expiresAt: string;
  itemCount: number;
  items: ConsumedHandoffItem[];
}

interface InternalHandoffItem {
  itemId: string;
  annotations: RegionAnnotation[];
  comments?: PhotoComment[];
}

interface InternalHandoffRecord {
  code: string;
  setId: string;
  setTitle: string;
  prompt: string;
  items: InternalHandoffItem[];
  createdAtMs: number;
  expiresAtMs: number;
  ttlSec: number;
  maxUses: 1;
  consumed: boolean;
}

export const DEFAULT_HANDOFF_TTL_SEC = 600; // 10 minutes
export const MIN_HANDOFF_TTL_SEC = 60;
export const MAX_HANDOFF_TTL_SEC = 3600;
export const MAX_HANDOFF_ITEMS = 50;
export const MAX_HANDOFF_ANNOTATIONS_PER_ITEM = 100;
export const MAX_LASSO_POINTS = 2000;
export const MAX_HANDOFF_PROMPT_CHARS = 8000;
export const MAX_ANNOTATION_NOTE_CHARS = 1000;
export const MAX_HANDOFF_CODES = 1000;
const CONSUMED_TOMBSTONE_RETENTION_MS = 60 * 60 * 1000; // 1 hour

const COORD_EPS = 1e-4;

function validateUnitCoord(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new FilePreviewError('INVALID_ANNOTATION', `${label} must be a finite number`, 400);
  }
  if (val < -COORD_EPS || val > 1 + COORD_EPS) {
    throw new FilePreviewError('INVALID_ANNOTATION', `${label} must be within normalized [0, 1] range`, 400);
  }
  return Math.max(0, Math.min(1, val));
}

function sanitizeNote(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new FilePreviewError('INVALID_ANNOTATION', 'Annotation note must be a string', 400);
  }
  const cleaned = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, MAX_ANNOTATION_NOTE_CHARS);
  return cleaned || undefined;
}

export function validateAnnotations(raw: unknown): RegionAnnotation[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new FilePreviewError('INVALID_ANNOTATION', 'annotations must be an array', 400);
  }
  if (raw.length > MAX_HANDOFF_ANNOTATIONS_PER_ITEM) {
    throw new FilePreviewError(
      'INVALID_ANNOTATION',
      `At most ${MAX_HANDOFF_ANNOTATIONS_PER_ITEM} annotations per item`,
      400,
    );
  }

  const out: RegionAnnotation[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      throw new FilePreviewError('INVALID_ANNOTATION', `annotations[${i}] must be an object`, 400);
    }
    const obj = entry as Record<string, unknown>;
    const kind = obj.kind;
    if (kind !== 'rect' && kind !== 'point' && kind !== 'lasso') {
      throw new FilePreviewError(
        'INVALID_ANNOTATION',
        `annotations[${i}].kind must be "rect", "point", or "lasso"`,
        400,
      );
    }

    const index = obj.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1) {
      throw new FilePreviewError(
        'INVALID_ANNOTATION',
        `annotations[${i}].index must be a positive integer`,
        400,
      );
    }

    const note = sanitizeNote(obj.note);
    const ann: RegionAnnotation = { index, kind };
    if (note !== undefined) ann.note = note;

    if (kind === 'rect') {
      if (!Array.isArray(obj.bbox) || obj.bbox.length !== 4) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].bbox must be [x, y, w, h]`,
          400,
        );
      }
      const x = validateUnitCoord(obj.bbox[0], `annotations[${i}].bbox[0]`);
      const y = validateUnitCoord(obj.bbox[1], `annotations[${i}].bbox[1]`);
      const w = validateUnitCoord(obj.bbox[2], `annotations[${i}].bbox[2]`);
      const h = validateUnitCoord(obj.bbox[3], `annotations[${i}].bbox[3]`);
      if (w <= 0 || h <= 0) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].bbox width and height must be > 0`,
          400,
        );
      }
      if (x + w > 1 + COORD_EPS || y + h > 1 + COORD_EPS) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].bbox extends outside normalized [0, 1] bounds`,
          400,
        );
      }
      ann.bbox = [x, y, Math.min(w, 1 - x), Math.min(h, 1 - y)];
    } else if (kind === 'point') {
      if (!Array.isArray(obj.points) || obj.points.length < 1) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].points must contain at least 1 [x, y] pair`,
          400,
        );
      }
      const p0 = obj.points[0];
      if (!Array.isArray(p0) || p0.length !== 2) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].points[0] must be [x, y]`,
          400,
        );
      }
      ann.points = [
        [
          validateUnitCoord(p0[0], `annotations[${i}].points[0][0]`),
          validateUnitCoord(p0[1], `annotations[${i}].points[0][1]`),
        ],
      ];
    } else {
      // lasso
      if (!Array.isArray(obj.points) || obj.points.length < 2) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].points must contain at least 2 [x, y] pairs for lasso`,
          400,
        );
      }
      if (obj.points.length > MAX_LASSO_POINTS) {
        throw new FilePreviewError(
          'INVALID_ANNOTATION',
          `annotations[${i}].points exceeds max ${MAX_LASSO_POINTS} points`,
          400,
        );
      }
      const pts: Array<[number, number]> = [];
      for (let j = 0; j < obj.points.length; j++) {
        const pt = obj.points[j];
        if (!Array.isArray(pt) || pt.length !== 2) {
          throw new FilePreviewError(
            'INVALID_ANNOTATION',
            `annotations[${i}].points[${j}] must be [x, y]`,
            400,
          );
        }
        pts.push([
          validateUnitCoord(pt[0], `annotations[${i}].points[${j}][0]`),
          validateUnitCoord(pt[1], `annotations[${i}].points[${j}][1]`),
        ]);
      }
      ann.points = pts;
    }

    out.push(ann);
  }

  return out;
}

export function buildHandoffText(prompt: string, code: string): string {
  const tag = `[lm-preview-handoff code=${code}]`;
  const trimmed = prompt.trim();
  return trimmed ? `${trimmed}\n\n${tag}` : tag;
}

export function mintHandoffCode(): string {
  // 18 bytes = 144 bits of cryptographic entropy -> 24 base64url chars
  return `fpc_${crypto.randomBytes(18).toString('base64url')}`;
}

export class PreviewHandoffStore {
  private active = new Map<string, InternalHandoffRecord>();
  private tombstones = new Map<string, { reason: 'CODE_CONSUMED' | 'CODE_EXPIRED'; expireAtMs: number }>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private readonly nowFn: () => number = () => Date.now()) {
    this.sweepTimer = setInterval(() => this.pruneExpired(), 60_000);
    this.sweepTimer.unref?.();
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.active.clear();
    this.tombstones.clear();
  }

  pruneExpired(): number {
    const now = this.nowFn();
    let removed = 0;
    for (const [code, rec] of this.active) {
      if (rec.expiresAtMs <= now) {
        this.active.delete(code);
        this.tombstones.set(code, { reason: 'CODE_EXPIRED', expireAtMs: now + CONSUMED_TOMBSTONE_RETENTION_MS });
        removed++;
      }
    }
    for (const [code, t] of this.tombstones) {
      if (t.expireAtMs <= now) {
        this.tombstones.delete(code);
      }
    }
    return removed;
  }

  createHandoff(input: CreateHandoffInput, previewStore: FilePreviewStore = getFilePreviewStore()): CreateHandoffResult {
    this.pruneExpired();

    const setId = typeof input.setId === 'string' ? input.setId.trim() : '';
    const set = setId ? previewStore.getSet(setId) : null;
    if (!set) {
      throw new FilePreviewError('SET_NOT_FOUND', 'Preview set not found or expired', 404);
    }

    const allowedIds = new Set(set.items.map((it) => it.itemId));
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new FilePreviewError('INVALID_ITEMS', 'items must be a non-empty array', 400);
    }
    if (input.items.length > MAX_HANDOFF_ITEMS) {
      throw new FilePreviewError('INVALID_ITEMS', `At most ${MAX_HANDOFF_ITEMS} items per handoff`, 400);
    }

    const seenItems = new Set<string>();
    const items: InternalHandoffItem[] = [];
    for (let i = 0; i < input.items.length; i++) {
      const rawItem = input.items[i];
      if (!rawItem || typeof rawItem !== 'object') {
        throw new FilePreviewError('INVALID_ITEMS', `items[${i}] must be an object`, 400);
      }
      const itemId = typeof rawItem.itemId === 'string' ? rawItem.itemId.trim() : '';
      if (!itemId || !allowedIds.has(itemId)) {
        throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 404);
      }
      if (seenItems.has(itemId)) continue;
      seenItems.add(itemId);

      const annotations = validateAnnotations(rawItem.annotations);
      const comments = rawItem.comments !== undefined ? validateComments(rawItem.comments) : undefined;
      items.push({ itemId, annotations, ...(comments !== undefined ? { comments } : {}) });
    }

    const rawPrompt = typeof input.prompt === 'string' ? input.prompt : '';
    const prompt = rawPrompt.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, MAX_HANDOFF_PROMPT_CHARS);

    const rawTtl = typeof input.ttlSec === 'number' && Number.isFinite(input.ttlSec)
      ? Math.floor(input.ttlSec)
      : DEFAULT_HANDOFF_TTL_SEC;
    const ttlSec = Math.min(Math.max(rawTtl, MIN_HANDOFF_TTL_SEC), MAX_HANDOFF_TTL_SEC);

    // Evict oldest active record if at capacity
    while (this.active.size >= MAX_HANDOFF_CODES) {
      const oldest = this.active.keys().next().value;
      if (oldest) this.active.delete(oldest);
      else break;
    }

    const now = this.nowFn();
    let code = mintHandoffCode();
    while (this.active.has(code) || this.tombstones.has(code)) {
      code = mintHandoffCode();
    }

    const record: InternalHandoffRecord = {
      code,
      setId: set.setId,
      setTitle: set.title,
      prompt,
      items,
      createdAtMs: now,
      expiresAtMs: now + ttlSec * 1000,
      ttlSec,
      maxUses: 1,
      consumed: false,
    };
    this.active.set(code, record);
    previewStore.updateOriginStatus(set.setId, 'handoff_ready');

    return {
      code,
      expiresAt: new Date(record.expiresAtMs).toISOString(),
      ttlSec,
      itemCount: items.length,
      handoffText: buildHandoffText(prompt, code),
    };
  }

  /**
   * Atomically claim and delete a one-time handoff code BEFORE any async file I/O.
   * Guarantees concurrent or repeated invocations fail closed with 410 CODE_CONSUMED.
   */
  async consumeHandoff(
    rawCode: string,
    opts: ConsumeHandoffOptions = {},
    previewStore: FilePreviewStore = getFilePreviewStore(),
  ): Promise<ConsumeHandoffResult> {
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code || !/^fpc_[A-Za-z0-9_-]+$/.test(code)) {
      throw new FilePreviewError('CODE_NOT_FOUND', 'Handoff code not found', 404);
    }

    // Synchronous atomic check-and-burn BEFORE any await
    const now = this.nowFn();
    const rec = this.active.get(code);
    if (!rec) {
      const tomb = this.tombstones.get(code);
      if (tomb && tomb.expireAtMs > now) {
        if (tomb.reason === 'CODE_EXPIRED') {
          throw new FilePreviewError('CODE_EXPIRED', 'Handoff code expired', 410);
        }
        throw new FilePreviewError('CODE_CONSUMED', 'Handoff code already consumed', 410);
      }
      if (tomb) this.tombstones.delete(code);
      throw new FilePreviewError('CODE_NOT_FOUND', 'Handoff code not found', 404);
    }

    if (rec.expiresAtMs <= now) {
      this.active.delete(code);
      this.tombstones.set(code, { reason: 'CODE_EXPIRED', expireAtMs: now + CONSUMED_TOMBSTONE_RETENTION_MS });
      throw new FilePreviewError('CODE_EXPIRED', 'Handoff code expired', 410);
    }

    if (rec.consumed) {
      this.active.delete(code);
      this.tombstones.set(code, { reason: 'CODE_CONSUMED', expireAtMs: now + CONSUMED_TOMBSTONE_RETENTION_MS });
      throw new FilePreviewError('CODE_CONSUMED', 'Handoff code already consumed', 410);
    }

    // Mark consumed & move to tombstone atomically
    rec.consumed = true;
    this.active.delete(code);
    this.tombstones.set(code, { reason: 'CODE_CONSUMED', expireAtMs: now + CONSUMED_TOMBSTONE_RETENTION_MS });
    previewStore.updateOriginStatus(rec.setId, 'consumed_by_ai');

    // Now safe to perform async disk reads and overlay rendering
    const includeAnnotatedOverlay = opts.includeAnnotatedOverlay !== false;
    const includeOriginal = opts.includeOriginal !== false;

    const consumedItems: ConsumedHandoffItem[] = [];
    for (const entry of rec.items) {
      const { buffer, item } = await previewStore.readItem(rec.setId, entry.itemId, { stripMetadata: true });
      let itemComments = entry.comments;
      if (itemComments === undefined) {
        const realPath = previewStore.getItemRealPath(rec.setId, entry.itemId);
        if (realPath) {
          itemComments = loadFileComments(realPath).comments;
        }
      }
      const out: ConsumedHandoffItem = {
        item,
        annotations: entry.annotations,
        ...(itemComments && itemComments.length > 0 ? { comments: itemComments } : {}),
        mime: item.mime,
      };

      if (includeOriginal && item.kind === 'image') {
        out.originalBase64 = buffer.toString('base64');
      }

      if (includeAnnotatedOverlay && item.kind === 'image' && entry.annotations.length > 0) {
        if (item.mime === 'image/svg+xml') {
          out.overlayError = 'Annotated overlay rendering is not supported for SVG items';
        } else {
          try {
            const overlay = await renderAnnotatedOverlay(buffer, entry.annotations);
            out.annotatedBase64 = overlay.buffer.toString('base64');
            out.annotatedMime = overlay.mime;
          } catch (e) {
            out.overlayError = e instanceof Error ? e.message : 'Failed to render annotated overlay';
          }
        }
      }

      consumedItems.push(out);
    }

    return {
      prompt: rec.prompt,
      setTitle: rec.setTitle,
      createdAt: new Date(rec.createdAtMs).toISOString(),
      expiresAt: new Date(rec.expiresAtMs).toISOString(),
      itemCount: consumedItems.length,
      items: consumedItems,
    };
  }
}

let singletonHandoffStore: PreviewHandoffStore | null = null;

export function getPreviewHandoffStore(): PreviewHandoffStore {
  if (!singletonHandoffStore) singletonHandoffStore = new PreviewHandoffStore();
  return singletonHandoffStore;
}
