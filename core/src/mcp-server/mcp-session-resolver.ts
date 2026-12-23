// core/src/mcp-server/mcp-session-resolver.ts
// Identify WHICH conversation/session is driving this MCP call and hand the id back so the
// conversation becomes aware of itself + we can track per-session state ("has it bootstrapped").
//
// TWO mechanisms, best-first:
//
//  1. PRECISE (deterministic) — the connector DOES carry a unique id per call:
//     `_meta["claudecode/toolUseId"]` is the calling conversation's `tool_use` block id (a
//     `toolu_…`). Verified live: the worker received `toolu_013FqFduTAdYYUhMwmVvaGFG` and that
//     exact id was the `tool_use` id in the caller's session JSONL. mcp.routes.ts lifts it into
//     the per-request McpCallContext; here we match it against the parsed tool_use ids of the
//     cached Claude Code sessions → the ONE session that owns this call. No guessing.
//
//  2. RECENCY (heuristic fallback) — when no tool-call id is present (older client, or a
//     claude.ai web caller whose client doesn't tag `claudecode/toolUseId`), the request alone
//     can't name the caller: a claude.ai conversation and a Claude Code session using the
//     connector are BOTH `cloud` principals with identical headers. So we resolve BOTH
//     candidates by recency from the node's own APIs — the most-recently-active claude.ai
//     conversation AND the most-recently-modified Claude Code session — and the LLM, which knows
//     its OWN runtime, picks the matching one.
//
// Bounded everywhere: cached, deadline-guarded, graceful — and it MUST stay that way, because
// this is NOT the rare read-path cost the header used to claim ("resolved only for
// bootstrap/session_status"). The backlog/mission write paths call it on EVERY write via
// `_actor`, so anything expensive added here is paid by every connector MCP tool call, on the
// hot path, in front of the relay's fixed 25s local / 30s gateway cutoffs. Keep the hot path
// free of: full store sweeps, unbounded network calls, and timer-only deadlines.
import type { McpToolResult } from './configure';
import { fleetIdentity, shouldNameProfile, safePin } from './fleet-identity';
import { listConversations } from '../utils/claudeai-session';
import { extractConversationRows } from './tools/list-claudeai-conversations';
import { getSessionCache } from '../session-cache';
import { currentMcpContext, currentEffectiveProfile } from './principal-context';
import type { WorkerRecord } from '../worker-role/types';
import { liveness } from '../worker-role/model';
import { getRecord } from '../worker-role/worker-store';
import { loadPersistedMarkers, schedulePersistMarkers, type PersistedMarker } from './bootstrap-persist';
import { fleetBootstrappedAt, publishBootstrapToFleet } from './bootstrap-registry';
import { activeProfileName, hasCustomBootstrap, isNarrowedProfile, resolveEffectiveProfile, type EffectiveProfile } from './registry/profiles';

export interface Candidate { id: string; label?: string; updatedAt?: string }
export interface CallerCandidates {
  claudeAi?: Candidate; claudeCode?: Candidate;
  antigravity?: Candidate; geminiWeb?: Candidate;
  precise?: boolean; resolvedAt: number;
  /** Set when the answer came from the slot DEADLINE rather than a completed resolution.
   *  Identity is best-effort, so a timeout degrades instead of throwing — every caller
   *  (mission-actor, backlog actorFor, rename_conversation) already handles "no candidates",
   *  and throwing here would trade a hang for a hard bootstrap failure. */
  degraded?: boolean;
}

interface SessionState { firstSeen: number; lastSeen: number; bootstrappedAt?: number; gateRefusedAt?: number }
const REGISTRY = new Map<string, SessionState>();           // keyed by candidate id

/** The bootstrapped marker used to live ONLY in REGISTRY, so every Core restart
 *  forgot every bootstrap and the first playbook-governed call from a long-lived
 *  session was re-refused with BOOTSTRAP_REQUIRED (bl_5169a15c). The registry is
 *  now seeded once, lazily, from the small persisted marker file — one sync read
 *  per process, never per call — and re-persisted write-behind on bootstrap
 *  (see recordBootstrapped / bootstrap-persist.ts). A missing/corrupt file loads
 *  as empty, which is exactly today's fresh-process fail-open. */
let registryLoaded = false;
function registry(): Map<string, SessionState> {
  if (!registryLoaded) {
    registryLoaded = true;
    try {
      for (const [id, m] of loadPersistedMarkers()) {
        if (!REGISTRY.has(id)) REGISTRY.set(id, { firstSeen: m.lastSeen, lastSeen: m.lastSeen, bootstrappedAt: m.bootstrappedAt });
      }
    } catch { /* fail open — the gate soft-refuses once, same as before persistence */ }
  }
  return REGISTRY;
}

/** Only what must survive a restart leaves memory: the bootstrapped entries.
 *  gateRefusedAt is deliberately NOT persisted — losing it costs one extra
 *  soft-refusal for a session that never bootstrapped anyway. */
function persistSnapshot(): Record<string, PersistedMarker> {
  const out: Record<string, PersistedMarker> = {};
  for (const [id, st] of REGISTRY) if (st.bootstrappedAt) out[id] = { bootstrappedAt: st.bootstrappedAt, lastSeen: st.lastSeen };
  return out;
}
const RESOLVE_TTL_MS = 8000;
const RESOLVE_TIMEOUT_MS = 2500;
/** Beyond this, a stale identity stops being "best-effort" and we block for a fresh one.
 *  Between TTL and here, callers are served stale while a refresh runs behind them. */
const RESOLVE_MAX_STALE_MS = 60_000;
/** Hard deadline on ONE resolution slot. Above the 2.5s inner bound so a merely-slow (but
 *  live) resolution still completes normally, and far below the relay's fixed 25s local /
 *  30s gateway cutoffs — past this the slot is treated as poisoned and evicted. */
const RESOLVE_SLOT_DEADLINE_MS = 4000;
/** How long ONE listing of the recent sessions is reused — see walkRecentSessions(). */
const SESSIONS_TTL_MS = 3000;
let cache: { at: number; value: CallerCandidates } | null = null;

/** Bound `deps.conversations()` with a deadline the runtime CANNOT starve.
 *
 *  The previous bound was `Promise.race` against a `setTimeout`, and it did not hold: a
 *  2.5s bound let an 8229ms call through on prod. A timer only fires when the event loop
 *  gets a turn, and this resolver used to share the loop with a synchronous multi-second
 *  store sweep (removed — see walkRecentSessions). Measured here: a 2500ms timer did not
 *  fire AT ALL during a 6s synchronous block. `Promise.race` also never cancelled the
 *  underlying request, so a "timed-out" fetch kept running. Two mechanisms replace it,
 *  neither of which depends on a timer being punctual:
 *    - an AbortController actually cancels the fetch, and
 *    - the WALL CLOCK is re-checked after the await, so a late timer cannot smuggle a
 *      long result back in. */
async function loadConversationsBounded(deps: RecencyDeps, outer?: AbortSignal): Promise<unknown> {
  const ctrl = new AbortController();
  const deadline = Date.now() + RESOLVE_TIMEOUT_MS;
  const timer = setTimeout(() => ctrl.abort(), RESOLVE_TIMEOUT_MS);
  timer.unref?.();
  // Relay the SLOT's abort inward, so evicting a poisoned slot actually cancels the request
  // it was waiting on instead of leaving it running with nobody to receive it.
  const relay = () => ctrl.abort();
  if (outer?.aborted) ctrl.abort(); else outer?.addEventListener('abort', relay, { once: true });
  try {
    const resp = await deps.conversations(ctrl.signal);
    if (Date.now() > deadline) { ctrl.abort(); throw new Error('resolve deadline exceeded'); }
    return resp;
  } finally { clearTimeout(timer); outer?.removeEventListener('abort', relay); }
}

/** How many recent sessions the resolver considers. The caller's own session is being
 *  written AS the call arrives, so it is the most-recently-modified one — a small window
 *  is all this can ever need. */
const RECENT_SESSIONS = 25;

/** ONE listing of the recent sessions, reused for SESSIONS_TTL_MS by BOTH the recency
 *  resolution and the per-call precise match. */
let sessionsMemo: { at: number; rows: SessionRow[] } | null = null;
function sessionRows(deps: RecencyDeps): SessionRow[] {
  const now = Date.now();
  if (sessionsMemo && now - sessionsMemo.at < SESSIONS_TTL_MS) return sessionsMemo.rows;
  const rows = (deps.sessions() ?? []) as SessionRow[];
  sessionsMemo = { at: now, rows };
  return rows;
}

/** The N most-recently-modified session files, by a plain directory walk.
 *
 *  This replaces getAllSessionsFromCache() on this path. That call iterates lmdb
 *  `getRange()` in a SYNCHRONOUS generator and msgpack-decodes EVERY cached session, so it
 *  is neither cheap nor interruptible — measured on prod 117: 1663-1977ms per call, against
 *  6-8ms for the file-tail scan it exists to accelerate. It ran on EVERY call carrying a
 *  tool-call id, which is why a warm cache did not help that shape at all (4 concurrent warm
 *  calls: 9359ms server-side WITH a tool-call id versus 9ms without one).
 *
 *  Walking the tree and stat-ing instead measures 37-53ms for the same 6,610 files, needs no
 *  decode, and is never stale. The values it drops are recovered by an O(1) point get for the
 *  ONE session actually chosen (see enrichRow) — never for all of them. */
function walkRecentSessions(limit = RECENT_SESSIONS): SessionRow[] {
  const fs = require('fs') as typeof import('fs');
  const path = require('path') as typeof import('path');
  const os = require('os') as typeof import('os');
  const root = path.join(os.homedir(), '.claude', 'projects');
  const rows: SessionRow[] = [];
  let projects: string[] = [];
  try { projects = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return rows; }
  for (const proj of projects) {
    const dir = path.join(root, proj);
    let entries: import('fs').Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      // Only top-level project session files: subagent sessions live in nested dirs and
      // are excluded from this candidate set, exactly as getAllSessionsFromCache() does.
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      const sessionId = e.name.slice(0, -'.jsonl'.length);
      if (sessionId.startsWith('agent-')) continue;
      const filePath = path.join(dir, e.name);
      try { rows.push({ sessionId, filePath, cacheData: { fileMtime: fs.statSync(filePath).mtimeMs } }); } catch { /* vanished */ }
    }
  }
  rows.sort((a, b) => (b.cacheData?.fileMtime || 0) - (a.cacheData?.fileMtime || 0));
  return rows.slice(0, limit);
}

/** Fill in the fields the cheap walk cannot know (the `cwd` label) for ONE row, via an O(1)
 *  point get. Never sweeps; a cache miss just leaves the row unlabelled.
 *
 *  Only `liveDeps` wires this. Injected deps deliberately get NO enrichment, because
 *  getSessionCache() constructs the cache AND starts its chokidar watcher — an open handle
 *  that keeps a test process alive forever (the hang class scripts/run-tests.js exists for). */
function liveEnrichRow(row: SessionRow): SessionRow {
  try {
    const data = getSessionCache().getSessionDataFromMemory(row.filePath!) as { cwd?: string } | null;
    if (data?.cwd) return { ...row, cacheData: { ...row.cacheData, cwd: data.cwd } };
  } catch { /* cache unavailable — the label is cosmetic */ }
  return row;
}

function enrichRow(row: SessionRow, deps: RecencyDeps): SessionRow {
  return deps.enrich ? deps.enrich(row) : row;
}

// ── precise match: tool-call id → exact session ────────────────────────────

type SessionRow = { sessionId?: string; filePath?: string; cacheData?: { cwd?: string; fileMtime?: number; toolUses?: Array<{ id?: string }> } };

function candidateFromRow(s: SessionRow): Candidate {
  return {
    id: String(s.sessionId),
    label: s.cacheData?.cwd,
    updatedAt: s.cacheData?.fileMtime ? new Date(s.cacheData.fileMtime).toISOString() : undefined,
  };
}

/** Pure: find the session whose parsed tool_use ids include `toolUseId`. Exported for tests. */
export function matchSessionByToolUseId(sessions: SessionRow[], toolUseId: string): Candidate | null {
  if (!toolUseId) return null;
  for (const s of sessions) {
    const tus = s?.cacheData?.toolUses;
    if (s?.sessionId && Array.isArray(tus) && tus.some((t) => t?.id === toolUseId)) return candidateFromRow(s);
  }
  return null;
}

/** Read only the last `tailBytes` of a file and test for a (unique) needle — the just-written
 *  tool_use lives in the final lines, so this stays cheap even on large session logs. */
function fileTailIncludes(filePath: string, needle: string, tailBytes = 256 * 1024): boolean {
  const fs = require('fs') as typeof import('fs');
  let fd: number | null = null;
  try {
    const st = fs.statSync(filePath);
    const start = Math.max(0, st.size - tailBytes);
    const len = st.size - start;
    if (len <= 0) return false;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, start);
    return buf.includes(needle);
  } catch { return false; }
  finally { if (fd !== null) { try { fs.closeSync(fd); } catch { /* */ } } }
}

/** Resolve the EXACT Claude Code session that owns `toolUseId`, or null.
 *
 *  In-memory first when the rows carry parsed tool_use blocks, then a bounded file-tail scan
 *  of the most-recent sessions. The tail scan is the reliable half AND the cheap half (6-8ms):
 *  the caller's tool_use was written moments ago, so it is in the newest file and in its final
 *  bytes — which is precisely the window where the parsed cache still LAGS. */
function findPreciseClaudeCodeSession(toolUseId: string, deps: RecencyDeps): Candidate | null {
  let sessions: SessionRow[] = [];
  try { sessions = sessionRows(deps); } catch { return null; }
  const inMem = matchSessionByToolUseId(sessions, toolUseId);
  if (inMem) return inMem;
  const recent = [...sessions]
    .sort((a, b) => (b.cacheData?.fileMtime || 0) - (a.cacheData?.fileMtime || 0))
    .slice(0, RECENT_SESSIONS);
  for (const s of recent) {
    if (s.sessionId && s.filePath && fileTailIncludes(s.filePath, toolUseId)) return candidateFromRow(enrichRow(s, deps));
  }
  return null;
}

// ── recency fallback (cached) ──────────────────────────────────────────────

/** The two expensive loaders, injectable so the concurrency behaviour is testable. */
export interface RecencyDeps {
  conversations: (signal?: AbortSignal) => Promise<unknown>;
  sessions: () => unknown[];
  /** Optional O(1) per-row lookup for fields the cheap listing cannot know. Wired only by
   *  liveDeps — see liveEnrichRow for why injected deps must not get it. */
  enrich?: (row: { sessionId?: string; filePath?: string; cacheData?: Record<string, unknown> }) => any;
  /** Optional local Antigravity session lookup (wired on liveDeps; omitted in hermetic tests). */
  antigravity?: () => Candidate | null;
  /** Optional cached Gemini Web conversation lookup (zero CDP/network; wired on liveDeps). */
  geminiWeb?: () => Candidate | null;
}
function liveAntigravityCandidate(): Candidate | null {
  try {
    const { listAntigravitySessions } = require('../antigravity') as typeof import('../antigravity');
    const res = listAntigravitySessions({ scope: '30d', app: 'all', includeSubagents: false, limit: 1 });
    const top = res.sessions?.[0];
    if (!top?.id) return null;
    return { id: `ag:${top.id}`, label: top.title || top.project || '(untitled)', updatedAt: top.lastModifiedAt ?? undefined };
  } catch { return null; }
}
function liveGeminiWebCandidate(): Candidate | null {
  try {
    const { readCachedBootstrapSnapshots } = require('../utils/gemini-antigravity-cache') as typeof import('../utils/gemini-antigravity-cache');
    const snaps = readCachedBootstrapSnapshots(1);
    for (const s of snaps) {
      const conv = s.geminiConversations?.conversations?.[0];
      if (conv?.id) {
        return {
          id: `gw:${s.accountKey}:${conv.id}`,
          label: conv.title || '(untitled)',
          updatedAt: s.geminiConversations?.lastUpdated,
        };
      }
    }
    return null;
  } catch { return null; }
}
const liveDeps: RecencyDeps = {
  conversations: (signal) =>
    listConversations({ limit: 5, consistency: 'eventual', signal, timeoutMs: RESOLVE_TIMEOUT_MS }) as Promise<unknown>,
  sessions: () => walkRecentSessions() as unknown[],
  enrich: liveEnrichRow,
  antigravity: liveAntigravityCandidate,
  geminiWeb: liveGeminiWebCandidate,
};

/** The resolution currently running, shared by every caller that arrives while it is in
 *  flight. WITHOUT this the 8s cache is useless under concurrency: it is written only
 *  AFTER the network call returns, so N simultaneous callers all miss it, all call
 *  claude.ai, and all queue on a single-threaded Core — measured on prod 117 as
 *  server_ms p50 8804ms / max 14867ms at just 4 concurrent, versus 8ms with no identity
 *  resolution at all. That latency is what walks a write toward the relay's fixed 25s
 *  local / 30s gateway cutoffs, and a write that COMMITS and then blows the cutoff is
 *  precisely the lost ack (write applied, caller sees a failure, caller retries).
 *
 *  This resolver was designed for bootstrap/session_status (see the file header — "resolved
 *  only for bootstrap/session_status"); the backlog/mission write paths later put it on
 *  EVERY write, which is how a rare read-path cost became a hot write-path cost.
 *
 *  🔴 AND IT MUST BE BOUNDED. Storing the promise is only half the contract: the release
 *  used to be `run`'s own `.finally`, which is correct in isolation but can ONLY fire if
 *  `run` settles. Any never-settling call inside it pinned this slot permanently and handed
 *  every later caller the same dead promise — one hung call became a permanent process-wide
 *  outage of exactly bootstrap + session_status (90s+, never returning), curable only by a
 *  Core RESTART. That is why it looked intermittent and why it kept coming back: restarting
 *  MASKED it. So the slot now carries its own deadline and is evicted on timeout as well as
 *  on settle, and joiners inherit that deadline instead of awaiting `run` directly. */
interface Slot {
  run: Promise<CallerCandidates>;
  startedAt: number;
  deadlineAt: number;
  /** Aborted when the slot is evicted, so a poisoned resolution's request is cancelled
   *  rather than left running with nobody to receive it. */
  ctrl: AbortController;
  /** Set once when this slot is written off, so N waiting joiners count as ONE timeout. */
  timedOut?: boolean;
}
let inFlight: Slot | null = null;
let slotDeadlineOverride: number | null = null;
let slotTimeouts = 0;
let lastSlotTimeoutAt: number | null = null;
function slotDeadlineMs(): number { return slotDeadlineOverride ?? RESOLVE_SLOT_DEADLINE_MS; }

/** What the resolver's slot is doing right now. Served by GET /diagnostics/mcp-resolver so a
 *  pinned slot is OBSERVABLE — the original incident was diagnosable only by noticing that a
 *  restart cured it, which is precisely the evidence you cannot gather while it is happening
 *  (and the restart destroys the state you wanted to look at). */
export interface ResolverSlotState {
  inFlight: boolean;
  /** How long the current resolution has been running. A value near deadlineMs is a wedge. */
  ageMs: number | null;
  deadlineMs: number;
  timeouts: number;
  lastTimeoutAt: number | null;
  cacheAgeMs: number | null;
}
export function resolverSlotState(): ResolverSlotState {
  const now = Date.now();
  return {
    inFlight: !!inFlight,
    ageMs: inFlight ? now - inFlight.startedAt : null,
    deadlineMs: slotDeadlineMs(),
    timeouts: slotTimeouts,
    lastTimeoutAt: lastSlotTimeoutAt,
    cacheAgeMs: cache ? now - cache.at : null,
  };
}

/** Tests only: drop the cache, the session snapshot and any in-flight resolution. */
export function __resetRecencyCacheForTest(): void {
  cache = null;
  if (inFlight) { try { inFlight.ctrl.abort(); } catch { /* best-effort */ } }
  inFlight = null;
  sessionsMemo = null;
  slotDeadlineOverride = null;
  slotTimeouts = 0;
  lastSlotTimeoutAt = null;
}

/** Tests only: shrink the hard slot deadline so the wedge + recovery paths can be exercised
 *  without sleeping through the production bound. Cleared by __resetRecencyCacheForTest. */
export function __setSlotDeadlineForTest(ms: number | null): void { slotDeadlineOverride = ms; }

/** Tests only: age the cached entry so the TTL / stale-while-revalidate boundaries can be
 *  exercised without sleeping through them. */
export function __ageCacheForTest(ms: number): void {
  if (cache) cache.at -= ms;
  if (sessionsMemo) sessionsMemo.at -= ms;
}

/** Tests only: how old the cached entry already is. A freshly-written entry must be ~0ms
 *  old however long the resolution took — stamping it with the START time is what made a
 *  slow resolution write an already-expired cache. */
export function __cacheAgeForTest(): number | null {
  return cache ? Date.now() - cache.at : null;
}

/** The answer handed back when the slot hits its deadline. Identity is explicitly
 *  best-effort, so a STALE answer beats no answer and both beat a throw. */
function degradedAnswer(): CallerCandidates {
  if (cache) return cache.value;
  return { resolvedAt: Date.now(), degraded: true };
}

/** Drop the current slot. On a timeout this also aborts its request, so a poisoned
 *  resolution cannot outlive the one call that started it.
 *
 *  IDEMPOTENT: every joiner on a wedged slot reaches its deadline, so this is called once
 *  per waiter for ONE poisoned resolution. Counting each of those would report six timeouts
 *  where one slot went bad, which is the opposite of what the metric is for. */
function evictSlot(slot: Slot, timedOut: boolean): void {
  if (inFlight === slot) inFlight = null;
  if (!timedOut || slot.timedOut) return;
  slot.timedOut = true;
  slotTimeouts++;
  lastSlotTimeoutAt = Date.now();
  try { slot.ctrl.abort(); } catch { /* best-effort */ }
}

/** The slot to use for this call — evicting a past-deadline one first.
 *
 *  🔴 This check is the STARVATION-PROOF half, and the reason recovery needs no restart: it
 *  runs on the CALLER's own turn against the WALL CLOCK, so it holds even if no timer in the
 *  process ever fires again. mission_035c72e3 fixed an event-loop block during which a
 *  2500ms timer did not fire AT ALL, so a deadline that depended on a punctual timer would
 *  be precisely the regression that incident warns about. The timer in joinBounded() only
 *  releases the CURRENT waiters early; it is never what heals the slot. */
function currentSlot(deps: RecencyDeps): Slot {
  if (inFlight && Date.now() >= inFlight.deadlineAt) evictSlot(inFlight, true);
  return inFlight ?? startSlot(deps);
}

const SLOT_EXPIRED = Symbol('resolver-slot-expired');

/** Join the shared resolution WITHOUT inheriting its (unbounded) fate: a joiner waits only
 *  until the slot's absolute deadline, then takes the degraded answer. */
async function joinBounded(slot: Slot): Promise<CallerCandidates> {
  const remaining = slot.deadlineAt - Date.now();
  if (remaining <= 0) { evictSlot(slot, true); return degradedAnswer(); }
  let timer: NodeJS.Timeout | undefined;
  // Deliberately NOT unref'd: a caller is awaiting this, so it must hold the loop until it
  // fires or is cleared below. It is bounded (<= the slot deadline) and always cleared.
  const expiry = new Promise<typeof SLOT_EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(SLOT_EXPIRED), remaining);
  });
  try {
    const out = await Promise.race([slot.run, expiry]);
    if (out === SLOT_EXPIRED) { evictSlot(slot, true); return degradedAnswer(); }
    return out as CallerCandidates;
  } catch {
    return degradedAnswer();          // a rejected run is still an answer, never a throw
  } finally { clearTimeout(timer); }
}

/** Start (or join) the one shared resolution, bounded by the slot deadline. Never throws:
 *  a degraded result is still an answer, and callers only ever want best-effort identity. */
function refresh(deps: RecencyDeps): Promise<CallerCandidates> {
  return joinBounded(currentSlot(deps));
}

/** Ensure a resolution is running, for the stale-while-revalidate path where nobody awaits
 *  the result. Deliberately NOT joinBounded(): a background refresh needs no joiner (nor its
 *  timer), but it must still take the wall-clock eviction above — so even the callers being
 *  served from cache help heal a pinned slot. */
function kickRefresh(deps: RecencyDeps): void { currentSlot(deps); }

function startSlot(deps: RecencyDeps): Slot {
  const ctrl = new AbortController();
  const startedAt = Date.now();
  const run = (async (): Promise<CallerCandidates> => {
    const out: CallerCandidates = { resolvedAt: Date.now() };
    // claude.ai (network; the node's real cookie) — most-recently-updated conversation.
    try {
      const resp: unknown = await loadConversationsBounded(deps, ctrl.signal);
      // The rows arrive inside the ClaudeAIResponse ENVELOPE `{status, statusText, headers,
      // body}` — `body.data` for chat_conversations_v2, or a bare `body` array on the legacy
      // shape. This used to read `.conversations`/`.data` off the ENVELOPE, which has
      // neither, so it could only ever produce `[]`: a healthy, configured, 200-OK cookie
      // never identified its caller. Unwrapped through the one exported helper the MCP tool
      // already uses, so there is no fourth hand-rolled copy of this hop to get wrong.
      const rows = extractConversationRows(resp);
      if (rows === undefined) {
        // `undefined` means the payload was not a conversation list at all; `[]` means an
        // account with no conversations. Collapsing those two is what kept this defect
        // invisible — the `catch` below reads "not configured", so a drifted shape looked
        // like an ordinary unconfigured node. The unrecognised case now says so.
        console.error('[MCP] caller-identity: unrecognised claude.ai conversation-list shape — the claude.ai caller will not be identified');
      }
      const top = (rows ?? [])
        .filter((c: any) => c && c.uuid)
        .sort((a: any, b: any) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0] as any;
      if (top) out.claudeAi = { id: String(top.uuid), label: top.name || '(untitled)', updatedAt: top.updated_at };
    } catch { /* claude.ai not configured / deadline → omit */ }
    // Claude Code (session store snapshot) — most-recently-modified session.
    try {
      const all = sessionRows(deps) as any[];
      const top = all.filter((s: any) => s?.sessionId).sort((a: any, b: any) => (b.cacheData?.fileMtime || 0) - (a.cacheData?.fileMtime || 0))[0];
      if (top) out.claudeCode = candidateFromRow(enrichRow(top as SessionRow, deps));
    } catch { /* no sessions → omit */ }
    // Antigravity local session + cached Gemini Web snapshot (disk-only, zero CDP/network).
    try {
      const ag = deps.antigravity?.();
      if (ag) out.antigravity = ag;
    } catch { /* no local antigravity sessions */ }
    try {
      const gw = deps.geminiWeb?.();
      if (gw) out.geminiWeb = gw;
    } catch { /* no cached gemini web conversations */ }
    // Stamp at COMPLETION, not at start. Stamping the start time meant a resolution that
    // took longer than the TTL wrote an ALREADY-EXPIRED entry, so the very next caller
    // re-resolved from cold — measured on prod as an 8.2s call landing right after a warm
    // round. The slower the resolution, the shorter its cache lived; exactly backwards.
    cache = { at: Date.now(), value: out };
    return out;
  })();
  const slot: Slot = { run, startedAt, deadlineAt: startedAt + slotDeadlineMs(), ctrl };
  inFlight = slot;
  // Release the slot however it settles — a failed resolution must never wedge it. This is
  // the FAST path only: it cannot fire for a run that never settles, which is exactly why
  // currentSlot() evicts by wall clock rather than trusting this to be the only release.
  void run.then(() => undefined, () => undefined).finally(() => { if (inFlight === slot) inFlight = null; });
  return slot;
}

/** Resolve BOTH the most-recent claude.ai conversation and Claude Code session by recency.
 *  SINGLE-FLIGHT while running, and STALE-WHILE-REVALIDATE once resolved: a caller past the
 *  TTL is served the previous answer immediately while the refresh runs behind it, so the
 *  network call leaves the hot path after the first resolution. Identity here is explicitly
 *  best-effort (the caller may still be wrong about which candidate it is), so a
 *  seconds-old answer now beats a fresh one that costs the write its relay deadline. */
export async function resolveRecencyCandidates(deps: RecencyDeps = liveDeps): Promise<CallerCandidates> {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && age < RESOLVE_TTL_MS) return cache.value;
  if (cache && age < RESOLVE_MAX_STALE_MS) { kickRefresh(deps); return cache.value; }
  return refresh(deps);
}

/** Resolve the caller: precise tool-call-id match when available (overrides the CC candidate and
 *  marks `precise`), else the recency candidates. The expensive recency part is cached; the
 *  per-call precise match is cheap (in-memory) so it runs every call. */
export async function resolveCallerCandidates(deps: RecencyDeps = liveDeps): Promise<CallerCandidates> {
  const base = await resolveRecencyCandidates(deps);
  const toolUseId = currentMcpContext()?.toolUseId;
  if (!toolUseId) return base;
  const precise = findPreciseClaudeCodeSession(toolUseId, deps);
  if (!precise) return base;
  return { ...base, claudeCode: precise, precise: true };
}

// ── presentation ───────────────────────────────────────────────────────────

/** Render the identity line(s): one DEFINITIVE line when the tool-call id pinned the caller,
 *  else the two-candidate "pick the one matching your runtime" framing. Exported for tests. */
export function describeCandidates(c: CallerCandidates): string {
  if (c.precise && c.claudeCode) {
    return `• You ARE Claude Code session ${c.claudeCode.id}${c.claudeCode.label ? ` (cwd ${c.claudeCode.label})` : ''} — CONFIRMED by matching this MCP call's tool-call id to its conversation. This is the exact caller, not a guess.`;
  }
  const lines: string[] = [];
  if (c.claudeAi) lines.push(`• If you are a claude.ai CONVERSATION → "${c.claudeAi.label}" (${c.claudeAi.id})${c.claudeAi.updatedAt ? `, updated ${c.claudeAi.updatedAt}` : ''}`);
  if (c.claudeCode) lines.push(`• If you are a Claude Code SESSION → ${c.claudeCode.id}${c.claudeCode.label ? ` (cwd ${c.claudeCode.label})` : ''}${c.claudeCode.updatedAt ? `, updated ${c.claudeCode.updatedAt}` : ''}`);
  if (!lines.length) {
    return c.degraded
      ? '(identity resolution timed out — continuing without it, which is why this is best-effort. Everything else in this result is unaffected.)'
      : '(could not resolve — claude.ai not configured on this node and no recent Claude Code session).';
  }
  return lines.join('\n');
}

/** Pure: the ROLE section appended to the identity block. Exported for tests. */
export function renderRoleSection(rec: WorkerRecord | null, now: number): string {
  if (!rec || rec.role !== 'worker') {
    return '[lm-assist — role]\nThis session has no worker role. If you are meant to be a worker, call set_role({sessionId, task:{title}}).\n\n';
  }
  const live = liveness(rec.orchestrator, now);
  const tasks = rec.tasks.map((t) => `  - ${t.id} "${t.title}" [${t.status}]${t.gate?.state === 'open' ? ' (GATE OPEN: ' + t.gate.reason + ')' : ''}`).join('\n') || '  (none yet)';
  return [
    '[lm-assist — You are a WORKER]',
    `Tasks (worker-owned):\n${tasks}`,
    `Orchestrator: ${rec.orchestrator.id ?? 'none'} (${live}).`,
    'CONTRACT: every turn, print a ⟦WORKER-STATUS⟧ … ⟦/WORKER-STATUS⟧ block (Way 1 — always). If an orchestrator is active you MAY also report_status (writes your durable record — Way 3) and separately send_session_message to the orchestrator (Way 2). Before any gated step, report_status(status:"need_approval", reason) and STOP until the gate is agreed.',
    '',
    '',
  ].join('\n');
}

// ── bootstrap marker keys (one connector per profile) ───────────────────────
//
// A NARROWED profile's bootstrap delivers only that profile's playbooks, so its marker
// must not satisfy a wider connector. It is keyed `<id>#<profile>`. A full bootstrap
// (admin / unpinned, the shipped default) keeps the BARE id, as before. The gate passes on
// the bare key OR the call's own `#<profile>` key. So:
//   - a full bootstrap satisfies every profile;
//   - a narrowed bootstrap satisfies only itself.
// The key is only a string, so it goes unchanged through REGISTRY, the node-local persist
// file (bootstrap-persist.ts) and the fleet `mcp-bootstrap` dataset (bootstrap-registry.ts):
// no schema change. An older build looks up only bare ids and never matches a `#` key. It
// then asks for a bootstrap once, which is correct, because it serves the full surface.

/** The gate-marker key for one caller under one effective profile. */
export function gateKeyFor(conversationId: string, profile?: EffectiveProfile): string {
  return profile && isNarrowedProfile(profile.name) ? `${conversationId}#${profile.name}` : conversationId;
}

/** Every key that satisfies the gate for this caller and profile, bare key first. */
function satisfyingKeys(id: string, profile?: EffectiveProfile): string[] {
  const key = gateKeyFor(id, profile);
  return key === id ? [id] : [id, key];
}

/** The profile a gate/record call runs under when the caller did not pass one: the MCP
 *  call context's profile (HTTP, /mcp-call, a pinned stdio process), else the node default
 *  (the cached read that tools/list already pays). Returns undefined on any failure, which
 *  means bare keys, i.e. today's behaviour. */
function profileForGate(profile?: EffectiveProfile): EffectiveProfile | undefined {
  if (profile) return profile;
  try { return currentEffectiveProfile() ?? resolveEffectiveProfile(undefined); } catch { return undefined; }
}

/** True if this caller has a bootstrap that covers `profile` (by default, this call's
 *  effective profile). A full bootstrap covers every profile. Read by session_status. */
export function isBootstrappedFor(id: string, profile?: EffectiveProfile): boolean {
  const reg = registry();
  return satisfyingKeys(id, profileForGate(profile)).some((k) => !!reg.get(k)?.bootstrappedAt);
}

/** The full identity block prefixed onto a bootstrap result. Pure; exported for tests. */
export function identityHeader(c: CallerCandidates, profile?: EffectiveProfile): string {
  if (profile?.name === 'gemini') {
    return '[lm-assist — gemini profile]\nThis session is now recorded as BOOTSTRAPPED for profile `gemini` (Gemini / Antigravity workspace — Claude surfaces excluded).\n\n';
  }
  if (profile && hasCustomBootstrap(profile.name)) {
    return `[lm-assist — ${profile.name} profile]\nThis session is now recorded as BOOTSTRAPPED for profile \`${profile.name}\`.\n\n`;
  }
  const callerId = (c.precise ? c.claudeCode?.id : undefined) ?? c.claudeAi?.id ?? c.claudeCode?.id;
  const roleSection = renderRoleSection(callerId ? getRecord(callerId) : null, Date.now());
  const body = describeCandidates(c);
  // A narrowed bootstrap is recorded under `<id>#<profile>` (gateKeyFor). Say so, so the
  // model is not surprised when a wider connector asks for its own bootstrap.
  const recorded = profile && isNarrowedProfile(profile.name)
    ? `This session is now recorded as BOOTSTRAPPED for profile \`${profile.name}\` only — a call through a wider lm-assist connector asks for its own bootstrap once.`
    : 'This session is now recorded as BOOTSTRAPPED.';
  if (c.precise && c.claudeCode) {
    return `[lm-assist — your session identity]\nThis MCP call carries a tool-call id that pins the caller exactly:\n${body}\n${recorded}\n\n` + roleSection;
  }
  return `[lm-assist — your session identity]\nThe connector does not pass your exact id, so here are the most-recently-active candidates — pick the one matching where you are running (you know your own runtime):\n${body}\n${recorded}\n\n` + roleSection;
}

const GEMINI_SURFACE_FALLBACK: Candidate = { id: 'gemini-surface', label: 'Gemini / Antigravity surface' };

/** Select the caller candidate(s) relevant to the active profile.
 *  - Under profile `gemini`, isolate strictly to Gemini/Antigravity surfaces (never
 *    inheriting Claude's bootstrap), falling back to a synthetic `gemini-surface` id so
 *    an un-bootstrapped Gemini/Antigravity MCP caller is ALWAYS instructed to bootstrap().
 *  - Under all other profiles, prefer Claude candidates (`claudeAi`, `claudeCode`) and
 *    fall back to `[antigravity, geminiWeb]` only if neither Claude candidate exists. */
export function gateCandidatesFor(c: CallerCandidates, profile?: EffectiveProfile): Candidate[] {
  if (profile?.name === 'gemini') {
    const surface = [c.antigravity, c.geminiWeb].filter((x): x is Candidate => !!x);
    return surface.length > 0 ? surface : [GEMINI_SURFACE_FALLBACK];
  }
  const claude = [c.claudeAi, c.claudeCode].filter((x): x is Candidate => !!x);
  if (claude.length > 0) return claude;
  return [c.antigravity, c.geminiWeb].filter((x): x is Candidate => !!x);
}

/** Mark whichever candidate(s) exist as bootstrapped, under gateKeyFor(id, profile). Report
 *  the precise/claude.ai id first (always the BARE id: it is the caller's identity, not a
 *  marker key). Exported for tests; this is the seam that persistence hooks into. */
export function recordBootstrapped(c: CallerCandidates, profile?: EffectiveProfile): { id?: string } {
  const reg = registry();
  const p = profileForGate(profile);
  const cands = gateCandidatesFor(c, p);
  let changed = false;
  for (const cand of cands) {
    const key = gateKeyFor(cand.id, p);
    const st = reg.get(key) ?? { firstSeen: Date.now(), lastSeen: Date.now() };
    st.lastSeen = Date.now(); st.bootstrappedAt = Date.now(); reg.set(key, st);
    changed = true;
  }
  // Write-behind: debounced + async, never sync IO on the call path. Only the
  // bootstrapped markers change here — gate-refusal stamps schedule nothing.
  if (changed) schedulePersistMarkers(persistSnapshot);
  // Fleet half: publish so a call routed to ANOTHER node is not re-refused
  // (fire-and-forget; see bootstrap-registry.ts). Same key as the local marker.
  for (const cand of cands) {
    const key = gateKeyFor(cand.id, p);
    const at = reg.get(key)?.bootstrappedAt;
    if (at) publishBootstrapToFleet(key, at);
  }
  return { id: (c.precise ? c.claudeCode?.id : undefined) ?? cands[0]?.id };
}

/** Tests only: read the REAL registry (not an injected lookup), so persistence
 *  round-trips can be asserted through the same lookup the gate uses. */
export function __registryLookupForTest(id: string): { bootstrappedAt?: number; gateRefusedAt?: number } | undefined {
  return registry().get(id);
}

/** Tests only: simulate a Core restart — fresh in-memory registry state that
 *  reloads from disk on the next access. */
export function __resetBootstrapRegistryForTest(): void {
  REGISTRY.clear();
  registryLoaded = false;
}

function prefixText(result: McpToolResult, note: string): McpToolResult {
  const content = Array.isArray(result.content) ? [...result.content] : [];
  const i = content.findIndex((x: any) => x?.type === 'text');
  if (i >= 0) content[i] = { ...content[i], text: note + (content[i] as any).text } as any;
  else content.unshift({ type: 'text', text: note } as any);
  return { ...result, content } as McpToolResult;
}

/** Enrich a bootstrap result: give the conversation its candidate id(s) back + record bootstrapped. */
export async function enrichBootstrapWithIdentity(result: McpToolResult, profile?: EffectiveProfile): Promise<McpToolResult> {
  try {
    const c = await resolveCallerCandidates();
    const p = profileForGate(profile);
    recordBootstrapped(c, p);
    return prefixText(result, identityHeader(c, p));
  } catch { return result; }
}

// ── bootstrap gate (soft-block once) ────────────────────────────────────────
//
// A playbook-governed tool called by a session that never bootstrapped gets ONE
// refusal carrying the instruction to bootstrap; any later call proceeds. The
// original session-start-routing design (2026-07-25) rejected a per-call nudge
// on latency + wrong-nudge risk — both have since changed shape: the resolver
// is completion-stamped-cached (8s TTL, stale-while-revalidate), and refusing
// only when NO candidate has bootstrapped, at most once per caller, bounds the
// wrong-refusal cost to a single retry round-trip.
//
// Every uncertainty fails OPEN: unknown caller, degraded resolution, resolver
// throw, LM_BOOTSTRAP_GATE=off — the gate exists to reach LLM callers who obey
// refusals, not to be a security boundary (REST callers never see it anyway:
// it lives at the configureMcpServer seam, which only MCP transports cross).

/** Playbook-topic tools the gate deliberately never blocks: the original stdio
 *  plugin surface, called constantly by local hooks/skills where bootstrap has
 *  never been part of the flow. */
export const GATE_EXEMPT_TOOLS: ReadonlySet<string> = new Set(['search', 'detail', 'feedback']);

export interface GateVerdict {
  block: boolean;
  reason: 'disabled' | 'not-covered' | 'exempt' | 'no-identity' | 'degraded' | 'bootstrapped' | 'already-refused' | 'first-offence';
  /** The governing playbook topic, when the tool has one. */
  topic: string | null;
}

/** Pure decision core — exported for tests. `lookup` abstracts the registry. */
export function evaluateBootstrapGate(
  name: string,
  topic: string | null,
  c: CallerCandidates | null | undefined,
  lookup: (id: string) => { bootstrappedAt?: number; gateRefusedAt?: number } | undefined,
  profile?: EffectiveProfile,
): GateVerdict {
  if (!topic) return { block: false, reason: 'not-covered', topic };
  if (GATE_EXEMPT_TOOLS.has(name)) return { block: false, reason: 'exempt', topic };
  if (!c || c.degraded) return { block: false, reason: 'degraded', topic };
  const candidates = gateCandidatesFor(c, profile);
  if (!candidates.length) return { block: false, reason: 'no-identity', topic };
  // Conservative on heuristic identity: if ANY plausible candidate bootstrapped, stay silent.
  // A full bootstrap (bare key) satisfies every profile; a narrowed one only its own key.
  if (candidates.some((x) => satisfyingKeys(x.id, profile).some((k) => lookup(k)?.bootstrappedAt))) return { block: false, reason: 'bootstrapped', topic };
  // Soft-block ONCE per (caller, profile): the refusal is stamped under the call's own key,
  // so with no narrowed profile this is exactly the pre-profile bare-id check.
  if (candidates.some((x) => lookup(gateKeyFor(x.id, profile))?.gateRefusedAt)) return { block: false, reason: 'already-refused', topic };
  return { block: true, reason: 'first-offence', topic };
}

/** Pure — the refusal result. Deliberately does NOT mention that a bare retry
 *  would proceed: the fail-open is a safety property, not an advertised bypass. */
export function buildBootstrapRefusal(name: string, topic: string | null): McpToolResult {
  const lines = [
    `BOOTSTRAP_REQUIRED: this conversation has not called bootstrap() yet, and \`${name}\` is a playbook-governed lm-assist tool.`,
    `Call bootstrap() once (no arguments) FIRST — it loads the playbooks, active surfaces, and routing that prevent wrong-tool calls — then retry \`${name}\`.`,
  ];
  if (topic) lines.push(`This tool's playbook: guide("${topic}").`);
  return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
}

/**
 * The seam hook: null ⇒ proceed with dispatch; a result ⇒ return it INSTEAD of
 * dispatching (checked BEFORE dispatch so a gated write has no side effects).
 * Identity comes from the cached resolver — warm calls are a cache hit.
 */
export async function bootstrapGateCheck(name: string, profile?: EffectiveProfile): Promise<McpToolResult | null> {
  try {
    if ((process.env.LM_BOOTSTRAP_GATE || 'on').toLowerCase() === 'off') return null;
    const { playbookTopicForTool } = require('./tool-topics') as typeof import('./tool-topics');
    const topic = playbookTopicForTool(name);
    if (!topic || GATE_EXEMPT_TOOLS.has(name)) return null;  // skip resolution entirely for uncovered tools
    const p = profileForGate(profile);
    const c = await resolveCallerCandidates();
    const reg = registry();
    const v = evaluateBootstrapGate(name, topic, c, (id) => reg.get(id), p);
    if (!v.block) return null;
    const cands = gateCandidatesFor(c, p);
    // Would-be first offence: ask the FLEET copy first — the conversation may have
    // bootstrapped through another node. A local read of a synced dataset (no
    // network on the call path), paid only here; a hit is merged into the local
    // registry (+ persisted) so the next call is a Map lookup again. Under a narrowed
    // profile both satisfying keys are asked (bare first) — still local reads only.
    for (const cand of cands) {
      for (const key of satisfyingKeys(cand.id, p)) {
        const row = await fleetBootstrappedAt(key);
        if (row) {
          const st = reg.get(key) ?? { firstSeen: Date.now(), lastSeen: Date.now() };
          st.lastSeen = Date.now(); st.bootstrappedAt = st.bootstrappedAt ?? row.bootstrappedAt; reg.set(key, st);
          schedulePersistMarkers(persistSnapshot);
          return null;
        }
      }
    }
    // Stamp EVERY candidate so the retry finds the refusal even if heuristic
    // resolution flips to the other candidate between the two calls. Stamped under
    // the call's own key, so the soft-block is once per (caller, profile).
    for (const cand of cands) {
      const key = gateKeyFor(cand.id, p);
      const st = reg.get(key) ?? { firstSeen: Date.now(), lastSeen: Date.now() };
      st.lastSeen = Date.now(); st.gateRefusedAt = Date.now(); reg.set(key, st);
    }
    return buildBootstrapRefusal(name, v.topic);
  } catch { return null; }  // the gate must never break a call
}

function pretty(v: unknown): string { return JSON.stringify(v, null, 2); }

async function getNodeClusterInfo(): Promise<{ cluster: string; otherClusters?: Array<{ name: string; description?: string; status?: string }> }> {
  try {
    const { getMyCluster } = require('../cluster/cluster-config') as typeof import('../cluster/cluster-config');
    const myCluster = getMyCluster();
    const result: { cluster: string; otherClusters?: Array<{ name: string; description?: string; status?: string }> } = { cluster: myCluster };
    // Populate otherClusters from the data service (guarded so errors don't throw).
    try {
      const { getClusterMeta } = require('../cluster/cluster-store') as typeof import('../cluster/cluster-store');
      const allMetas = await getClusterMeta();
      const others = allMetas.filter((m) => m.name !== myCluster);
      if (others.length > 0) {
        result.otherClusters = others.map((m) => ({
          name: m.name,
          ...(m.description !== undefined && { description: m.description }),
          ...(m.status !== undefined && { status: m.status }),
        }));
      }
    } catch { /* data service not enabled or error — otherClusters remains absent */ }
    return result;
  } catch { return { cluster: 'default' }; }
}

/**
 * session_status's `profile` field (spec 2026-09-23 §6) — present ONLY when the profile must be
 * named (a pin, known or not, or a narrowed node default). Absent in the shipped case (no pin,
 * node default `admin`) so that output stays byte-identical. `nodeDefault` is injectable for
 * tests; the live read is the 1.5 s-cached profile file (session_status is not a hot path).
 */
export function sessionStatusProfile(
  p: EffectiveProfile | undefined,
  nodeDefault?: string,
): Record<string, unknown> | undefined {
  if (!shouldNameProfile(p)) return undefined;
  return {
    effective: p.name,
    source: p.source,
    ...(p.pin != null ? { pin: safePin(p.pin) } : {}),
    ...(p.unknownPin
      ? {
          unknownPin: true,
          note: 'The requested profile is not defined on this node (a typo, or a name newer than this build) — the node default is served.',
        }
      : {}),
    nodeDefault: nodeDefault ?? activeProfileName(),
  };
}

async function handleSessionStatus(_args: Record<string, unknown>): Promise<McpToolResult> {
  const c = await resolveCallerCandidates();
  const clusterInfo = await getNodeClusterInfo();
  // The connector's EFFECTIVE profile: the request context's (set by HTTP /mcp, by Core's
  // /mcp-call for a stdio server, and by a pinned stdio process), else — an entry point that
  // predates pins — the node default, which is what that call is served. No pin + default
  // admin ⇒ no field and the legacy identity block.
  const ep: EffectiveProfile = currentEffectiveProfile() ?? { name: activeProfileName(), source: 'node-default' };
  const bootstrapped = (id?: string) => (id ? isBootstrappedFor(id, ep) : false);
  const profile = sessionStatusProfile(ep);
  const profileField = profile ? { profile } : {};
  const isGemini = ep.name === 'gemini';
  const agField = c.antigravity
    ? { antigravitySession: { ...c.antigravity, bootstrapped: bootstrapped(c.antigravity.id) } }
    : {};
  const gwField = c.geminiWeb
    ? { geminiWebConversation: { ...c.geminiWeb, bootstrapped: bootstrapped(c.geminiWeb.id) } }
    : {};
  const obj = isGemini ? {
    note: 'Profile `gemini` — showing Gemini & Antigravity surface candidates (Claude surfaces excluded).',
    antigravitySession: c.antigravity ? { ...c.antigravity, bootstrapped: bootstrapped(c.antigravity.id) } : 'none recent',
    geminiWebConversation: c.geminiWeb ? { ...c.geminiWeb, bootstrapped: bootstrapped(c.geminiWeb.id) } : 'none cached',
    bootstrapped: gateCandidatesFor(c, ep).some((cand) => bootstrapped(cand.id)),
    ...clusterInfo,
    ...profileField,
    howTo: 'If you have not bootstrapped, call bootstrap() once to load all lm-assist capabilities.',
  } : c.precise && c.claudeCode ? {
    note: 'PRECISE: this MCP call carried a tool-call id (_meta["claudecode/toolUseId"]) that matched the calling conversation exactly — no guessing.',
    callerType: 'claude-code',
    claudeCodeSession: { ...c.claudeCode, matchedBy: 'tool-call-id', bootstrapped: bootstrapped(c.claudeCode.id) },
    ...agField,
    ...gwField,
    ...clusterInfo,
    ...profileField,
    howTo: 'If you have not bootstrapped, call bootstrap() once to load all lm-assist capabilities.',
  } : {
    note: 'No tool-call id on this call. These are the most-recently-active candidates resolved from the node APIs — PICK the one matching your runtime (claude.ai conversation vs Claude Code session). Heuristic by recency.',
    claudeAiConversation: c.claudeAi ? { ...c.claudeAi, bootstrapped: bootstrapped(c.claudeAi.id) } : 'unavailable (claude.ai not configured on this node)',
    claudeCodeSession: c.claudeCode ? { ...c.claudeCode, bootstrapped: bootstrapped(c.claudeCode.id) } : 'none recent',
    ...agField,
    ...gwField,
    ...clusterInfo,
    ...profileField,
    howTo: 'If you have not bootstrapped, call bootstrap() once to load all lm-assist capabilities.',
  };
  // Lead with the fleet/connector identity so a conversation knows WHICH fleet — and, when it
  // matters, which PROFILE — it is on.
  return { content: [{ type: 'text', text: fleetIdentity(ep) + '\n\n' + pretty(obj) }] };
}

export const SESSION_STATUS_TOOL_DEFS = [
  {
    name: 'session_status',
    description:
      'Report WHICH conversation/session is driving this MCP call (so a conversation can learn its own id) and whether it has bootstrapped. Under the `gemini` profile, returns Gemini Web & Antigravity candidates (Claude surfaces excluded). Under Claude/default profiles, pins the exact Claude Code session when `claudecode/toolUseId` is tagged, or returns the most-recent `claude.ai` conversation and Claude Code session candidates so you pick the one matching your runtime. Read-only.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object' as const, properties: {}, required: [] as string[] },
  },
] as const;

export const SESSION_STATUS_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  session_status: handleSessionStatus,
};
