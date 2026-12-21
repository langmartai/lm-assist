/**
 * Fleet-aware MCP routing & health diagnostics.
 *
 * The hub routes untargeted `/mcp` requests (`initialize`, `tools/list`, and
 * `tools/call` without an explicit `node` arg) to whichever worker connected
 * MOST RECENTLY. In a multi-node / mixed-OS / mixed-version fleet that causes:
 *
 *   1. Profile skew: `/mcp?profile=gemini` hits an older node that doesn't know
 *      `gemini`, silently falling back to `admin` (wrong tool list & banner).
 *   2. Tool skew: a built-in tool added on one node returns `Unknown tool` when
 *      an older peer happens to answer.
 *   3. OS mismatch: untargeted `fs_list("C:\\...")` hits a Linux node and fails
 *      with `ENOENT` (or worse, mutating calls target the wrong host).
 *   4. Blind drift: no single endpoint shows version/profile/tool skew across
 *      all clusters and highlights which node is currently the hub's likely
 *      untargeted default.
 *
 * This module makes Core resilient WITHOUT requiring hub changes, mirroring the
 * proven one-hop pattern of `plugins/fleet-plugins.ts`:
 *   - Loop guard via BOTH `x-lm-mcp-hop: 1` header AND `?_hop=1` query param
 *     (so loops stay impossible even if a proxy strips custom headers).
 *   - Profile/tool peer probes are TTL-cached (45s positive / 20s negative),
 *     timeboxed (5s), and fail-open.
 *   - Read-only path-mismatch calls auto-forward ONLY when exactly one online
 *     peer matches the inferred OS; ambiguous or mutating calls fail fast with
 *     an actionable message naming the matching node(s).
 */
import type { IncomingMessage } from 'http';
import { getHubConfig } from '../hub-client/hub-config';
import { hubFetch, proxyGet, proxyRawPost, type ProxyRawResponse } from '../hub-client/hub-proxy';
import { canonicalProfileName, PROFILE_DEFINITIONS, type EffectiveProfile } from './registry/profiles';

export const MCP_HOP_HEADER = 'x-lm-mcp-hop';
export const MCP_HOP_QUERY = '_hop';

const MACHINE_CACHE_TTL_MS = 15_000;
const CAPABILITY_CACHE_TTL_MS = 45_000;
const NEGATIVE_CACHE_TTL_MS = 20_000;
const PROBE_TIMEOUT_MS = 5_000;
const FORWARD_TIMEOUT_MS = 30_000;

export const READ_ONLY_PATH_TOOLS = new Set([
  'fs_list',
  'fs_read',
  'fs_stat',
  'fs_grep',
  'git_query',
]);

export const MUTATING_PATH_TOOLS = new Set([
  'fs_write',
  'fs_edit',
  'shell_exec',
  'git_mutate',
]);

export type InferredOs = 'win32' | 'posix';

export interface OnlineMachine {
  gatewayId: string;
  hostname: string;
  platform: string;
  connectedAt: string | null;
  lastHeartbeat: string | null;
}

export interface FleetPeerCapabilities {
  gatewayId: string;
  hostname: string;
  platform: string;
  profiles: string[];
  nodeDefaultProfile: string | null;
  toolNames: string[] | null;
  version: string | null;
  cluster: string | null;
  probeError: string | null;
}

export interface FleetNodeHealth {
  gatewayId: string;
  hostname: string;
  platform: string;
  connectedAt: string | null;
  lastHeartbeat: string | null;
  isSelf: boolean;
  isDefaultLikely: boolean;
  cluster: string | null;
  version: string | null;
  nodeDefaultProfile: string | null;
  profiles: string[];
  toolCount: number | null;
  probeError: string | null;
}

export interface FleetMcpHealthReport {
  checkedAt: string;
  selfGatewayId: string | null;
  likelyDefaultGatewayId: string | null;
  likelyDefaultHostname: string | null;
  onlineCount: number;
  nodes: FleetNodeHealth[];
  skew: string[];
}

export interface FleetMcpRouterDeps {
  hubConfigured(): boolean;
  selfGatewayId(): string | null;
  selfPlatform(): string;
  selfHostname(): string;
  selfVersion(): string | null;
  selfCluster(): string | null;
  selfProfiles(): string[];
  selfDefaultProfile(): string;
  selfToolNames(): string[];
  listOnlineMachines(): Promise<OnlineMachine[]>;
  fetchPeerProfile(gatewayId: string): Promise<unknown>;
  fetchPeerTools(gatewayId: string): Promise<unknown>;
  fetchPeerBuild(gatewayId: string): Promise<unknown>;
  forwardPost(gatewayId: string, urlPath: string, body: unknown): Promise<ProxyRawResponse>;
  now(): number;
}

export type ForwardDecision =
  | { action: 'local' }
  | { action: 'proxy'; targetGatewayId: string; targetHostname: string; reason: string; response: ProxyRawResponse }
  | { action: 'local-error'; message: string };

function timebox<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      const t = setTimeout(() => rej(new Error('peer probe timeout')), ms);
      t.unref?.();
    }),
  ]);
}

function defaultDeps(): FleetMcpRouterDeps {
  return {
    hubConfigured: () => {
      try {
        const cfg = getHubConfig();
        return Boolean(cfg.hubUrl && cfg.apiKey);
      } catch {
        return false;
      }
    },
    selfGatewayId: () => {
      try {
        // Lazy require avoids hub-client import cycles at load time.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { getHubClient } = require('../hub-client') as { getHubClient(): { getGatewayId(): string | null } };
        return getHubClient().getGatewayId();
      } catch {
        return null;
      }
    },
    selfPlatform: () => process.platform,
    selfHostname: () => {
      try {
        return getHubConfig().hostname || require('os').hostname();
      } catch {
        return require('os').hostname();
      }
    },
    selfVersion: () => {
      try {
        // From core/{src,dist}/mcp-server -> root package.json (e.g. "0.2.6").
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pkg = require('../../../package.json') as { version?: string };
        return pkg.version || null;
      } catch {
        return null;
      }
    },
    selfCluster: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { getMyCluster } = require('../cluster/cluster-config') as { getMyCluster(): string };
        return getMyCluster();
      } catch {
        return null;
      }
    },
    selfProfiles: () => Object.keys(PROFILE_DEFINITIONS),
    selfDefaultProfile: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { activeProfileName } = require('./registry/profiles') as { activeProfileName(): string };
        return activeProfileName();
      } catch {
        return 'admin';
      }
    },
    selfToolNames: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { getToolCatalog } = require('./registry/catalog') as { getToolCatalog(): Map<string, unknown> };
        return [...getToolCatalog().keys()];
      } catch {
        return [];
      }
    },
    listOnlineMachines: async () => {
      const json = (await timebox(hubFetch('/api/tier-agent/machines'), PROBE_TIMEOUT_MS)) as Record<string, unknown>;
      const rawList = Array.isArray(json)
        ? json
        : Array.isArray(json?.machines)
          ? json.machines
          : Array.isArray(json?.data)
            ? json.data
            : [];
      return rawList
        .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
        .filter((m) => String(m.status || '').toLowerCase() === 'online')
        .map((m) => ({
          gatewayId: String(m.gatewayId || m.machineId || m.id || ''),
          hostname: String(m.hostname || m.machineHostname || ''),
          platform: normalizePlatform(String(m.platform || m.machineOS || m.os || '')),
          connectedAt: typeof m.connectedAt === 'string' ? m.connectedAt : null,
          lastHeartbeat: typeof m.lastHeartbeat === 'string' ? m.lastHeartbeat : null,
        }))
        .filter((m) => m.gatewayId.length > 0);
    },
    fetchPeerProfile: (gw) => timebox(proxyGet(gw, '/mcp-tools/profile'), PROBE_TIMEOUT_MS),
    fetchPeerTools: (gw) => timebox(proxyGet(gw, '/mcp-tools'), PROBE_TIMEOUT_MS),
    fetchPeerBuild: (gw) => timebox(proxyGet(gw, '/node/build'), PROBE_TIMEOUT_MS),
    forwardPost: (gw, urlPath, body) =>
      proxyRawPost(gw, urlPath, body, {
        extraHeaders: { [MCP_HOP_HEADER]: '1' },
        timeoutMs: FORWARD_TIMEOUT_MS,
      }),
    now: () => Date.now(),
  };
}

let _deps: FleetMcpRouterDeps | null = null;
let _machinesCache: { ts: number; machines: OnlineMachine[]; negative: boolean } | null = null;
let _profilesCache: { ts: number; byGateway: Map<string, string[]>; negative: boolean } | null = null;
let _toolsCache: { ts: number; byGateway: Map<string, Set<string>>; negative: boolean } | null = null;

/** Test seam: inject deps and reset all caches. */
export function _configureFleetMcpRouter(deps: FleetMcpRouterDeps | null): void {
  _deps = deps;
  _machinesCache = null;
  _profilesCache = null;
  _toolsCache = null;
}

function deps(): FleetMcpRouterDeps {
  return _deps || defaultDeps();
}

function normalizePlatform(raw: string): string {
  const s = raw.toLowerCase();
  if (s.includes('win')) return 'win32';
  if (s.includes('darwin') || s.includes('mac')) return 'darwin';
  if (s.includes('linux')) return 'linux';
  return s || 'unknown';
}

/** True when this request already hopped once from another node (header OR query). */
export function isHoppedMcpRequest(req: Pick<IncomingMessage, 'headers' | 'url'>): boolean {
  const hdr = req.headers?.[MCP_HOP_HEADER];
  if (hdr === '1' || (Array.isArray(hdr) && hdr.includes('1'))) return true;
  if (!req.url) return false;
  const qIdx = req.url.indexOf('?');
  if (qIdx < 0) return false;
  try {
    return new URLSearchParams(req.url.slice(qIdx + 1)).get(MCP_HOP_QUERY) === '1';
  } catch {
    return false;
  }
}

/** Infer target OS from absolute path/cwd arguments. Returns null when relative or ambiguous. */
export function inferPathOs(args: Record<string, unknown> | undefined | null): InferredOs | null {
  if (!args || typeof args !== 'object') return null;
  const keys = ['path', 'cwd', 'root', 'file'];
  const seen = new Set<InferredOs>();
  for (const key of keys) {
    const v = args[key];
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (!s) continue;
    if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]+\\/.test(s)) {
      seen.add('win32');
    } else if (/^\/(home|Users|etc|var|usr|opt|tmp|root|mnt|srv)(\/|$)/.test(s)) {
      seen.add('posix');
    }
  }
  if (seen.size !== 1) return null;
  return [...seen][0];
}

export function osMatchesPlatform(target: InferredOs, platform: string): boolean {
  const norm = normalizePlatform(platform);
  return target === 'win32' ? norm === 'win32' : norm === 'linux' || norm === 'darwin';
}

function unwrapEnvelope(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if ('data' in obj && obj.data && typeof obj.data === 'object') {
    return obj.data as Record<string, unknown>;
  }
  return obj;
}

export function extractProfileNames(raw: unknown): string[] {
  const data = unwrapEnvelope(raw);
  const profiles = data?.profiles;
  if (Array.isArray(profiles)) {
    return profiles
      .map((p) => (p && typeof p === 'object' ? (p as Record<string, unknown>).name : null))
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
  }
  if (profiles && typeof profiles === 'object') {
    return Object.keys(profiles as Record<string, unknown>);
  }
  return [];
}

function extractNodeDefaultProfile(raw: unknown): string | null {
  const data = unwrapEnvelope(raw);
  if (typeof data?.nodeDefault === 'string') return data.nodeDefault;
  if (typeof data?.active === 'string') return data.active;
  return null;
}

function extractAdminToolCount(raw: unknown): number | null {
  const data = unwrapEnvelope(raw);
  const profiles = data?.profiles;
  if (!Array.isArray(profiles)) return null;
  const admin = profiles.find(
    (p) => p && typeof p === 'object' && (p as Record<string, unknown>).name === 'admin',
  ) as Record<string, unknown> | undefined;
  return typeof admin?.tools === 'number' ? admin.tools : null;
}

export function extractToolNames(raw: unknown): string[] {
  const data = unwrapEnvelope(raw);
  const tools = data?.tools;
  if (!Array.isArray(tools)) return [];
  return tools
    .map((t) => (t && typeof t === 'object' ? (t as Record<string, unknown>).name : null))
    .filter((n): n is string => typeof n === 'string' && n.length > 0);
}

function extractBuildVersion(raw: unknown): string | null {
  const data = unwrapEnvelope(raw);
  if (typeof data?.current === 'string') return data.current;
  if (typeof data?.version === 'string') return data.version;
  return null;
}

function extractClusterFromBuild(raw: unknown): string | null {
  const data = unwrapEnvelope(raw);
  return typeof data?.cluster === 'string' ? data.cluster : null;
}

function appendHopParam(urlPath: string): string {
  return urlPath.includes('?') ? `${urlPath}&${MCP_HOP_QUERY}=1` : `${urlPath}?${MCP_HOP_QUERY}=1`;
}

function peerLabel(m: OnlineMachine): string {
  return m.hostname ? `${m.hostname} (${m.gatewayId})` : m.gatewayId;
}

async function cachedOnlineMachines(d: FleetMcpRouterDeps): Promise<OnlineMachine[]> {
  const c = _machinesCache;
  if (c && d.now() - c.ts < (c.negative ? NEGATIVE_CACHE_TTL_MS : MACHINE_CACHE_TTL_MS)) {
    return c.machines;
  }
  try {
    const machines = await d.listOnlineMachines();
    _machinesCache = { ts: d.now(), machines, negative: false };
    return machines;
  } catch {
    _machinesCache = { ts: d.now(), machines: [], negative: true };
    return [];
  }
}

async function cachedPeerProfiles(d: FleetMcpRouterDeps, peers: OnlineMachine[]): Promise<Map<string, string[]>> {
  const c = _profilesCache;
  if (c && d.now() - c.ts < (c.negative ? NEGATIVE_CACHE_TTL_MS : CAPABILITY_CACHE_TTL_MS)) {
    return c.byGateway;
  }
  const byGateway = new Map<string, string[]>();
  let anyReached = false;
  await Promise.all(
    peers.map(async (peer) => {
      try {
        const names = extractProfileNames(await d.fetchPeerProfile(peer.gatewayId));
        byGateway.set(peer.gatewayId, names);
        anyReached = true;
      } catch {
        /* peer unreachable — fail open */
      }
    }),
  );
  _profilesCache = { ts: d.now(), byGateway, negative: peers.length > 0 && !anyReached };
  return byGateway;
}

async function cachedPeerTools(d: FleetMcpRouterDeps, peers: OnlineMachine[]): Promise<Map<string, Set<string>>> {
  const c = _toolsCache;
  if (c && d.now() - c.ts < (c.negative ? NEGATIVE_CACHE_TTL_MS : CAPABILITY_CACHE_TTL_MS)) {
    return c.byGateway;
  }
  const byGateway = new Map<string, Set<string>>();
  let anyReached = false;
  await Promise.all(
    peers.map(async (peer) => {
      try {
        const names = extractToolNames(await d.fetchPeerTools(peer.gatewayId));
        byGateway.set(peer.gatewayId, new Set(names));
        anyReached = true;
      } catch {
        /* peer unreachable — fail open */
      }
    }),
  );
  _toolsCache = { ts: d.now(), byGateway, negative: peers.length > 0 && !anyReached };
  return byGateway;
}

/**
 * Pure skew detector over probed online nodes. Surfaces the exact failure modes
 * seen in mixed-OS / mixed-version fleets so operators catch drift immediately.
 */
export function buildFleetMcpHealthReport(
  nodes: FleetNodeHealth[],
  selfGatewayId: string | null,
  checkedAt = new Date().toISOString(),
): FleetMcpHealthReport {
  const sorted = [...nodes].sort((a, b) => {
    const ta = a.connectedAt ? Date.parse(a.connectedAt) : 0;
    const tb = b.connectedAt ? Date.parse(b.connectedAt) : 0;
    return tb - ta;
  });
  const likelyDefault = sorted[0] || null;
  const annotated = sorted.map((n) => ({
    ...n,
    isDefaultLikely: !!likelyDefault && n.gatewayId === likelyDefault.gatewayId,
  }));

  const skew: string[] = [];
  const probed = annotated.filter((n) => !n.probeError);

  const versions = new Set(probed.map((n) => n.version).filter((v): v is string => !!v));
  if (versions.size > 1) {
    skew.push(`version_mismatch: online nodes report different builds (${[...versions].sort().join(', ')})`);
  }

  const counts = new Set(probed.map((n) => n.toolCount).filter((c): c is number => typeof c === 'number'));
  if (counts.size > 1) {
    const detail = probed
      .filter((n) => typeof n.toolCount === 'number')
      .map((n) => `${n.hostname || n.gatewayId}=${n.toolCount}`)
      .join(', ');
    skew.push(`tool_count_mismatch: ${detail}`);
  }

  const allProfiles = new Set<string>();
  for (const n of probed) {
    for (const p of n.profiles) allProfiles.add(p);
  }
  for (const p of allProfiles) {
    const missing = probed.filter((n) => n.profiles.length > 0 && !n.profiles.includes(p));
    if (missing.length > 0) {
      skew.push(
        `profile_missing:${p}: absent on ${missing.map((n) => n.hostname || n.gatewayId).join(', ')}`,
      );
    }
  }

  const platforms = new Set(annotated.map((n) => normalizePlatform(n.platform)).filter((p) => p !== 'unknown'));
  if (platforms.size > 1 && likelyDefault) {
    skew.push(
      `mixed_os_default: untargeted MCP calls currently route to ${likelyDefault.hostname || likelyDefault.gatewayId} (${normalizePlatform(likelyDefault.platform)}); pass node="<hostname>" for other OS nodes`,
    );
  }

  const failed = annotated.filter((n) => !!n.probeError);
  if (failed.length > 0) {
    skew.push(
      `probe_failed: ${failed.map((n) => `${n.hostname || n.gatewayId} (${n.probeError})`).join(', ')}`,
    );
  }

  return {
    checkedAt,
    selfGatewayId,
    likelyDefaultGatewayId: likelyDefault?.gatewayId ?? null,
    likelyDefaultHostname: likelyDefault?.hostname ?? null,
    onlineCount: annotated.length,
    nodes: annotated,
    skew,
  };
}

/** Probe every online node in the fleet (across all clusters) and flag skew. */
export async function getFleetMcpHealth(): Promise<FleetMcpHealthReport> {
  const d = deps();
  const selfId = d.selfGatewayId();
  let selfToolCount = d.selfToolNames().length;
  if (!_deps) {
    try {
      // Match /mcp-tools/profile's `admin.tools` count (built-ins + local ext__ plugin tools).
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { getPluginAggregator } = require('./plugins/aggregator') as {
        getPluginAggregator(): { listToolDefs(): Promise<Array<{ name: string }>> };
      };
      const extCount = (await getPluginAggregator().listToolDefs()).length;
      selfToolCount += extCount;
    } catch {
      /* fail open with built-in count */
    }
  }
  const selfEntry: FleetNodeHealth = {
    gatewayId: selfId || 'self',
    hostname: d.selfHostname(),
    platform: normalizePlatform(d.selfPlatform()),
    connectedAt: null,
    lastHeartbeat: null,
    isSelf: true,
    isDefaultLikely: false,
    cluster: d.selfCluster(),
    version: d.selfVersion(),
    nodeDefaultProfile: d.selfDefaultProfile(),
    profiles: d.selfProfiles(),
    toolCount: selfToolCount,
    probeError: null,
  };

  if (!d.hubConfigured()) {
    return buildFleetMcpHealthReport([selfEntry], selfId, new Date(d.now()).toISOString());
  }

  let machines: OnlineMachine[] = [];
  try {
    machines = await d.listOnlineMachines();
  } catch {
    return buildFleetMcpHealthReport([selfEntry], selfId, new Date(d.now()).toISOString());
  }

  const nodes = await Promise.all(
    machines.map(async (m): Promise<FleetNodeHealth> => {
      if (selfId && m.gatewayId === selfId) {
        return {
          ...selfEntry,
          connectedAt: m.connectedAt,
          lastHeartbeat: m.lastHeartbeat,
          platform: m.platform !== 'unknown' ? m.platform : selfEntry.platform,
        };
      }
      try {
        const [profRaw, buildRaw] = await Promise.all([
          d.fetchPeerProfile(m.gatewayId),
          d.fetchPeerBuild(m.gatewayId).catch(() => null),
        ]);
        // Read total count straight from /mcp-tools/profile (admin profile count)
        // instead of fetching the multi-hundred-KB /mcp-tools catalog on every check.
        let toolCount = extractAdminToolCount(profRaw);
        if (toolCount === null) {
          const toolsRaw = await d.fetchPeerTools(m.gatewayId).catch(() => null);
          toolCount = toolsRaw ? extractToolNames(toolsRaw).length : null;
        }
        return {
          gatewayId: m.gatewayId,
          hostname: m.hostname,
          platform: m.platform,
          connectedAt: m.connectedAt,
          lastHeartbeat: m.lastHeartbeat,
          isSelf: false,
          isDefaultLikely: false,
          cluster: buildRaw ? extractClusterFromBuild(buildRaw) : null,
          version: buildRaw ? extractBuildVersion(buildRaw) : null,
          nodeDefaultProfile: extractNodeDefaultProfile(profRaw),
          profiles: extractProfileNames(profRaw),
          toolCount,
          probeError: null,
        };
      } catch (e) {
        return {
          gatewayId: m.gatewayId,
          hostname: m.hostname,
          platform: m.platform,
          connectedAt: m.connectedAt,
          lastHeartbeat: m.lastHeartbeat,
          isSelf: false,
          isDefaultLikely: false,
          cluster: null,
          version: null,
          nodeDefaultProfile: null,
          profiles: [],
          toolCount: null,
          probeError: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );

  // Include self if the hub roster omitted it momentarily.
  if (selfId && !nodes.some((n) => n.gatewayId === selfId)) {
    nodes.push(selfEntry);
  }

  return buildFleetMcpHealthReport(nodes, selfId, new Date(d.now()).toISOString());
}

/**
 * Decide whether an incoming `POST /mcp` request should execute locally,
 * forward ONE hop to a more suitable online peer, or fail fast with a clear
 * cross-OS routing message.
 */
export async function maybeForwardMcpRequest(
  req: Pick<IncomingMessage, 'headers' | 'url' | 'method'>,
  body: unknown,
  effective: EffectiveProfile,
  pin: string | undefined,
): Promise<ForwardDecision> {
  if (req.method !== 'POST') return { action: 'local' };
  if (isHoppedMcpRequest(req)) return { action: 'local' };

  const d = deps();
  if (!d.hubConfigured()) return { action: 'local' };

  const selfId = d.selfGatewayId();
  const basePath = pin ? `/mcp?profile=${encodeURIComponent(pin)}` : '/mcp';
  const hopPath = appendHopParam(basePath);

  const b = body && typeof body === 'object' ? (body as { method?: unknown; params?: { name?: unknown; arguments?: unknown } }) : null;
  const isToolCall = b?.method === 'tools/call';
  const toolName = isToolCall && typeof b?.params?.name === 'string' ? b.params.name : '';
  const args = isToolCall && b?.params?.arguments && typeof b.params.arguments === 'object'
    ? (b.params.arguments as Record<string, unknown>)
    : {};
  const explicitNode = typeof args.node === 'string' && args.node.trim().length > 0;

  // 1) Profile-pin forwarding: this node doesn't recognize the requested profile
  //    pin (e.g. an older node serving `/mcp/gemini`). Forward one hop to a peer
  //    that does recognize it so initialize, tools/list, and tools/call stay exact.
  if (effective.unknownPin && pin) {
    const machines = await cachedOnlineMachines(d);
    const peers = machines.filter((m) => m.gatewayId !== selfId);
    if (peers.length > 0) {
      const profilesByGw = await cachedPeerProfiles(d, peers);
      const wantCanonical = canonicalProfileName(pin) ?? pin;
      const target = peers.find((m) => {
        const list = profilesByGw.get(m.gatewayId);
        return !!list && (list.includes(pin) || list.includes(wantCanonical));
      });
      if (target) {
        try {
          const response = await d.forwardPost(target.gatewayId, hopPath, body);
          console.log(`[mcp-router] forwarded unknownPin="${pin}" -> ${peerLabel(target)}`);
          return { action: 'proxy', targetGatewayId: target.gatewayId, targetHostname: target.hostname, reason: `profile:${pin}`, response };
        } catch {
          // Fail open to local node default.
        }
      }
    }
  }

  if (!isToolCall || !toolName) return { action: 'local' };

  // 2) Unknown built-in tool forwarding (ext__* already has fleet-plugins.ts).
  if (!toolName.startsWith('ext__')) {
    const localTools = new Set(d.selfToolNames());
    if (localTools.size > 0 && !localTools.has(toolName)) {
      const machines = await cachedOnlineMachines(d);
      const peers = machines.filter((m) => m.gatewayId !== selfId);
      if (peers.length > 0) {
        const toolsByGw = await cachedPeerTools(d, peers);
        const target = peers.find((m) => toolsByGw.get(m.gatewayId)?.has(toolName));
        if (target) {
          try {
            const response = await d.forwardPost(target.gatewayId, hopPath, body);
            console.log(`[mcp-router] forwarded unknownTool="${toolName}" -> ${peerLabel(target)}`);
            return { action: 'proxy', targetGatewayId: target.gatewayId, targetHostname: target.hostname, reason: `tool:${toolName}`, response };
          } catch {
            // Fail open to local "Unknown tool" error.
          }
        }
      }
    }
  }

  // 3) OS/path affinity for untargeted path-taking tools.
  if (!explicitNode && (READ_ONLY_PATH_TOOLS.has(toolName) || MUTATING_PATH_TOOLS.has(toolName))) {
    const targetOs = inferPathOs(args);
    if (targetOs && !osMatchesPlatform(targetOs, d.selfPlatform())) {
      const machines = await cachedOnlineMachines(d);
      const matches = machines.filter((m) => m.gatewayId !== selfId && osMatchesPlatform(targetOs, m.platform));
      const osLabel = targetOs === 'win32' ? 'Windows' : 'POSIX (Linux/macOS)';
      const selfLabel = d.selfHostname() || selfId || 'this node';

      if (MUTATING_PATH_TOOLS.has(toolName)) {
        const hint = matches.length > 0
          ? `Retry with node="${matches[0].hostname || matches[0].gatewayId}" (candidates: ${matches.map(peerLabel).join(', ')}).`
          : `No online ${osLabel} node is connected.`;
        return {
          action: 'local-error',
          message: `OS_MISMATCH: "${toolName}" received a ${osLabel} path without an explicit \`node\` argument, but this untargeted call landed on ${selfLabel} (${normalizePlatform(d.selfPlatform())}). Refusing cross-OS write/exec. ${hint}`,
        };
      }

      if (matches.length === 1) {
        const target = matches[0];
        try {
          const response = await d.forwardPost(target.gatewayId, hopPath, body);
          console.log(`[mcp-router] auto-forwarded ${toolName} (${targetOs} path) -> ${peerLabel(target)}`);
          return { action: 'proxy', targetGatewayId: target.gatewayId, targetHostname: target.hostname, reason: `os:${targetOs}`, response };
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          return {
            action: 'local-error',
            message: `OS_MISMATCH: "${toolName}" received a ${osLabel} path on ${selfLabel}, and forwarding to ${peerLabel(target)} failed: ${msg}`,
          };
        }
      }

      if (matches.length > 1) {
        return {
          action: 'local-error',
          message: `OS_MISMATCH: "${toolName}" received a ${osLabel} path without \`node\` on ${selfLabel}, and multiple ${osLabel} nodes are online: ${matches.map(peerLabel).join(', ')}. Pass \`node\` explicitly.`,
        };
      }

      return {
        action: 'local-error',
        message: `OS_MISMATCH: "${toolName}" received a ${osLabel} path on ${selfLabel} (${normalizePlatform(d.selfPlatform())}), and no online ${osLabel} node is connected.`,
      };
    }
  }

  return { action: 'local' };
}
