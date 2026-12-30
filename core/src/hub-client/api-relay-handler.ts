/**
 * API Relay Handler
 *
 * Handles api_relay requests from the Hub by calling local services
 * and returning the response back through the WebSocket connection.
 *
 * Supports multi-service routing: different path prefixes route to
 * different local ports (e.g., /admin -> :3000, /assist -> :3848,
 * /vibe -> :5173, default -> :3100).
 */

import * as http from 'http';
import { loopbackOptions } from '../utils/loopback-http';
import { currentApiToken } from '../auth/api-token';
import * as path from 'path';
import { WebSocketClient } from './websocket-client';

/** Headers only the relay itself may set, plus every proxy-hop header. A relayed request
 *  is re-issued by the relay from loopback, so a client-supplied copy of any of these
 *  would forge trust: `x-relay-source` / `x-lm-user-id` are the relay's own markers, and
 *  forwarding headers must not reach Core's loopback guards from outside (peer-trust.ts
 *  treats their presence as "proxied") — if the hub web-proxy ever passes a browser's
 *  X-Forwarded-* through, a relay-accepting guard must not start refusing the relay.
 *  (Next still adds its own x-forwarded-host on the /assist → /_coreapi hop, and that
 *  hop correctly loses loopback trust.) */
const RELAY_STRIPPED_HEADERS = new Set([
  'x-relay-source',
  'x-lm-user-id',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'forwarded',
  'x-real-ip',
]);

/** Copy `h` without any relay-trust or proxy-hop header (case-insensitive). */
export function sanitizeRelayHeaders(h?: Record<string, any> | null): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(h || {})) {
    if (!RELAY_STRIPPED_HEADERS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/** Service route configuration for multi-service routing */
export interface ServiceRoute {
  /** Path prefix to match (e.g., '/admin', '/assist', '/vibe') */
  pathPrefix: string;
  /** Local port to route to */
  port: number;
  /** Whether to strip the prefix when forwarding (default: true) */
  stripPrefix: boolean;
  /** Human-readable description for logging */
  description: string;
  /**
   * Match pathPrefix as a raw string prefix rather than a path SEGMENT.
   * Default (false) requires a segment boundary: '/admin' matches '/admin' or '/admin/x'
   * but not '/administer'. The pluggable-UI route needs the opposite — a single '/ui-'
   * route must serve '/ui-<uiId>/...' where the uiId is glued to the prefix, so there is
   * no boundary between prefix and the rest. Without this, '/ui-hostdemo/index.html' fell
   * through to the default local port and 404'd.
   */
  rawPrefix?: boolean;
}

export interface ApiRelayHandlerOptions {
  /** Local API port (default route) */
  localApiPort: number;
  /** WebSocket client for sending responses */
  wsClient: WebSocketClient;
  /** Service routes for multi-service routing */
  serviceRoutes?: ServiceRoute[];
}

export interface ApiRelayRequest {
  type: 'api_relay';
  requestId: string;
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface ApiRelayResponse {
  type: 'api_relay_response';
  requestId: string;
  status: number;
  data?: unknown;
  error?: string;
  headers?: Record<string, string>;
  encoding?: string;
}

export class ApiRelayHandler {
  private options: ApiRelayHandlerOptions;
  private serviceRoutes: ServiceRoute[];
  private pendingRequests: Map<string, NodeJS.Timeout> = new Map();

  // Maximum request body size (1MB)
  private static readonly MAX_BODY_SIZE = 1_000_000;

  // Web asset extensions that are always allowed (for proxied web apps)
  private static readonly WEB_ASSET_EXTENSIONS = new Set([
    '.html', '.css', '.js', '.mjs', '.jsx', '.ts', '.tsx',
    '.json', '.map', '.txt',
    '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.avif',
    '.woff', '.woff2', '.ttf', '.eot', '.otf',
    '.mp4', '.webm', '.ogg', '.mp3', '.wav',
    '.pdf', '.xml', '.wasm',
  ]);

  constructor(options: ApiRelayHandlerOptions) {
    this.options = options;
    this.serviceRoutes = options.serviceRoutes || [];

    // Log configured service routes
    if (this.serviceRoutes.length > 0) {
      console.log(`[ApiRelayHandler] Service routes configured:`);
      for (const route of this.serviceRoutes) {
        console.log(`  ${route.pathPrefix}/* -> localhost:${route.port} [${route.description}]`);
      }
    }
    console.log(`  /* (default) -> localhost:${options.localApiPort} [Tier-Agent API]`);
  }

  // Allowed HTTP methods for relay
  private static readonly ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

  // Allowed API path prefixes for the default (tier-agent API) route
  private static readonly ALLOWED_API_PREFIXES = [
    '/sessions',
    '/projects',
    '/tasks',
    '/task-store',
    '/ttyd',
    '/ttyd-proxy',
    '/health',
    '/status',
    '/executions',
    '/vibe-coder',
    '/export',
    '/share',
    '/stream',
    '/specs',
    '/snapshots',
    '/deploy',
    '/protocol',
    '/jobs',
    '/preflight',
    '/knowledge',
    '/assist-resources',
    '/session-index',
    '/session-search',
    '/claude-code',
    '/mcp',          // MCP StreamableHTTP endpoint + /mcp/* (relayed from the hub for connector routing)
    '/mcp-call',     // generic expanded-tool shim
    '/mcp-tools',    // tool-registry management (origin-anchored writes proxy here; web UI remote reads)
    '/mcp-plugins',  // third-party plugin review surface (READS only over the relay; enable/disable/grant are loopback-guarded in the handler)
    '/assist-content', // bootstrap/guide content registry (origin-anchored writes proxy here; web UI remote reads)
    '/gemini-content', // Gemini bootstrap/guide content registry (origin-anchored writes proxy here; web UI remote reads)
    '/backlog',       // backlog/feature-idea graph registry (origin-anchored writes proxy here; web UI remote reads)
    '/gemini-tasks',  // cross-Gemini & Antigravity execution task system (origin-anchored writes; web UI remote reads)
    '/session-messages', // cross-node session-to-session messaging (node-routed)
    '/mission',       // mission CRUD + controller-session operability (node-routed: chat with the leader's controller from any node)
    '/data',          // generic data service (access-key gated; see routes/core/data.routes.ts)
    '/fabric',        // fabric/network status (read-only) — lets node_status(node=B) reach a peer's table
    '/memory',        // cross-node memory sync (export/ingest; access-key in body when relayed)
    '/rules',         // cross-node rule sync + rule-map (export/ingest; access-key in body when relayed)
    '/node',          // per-node build/upgrade info (node_builds fans GET /node/build to every node)
    '/cluster',       // cross-node cluster assignment (cluster_assign proxies POST /cluster/self to the target node)
    '/fleet',         // cross-node session/resource survey (session_footprints + /fleet/ccr compose peers' /fleet/*/local)
    '/ccr',           // CCR bridges + cloud session ops (web CCR page operating on a peer's sessions via peer-relay/machine-proxy)
    '/terminal/cc-sessions', // local Claude Code session list/prompt/interrupt (CCR cross-node rows; NOT the wider /terminal tmux surface)
    '/lifecycle',     // graceful exit/restart of a node's Core/Web (node_lifecycle → POST /lifecycle/{exit,restart})
    '/whatsapp',      // whatsapp cloud-api connector (send/chats/messages/search/status; webhook is reached directly by Meta, not via the hub)
    '/ui-pages',      // pluggable-UI serving status + lifecycle (assist UI Pages page controls the node via the machine proxy)
    '/file-preview/sets', // assist-file-preview pane (GET set/item + POST handoff) — narrow so /file-preview/handoff/consume stays unreachable over hub relay
    '/scheduler',     // scheduled-jobs pane (list/detail/logs + run-now) — also missions pane's controller run-now
    '/skills',        // skills pane (list/detail/analytics + reindex/refresh-inventory)
    '/plans',         // sessions pane Plans tab — the whole prefix is two GET reads
                      //   (list plan .md files, read one) with its own traversal guard.
    // The next four are deliberately NARROW: a bare '/hub' would relay the whole hub-client
    // surface and a bare '/claude-ai' the claude.ai cookie/conversation surface. Each pane
    // needs exactly one read-only corner of them.
    '/hub/status',    // mcp-tools pane header (hub connectivity readout)
    '/hub/machines',  // clusters pane node picker
    '/claude-ai/mcp/servers', // mcp-tools pane (connector server list, read-only)
    '/gemini-web/browser/accounts', // cross-node Gemini chat account discovery
    '/gemini-web/browser/models', // cross-node Gemini chat model list + switch
    '/gemini-web/browser/mode', // cross-node Gemini chat/task mode switch
    '/gemini-web/browser/conversations', // cross-node Gemini chat history/messages/rename
    '/gemini-web/browser/send', // cross-node Gemini chat send + SSE stream
    '/gemini-web/browser/connectors', // cross-node Gemini custom connector list / schema refresh / tool grant
    '/dag/unified',   // sessions pane FlowGraph — GET /dag/unified/:sessionId only. NOT a bare
                      //   '/dag': the DAG cache mutators live under '/session-dag/cache/*'
                      //   (POST warm/clear/warm-all) and must stay unreachable from a pane.
  ];

  /**
   * Resolve which service route matches the given path.
   * Returns the matching route and the rewritten path, or null if no service route matches.
   */
  private resolveServiceRoute(requestPath: string): { route: ServiceRoute; resolvedPath: string } | null {
    const normalizedPath = requestPath.split('?')[0]; // Remove query string

    // Match against service routes (longest prefix first - sorted by length desc)
    const sorted = [...this.serviceRoutes].sort((a, b) => b.pathPrefix.length - a.pathPrefix.length);

    for (const route of sorted) {
      // '/ui-pages' is the Core's OWN management API, not a served UI — without this
      // reservation the '/ui-' rawPrefix route swallows it and the lmui dev server 404s
      // the control calls. 'pages' is denylisted as a uiId on the gateway to match.
      if (route.rawPrefix && route.pathPrefix === '/ui-' &&
          (normalizedPath === '/ui-pages' || normalizedPath.startsWith('/ui-pages/'))) {
        continue;
      }
      const matches = route.rawPrefix
        ? normalizedPath.startsWith(route.pathPrefix)
        : normalizedPath === route.pathPrefix || normalizedPath.startsWith(route.pathPrefix + '/');
      if (matches) {
        let resolvedPath = requestPath;
        if (route.stripPrefix) {
          // Strip the prefix, keep the rest (including query string)
          resolvedPath = requestPath.substring(route.pathPrefix.length) || '/';
        }
        return { route, resolvedPath };
      }
    }

    return null;
  }

  /**
   * Check if a path has a web asset extension
   */
  private isWebAsset(requestPath: string): boolean {
    const normalizedPath = requestPath.split('?')[0]; // Remove query string
    const ext = path.extname(normalizedPath).toLowerCase();
    return ApiRelayHandler.WEB_ASSET_EXTENSIONS.has(ext);
  }

  /**
   * Check if an API path is relay-allowed (exported for testing).
   * Matches `ALLOWED_API_PREFIXES` + service routes + web assets + root.
   */
  static isApiPathAllowed(requestPath: string): boolean {
    if (!requestPath || !requestPath.startsWith('/')) return false;
    if (requestPath.includes('..') || requestPath.includes('//')) return false;
    const normalizedPath = requestPath.split('?')[0];
    if (normalizedPath === '/') return true;
    // web asset check (extension)
    const ext = path.extname(normalizedPath).toLowerCase();
    if (ApiRelayHandler.WEB_ASSET_EXTENSIONS.has(ext)) return true;
    // allowed API prefixes
    return ApiRelayHandler.ALLOWED_API_PREFIXES.some(
      (prefix) => normalizedPath === prefix || normalizedPath.startsWith(prefix + '/')
    );
  }

  /**
   * Validate the API relay request
   */
  private validateRequest(request: ApiRelayRequest): string | null {
    const { requestId, method, path: reqPath } = request;

    // Validate requestId
    if (!requestId || typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 100) {
      return 'Invalid or missing requestId';
    }

    // Validate method
    if (!method || !ApiRelayHandler.ALLOWED_METHODS.has(method.toUpperCase())) {
      return `Invalid HTTP method: ${method}`;
    }

    // Validate path exists and starts with /
    if (!reqPath || typeof reqPath !== 'string' || !reqPath.startsWith('/')) {
      return `Invalid path: ${reqPath}`;
    }

    // Check for path traversal attempts
    if (reqPath.includes('..') || reqPath.includes('//')) {
      return `Invalid path: path traversal detected`;
    }

    const normalizedPath = reqPath.split('?')[0]; // Remove query string for validation

    // 1. Check if path matches a configured service route (always allowed)
    const serviceMatch = this.resolveServiceRoute(reqPath);
    if (serviceMatch) {
      // Service routes are always allowed
      return this.validateBody(request);
    }

    // 2. Check if path matches an API prefix (for default tier-agent API route)
    const isApiAllowed = ApiRelayHandler.ALLOWED_API_PREFIXES.some(prefix =>
      normalizedPath === prefix || normalizedPath.startsWith(prefix + '/')
    );
    if (isApiAllowed) {
      return this.validateBody(request);
    }

    // 3. Check if it's a web asset (static files for proxied web apps)
    if (this.isWebAsset(reqPath)) {
      return this.validateBody(request);
    }

    // 4. Allow root path
    if (normalizedPath === '/') {
      return this.validateBody(request);
    }

    return `Path not allowed: ${reqPath}`;
  }

  /**
   * Validate request body size
   */
  private validateBody(request: ApiRelayRequest): string | null {
    if (request.body !== undefined && request.body !== null) {
      try {
        const bodySize = JSON.stringify(request.body).length;
        if (bodySize > ApiRelayHandler.MAX_BODY_SIZE) {
          return `Request body too large: ${bodySize} bytes (max: ${ApiRelayHandler.MAX_BODY_SIZE})`;
        }
      } catch {
        return 'Invalid request body: cannot serialize';
      }
    }
    return null; // Valid
  }

  /**
   * Determine content encoding based on content-type header
   */
  private getContentEncoding(contentType: string | undefined): 'base64' | 'utf8' | 'json' {
    if (!contentType) return 'utf8';

    const ct = contentType.toLowerCase();

    // Binary types -> base64
    if (ct.startsWith('image/') || ct.startsWith('font/') ||
        ct.startsWith('audio/') || ct.startsWith('video/') ||
        ct.includes('application/octet-stream') ||
        ct.includes('application/wasm') ||
        ct.includes('application/pdf') ||
        ct.includes('application/zip')) {
      return 'base64';
    }

    // JSON types
    if (ct.includes('application/json')) {
      return 'json';
    }

    // Everything else is text (html, css, js, plain text, xml, etc.)
    return 'utf8';
  }

  /**
   * Handle an API relay request from the Hub
   */
  async handleRequest(request: ApiRelayRequest): Promise<void> {
    const { requestId, method, path: reqPath, query, body, headers } = request;

    // Validate the request
    const validationError = this.validateRequest(request);
    if (validationError) {
      console.warn(`[ApiRelayHandler] Validation failed: ${validationError}`);
      this.sendResponse({
        type: 'api_relay_response',
        requestId,
        status: 400,
        error: validationError,
      });
      return;
    }

    // Resolve the target service
    const serviceMatch = this.resolveServiceRoute(reqPath);
    const targetPort = serviceMatch ? serviceMatch.route.port : this.options.localApiPort;
    const targetPath = serviceMatch ? serviceMatch.resolvedPath : reqPath;
    const serviceDesc = serviceMatch ? serviceMatch.route.description : 'Tier-Agent API';

    // Per-request trace — one line per relayed call (the dominant log source on a
    // hub node); gated behind LM_HUB_VERBOSE=1 so it doesn't fill the log.
    if (process.env.LM_HUB_VERBOSE === '1') {
      console.log(`[ApiRelayHandler] Relaying ${method} ${reqPath} -> localhost:${targetPort}${targetPath} [${serviceDesc}] (requestId: ${requestId})`);
    }

    // Track if we've already responded (to prevent race condition with timeout)
    let hasResponded = false;

    // Set timeout for the request (long-running Gemini browser generations need >30s)
    const isLongGeminiSend = reqPath.split('?')[0].startsWith('/gemini-web/browser/send');
    const relayTimeoutMs = isLongGeminiSend ? 180_000 : 30_000;
    const localTimeoutMs = isLongGeminiSend ? 175_000 : 25_000;
    const timeout = setTimeout(() => {
      if (hasResponded) return; // Already responded, don't send duplicate
      hasResponded = true;

      console.warn(`[ApiRelayHandler] Request timeout: ${requestId}`);
      this.sendResponse({
        type: 'api_relay_response',
        requestId,
        status: 504,
        error: 'Gateway timeout - local API did not respond',
      });
      this.pendingRequests.delete(requestId);
    }, relayTimeoutMs);

    this.pendingRequests.set(requestId, timeout);

    try {
      // Build URL with query parameters
      let url = targetPath;
      if (query && Object.keys(query).length > 0) {
        const params = new URLSearchParams(query);
        // If targetPath already has query string, append; otherwise add
        url = targetPath.includes('?')
          ? `${targetPath}&${params.toString()}`
          : `${targetPath}?${params.toString()}`;
      }

      // Make request to local service
      const response = await this.makeLocalRequest(method, url, body, headers, targetPort, localTimeoutMs);

      // Check if timeout already fired
      if (hasResponded) {
        console.warn(`[ApiRelayHandler] Response arrived after timeout for ${requestId}`);
        return;
      }
      hasResponded = true;

      // Clear timeout
      clearTimeout(timeout);
      this.pendingRequests.delete(requestId);

      // Send response back to Hub
      this.sendResponse({
        type: 'api_relay_response',
        requestId,
        status: response.status,
        data: response.data,
        headers: response.headers,
        encoding: response.encoding,
      });

    } catch (error) {
      // Check if timeout already fired
      if (hasResponded) {
        console.warn(`[ApiRelayHandler] Error after timeout for ${requestId}`);
        return;
      }
      hasResponded = true;

      // Clear timeout
      clearTimeout(timeout);
      this.pendingRequests.delete(requestId);

      console.error(`[ApiRelayHandler] Error relaying request ${requestId}:`, error);

      this.sendResponse({
        type: 'api_relay_response',
        requestId,
        status: 500,
        error: error instanceof Error ? error.message : 'Internal error',
      });
    }
  }

  /**
   * Make HTTP request to a local service
   */
  private makeLocalRequest(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    port?: number,
    timeoutMs = 25000,
  ): Promise<{ status: number; data: unknown; headers: Record<string, string>; encoding?: string }> {
    const targetPort = port || this.options.localApiPort;

    return new Promise((resolve, reject) => {
      // Strip client-supplied trust + proxy-hop headers so only the relay can set them.
      const safeHeaders = sanitizeRelayHeaders(headers);

      // loopbackOptions → agent:false. Without it this used http.globalAgent, whose
      // keepAlive default flipped to true in Node 19, and a relayed request could land on a
      // pooled socket Core was closing at that instant: no response, then the caller's timeout.
      // Measured as a 502 on a pane's button while Core answered direct probes in 1–4 ms.
      const options: http.RequestOptions = loopbackOptions({
        hostname: '127.0.0.1',
        port: targetPort,
        path,
        method: method.toUpperCase(),
        headers: {
          ...safeHeaders,
          'x-relay-source': 'hub',
          'x-api-key': currentApiToken(),
        },
      });

      // Only set Content-Type for requests with body (not for web app GETs where Accept might be text/html)
      const hdrs = options.headers as Record<string, string | string[] | undefined>;
      if (!hdrs['content-type'] && !hdrs['Content-Type']) {
        if (body && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
          hdrs['Content-Type'] = 'application/json';
        }
      }

      const req = http.request(options, (res) => {
        const chunks: Buffer[] = [];

        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });

        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const contentType = res.headers['content-type'] || '';
          const encoding = this.getContentEncoding(contentType);

          let parsedData: unknown;

          if (encoding === 'base64') {
            // Binary content - encode as base64
            parsedData = rawBuffer.toString('base64');
          } else if (encoding === 'json') {
            // JSON content - parse it
            const text = rawBuffer.toString('utf-8');
            try {
              parsedData = JSON.parse(text);
            } catch {
              parsedData = text;
            }
          } else {
            // Text content (html, css, js, etc.) - keep as string
            parsedData = rawBuffer.toString('utf-8');
          }

          // Extract response headers
          const responseHeaders: Record<string, string> = {};
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === 'string') {
              responseHeaders[key] = value;
            } else if (Array.isArray(value)) {
              responseHeaders[key] = value.join(', ');
            }
          }

          resolve({
            status: res.statusCode || 500,
            data: parsedData,
            headers: responseHeaders,
            encoding,
          });
        });
      });

      req.on('error', (error) => {
        reject(error);
      });

      // Set request timeout
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        reject(new Error('Local API request timeout'));
      });

      // Send body for POST/PUT/PATCH requests
      if (body && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
        req.write(JSON.stringify(body));
      }

      req.end();
    });
  }

  /**
   * Send response back to Hub via WebSocket
   */
  private sendResponse(response: ApiRelayResponse): void {
    this.options.wsClient.send(response);
  }

  /**
   * Cleanup pending requests on disconnect
   */
  cleanup(): void {
    this.pendingRequests.forEach((timeout) => {
      clearTimeout(timeout);
    });
    this.pendingRequests.clear();
  }
}

/**
 * Standalone export of the path-allow check for unit tests.
 * Delegates to the static method so logic lives in one place.
 */
export function isApiPathAllowed(requestPath: string): boolean {
  return ApiRelayHandler.isApiPathAllowed(requestPath);
}
