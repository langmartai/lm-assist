/**
 * Cross-node Gemini Web account discovery and automatic peer routing.
 *
 * When a node (e.g. a Linux server running a web app) has no local logged-in
 * Gemini Chrome session — or when the caller explicitly selects an account
 * hosted on another online node in the same cluster — Core transparently
 * discovers peer Gemini accounts and proxies `/gemini-web/browser/*` requests
 * (including SSE streaming) over the hub machine-relay.
 *
 * Loop prevention: every peer-bound request sets `_localOnly=1` so the target
 * peer always executes locally and never re-forwards.
 */

import * as os from 'os';
import { getHubConfig } from '../hub-client/hub-config';
import { proxyFetch, proxyPost, proxyStreamPost } from '../hub-client/hub-proxy';
import { getFabricLink, fabricRequest } from '../fabric';
import { getHubPeerClient, listOnlineNodeIds } from '../data/peer-client';
import { geminiWebCdpAction } from './gemini-web-cdp';

export interface GeminiAccountSnapshot {
  profile: string;
  port: number;
  email?: string | null;
  label?: string | null;
  profileDir?: string;
  lastCheckedAt?: string | null;
  lastLoggedIn?: boolean;
  createdAt?: string;
  isDefault?: boolean;
  existsOnDisk?: boolean;
  purposes?: string[];
  live?: {
    reachable?: boolean;
    loggedIn?: boolean;
    email?: string | null;
    account?: string | null;
  } | null;
  cachedUsage?: unknown;
  // Cross-node metadata
  node?: string;
  hostname?: string;
  isLocal?: boolean;
}

export interface NodeGeminiSnapshot {
  node: string;
  hostname: string;
  isLocal: boolean;
  defaultProfile: string | null;
  purposeDefaults: Record<string, string>;
  accounts: GeminiAccountSnapshot[];
}

export interface GeminiExecutionTarget {
  isLocal: boolean;
  peerNode?: string;
  peerHostname?: string;
  /** Resolved account profile name to forward to the peer (if any). */
  account?: string;
}

const LOCAL_CACHE_TTL_MS = 10_000;
const PEER_CACHE_TTL_MS = 20_000;
const PEER_PROBE_TIMEOUT_MS = 10_000;

let localCache: { exp: number; snap: NodeGeminiSnapshot } | null = null;
let peerCache: { exp: number; snaps: NodeGeminiSnapshot[] } | null = null;

export function invalidateGeminiPeerCache(): void {
  localCache = null;
  peerCache = null;
}

export function isAccountReady(a: GeminiAccountSnapshot | undefined | null): boolean {
  if (!a) return false;
  if (a.live && typeof a.live === 'object') {
    return a.live.reachable === true && a.live.loggedIn === true;
  }
  return a.lastLoggedIn === true;
}

export function accountMatchesKey(a: GeminiAccountSnapshot, key: string): boolean {
  const k = key.trim().toLowerCase();
  if (!k) return false;
  return (
    a.profile.toLowerCase() === k ||
    (typeof a.email === 'string' && a.email.toLowerCase() === k) ||
    (typeof a.label === 'string' && a.label.toLowerCase() === k)
  );
}

/**
 * Pure target selector — unit-tested directly without network/hub dependencies.
 */
export function selectGeminiExecutionTarget(
  local: NodeGeminiSnapshot,
  peers: NodeGeminiSnapshot[],
  req: {
    localOnly?: boolean;
    port?: number;
    node?: string;
    account?: string;
    profile?: string;
    purpose?: string;
  },
): GeminiExecutionTarget {
  // Loop guard or explicit local CDP port: always stay local.
  if (req.localOnly || (typeof req.port === 'number' && req.port > 0)) {
    return { isLocal: true };
  }

  const reqAccount = (req.account || req.profile || '').trim();
  const reqNode = (req.node || '').trim();
  const reqPurpose = (req.purpose || '').trim();

  // 1. Explicit node requested
  if (reqNode) {
    const rn = reqNode.toLowerCase();
    if (rn === local.node.toLowerCase() || rn === local.hostname.toLowerCase()) {
      return { isLocal: true };
    }
    const peer = peers.find(
      (p) => p.node.toLowerCase() === rn || p.hostname.toLowerCase() === rn,
    );
    if (peer) {
      return {
        isLocal: false,
        peerNode: peer.node,
        peerHostname: peer.hostname,
        account: reqAccount || undefined,
      };
    }
  }

  // 2. Explicit account/profile requested
  if (reqAccount) {
    const localMatch = local.accounts.find((a) => accountMatchesKey(a, reqAccount));
    if (localMatch && isAccountReady(localMatch)) {
      return { isLocal: true };
    }
    for (const peer of peers) {
      const peerMatch = peer.accounts.find((a) => accountMatchesKey(a, reqAccount));
      if (peerMatch && isAccountReady(peerMatch)) {
        return {
          isLocal: false,
          peerNode: peer.node,
          peerHostname: peer.hostname,
          account: peerMatch.profile,
        };
      }
    }
    // If local owns the account name (even if not currently logged in), keep local so the user gets the local error.
    if (localMatch) return { isLocal: true };
    // Otherwise check if any peer owns the account name (even if currently unreachable).
    for (const peer of peers) {
      const peerMatch = peer.accounts.find((a) => accountMatchesKey(a, reqAccount));
      if (peerMatch) {
        return {
          isLocal: false,
          peerNode: peer.node,
          peerHostname: peer.hostname,
          account: peerMatch.profile,
        };
      }
    }
    return { isLocal: true };
  }

  // 3. No explicit account: local-first if local has a ready account (honoring local purpose binding)
  if (reqPurpose) {
    const localPurposeProfile = local.purposeDefaults[reqPurpose];
    if (localPurposeProfile) {
      const a = local.accounts.find((x) => accountMatchesKey(x, localPurposeProfile));
      if (isAccountReady(a)) return { isLocal: true };
    }
  }
  const localDefault = local.defaultProfile
    ? local.accounts.find((a) => a.profile === local.defaultProfile)
    : undefined;
  if (isAccountReady(localDefault) || local.accounts.some(isAccountReady)) {
    return { isLocal: true };
  }

  // 4. Local has NO ready Gemini account — auto-fallback to same-cluster peer!
  //    4a. Prefer a peer with a ready account bound to `reqPurpose`
  if (reqPurpose) {
    for (const peer of peers) {
      const bound = peer.purposeDefaults[reqPurpose];
      if (!bound) continue;
      const a = peer.accounts.find((x) => accountMatchesKey(x, bound));
      if (isAccountReady(a)) {
        return {
          isLocal: false,
          peerNode: peer.node,
          peerHostname: peer.hostname,
          account: a!.profile,
        };
      }
    }
  }

  //    4b. Prefer a peer's defaultProfile if ready
  for (const peer of peers) {
    if (peer.defaultProfile) {
      const def = peer.accounts.find((a) => a.profile === peer.defaultProfile);
      if (isAccountReady(def)) {
        return {
          isLocal: false,
          peerNode: peer.node,
          peerHostname: peer.hostname,
          account: def!.profile,
        };
      }
    }
  }

  //    4c. Any ready account on any peer
  for (const peer of peers) {
    const ready = peer.accounts.find(isAccountReady);
    if (ready) {
      return {
        isLocal: false,
        peerNode: peer.node,
        peerHostname: peer.hostname,
        account: ready.profile,
      };
    }
  }

  return { isLocal: true };
}

/**
 * Pure merger for `GET /gemini-web/browser/accounts` — combines local + peer accounts
 * while surfacing ready accounts first and inheriting peer defaults when local has none.
 */
export function mergeFleetGeminiAccounts(
  local: NodeGeminiSnapshot,
  peers: NodeGeminiSnapshot[],
): {
  defaultProfile: string | null;
  purposeDefaults: Record<string, string>;
  accounts: GeminiAccountSnapshot[];
  peerNodes: Array<{ node: string; hostname: string; readyCount: number }>;
} {
  const taggedLocal = local.accounts.map((a) => ({
    ...a,
    node: local.node,
    hostname: local.hostname,
    isLocal: true,
  }));
  const localHasReady = taggedLocal.some(isAccountReady);

  const mergedPurposes: Record<string, string> = {};
  for (const peer of peers) {
    for (const [k, v] of Object.entries(peer.purposeDefaults || {})) {
      if (!mergedPurposes[k]) mergedPurposes[k] = v;
    }
  }
  // Local purpose defaults override peer purpose defaults if local has a ready account.
  for (const [k, v] of Object.entries(local.purposeDefaults || {})) {
    if (localHasReady || !mergedPurposes[k]) mergedPurposes[k] = v;
  }

  const seenKeys = new Set<string>();
  const taggedPeers: GeminiAccountSnapshot[] = [];
  const peerNodes: Array<{ node: string; hostname: string; readyCount: number }> = [];

  for (const peer of peers) {
    let readyCount = 0;
    for (const a of peer.accounts) {
      if (isAccountReady(a)) readyCount++;
      // Only include peer accounts that are actually logged in/reachable or configured (skip unlogged-in generic `default` placeholders on peers).
      if (!isAccountReady(a) && a.profile === 'default' && !a.email) continue;
      const dedupeKey = `${peer.node}:${a.profile.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      taggedPeers.push({
        ...a,
        node: peer.node,
        hostname: peer.hostname,
        isLocal: false,
      });
    }
    peerNodes.push({ node: peer.node, hostname: peer.hostname, readyCount });
  }

  // If local has NO ready account and peers DO, put peer accounts first and drop unlogged-in local `default` placeholder
  // (or keep it at the end so ready peer accounts are immediately selectable and default).
  const peerHasReady = taggedPeers.some(isAccountReady);
  let accounts: GeminiAccountSnapshot[];
  let defaultProfile: string | null = local.defaultProfile;

  if (!localHasReady && peerHasReady) {
    const peerDefault =
      peers
        .map((p) => p.accounts.find((a) => a.profile === p.defaultProfile && isAccountReady(a)))
        .find(Boolean)?.profile ||
      taggedPeers.find(isAccountReady)?.profile ||
      null;
    defaultProfile = peerDefault;
    // Mark the chosen peer default as isDefault for UI clarity and clear isDefault on unready local placeholder
    accounts = [
      ...taggedPeers.map((a) => ({
        ...a,
        isDefault: defaultProfile ? a.profile === defaultProfile : a.isDefault,
      })),
      ...taggedLocal
        .filter((a) => !(a.profile === 'default' && !a.email && !isAccountReady(a)))
        .map((a) => ({ ...a, isDefault: false })),
    ];
  } else {
    accounts = [...taggedLocal, ...taggedPeers.map((a) => ({ ...a, isDefault: false }))];
  }

  return {
    defaultProfile,
    purposeDefaults: mergedPurposes,
    accounts,
    peerNodes,
  };
}

function selfNodeId(): string {
  const cfg = getHubConfig();
  return cfg.gatewayId || cfg.machineId || 'local';
}

export async function getLocalGeminiSnapshot(probe = true): Promise<NodeGeminiSnapshot> {
  const now = Date.now();
  if (localCache && localCache.exp > now) return localCache.snap;

  const res = await geminiWebCdpAction('accounts', { probe });
  const data = (res.ok && res.data && typeof res.data === 'object' ? res.data : {}) as {
    defaultProfile?: string | null;
    purposeDefaults?: Record<string, string>;
    accounts?: GeminiAccountSnapshot[];
  };
  const snap: NodeGeminiSnapshot = {
    node: selfNodeId(),
    hostname: os.hostname(),
    isLocal: true,
    defaultProfile: data.defaultProfile ?? null,
    purposeDefaults: data.purposeDefaults && typeof data.purposeDefaults === 'object' ? data.purposeDefaults : {},
    accounts: Array.isArray(data.accounts) ? data.accounts : [],
  };
  localCache = { exp: now + LOCAL_CACHE_TTL_MS, snap };
  return snap;
}

export async function discoverPeerGeminiSnapshots(forceRefresh = false): Promise<NodeGeminiSnapshot[]> {
  const now = Date.now();
  if (!forceRefresh && peerCache && peerCache.exp > now) return peerCache.snaps;

  const cfg = getHubConfig();
  if (!cfg.apiKey || !cfg.hubUrl) {
    peerCache = { exp: now + PEER_CACHE_TTL_MS, snaps: [] };
    return [];
  }

  const selfId = selfNodeId();
  let clusterIds: string[];
  try {
    clusterIds = (await listOnlineNodeIds()).filter((id) => id && id !== selfId);
  } catch {
    return peerCache?.snaps ?? [];
  }
  if (clusterIds.length === 0) {
    peerCache = { exp: now + PEER_CACHE_TTL_MS, snaps: [] };
    return [];
  }

  // Enrich with hostnames from hub peer list (best-effort)
  const hostnameById = new Map<string, string>();
  try {
    const allPeers = await getHubPeerClient().listPeers();
    for (const p of allPeers) {
      if (p.node) hostnameById.set(p.node, p.hostname || p.node);
    }
  } catch { /* fallback to gatewayId */ }

  const settled = await Promise.all(
    clusterIds.map(async (peerId): Promise<NodeGeminiSnapshot | null> => {
      try {
        const timer = new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('peer probe timeout')), PEER_PROBE_TIMEOUT_MS),
        );
        const raw = (await Promise.race([
          proxyFetch(peerId, '/gemini-web/browser/accounts?probe=0&_localOnly=1'),
          timer,
        ])) as { success?: boolean; data?: Record<string, unknown> };
        if (!raw || raw.success === false || !raw.data) return null;
        const d = raw.data as {
          defaultProfile?: string | null;
          purposeDefaults?: Record<string, string>;
          accounts?: GeminiAccountSnapshot[];
        };
        return {
          node: peerId,
          hostname: hostnameById.get(peerId) || peerId,
          isLocal: false,
          defaultProfile: d.defaultProfile ?? null,
          purposeDefaults: d.purposeDefaults && typeof d.purposeDefaults === 'object' ? d.purposeDefaults : {},
          accounts: Array.isArray(d.accounts) ? d.accounts : [],
        };
      } catch {
        return null;
      }
    }),
  );

  const snaps = settled.filter((s): s is NodeGeminiSnapshot => s !== null);
  peerCache = { exp: now + PEER_CACHE_TTL_MS, snaps };
  return snaps;
}

export async function resolveGeminiExecutionTarget(req: {
  localOnly?: boolean;
  port?: number;
  node?: string;
  account?: string;
  profile?: string;
  purpose?: string;
}): Promise<GeminiExecutionTarget> {
  if (req.localOnly || (typeof req.port === 'number' && req.port > 0)) {
    return { isLocal: true };
  }
  const local = await getLocalGeminiSnapshot(true);

  // Fast path: if no explicit node/account is requested and local already has a ready account, skip peer discovery!
  const reqNode = (req.node || '').trim();
  const reqAccount = (req.account || req.profile || '').trim();
  if (!reqNode && !reqAccount && local.accounts.some(isAccountReady)) {
    return { isLocal: true };
  }
  if (!reqNode && reqAccount) {
    const localMatch = local.accounts.find((a) => accountMatchesKey(a, reqAccount));
    if (localMatch && isAccountReady(localMatch)) {
      return { isLocal: true };
    }
  }

  const peers = await discoverPeerGeminiSnapshots();
  return selectGeminiExecutionTarget(local, peers, req);
}

/** True when a direct/mesh Fabric link to `peerNode` is currently connected. */
export function hasFabricPeerLink(peerNode: string): boolean {
  return !!getFabricLink(peerNode);
}

function splitPathAndQuery(pathAndQuery: string): { path: string; query: Record<string, string> } {
  const idx = pathAndQuery.indexOf('?');
  if (idx === -1) return { path: pathAndQuery, query: { _localOnly: '1' } };
  const path = pathAndQuery.slice(0, idx);
  const params = new URLSearchParams(pathAndQuery.slice(idx + 1));
  const query: Record<string, string> = {};
  params.forEach((v, k) => { query[k] = v; });
  query._localOnly = '1';
  return { path, query };
}

/** Proxy a JSON GET request to a peer's `/gemini-web/browser/*` route with `_localOnly=1`.
 *  Prefers the direct LAN Fabric link (no Cloudflare/hub hop) and falls back to Hub relay. */
export async function proxyPeerGeminiGet(peerNode: string, pathAndQuery: string): Promise<Record<string, unknown>> {
  if (getFabricLink(peerNode)) {
    try {
      const { path, query } = splitPathAndQuery(pathAndQuery);
      const res = await fabricRequest({ node: peerNode }, { method: 'GET', path, query, timeoutMs: 30_000 });
      if (!res.code && res.data && typeof res.data === 'object') {
        return res.data as Record<string, unknown>;
      }
    } catch { /* fall through to hub relay */ }
  }
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const urlPath = `${pathAndQuery}${sep}_localOnly=1`;
  try {
    return (await proxyFetch(peerNode, urlPath)) as Record<string, unknown>;
  } catch (err) {
    return {
      success: false,
      error: {
        code: 'PEER_PROXY_ERROR',
        message: (err as Error).message,
      },
    };
  }
}

/** Proxy a JSON POST request to a peer's `/gemini-web/browser/*` route with `_localOnly=1`.
 *  Prefers the direct LAN Fabric link (180s timeout, bypasses Cloudflare 504) and falls back to Hub relay. */
export async function proxyPeerGeminiPost(
  peerNode: string,
  pathAndQuery: string,
  body: Record<string, unknown>,
  opts?: { timeoutMs?: number },
): Promise<Record<string, unknown>> {
  const timeoutMs = opts?.timeoutMs ?? (pathAndQuery.startsWith('/gemini-web/browser/send') ? 180_000 : 30_000);
  if (getFabricLink(peerNode)) {
    try {
      const { path, query } = splitPathAndQuery(pathAndQuery);
      const res = await fabricRequest({ node: peerNode }, { method: 'POST', path, body, query, timeoutMs });
      if (!res.code && res.data && typeof res.data === 'object') {
        return res.data as Record<string, unknown>;
      }
    } catch { /* fall through to hub relay */ }
  }
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const urlPath = `${pathAndQuery}${sep}_localOnly=1`;
  try {
    return (await proxyPost(peerNode, urlPath, body)) as Record<string, unknown>;
  } catch (err) {
    return {
      success: false,
      error: {
        code: 'PEER_PROXY_ERROR',
        message: (err as Error).message,
      },
    };
  }
}

/** Proxy a streaming SSE POST request to a peer's `/gemini-web/browser/send/stream?_localOnly=1`. */
export async function proxyPeerGeminiStreamPost(
  peerNode: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  return proxyStreamPost(peerNode, '/gemini-web/browser/send/stream?_localOnly=1', body, { signal });
}
