/**
 * Persistent Photo Comments & Region Annotations Store.
 *
 * Dual persistence (zero image byte corruption):
 *   1. Primary (lm-assist): ~/.lm-assist/file-preview-comments/<sha256(normalizedRealPath)>.json
 *      (directory configurable via `LM_FILE_PREVIEW_COMMENTS_DIR` for tests).
 *   2. Secondary (photo sidecar): <dir>/.lm-preview-comments.json keyed by `path.basename(realPath)`
 *      (atomic write, best-effort — read-only directories log a warning and still succeed via primary).
 *
 * Security / zero-leak model:
 *   - Public payloads contain ONLY `{ comments, annotations, updatedAt }`.
 *   - Original filenames, parent directories, and absolute disk paths are NEVER returned.
 *   - Original image binary bytes are NEVER modified.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FilePreviewError } from './store';
import { validateAnnotations, type RegionAnnotation } from './handoff';

export interface PhotoComment {
  id: string;
  text: string;
  createdAt: string;
  updatedAt?: string;
}

export interface PhotoCommentInput {
  id?: string;
  text: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FileCommentsRecord {
  comments: PhotoComment[];
  annotations: RegionAnnotation[];
  updatedAt: string;
}

export interface SaveFileCommentsInput {
  comments?: PhotoCommentInput[];
  annotations?: RegionAnnotation[];
}

export const MAX_COMMENTS_PER_FILE = 200;
export const MAX_COMMENT_TEXT_CHARS = 2000;
export const MAX_COMMENT_ID_CHARS = 64;
export const SIDECAR_FILENAME = '.lm-preview-comments.json';

export function getCommentsPrimaryDir(): string {
  const override = process.env.LM_FILE_PREVIEW_COMMENTS_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), '.lm-assist', 'file-preview-comments');
}

function resolveRealPath(absPath: string): string {
  const resolved = path.resolve(absPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizePathForHash(realPath: string): string {
  const resolved = path.resolve(realPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function hashFilePath(absPath: string): string {
  const norm = normalizePathForHash(resolveRealPath(absPath));
  return crypto.createHash('sha256').update(norm).digest('hex');
}

function primaryFilePath(realPath: string): string {
  const norm = normalizePathForHash(realPath);
  const hash = crypto.createHash('sha256').update(norm).digest('hex');
  return path.join(getCommentsPrimaryDir(), `${hash}.json`);
}

function sidecarFilePath(realPath: string): string {
  return path.join(path.dirname(realPath), SIDECAR_FILENAME);
}

function sanitizeControlChars(raw: string, maxLen: number): string {
  return raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeCommentId(raw: unknown): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_COMMENT_ID_CHARS);
    if (cleaned) return cleaned;
  }
  return `cmt_${crypto.randomBytes(6).toString('hex')}`;
}

function sanitizeIsoTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return fallbackIso;
}

export function validateComments(raw: unknown): PhotoComment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new FilePreviewError('INVALID_COMMENT', 'comments must be an array', 400);
  }
  if (raw.length > MAX_COMMENTS_PER_FILE) {
    throw new FilePreviewError(
      'INVALID_COMMENT',
      `At most ${MAX_COMMENTS_PER_FILE} comments per file`,
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const seenIds = new Set<string>();
  const out: PhotoComment[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      throw new FilePreviewError('INVALID_COMMENT', `comments[${i}] must be an object`, 400);
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.text !== 'string') {
      throw new FilePreviewError('INVALID_COMMENT', `comments[${i}].text must be a string`, 400);
    }
    const text = sanitizeControlChars(obj.text, MAX_COMMENT_TEXT_CHARS);
    if (!text) continue; // ignore whitespace-only comments

    let id = sanitizeCommentId(obj.id);
    while (seenIds.has(id)) {
      id = `cmt_${crypto.randomBytes(6).toString('hex')}`;
    }
    seenIds.add(id);

    const comment: PhotoComment = {
      id,
      text,
      createdAt: sanitizeIsoTimestamp(obj.createdAt, nowIso),
    };
    if (obj.updatedAt !== undefined) {
      comment.updatedAt = sanitizeIsoTimestamp(obj.updatedAt, nowIso);
    }
    out.push(comment);
  }

  return out;
}

function sanitizeLoadedRecord(raw: unknown): FileCommentsRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  let comments: PhotoComment[] = [];
  if (Array.isArray(obj.comments)) {
    try {
      comments = validateComments(obj.comments);
    } catch {
      comments = [];
    }
  }

  let annotations: RegionAnnotation[] = [];
  if (Array.isArray(obj.annotations)) {
    try {
      annotations = validateAnnotations(obj.annotations);
    } catch {
      annotations = [];
    }
  }

  const updatedAt = sanitizeIsoTimestamp(obj.updatedAt, '');
  return { comments, annotations, updatedAt };
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const payload = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

function readJsonSafe(filePath: string): unknown | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseTimestampMs(iso: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Load persistent comments & annotations for a file.
 * Reads from both the primary lm-assist store and the photo's directory sidecar,
 * preferring whichever record has the newer `updatedAt`.
 * Returns ONLY `{ comments, annotations, updatedAt }` (zero filename/path leakage).
 */
export function loadFileComments(absPath: string): FileCommentsRecord {
  const realPath = resolveRealPath(absPath);
  const primary = sanitizeLoadedRecord(readJsonSafe(primaryFilePath(realPath)));

  const sidecarRaw = readJsonSafe(sidecarFilePath(realPath));
  const baseName = path.basename(realPath);
  let sidecar: FileCommentsRecord | null = null;
  if (sidecarRaw && typeof sidecarRaw === 'object' && !Array.isArray(sidecarRaw)) {
    sidecar = sanitizeLoadedRecord((sidecarRaw as Record<string, unknown>)[baseName]);
  }

  if (primary && sidecar) {
    return parseTimestampMs(sidecar.updatedAt) > parseTimestampMs(primary.updatedAt)
      ? sidecar
      : primary;
  }
  if (primary) return primary;
  if (sidecar) return sidecar;
  return { comments: [], annotations: [], updatedAt: '' };
}

/**
 * Validate, sanitize, and atomically persist comments & annotations to:
 *   1. Primary lm-assist store (`~/.lm-assist/file-preview-comments/<sha256>.json`)
 *   2. Secondary non-destructive photo sidecar (`<dir>/.lm-preview-comments.json`)
 *
 * Fields omitted (`undefined`) in `input` preserve their existing saved values.
 * Sidecar write failures (e.g. read-only directory) log a warning and still succeed.
 * Returns ONLY `{ comments, annotations, updatedAt }` (zero filename/path leakage).
 */
export function saveFileComments(absPath: string, input: SaveFileCommentsInput): FileCommentsRecord {
  const realPath = resolveRealPath(absPath);
  const existing = loadFileComments(realPath);

  const comments = input.comments !== undefined ? validateComments(input.comments) : existing.comments;
  const annotations = input.annotations !== undefined ? validateAnnotations(input.annotations) : existing.annotations;
  const updatedAt = new Date().toISOString();

  const record: FileCommentsRecord = { comments, annotations, updatedAt };

  // 1. Primary store in lm-assist (required)
  atomicWriteJson(primaryFilePath(realPath), record);

  // 2. Secondary sidecar next to the photo (best-effort, never modifies image bytes)
  try {
    const sidecarPath = sidecarFilePath(realPath);
    const baseName = path.basename(realPath);
    const existingSidecar = readJsonSafe(sidecarPath);
    const sidecarMap: Record<string, FileCommentsRecord> =
      existingSidecar && typeof existingSidecar === 'object' && !Array.isArray(existingSidecar)
        ? { ...(existingSidecar as Record<string, FileCommentsRecord>) }
        : {};
    sidecarMap[baseName] = record;
    atomicWriteJson(sidecarPath, sidecarMap);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[file-preview/comments] Failed to write photo sidecar (primary store succeeded): ${msg}`);
  }

  return record;
}
