/**
 * Cross-Gemini & Antigravity Execution Task System REST routes (`/gemini-tasks/*`).
 *
 * Follows the `backlog.routes.ts` idiom:
 *  - Pure port-injected handlers returning `{ success, data | error }` envelopes.
 *  - Reads are local (fleet replica; NEVER create the dataset).
 *  - Writes are origin-anchored via `realOriginAnchor('gemini-tasks')` + `_originHop`.
 *  - Strict write-own-only `POST /gemini-tasks/:id/report` returns HTTP 403 on `OWNER_MISMATCH`.
 *  - Privileged `POST /gemini-tasks/:id/raw` is for scheduler/operator raw updates.
 */
import type { RouteHandler, RouteContext } from '../index';
import { wrapResponse, wrapError } from '../../api/helpers';
import {
  GEMINI_TASKS_DATASET,
  claimGeminiTask,
  createGeminiTask,
  getGeminiTaskDoc,
  linkGeminiTaskDep,
  listGeminiTaskDocs,
  pickAndClaimNextTask,
  rawUpdateGeminiTask,
  removeGeminiTask,
  reportGeminiTask,
  rollbackGeminiTask,
  unlinkGeminiTaskDep,
  type ClaimInfo,
  type GeminiTasksPort,
  type RawTaskUpdateInput,
  type TaskSelfReport,
} from '../../gemini-tasks/store';
import {
  DEFAULT_CONNECTOR_MENTION,
  GEMINI_TASK_DEP_KINDS,
  GEMINI_TASK_DEP_REQUIRED,
  GEMINI_TASK_MODES,
  buildGeminiTaskGraph,
  buildGeminiTaskLaunchPrompt,
  computeTaskReadiness,
  normalizeDepKind,
  normalizeDependencies,
  normalizeProgressState,
  normalizeResumeStrategy,
  normalizeRuntime,
  normalizeStringList,
  normalizeStuckReason,
  normalizeSubTasks,
  normalizeTags,
  normalizeTargetRuntime,
  normalizeTaskPriority,
  normalizeTaskStatus,
  toApiTask,
  toListRow,
  validateGeminiTaskId,
  validateRequestId,
  type GeminiTaskDepKind,
  type GeminiTaskDepRequired,
  type GeminiTaskDoc,
  type GeminiTaskMode,
  type GeminiTaskRuntime,
  type GeminiTaskState,
} from '../../gemini-tasks/model';
import {
  ACCOUNT_ROLE_POLICIES,
  DEFAULT_CAPACITY_POLICY,
  KNOWN_ACCOUNT_ROLES,
  evaluateAntigravityAccounts,
  evaluateGeminiAccounts,
  normalizeAccountRole,
  sortAccountCandidates,
  type CapacityPolicy,
} from '../../gemini-tasks/capacity';
import {
  createLiveSchedulerDeps,
  runGeminiTaskSchedulerTick,
  type GeminiTaskSchedulerConfig,
} from '../../gemini-tasks/scheduler-engine';
import { coarseActor, type MissionActor } from '../../mission/mission-model';
import { thisNode } from '../../mission/mission-store';
import { resolveMcpActor } from '../../mission/mission-actor';
import { actorFromCandidates } from './backlog.routes';
import { resolveCallerCandidates } from '../../mcp-server/mcp-session-resolver';
import { anchorToOrigin, realOriginAnchor, type OriginAnchorDeps } from './origin-anchor';
import { stripRoutingKeys } from './transport-keys';

interface Envelope {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string; data?: unknown };
  httpStatus?: number;
}

const ok = <T>(data: T): Envelope => ({ success: true, data });
const fail = (code: string, message: string, httpStatus?: number, data?: unknown): Envelope => ({
  success: false,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
  ...(httpStatus !== undefined ? { httpStatus } : {}),
});

const ANCHOR_LABEL = 'gemini-tasks';

export function realGeminiTasksOriginAnchor(): OriginAnchorDeps {
  return realOriginAnchor(GEMINI_TASKS_DATASET);
}

/**
 * Gemini-safe actor attribution (never cross-attributes `gemini` profile callers
 * to stale Claude sessions). Consumes `_actor`.
 */
export async function taskActorFor(b: Record<string, unknown>): Promise<MissionActor> {
  const hint = b._actor as { channel?: string; toolUseId?: string | null; profile?: string | null } | undefined;
  delete b._actor;
  const now = Date.now();
  const node = thisNode();
  if (hint && hint.channel === 'mcp') {
    if (hint.profile === 'gemini') {
      const explicitId = typeof b.conversationId === 'string' && b.conversationId.trim()
        ? b.conversationId.trim()
        : typeof b.sessionId === 'string' && b.sessionId.trim()
          ? b.sessionId.trim()
          : '';
      const isAg = typeof b.runtime === 'string' && b.runtime.startsWith('antigravity');
      if (isAg && explicitId) {
        return { kind: 'antigravity-session', id: explicitId, node, channel: 'mcp', toolUseId: null, at: now };
      }
      return {
        kind: 'gemini-conversation',
        id: explicitId || 'gemini',
        node,
        channel: 'mcp',
        label: 'Gemini',
        toolUseId: null,
        at: now,
      };
    }
    const resolved = await resolveMcpActor(hint.toolUseId, node, now);
    if (resolved.kind !== 'user') return resolved;
    try {
      const fallback = actorFromCandidates(await resolveCallerCandidates(), node, now);
      if (fallback) return fallback;
    } catch { /* best effort */ }
    return resolved;
  }
  return coarseActor('api', node, now);
}

const codeOf = (e: unknown): string => (e as { code?: string }).code ?? 'INVALID_INPUT';
const msgOf = (e: unknown): string => (e as Error).message;
const dataOf = (e: unknown): unknown => (e as { data?: unknown }).data;

function coerced<T>(raw: unknown, norm: (v: unknown) => T | null): T {
  return (norm(raw) ?? raw) as T;
}

function parseMode(raw: unknown): GeminiTaskMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim().toLowerCase();
  if ((GEMINI_TASK_MODES as readonly string[]).includes(s)) return s as GeminiTaskMode;
  return raw as GeminiTaskMode;
}

function statusForError(code: string): number | undefined {
  if (code === 'OWNER_MISMATCH' || code === 'REQUIRED_SUBTASK_PROTECTED') return 403;
  if (code === 'NOT_FOUND' || code === 'DEPENDENCY_NOT_FOUND' || code === 'SUBTASK_DEPENDENCY_NOT_FOUND') return 404;
  if (
    code === 'ALREADY_ASSIGNED' ||
    code === 'EXCLUSIVE_CONFLICT' ||
    code === 'CYCLE_DETECTED' ||
    code === 'ID_COLLISION' ||
    code === 'SUBTASKS_INCOMPLETE' ||
    code === 'SUBTASK_DEPENDENCIES_UNMET' ||
    code === 'SUBTASK_CYCLE_DETECTED' ||
    code === 'SUBTASK_SELF_DEPENDENCY'
  ) {
    return 409;
  }
  return undefined;
}

function parseJsonArrayArg(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.startsWith('[')) {
      try {
        return JSON.parse(s);
      } catch {
        return raw;
      }
    }
  }
  return raw;
}

// ── Reads (local replica; NEVER create dataset) ────────────────────────────

export async function handleGeminiTaskList(
  q: Record<string, string>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }
  const includeRemoved = q.includeRemoved === 'true';
  const readyOnly = q.readyOnly === 'true';
  const wantStatus = q.status ? (normalizeTaskStatus(q.status) ?? q.status) : '';
  const wantRuntime = q.runtime ? q.runtime.trim().toLowerCase() : '';
  const wantAccount = q.account ? q.account.trim().toLowerCase() : '';
  const wantRole = q.accountRole || q.role ? normalizeAccountRole(q.accountRole || q.role) : '';
  const wantProject = q.project ? q.project.trim().toLowerCase() : '';
  const wantTag = q.tag ? q.tag.trim().toLowerCase() : '';

  const allRows = docs
    .filter((d) => includeRemoved || !d.removed)
    .map((d) => toListRow(d, docs));

  const filtered = allRows
    .filter((r) => !wantStatus || r.status === wantStatus)
    .filter((r) => !readyOnly || r.ready)
    .filter((r) => {
      if (!wantRuntime) return true;
      return r.assignment?.runtime === wantRuntime || r.targetRuntime === wantRuntime;
    })
    .filter((r) => {
      if (!wantAccount) return true;
      const assigned = (r.assignment?.account || '').toLowerCase();
      const preferred = (r.preferredAccount || '').toLowerCase();
      return assigned.includes(wantAccount) || preferred.includes(wantAccount);
    })
    .filter((r) => !wantRole || (r.accountRole || '') === wantRole)
    .filter((r) => {
      if (!wantProject) return true;
      return r.project.toLowerCase().includes(wantProject) || r.repo.toLowerCase().includes(wantProject);
    })
    .filter((r) => !wantTag || r.tags.includes(wantTag))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const nonRemoved = allRows.filter((r) => !r.removed);
  return ok({
    items: filtered,
    counts: {
      shown: filtered.length,
      total: docs.length,
      removed: docs.filter((d) => d.removed).length,
      pending: nonRemoved.filter((r) => r.status === 'pending').length,
      ready: nonRemoved.filter((r) => r.ready).length,
      blocked: nonRemoved.filter((r) => r.status === 'blocked' || (r.status === 'pending' && !r.ready)).length,
      running: nonRemoved.filter((r) => r.status === 'running').length,
      waiting: nonRemoved.filter((r) => r.status === 'waiting_for_user').length,
      completed: nonRemoved.filter((r) => r.status === 'completed').length,
      failed: nonRemoved.filter((r) => r.status === 'failed').length,
    },
  });
}

export async function handleGeminiTaskGraph(
  q: Record<string, string>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }
  return ok(buildGeminiTaskGraph(docs, { includeRemoved: q.includeRemoved === 'true' }));
}

export async function handleGeminiTaskGet(
  id: string,
  q: Record<string, string>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }
  const doc = docs.find((d) => d.name === id) ?? (await getGeminiTaskDoc(id, port).catch(() => null));
  if (!doc) return fail('NOT_FOUND', `no task "${id}"`, 404);
  const includeHistory = q.includeHistory === 'true';
  const updatesLimitRaw = q.updatesLimit ? parseInt(q.updatesLimit, 10) : NaN;
  const updatesLimit = Number.isFinite(updatesLimitRaw) && updatesLimitRaw > 0 ? updatesLimitRaw : undefined;
  return ok({ item: toApiTask(doc, docs, { includeHistory, updatesLimit }) });
}

export async function handleGeminiTaskHistory(id: string, port?: GeminiTasksPort): Promise<Envelope> {
  let doc: GeminiTaskDoc | null = null;
  try {
    doc = await getGeminiTaskDoc(id, port);
  } catch {
    doc = null;
  }
  if (!doc) return fail('NOT_FOUND', `no task "${id}"`, 404);
  const api = toApiTask(doc, [doc], { includeHistory: true });
  return ok({
    id,
    rev: doc.rev,
    history: [...((api as { history?: unknown[] }).history ?? [])].reverse(),
  });
}

export async function handleGeminiTaskCapacity(
  q: Record<string, string>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }
  const deps = createLiveSchedulerDeps(port);
  const [geminiRaw, agRaw] = await Promise.all([
    deps.discoverGeminiAccounts ? deps.discoverGeminiAccounts() : Promise.resolve([]),
    deps.discoverAntigravityAccounts ? deps.discoverAntigravityAccounts() : Promise.resolve([]),
  ]);

  let policy: Partial<CapacityPolicy> = { ...DEFAULT_CAPACITY_POLICY };
  try {
    const { getScheduledJobs } = require('../../scheduler/scheduled-jobs') as typeof import('../../scheduler/scheduled-jobs');
    const job = getScheduledJobs().getJob('gemini-task-scheduler');
    if (job?.config) {
      policy = {
        maxConcurrentPerAccount: Number(job.config.maxConcurrentPerAccount) || DEFAULT_CAPACITY_POLICY.maxConcurrentPerAccount,
        maxFiveHourUsedPct: Number(job.config.maxFiveHourUsedPct) || DEFAULT_CAPACITY_POLICY.maxFiveHourUsedPct,
        maxWeeklyUsedPct: Number(job.config.maxWeeklyUsedPct) || DEFAULT_CAPACITY_POLICY.maxWeeklyUsedPct,
        maxDailyUsedPct: Number(job.config.maxDailyUsedPct) || DEFAULT_CAPACITY_POLICY.maxDailyUsedPct,
      };
    }
  } catch { /* use defaults */ }

  // Optional live refresh of usage for connected local accounts when `?refresh=1`
  if (q.refresh === '1' || q.refresh === 'true') {
    try {
      const { geminiWebCdpAction } = require('../../utils/gemini-web-cdp') as typeof import('../../utils/gemini-web-cdp');
      await Promise.all(
        geminiRaw
          .filter((a) => a.enabled !== false && a.loggedIn && a.node === thisNode())
          .map(async (a) => {
            const u = await geminiWebCdpAction('usage', { account: a.profile, cacheOnly: false }).catch(() => null);
            if (u?.ok) {
              a.cachedUsage = { lastUpdated: new Date().toISOString(), data: u.data };
            }
          }),
      );
    } catch { /* best-effort refresh */ }
  }

  const gemini = sortAccountCandidates(evaluateGeminiAccounts(geminiRaw, docs, policy));
  const antigravityWeb = sortAccountCandidates(evaluateAntigravityAccounts(agRaw, docs, policy));

  return ok({
    policy,
    knownRoles: KNOWN_ACCOUNT_ROLES,
    rolePolicies: ACCOUNT_ROLE_POLICIES,
    gemini,
    antigravityWeb,
    totals: {
      geminiAccounts: gemini.length,
      geminiEligible: gemini.filter((c) => c.eligible).length,
      antigravityAccounts: antigravityWeb.length,
      antigravityEligible: antigravityWeb.filter((c) => c.eligible).length,
      activeTasks: docs.filter((d) => !d.removed && (d.status === 'running' || d.status === 'waiting_for_user')).length,
      readyPendingTasks: docs.filter((d) => !d.removed && d.status === 'pending' && computeTaskReadiness(d, docs).ready).length,
    },
  });
}

export async function handleGeminiTaskOverview(
  q: Record<string, string>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }

  let scheduler: {
    enabled: boolean;
    dryRun: boolean;
    intervalMinutes: number;
    autoResumeStuck: boolean;
    maxConcurrentTotal: number;
    maxConcurrentPerAccount: number;
    maxFiveHourUsedPct: number;
    maxWeeklyUsedPct: number;
    staleReportMinutes: number;
    stuckIdleMinutes: number;
    lastRunAt: string | null;
    lastStatus: string | null;
    lastResult: string | null;
    isRunning: boolean;
    lastRealtimeDispatchAt?: string | null;
    realtimeDispatchCount?: number;
    lastTriggerReason?: string | null;
    isDispatching?: boolean;
  } | null = null;
  let policy: Partial<CapacityPolicy> = { ...DEFAULT_CAPACITY_POLICY };
  let maxConcurrentTotal = 3;

  try {
    const { getScheduledJobs } = require('../../scheduler/scheduled-jobs') as typeof import('../../scheduler/scheduled-jobs');
    const job = getScheduledJobs().getJob('gemini-task-scheduler');
    if (job) {
      const cfg = (job.config || {}) as Record<string, unknown>;
      maxConcurrentTotal = Number(cfg.maxConcurrentTotal) || 3;
      policy = {
        maxConcurrentPerAccount: Number(cfg.maxConcurrentPerAccount) || DEFAULT_CAPACITY_POLICY.maxConcurrentPerAccount,
        maxFiveHourUsedPct: Number(cfg.maxFiveHourUsedPct) || DEFAULT_CAPACITY_POLICY.maxFiveHourUsedPct,
        maxWeeklyUsedPct: Number(cfg.maxWeeklyUsedPct) || DEFAULT_CAPACITY_POLICY.maxWeeklyUsedPct,
        maxDailyUsedPct: Number(cfg.maxDailyUsedPct) || DEFAULT_CAPACITY_POLICY.maxDailyUsedPct,
      };
      let realtime: ReturnType<typeof import('../../scheduler/gemini-task-scheduler').getRealtimeGeminiTaskDispatcherStatus> = null;
      try {
        const { getRealtimeGeminiTaskDispatcherStatus } =
          require('../../scheduler/gemini-task-scheduler') as typeof import('../../scheduler/gemini-task-scheduler');
        realtime = getRealtimeGeminiTaskDispatcherStatus();
      } catch { /* optional in unit tests */ }
      scheduler = {
        enabled: !!job.enabled,
        dryRun: cfg.dryRun !== false,
        intervalMinutes: Number(job.intervalMinutes) || 3,
        autoResumeStuck: cfg.autoResumeStuck !== false,
        maxConcurrentTotal,
        maxConcurrentPerAccount: policy.maxConcurrentPerAccount ?? DEFAULT_CAPACITY_POLICY.maxConcurrentPerAccount,
        maxFiveHourUsedPct: policy.maxFiveHourUsedPct ?? DEFAULT_CAPACITY_POLICY.maxFiveHourUsedPct,
        maxWeeklyUsedPct: policy.maxWeeklyUsedPct ?? DEFAULT_CAPACITY_POLICY.maxWeeklyUsedPct,
        staleReportMinutes: Number(cfg.staleReportMinutes) || 10,
        stuckIdleMinutes: Number(cfg.stuckIdleMinutes) || 15,
        lastRunAt: job.lastRunAt ?? null,
        lastStatus: job.lastStatus ?? null,
        lastResult: job.lastResult ?? null,
        isRunning: !!job.isRunning,
        ...(realtime
          ? {
              lastRealtimeDispatchAt: realtime.lastRealtimeDispatchAt,
              realtimeDispatchCount: realtime.realtimeDispatchCount,
              lastTriggerReason: realtime.lastTriggerReason,
              isDispatching: realtime.isDispatching,
            }
          : {}),
      };
    }
  } catch { /* scheduler optional in unit tests */ }

  const deps = createLiveSchedulerDeps(port);
  const [geminiRaw, agRaw] = await Promise.all([
    deps.discoverGeminiAccounts ? deps.discoverGeminiAccounts().catch(() => []) : Promise.resolve([]),
    deps.discoverAntigravityAccounts ? deps.discoverAntigravityAccounts().catch(() => []) : Promise.resolve([]),
  ]);

  if (q.refresh === '1' || q.refresh === 'true') {
    try {
      const { geminiWebCdpAction } = require('../../utils/gemini-web-cdp') as typeof import('../../utils/gemini-web-cdp');
      await Promise.all(
        geminiRaw
          .filter((a) => a.enabled !== false && a.loggedIn && a.node === thisNode())
          .map(async (a) => {
            const u = await geminiWebCdpAction('usage', { account: a.profile, cacheOnly: false }).catch(() => null);
            if (u?.ok) {
              a.cachedUsage = { lastUpdated: new Date().toISOString(), data: u.data };
            }
          }),
      );
    } catch { /* best-effort live refresh */ }
  }

  const geminiEval = sortAccountCandidates(evaluateGeminiAccounts(geminiRaw, docs, policy));
  const agEval = sortAccountCandidates(evaluateAntigravityAccounts(agRaw, docs, policy));

  const remPct = (used: number | null | undefined): number | null =>
    typeof used === 'number' && Number.isFinite(used) ? Math.round(Math.max(0, Math.min(100, 100 - used)) * 100) / 100 : null;

  const gemini = geminiEval.map((a) => ({
    profile: a.profile,
    label: a.label ?? null,
    roles: a.roles,
    reservedForMaster: a.reservedForMaster,
    allowFullUsage: a.allowFullUsage,
    effectiveLimits: a.effectiveLimits,
    eligible: a.eligible,
    active: a.activeTaskCount,
    fiveHourRemPct: remPct(a.usage?.fiveHourlyUsedPct),
    fiveHourUsedPct: a.usage?.fiveHourlyUsedPct ?? null,
    fiveHourResetAt: a.usage?.fiveHourlyRefreshAt ?? null,
    weeklyRemPct: remPct(a.usage?.weeklyUsedPct),
    weeklyUsedPct: a.usage?.weeklyUsedPct ?? null,
    weeklyResetAt: a.usage?.weeklyRefreshAt ?? null,
    headroomPct: a.headroomPct,
    lastUpdated: a.usage?.lastUpdated ?? null,
    reasons: a.reasons,
  }));

  const antigravityWeb = agEval.map((a) => ({
    profile: a.profile,
    eligible: a.eligible,
    active: a.activeTaskCount,
    fiveHourRemPct: remPct(a.usage?.fiveHourlyUsedPct),
    fiveHourUsedPct: a.usage?.fiveHourlyUsedPct ?? null,
    weeklyRemPct: remPct(a.usage?.weeklyUsedPct),
    weeklyUsedPct: a.usage?.weeklyUsedPct ?? null,
    weeklyResetAt: a.usage?.weeklyRefreshAt ?? null,
    headroomPct: a.headroomPct,
    lastUpdated: a.usage?.lastUpdated ?? null,
    reasons: a.reasons,
  }));

  const includeRemoved = q.includeRemoved === 'true';
  const rawLimit = q.limit ? parseInt(q.limit, 10) : 25;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 25;

  const allRows = docs
    .filter((d) => includeRemoved || !d.removed)
    .map((d) => toListRow(d, docs));
  const nonRemoved = docs
    .filter((d) => !d.removed)
    .map((d) => toListRow(d, docs));

  const statusRank = (r: ReturnType<typeof toListRow>): number => {
    if (r.stuckReason && r.stuckReason !== 'none') return 0;
    if (r.status === 'running' || r.status === 'waiting_for_user') return 1;
    if (r.status === 'pending' && r.ready) return 2;
    if (r.status === 'blocked' || (r.status === 'pending' && !r.ready)) return 3;
    if (r.status === 'failed') return 4;
    return 5;
  };
  const priorityRank: Record<string, number> = { critical: 0, high: 1, med: 2, low: 3 };

  const sortedRows = [...allRows].sort((a, b) => {
    const sr = statusRank(a) - statusRank(b);
    if (sr !== 0) return sr;
    const pr = (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
    if (pr !== 0) return pr;
    return b.updatedAt - a.updatedAt;
  });

  const tasks = sortedRows.slice(0, limit).map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    priority: r.priority,
    ready: r.ready,
    phase: r.phase,
    progressPct: r.progressPct,
    project: r.project,
    repo: r.repo,
    targetRuntime: r.targetRuntime,
    accountRole: r.accountRole || '',
    parallelGroup: r.parallelGroup,
    exclusiveKey: r.exclusiveKey,
    tags: r.tags,
    account: r.assignment?.account ?? null,
    runtime: r.assignment?.runtime ?? null,
    steps: r.subtaskSummary && r.subtaskSummary.total > 0
      ? `${r.subtaskSummary.completed}/${r.subtaskSummary.total}`
      : null,
    requiredRemaining: r.subtaskSummary?.requiredRemaining ?? 0,
    keyPending: (r.keySubtasks ?? []).filter((k) => k.status !== 'completed' && k.status !== 'skipped').map((k) => k.title),
    blockedByIds: r.blockedByIds,
    stuckReason: r.stuckReason,
    progressState: r.progressState,
    resumable: r.resumable,
  }));

  const activeCount = nonRemoved.filter((r) => r.status === 'running' || r.status === 'waiting_for_user').length;
  const readyRows = nonRemoved
    .filter((r) => r.status === 'pending' && r.ready)
    .sort((a, b) => (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2) || a.createdAt - b.createdAt);
  const bestGem = geminiEval.find((a) => a.eligible) ?? null;

  // Lightweight session counts only (no raw session list)
  let sessionsTotal = 0;
  let sessionsTracked = 0;
  const activeConvIds = new Set<string>();
  const activeSessIds = new Set<string>();
  for (const d of docs) {
    if (d.removed) continue;
    if (d.assignment?.conversationId) activeConvIds.add(d.assignment.conversationId);
    if (d.assignment?.sessionId) activeSessIds.add(d.assignment.sessionId);
  }
  try {
    const { readCachedBootstrapSnapshots } =
      require('../../utils/gemini-antigravity-cache') as typeof import('../../utils/gemini-antigravity-cache');
    for (const snap of readCachedBootstrapSnapshots(15)) {
      for (const c of snap.geminiConversations?.conversations ?? []) {
        if (!c.id) continue;
        sessionsTotal++;
        if (activeConvIds.has(c.id)) sessionsTracked++;
      }
      for (const s of snap.antigravitySessions?.sessions ?? []) {
        const sid = s.convId || s.href || '';
        if (!sid) continue;
        sessionsTotal++;
        if (activeSessIds.has(sid) || activeConvIds.has(sid)) sessionsTracked++;
      }
    }
  } catch { /* cache optional */ }
  try {
    const { listAntigravitySessions } = require('../../antigravity') as typeof import('../../antigravity');
    const local = listAntigravitySessions({ scope: '3d', app: 'all', includeSubagents: false, limit: 20 });
    for (const s of local.sessions) {
      sessionsTotal++;
      if (activeSessIds.has(s.id)) sessionsTracked++;
    }
  } catch { /* local antigravity optional */ }

  return ok({
    scheduler,
    counts: {
      total: docs.length,
      active: nonRemoved.length,
      pending: nonRemoved.filter((r) => r.status === 'pending').length,
      ready: readyRows.length,
      blocked: nonRemoved.filter((r) => r.status === 'blocked' || (r.status === 'pending' && !r.ready)).length,
      running: nonRemoved.filter((r) => r.status === 'running').length,
      waiting: nonRemoved.filter((r) => r.status === 'waiting_for_user').length,
      completed: nonRemoved.filter((r) => r.status === 'completed').length,
      failed: nonRemoved.filter((r) => r.status === 'failed').length,
      stuck: nonRemoved.filter((r) => r.stuckReason && r.stuckReason !== 'none').length,
      removed: docs.filter((d) => d.removed).length,
    },
    accounts: {
      gemini,
      antigravityWeb,
    },
    tasks,
    nextDispatch: {
      openSlots: Math.max(0, maxConcurrentTotal - activeCount),
      maxConcurrentTotal,
      readyCount: readyRows.length,
      candidates: readyRows.slice(0, 5).map((r) => ({
        id: r.id,
        title: r.title,
        priority: r.priority,
        targetRuntime: r.targetRuntime,
      })),
      bestGeminiAccount: bestGem
        ? { profile: bestGem.profile, label: bestGem.label ?? null, headroomPct: bestGem.headroomPct }
        : null,
    },
    sessions: {
      total: sessionsTotal,
      tracked: sessionsTracked,
      untracked: Math.max(0, sessionsTotal - sessionsTracked),
    },
  });
}

export async function handleGeminiTaskActiveSessions(port?: GeminiTasksPort): Promise<Envelope> {
  let docs: GeminiTaskDoc[] = [];
  try {
    docs = await listGeminiTaskDocs(port);
  } catch {
    docs = [];
  }

  const byConvId = new Map<string, GeminiTaskDoc>();
  const bySessionId = new Map<string, GeminiTaskDoc>();
  for (const d of docs) {
    if (d.removed) continue;
    if (d.assignment?.conversationId) byConvId.set(d.assignment.conversationId, d);
    if (d.assignment?.sessionId) bySessionId.set(d.assignment.sessionId, d);
  }

  const sessions: Array<{
    runtime: GeminiTaskRuntime;
    id: string;
    title: string;
    account: string | null;
    project: string | null;
    machine: string | null;
    updatedAt: string | null;
    status: string | null;
    trackedByTaskId: string | null;
    trackedByTaskTitle: string | null;
    trackedByTaskStatus: string | null;
  }> = [];

  try {
    const { readCachedBootstrapSnapshots } =
      require('../../utils/gemini-antigravity-cache') as typeof import('../../utils/gemini-antigravity-cache');
    for (const snap of readCachedBootstrapSnapshots(15)) {
      if (snap.geminiConversations) {
        for (const c of snap.geminiConversations.conversations) {
          if (!c.id) continue;
          const t = byConvId.get(c.id);
          sessions.push({
            runtime: 'gemini-task',
            id: c.id,
            title: c.title || '(untitled)',
            account: snap.profile || snap.email || snap.accountKey,
            project: null,
            machine: thisNode(),
            updatedAt: c.updatedAt || snap.geminiConversations.lastUpdated,
            status: null,
            trackedByTaskId: t?.name ?? null,
            trackedByTaskTitle: t?.title ?? null,
            trackedByTaskStatus: t?.status ?? null,
          });
        }
      }
      if (snap.antigravitySessions) {
        for (const s of snap.antigravitySessions.sessions) {
          const sid = s.convId || s.href || '';
          if (!sid) continue;
          const t = bySessionId.get(sid) || byConvId.get(sid);
          sessions.push({
            runtime: 'antigravity-web',
            id: sid,
            title: s.title || '(untitled)',
            account: snap.profile || snap.email || snap.accountKey,
            project: s.project ?? null,
            machine: s.machine ?? null,
            updatedAt: snap.antigravitySessions.lastUpdated,
            status: null,
            trackedByTaskId: t?.name ?? null,
            trackedByTaskTitle: t?.title ?? null,
            trackedByTaskStatus: t?.status ?? null,
          });
        }
      }
    }
  } catch { /* cache optional */ }

  try {
    const { listAntigravitySessions } = require('../../antigravity') as typeof import('../../antigravity');
    const local = listAntigravitySessions({ scope: '3d', app: 'all', includeSubagents: false, limit: 20 });
    for (const s of local.sessions) {
      const t = bySessionId.get(s.id);
      sessions.push({
        runtime: 'antigravity-local',
        id: s.id,
        title: s.title || '(untitled)',
        account: null,
        project: s.repo || s.project || null,
        machine: thisNode(),
        updatedAt: s.lastModifiedAt ?? null,
        status: s.status ?? null,
        trackedByTaskId: t?.name ?? null,
        trackedByTaskTitle: t?.title ?? null,
        trackedByTaskStatus: t?.status ?? null,
      });
    }
  } catch { /* local antigravity optional */ }

  return ok({
    sessions,
    counts: {
      total: sessions.length,
      tracked: sessions.filter((s) => s.trackedByTaskId !== null).length,
      untracked: sessions.filter((s) => s.trackedByTaskId === null).length,
    },
  });
}

export async function handleGeminiTaskSchedulerStatus(): Promise<Envelope> {
  try {
    const { getScheduledJobs } = require('../../scheduler/scheduled-jobs') as typeof import('../../scheduler/scheduled-jobs');
    const job = getScheduledJobs().getJob('gemini-task-scheduler');
    if (!job) return fail('NOT_FOUND', 'gemini-task-scheduler job not registered', 404);
    let realtime: ReturnType<typeof import('../../scheduler/gemini-task-scheduler').getRealtimeGeminiTaskDispatcherStatus> = null;
    try {
      const { getRealtimeGeminiTaskDispatcherStatus } =
        require('../../scheduler/gemini-task-scheduler') as typeof import('../../scheduler/gemini-task-scheduler');
      realtime = getRealtimeGeminiTaskDispatcherStatus();
    } catch { /* optional */ }
    return ok({ job, realtime });
  } catch (e) {
    return fail('SCHEDULER_UNAVAILABLE', msgOf(e), 500);
  }
}

export async function handleGeminiTaskSchedulerRun(
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
): Promise<Envelope> {
  try {
    let baseCfg: GeminiTaskSchedulerConfig = {};
    try {
      const { getScheduledJobs } = require('../../scheduler/scheduled-jobs') as typeof import('../../scheduler/scheduled-jobs');
      const job = getScheduledJobs().getJob('gemini-task-scheduler');
      if (job?.config) baseCfg = { ...(job.config as GeminiTaskSchedulerConfig) };
    } catch { /* use defaults */ }

    const modeRaw = typeof b.mode === 'string' ? b.mode.trim().toLowerCase() : undefined;
    const mode =
      modeRaw === 'dispatch' || modeRaw === 'summarize' || modeRaw === 'reconcile' || modeRaw === 'resume' || modeRaw === 'all'
        ? modeRaw
        : undefined;

    const strategyNorm =
      typeof b.strategy === 'string' && b.strategy.trim() && b.strategy.trim().toLowerCase() !== 'auto'
        ? normalizeResumeStrategy(b.strategy)
        : undefined;

    const merged: GeminiTaskSchedulerConfig = {
      ...baseCfg,
      ...(mode ? { mode } : {}),
      ...(typeof b.dryRun === 'boolean' ? { dryRun: b.dryRun } : {}),
      ...(typeof b.taskId === 'string' && b.taskId.trim() ? { taskId: b.taskId.trim() } : {}),
      ...(typeof b.forceSummarize === 'boolean' ? { forceSummarize: b.forceSummarize } : {}),
      ...(typeof b.forceResume === 'boolean' ? { forceResume: b.forceResume } : {}),
      ...(strategyNorm ? { resumeStrategyOverride: strategyNorm } : {}),
      ...(typeof b.message === 'string' && b.message.trim() ? { resumeMessage: b.message.trim() } : {}),
      ...(typeof b.account === 'string' && b.account.trim() ? { resumeTargetAccount: b.account.trim() } : {}),
      ...(typeof b.attachConnector === 'boolean' ? { attachConnectorOnResume: b.attachConnector } : {}),
      ...(typeof b.summaryAccount === 'string' && b.summaryAccount.trim() ? { summaryAccount: b.summaryAccount.trim() } : {}),
      ...(typeof b.summaryConvId === 'string' && b.summaryConvId.trim() ? { summaryConvId: b.summaryConvId.trim() } : {}),
      ...(port ? { port } : {}),
    };
    const tick = await runGeminiTaskSchedulerTick(merged, { dryRunForced: b.dryRun === true });
    return ok(tick);
  } catch (e) {
    return fail(codeOf(e), msgOf(e), 500);
  }
}

export async function handleGeminiTaskResume(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  _actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/resume`, b, ANCHOR_LABEL);
  if (anchored) return anchored;

  const existing = await getGeminiTaskDoc(id, port).catch(() => null);
  if (!existing) return fail('NOT_FOUND', `no task "${id}"`, 404);

  let baseCfg: GeminiTaskSchedulerConfig = {};
  try {
    const { getScheduledJobs } = require('../../scheduler/scheduled-jobs') as typeof import('../../scheduler/scheduled-jobs');
    const job = getScheduledJobs().getJob('gemini-task-scheduler');
    if (job?.config) baseCfg = { ...(job.config as GeminiTaskSchedulerConfig) };
  } catch { /* use defaults */ }

  const dryRun = b.dryRun === true || b.dryRun === 'true';
  const checkFirst = b.checkFirst === true || b.checkFirst === 'true';
  const forceResume = b.force === false || b.force === 'false' ? false : true;
  const strategyRaw = typeof b.strategy === 'string' ? b.strategy.trim().toLowerCase() : '';
  const strategyOverride =
    strategyRaw && strategyRaw !== 'auto'
      ? (normalizeResumeStrategy(strategyRaw) ?? undefined)
      : 'auto';

  const cfgBase: GeminiTaskSchedulerConfig = {
    ...baseCfg,
    dryRun,
    taskId: id,
    forceResume,
    ...(strategyOverride ? { resumeStrategyOverride: strategyOverride } : {}),
    ...(typeof b.message === 'string' && b.message.trim() ? { resumeMessage: b.message.trim() } : {}),
    ...(typeof b.account === 'string' && b.account.trim() ? { resumeTargetAccount: b.account.trim() } : {}),
    ...(typeof b.attachConnector === 'boolean' ? { attachConnectorOnResume: b.attachConnector } : {}),
    ...(port ? { port } : {}),
  };

  try {
    let summarize = null;
    if (checkFirst) {
      const sumTick = await runGeminiTaskSchedulerTick({ ...cfgBase, mode: 'summarize', forceSummarize: true }, { dryRunForced: dryRun });
      summarize = sumTick.summarize;
    }
    const resumeTick = await runGeminiTaskSchedulerTick({ ...cfgBase, mode: 'resume' }, { dryRunForced: dryRun });
    const allDocs = await listGeminiTaskDocs(port).catch(() => []);
    const fresh = allDocs.find((d) => d.name === id) ?? (await getGeminiTaskDoc(id, port).catch(() => null));
    return ok({
      item: fresh ? toApiTask(fresh, allDocs.length ? allDocs : [fresh]) : null,
      summarize,
      resume: resumeTick.resume,
      outcome: resumeTick.outcome,
    });
  } catch (e) {
    return fail(codeOf(e), msgOf(e), 500);
  }
}

// ── Writes (origin-anchored) ───────────────────────────────────────────────

export async function handleGeminiTaskCreate(
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped ? null : await anchorToOrigin(origin, '/gemini-tasks', b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  if (typeof b.title !== 'string' || !b.title.trim()) {
    return fail('INVALID_INPUT', 'title (non-empty string) is required');
  }
  const promptText = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (!promptText) {
    return fail('INVALID_INPUT', 'prompt (non-empty string) is required');
  }

  const depNorm = normalizeDependencies(b.dependsOn ?? b.dependencies);
  if (!depNorm.ok) return fail('INVALID_INPUT', depNorm.message);

  const subNorm = normalizeSubTasks(b.subtasks, { defaultOrigin: 'author' });
  if (!subNorm.ok) return fail(subNorm.code, subNorm.message, statusForError(subNorm.code), subNorm.data);

  const fields: Partial<GeminiTaskState> & { title: string; prompt: string } = {
    title: b.title.trim(),
    prompt: promptText,
    dependencies: depNorm.deps,
    subtasks: subNorm.subtasks,
  };
  if (b.description !== undefined) fields.description = String(b.description);
  if (b.status !== undefined) fields.status = coerced(b.status, normalizeTaskStatus);
  if (b.priority !== undefined) fields.priority = coerced(b.priority, normalizeTaskPriority);
  if (b.tags !== undefined) fields.tags = normalizeTags(b.tags);
  if (b.project !== undefined) fields.project = String(b.project);
  if (b.repo !== undefined) fields.repo = String(b.repo);
  if (b.branch !== undefined) fields.branch = String(b.branch);
  if (b.targetNode !== undefined) fields.targetNode = String(b.targetNode);
  if (b.targetRuntime !== undefined) fields.targetRuntime = coerced(b.targetRuntime, normalizeTargetRuntime);
  if (b.preferredAccount !== undefined) fields.preferredAccount = String(b.preferredAccount);
  if (b.accountRole !== undefined || b.role !== undefined) {
    fields.accountRole = normalizeAccountRole(b.accountRole ?? b.role);
  }
  if (b.geminiMode !== undefined) fields.geminiMode = parseMode(b.geminiMode);
  if (b.model !== undefined) fields.model = String(b.model);
  if (b.thinkingLevel !== undefined) fields.thinkingLevel = String(b.thinkingLevel);
  if (b.connectorMention !== undefined) {
    fields.connectorMention = String(b.connectorMention).trim() || DEFAULT_CONNECTOR_MENTION;
  }
  if (b.backlogId !== undefined) fields.backlogId = String(b.backlogId).trim();
  if (b.parallelGroup !== undefined) fields.parallelGroup = String(b.parallelGroup).trim();
  if (b.exclusiveKey !== undefined) fields.exclusiveKey = String(b.exclusiveKey).trim();
  if (b.requestId !== undefined) {
    const vr = validateRequestId(b.requestId);
    if (!vr.ok) return fail(vr.code, vr.message);
    fields.requestId = String(b.requestId);
  }

  let claim: ClaimInfo | undefined;
  if (b.claim === true || b.claim === 'true') {
    const runtime = normalizeRuntime(b.runtime) ?? 'gemini-task';
    claim = {
      runtime,
      account: typeof b.account === 'string' && b.account.trim() ? b.account.trim() : null,
      node: typeof b.node === 'string' && b.node.trim() ? b.node.trim() : thisNode(),
      conversationId: typeof b.conversationId === 'string' && b.conversationId.trim() ? b.conversationId.trim() : null,
      sessionId: typeof b.sessionId === 'string' && b.sessionId.trim() ? b.sessionId.trim() : null,
      mode: parseMode(b.mode ?? b.geminiMode) ?? 'task',
      url: typeof b.url === 'string' && b.url.trim() ? b.url.trim() : null,
      dispatchedBy: 'user',
    };
  }

  try {
    const r = await createGeminiTask(fields, who, { claim }, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({
      item: toApiTask(r.doc, allDocs),
      changed: r.changed,
      ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}),
      ...(r.idempotent ? { idempotent: true, idempotentReason: r.idempotent.reason } : {}),
      ...(r.possibleDuplicates ? { possibleDuplicates: r.possibleDuplicates } : {}),
    });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskClaim(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/claim`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  const runtime = b.runtime !== undefined ? normalizeRuntime(b.runtime) : 'gemini-task';
  if (!runtime) {
    return fail('INVALID_INPUT', `runtime ${JSON.stringify(b.runtime)} is not valid`);
  }

  const claimInfo: ClaimInfo = {
    runtime,
    account: typeof b.account === 'string' && b.account.trim() ? b.account.trim() : null,
    node: typeof b.targetNode === 'string' && b.targetNode.trim() ? b.targetNode.trim() : thisNode(),
    conversationId: typeof b.conversationId === 'string' && b.conversationId.trim() ? b.conversationId.trim() : null,
    sessionId: typeof b.sessionId === 'string' && b.sessionId.trim() ? b.sessionId.trim() : null,
    mode: parseMode(b.mode) ?? (runtime === 'gemini-chat' ? 'chat' : 'task'),
    url: typeof b.url === 'string' && b.url.trim() ? b.url.trim() : null,
    dispatchedBy:
      b.dispatchedBy === 'scheduler' || b.dispatchedBy === 'self' || b.dispatchedBy === 'user'
        ? b.dispatchedBy
        : 'self',
    allowBlocked: b.allowBlocked === true || b.allowBlocked === 'true',
    note: typeof b.note === 'string' ? b.note : undefined,
  };

  try {
    const r = await claimGeminiTask(id, claimInfo, who, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({
      item: toApiTask(r.doc, allDocs),
      ownerToken: r.ownerToken,
      launchPrompt: buildGeminiTaskLaunchPrompt(r.doc, r.ownerToken, r.readiness),
    });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskClaimNext(
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped ? null : await anchorToOrigin(origin, '/gemini-tasks/claim-next', b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  const runtime = b.runtime !== undefined ? normalizeRuntime(b.runtime) : 'gemini-task';
  if (!runtime) {
    return fail('INVALID_INPUT', `runtime ${JSON.stringify(b.runtime)} is not valid`);
  }

  try {
    const r = await pickAndClaimNextTask(
      {
        project: typeof b.project === 'string' ? b.project.trim() : undefined,
        repo: typeof b.repo === 'string' ? b.repo.trim() : undefined,
        targetNode: typeof b.targetNode === 'string' ? b.targetNode.trim() : undefined,
        runtime,
        tag: typeof b.tag === 'string' ? b.tag.trim() : undefined,
      },
      {
        runtime,
        account: typeof b.account === 'string' && b.account.trim() ? b.account.trim() : null,
        node: typeof b.targetNode === 'string' && b.targetNode.trim() ? b.targetNode.trim() : thisNode(),
        conversationId: typeof b.conversationId === 'string' && b.conversationId.trim() ? b.conversationId.trim() : null,
        sessionId: typeof b.sessionId === 'string' && b.sessionId.trim() ? b.sessionId.trim() : null,
        mode: parseMode(b.mode) ?? (runtime === 'gemini-chat' ? 'chat' : 'task'),
        url: typeof b.url === 'string' && b.url.trim() ? b.url.trim() : null,
        dispatchedBy: 'self',
      },
      who,
      port,
    );
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({
      item: toApiTask(r.doc, allDocs),
      ownerToken: r.ownerToken,
      launchPrompt: buildGeminiTaskLaunchPrompt(r.doc, r.ownerToken, r.readiness),
    });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskReport(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/report`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  const report: TaskSelfReport = {};
  if (b.status !== undefined) report.status = coerced(b.status, normalizeTaskStatus);
  if (b.phase !== undefined) report.phase = String(b.phase);
  if (b.progressPct !== undefined) {
    report.progressPct = b.progressPct === null ? null : Number(b.progressPct);
  }
  if (b.summary !== undefined) report.summary = String(b.summary);
  if (b.handoff !== undefined) report.handoff = String(b.handoff);
  if (b.note !== undefined) report.note = String(b.note);
  if (b.artifacts !== undefined) report.artifacts = normalizeStringList(b.artifacts);
  if (b.commits !== undefined) report.commits = normalizeStringList(b.commits);
  if (b.filesChanged !== undefined) report.filesChanged = normalizeStringList(b.filesChanged);
  if (b.blockers !== undefined) report.blockers = normalizeStringList(b.blockers);
  if (b.nextSteps !== undefined) report.nextSteps = normalizeStringList(b.nextSteps);
  if (b.subtasks !== undefined) report.subtasks = parseJsonArrayArg(b.subtasks);
  if (b.subtaskUpdates !== undefined) {
    report.subtaskUpdates = parseJsonArrayArg(b.subtaskUpdates) as TaskSelfReport['subtaskUpdates'];
  }
  if (b.conversationId !== undefined) report.conversationId = b.conversationId ? String(b.conversationId).trim() : null;
  if (b.sessionId !== undefined) report.sessionId = b.sessionId ? String(b.sessionId).trim() : null;
  if (b.account !== undefined) report.account = b.account ? String(b.account).trim() : null;
  if (b.targetNode !== undefined) report.node = b.targetNode ? String(b.targetNode).trim() : null;
  if (b.url !== undefined) report.url = b.url ? String(b.url).trim() : null;
  if (b.mode !== undefined) report.mode = parseMode(b.mode) ?? null;

  try {
    const r = await reportGeminiTask(id, b.ownerToken, report, who, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({ item: toApiTask(r.doc, allDocs), changed: r.changed });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskRawUpdate(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/raw`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  const patch: RawTaskUpdateInput = {};
  if (b.title !== undefined) patch.title = typeof b.title === 'string' ? b.title.trim() : (b.title as never);
  if (b.prompt !== undefined) patch.prompt = String(b.prompt);
  if (b.description !== undefined) patch.description = String(b.description);
  if (b.status !== undefined) patch.status = coerced(b.status, normalizeTaskStatus);
  if (b.priority !== undefined) patch.priority = coerced(b.priority, normalizeTaskPriority);
  if (b.tags !== undefined) patch.tags = normalizeTags(b.tags);
  if (b.project !== undefined) patch.project = String(b.project);
  if (b.repo !== undefined) patch.repo = String(b.repo);
  if (b.branch !== undefined) patch.branch = String(b.branch);
  if (b.targetNode !== undefined) patch.targetNode = String(b.targetNode);
  if (b.targetRuntime !== undefined) patch.targetRuntime = coerced(b.targetRuntime, normalizeTargetRuntime);
  if (b.preferredAccount !== undefined) patch.preferredAccount = String(b.preferredAccount);
  if (b.accountRole !== undefined || b.role !== undefined) {
    patch.accountRole = normalizeAccountRole(b.accountRole ?? b.role);
  }
  if (b.geminiMode !== undefined) patch.geminiMode = parseMode(b.geminiMode);
  if (b.model !== undefined) patch.model = String(b.model);
  if (b.thinkingLevel !== undefined) patch.thinkingLevel = String(b.thinkingLevel);
  if (b.connectorMention !== undefined) patch.connectorMention = String(b.connectorMention);
  if (b.backlogId !== undefined) patch.backlogId = String(b.backlogId);
  if (b.parallelGroup !== undefined) patch.parallelGroup = String(b.parallelGroup);
  if (b.exclusiveKey !== undefined) patch.exclusiveKey = String(b.exclusiveKey);
  if (b.phase !== undefined) patch.phase = String(b.phase);
  if (b.progressPct !== undefined) patch.progressPct = b.progressPct === null ? null : Number(b.progressPct);
  if (b.summary !== undefined) patch.summary = String(b.summary);
  if (b.handoff !== undefined) patch.handoff = String(b.handoff);
  if (b.artifacts !== undefined) patch.artifacts = normalizeStringList(b.artifacts);
  if (b.commits !== undefined) patch.commits = normalizeStringList(b.commits);
  if (b.filesChanged !== undefined) patch.filesChanged = normalizeStringList(b.filesChanged);
  if (b.blockers !== undefined) patch.blockers = normalizeStringList(b.blockers);
  if (b.nextSteps !== undefined) patch.nextSteps = normalizeStringList(b.nextSteps);
  if (b.progressState !== undefined) patch.progressState = coerced(b.progressState, normalizeProgressState);
  if (b.stuckReason !== undefined) patch.stuckReason = coerced(b.stuckReason, normalizeStuckReason);
  if (b.stuckDetail !== undefined) patch.stuckDetail = String(b.stuckDetail);
  if (b.resumable !== undefined) patch.resumable = b.resumable === true || b.resumable === 'true';
  if (b.suggestedResumeStrategy !== undefined) {
    patch.suggestedResumeStrategy = coerced(b.suggestedResumeStrategy, normalizeResumeStrategy);
  }
  if (b.suggestedResumePrompt !== undefined) patch.suggestedResumePrompt = String(b.suggestedResumePrompt);
  if (b.stuckDetectedAt !== undefined) {
    patch.stuckDetectedAt = b.stuckDetectedAt === null ? null : Number(b.stuckDetectedAt);
  }
  if (b.removed !== undefined) patch.removed = b.removed === true || b.removed === 'true';
  if (b.releaseToPending === true || b.releaseToPending === 'true') patch.releaseToPending = true;

  if (b.dependsOn !== undefined || b.dependencies !== undefined) {
    const depNorm = normalizeDependencies(b.dependsOn ?? b.dependencies);
    if (!depNorm.ok) return fail('INVALID_INPUT', depNorm.message);
    patch.dependencies = depNorm.deps;
  }
  if (b.subtasks !== undefined) {
    patch.subtasks = parseJsonArrayArg(b.subtasks);
  }
  if (b.subtaskUpdates !== undefined) {
    patch.subtaskUpdates = parseJsonArrayArg(b.subtaskUpdates) as RawTaskUpdateInput['subtaskUpdates'];
  }
  if (b.forceSubtasks === true || b.forceSubtasks === 'true') {
    patch.forceSubtasks = true;
  }

  if (b.reassign && typeof b.reassign === 'object') {
    const r = b.reassign as Record<string, unknown>;
    const runtime = normalizeRuntime(r.runtime) ?? 'gemini-task';
    patch.reassign = {
      runtime,
      account: typeof r.account === 'string' && r.account.trim() ? r.account.trim() : null,
      node: typeof r.node === 'string' && r.node.trim() ? r.node.trim() : null,
      conversationId: typeof r.conversationId === 'string' && r.conversationId.trim() ? r.conversationId.trim() : null,
      sessionId: typeof r.sessionId === 'string' && r.sessionId.trim() ? r.sessionId.trim() : null,
      mode: parseMode(r.mode) ?? 'task',
      url: typeof r.url === 'string' && r.url.trim() ? r.url.trim() : null,
      dispatchedBy: 'scheduler',
    };
  }

  if (typeof b.note === 'string' && b.note.trim()) {
    patch.appendUpdate = {
      source: 'operator',
      by: who.id || who.channel,
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.phase ? { phase: patch.phase } : {}),
      ...(patch.progressPct !== undefined ? { progressPct: patch.progressPct } : {}),
      ...(patch.summary ? { summary: patch.summary } : {}),
      ...(patch.handoff ? { handoff: patch.handoff } : {}),
      note: b.note.trim(),
    };
  }

  try {
    const r = await rawUpdateGeminiTask(id, patch, who, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({
      item: toApiTask(r.doc, allDocs),
      changed: r.changed,
      ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}),
    });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskLink(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/link`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));

  const taskId = String(b.taskId ?? b.to ?? '').trim();
  const vid = validateGeminiTaskId(taskId);
  if (!vid.ok) return fail(vid.code, `link target: ${vid.message}`);

  const kind: GeminiTaskDepKind =
    b.kind === undefined ? 'depends-on' : (normalizeDepKind(b.kind) ?? ('' as GeminiTaskDepKind));
  if (!(GEMINI_TASK_DEP_KINDS as readonly string[]).includes(kind)) {
    return fail('INVALID_INPUT', `kind must be one of: ${GEMINI_TASK_DEP_KINDS.join(', ')}`);
  }

  let requiredStatus: GeminiTaskDepRequired | undefined;
  if (b.requiredStatus !== undefined) {
    const rs = String(b.requiredStatus).trim().toLowerCase();
    if (!(GEMINI_TASK_DEP_REQUIRED as readonly string[]).includes(rs)) {
      return fail('INVALID_INPUT', `requiredStatus must be one of: ${GEMINI_TASK_DEP_REQUIRED.join(', ')}`);
    }
    requiredStatus = rs as GeminiTaskDepRequired;
  }

  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : undefined;
  try {
    const r = await linkGeminiTaskDep(
      id,
      { taskId, kind, ...(kind === 'depends-on' && requiredStatus ? { requiredStatus } : {}), ...(note ? { note } : {}) },
      who,
      port,
    );
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({ item: toApiTask(r.doc, allDocs), changed: r.changed });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskUnlink(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/unlink`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));
  const taskId = String(b.taskId ?? b.to ?? '').trim();
  if (!taskId) return fail('INVALID_INPUT', 'taskId is required');
  try {
    const r = await unlinkGeminiTaskDep(id, taskId, who, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({ item: toApiTask(r.doc, allDocs), changed: r.changed });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskRemove(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/remove`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));
  const restore = b.restore === true || b.restore === 'true';
  try {
    const r = await removeGeminiTask(id, restore, who, port);
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({ item: toApiTask(r.doc, allDocs), changed: r.changed, removed: !restore });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

export async function handleGeminiTaskRollback(
  id: string,
  b: Record<string, unknown>,
  port?: GeminiTasksPort,
  actor?: MissionActor,
  origin?: OriginAnchorDeps,
): Promise<Envelope> {
  const hopped = b._originHop === true;
  delete b._originHop;
  stripRoutingKeys(b);
  const anchored = hopped
    ? null
    : await anchorToOrigin(origin, `/gemini-tasks/${encodeURIComponent(id)}/rollback`, b, ANCHOR_LABEL);
  if (anchored) return anchored;
  const who = actor ?? (await taskActorFor(b));
  const toRev = typeof b.toRev === 'number' ? b.toRev : parseInt(String(b.toRev ?? ''), 10);
  if (Number.isNaN(toRev)) return fail('INVALID_INPUT', 'toRev (number) is required');
  try {
    const r = await rollbackGeminiTask(id, toRev, who, port);
    if ('error' in r) return fail(r.error.code, r.error.message, statusForError(r.error.code));
    const allDocs = await listGeminiTaskDocs(port).catch(() => [r.doc]);
    return ok({ item: toApiTask(r.doc, allDocs) });
  } catch (e) {
    const code = codeOf(e);
    return fail(code, msgOf(e), statusForError(code), dataOf(e));
  }
}

// ── Route Registration ─────────────────────────────────────────────────────

function toApi(e: Envelope, start: number) {
  if (e.success) return wrapResponse(e.data, start);
  const res = wrapError(e.error?.code ?? 'ERROR', e.error?.message ?? 'error', start);
  if (e.httpStatus) return { ...res, httpStatus: e.httpStatus };
  return res;
}

export function createGeminiTasksRoutes(_ctx: RouteContext): RouteHandler[] {
  const wrapped =
    (run: (req: Parameters<RouteHandler['handler']>[0]) => Promise<Envelope>): RouteHandler['handler'] =>
    async (req) => {
      const start = Date.now();
      return toApi(await run(req), start);
    };
  const body = (req: { body?: unknown }): Record<string, unknown> => (req.body || {}) as Record<string, unknown>;

  return [
    // Literals MUST precede /:id patterns
    { method: 'GET', pattern: /^\/gemini-tasks$/, handler: wrapped((req) => handleGeminiTaskList(req.query ?? {})) },
    { method: 'GET', pattern: /^\/gemini-tasks\/graph$/, handler: wrapped((req) => handleGeminiTaskGraph(req.query ?? {})) },
    { method: 'GET', pattern: /^\/gemini-tasks\/capacity$/, handler: wrapped((req) => handleGeminiTaskCapacity(req.query ?? {})) },
    { method: 'GET', pattern: /^\/gemini-tasks\/overview$/, handler: wrapped((req) => handleGeminiTaskOverview(req.query ?? {})) },
    { method: 'GET', pattern: /^\/gemini-tasks\/active-sessions$/, handler: wrapped(() => handleGeminiTaskActiveSessions()) },
    { method: 'GET', pattern: /^\/gemini-tasks\/scheduler\/status$/, handler: wrapped(() => handleGeminiTaskSchedulerStatus()) },
    { method: 'POST', pattern: /^\/gemini-tasks\/scheduler\/run$/, handler: wrapped((req) => handleGeminiTaskSchedulerRun(body(req))) },
    { method: 'POST', pattern: /^\/gemini-tasks\/claim-next$/, handler: wrapped((req) => handleGeminiTaskClaimNext(body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks$/, handler: wrapped((req) => handleGeminiTaskCreate(body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'GET', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/history$/, handler: wrapped((req) => handleGeminiTaskHistory(req.params.id)) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/claim$/, handler: wrapped((req) => handleGeminiTaskClaim(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/report$/, handler: wrapped((req) => handleGeminiTaskReport(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/resume$/, handler: wrapped((req) => handleGeminiTaskResume(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/raw$/, handler: wrapped((req) => handleGeminiTaskRawUpdate(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/link$/, handler: wrapped((req) => handleGeminiTaskLink(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/unlink$/, handler: wrapped((req) => handleGeminiTaskUnlink(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/remove$/, handler: wrapped((req) => handleGeminiTaskRemove(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'POST', pattern: /^\/gemini-tasks\/(?<id>[^/]+)\/rollback$/, handler: wrapped((req) => handleGeminiTaskRollback(req.params.id, body(req), undefined, undefined, realGeminiTasksOriginAnchor())) },
    { method: 'GET', pattern: /^\/gemini-tasks\/(?<id>[^/]+)$/, handler: wrapped((req) => handleGeminiTaskGet(req.params.id, req.query ?? {})) },
  ];
}
