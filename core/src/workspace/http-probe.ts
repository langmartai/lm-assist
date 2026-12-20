/**
 * Lightweight bounded HTTP probe tool (`http_probe`) for verifying local/LAN/
 * remote API endpoints, health checks, and port-forwarded services without
 * shelling out to curl or PowerShell.
 */

import { WorkspaceError, type HttpProbeOptions, type HttpProbeResult } from './types';

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const REDACT_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-api-token', 'x-auth-token',
]);
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 32 * 1024;
const MAX_BYTES = 128 * 1024;

function clamp(raw: unknown, def: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.floor(n), min), max);
}

export function validateHttpUrl(rawUrl: string): URL {
  let u: URL;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new WorkspaceError('UNSUPPORTED_URL', `Invalid URL: "${rawUrl}"`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new WorkspaceError('UNSUPPORTED_URL', `Only http:// and https:// URLs are allowed (got "${u.protocol}").`);
  }
  return u;
}

function redactHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = REDACT_HEADERS.has(key.toLowerCase()) ? '[REDACTED]' : value;
  });
  return out;
}

export async function httpProbe(opts: HttpProbeOptions): Promise<HttpProbeResult> {
  const parsed = validateHttpUrl(opts.url);
  const method = String(opts.method || 'GET').trim().toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    throw new WorkspaceError('BAD_ARGS', `Unsupported HTTP method "${method}".`);
  }
  const timeoutMs = clamp(opts.timeoutMs, DEFAULT_TIMEOUT_MS, 500, MAX_TIMEOUT_MS);
  const maxBytes = clamp(opts.maxBytes, DEFAULT_MAX_BYTES, 256, MAX_BYTES);
  const redirect: 'manual' | 'follow' = opts.followRedirects === false ? 'manual' : 'follow';

  const reqHeaders: Record<string, string> = {};
  if (opts.headers && typeof opts.headers === 'object') {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (typeof v === 'string') reqHeaders[k] = v;
    }
  }
  const canSendBody = method !== 'GET' && method !== 'HEAD';
  const body = canSendBody && typeof opts.body === 'string' ? opts.body : undefined;

  const t0 = Date.now();
  const res = await fetch(parsed.toString(), {
    method,
    headers: reqHeaders,
    body,
    redirect,
    signal: AbortSignal.timeout(timeoutMs),
  });

  // Read bounded bytes from the response body stream.
  let bytesReturned = 0;
  let truncated = false;
  const chunks: Buffer[] = [];
  if (method !== 'HEAD' && res.body) {
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        const remaining = maxBytes - bytesReturned;
        if (buf.length <= remaining) {
          chunks.push(buf);
          bytesReturned += buf.length;
        } else {
          if (remaining > 0) {
            chunks.push(buf.subarray(0, remaining));
            bytesReturned += remaining;
          }
          truncated = true;
          await reader.cancel().catch(() => { /* ignore */ });
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  return {
    url: parsed.toString(),
    finalUrl: res.url || parsed.toString(),
    status: res.status,
    statusText: res.statusText,
    ok: res.ok,
    durationMs: Date.now() - t0,
    contentType: res.headers.get('content-type'),
    headers: redactHeaders(res.headers),
    body: Buffer.concat(chunks).toString('utf8'),
    bytesReturned,
    truncated,
  };
}
