/**
 * Cross-Gemini & Antigravity Task Scheduler Engine.
 *
 * Performs two bounded, non-blocking passes per tick:
 *  1. Monitor & Summarize: checks active (`running` / `waiting_for_user`) tasks whose
 *     self-report is stale (older than `staleReportMinutes`). Reads the task's live
 *     conversation/session transcript, skips when the SHA-256 turn digest is unchanged,
 *     and otherwise asks a Summary Gemini Task (no MCP connector needed) to summarize
 *     progress on behalf of the silent task. Writes the summary with scheduler raw authority.
 *  2. Dispatch Ready Pending Tasks: ranks unblocked `pending` tasks by priority, selects
 *     an eligible Gemini/Antigravity account with rolling quota headroom, verifies the
 *     `@Lm Assist` connector on Gemini accounts, atomically claims the task (minting a
 *     write-own-only `ownerToken`), launches the task non-blockingly (`waitForReply:false`),
 *     and rolls back to `pending` if launch fails so no task is ever stranded.
 *
 * All I/O is behind injectable `GeminiTaskSchedulerDeps` so unit tests run cleanly
 * with zero Chrome/network access.
 */
import * as crypto from 'node:crypto';
import type { JobRunOutcome } from '../scheduler/scheduled-jobs';
import {
  DEFAULT_CONNECTOR_MENTION,
  buildGeminiTaskLaunchPrompt,
  buildSummaryPrompt,
  compareTasksByPriority,
  computeTaskReadiness,
  evaluateAutoDependencyState,
  parseSummaryResponse,
  type GeminiTaskDoc,
  type GeminiTaskMode,
  type GeminiTaskRuntime,
  type SummaryTranscriptTurn,
} from '../gemini-tasks/model';
import {
  DEFAULT_CAPACITY_POLICY,
  evaluateAntigravityAccounts,
  evaluateGeminiAccounts,
  selectBestAccountForTask,
  type AccountCandidate,
  type AccountCapacityInput,
  type AntigravityRateLimitSnapshotInput,
  type CapacityPolicy,
} from '../gemini-tasks/capacity';
import {
  claimGeminiTask,
  listGeminiTaskDocs,
  rawUpdateGeminiTask,
  type ClaimInfo,
  type GeminiTasksPort,
  type RawTaskUpdateInput,
} from '../gemini-tasks/store';
import type { MissionActor } from '../mission/mission-model';

export interface GeminiTaskSchedulerConfig extends Partial<CapacityPolicy> {
  dryRun?: boolean;
  mode?: 'all' | 'reconcile' | 'dispatch' | 'summarize';
  taskId?: string;
  forceSummarize?: boolean;
  maxConcurrentTotal?: number;
  maxDispatchesPerTick?: number;
  maxSummariesPerTick?: number;
  staleReportMinutes?: number;
  requireConnector?: boolean;
  defaultConnectorMention?: string;
  summaryAccount?: string;
  summaryConvId?: string;
  summaryMode?: GeminiTaskMode;
  allowStatusTransition?: boolean;
  port?: GeminiTasksPort;
}

export const DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG: Required<
  Pick<
    GeminiTaskSchedulerConfig,
    | 'maxConcurrentTotal'
    | 'maxConcurrentPerAccount'
    | 'maxFiveHourUsedPct'
    | 'maxWeeklyUsedPct'
    | 'maxDailyUsedPct'
    | 'maxDispatchesPerTick'
    | 'maxSummariesPerTick'
    | 'staleReportMinutes'
    | 'requireConnector'
    | 'defaultConnectorMention'
    | 'summaryMode'
    | 'allowStatusTransition'
  >
> = {
  maxConcurrentTotal: 3,
  maxConcurrentPerAccount: DEFAULT_CAPACITY_POLICY.maxConcurrentPerAccount,
  maxFiveHourUsedPct: DEFAULT_CAPACITY_POLICY.maxFiveHourUsedPct,
  maxWeeklyUsedPct: DEFAULT_CAPACITY_POLICY.maxWeeklyUsedPct,
  maxDailyUsedPct: DEFAULT_CAPACITY_POLICY.maxDailyUsedPct,
  maxDispatchesPerTick: 2,
  maxSummariesPerTick: 2,
  staleReportMinutes: 10,
  requireConnector: true,
  defaultConnectorMention: DEFAULT_CONNECTOR_MENTION,
  summaryMode: 'chat',
  allowStatusTransition: true,
};

export interface DispatchRequest {
  account: AccountCandidate;
  task: GeminiTaskDoc;
  prompt: string;
  title: string;
  mode: GeminiTaskMode;
  connectorMention: string;
  requireMentions: boolean;
  model?: string;
  thinkingLevel?: string;
}

export interface DispatchMentionResult {
  name: string;
  matched: string | null;
  ok: boolean;
  chipVerified?: boolean;
  available?: string[];
}

export interface DispatchResult {
  ok: boolean;
  conversationId?: string | null;
  sessionId?: string | null;
  url?: string | null;
  mentionsApplied?: DispatchMentionResult[];
  code?: string;
  message?: string;
}

export interface ReadConversationResult {
  ok: boolean;
  turns: SummaryTranscriptTurn[];
  totalTurns?: number;
  lastId?: string | null;
  message?: string;
}

export interface SummaryRunResult {
  ok: boolean;
  text: string;
  conversationId?: string | null;
  account?: string | null;
  message?: string;
}

export interface GeminiTaskSchedulerDeps {
  now?: () => number;
  actor?: () => MissionActor;
  listTasks?: () => Promise<GeminiTaskDoc[]>;
  claimTask?: (id: string, info: ClaimInfo, actor: MissionActor) => Promise<{ doc: GeminiTaskDoc; ownerToken: string }>;
  rawUpdate?: (id: string, patch: RawTaskUpdateInput, actor: MissionActor) => Promise<{ doc: GeminiTaskDoc }>;
  discoverGeminiAccounts?: () => Promise<AccountCapacityInput[]>;
  discoverAntigravityAccounts?: () => Promise<AntigravityRateLimitSnapshotInput[]>;
  checkAccountConnector?: (
    account: AccountCandidate,
    connectorName: string,
  ) => Promise<{ ok: boolean; displayName?: string; reason?: string }>;
  dispatchToGemini?: (req: DispatchRequest) => Promise<DispatchResult>;
  dispatchToAntigravity?: (req: DispatchRequest) => Promise<DispatchResult>;
  readTaskConversation?: (task: GeminiTaskDoc) => Promise<ReadConversationResult>;
  runSummaryGeminiTurn?: (req: {
    account?: string;
    convId?: string;
    mode: GeminiTaskMode;
    prompt: string;
  }) => Promise<SummaryRunResult>;
}

export function schedulerActor(now: number): MissionActor {
  let node = 'local';
  try {
    const { thisNode } = require('../mission/mission-store') as typeof import('../mission/mission-store');
    node = thisNode();
  } catch { /* ignore */ }
  return {
    kind: 'controller',
    id: 'gemini-task-scheduler',
    channel: 'controller',
    label: 'Gemini Task Scheduler',
    node,
    at: now,
  };
}

export function computeTurnsDigest(turns: readonly SummaryTranscriptTurn[], lastId?: string | null): string {
  const h = crypto.createHash('sha256');
  h.update(`n:${turns.length}|id:${lastId ?? ''}\n`, 'utf8');
  for (const t of turns.slice(-10)) {
    h.update(`${t.role}:${(t.text || '').length}:${(t.text || '').slice(0, 120)}:${(t.text || '').slice(-120)}\n`, 'utf8');
  }
  return h.digest('hex').slice(0, 24);
}

function normalizeTurnsFromGemini(rawTurns: unknown[]): SummaryTranscriptTurn[] {
  const out: SummaryTranscriptTurn[] = [];
  // hNvQHb returns newest-first; reverse to chronological order
  for (const t of [...rawTurns].reverse()) {
    if (!t || typeof t !== 'object') continue;
    const rec = t as { prompt?: unknown; text?: unknown };
    if (typeof rec.prompt === 'string' && rec.prompt.trim()) {
      out.push({ role: 'user', text: rec.prompt });
    }
    if (typeof rec.text === 'string' && rec.text.trim()) {
      out.push({ role: 'assistant', text: rec.text });
    }
  }
  return out;
}

export function createLiveSchedulerDeps(port?: GeminiTasksPort): GeminiTaskSchedulerDeps {
  return {
    now: () => Date.now(),
    actor: () => schedulerActor(Date.now()),
    listTasks: () => listGeminiTaskDocs(port),
    claimTask: async (id, info, actor) => {
      const r = await claimGeminiTask(id, info, actor, port);
      return { doc: r.doc, ownerToken: r.ownerToken };
    },
    rawUpdate: async (id, patch, actor) => {
      const r = await rawUpdateGeminiTask(id, patch, actor, port);
      return { doc: r.doc };
    },
    discoverGeminiAccounts: async () => {
      const { getLocalGeminiSnapshot, discoverPeerGeminiSnapshots } =
        require('../utils/gemini-web-peer') as typeof import('../utils/gemini-web-peer');
      const out: AccountCapacityInput[] = [];
      try {
        const local = await getLocalGeminiSnapshot();
        for (const a of local.accounts) {
          out.push({
            profile: a.profile,
            email: a.email ?? null,
            label: a.label ?? null,
            node: local.node,
            hostname: local.hostname,
            port: a.port,
            enabled: (a as { enabled?: boolean }).enabled !== false,
            isDefault: Boolean(a.isDefault),
            loggedIn: Boolean(a.live ? a.live.loggedIn : a.lastLoggedIn),
            reachable: a.live ? Boolean(a.live.reachable) : true,
            cachedUsage: a.cachedUsage as { lastUpdated?: string | null; data?: unknown } | null,
          });
        }
      } catch { /* no local gemini browser */ }
      try {
        const peers = await discoverPeerGeminiSnapshots();
        for (const peer of peers) {
          for (const a of peer.accounts) {
            out.push({
              profile: a.profile,
              email: a.email ?? null,
              label: a.label ?? null,
              node: peer.node,
              hostname: peer.hostname,
              port: a.port,
              enabled: (a as { enabled?: boolean }).enabled !== false,
              isDefault: Boolean(a.isDefault),
              loggedIn: Boolean(a.live ? a.live.loggedIn : a.lastLoggedIn),
              reachable: a.live ? Boolean(a.live.reachable) : true,
              cachedUsage: a.cachedUsage as { lastUpdated?: string | null; data?: unknown } | null,
            });
          }
        }
      } catch { /* no hub peers */ }
      return out;
    },
    discoverAntigravityAccounts: async () => {
      try {
        const { readCachedBootstrapSnapshots } =
          require('../utils/gemini-antigravity-cache') as typeof import('../utils/gemini-antigravity-cache');
        const snaps = readCachedBootstrapSnapshots(1);
        return snaps
          .filter((s) => s.antigravityRateLimits)
          .map((s) => {
            const sum = s.antigravityRateLimits!.summary || {};
            return {
              profile: s.profile || s.accountKey,
              email: s.email,
              port: s.port,
              planName: s.antigravityRateLimits!.planName,
              lastUpdated: s.antigravityRateLimits!.lastUpdated,
              lowestFiveHourPercent: typeof sum.lowestFiveHourPercent === 'number' ? sum.lowestFiveHourPercent : null,
              earliestFiveHourResetAt: typeof sum.earliestFiveHourResetAt === 'string' ? sum.earliestFiveHourResetAt : null,
              lowestWeeklyPercent: typeof sum.lowestWeeklyPercent === 'number' ? sum.lowestWeeklyPercent : null,
              earliestWeeklyResetAt: typeof sum.earliestWeeklyResetAt === 'string' ? sum.earliestWeeklyResetAt : null,
            };
          });
      } catch {
        return [];
      }
    },
    checkAccountConnector: async (account, connectorName) => {
      try {
        const { thisNode } = require('../mission/mission-store') as typeof import('../mission/mission-store');
        const selfNode = thisNode();
        const isPeer = Boolean(account.node && account.node !== selfNode);
        let connectors: Array<{ displayName?: string; url?: string }> = [];
        if (isPeer && account.node) {
          const { proxyPeerGeminiGet } =
            require('../utils/gemini-web-peer') as typeof import('../utils/gemini-web-peer');
          const r = (await proxyPeerGeminiGet(
            account.node,
            `/gemini-web/browser/connectors?account=${encodeURIComponent(account.profile)}&connector=${encodeURIComponent(connectorName)}&_localOnly=1`,
          )) as { success?: boolean; data?: { connectors?: Array<{ displayName?: string; url?: string }> }; error?: { message?: string } };
          if (!r?.success) return { ok: false, reason: r?.error?.message || 'peer connector check failed' };
          connectors = Array.isArray(r.data?.connectors) ? r.data!.connectors : [];
        } else {
          const { geminiWebCdpAction } =
            require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
          const r = await geminiWebCdpAction('connectors', {
            account: account.profile,
            connector: connectorName,
          });
          if (!r.ok) return { ok: false, reason: r.message };
          const d = r.data as { connectors?: Array<{ displayName?: string; url?: string }> } | undefined;
          connectors = Array.isArray(d?.connectors) ? d!.connectors : [];
        }
        const needle = connectorName.trim().toLowerCase();
        const matchedConn = connectors.find(
          (c) =>
            (c.displayName || '').toLowerCase().includes(needle) ||
            (c.url || '').toLowerCase().includes('lm-assist') ||
            (c.url || '').toLowerCase().includes('/mcp/gemini'),
        );
        return matchedConn
          ? { ok: true, displayName: (matchedConn.displayName || '').trim() || connectorName }
          : { ok: false, reason: `connector "${connectorName}" not configured on account "${account.profile}"` };
      } catch (e) {
        return { ok: false, reason: (e as Error).message };
      }
    },
    dispatchToGemini: async (req) => {
      try {
        const { thisNode } = require('../mission/mission-store') as typeof import('../mission/mission-store');
        const selfNode = thisNode();
        const isPeer = Boolean(req.account.node && req.account.node !== selfNode);
        const mention = (req.connectorMention || '').trim() || DEFAULT_CONNECTOR_MENTION;
        const payload = {
          account: req.account.profile,
          createNew: true,
          mode: req.mode,
          title: req.title,
          prompt: req.prompt,
          mentions: [mention],
          requireMentions: req.requireMentions,
          waitForReply: false,
          timeoutMs: 25_000,
          ...(req.model ? { model: req.model } : {}),
          ...(req.thinkingLevel ? { thinkingLevel: req.thinkingLevel } : {}),
        };
        const verifyMentions = (applied?: DispatchMentionResult[]): string | null => {
          if (!req.requireMentions) return null;
          if (!Array.isArray(applied) || applied.length === 0) {
            return 'Required @ connector mention was not verified as attached before submit.';
          }
          const bad = applied.filter((m) => !m.ok || m.chipVerified === false);
          if (bad.length > 0) {
            return `Required @ connector mention failed verification: ${bad.map((m) => m.name).join(', ')}`;
          }
          return null;
        };
        if (isPeer && req.account.node) {
          const { proxyPeerGeminiPost } =
            require('../utils/gemini-web-peer') as typeof import('../utils/gemini-web-peer');
          const r = (await proxyPeerGeminiPost(req.account.node, '/gemini-web/browser/send', {
            ...payload,
            _localOnly: true,
          })) as {
            success?: boolean;
            data?: {
              conversationId?: string | null;
              url?: string | null;
              mentionsApplied?: DispatchMentionResult[];
            };
            error?: { code?: string; message?: string };
          };
          if (!r?.success) {
            return { ok: false, code: r?.error?.code || 'PEER_DISPATCH_FAILED', message: r?.error?.message || 'peer send failed' };
          }
          const mErr = verifyMentions(r.data?.mentionsApplied);
          if (mErr) {
            return {
              ok: false,
              code: 'CONNECTOR_MENTION_FAILED',
              message: mErr,
              mentionsApplied: r.data?.mentionsApplied,
            };
          }
          return {
            ok: true,
            conversationId: r.data?.conversationId ?? null,
            url: r.data?.url ?? null,
            mentionsApplied: r.data?.mentionsApplied,
          };
        }
        const { geminiWebCdpSend } =
          require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
        const r = await geminiWebCdpSend(payload);
        if (!r.ok) return { ok: false, code: r.code, message: r.message };
        const mErr = verifyMentions(r.mentionsApplied);
        if (mErr) {
          return {
            ok: false,
            code: 'CONNECTOR_MENTION_FAILED',
            message: mErr,
            mentionsApplied: r.mentionsApplied,
          };
        }
        return {
          ok: true,
          conversationId: r.conversationId,
          url: r.url,
          mentionsApplied: r.mentionsApplied,
        };
      } catch (e) {
        return { ok: false, code: 'DISPATCH_EXCEPTION', message: (e as Error).message };
      }
    },
    dispatchToAntigravity: async (req) => {
      try {
        const { antigravityWebAction } =
          require('../antigravity/antigravity-web-cdp') as typeof import('../antigravity/antigravity-web-cdp');
        const r = await antigravityWebAction('create', {
          account: req.account.profile,
          machine: req.task.targetNode || undefined,
          prompt: req.prompt,
          model: req.model || undefined,
          waitForReply: false,
        });
        if (!r.ok) return { ok: false, code: r.code, message: r.message };
        const data = r.data as { convId?: string | null; url?: string | null };
        return { ok: true, sessionId: data.convId ?? null, conversationId: data.convId ?? null, url: data.url ?? null };
      } catch (e) {
        return { ok: false, code: 'AG_DISPATCH_EXCEPTION', message: (e as Error).message };
      }
    },
    readTaskConversation: async (task) => {
      const a = task.assignment;
      if (!a) return { ok: false, turns: [], message: 'task has no assignment' };
      try {
        if (a.runtime === 'gemini-task' || a.runtime === 'gemini-chat') {
          if (!a.conversationId) return { ok: false, turns: [], message: 'no conversationId recorded' };
          const { thisNode } = require('../mission/mission-store') as typeof import('../mission/mission-store');
          const selfNode = thisNode();
          const isPeer = Boolean(a.node && a.node !== selfNode);
          let turnsRaw: unknown[] = [];
          if (isPeer && a.node) {
            const { proxyPeerGeminiGet } =
              require('../utils/gemini-web-peer') as typeof import('../utils/gemini-web-peer');
            const qs = new URLSearchParams({ maxTurns: '10', _localOnly: '1' });
            if (a.account) qs.set('account', a.account);
            const r = (await proxyPeerGeminiGet(
              a.node,
              `/gemini-web/browser/conversations/${encodeURIComponent(a.conversationId)}?${qs}`,
            )) as { success?: boolean; data?: { turns?: unknown[] }; error?: { message?: string } };
            if (!r?.success) return { ok: false, turns: [], message: r?.error?.message || 'peer read failed' };
            turnsRaw = Array.isArray(r.data?.turns) ? r.data!.turns : [];
          } else {
            const { geminiWebCdpAction } =
              require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
            const r = await geminiWebCdpAction('conversation', {
              account: a.account || undefined,
              convId: a.conversationId,
              maxTurns: 10,
            });
            if (!r.ok) return { ok: false, turns: [], message: r.message };
            const d = r.data as { turns?: unknown[] };
            turnsRaw = Array.isArray(d?.turns) ? d.turns : [];
          }
          const lastTurn = turnsRaw[0] as { responseId?: string } | undefined;
          return {
            ok: true,
            turns: normalizeTurnsFromGemini(turnsRaw),
            totalTurns: turnsRaw.length,
            lastId: lastTurn?.responseId ?? null,
          };
        }
        if (a.runtime === 'antigravity-local') {
          if (!a.sessionId) return { ok: false, turns: [], message: 'no sessionId recorded' };
          const { getAntigravitySession } = require('../antigravity') as typeof import('../antigravity');
          const detail = await getAntigravitySession(a.sessionId, { section: 'conversation', limit: 20 });
          const rawMessages = (detail as { messages?: Array<{ role?: string; text?: string; timestamp?: string }> }).messages || [];
          const turns: SummaryTranscriptTurn[] = rawMessages.map((m) => ({
            role: m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : 'system',
            text: String(m.text || ''),
            at: m.timestamp ?? null,
          }));
          return { ok: true, turns, totalTurns: turns.length, lastId: `${turns.length}` };
        }
        if (a.runtime === 'antigravity-web') {
          const cid = a.conversationId || a.sessionId;
          if (!cid) return { ok: false, turns: [], message: 'no antigravity-web convId recorded' };
          const { antigravityWebAction } =
            require('../antigravity/antigravity-web-cdp') as typeof import('../antigravity/antigravity-web-cdp');
          const r = await antigravityWebAction('session', {
            account: a.account || undefined,
            convId: cid,
          });
          if (!r.ok) return { ok: false, turns: [], message: r.message };
          const d = r.data as { turns?: Array<{ role?: string; text?: string }> };
          const turns: SummaryTranscriptTurn[] = (Array.isArray(d?.turns) ? d.turns : []).map((t) => ({
            role: t.role === 'user' ? 'user' : 'assistant',
            text: String(t.text || ''),
          }));
          return { ok: true, turns, totalTurns: turns.length, lastId: `${turns.length}` };
        }
        return { ok: false, turns: [], message: `unsupported runtime: ${a.runtime}` };
      } catch (e) {
        return { ok: false, turns: [], message: (e as Error).message };
      }
    },
    runSummaryGeminiTurn: async (req) => {
      try {
        const { geminiWebCdpSend } =
          require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
        const r = await geminiWebCdpSend({
          account: req.account || undefined,
          createNew: !req.convId,
          convId: req.convId || undefined,
          mode: req.mode,
          prompt: req.prompt,
          waitForReply: true,
          timeoutMs: 90_000,
        });
        if (!r.ok) return { ok: false, text: '', message: r.message };
        return { ok: true, text: r.text, conversationId: r.conversationId, account: r.account };
      } catch (e) {
        return { ok: false, text: '', message: (e as Error).message };
      }
    },
  };
}

export interface SummarizePassReport {
  checked: number;
  summarized: Array<{ taskId: string; status: string; progressPct: number | null; summaryConvId: string | null }>;
  wouldSummarize: Array<{ taskId: string; title: string; turnCount: number }>;
  skipped: Array<{ taskId: string; reason: string }>;
  errors: Array<{ taskId: string; error: string }>;
}

export async function runMonitorAndSummarizePass(
  rawConfig: GeminiTaskSchedulerConfig,
  deps: GeminiTaskSchedulerDeps,
): Promise<SummarizePassReport> {
  const cfg = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig };
  const dryRun = cfg.dryRun !== false;
  const now = (deps.now ?? Date.now)();
  const actor = (deps.actor ?? (() => schedulerActor(now)))();
  const tasks = await (deps.listTasks ?? listGeminiTaskDocs)();
  const staleMs = Math.max(0, cfg.staleReportMinutes) * 60_000;

  const targets = tasks.filter((t) => {
    if (t.removed) return false;
    if (cfg.taskId && t.name !== cfg.taskId) return false;
    if (t.status !== 'running' && t.status !== 'waiting_for_user' && t.status !== 'blocked') return false;
    return Boolean(t.assignment && (t.assignment.conversationId || t.assignment.sessionId));
  });

  const report: SummarizePassReport = {
    checked: targets.length,
    summarized: [],
    wouldSummarize: [],
    skipped: [],
    errors: [],
  };

  for (const task of targets) {
    if (report.summarized.length + report.wouldSummarize.length >= cfg.maxSummariesPerTick) {
      report.skipped.push({ taskId: task.name, reason: `maxSummariesPerTick (${cfg.maxSummariesPerTick}) reached` });
      continue;
    }
    if (!cfg.forceSummarize && task.lastSelfReportAt && now - task.lastSelfReportAt < staleMs) {
      const mins = Math.round((now - task.lastSelfReportAt) / 60_000);
      report.skipped.push({ taskId: task.name, reason: `self-reported recently (${mins}m ago < ${cfg.staleReportMinutes}m)` });
      continue;
    }

    const readRes = await deps.readTaskConversation!(task);
    if (!readRes.ok) {
      report.errors.push({ taskId: task.name, error: readRes.message || 'failed reading conversation' });
      continue;
    }
    if (readRes.turns.length === 0) {
      report.skipped.push({ taskId: task.name, reason: 'no turns found in conversation' });
      continue;
    }
    const digest = computeTurnsDigest(readRes.turns, readRes.lastId);
    if (!cfg.forceSummarize && task.assignment?.lastObservedDigest === digest) {
      report.skipped.push({ taskId: task.name, reason: 'no new transcript changes since last summary' });
      continue;
    }

    if (dryRun) {
      report.wouldSummarize.push({ taskId: task.name, title: task.title, turnCount: readRes.turns.length });
      continue;
    }

    const prompt = buildSummaryPrompt(task, readRes.turns);
    const sumRes = await deps.runSummaryGeminiTurn!({
      account: cfg.summaryAccount || undefined,
      convId: cfg.summaryConvId || undefined,
      mode: cfg.summaryMode,
      prompt,
    });
    if (!sumRes.ok) {
      report.errors.push({ taskId: task.name, error: sumRes.message || 'summary Gemini turn failed' });
      continue;
    }

    const parsed = parseSummaryResponse(sumRes.text);
    const nextStatus =
      cfg.allowStatusTransition && parsed.inferredStatus ? parsed.inferredStatus : undefined;
    const validSubtaskUpdates =
      Array.isArray(task.subtasks) && task.subtasks.length > 0 && parsed.subtaskUpdates.length > 0
        ? parsed.subtaskUpdates.filter((u) => task.subtasks.some((st) => st.id === u.id))
        : [];

    await deps.rawUpdate!(
      task.name,
      {
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(parsed.phase ? { phase: parsed.phase } : {}),
        ...(parsed.progressPct !== null ? { progressPct: parsed.progressPct } : {}),
        summary: parsed.summary,
        ...(parsed.handoff ? { handoff: parsed.handoff } : {}),
        ...(parsed.blockers.length > 0 ? { blockers: parsed.blockers } : {}),
        ...(parsed.nextSteps.length > 0 ? { nextSteps: parsed.nextSteps } : {}),
        ...(validSubtaskUpdates.length > 0 ? { subtaskUpdates: validSubtaskUpdates, forceSubtasks: true } : {}),
        assignmentPatch: {
          lastObservedDigest: digest,
          lastObservedTurnCount: readRes.totalTurns ?? readRes.turns.length,
          lastObservedAt: now,
        },
        appendUpdate: {
          source: 'scheduler-summary',
          by: 'gemini-task-scheduler',
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(parsed.phase ? { phase: parsed.phase } : {}),
          ...(parsed.progressPct !== null ? { progressPct: parsed.progressPct } : {}),
          summary: parsed.summary,
          ...(parsed.handoff ? { handoff: parsed.handoff } : {}),
          note: parsed.parsedJson ? 'Progress summary synced from recent conversation updates' : 'Progress summary synced from recent conversation notes',
          summaryConvId: sumRes.conversationId ?? cfg.summaryConvId ?? null,
        },
      },
      actor,
    );
    report.summarized.push({
      taskId: task.name,
      status: nextStatus ?? task.status,
      progressPct: parsed.progressPct,
      summaryConvId: sumRes.conversationId ?? cfg.summaryConvId ?? null,
    });
  }

  return report;
}

export interface ReconcilePassReport {
  checked: number;
  transitions: Array<{
    taskId: string;
    fromStatus: string;
    toStatus: string;
    phase: string;
    action: 'block' | 'unblock' | 'refresh-blockers';
    reason: string;
  }>;
  wouldTransition: Array<{
    taskId: string;
    fromStatus: string;
    toStatus: string;
    phase: string;
    action: 'block' | 'unblock' | 'refresh-blockers';
    reason: string;
  }>;
  errors: Array<{ taskId: string; error: string }>;
}

export async function runReconcileStatesPass(
  rawConfig: GeminiTaskSchedulerConfig,
  deps: GeminiTaskSchedulerDeps,
): Promise<ReconcilePassReport> {
  const cfg = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig };
  const dryRun = cfg.dryRun !== false;
  const now = (deps.now ?? Date.now)();
  const actor = (deps.actor ?? (() => schedulerActor(now)))();
  const tasks = await (deps.listTasks ?? listGeminiTaskDocs)();

  const candidates = tasks.filter((t) => {
    if (t.removed || t.assignment) return false;
    if (cfg.taskId && t.name !== cfg.taskId) return false;
    return t.status === 'pending' || t.status === 'blocked';
  });

  const report: ReconcilePassReport = {
    checked: candidates.length,
    transitions: [],
    wouldTransition: [],
    errors: [],
  };

  for (const task of candidates) {
    const dec = evaluateAutoDependencyState(task, tasks);
    if (dec.action === 'none') continue;
    const item = {
      taskId: task.name,
      fromStatus: task.status,
      toStatus: dec.targetStatus,
      phase: dec.targetPhase,
      action: dec.action,
      reason: dec.reason,
    };
    if (dryRun) {
      report.wouldTransition.push(item);
      continue;
    }
    try {
      await deps.rawUpdate!(
        task.name,
        {
          status: dec.targetStatus,
          phase: dec.targetPhase,
          blockers: dec.targetBlockers,
          appendUpdate: {
            source: 'scheduler-dispatch',
            by: 'gemini-task-scheduler',
            status: dec.targetStatus,
            phase: dec.targetPhase,
            note: dec.reason,
          },
        },
        actor,
      );
      report.transitions.push(item);
    } catch (e) {
      report.errors.push({ taskId: task.name, error: (e as Error).message });
    }
  }

  return report;
}

export interface DispatchPassReport {
  checked: number;
  atCapacity: boolean;
  runningCount: number;
  dispatched: Array<{
    taskId: string;
    title: string;
    runtime: GeminiTaskRuntime;
    account: string;
    conversationId: string | null;
    sessionId: string | null;
    mentionsApplied?: DispatchMentionResult[];
  }>;
  wouldDispatch: Array<{ taskId: string; title: string; runtime: GeminiTaskRuntime; account: string; node: string | null; mode: GeminiTaskMode }>;
  skipped: Array<{ taskId: string; reason: string }>;
  errors: Array<{ taskId: string; error: string }>;
}

export async function runDispatchPass(
  rawConfig: GeminiTaskSchedulerConfig,
  deps: GeminiTaskSchedulerDeps,
): Promise<DispatchPassReport> {
  const cfg = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig };
  const dryRun = cfg.dryRun !== false;
  const now = (deps.now ?? Date.now)();
  const actor = (deps.actor ?? (() => schedulerActor(now)))();
  const tasks = await (deps.listTasks ?? listGeminiTaskDocs)();
  const policy: CapacityPolicy = {
    maxConcurrentPerAccount: cfg.maxConcurrentPerAccount,
    maxFiveHourUsedPct: cfg.maxFiveHourUsedPct,
    maxWeeklyUsedPct: cfg.maxWeeklyUsedPct,
    maxDailyUsedPct: cfg.maxDailyUsedPct,
  };

  const runningCount = tasks.filter(
    (t) => !t.removed && (t.status === 'running' || t.status === 'waiting_for_user'),
  ).length;

  const readyPending = tasks
    .filter((t) => !t.removed && t.status === 'pending')
    .filter((t) => !cfg.taskId || t.name === cfg.taskId)
    .filter((t) => computeTaskReadiness(t, tasks).ready)
    .sort(compareTasksByPriority);

  const report: DispatchPassReport = {
    checked: readyPending.length,
    atCapacity: runningCount >= cfg.maxConcurrentTotal,
    runningCount,
    dispatched: [],
    wouldDispatch: [],
    skipped: [],
    errors: [],
  };

  if (report.atCapacity || readyPending.length === 0) return report;

  const slots = Math.min(cfg.maxDispatchesPerTick, cfg.maxConcurrentTotal - runningCount);
  const geminiRaw = await (deps.discoverGeminiAccounts ? deps.discoverGeminiAccounts() : Promise.resolve([]));
  const agRaw = await (deps.discoverAntigravityAccounts ? deps.discoverAntigravityAccounts() : Promise.resolve([]));
  let workingTasks = [...tasks];

  for (const task of readyPending) {
    if (report.dispatched.length + report.wouldDispatch.length >= slots) break;
    // Re-check readiness against updated workingTasks (respect exclusiveKey within the same tick!)
    const readiness = computeTaskReadiness(task, workingTasks);
    if (!readiness.ready) {
      report.skipped.push({ taskId: task.name, reason: readiness.exclusiveConflict ? 'exclusive-conflict' : 'dependencies-unmet' });
      continue;
    }

    const wantAntigravityWeb = task.targetRuntime === 'antigravity-web';
    const wantAntigravityLocal = task.targetRuntime === 'antigravity-local';
    if (wantAntigravityLocal) {
      report.skipped.push({ taskId: task.name, reason: 'antigravity-local requires manual pickup via gemini_task_claim' });
      continue;
    }

    const candidates = wantAntigravityWeb
      ? evaluateAntigravityAccounts(agRaw, workingTasks, policy)
      : evaluateGeminiAccounts(geminiRaw, workingTasks, policy);

    const picked = selectBestAccountForTask(task, candidates);
    if (!picked.ok) {
      report.skipped.push({ taskId: task.name, reason: picked.reason });
      continue;
    }

    // For Gemini accounts, verify @Lm Assist connector is configured (falling over to next eligible account if not).
    let chosen: AccountCandidate | null = null;
    const runtime: GeminiTaskRuntime = wantAntigravityWeb
      ? 'antigravity-web'
      : task.targetRuntime === 'gemini-chat' || task.geminiMode === 'chat'
        ? 'gemini-chat'
        : 'gemini-task';
    const requestedConnector =
      (task.connectorMention || '').trim() ||
      (cfg.defaultConnectorMention || '').trim() ||
      DEFAULT_CONNECTOR_MENTION;
    let resolvedConnector = requestedConnector;

    if (wantAntigravityWeb || !cfg.requireConnector || !deps.checkAccountConnector) {
      chosen = picked.account;
    } else {
      const eligibleList = task.preferredAccount ? [picked.account] : picked.ranked.filter((c) => c.eligible);
      const failures: string[] = [];
      for (const cand of eligibleList) {
        const chk = await deps.checkAccountConnector(cand, requestedConnector);
        if (chk.ok) {
          chosen = cand;
          if (chk.displayName && chk.displayName.trim()) {
            resolvedConnector = chk.displayName.trim();
          }
          break;
        }
        failures.push(`${cand.profile}: ${chk.reason || 'connector missing'}`);
      }
      if (!chosen) {
        report.skipped.push({
          taskId: task.name,
          reason: `connector "${requestedConnector}" missing on eligible account(s) (${failures.join('; ')})`,
        });
        continue;
      }
    }

    const mode: GeminiTaskMode = runtime === 'gemini-chat' ? 'chat' : 'task';
    if (dryRun) {
      report.wouldDispatch.push({
        taskId: task.name,
        title: task.title,
        runtime,
        account: chosen.profile,
        node: chosen.node,
        mode,
      });
      // Reserve slot virtually inside workingTasks so dry-run doesn't double-book one account
      workingTasks = workingTasks.map((t) =>
        t.name === task.name
          ? {
              ...t,
              status: 'running',
              assignment: {
                runtime,
                account: chosen!.profile,
                node: chosen!.node,
                claimedAt: now,
                dispatchedBy: 'scheduler',
                claimDigest: '0'.repeat(64),
              },
            }
          : t,
      );
      continue;
    }

    let claimed: { doc: GeminiTaskDoc; ownerToken: string };
    try {
      claimed = await deps.claimTask!(
        task.name,
        {
          runtime,
          account: chosen.profile,
          node: chosen.node,
          mode,
          dispatchedBy: 'scheduler',
          note: `Assigned to ${runtime} (${chosen.profile})`,
        },
        actor,
      );
    } catch (e) {
      report.skipped.push({ taskId: task.name, reason: (e as Error).message });
      continue;
    }

    const launchPrompt = buildGeminiTaskLaunchPrompt(claimed.doc, claimed.ownerToken, readiness);
    const dispatchRes = wantAntigravityWeb
      ? await deps.dispatchToAntigravity!({
          account: chosen,
          task: claimed.doc,
          prompt: launchPrompt,
          title: `${task.title} [${task.name}]`,
          mode,
          connectorMention: resolvedConnector,
          requireMentions: false,
          model: task.model || undefined,
          thinkingLevel: task.thinkingLevel || undefined,
        })
      : await deps.dispatchToGemini!({
          account: chosen,
          task: claimed.doc,
          prompt: launchPrompt,
          title: `${task.title} [${task.name}]`,
          mode,
          connectorMention: resolvedConnector,
          requireMentions: cfg.requireConnector !== false,
          model: task.model || undefined,
          thinkingLevel: task.thinkingLevel || undefined,
        });

    if (!dispatchRes.ok) {
      // Roll back cleanly to pending so the task is never stranded!
      await deps.rawUpdate!(
        task.name,
        {
          releaseToPending: true,
          appendUpdate: {
            source: 'scheduler-dispatch',
            by: 'gemini-task-scheduler',
            status: 'pending',
            note: `Start attempt failed (${dispatchRes.code || 'ERROR'}): ${dispatchRes.message || 'unknown error'} — returned to pending`,
          },
        },
        actor,
      );
      report.errors.push({ taskId: task.name, error: `${dispatchRes.code || 'ERROR'}: ${dispatchRes.message || 'dispatch failed'}` });
      continue;
    }

    const updated = await deps.rawUpdate!(
      task.name,
      {
        assignmentPatch: {
          conversationId: dispatchRes.conversationId ?? null,
          sessionId: dispatchRes.sessionId ?? null,
          url: dispatchRes.url ?? null,
          dispatchedAt: now,
        },
        appendUpdate: {
          source: 'scheduler-dispatch',
          by: 'gemini-task-scheduler',
          status: 'running',
          note: `Started on ${runtime} (${chosen.profile})${dispatchRes.conversationId ? ` (${dispatchRes.conversationId})` : ''}`,
        },
      },
      actor,
    );
    workingTasks = workingTasks.map((t) => (t.name === task.name ? updated.doc : t));
    if (task.exclusiveKey && task.exclusiveKey.trim()) {
      const lockKey = task.exclusiveKey.trim();
      for (const sibling of workingTasks) {
        if (sibling.name === task.name || sibling.removed || sibling.assignment || sibling.status !== 'pending') continue;
        if (sibling.exclusiveKey.trim() !== lockKey) continue;
        const dec = evaluateAutoDependencyState(sibling, workingTasks);
        if (dec.action !== 'none') {
          try {
            const sibRes = await deps.rawUpdate!(
              sibling.name,
              {
                status: dec.targetStatus,
                phase: dec.targetPhase,
                blockers: dec.targetBlockers,
                appendUpdate: {
                  source: 'scheduler-dispatch',
                  by: 'gemini-task-scheduler',
                  status: dec.targetStatus,
                  phase: dec.targetPhase,
                  note: dec.reason,
                },
              },
              actor,
            );
            workingTasks = workingTasks.map((t) => (t.name === sibling.name ? sibRes.doc : t));
          } catch { /* best-effort lock state sync */ }
        }
      }
    }
    report.dispatched.push({
      taskId: task.name,
      title: task.title,
      runtime,
      account: chosen.profile,
      conversationId: dispatchRes.conversationId ?? null,
      sessionId: dispatchRes.sessionId ?? null,
      ...(dispatchRes.mentionsApplied ? { mentionsApplied: dispatchRes.mentionsApplied } : {}),
    });
  }

  return report;
}

export async function runGeminiTaskSchedulerTick(
  rawConfig: GeminiTaskSchedulerConfig,
  ctx: { dryRunForced?: boolean } = {},
  deps?: GeminiTaskSchedulerDeps,
): Promise<{
  dryRun: boolean;
  summarize: SummarizePassReport | null;
  reconcile: ReconcilePassReport | null;
  dispatch: DispatchPassReport | null;
  outcome: JobRunOutcome;
}> {
  const effectiveDeps = deps ?? createLiveSchedulerDeps(rawConfig.port);
  const dryRun = ctx.dryRunForced ? true : rawConfig.dryRun !== false;
  const cfg: GeminiTaskSchedulerConfig = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig, dryRun };
  const mode = cfg.mode ?? 'all';

  const summarize =
    mode === 'dispatch' || mode === 'reconcile' ? null : await runMonitorAndSummarizePass(cfg, effectiveDeps);
  const reconcile = mode === 'summarize' ? null : await runReconcileStatesPass(cfg, effectiveDeps);
  const dispatch =
    mode === 'summarize' || mode === 'reconcile' ? null : await runDispatchPass(cfg, effectiveDeps);

  const parts: string[] = [];
  if (dryRun) parts.push('[dry-run]');
  if (summarize) {
    parts.push(
      `sum: ${summarize.summarized.length} updated, ${summarize.wouldSummarize.length} would, ${summarize.skipped.length} skip` +
        (summarize.errors.length ? `, ${summarize.errors.length} err` : ''),
    );
  }
  if (reconcile && (reconcile.transitions.length > 0 || reconcile.wouldTransition.length > 0 || reconcile.errors.length > 0 || mode === 'reconcile')) {
    parts.push(
      `reconcile: ${reconcile.transitions.length} updated, ${reconcile.wouldTransition.length} would` +
        (reconcile.errors.length ? `, ${reconcile.errors.length} err` : ''),
    );
  }
  if (dispatch) {
    parts.push(
      `dispatch: ${dispatch.dispatched.length} launched, ${dispatch.wouldDispatch.length} would` +
        (dispatch.atCapacity ? ' (at-cap)' : '') +
        `, ${dispatch.skipped.length} skip` +
        (dispatch.errors.length ? `, ${dispatch.errors.length} err` : ''),
    );
  }
  const hasErrors = Boolean(
    (summarize?.errors.length ?? 0) > 0 ||
      (reconcile?.errors.length ?? 0) > 0 ||
      (dispatch?.errors.length ?? 0) > 0,
  );
  const outcome: JobRunOutcome = {
    result: parts.join(' | ') || 'no-op',
    status: hasErrors ? 'error' : 'ok',
  };

  return { dryRun, summarize, reconcile, dispatch, outcome };
}
