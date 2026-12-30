/**
 * Selected-File Remote Preview Store (whitelist-only, TTL-scoped, zero-leak).
 *
 * Security model:
 *   - Callers (MCP / Core) explicitly select a list of absolute file paths to
 *     create an opaque, expiring preview set (`setId`).
 *   - The Universal UI pane (`assist-file-preview`) is granted read-only access
 *     ONLY to `GET /file-preview/sets/:setId` and
 *     `GET /file-preview/sets/:setId/items/:itemId`.
 *   - ZERO original filenames, parent folder names, or absolute disk paths are
 *     ever exposed in `PreviewItemMeta`, `title`, HTTP headers, or error bodies.
 *   - `path -> itemId` mapping stays strictly in-memory on the target node Core
 *     with TTL expiry.
 *   - Every selected file passes `sensitiveReadReason` on both literal path and
 *     realpath (symlink-safe) at creation AND again at read time.
 *   - Embedded EXIF/XMP/IPTC/comment metadata is stripped from JPEG/PNG/WebP
 *     image responses by default (opt-out via `stripMetadata: false` or
 *     `LM_FILE_PREVIEW_STRIP_METADATA=0`).
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { sensitiveReadReason } from '../file-transfer/fs-inspect';
import { stripImageMetadata } from './strip-metadata';
import { loadFileComments, type PhotoComment } from './comments';
import type { RegionAnnotation } from './handoff';
import {
  normalizeOriginKey,
  normalizeOriginSurface,
  sanitizeOriginContext,
  type UiHandoffStatus,
  type UiOriginContext,
  type UiOriginInput,
  type UiOriginInternalMeta,
} from '../ui-pages/origin';

export type FilePreviewKind = 'image' | 'markdown' | 'text' | 'pdf' | 'video' | 'audio' | 'other';

export interface PreviewItemMeta {
  itemId: string;
  index: number;
  label: string;
  ext: string;
  kind: FilePreviewKind;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  comments?: PhotoComment[];
  annotations?: RegionAnnotation[];
}

export interface PreviewSetMeta {
  setId: string;
  title: string;
  createdAt: string;
  expiresAt: string;
  ttlSec: number;
  count: number;
  kinds: Record<string, number>;
  items: PreviewItemMeta[];
  origin?: UiOriginContext;
}

export type PreviewSetSummary = Omit<PreviewSetMeta, 'items'>;

export interface ListSetsByOriginFilter {
  conversationKey?: string;
  taskId?: string;
  surface?: string;
  includeExpired?: boolean;
}

export interface PreviewRejectedPath {
  path: string;
  reason: string;
}

export interface PreviewItemInput {
  path: string;
  label?: string;
}

export interface CreatePreviewSetInput {
  paths?: string[];
  items?: PreviewItemInput[];
  title?: string;
  ttlSec?: number;
  allowedKinds?: FilePreviewKind[];
  stripMetadata?: boolean;
  origin?: UiOriginInput;
}

export interface CreatePreviewSetResult {
  set: PreviewSetMeta;
  rejected: PreviewRejectedPath[];
}

interface InternalPreviewItem extends PreviewItemMeta {
  absPath: string;
}

interface InternalPreviewSet {
  setId: string;
  title: string;
  createdAtMs: number;
  expiresAtMs: number;
  ttlSec: number;
  stripMetadata: boolean;
  items: InternalPreviewItem[];
  itemsById: Map<string, InternalPreviewItem>;
  origin?: UiOriginContext;
  originInternal?: UiOriginInternalMeta;
}

interface ExpiredOriginEntry {
  summary: PreviewSetSummary;
  internal: UiOriginInternalMeta;
  expiredAtMs: number;
}

export interface ReadPreviewItemResult {
  buffer: Buffer;
  item: PreviewItemMeta;
}

export interface ReadPreviewItemOptions {
  stripMetadata?: boolean;
}

export const DEFAULT_TTL_SEC = 1800; // 30 minutes
export const MIN_TTL_SEC = 60;
export const MAX_TTL_SEC = 86400; // 24 hours
export const MAX_FILES_PER_SET = 200;
export const MAX_PREVIEW_SETS = 200;
export const MAX_FILE_BYTES = Number(process.env.LM_FILE_PREVIEW_MAX_BYTES) || 50 * 1024 * 1024; // 50 MiB

const MIME_BY_EXT: Record<string, { mime: string; kind: FilePreviewKind }> = {
  // Images
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.jpeg': { mime: 'image/jpeg', kind: 'image' },
  '.webp': { mime: 'image/webp', kind: 'image' },
  '.gif': { mime: 'image/gif', kind: 'image' },
  '.bmp': { mime: 'image/bmp', kind: 'image' },
  '.avif': { mime: 'image/avif', kind: 'image' },
  '.ico': { mime: 'image/x-icon', kind: 'image' },
  '.svg': { mime: 'image/svg+xml', kind: 'image' },
  // Markdown
  '.md': { mime: 'text/markdown; charset=utf-8', kind: 'markdown' },
  '.markdown': { mime: 'text/markdown; charset=utf-8', kind: 'markdown' },
  '.mdx': { mime: 'text/markdown; charset=utf-8', kind: 'markdown' },
  // Plain text / structured text
  '.txt': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.log': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.json': { mime: 'application/json; charset=utf-8', kind: 'text' },
  '.jsonl': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.yaml': { mime: 'text/yaml; charset=utf-8', kind: 'text' },
  '.yml': { mime: 'text/yaml; charset=utf-8', kind: 'text' },
  '.csv': { mime: 'text/csv; charset=utf-8', kind: 'text' },
  '.tsv': { mime: 'text/tab-separated-values; charset=utf-8', kind: 'text' },
  '.xml': { mime: 'application/xml; charset=utf-8', kind: 'text' },
  '.html': { mime: 'text/plain; charset=utf-8', kind: 'text' }, // never render untrusted HTML inline
  '.css': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.js': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.ts': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.py': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.sh': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  // Documents / Media
  '.pdf': { mime: 'application/pdf', kind: 'pdf' },
  '.mp4': { mime: 'video/mp4', kind: 'video' },
  '.webm': { mime: 'video/webm', kind: 'video' },
  '.mov': { mime: 'video/quicktime', kind: 'video' },
  '.mp3': { mime: 'audio/mpeg', kind: 'audio' },
  '.wav': { mime: 'audio/wav', kind: 'audio' },
  '.ogg': { mime: 'audio/ogg', kind: 'audio' },
};

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'image/x-icon': '.ico',
  'image/svg+xml': '.svg',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'application/json': '.json',
  'text/yaml': '.yaml',
  'text/csv': '.csv',
  'text/tab-separated-values': '.tsv',
  'application/xml': '.xml',
  'application/pdf': '.pdf',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'application/octet-stream': '.bin',
};

/**
 * Derive a canonical extension strictly from the MIME type (never from the
 * original filename on disk).
 */
export function extFromMime(mime: string): string {
  const baseMime = (mime || '').split(';')[0].trim().toLowerCase();
  return EXT_BY_MIME[baseMime] || '.bin';
}

export function classifyFile(filePath: string): { ext: string; mime: string; kind: FilePreviewKind } {
  const rawExt = path.extname(filePath).toLowerCase();
  const hit = MIME_BY_EXT[rawExt];
  if (hit) return { ext: extFromMime(hit.mime), mime: hit.mime, kind: hit.kind };
  return { ext: '.bin', mime: 'application/octet-stream', kind: 'other' };
}

function defaultLabelFor(kind: FilePreviewKind, index: number): string {
  return kind === 'image' ? `Image ${index}` : `Item ${index}`;
}

function sanitizeLabel(raw: unknown, kind: FilePreviewKind, index: number): string {
  if (typeof raw !== 'string') return defaultLabelFor(kind, index);
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80);
  return cleaned || defaultLabelFor(kind, index);
}

/**
 * Format a safe, zero-leak download filename such as `item-01.png`.
 */
export function sanitizedDownloadFilename(item: Pick<PreviewItemMeta, 'index' | 'ext'>): string {
  const num = String(Math.max(1, Math.floor(item.index || 1))).padStart(2, '0');
  const ext = item.ext && /^\.[a-z0-9]+$/i.test(item.ext) ? item.ext.toLowerCase() : '.bin';
  return `item-${num}${ext}`;
}

/**
 * Lightweight, zero-dependency image dimension probe for PNG, JPEG, GIF, and WebP.
 * Reads at most 64 KiB from the start of the file. Returns `{}` on unrecognized formats.
 */
export async function probeImageDimensions(
  absPath: string,
  ext: string,
): Promise<{ width?: number; height?: number }> {
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(absPath, 'r');
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const b = buf.subarray(0, bytesRead);

    // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }

    // GIF: GIF87a / GIF89a (width @ 6 LE, height @ 8 LE)
    if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
      return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    }

    // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
    if (
      b.length >= 30 &&
      b.toString('ascii', 0, 4) === 'RIFF' &&
      b.toString('ascii', 8, 12) === 'WEBP'
    ) {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8X' && b.length >= 30) {
        const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
        const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && b.length >= 30) {
        const w = b.readUInt16LE(26) & 0x3fff;
        const h = b.readUInt16LE(28) & 0x3fff;
        return { width: w, height: h };
      }
      if (chunk === 'VP8L' && b.length >= 25) {
        const bits = b.readUInt32LE(21);
        const w = (bits & 0x3fff) + 1;
        const h = ((bits >> 14) & 0x3fff) + 1;
        return { width: w, height: h };
      }
    }

    // JPEG: scan SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15 markers
    if ((ext === '.jpg' || ext === '.jpeg' || (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8)) && b.length >= 4) {
      let off = 2;
      while (off + 4 < b.length) {
        if (b[off] !== 0xff) break;
        while (off < b.length && b[off] === 0xff) off++;
        if (off >= b.length) break;
        const marker = b[off++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
        if (off + 2 > b.length) break;
        const segLen = b.readUInt16BE(off);
        if (segLen < 2) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && off + 7 <= b.length) {
          return { height: b.readUInt16BE(off + 3), width: b.readUInt16BE(off + 5) };
        }
        off += segLen;
      }
    }
  } catch {
    // Non-fatal: dimensions are optional UI metadata
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
  return {};
}

async function checkSensitive(absPath: string): Promise<string | null> {
  const literalReason = sensitiveReadReason(absPath);
  if (literalReason) return literalReason;
  try {
    const rp = await fsp.realpath(absPath);
    if (rp !== absPath) {
      const realReason = sensitiveReadReason(rp);
      if (realReason) return realReason;
    }
  } catch {
    // Missing or dangling symlink will be caught by stat below
  }
  return null;
}

function toPublicItem(item: InternalPreviewItem, refreshComments = false): PreviewItemMeta {
  const out: PreviewItemMeta = {
    itemId: item.itemId,
    index: item.index,
    label: item.label,
    ext: item.ext,
    kind: item.kind,
    mime: item.mime,
    size: item.size,
  };
  if (item.width !== undefined) out.width = item.width;
  if (item.height !== undefined) out.height = item.height;
  if (refreshComments) {
    const loaded = loadFileComments(item.absPath);
    out.comments = loaded.comments;
    out.annotations = loaded.annotations;
  } else {
    if (item.comments !== undefined) out.comments = item.comments;
    if (item.annotations !== undefined) out.annotations = item.annotations;
  }
  return out;
}

function toPublicSet(s: InternalPreviewSet, refreshComments = false): PreviewSetMeta {
  const kinds: Record<string, number> = {};
  for (const it of s.items) {
    kinds[it.kind] = (kinds[it.kind] || 0) + 1;
  }
  return {
    setId: s.setId,
    title: s.title,
    createdAt: new Date(s.createdAtMs).toISOString(),
    expiresAt: new Date(s.expiresAtMs).toISOString(),
    ttlSec: s.ttlSec,
    count: s.items.length,
    kinds,
    items: s.items.map((it) => toPublicItem(it, refreshComments)),
    ...(s.origin ? { origin: { ...s.origin } } : {}),
  };
}

function toSummary(s: InternalPreviewSet, statusOverride?: UiHandoffStatus): PreviewSetSummary {
  const pub = toPublicSet(s);
  const { items: _omit, ...summary } = pub;
  if (statusOverride && summary.origin) {
    summary.origin = { ...summary.origin, handoffStatus: statusOverride };
  }
  return summary;
}

const MAX_EXPIRED_ORIGIN_ENTRIES = 200;
const EXPIRED_ORIGIN_RETENTION_MS = 24 * 60 * 60 * 1000;

export class FilePreviewError extends Error {
  code: string;
  httpStatus: number;
  details?: unknown;
  constructor(code: string, message: string, httpStatus = 400, details?: unknown) {
    super(message);
    this.name = 'FilePreviewError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export class FilePreviewStore {
  private sets = new Map<string, InternalPreviewSet>();
  private expiredOriginIndex = new Map<string, ExpiredOriginEntry>();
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
    this.sets.clear();
    this.expiredOriginIndex.clear();
  }

  private recordExpired(s: InternalPreviewSet, now: number): void {
    if (!s.origin) return;
    while (this.expiredOriginIndex.size >= MAX_EXPIRED_ORIGIN_ENTRIES) {
      const oldest = this.expiredOriginIndex.keys().next().value;
      if (oldest) this.expiredOriginIndex.delete(oldest);
      else break;
    }
    this.expiredOriginIndex.set(s.setId, {
      summary: toSummary(s, 'expired'),
      internal: s.originInternal ? { ...s.originInternal } : {},
      expiredAtMs: now,
    });
  }

  pruneExpired(): number {
    const now = this.nowFn();
    let removed = 0;
    for (const [id, s] of this.sets) {
      if (s.expiresAtMs <= now) {
        this.recordExpired(s, now);
        this.sets.delete(id);
        removed++;
      }
    }
    for (const [id, entry] of this.expiredOriginIndex) {
      if (now - entry.expiredAtMs >= EXPIRED_ORIGIN_RETENTION_MS) {
        this.expiredOriginIndex.delete(id);
      }
    }
    return removed;
  }

  async createSet(input: CreatePreviewSetInput): Promise<CreatePreviewSetResult> {
    this.pruneExpired();

    const entries: PreviewItemInput[] = [];
    if (Array.isArray(input.items)) {
      for (const it of input.items) {
        if (it && typeof it === 'object') {
          entries.push({ path: String((it as PreviewItemInput).path ?? ''), label: (it as PreviewItemInput).label });
        }
      }
    }
    if (Array.isArray(input.paths)) {
      for (const p of input.paths) {
        entries.push({ path: String(p ?? '') });
      }
    }

    if (entries.length === 0) {
      throw new FilePreviewError('INVALID_PATHS', 'paths or items must be a non-empty array of absolute file paths', 400);
    }
    if (entries.length > MAX_FILES_PER_SET) {
      throw new FilePreviewError(
        'TOO_MANY_FILES',
        `At most ${MAX_FILES_PER_SET} files per preview set (got ${entries.length})`,
        400,
      );
    }

    const rawTtl = typeof input.ttlSec === 'number' && Number.isFinite(input.ttlSec)
      ? Math.floor(input.ttlSec)
      : DEFAULT_TTL_SEC;
    const ttlSec = Math.min(Math.max(rawTtl, MIN_TTL_SEC), MAX_TTL_SEC);
    const allowedKinds = Array.isArray(input.allowedKinds) && input.allowedKinds.length > 0
      ? new Set<FilePreviewKind>(input.allowedKinds)
      : null;

    const envDefaultStrip = process.env.LM_FILE_PREVIEW_STRIP_METADATA !== '0';
    const stripMetadata = typeof input.stripMetadata === 'boolean' ? input.stripMetadata : envDefaultStrip;

    const seenResolved = new Set<string>();
    const items: InternalPreviewItem[] = [];
    const itemsById = new Map<string, InternalPreviewItem>();
    const rejected: PreviewRejectedPath[] = [];

    for (const entry of entries) {
      const str = typeof entry.path === 'string' ? entry.path.trim() : '';
      if (!str) {
        rejected.push({ path: String(entry.path), reason: 'empty path' });
        continue;
      }
      if (!path.isAbsolute(str)) {
        rejected.push({ path: str, reason: 'path must be absolute' });
        continue;
      }
      const absPath = path.resolve(str);
      if (seenResolved.has(absPath)) continue;
      seenResolved.add(absPath);

      const secretReason = await checkSensitive(absPath);
      if (secretReason) {
        rejected.push({ path: str, reason: `blocked: ${secretReason}` });
        continue;
      }

      let st: fs.Stats;
      try {
        st = await fsp.stat(absPath);
      } catch {
        rejected.push({ path: str, reason: 'file not found' });
        continue;
      }
      if (!st.isFile()) {
        rejected.push({ path: str, reason: 'not a regular file (directories are never exposed)' });
        continue;
      }
      if (st.size > MAX_FILE_BYTES) {
        rejected.push({ path: str, reason: `file exceeds max preview size (${MAX_FILE_BYTES} bytes)` });
        continue;
      }

      const { ext, mime, kind } = classifyFile(absPath);
      if (allowedKinds && !allowedKinds.has(kind)) {
        rejected.push({ path: str, reason: `file kind "${kind}" not in allowedKinds` });
        continue;
      }

      const dims = kind === 'image' ? await probeImageDimensions(absPath, ext) : {};
      const persisted = loadFileComments(absPath);
      const itemId = `it_${crypto.randomBytes(6).toString('hex')}`;
      const index = items.length + 1;
      const label = sanitizeLabel(entry.label, kind, index);
      const item: InternalPreviewItem = {
        itemId,
        index,
        label,
        ext,
        kind,
        mime,
        size: st.size,
        absPath,
        comments: persisted.comments,
        annotations: persisted.annotations,
        ...(dims.width !== undefined ? { width: dims.width } : {}),
        ...(dims.height !== undefined ? { height: dims.height } : {}),
      };
      items.push(item);
      itemsById.set(itemId, item);
    }

    if (items.length === 0) {
      throw new FilePreviewError(
        'NO_VALID_FILES',
        'No valid previewable files in paths',
        400,
        { rejected },
      );
    }

    // Evict oldest set if at capacity
    while (this.sets.size >= MAX_PREVIEW_SETS) {
      const oldestKey = this.sets.keys().next().value;
      if (oldestKey) this.sets.delete(oldestKey);
      else break;
    }

    const now = this.nowFn();
    const setId = `fp_${crypto.randomBytes(8).toString('hex')}`;
    const title = typeof input.title === 'string' && input.title.trim()
      ? input.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 140)
      : 'File Preview';

    const sanitizedOrigin =
      input.origin && typeof input.origin === 'object'
        ? sanitizeOriginContext(input.origin, { nowMs: now })
        : null;

    const internal: InternalPreviewSet = {
      setId,
      title,
      createdAtMs: now,
      expiresAtMs: now + ttlSec * 1000,
      ttlSec,
      stripMetadata,
      items,
      itemsById,
      ...(sanitizedOrigin
        ? { origin: sanitizedOrigin.origin, originInternal: sanitizedOrigin.internal }
        : {}),
    };
    this.sets.set(setId, internal);

    return { set: toPublicSet(internal), rejected };
  }

  getSet(setId: string): PreviewSetMeta | null {
    const s = this.getInternalSet(setId);
    return s ? toPublicSet(s, true) : null;
  }

  /**
   * Transition the lifecycle status of a preview set's origin provenance envelope.
   * Returns true if the set exists and has an origin envelope.
   */
  updateOriginStatus(setId: string, status: UiHandoffStatus): boolean {
    const s = this.getInternalSet(setId);
    if (!s || !s.origin) return false;
    s.origin = { ...s.origin, handoffStatus: status };
    return true;
  }

  /**
   * Internal helper returning the resolved real path for a whitelisted item.
   * NEVER expose the return value to clients or HTTP responses.
   */
  getItemRealPath(setId: string, itemId: string): string | null {
    const s = this.getInternalSet(setId);
    if (!s) return null;
    const item = s.itemsById.get(itemId);
    if (!item) return null;
    try {
      return fs.realpathSync(item.absPath);
    } catch {
      return item.absPath;
    }
  }

  listSets(): PreviewSetSummary[] {
    this.pruneExpired();
    const out: PreviewSetSummary[] = [];
    for (const s of this.sets.values()) {
      out.push(toSummary(s));
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Reverse-index lookup: list preview sets associated with a given conversation,
   * task, or surface (optionally including recently expired sets).
   */
  listSetsByOrigin(filter: ListSetsByOriginFilter = {}): PreviewSetSummary[] {
    this.pruneExpired();
    const wantConv = normalizeOriginKey(filter.conversationKey);
    const wantTask = normalizeOriginKey(filter.taskId);
    const wantSurface = filter.surface ? normalizeOriginSurface(filter.surface) : undefined;
    const includeExpired = filter.includeExpired === true;

    const matches = (origin: UiOriginContext | undefined, internal: UiOriginInternalMeta | undefined): boolean => {
      if (!origin) return false;
      if (wantConv && internal?.conversationKey !== wantConv) return false;
      if (wantTask && internal?.taskId !== wantTask) return false;
      if (wantSurface && origin.surface !== wantSurface) return false;
      return true;
    };

    const out: PreviewSetSummary[] = [];
    for (const s of this.sets.values()) {
      if (matches(s.origin, s.originInternal)) {
        out.push(toSummary(s));
      }
    }
    if (includeExpired) {
      for (const entry of this.expiredOriginIndex.values()) {
        if (matches(entry.summary.origin, entry.internal)) {
          out.push(entry.summary);
        }
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  deleteSet(setId: string): boolean {
    return this.sets.delete(setId);
  }

  async readItem(
    setId: string,
    itemId: string,
    opts?: ReadPreviewItemOptions,
  ): Promise<ReadPreviewItemResult> {
    const s = this.getInternalSet(setId);
    if (!s) {
      throw new FilePreviewError('SET_NOT_FOUND', 'Preview set not found or expired', 404);
    }
    const item = s.itemsById.get(itemId);
    if (!item) {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 404);
    }

    // Re-check secret gate at read time (defense in depth against symlink swaps)
    const secretReason = await checkSensitive(item.absPath);
    if (secretReason) {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 403);
    }

    let st: fs.Stats;
    try {
      st = await fsp.stat(item.absPath);
    } catch {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 404);
    }
    if (!st.isFile()) {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 403);
    }
    if (st.size > MAX_FILE_BYTES) {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 413);
    }

    let buffer: Buffer;
    try {
      buffer = await fsp.readFile(item.absPath);
    } catch {
      throw new FilePreviewError('ITEM_UNAVAILABLE', 'Preview item unavailable', 404);
    }

    const shouldStrip = typeof opts?.stripMetadata === 'boolean' ? opts.stripMetadata : s.stripMetadata;
    if (shouldStrip && item.kind === 'image') {
      buffer = stripImageMetadata(buffer, item.mime);
    }

    return {
      buffer,
      item: { ...toPublicItem(item), size: buffer.length },
    };
  }

  private getInternalSet(setId: string): InternalPreviewSet | null {
    const s = this.sets.get(setId);
    if (!s) return null;
    const now = this.nowFn();
    if (s.expiresAtMs <= now) {
      this.recordExpired(s, now);
      this.sets.delete(setId);
      return null;
    }
    return s;
  }
}

let singletonStore: FilePreviewStore | null = null;

export function getFilePreviewStore(): FilePreviewStore {
  if (!singletonStore) singletonStore = new FilePreviewStore();
  return singletonStore;
}
