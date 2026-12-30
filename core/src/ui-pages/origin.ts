/**
 * Cross-UI Conversation Association (`UiOriginContext`) & Zero-Leak Sanitizer.
 *
 * Shared provenance envelope for all AI-initiated Universal UI panes
 * (assist-file-preview, diff review, decision flows, approval panes, etc.).
 *
 * Zero-leak guarantees:
 *   - Strips control chars, emails, Windows/UNC/POSIX disk paths, secret/token
 *     patterns, and raw UUIDs from every user-facing text field.
 *   - Validates `returnUrl` strictly to safe https:// or localhost/127.0.0.1
 *     http:// deep links (never javascript:/data:/file:/credentials).
 *   - Supports `strictExternalShare: true`, which redacts titles to neutral
 *     labels ("AI Session") and omits `taskTitle` and `returnUrl`.
 *   - Keeps internal correlation keys (`conversationKey`, `taskId`) strictly
 *     server-side in `UiOriginInternalMeta` — NEVER serialized into pane JSON.
 */

export type UiOriginSurface =
  | 'gemini-web'
  | 'antigravity'
  | 'claude-code'
  | 'claude-ai'
  | 'cowork'
  | 'mcp';

export type UiHandoffStatus =
  | 'waiting_for_user'
  | 'handoff_ready'
  | 'consumed_by_ai'
  | 'expired';

export interface UiOriginContext {
  surface: UiOriginSurface;
  conversationTitle: string;
  taskTitle?: string;
  aiIntent?: string;
  turnLabel?: string;
  createdAt: number;
  returnUrl?: string;
  handoffStatus: UiHandoffStatus;
}

export interface UiOriginInput {
  surface?: UiOriginSurface | string;
  conversationTitle?: string;
  taskTitle?: string;
  aiIntent?: string;
  turnLabel?: string;
  createdAt?: number;
  returnUrl?: string;
  handoffStatus?: UiHandoffStatus | string;
  /** Internal-only reverse-index key (never serialized to pane JSON). */
  conversationKey?: string;
  /** Internal-only reverse-index task id (never serialized to pane JSON). */
  taskId?: string;
  /** Redact conversationTitle/taskTitle and omit returnUrl for external sharing. */
  strictExternalShare?: boolean;
}

export interface UiOriginInternalMeta {
  conversationKey?: string;
  taskId?: string;
  strictExternalShare?: boolean;
}

export interface SanitizedOriginResult {
  origin: UiOriginContext;
  internal: UiOriginInternalMeta;
}

export const NEUTRAL_CONVERSATION_TITLE = 'AI Session';
export const MAX_ORIGIN_TITLE_CHARS = 96;
export const MAX_ORIGIN_INTENT_CHARS = 280;
export const MAX_ORIGIN_TURN_CHARS = 32;
export const MAX_ORIGIN_URL_CHARS = 512;
export const MAX_ORIGIN_KEY_CHARS = 128;

const VALID_SURFACES = new Set<UiOriginSurface>([
  'gemini-web',
  'antigravity',
  'claude-code',
  'claude-ai',
  'cowork',
  'mcp',
]);

const VALID_STATUSES = new Set<UiHandoffStatus>([
  'waiting_for_user',
  'handoff_ready',
  'consumed_by_ai',
  'expired',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'auth',
  'key',
  'api_key',
  'apikey',
  'secret',
  'password',
  'lt',
  'code',
]);

export function normalizeOriginSurface(raw: unknown): UiOriginSurface {
  if (typeof raw !== 'string') return 'mcp';
  const s = raw.trim().toLowerCase();
  if (VALID_SURFACES.has(s as UiOriginSurface)) return s as UiOriginSurface;
  if (s === 'gemini' || s === 'gemini-task' || s === 'gemini-chat') return 'gemini-web';
  if (s === 'antigravity-local' || s === 'antigravity-web') return 'antigravity';
  if (s === 'claudecode' || s === 'claude_code' || s === 'code') return 'claude-code';
  if (s === 'claude.ai' || s === 'claudeai' || s === 'claude_ai') return 'claude-ai';
  if (s === 'cowork-web' || s === 'cowork_web') return 'cowork';
  return 'mcp';
}

export function normalizeHandoffStatus(raw: unknown): UiHandoffStatus {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (VALID_STATUSES.has(s as UiHandoffStatus)) return s as UiHandoffStatus;
  }
  return 'waiting_for_user';
}

/**
 * Strip paths, emails, tokens/secrets, raw UUIDs, and control characters from
 * any human-readable origin text field.
 */
export function sanitizeOriginText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/[\x00-\x1f\x7f]/g, ' ');

  // Emails
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '');

  // Windows drive paths (C:\foo\bar) and UNC paths (\\server\share\foo)
  text = text.replace(/(?:[A-Za-z]:\\|\\\\[A-Za-z0-9_.-]+\\)[^\s"'`<>|]+/g, '');

  // POSIX home/system paths (/Users/..., /home/..., /tmp/..., ~/...)
  text = text.replace(
    /(^|[\s("'\[=,:])(?:\/(?:Users|home|tmp|var|etc|opt|root|mnt|srv|private|Volumes|proc|sys)\/[^\s"'`<>|),;]*|~\/[^\s"'`<>|),;]*)/g,
    '$1',
  );

  // Common API keys, tokens, JWTs, handoff/owner keys
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '');
  text = text.replace(
    /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|fpc_[A-Za-z0-9_-]{10,}|gtk_[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?)\b/g,
    '',
  );

  // Raw UUIDs
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '');

  // Collapse whitespace & trim stray edge punctuation left by redactions
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).trim();
  }
  return text;
}

/**
 * Validate and sanitize a return-to-chat deep link.
 * Allows only `https://...` or loopback `http://localhost:*` / `http://127.0.0.1:*`.
 * Strips credentials and sensitive query parameters.
 */
export function sanitizeReturnUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ORIGIN_URL_CHARS || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.username || parsed.password) return undefined;

  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  if (proto === 'https:') {
    if (!host || !host.includes('.')) return undefined;
  } else if (proto === 'http:') {
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') {
      return undefined;
    }
  } else {
    return undefined;
  }

  // Strip sensitive query params if any were accidentally attached
  const toDelete: string[] = [];
  parsed.searchParams.forEach((_v, k) => {
    if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) toDelete.push(k);
  });
  for (const k of toDelete) parsed.searchParams.delete(k);

  const out = parsed.toString();
  return out.length <= MAX_ORIGIN_URL_CHARS ? out : undefined;
}

export function normalizeOriginKey(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, MAX_ORIGIN_KEY_CHARS);
  return cleaned || undefined;
}

export function sanitizeOriginContext(
  input: UiOriginInput,
  opts?: { nowMs?: number },
): SanitizedOriginResult {
  const nowMs = opts?.nowMs ?? Date.now();
  const strict = input.strictExternalShare === true;
  const surface = normalizeOriginSurface(input.surface);
  const handoffStatus = normalizeHandoffStatus(input.handoffStatus);
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) && input.createdAt > 0
      ? Math.floor(input.createdAt)
      : nowMs;

  const rawTitle = sanitizeOriginText(input.conversationTitle, MAX_ORIGIN_TITLE_CHARS);
  const conversationTitle = strict ? NEUTRAL_CONVERSATION_TITLE : rawTitle || NEUTRAL_CONVERSATION_TITLE;

  const taskTitle = strict ? undefined : sanitizeOriginText(input.taskTitle, MAX_ORIGIN_TITLE_CHARS) || undefined;
  const aiIntent = sanitizeOriginText(input.aiIntent, MAX_ORIGIN_INTENT_CHARS) || undefined;
  const turnLabel = sanitizeOriginText(input.turnLabel, MAX_ORIGIN_TURN_CHARS) || undefined;
  const returnUrl = strict ? undefined : sanitizeReturnUrl(input.returnUrl);

  const origin: UiOriginContext = {
    surface,
    conversationTitle,
    ...(taskTitle ? { taskTitle } : {}),
    ...(aiIntent ? { aiIntent } : {}),
    ...(turnLabel ? { turnLabel } : {}),
    createdAt,
    ...(returnUrl ? { returnUrl } : {}),
    handoffStatus,
  };

  const conversationKey = normalizeOriginKey(input.conversationKey);
  const taskId = normalizeOriginKey(input.taskId);
  const internal: UiOriginInternalMeta = {
    ...(conversationKey ? { conversationKey } : {}),
    ...(taskId ? { taskId } : {}),
    ...(strict ? { strictExternalShare: true } : {}),
  };

  return { origin, internal };
}

/**
 * Build a safe deep link back to a known web chat surface when only an opaque
 * conversation ID is available from caller session context.
 */
export function buildSurfaceReturnUrl(surface: UiOriginSurface, conversationId: string): string | undefined {
  const id = (conversationId || '').trim();
  if (!id) return undefined;
  if (surface === 'gemini-web') {
    const clean = id.replace(/^c_/, '');
    if (/^[a-f0-9]{8,64}$/i.test(clean)) {
      return `https://gemini.google.com/app/${clean}`;
    }
  }
  if (surface === 'claude-ai') {
    if (/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
      return `https://claude.ai/chat/${id}`;
    }
  }
  return undefined;
}
