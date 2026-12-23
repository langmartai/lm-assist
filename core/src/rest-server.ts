/**
 * REST Server (lm-assist)
 *
 * Exposes the control API over HTTP.
 */

import * as http from 'http';
import { getEventLoopMonitor } from './diagnostics/event-loop-monitor';
import { startApiTokenRotation, isValidToken, apiAuthEnabled, resolveProvidedApiKey } from './auth/api-token';
import { validateScopedRequest } from './auth/scoped-token';
import { isEnrollExempt } from './auth/enroll-exempt';
import { isDirectLocalPeer } from './auth/peer-trust';
import { corsHeadersFor, isAllowedWebOrigin, isOwnHost, resolveWebPorts } from './auth/origin-policy';
import { handleBrowserTokenRequest } from './auth/browser-token';
import * as fs from 'fs';
import * as path from 'path';
import { URL } from 'url';
import { homedir } from 'os';
import * as chokidar from 'chokidar';
import { TierControlApiImpl, createControlApi } from './control-api';
import { TierManager } from './tier-manager';
import type { TierEvent } from './types/control-api';
import { handleTtydProxyRequest, handleTtydProxyUpgrade, isTtydProxyPath } from './ttyd-proxy';
import { isTcpUpgrade, handleTcpUpgrade } from './transport/tcp-upgrade';
import { isPortfwdUpgrade, handlePortfwdUpgrade } from './transport/portfwd-upgrade';
import { isVoiceSttUpgrade, handleVoiceSttUpgrade } from './voice/voice-relay';
import {
  isClaudeVoiceUpgrade,
  handleClaudeVoiceUpgrade,
} from './voice/claude-voice-relay';
import { ensureTlsCert } from './tls/cert-manager';
import { startHttpsTerminator } from './tls/https-terminator';
import { getStartupProfiler } from './startup-profiler';

// Modular Routes
import {
  createAllRoutes,
  createRouteContext,
  type RouteHandler,
  type ParsedRequest,
  type RouteContext,
} from './routes';
import type { BusEvent } from './bus/types';

/** Map a bus event to a /stream-safe payload (broadcast as a generic TierEvent). */
export function busEventToSse(e: BusEvent): { type: 'bus_event'; timestamp: Date; tier: 'system'; data: { topic: string; origin: string; seq: number; eventType: string; at: number; id: string } } {
  return {
    type: 'bus_event', timestamp: new Date(), tier: 'system',
    data: { topic: e.topic, origin: e.origin, seq: e.seq, eventType: e.type, at: e.at, id: `${e.origin}:${e.seq}` },
  };
}

/**
 * Parse a request target for routing, or null when it does not parse.
 *
 * The base is FIXED: only `.pathname` and `.searchParams` are used, and neither depends
 * on the base host. The old base was `http://${Host}`, so a syntactically invalid Host
 * (`Host: a b`) made `new URL` throw — on the open /health route, i.e. unauthenticated,
 * and outside any try, which killed Core. A fixed base alone is not enough: an
 * absolute-form or protocol-relative target (`http://[/x`, `//x:99999/x`) still throws,
 * hence the try.
 */
export function parseRequestTarget(rawUrl: string | undefined): URL | null {
  try {
    return new URL(rawUrl || '/', 'http://localhost');
  } catch {
    return null;
  }
}

// ============================================================================
// Types
// ============================================================================

interface ServerOptions {
  port?: number;
  host?: string;
  projectPath: string;
  tierManager?: TierManager;
  cors?: boolean;
  apiKey?: string;
}


// ============================================================================
// Server Implementation
// ============================================================================

export class TierRestServer {
  private server: http.Server | null = null;
  private httpsServer: import('https').Server | null = null;
  private api: TierControlApiImpl;
  private options: Required<ServerOptions>;
  // SSE clients with optional filter by executionId
  private sseClients: Map<http.ServerResponse, { executionId?: string; lastEventId?: number }> = new Map();
  // SSE clients for Claude Tasks real-time updates
  private claudeTasksSSEClients: Set<http.ServerResponse> = new Set();
  // File watcher for Claude Tasks directory
  private claudeTasksWatcher: ReturnType<typeof chokidar.watch> | null = null;
  // Modular route context and routes
  private routeContext: RouteContext | null = null;
  private modularRoutes: RouteHandler[] = [];

  constructor(options: ServerOptions) {
    const profiler = getStartupProfiler();
    profiler.start('constructor', 'Server Constructor');

    this.options = {
      port: options.port || (__dirname.includes('node_modules') ? 3100 : 3200),
      host: options.host || process.env.LM_ASSIST_API_HOST || '127.0.0.1',
      projectPath: options.projectPath,
      tierManager: options.tierManager || undefined as any,
      cors: options.cors ?? true,
      apiKey: options.apiKey || '',
    };

    // Create or use provided tier manager
    profiler.start('tierManager', 'TierManager', 'Server Constructor');
    const tierManager = this.options.tierManager || new TierManager({
      projectPath: this.options.projectPath,
    });
    this.options.tierManager = tierManager;
    profiler.end('tierManager');

    profiler.start('controlApi', 'ControlApi', 'Server Constructor');
    this.api = createControlApi(this.options.projectPath, tierManager);
    profiler.end('controlApi');

    // Subscribe to events for SSE
    this.api.subscribe((event) => this.broadcastEvent(event));

    // Initialize modular routes
    profiler.start('routes', 'Routes', 'Server Constructor');
    this.routeContext = createRouteContext(
      this.api,
      tierManager,
      this.options.projectPath
    );
    this.modularRoutes = createAllRoutes(this.routeContext);
    profiler.end('routes');
    console.log(`Loaded ${this.modularRoutes.length} modular routes`);

    // Initialize Claude Tasks file watcher
    profiler.start('tasksWatcher', 'Tasks Watcher', 'Server Constructor');
    this.initClaudeTasksWatcher();
    profiler.end('tasksWatcher');

    // Wire session cache events
    profiler.start('sessionEvents', 'Session Events', 'Server Constructor');
    this.initSessionCacheEvents();
    profiler.end('sessionEvents');

    // Initialize memory cache singleton — auto-starts the chokidar watcher
    // and wires file-change events into the SSE broadcast.
    profiler.start('memoryCache', 'MemoryCache', 'Server Constructor');
    this.initMemoryCacheEvents();
    profiler.end('memoryCache');

    profiler.start('busEvents', 'BusEvents', 'Server Constructor');
    this.initBusEvents();
    profiler.end('busEvents');

    profiler.end('constructor');
  }

  /**
   * Wire memory cache file events to SSE broadcast.
   */
  private initMemoryCacheEvents(): void {
    try {
      const { getMemoryCache } = require('./memory-cache');
      const memCache = getMemoryCache();
      memCache.onMemoryChange((dirPath: string, data: any) => {
        // Broadcast as a generic TierEvent-shaped payload — clients that
        // subscribe to /stream without an executionId filter will receive it.
        try {
          this.broadcastEvent({
            type: 'memory_file_changed',
            timestamp: new Date(),
            tier: 'system',
            data: {
              dirPath,
              source: data.source,
              fileCount: data.files.length,
              maxMtimeMs: data.maxMtimeMs,
            },
          } as any);
        } catch {
          /* swallow */
        }
      });

      // Start the cross-node memory autosync daemon (Stream A). It hooks the
      // SAME memory-cache watcher (no second chokidar) and the hub receive
      // channel. OBSERVE-ONLY by default (MEMORY_AUTOSYNC=observe) — it only
      // detects + logs a sync PLAN; no git mutation unless MEMORY_AUTOSYNC=on.
      try {
        const { getAutoSyncDaemon } = require('./memory/autosync');
        const daemon = getAutoSyncDaemon();
        daemon.start();
        console.log(`[Server] Memory autosync daemon: mode=${daemon.getMode()}`);
      } catch (e) {
        console.warn('[Server] Memory autosync daemon init failed:', e);
      }

      // Start the cross-node RULE autosync daemon (own chokidar v3 watch of ~/.claude/rules/*.md;
      // pull-based fleet-wide reconcile). On by default (ruleSyncEnabled; env RULE_AUTOSYNC overrides).
      try {
        const { getRuleAutoSyncDaemon } = require('./rules/autosync');
        const rd = getRuleAutoSyncDaemon();
        rd.start();
        console.log(`[Server] Rule autosync daemon: mode=${rd.getMode()}`);
      } catch (e) {
        console.warn('[Server] Rule autosync daemon init failed:', e);
      }

      // Eager-warm the session-footprint cache ~3s after boot so the FIRST cross-fleet survey
      // (and any peer's proxyGet of /fleet/session-footprints/local) returns populated data
      // instead of a one-shot `warming` snapshot. Deferred + best-effort (lazy warm still applies).
      try {
        const warmFp = setTimeout(() => {
          try { require('./fleet/session-footprint-collector').getLocalSnapshot(); } catch { /* deps not ready — lazy warm covers it */ }
        }, 3000);
        if (warmFp.unref) warmFp.unref();
      } catch { /* ignore */ }

      // Cross-project memory signposts: write the managed _cross-project.md (+ a MEMORY.md pointer)
      // into every project on start, and refresh when the project set changes. Default ON; per-node
      // local (never cross-node synced). Lets an LLM recalling memory know to use the langmart MCP
      // for other projects' memory.
      try {
        require('./memory/cross-project-signpost').startCrossProjectSignpost();
        console.log('[Server] Cross-project memory signpost: started');
      } catch (e) {
        console.warn('[Server] Cross-project signpost init failed:', e);
      }

      // Start the periodic memory harvest daemon (Stream A feeder). Default OFF
      // (MEMORY_HARVEST_DAEMON != on). When off: logs disabled and returns
      // immediately -- no timers, no Opus agents spawned.
      try {
        const { getHarvestDaemon } = require('./memory/harvest-daemon');
        const hd = getHarvestDaemon();
        hd.start();
        console.log('[Server] Memory harvest daemon: enabled=' + hd.getStatus().enabled);
      } catch (e) {
        console.warn('[Server] Memory harvest daemon init failed:', e);
      }

      // Start the background Gemini/Antigravity Web CDP cache auto-sync daemon.
      // Independent from claudeai-cache; only polls already-connected browser CDP ports.
      try {
        const { getGeminiAntigravitySyncDaemon } = require('./utils/gemini-antigravity-sync');
        const webSync = getGeminiAntigravitySyncDaemon();
        webSync.start();
        console.log(`[Server] Gemini/Antigravity web cache sync: running=${webSync.getStatus().running} intervalMs=${webSync.getStatus().intervalMs}`);
      } catch (e) {
        console.warn('[Server] Gemini/Antigravity web cache sync init failed:', e);
      }

      // Auto-open registered Gemini Web Chrome profiles on Core boot (e.g. after Windows restart).
      // Skips already-running CDP ports, opted-out accounts (autoOpen=false), tests, and headless Linux.
      try {
        const { getGeminiWebAutoStartDaemon } = require('./utils/gemini-web-autostart');
        const autoOpen = getGeminiWebAutoStartDaemon();
        autoOpen.start();
        const st = autoOpen.getStatus();
        console.log(`[Server] Gemini Web auto-open: running=${st.running} disabled=${st.disabled} delayMs=${st.initialDelayMs} watchdogMs=${st.watchdogIntervalMs}`);
      } catch (e) {
        console.warn('[Server] Gemini Web auto-open init failed:', e);
      }
    } catch (err) {
      console.warn('[Server] MemoryCache init failed:', err);
    }
  }

  /** Bridge bus events to the SSE /stream (mirrors initMemoryCacheEvents). */
  private initBusEvents(): void {
    try {
      const { getBus } = require('./bus') as typeof import('./bus');
      getBus().onLocalEvent((e) => {
        try { this.broadcastEvent(busEventToSse(e) as any); } catch { /* swallow */ }
      });
    } catch { /* bus disabled / not ready */ }
  }

  /**
   * Wire session cache file events to invalidate caches.
   */
  private initSessionCacheEvents(): void {
    try {
      const { getSessionCache } = require('./session-cache');
      const cache = getSessionCache();

      // Invalidate tasks session-info cache when session files are added/deleted
      // (a new session file could resolve a previously-null lookup)
      cache.onFileEvent((event: string) => {
        if (event === 'add' || event === 'unlink') {
          try {
            const { getTasksService } = require('./tasks-service');
            // Only clear session info lookups; don't flush the full task list cache
            // since task file changes have their own watcher
            getTasksService().invalidateSessionInfoCache();
          } catch { /* ignore */ }
        }
      });

      console.log('Session cache events wired');
    } catch (err) {
      console.warn('TierRestServer: Failed to initialize session cache events:', err);
    }
  }

  private initClaudeTasksWatcher(): void {
    const tasksDir = path.join(homedir(), '.claude', 'tasks');

    if (!fs.existsSync(tasksDir)) {
      fs.mkdirSync(tasksDir, { recursive: true });
    }

    this.claudeTasksWatcher = chokidar.watch(tasksDir, {
      persistent: true,
      ignoreInitial: true,
      depth: 2,
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 50,
      },
    });

    this.claudeTasksWatcher
      .on('add', (filePath: string) => this.handleClaudeTaskFileChange('add', filePath))
      .on('change', (filePath: string) => this.handleClaudeTaskFileChange('change', filePath))
      .on('unlink', (filePath: string) => this.handleClaudeTaskFileChange('unlink', filePath))
      .on('addDir', (dirPath: string) => this.handleClaudeTaskDirChange('addDir', dirPath))
      .on('unlinkDir', (dirPath: string) => this.handleClaudeTaskDirChange('unlinkDir', dirPath))
      .on('error', (error: unknown) => console.error('Claude Tasks watcher error:', error));

    console.log(`Claude Tasks watcher initialized for ${tasksDir}`);
  }

  private handleClaudeTaskFileChange(event: 'add' | 'change' | 'unlink', filePath: string): void {
    if (!filePath.endsWith('.json')) return;

    // Invalidate tasks service cache on any task file change
    try {
      const { getTasksService } = require('./tasks-service');
      getTasksService().invalidateCache();
    } catch { /* ignore */ }

    const tasksDir = path.join(homedir(), '.claude', 'tasks');
    const relativePath = path.relative(tasksDir, filePath);
    const parts = relativePath.split(path.sep);

    if (parts.length !== 2) return;

    const listId = parts[0];
    const taskId = parts[1].replace('.json', '');

    let task: any = null;
    if (event !== 'unlink') {
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        task = JSON.parse(content);
      } catch {
        // Ignore parse errors
      }
    }

    const eventType = event === 'add' ? 'task_created' : event === 'change' ? 'task_updated' : 'task_deleted';

    this.broadcastClaudeTasksEvent({
      type: eventType,
      listId,
      taskId,
      task,
      timestamp: new Date().toISOString(),
    });
  }

  private handleClaudeTaskDirChange(event: 'addDir' | 'unlinkDir', dirPath: string): void {
    // Invalidate tasks service cache on list add/remove
    try {
      const { getTasksService } = require('./tasks-service');
      getTasksService().invalidateCache();
    } catch { /* ignore */ }

    const tasksDir = path.join(homedir(), '.claude', 'tasks');
    const relativePath = path.relative(tasksDir, dirPath);

    if (!relativePath || relativePath.includes(path.sep)) return;

    const listId = relativePath;
    const eventType = event === 'addDir' ? 'list_created' : 'list_deleted';

    this.broadcastClaudeTasksEvent({
      type: eventType,
      listId,
      timestamp: new Date().toISOString(),
    });
  }

  private broadcastClaudeTasksEvent(event: {
    type: 'task_created' | 'task_updated' | 'task_deleted' | 'list_created' | 'list_deleted' | 'connected';
    listId?: string;
    taskId?: string;
    task?: any;
    timestamp: string;
  }): void {
    const data = JSON.stringify(event);

    for (const client of this.claudeTasksSSEClients) {
      try {
        client.write(`event: ${event.type}\n`);
        client.write(`data: ${data}\n\n`);
      } catch {
        this.claudeTasksSSEClients.delete(client);
      }
    }
  }

  private handleClaudeTasksSSE(req: http.IncomingMessage, res: http.ServerResponse): void {
    // No CORS header here: routeRequest already staged the allow-listed ones
    // (corsHeadersFor). A header given to writeHead REPLACES a staged one, so an
    // `Access-Control-Allow-Origin: *` here overrode the allow-list for any Origin.
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    const connectedEvent = JSON.stringify({
      type: 'connected',
      timestamp: new Date().toISOString(),
    });
    res.write(`event: connected\ndata: ${connectedEvent}\n\n`);

    this.claudeTasksSSEClients.add(res);

    req.on('close', () => {
      this.claudeTasksSSEClients.delete(res);
    });

    const pingInterval = setInterval(() => {
      try {
        res.write(`:ping\n\n`);
      } catch {
        clearInterval(pingInterval);
        this.claudeTasksSSEClients.delete(res);
      }
    }, 30000);

    req.on('close', () => {
      clearInterval(pingInterval);
    });
  }

  /**
   * Start the server
   */
  start(): Promise<void> {
    const profiler = getStartupProfiler();
    profiler.start('httpListen', 'HTTP Listen');
    startApiTokenRotation();
    // Start measuring event-loop lag before the server accepts traffic, so the
    // numbers on /health cover the whole serving lifetime.
    getEventLoopMonitor().start();

    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.dispatchRequest(req, res));

      // Handle upgrades: ttyd WebSocket proxy, or the lm-tcp file-transfer path
      // (direct-TCP-for-LAN rides the Core port via an HTTP Upgrade — no
      // dedicated listener port to open). Shared with the HTTPS terminator.
      this.server.on('upgrade', (req, socket, head) => this.routeUpgrade(req, socket, head));

      this.server.on('error', reject);

      this.server.listen(this.options.port, this.options.host, () => {
        profiler.end('httpListen');
        console.log(`lm-assist API server listening on http://${this.options.host}:${this.options.port}`);
        try { require('./monitor/build-history').recordBuild(); } catch (e) { console.error('[Server] build-history record failed:', (e as any)?.message); }
        // Install the first-party plugins that ship in this package. Idempotent and
        // cheap (a few file hashes) once each payload is in place, so it can run on
        // every boot — which is the point: a payload that rides the build cannot go
        // stale the way one that rides a human `cp` does. Never fatal.
        this.seedBundledPlugins();
        // Opt-in HTTPS terminator (voice/secure-context transport). Never blocks or
        // fails plain-HTTP startup.
        this.maybeStartHttps().catch((e) =>
          console.error('[HTTPS] terminator failed to start (plain HTTP unaffected):', (e as Error).message),
        );
        resolve();
      });
    });
  }

  /**
   * Seed + trust the bundled ext plugins (see mcp-server/plugins/bundled.ts).
   *
   * Best-effort by construction: a node whose plugin directory is unwritable, or whose
   * package shipped a broken payload, must still boot with everything else working.
   * The claude.ai connector is only re-synced when the tool surface actually CHANGED —
   * a quiet boot must not poke the live account.
   */
  private seedBundledPlugins(): void {
    try {
      const { seedBundledPlugins, formatSeedResults } = require('./mcp-server/plugins/bundled');
      const results = seedBundledPlugins();
      if (results.length === 0) return;
      for (const line of formatSeedResults(results)) console.log(`[bundled-plugins] ${line}`);

      const nowEnabled = results.filter((r: { enabled: boolean }) => r.enabled);
      if (nowEnabled.length === 0) return;
      const { syncConnectorForPluginTools } = require('./mcp-server/plugins/connector-sync');
      const { getPluginAggregator } = require('./mcp-server/plugins/aggregator');
      void (async () => {
        const tools = (await getPluginAggregator().listToolDefs()).map((t: { name: string }) => t.name);
        const r = await syncConnectorForPluginTools({ addedTools: tools });
        console.log(`[bundled-plugins] connector sync after auto-enable: ok=${r.ok} listed=${r.toolsListed}`);
      })().catch((e) => console.warn('[bundled-plugins] connector sync failed:', (e as Error).message));
    } catch (e) {
      console.warn('[bundled-plugins] seeding skipped:', (e as Error).message);
    }
  }

  /** Upgrade router shared by the plain-HTTP listener and the HTTPS terminator. */
  private routeUpgrade(req: http.IncomingMessage, socket: import('stream').Duplex, head: Buffer): void {
    if (req.url && isTtydProxyPath(req.url)) {
      // Authenticates itself (x-api-key or a path capability) — see ttyd-proxy.ts.
      handleTtydProxyUpgrade(req, socket, head, { serverApiKey: this.options.apiKey });
    } else if (isTcpUpgrade(req)) {
      handleTcpUpgrade(req, socket, head);
    } else if (isPortfwdUpgrade(req)) {
      handlePortfwdUpgrade(req, socket, head);
    } else if (isVoiceSttUpgrade(req)) {
      handleVoiceSttUpgrade(req, socket, head, this.options.apiKey);
    } else if (isClaudeVoiceUpgrade(req)) {
      handleClaudeVoiceUpgrade(req, socket, head, { apiKey: this.options.apiKey });
    } else {
      socket.destroy();
    }
  }

  /**
   * Opt-in (LM_HTTPS=1) HTTPS terminator: ONE https origin (default webPort+1 —
   * dev :3949 / prod :3849, LM_HTTPS_PORT overrides) serving the web app by proxy
   * plus this Core in-process under /_coreapi and the core WS paths, so a browser
   * on https://<LAN-IP> gets a secure context (mic) with a single cert accept.
   * Additive: plain HTTP keeps working exactly as before, enabled or not.
   */
  private async maybeStartHttps(): Promise<void> {
    const flag = (process.env.LM_HTTPS || '').toLowerCase();
    if (!['1', 'true', 'on', 'yes'].includes(flag)) return;

    // Same prod/dev detection pattern as cli.ts (LM_ASSIST_PROD overrides).
    const isProdInstall = process.env.LM_ASSIST_PROD === 'true' || __dirname.includes('node_modules');
    // One source of truth with the CORS allow-list (auth/origin-policy.ts).
    const { webPort, httpsPort } = resolveWebPorts();
    const dataDir = process.env.LM_ASSIST_DATA_DIR || path.join(homedir(), '.lm-assist');
    const tlsDir = path.join(dataDir, isProdInstall ? 'tls' : 'tls-dev');

    const tls = ensureTlsCert({ dir: tlsDir, log: (m) => console.log(m) });
    if (tls.regenerated) console.log(`[TLS] wrote ${tls.certPath} (accept it once per device/browser)`);

    this.httpsServer = await startHttpsTerminator({
      port: httpsPort,
      host: this.options.host || '0.0.0.0',
      key: tls.key,
      cert: tls.cert,
      webPort,
      coreRequest: (req, res) => this.dispatchRequest(req, res),
      coreUpgrade: (req, socket, head) => this.routeUpgrade(req, socket, head),
      log: (m) => console.log(m),
    });
    console.log(
      `lm-assist HTTPS terminator on https://${this.options.host}:${httpsPort} → web :${webPort} + core /_coreapi (LM_HTTPS)`,
    );
  }

  /**
   * Stop the server
   */
  stop(): Promise<void> {
    return new Promise((resolve) => {
      for (const [client] of this.sseClients) {
        client.end();
      }
      this.sseClients.clear();

      for (const client of this.claudeTasksSSEClients) {
        client.end();
      }
      this.claudeTasksSSEClients.clear();

      if (this.claudeTasksWatcher) {
        this.claudeTasksWatcher.close();
        this.claudeTasksWatcher = null;
      }

      try {
        const { getGeminiAntigravitySyncDaemon } = require('./utils/gemini-antigravity-sync');
        getGeminiAntigravitySyncDaemon().stop();
      } catch { /* ignore */ }

      try {
        const { getGeminiWebAutoStartDaemon } = require('./utils/gemini-web-autostart');
        getGeminiWebAutoStartDaemon().stop();
      } catch { /* ignore */ }

      if (this.httpsServer) {
        try { this.httpsServer.close(); } catch { /* already closed */ }
        this.httpsServer = null;
      }

      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  /**
   * Get the API instance
   */
  getApi(): TierControlApiImpl {
    return this.api;
  }

  // --------------------------------------------------------------------------
  // Request Handling
  // --------------------------------------------------------------------------

  /**
   * Listener entry (plain HTTP + the HTTPS terminator). Fire-and-forget: nothing
   * awaits a request handler, so a rejection escaping it would be an
   * unhandledRejection — which on Node ≥ 15 kills Core (MCP, hub relay, terminals)
   * with nothing to restart it. handleRequest never rejects; the .catch is the last
   * line in case the error responder itself throws.
   */
  private dispatchRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.handleRequest(req, res).catch((err) => {
      console.error('[Server] request error escaped the handler:', (err as Error)?.message || err);
      try { res.destroy(); } catch { /* already gone */ }
    });
  }

  /** Every request, answered: a thrown/rejected route path becomes a 500, never a crash. */
  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      await this.routeRequest(req, res);
    } catch (err) {
      console.error(`[Server] ${req.method} ${(req.url || '').split('?')[0].slice(0, 200)} failed:`, (err as Error)?.message || err);
      try {
        if (!res.headersSent) {
          // Generic on purpose: this can run before the auth gate.
          this.sendJson(res, 500, { success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
        } else if (!res.writableEnded) {
          res.destroy();
        }
      } catch {
        try { res.destroy(); } catch { /* already gone */ }
      }
    }
  }

  private async routeRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // CORS: reflect the Origin only for this machine's own web origins (plus any origin
    // on the scoped-token routes) — never `*`. Requests without an Origin (CLI, MCP,
    // hooks, fabric, hub relay) are unaffected. See auth/origin-policy.ts.
    if (this.options.cors) {
      for (const [k, v] of Object.entries(corsHeadersFor(req.method, req.url, req.headers))) res.setHeader(k, v);
    }

    // Handle preflight
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // ttyd proxy: dispatched BEFORE the api-token gate because it authenticates itself —
    // an iframe cannot send a header, so it presents a path capability instead (or the
    // relay/scripts send x-api-key). Only Core-managed ttyd ports are reachable.
    if (req.url && isTtydProxyPath(req.url)) {
      if (handleTtydProxyRequest(req, res, { serverApiKey: this.options.apiKey })) {
        return;
      }
    }

    // The browser's runtime token fetch — its own gate (real socket peer or LAN key),
    // so it too runs before the api-token gate. See auth/browser-token.ts.
    if ((req.url || '').split('?')[0] === '/auth/browser-token') {
      handleBrowserTokenRequest(req, res);
      return;
    }

    // API token authentication (rotating ring; /health open for liveness).
    // Emergency kill-switch: LM_ASSIST_API_AUTH=0
    {
      const authPath = (req.url || '').split('?')[0];
      // Optional: trust requests from this machine itself (the local desk) so a
      // local browser whose web build can't attach the token still works.
      // LAN/remote callers still need the token. Off unless LM_ASSIST_API_AUTH_EXEMPT_LOCAL=1.
      // "This machine" means the REAL socket peer with no proxy hop in between (the
      // web's /_coreapi rewrite makes every LAN caller look like loopback), a Host that
      // names this machine (DNS rebinding), and no foreign Origin (a drive-by page's
      // simple POST would otherwise ride the exemption).
      const origin = req.headers['origin'];
      const exemptLocal = process.env.LM_ASSIST_API_AUTH_EXEMPT_LOCAL === '1'
        && isDirectLocalPeer(req.socket.remoteAddress, req.headers)
        && isOwnHost(req.headers.host)
        && (!origin || isAllowedWebOrigin(origin));
      // Node-enrollment routes are tokenless from STRICT loopback only AND only when
      // there is no browser Origin (blocks drive-by CSRF) and no proxy/relay hop; the
      // keypack is the credential. LAN/remote/browser callers still need the token.
      // See enroll-exempt.ts.
      const enrollExempt = isEnrollExempt(req.method, authPath, req.socket.remoteAddress, origin, req.headers);
      // The WhatsApp Cloud API webhook is called by Meta's servers, which
      // cannot present the lm-assist token. It carries its own auth: a verify
      // token on the GET handshake and an HMAC-SHA256 body signature on POST
      // (see core/src/whatsapp/webhook.ts), enforced inside the route handler.
      const whatsappWebhookExempt = authPath === '/whatsapp/webhook';
      if (apiAuthEnabled() && authPath !== '/health' && !exemptLocal && !enrollExempt && !whatsappWebhookExempt) {
        // Header only — query-string credentials are never accepted on the
        // HTTP gate (the voice WS upgrades authenticate their own ?token=
        // inside routeUpgrade's handlers, not here) — see api-token.ts.
        const providedKey = resolveProvidedApiKey(req.headers['x-api-key']);
        // Full ring token first; then the narrow scoped-token fallback (browser
        // chat clients — only the scope's route allow-list, see auth/scoped-token.ts).
        const okAuth = isValidToken(providedKey) || (this.options.apiKey && providedKey === this.options.apiKey)
          || validateScopedRequest(providedKey, req.method || 'GET', authPath);
        if (!okAuth) {
          this.sendJson(res, 401, { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or missing API token' } });
          return;
        }
      }
    }

    // Handle SSE endpoint
    if (req.method === 'GET' && req.url?.startsWith('/stream')) {
      this.handleSSE(req, res);
      return;
    }

    // Handle Claude Tasks SSE endpoint
    if (req.method === 'GET' && req.url === '/tasks/events') {
      this.handleClaudeTasksSSE(req, res);
      return;
    }

    // Cowork live SSE — proxy Anthropic's /v1/code/sessions/{cse}/events/stream (OAuth) to the browser.
    // Special-cased (not a normal route) because SSE needs the raw socket, not the buffered ApiResponse.
    {
      const m = req.method === 'GET' && req.url?.match(/^\/cowork\/tasks\/(cse_[^/?]+)\/stream/);
      if (m) {
        void this.handleCoworkStream(req, res, m[1]);
        return;
      }
    }

    // MCP Protocol endpoint (POST/GET/DELETE /mcp).
    // StreamableHTTPServerTransport needs raw req/res to drive both
    // single-response and SSE flows. Match exact `/mcp` (with optional
    // query string) so `/mcp/search` etc. continue through normal dispatch.
    {
      const url = (req.url || '').split('?')[0];
      if (url === '/mcp' && (req.method === 'POST' || req.method === 'GET' || req.method === 'DELETE')) {
        const { handleMcpRequest } = await import('./routes/core/mcp.routes');
        await handleMcpRequest(req, res);
        return;
      }
    }

    // Streaming claude.ai completion (embedded chat clients) — SSE needs the
    // raw socket, so it's special-cased like /mcp and the cowork stream. Auth
    // already ran above (full token or a 'claude-ai-chat' scoped token).
    {
      const url = (req.url || '').split('?')[0];
      const m = req.method === 'POST' && url.match(/^\/claude-ai\/conversations\/(?<uuid>[0-9a-fA-F-]{36})\/completion\/stream$/);
      if (m) {
        const { handleCompletionStream } = await import('./routes/core/claude-ai.routes');
        await handleCompletionStream(req, res, m.groups!.uuid);
        return;
      }
      if (req.method === 'POST' && url === '/gemini-web/browser/send/stream') {
        const { handleGeminiSendStream } = await import('./routes/core/gemini-web.routes');
        await handleGeminiSendStream(req, res);
        return;
      }
    }

    // Parse request
    const parsed = await this.parseRequest(req);
    if (!parsed) {
      this.sendJson(res, 400, { success: false, error: { code: 'BAD_REQUEST', message: 'Malformed request target' } });
      return;
    }

    // Find matching route
    for (const route of this.modularRoutes) {
      if (route.method !== parsed.method) continue;

      const match = parsed.path.match(route.pattern);
      if (!match) continue;

      parsed.params = match.groups || {};

      try {
        const result = await route.handler(parsed, this.api);
        // A route/error envelope may carry an explicit `httpStatus` (set by
        // handlers that need a status other than the flat 200/400 default —
        // e.g. 502 upstream failures, 401 auth, 404 not-found). Honor it when
        // present; otherwise fall back to the historical success?200:400.
        const status: number = typeof result.httpStatus === 'number'
          ? result.httpStatus
          : (result.success ? 200 : 400);

        if (result.redirect && typeof result.redirect === 'string') {
          res.writeHead(302, { Location: result.redirect });
          res.end();
        } else if (result.binary && result.data instanceof Buffer) {
          const headers: Record<string, string> = {
            'Content-Type': 'application/octet-stream',
            ...result.headers,
          };
          res.writeHead(status, headers);
          res.end(result.data);
        } else if (result._isFile && result._filePath) {
          const filePath = result._filePath as string;
          const contentType = (result._contentType as string) || 'application/octet-stream';
          try {
            const fileContent = fs.readFileSync(filePath);
            res.writeHead(200, {
              'Content-Type': contentType,
              'Content-Length': fileContent.length,
              'Cache-Control': 'public, max-age=86400',
            });
            res.end(fileContent);
          } catch (err) {
            this.sendJson(res, 404, {
              success: false,
              error: { code: 'FILE_NOT_FOUND', message: `File not found: ${filePath}` },
            });
          }
        } else if (result.raw && typeof result.data === 'string') {
          const headers: Record<string, string> = {
            'Content-Type': 'text/plain',
            ...result.headers,
          };
          res.writeHead(status, headers);
          res.end(result.data);
        } else {
          this.sendJson(res, status, result);
        }
      } catch (err) {
        this.sendJson(res, 500, {
          success: false,
          error: { code: 'INTERNAL_ERROR', message: String(err) },
        });
      }
      return;
    }

    // 404
    this.sendJson(res, 404, {
      success: false,
      error: { code: 'NOT_FOUND', message: `Route not found: ${parsed.method} ${parsed.path}` },
    });
  }

  /** null ⇒ the request target does not parse (answer 400). */
  private async parseRequest(req: http.IncomingMessage): Promise<ParsedRequest | null> {
    const url = parseRequestTarget(req.url);
    if (!url) return null;
    const { body, rawBody } = await this.parseBody(req);

    return {
      method: req.method || 'GET',
      path: url.pathname,
      params: {},
      query: Object.fromEntries(url.searchParams),
      body,
      rawBody,
      headers: req.headers,
      clientIp: req.socket?.remoteAddress || undefined,
    };
  }

  private parseBody(req: http.IncomingMessage): Promise<{ body: any; rawBody: string }> {
    return new Promise((resolve) => {
      // GET has no body. DELETE *can* have one per RFC 7231 §4.3.5 and is
      // commonly used (e.g. cookie/storage filters); parse it like POST/PUT.
      if (req.method === 'GET') {
        resolve({ body: {}, rawBody: '' });
        return;
      }

      // Accumulate BUFFERS and decode once at the end (the mcp.routes readJsonBody
      // pattern). `body += chunk` decoded every chunk on its own, so a multi-byte
      // UTF-8 character split across two chunks became U+FFFD — any large CJK/emoji
      // body, or a bundle upload's JSON wrapper, arrived corrupted.
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', () => {
        const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        // Keep the raw bytes alongside the parsed value: HMAC webhook
        // verification (WhatsApp) signs the exact body, which a re-stringify
        // of the parsed object would not reproduce.
        try {
          resolve({ body: body ? JSON.parse(body) : {}, rawBody: body });
        } catch {
          resolve({ body: {}, rawBody: body });
        }
      });
    });
  }

  private sendJson(res: http.ServerResponse, status: number, data: any): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data, null, 2));
  }

  // --------------------------------------------------------------------------
  // Server-Sent Events (SSE)
  // --------------------------------------------------------------------------

  private handleSSE(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = parseRequestTarget(req.url);
    if (!url) {
      this.sendJson(res, 400, { success: false, error: { code: 'BAD_REQUEST', message: 'Malformed request target' } });
      return;
    }
    const executionId = url.searchParams.get('executionId') || undefined;
    const lastEventIdStr = url.searchParams.get('lastEventId');
    const lastEventId = lastEventIdStr ? parseInt(lastEventIdStr, 10) : undefined;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    res.write(`event: connected\ndata: {"message":"Connected to event stream"}\n\n`);

    this.sseClients.set(res, { executionId, lastEventId });

    req.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  /**
   * Cowork live-stream proxy — GET /cowork/tasks/:cse/stream.
   *
   * Opens Anthropic's `/v1/code/sessions/{cse}/events/stream` (OAuth,
   * ccr-byoc beta) and pipes the raw SSE bytes straight to the browser.
   * Special-cased outside the modular route table because a route handler
   * returns a buffered `ApiResponse` — incompatible with a live stream.
   */
  private async handleCoworkStream(req: http.IncomingMessage, res: http.ServerResponse, cse: string): Promise<void> {
    try {
      const { ensureFreshAccessToken, getOrganizationUuid } = await import('./utils/claude-oauth');
      const { creds } = await ensureFreshAccessToken();
      const token = creds.accessToken;
      const org = await getOrganizationUuid();
      const lastId = req.headers['last-event-id'];
      const url = `https://api.anthropic.com/v1/code/sessions/${cse}/events/stream`;
      const upstream = await fetch(url, { headers: {
        'authorization': `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'ccr-byoc-2025-07-29',
        'anthropic-client-feature': 'ccr',
        'x-organization-uuid': org,
        'accept': 'text/event-stream',
        ...(lastId ? { 'last-event-id': String(lastId) } : {}),
      } });
      if (!upstream.ok || !upstream.body) { res.writeHead(upstream.status || 502).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
      const reader = upstream.body.getReader();
      req.on('close', () => reader.cancel().catch(() => {}));
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (e) {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end();
    }
  }

  private broadcastEvent(event: TierEvent): void {
    const data = JSON.stringify(event);

    for (const [client, filter] of this.sseClients) {
      if (filter.executionId) {
        if ('executionId' in event && event.executionId !== filter.executionId) {
          continue;
        }
      }

      client.write(`event: ${event.type}\ndata: ${data}\n\n`);
    }
  }
}

// ============================================================================
// Factory Functions
// ============================================================================

export function createRestServer(options: ServerOptions): TierRestServer {
  return new TierRestServer(options);
}

/**
 * Quick start server with defaults
 */
export async function startServer(projectPath: string, port = (__dirname.includes('node_modules') ? 3100 : 3200), host?: string): Promise<TierRestServer> {
  const server = new TierRestServer({ projectPath, port, host });
  await server.start();
  return server;
}
