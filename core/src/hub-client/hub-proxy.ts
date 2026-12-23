// Canonical hub HTTP + machine-proxy helpers.
//
// Single source of truth for reaching the hub (assist-api) and, through it, another node's
// local Core via the machine-relay proxy endpoint. Previously duplicated verbatim in
// data/peer-client.ts and knowledge/remote-sync.ts (which drifted — the latter addressed
// peers machineId-first, an id the hub cannot route by). All server-side callers should import
// from here; the browser cannot (it has no hub Bearer token — see peer-relay.routes.ts for the
// browser→local-core→hub path).
//
// NODE ADDRESSING: always pass a **gatewayId** (`gw4-…`) as `node`. That is the identifier the
// hub routes by (workersByGatewayId / resolveNodeForUser). A bare machineId 404s at the hub.
import { getHubConfig } from './hub-config';

/** ws://→http://, wss://→https:// on the configured hub URL. */
export function getHubHttpUrl(): string {
  const cfg = getHubConfig();
  return (cfg.hubUrl || '')
    .replace(/^ws:/, 'http:')
    .replace(/^wss:/, 'https:');
}

/**
 * Best-effort: carry the REMOTE's reason into the thrown error.
 *
 * 🔴 These throws used to report only the status code, discarding the response
 * body — so a remote node's precise refusal (e.g. `INVALID_REPO: env.repo must be
 * an absolute path`) reached the caller as a bare "returned 400", and every
 * proxied write failure in the fleet looked like a transport problem. Capped so a
 * large error page cannot bloat a log line.
 */
async function remoteReason(res: Response): Promise<string> {
  try {
    const t = (await res.text()).trim();
    return t ? ` — ${t.slice(0, 400)}` : '';
  } catch {
    return '';
  }
}

/** GET a hub API path with the node's Bearer token. Throws on non-2xx. */
export async function hubFetch(urlPath: string): Promise<unknown> {
  const cfg = getHubConfig();
  const base = getHubHttpUrl();
  const res = await fetch(`${base}${urlPath}`, {
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
  });
  if (!res.ok) {
    throw new Error(`Hub returned ${res.status} for ${urlPath}${await remoteReason(res)}`);
  }
  return res.json();
}

export interface ProxyGetOptions {
  extraHeaders?: Record<string, string>;
}

/** GET a remote node's local API path via the hub machine-relay. `node` must be a gatewayId. Throws on non-2xx. */
export async function proxyFetch(node: string, urlPath: string, opts?: ProxyGetOptions): Promise<unknown> {
  const cfg = getHubConfig();
  const base = getHubHttpUrl();
  const proxyUrl = `${base}/api/tier-agent/machines/${node}/proxy${urlPath}`;
  const res = await fetch(proxyUrl, {
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      ...(opts?.extraHeaders ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Proxy request to ${node}${urlPath} returned ${res.status}${await remoteReason(res)}`);
  }
  return res.json();
}

/** POST a JSON body to a remote node's local API path via the hub machine-relay. `node` must be a gatewayId. Throws on non-2xx. */
export async function proxyPost(node: string, urlPath: string, body: unknown): Promise<unknown> {
  const cfg = getHubConfig();
  const base = getHubHttpUrl();
  const proxyUrl = `${base}/api/tier-agent/machines/${node}/proxy${urlPath}`;
  const res = await fetch(proxyUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Proxy POST to ${node}${urlPath} returned ${res.status}${await remoteReason(res)}`);
  }
  return res.json();
}

/** Convenience GET proxy (no extra headers). `node` must be a gatewayId. */
export async function proxyGet(node: string, urlPath: string): Promise<unknown> {
  return proxyFetch(node, urlPath);
}

export interface ProxyRawResponse {
  status: number;
  contentType: string;
  body: string;
  headers: Record<string, string>;
}

/**
 * POST a JSON body to a remote node's local API path via the hub machine-relay and return
 * the raw response (status, content-type, body text, headers) without assuming JSON.
 * Needed for endpoints like `POST /mcp` that reply with `text/event-stream` SSE frames.
 */
export async function proxyRawPost(
  node: string,
  urlPath: string,
  body: unknown,
  opts?: { extraHeaders?: Record<string, string>; timeoutMs?: number },
): Promise<ProxyRawResponse> {
  const cfg = getHubConfig();
  const base = getHubHttpUrl();
  const proxyUrl = `${base}/api/tier-agent/machines/${node}/proxy${urlPath}`;
  const res = await fetch(proxyUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(opts?.extraHeaders ?? {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 30_000),
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  return {
    status: res.status,
    contentType: res.headers.get('content-type') || 'application/json',
    body: await res.text(),
    headers,
  };
}

/**
 * POST a JSON body to a remote node's local API path via the hub machine-relay and return
 * the raw Fetch `Response` without buffering the body, so callers can stream SSE chunks
 * directly to a downstream HTTP client.
 */
export async function proxyStreamPost(
  node: string,
  urlPath: string,
  body: unknown,
  opts?: { extraHeaders?: Record<string, string>; signal?: AbortSignal },
): Promise<Response> {
  const cfg = getHubConfig();
  const base = getHubHttpUrl();
  const proxyUrl = `${base}/api/tier-agent/machines/${node}/proxy${urlPath}`;
  return fetch(proxyUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      ...(opts?.extraHeaders ?? {}),
    },
    body: JSON.stringify(body),
    signal: opts?.signal,
  });
}
