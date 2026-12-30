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
  buildGeminiTaskFailoverPrompt,
  buildGeminiTaskLaunchPrompt,
  buildGeminiTaskResumePrompt,
  buildSummaryPrompt,
  compareTasksByPriority,
  computeTaskReadiness,
  detectDeterministicStuckHints,
  evaluateAutoDependencyState,
  formatTaskDomEnrichment,
  hydrateSubTasks,
  isOpaqueActionCardStub,
  parseSummaryResponse,
  type AccountQuotaHint,
  type GeminiTaskDoc,
  type GeminiTaskMode,
  type GeminiTaskResumeStrategy,
  type GeminiTaskRuntime,
  type GeminiTaskStuckReason,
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
  mode?: 'all' | 'poll' | 'reconcile' | 'dispatch' | 'summarize' | 'resume';
  taskId?: string;
  forceSummarize?: boolean;
  forceResume?: boolean;
  autoResumeStuck?: boolean;
  stuckIdleMinutes?: number;
  maxResumesPerTask?: number;
  resumeCooldownMinutes?: number;
  maxResumesPerTick?: number;
  allowAccountFailover?: boolean;
  attachConnectorOnResume?: boolean;
  resumeStrategyOverride?: GeminiTaskResumeStrategy | 'auto';
  resumeMessage?: string;
  resumeTargetAccount?: string;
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
    | 'autoResumeStuck'
    | 'stuckIdleMinutes'
    | 'maxResumesPerTask'
    | 'resumeCooldownMinutes'
    | 'maxResumesPerTick'
    | 'allowAccountFailover'
    | 'attachConnectorOnResume'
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
  autoResumeStuck: true,
  stuckIdleMinutes: 15,
  maxResumesPerTask: 3,
  resumeCooldownMinutes: 10,
  maxResumesPerTick: 2,
  allowAccountFailover: true,
  attachConnectorOnResume: true,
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

export interface ResumeGeminiRequest {
  account: string;
  node?: string | null;
  convId: string;
  mode: GeminiTaskMode;
  prompt: string;
  connectorMention?: string;
  attachConnector: boolean;
  requireMentions: boolean;
}

export interface ResumeAntigravityRequest {
  account?: string | null;
  convId: string;
  prompt: string;
}

export interface GeminiTaskSchedulerDeps {
  now?: () => number;
  actor?: () => MissionActor;
  listTasks?: () => Promise<GeminiTaskDoc[]>;
  claimTask?: (id: string, info: ClaimInfo, actor: MissionActor) => Promise<{ doc: GeminiTaskDoc; ownerToken: string }>;
  rawUpdate?: (id: string, patch: RawTaskUpdateInput, actor: MissionActor) => Promise<{ doc: GeminiTaskDoc; ownerToken?: string }>;
  discoverGeminiAccounts?: () => Promise<AccountCapacityInput[]>;
  discoverAntigravityAccounts?: () => Promise<AntigravityRateLimitSnapshotInput[]>;
  checkAccountConnector?: (
    account: AccountCandidate,
    connectorName: string,
  ) => Promise<{ ok: boolean; displayName?: string; reason?: string }>;
  dispatchToGemini?: (req: DispatchRequest) => Promise<DispatchResult>;
  dispatchToAntigravity?: (req: DispatchRequest) => Promise<DispatchResult>;
  resumeInGemini?: (req: ResumeGeminiRequest) => Promise<DispatchResult>;
  resumeInAntigravity?: (req: ResumeAntigravityRequest) => Promise<DispatchResult>;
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
      return { doc: r.doc, ...(r.ownerToken ? { ownerToken: r.ownerToken } : {}) };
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
            roles: Array.isArray((a as { roles?: string[] }).roles) ? (a as { roles?: string[] }).roles : [],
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
              roles: Array.isArray((a as { roles?: string[] }).roles) ? (a as { roles?: string[] }).roles : [],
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
    resumeInGemini: async (req) => {
      try {
        const { thisNode } = require('../mission/mission-store') as typeof import('../mission/mission-store');
        const selfNode = thisNode();
        const isPeer = Boolean(req.node && req.node !== selfNode);
        const mention = (req.connectorMention || '').trim() || DEFAULT_CONNECTOR_MENTION;
        const payload = {
          account: req.account,
          createNew: false,
          convId: req.convId,
          mode: req.mode,
          prompt: req.prompt,
          ...(req.attachConnector ? { mentions: [mention], requireMentions: req.requireMentions } : {}),
          waitForReply: false,
          timeoutMs: 25_000,
        };
        const verifyMentions = (applied?: DispatchMentionResult[]): string | null => {
          if (!req.attachConnector || !req.requireMentions) return null;
          if (!Array.isArray(applied) || applied.length === 0) {
            return 'Required @ connector mention was not verified as attached before resume submit.';
          }
          const bad = applied.filter((m) => !m.ok || m.chipVerified === false);
          if (bad.length > 0) {
            return `Required @ connector mention failed verification: ${bad.map((m) => m.name).join(', ')}`;
          }
          return null;
        };
        if (isPeer && req.node) {
          const { proxyPeerGeminiPost } =
            require('../utils/gemini-web-peer') as typeof import('../utils/gemini-web-peer');
          const r = (await proxyPeerGeminiPost(req.node, '/gemini-web/browser/send', {
            ...payload,
            _localOnly: true,
          })) as {
            success?: boolean;
            data?: { conversationId?: string | null; url?: string | null; mentionsApplied?: DispatchMentionResult[] };
            error?: { code?: string; message?: string };
          };
          if (!r?.success) {
            return { ok: false, code: r?.error?.code || 'PEER_RESUME_FAILED', message: r?.error?.message || 'peer resume send failed' };
          }
          const mErr = verifyMentions(r.data?.mentionsApplied);
          if (mErr) {
            return { ok: false, code: 'CONNECTOR_MENTION_FAILED', message: mErr, mentionsApplied: r.data?.mentionsApplied };
          }
          return { ok: true, conversationId: r.data?.conversationId ?? req.convId, url: r.data?.url ?? null, mentionsApplied: r.data?.mentionsApplied };
        }
        const { geminiWebCdpSend } =
          require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
        const r = await geminiWebCdpSend(payload);
        if (!r.ok) return { ok: false, code: r.code, message: r.message };
        const mErr = verifyMentions(r.mentionsApplied);
        if (mErr) {
          return { ok: false, code: 'CONNECTOR_MENTION_FAILED', message: mErr, mentionsApplied: r.mentionsApplied };
        }
        return { ok: true, conversationId: r.conversationId ?? req.convId, url: r.url, mentionsApplied: r.mentionsApplied };
      } catch (e) {
        return { ok: false, code: 'RESUME_EXCEPTION', message: (e as Error).message };
      }
    },
    resumeInAntigravity: async (req) => {
      try {
        const { antigravityWebAction } =
          require('../antigravity/antigravity-web-cdp') as typeof import('../antigravity/antigravity-web-cdp');
        const r = await antigravityWebAction('send', {
          account: req.account || undefined,
          convId: req.convId,
          prompt: req.prompt,
          waitForReply: false,
        });
        if (!r.ok) return { ok: false, code: r.code, message: r.message };
        return { ok: true, sessionId: req.convId, conversationId: req.convId };
      } catch (e) {
        return { ok: false, code: 'AG_RESUME_EXCEPTION', message: (e as Error).message };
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
          const normalized = normalizeTurnsFromGemini(turnsRaw);
          if (!isPeer && normalized.length > 0) {
            const lastAssistantIdx = [...normalized].map((t) => t.role).lastIndexOf('assistant');
            const lastAssistant = lastAssistantIdx >= 0 ? normalized[lastAssistantIdx] : null;
            if (!lastAssistant || isOpaqueActionCardStub(lastAssistant.text)) {
              try {
                const { geminiWebCdpInspectTaskDom } =
                  require('../utils/gemini-web-cdp') as typeof import('../utils/gemini-web-cdp');
                const domRes = await geminiWebCdpInspectTaskDom({
                  account: a.account || undefined,
                  convId: a.conversationId,
                  navigateIfNeeded: true,
                });
                if (domRes.ok) {
                  const enriched = formatTaskDomEnrichment(domRes.data);
                  if (lastAssistantIdx >= 0) {
                    const prevText = normalized[lastAssistantIdx].text;
                    normalized[lastAssistantIdx] = {
                      ...normalized[lastAssistantIdx],
                      text: isOpaqueActionCardStub(prevText) ? enriched : `${prevText}\n\n${enriched}`,
                    };
                  } else {
                    normalized.push({ role: 'assistant', text: enriched });
                  }
                }
              } catch { /* best-effort DOM enrichment */ }
            }
          }
          return {
            ok: true,
            turns: normalized,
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
  summarized: Array<{
    taskId: string;
    status: string;
    progressPct: number | null;
    progressState: string;
    stuckReason: string;
    resumable: boolean;
    summaryConvId: string | null;
  }>;
  wouldSummarize: Array<{ taskId: string; title: string; turnCount: number; idleCheck?: boolean }>;
  skipped: Array<{ taskId: string; reason: string }>;
  errors: Array<{ taskId: string; error: string }>;
}

function accountQuotaHintFor(
  task: GeminiTaskDoc,
  evaluatedGemini: readonly AccountCandidate[],
): { hint: AccountQuotaHint | null; note: string } {
  const acct = task.assignment?.account;
  if (!acct) return { hint: null, note: '' };
  const cand = evaluatedGemini.find(
    (c) =>
      c.profile.toLowerCase() === acct.toLowerCase() ||
      Boolean(c.email && c.email.toLowerCase() === acct.toLowerCase()),
  );
  if (!cand) return { hint: null, note: '' };
  const hint: AccountQuotaHint = {
    fiveHourlyUsedPct: cand.usage.fiveHourlyUsedPct,
    weeklyUsedPct: cand.usage.weeklyUsedPct,
    fiveHourlyRefreshAt: cand.usage.fiveHourlyRefreshAt,
    weeklyRefreshAt: cand.usage.weeklyRefreshAt,
  };
  const parts: string[] = [];
  if (typeof cand.usage.fiveHourlyUsedPct === 'number') {
    parts.push(`5h used ${cand.usage.fiveHourlyUsedPct}%${cand.usage.fiveHourlyRefreshAt ? ` (resets ${cand.usage.fiveHourlyRefreshAt})` : ''}`);
  }
  if (typeof cand.usage.weeklyUsedPct === 'number') {
    parts.push(`weekly used ${cand.usage.weeklyUsedPct}%${cand.usage.weeklyRefreshAt ? ` (resets ${cand.usage.weeklyRefreshAt})` : ''}`);
  }
  return { hint, note: parts.join(', ') };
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
  const idleStallMs = Math.max(1, cfg.stuckIdleMinutes) * 60_000;

  let evaluatedGemini: AccountCandidate[] = [];
  if (deps.discoverGeminiAccounts) {
    try {
      const rawGem = await deps.discoverGeminiAccounts();
      evaluatedGemini = evaluateGeminiAccounts(rawGem, tasks, {
        maxConcurrentPerAccount: cfg.maxConcurrentPerAccount,
        maxFiveHourUsedPct: cfg.maxFiveHourUsedPct,
        maxWeeklyUsedPct: cfg.maxWeeklyUsedPct,
        maxDailyUsedPct: cfg.maxDailyUsedPct,
      });
    } catch { /* best-effort quota hints */ }
  }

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
    const digestChanged = task.assignment?.lastObservedDigest !== digest;
    const lastChangeRef =
      task.assignment?.lastDigestChangedAt ??
      task.assignment?.lastObservedAt ??
      task.assignment?.dispatchedAt ??
      task.assignment?.claimedAt ??
      0;
    const idleElapsedMs = lastChangeRef > 0 ? now - lastChangeRef : 0;
    const idleCheckCooldownOk =
      !task.assignment?.lastIdleCheckAt || now - task.assignment.lastIdleCheckAt >= idleStallMs;
    const isIdleStalled =
      !digestChanged &&
      task.status === 'running' &&
      task.progressState !== 'stuck' &&
      idleElapsedMs >= idleStallMs &&
      idleCheckCooldownOk;

    if (!cfg.forceSummarize && !digestChanged && !isIdleStalled) {
      report.skipped.push({ taskId: task.name, reason: 'no new transcript changes since last summary' });
      continue;
    }

    if (dryRun) {
      report.wouldSummarize.push({
        taskId: task.name,
        title: task.title,
        turnCount: readRes.turns.length,
        ...(isIdleStalled ? { idleCheck: true } : {}),
      });
      continue;
    }

    const { hint: quotaHint, note: accountQuotaNote } = accountQuotaHintFor(task, evaluatedGemini);
    const detHints = detectDeterministicStuckHints(readRes.turns, quotaHint);
    const idleMinutes = !digestChanged && idleElapsedMs > 0 ? Math.round(idleElapsedMs / 60_000) : null;

    const prompt = buildSummaryPrompt(task, readRes.turns, {
      idleMinutes,
      accountQuotaNote,
      detectedSignals: detHints.signals,
    });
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

    const parsed = parseSummaryResponse(sumRes.text, detHints);
    let nextStatus =
      cfg.allowStatusTransition && parsed.inferredStatus ? parsed.inferredStatus : undefined;
    let progressState = parsed.progressState;
    let stuckReason = parsed.stuckReason;
    let stuckDetail = parsed.stuckDetail;
    let resumable = parsed.resumable;
    let resumeStrategy = parsed.resumeStrategy;
    let resumeHint = parsed.resumeHint;

    const validSubtaskUpdates =
      Array.isArray(task.subtasks) && task.subtasks.length > 0 && parsed.subtaskUpdates.length > 0
        ? parsed.subtaskUpdates.filter((u) => task.subtasks.some((st) => st.id === u.id))
        : [];

    // Guard against premature "completed" while required sub-tasks remain unfinished.
    if (Array.isArray(task.subtasks) && task.subtasks.length > 0 && (nextStatus === 'completed' || progressState === 'completed')) {
      const simulated = task.subtasks.map((st) => {
        const hit = validSubtaskUpdates.find((u) => u.id === st.id);
        return hit ? { ...st, status: hit.status } : st;
      });
      const { summary: stSum } = hydrateSubTasks(simulated);
      if (stSum.incompleteRequired.length > 0) {
        nextStatus = 'running';
        progressState = 'stuck';
        stuckReason = 'paused_mid_work';
        resumable = true;
        resumeStrategy = 'same_conversation_with_tag';
        stuckDetail = `Conversation stopped with ${stSum.incompleteRequired.length} required sub-task(s) still unfinished: ${stSum.incompleteRequired.map((s) => s.id).join(', ')}`;
        if (!resumeHint) {
          resumeHint = `Please finish the remaining required sub-task(s): ${stSum.incompleteRequired.map((s) => s.id).join(', ')}.`;
        }
      }
    }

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
        progressState,
        stuckReason,
        stuckDetail,
        resumable,
        suggestedResumeStrategy: resumeStrategy,
        suggestedResumePrompt: resumeHint,
        stuckDetectedAt:
          progressState === 'stuck' || progressState === 'needs_user'
            ? (task.stuckDetectedAt ?? now)
            : null,
        assignmentPatch: {
          lastObservedDigest: digest,
          lastObservedTurnCount: readRes.totalTurns ?? readRes.turns.length,
          lastObservedAt: now,
          ...(digestChanged ? { lastDigestChangedAt: now } : {}),
          ...(isIdleStalled ? { lastIdleCheckAt: now } : {}),
        },
        appendUpdate: {
          source: 'scheduler-summary',
          by: 'gemini-task-scheduler',
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(parsed.phase ? { phase: parsed.phase } : {}),
          ...(parsed.progressPct !== null ? { progressPct: parsed.progressPct } : {}),
          summary: parsed.summary,
          ...(parsed.handoff ? { handoff: parsed.handoff } : {}),
          note:
            progressState === 'stuck'
              ? `Detected stuck (${stuckReason}): ${stuckDetail || 'conversation stopped progressing'}`
              : parsed.parsedJson
                ? 'Progress summary synced from recent conversation updates'
                : 'Progress summary synced from recent conversation notes',
          summaryConvId: sumRes.conversationId ?? cfg.summaryConvId ?? null,
        },
      },
      actor,
    );
    report.summarized.push({
      taskId: task.name,
      status: nextStatus ?? task.status,
      progressPct: parsed.progressPct,
      progressState,
      stuckReason,
      resumable,
      summaryConvId: sumRes.conversationId ?? cfg.summaryConvId ?? null,
    });
  }

  return report;
}

export interface ResumePassReport {
  checked: number;
  resumed: Array<{
    taskId: string;
    title: string;
    reason: GeminiTaskStuckReason;
    strategy: GeminiTaskResumeStrategy;
    account: string;
    conversationId: string | null;
    resumeCount: number;
  }>;
  wouldResume: Array<{
    taskId: string;
    title: string;
    reason: GeminiTaskStuckReason;
    strategy: GeminiTaskResumeStrategy;
    account: string;
  }>;
  deferred: Array<{ taskId: string; reason: string; resumeAfterAt?: number | null }>;
  escalatedToUser: Array<{ taskId: string; reason: string }>;
  skipped: Array<{ taskId: string; reason: string }>;
  errors: Array<{ taskId: string; error: string }>;
}

function parseRefreshTimestampMs(iso: string | null | undefined, fallbackMs: number): number {
  if (!iso) return fallbackMs;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > Date.now() ? parsed : fallbackMs;
}

export async function runResumeStuckTasksPass(
  rawConfig: GeminiTaskSchedulerConfig,
  deps: GeminiTaskSchedulerDeps,
): Promise<ResumePassReport> {
  const cfg = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig };
  const dryRun = cfg.dryRun !== false;
  const force = cfg.forceResume === true;
  const now = (deps.now ?? Date.now)();
  const actor = (deps.actor ?? (() => schedulerActor(now)))();
  const tasks = await (deps.listTasks ?? listGeminiTaskDocs)();
  const cooldownMs = Math.max(0, cfg.resumeCooldownMinutes) * 60_000;

  const policy: CapacityPolicy = {
    ...DEFAULT_CAPACITY_POLICY,
    maxConcurrentPerAccount: cfg.maxConcurrentPerAccount,
    maxFiveHourUsedPct: cfg.maxFiveHourUsedPct,
    maxWeeklyUsedPct: cfg.maxWeeklyUsedPct,
    maxDailyUsedPct: cfg.maxDailyUsedPct,
    masterReserveMaxFiveHourUsedPct:
      cfg.masterReserveMaxFiveHourUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxFiveHourUsedPct,
    masterReserveMaxWeeklyUsedPct:
      cfg.masterReserveMaxWeeklyUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxWeeklyUsedPct,
    masterReserveMaxDailyUsedPct:
      cfg.masterReserveMaxDailyUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxDailyUsedPct,
    coderReserveMaxFiveHourUsedPct:
      cfg.coderReserveMaxFiveHourUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxFiveHourUsedPct,
    coderReserveMaxWeeklyUsedPct:
      cfg.coderReserveMaxWeeklyUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxWeeklyUsedPct,
    coderReserveMaxDailyUsedPct:
      cfg.coderReserveMaxDailyUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxDailyUsedPct,
  };

  const report: ResumePassReport = {
    checked: 0,
    resumed: [],
    wouldResume: [],
    deferred: [],
    escalatedToUser: [],
    skipped: [],
    errors: [],
  };

  if (!cfg.autoResumeStuck && !force) {
    return report;
  }

  const candidates = tasks.filter((t) => {
    if (t.removed || !t.assignment) return false;
    if (cfg.taskId && t.name !== cfg.taskId) return false;
    if (t.status !== 'running' && t.status !== 'waiting_for_user' && t.status !== 'blocked') return false;
    if (force) return true;
    return t.progressState === 'stuck' && t.resumable === true;
  });
  report.checked = candidates.length;
  if (candidates.length === 0) return report;

  const geminiRaw = await (deps.discoverGeminiAccounts ? deps.discoverGeminiAccounts() : Promise.resolve([]));
  const evaluatedGemini = evaluateGeminiAccounts(geminiRaw, tasks, policy);

  for (const task of candidates) {
    if (!force && report.resumed.length + report.wouldResume.length >= cfg.maxResumesPerTick) {
      report.skipped.push({ taskId: task.name, reason: `maxResumesPerTick (${cfg.maxResumesPerTick}) reached` });
      continue;
    }

    const assign = task.assignment!;
    const reason: GeminiTaskStuckReason =
      task.stuckReason && task.stuckReason !== 'none' ? task.stuckReason : 'unknown';
    const currentResumeCount = assign.resumeCount ?? 0;

    // 1. Circuit breaker on repeated auto-resume failures
    if (!force && currentResumeCount >= cfg.maxResumesPerTask) {
      if (!dryRun) {
        await deps.rawUpdate!(
          task.name,
          {
            status: 'waiting_for_user',
            progressState: 'needs_user',
            resumable: false,
            suggestedResumeStrategy: 'needs_human',
            blockers: [
              ...task.blockers.filter((b) => !b.includes('max auto-resume attempts')),
              `Reached max auto-resume attempts (${currentResumeCount}/${cfg.maxResumesPerTask}) for ${reason}`,
            ],
            appendUpdate: {
              source: 'scheduler-resume',
              by: 'gemini-task-scheduler',
              status: 'waiting_for_user',
              note: `Escalated to user after ${currentResumeCount} resume attempts (${reason})`,
            },
          },
          actor,
        );
      }
      report.escalatedToUser.push({
        taskId: task.name,
        reason: `reached maxResumesPerTask (${currentResumeCount}/${cfg.maxResumesPerTask})`,
      });
      continue;
    }

    // 2. Cooldown guard
    if (!force && assign.lastResumeAt && now - assign.lastResumeAt < cooldownMs) {
      const minsLeft = Math.ceil((cooldownMs - (now - assign.lastResumeAt)) / 60_000);
      report.skipped.push({ taskId: task.name, reason: `resume cooldown active (${minsLeft}m left)` });
      continue;
    }

    // 3. Human-only tasks never auto-resume
    const baseStrategy: GeminiTaskResumeStrategy =
      cfg.resumeStrategyOverride && cfg.resumeStrategyOverride !== 'auto'
        ? cfg.resumeStrategyOverride
        : task.suggestedResumeStrategy && task.suggestedResumeStrategy !== 'none'
          ? task.suggestedResumeStrategy
          : reason === 'rate_limit_5h'
            ? 'wait_for_quota_reset'
            : reason === 'rate_limit_weekly'
              ? 'failover_new_account'
              : reason === 'needs_user_input'
                ? 'needs_human'
                : 'same_conversation_with_tag';

    if (!force && (reason === 'needs_user_input' || baseStrategy === 'needs_human')) {
      report.skipped.push({ taskId: task.name, reason: 'task requires human input (needs_human)' });
      continue;
    }

    // 4. Local Antigravity IDE sessions cannot be pushed externally
    if (assign.runtime === 'antigravity-local') {
      report.skipped.push({ taskId: task.name, reason: 'antigravity-local requires manual resume in IDE' });
      continue;
    }

    const isGemini = assign.runtime === 'gemini-task' || assign.runtime === 'gemini-chat';
    const currentAccount = assign.account
      ? evaluatedGemini.find(
          (c) =>
            c.profile.toLowerCase() === assign.account!.toLowerCase() ||
            Boolean(c.email && c.email.toLowerCase() === assign.account!.toLowerCase()),
        ) ?? null
      : null;

    const requestedConnector =
      (task.connectorMention || '').trim() ||
      (cfg.defaultConnectorMention || '').trim() ||
      DEFAULT_CONNECTOR_MENTION;

    // 5. Resolve strategy for quota exhaustion (wait vs same-conv recover vs failover)
    let chosenStrategy: GeminiTaskResumeStrategy = baseStrategy;
    let failoverTarget: AccountCandidate | null = null;

    if (
      isGemini &&
      (baseStrategy === 'wait_for_quota_reset' ||
        baseStrategy === 'failover_new_account' ||
        reason === 'rate_limit_5h' ||
        reason === 'rate_limit_weekly')
    ) {
      const fiveHOk =
        !currentAccount ||
        currentAccount.usage.fiveHourlyUsedPct === null ||
        currentAccount.usage.fiveHourlyUsedPct < cfg.maxFiveHourUsedPct;
      const weeklyOk =
        !currentAccount ||
        currentAccount.usage.weeklyUsedPct === null ||
        currentAccount.usage.weeklyUsedPct < cfg.maxWeeklyUsedPct;

      if (baseStrategy !== 'failover_new_account' && fiveHOk && weeklyOk && (!assign.resumeAfterAt || now >= assign.resumeAfterAt)) {
        chosenStrategy = 'same_conversation_with_tag';
      } else {
        // Look for an alternate eligible account if failover is allowed
        const allowFailover =
          cfg.allowAccountFailover &&
          (baseStrategy === 'failover_new_account' || !task.preferredAccount || force);
        if (allowFailover) {
          const pool = evaluatedGemini.filter(
            (c) =>
              c.profile.toLowerCase() !== (assign.account || '').toLowerCase() &&
              (!cfg.resumeTargetAccount || c.profile.toLowerCase() === cfg.resumeTargetAccount.toLowerCase()),
          );
          const pick = selectBestAccountForTask({ preferredAccount: cfg.resumeTargetAccount || '', targetNode: task.targetNode, accountRole: task.accountRole }, pool, policy);
          if (pick.ok) {
            const eligibleList = cfg.resumeTargetAccount ? [pick.account] : pick.ranked.filter((c) => c.eligible);
            for (const cand of eligibleList) {
              if (!cfg.requireConnector || !deps.checkAccountConnector) {
                failoverTarget = cand;
                break;
              }
              const chk = await deps.checkAccountConnector(cand, requestedConnector);
              if (chk.ok) {
                failoverTarget = cand;
                break;
              }
            }
          }
        }
        if (failoverTarget) {
          chosenStrategy = 'failover_new_account';
        } else if (!force) {
          const refreshIso =
            reason === 'rate_limit_weekly'
              ? currentAccount?.usage.weeklyRefreshAt
              : currentAccount?.usage.fiveHourlyRefreshAt;
          const resumeAfterAt = parseRefreshTimestampMs(refreshIso, now + 30 * 60_000);
          const waitPhase = reason === 'rate_limit_weekly' ? 'waiting-weekly-reset' : 'waiting-5h-reset';
          if (!dryRun) {
            await deps.rawUpdate!(
              task.name,
              {
                status: 'blocked',
                phase: waitPhase,
                assignmentPatch: { resumeAfterAt },
                appendUpdate: {
                  source: 'scheduler-resume',
                  by: 'gemini-task-scheduler',
                  status: 'blocked',
                  phase: waitPhase,
                  note: `Deferred until quota resets (${new Date(resumeAfterAt).toISOString()}) — no alternate eligible account available`,
                },
              },
              actor,
            );
          }
          report.deferred.push({
            taskId: task.name,
            reason: `quota-exhausted (${waitPhase})`,
            resumeAfterAt,
          });
          continue;
        } else {
          chosenStrategy = 'same_conversation_with_tag';
        }
      }
    }

    // 6. Execute failover to a brand-new eligible account
    if (chosenStrategy === 'failover_new_account' && isGemini) {
      if (!failoverTarget) {
        const pool = evaluatedGemini.filter(
          (c) =>
            c.profile.toLowerCase() !== (assign.account || '').toLowerCase() &&
            (!cfg.resumeTargetAccount || c.profile.toLowerCase() === cfg.resumeTargetAccount.toLowerCase()),
        );
        const pick = selectBestAccountForTask({ preferredAccount: cfg.resumeTargetAccount || '', targetNode: task.targetNode, accountRole: task.accountRole }, pool, policy);
        if (pick.ok) failoverTarget = pick.account;
      }
      if (!failoverTarget) {
        report.deferred.push({ taskId: task.name, reason: 'no eligible alternate account for failover' });
        continue;
      }
      let resolvedConnector = requestedConnector;
      if (cfg.requireConnector && deps.checkAccountConnector) {
        const chk = await deps.checkAccountConnector(failoverTarget, requestedConnector);
        if (!chk.ok) {
          report.deferred.push({ taskId: task.name, reason: `connector missing on failover account ${failoverTarget.profile}` });
          continue;
        }
        if (chk.displayName?.trim()) resolvedConnector = chk.displayName.trim();
      }
      if (dryRun) {
        report.wouldResume.push({
          taskId: task.name,
          title: task.title,
          reason,
          strategy: 'failover_new_account',
          account: failoverTarget.profile,
        });
        continue;
      }
      const mode: GeminiTaskMode = assign.mode === 'chat' ? 'chat' : 'task';
      const reRes = await deps.rawUpdate!(
        task.name,
        {
          reassign: {
            runtime: assign.runtime,
            account: failoverTarget.profile,
            node: failoverTarget.node,
            mode,
            dispatchedBy: 'scheduler',
          },
        },
        actor,
      );
      const newToken = reRes.ownerToken || '';
      const readiness = computeTaskReadiness(task, tasks);
      const prompt = buildGeminiTaskFailoverPrompt(reRes.doc, newToken, readiness, {
        fromAccount: assign.account,
        reason,
        customMessage: cfg.resumeMessage,
      });
      const dispatchRes = await deps.dispatchToGemini!({
        account: failoverTarget,
        task: reRes.doc,
        prompt,
        title: `${task.title} [${task.name}]`,
        mode,
        connectorMention: resolvedConnector,
        requireMentions: cfg.requireConnector !== false,
        model: task.model || undefined,
        thinkingLevel: task.thinkingLevel || undefined,
      });
      if (!dispatchRes.ok) {
        await deps.rawUpdate!(
          task.name,
          {
            status: 'blocked',
            progressState: 'stuck',
            stuckReason: reason,
            resumable: true,
            appendUpdate: {
              source: 'scheduler-resume',
              by: 'gemini-task-scheduler',
              status: 'blocked',
              note: `Failover launch to ${failoverTarget.profile} failed (${dispatchRes.code || 'ERROR'}): ${dispatchRes.message || 'unknown'}`,
            },
          },
          actor,
        );
        report.errors.push({ taskId: task.name, error: `failover failed: ${dispatchRes.message || dispatchRes.code}` });
        continue;
      }
      const nextCount = currentResumeCount + 1;
      await deps.rawUpdate!(
        task.name,
        {
          status: 'running',
          progressState: 'progressing',
          stuckReason: 'none',
          stuckDetail: '',
          resumable: false,
          suggestedResumeStrategy: 'none',
          suggestedResumePrompt: '',
          stuckDetectedAt: null,
          assignmentPatch: {
            conversationId: dispatchRes.conversationId ?? null,
            url: dispatchRes.url ?? null,
            dispatchedAt: now,
            resumeCount: nextCount,
            lastResumeAt: now,
            lastResumeReason: reason,
            lastResumeStrategy: 'failover_new_account',
            resumeAfterAt: null,
            lastDigestChangedAt: now,
          },
          appendUpdate: {
            source: 'scheduler-resume',
            by: 'gemini-task-scheduler',
            status: 'running',
            note: `Resumed on new account ${failoverTarget.profile} (from ${assign.account || 'unknown'}, reason=${reason}, attempt ${nextCount})`,
          },
        },
        actor,
      );
      report.resumed.push({
        taskId: task.name,
        title: task.title,
        reason,
        strategy: 'failover_new_account',
        account: failoverTarget.profile,
        conversationId: dispatchRes.conversationId ?? null,
        resumeCount: nextCount,
      });
      continue;
    }

    // 7. Resume in existing Gemini conversation (with optional @Lm Assist re-tag)
    if (isGemini) {
      if (!assign.conversationId || !assign.account) {
        report.skipped.push({ taskId: task.name, reason: 'missing conversationId or account for same-conversation resume' });
        continue;
      }
      const attachConnector =
        chosenStrategy === 'same_conversation_with_tag' ||
        reason === 'connector_disconnected' ||
        reason === 'missing_connector_tag' ||
        cfg.attachConnectorOnResume !== false;
      let resolvedConnector = requestedConnector;

      if (attachConnector && deps.checkAccountConnector) {
        const probeAcct: AccountCandidate = currentAccount ?? {
          runtime: 'gemini',
          profile: assign.account,
          email: null,
          label: null,
          node: assign.node ?? null,
          hostname: null,
          port: null,
          isDefault: false,
          enabled: true,
          loggedIn: true,
          activeTaskCount: 1,
          activeTaskIds: [task.name],
          usage: {
            subscriptionTier: null,
            fiveHourlyUsedPct: null,
            fiveHourlyRemainingCredits: null,
            fiveHourlyRefreshAt: null,
            weeklyUsedPct: null,
            weeklyRemainingCredits: null,
            weeklyRefreshAt: null,
            dailyUsedPct: null,
            dailyRefreshAt: null,
            lastUpdated: null,
          },
          headroomPct: 50,
          usageKnown: false,
          roles: [],
          reservedForMaster: false,
          allowFullUsage: false,
          effectiveLimits: {
            maxFiveHourUsedPct: policy.maxFiveHourUsedPct,
            maxWeeklyUsedPct: policy.maxWeeklyUsedPct,
            maxDailyUsedPct: policy.maxDailyUsedPct,
          },
          eligible: true,
          reasons: [],
        };
        const chk = await deps.checkAccountConnector(probeAcct, requestedConnector);
        if (!chk.ok) {
          report.deferred.push({
            taskId: task.name,
            reason: `connector "${requestedConnector}" still unavailable on ${assign.account}: ${chk.reason || 'not found'}`,
          });
          continue;
        }
        if (chk.displayName?.trim()) resolvedConnector = chk.displayName.trim();
      }

      if (dryRun) {
        report.wouldResume.push({
          taskId: task.name,
          title: task.title,
          reason,
          strategy: attachConnector ? 'same_conversation_with_tag' : 'same_conversation',
          account: assign.account,
        });
        continue;
      }

      const prompt = buildGeminiTaskResumePrompt(task, {
        reason,
        customMessage: cfg.resumeMessage,
        connectorMention: resolvedConnector,
      });
      const resSend = await deps.resumeInGemini!({
        account: assign.account,
        node: assign.node ?? null,
        convId: assign.conversationId,
        mode: assign.mode === 'chat' ? 'chat' : 'task',
        prompt,
        connectorMention: resolvedConnector,
        attachConnector,
        requireMentions: attachConnector && cfg.requireConnector !== false,
      });
      if (!resSend.ok) {
        report.errors.push({
          taskId: task.name,
          error: `${resSend.code || 'RESUME_FAILED'}: ${resSend.message || 'resume send failed'}`,
        });
        continue;
      }
      const nextCount = currentResumeCount + 1;
      const usedStrategy: GeminiTaskResumeStrategy = attachConnector ? 'same_conversation_with_tag' : 'same_conversation';
      await deps.rawUpdate!(
        task.name,
        {
          status: 'running',
          progressState: 'progressing',
          stuckReason: 'none',
          stuckDetail: '',
          resumable: false,
          suggestedResumeStrategy: 'none',
          suggestedResumePrompt: '',
          stuckDetectedAt: null,
          assignmentPatch: {
            resumeCount: nextCount,
            lastResumeAt: now,
            lastResumeReason: reason,
            lastResumeStrategy: usedStrategy,
            resumeAfterAt: null,
            lastDigestChangedAt: now,
          },
          appendUpdate: {
            source: 'scheduler-resume',
            by: 'gemini-task-scheduler',
            status: 'running',
            note: `Resumed in conversation ${assign.conversationId} (${usedStrategy}, reason=${reason}, attempt ${nextCount})`,
          },
        },
        actor,
      );
      report.resumed.push({
        taskId: task.name,
        title: task.title,
        reason,
        strategy: usedStrategy,
        account: assign.account,
        conversationId: assign.conversationId,
        resumeCount: nextCount,
      });
      continue;
    }

    // 8. Resume in Antigravity Web session
    if (assign.runtime === 'antigravity-web') {
      const cid = assign.conversationId || assign.sessionId;
      if (!cid) {
        report.skipped.push({ taskId: task.name, reason: 'missing antigravity-web conversationId' });
        continue;
      }
      if (dryRun) {
        report.wouldResume.push({
          taskId: task.name,
          title: task.title,
          reason,
          strategy: 'same_conversation',
          account: assign.account || 'default',
        });
        continue;
      }
      const prompt = buildGeminiTaskResumePrompt(task, { reason, customMessage: cfg.resumeMessage });
      const resAg = await deps.resumeInAntigravity!({ account: assign.account, convId: cid, prompt });
      if (!resAg.ok) {
        report.errors.push({ taskId: task.name, error: `${resAg.code || 'AG_RESUME_FAILED'}: ${resAg.message || 'ag resume failed'}` });
        continue;
      }
      const nextCount = currentResumeCount + 1;
      await deps.rawUpdate!(
        task.name,
        {
          status: 'running',
          progressState: 'progressing',
          stuckReason: 'none',
          stuckDetail: '',
          resumable: false,
          suggestedResumeStrategy: 'none',
          suggestedResumePrompt: '',
          stuckDetectedAt: null,
          assignmentPatch: {
            resumeCount: nextCount,
            lastResumeAt: now,
            lastResumeReason: reason,
            lastResumeStrategy: 'same_conversation',
            resumeAfterAt: null,
            lastDigestChangedAt: now,
          },
          appendUpdate: {
            source: 'scheduler-resume',
            by: 'gemini-task-scheduler',
            status: 'running',
            note: `Resumed Antigravity Web session ${cid} (reason=${reason}, attempt ${nextCount})`,
          },
        },
        actor,
      );
      report.resumed.push({
        taskId: task.name,
        title: task.title,
        reason,
        strategy: 'same_conversation',
        account: assign.account || 'default',
        conversationId: cid,
        resumeCount: nextCount,
      });
    }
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
    ...DEFAULT_CAPACITY_POLICY,
    maxConcurrentPerAccount: cfg.maxConcurrentPerAccount,
    maxFiveHourUsedPct: cfg.maxFiveHourUsedPct,
    maxWeeklyUsedPct: cfg.maxWeeklyUsedPct,
    maxDailyUsedPct: cfg.maxDailyUsedPct,
    masterReserveMaxFiveHourUsedPct:
      cfg.masterReserveMaxFiveHourUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxFiveHourUsedPct,
    masterReserveMaxWeeklyUsedPct:
      cfg.masterReserveMaxWeeklyUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxWeeklyUsedPct,
    masterReserveMaxDailyUsedPct:
      cfg.masterReserveMaxDailyUsedPct ?? DEFAULT_CAPACITY_POLICY.masterReserveMaxDailyUsedPct,
    coderReserveMaxFiveHourUsedPct:
      cfg.coderReserveMaxFiveHourUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxFiveHourUsedPct,
    coderReserveMaxWeeklyUsedPct:
      cfg.coderReserveMaxWeeklyUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxWeeklyUsedPct,
    coderReserveMaxDailyUsedPct:
      cfg.coderReserveMaxDailyUsedPct ?? DEFAULT_CAPACITY_POLICY.coderReserveMaxDailyUsedPct,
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
      ? evaluateAntigravityAccounts(agRaw, workingTasks, policy, task.accountRole)
      : evaluateGeminiAccounts(geminiRaw, workingTasks, policy, task.accountRole);

    const picked = selectBestAccountForTask(task, candidates, policy);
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

export interface DispatchReadyTasksResult {
  dryRun: boolean;
  reconcile: ReconcilePassReport;
  dispatch: DispatchPassReport;
  outcome: JobRunOutcome;
}

export interface PollBrowserTaskUpdatesResult {
  dryRun: boolean;
  summarize: SummarizePassReport;
  resume: ResumePassReport;
  outcome: JobRunOutcome;
}

function formatOutcome(
  dryRun: boolean,
  mode: string,
  summarize: SummarizePassReport | null,
  resume: ResumePassReport | null,
  reconcile: ReconcilePassReport | null,
  dispatch: DispatchPassReport | null,
): JobRunOutcome {
  const parts: string[] = [];
  if (dryRun) parts.push('[dry-run]');
  if (summarize) {
    parts.push(
      `sum: ${summarize.summarized.length} updated, ${summarize.wouldSummarize.length} would, ${summarize.skipped.length} skip` +
        (summarize.errors.length ? `, ${summarize.errors.length} err` : ''),
    );
  }
  if (resume && (resume.resumed.length > 0 || resume.wouldResume.length > 0 || resume.deferred.length > 0 || resume.escalatedToUser.length > 0 || resume.errors.length > 0 || mode === 'resume')) {
    parts.push(
      `resume: ${resume.resumed.length} resumed, ${resume.wouldResume.length} would` +
        (resume.deferred.length ? `, ${resume.deferred.length} defer` : '') +
        (resume.escalatedToUser.length ? `, ${resume.escalatedToUser.length} escal` : '') +
        (resume.errors.length ? `, ${resume.errors.length} err` : ''),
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
      (resume?.errors.length ?? 0) > 0 ||
      (reconcile?.errors.length ?? 0) > 0 ||
      (dispatch?.errors.length ?? 0) > 0,
  );
  return {
    result: parts.join(' | ') || 'no-op',
    status: hasErrors ? 'error' : 'ok',
  };
}

/**
 * Fast, event-driven dispatch path: reconciles pending/blocked dependency states
 * and dispatches ready pending tasks to eligible accounts with headroom.
 * Never performs browser CDP transcript polling or summarization.
 */
export async function dispatchReadyTasks(
  rawConfig: GeminiTaskSchedulerConfig,
  deps?: GeminiTaskSchedulerDeps,
): Promise<DispatchReadyTasksResult> {
  const effectiveDeps = deps ?? createLiveSchedulerDeps(rawConfig.port);
  const dryRun = rawConfig.dryRun !== false;
  const cfg: GeminiTaskSchedulerConfig = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig, dryRun };

  const reconcile = await runReconcileStatesPass(cfg, effectiveDeps);
  const dispatch = await runDispatchPass(cfg, effectiveDeps);
  const outcome = formatOutcome(dryRun, 'dispatch', null, null, reconcile, dispatch);
  return { dryRun, reconcile, dispatch, outcome };
}

/**
 * Periodic browser-update polling pass: reads active Gemini/Antigravity tasks
 * via CDP for stale self-reports, transcript summarization, stuck classification,
 * and auto-resume. Does NOT perform routine new-task detection or dispatch.
 */
export async function pollBrowserTaskUpdates(
  rawConfig: GeminiTaskSchedulerConfig,
  ctx: { dryRunForced?: boolean } = {},
  deps?: GeminiTaskSchedulerDeps,
): Promise<PollBrowserTaskUpdatesResult> {
  const effectiveDeps = deps ?? createLiveSchedulerDeps(rawConfig.port);
  const dryRun = ctx.dryRunForced ? true : rawConfig.dryRun !== false;
  const cfg: GeminiTaskSchedulerConfig = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig, dryRun };

  const summarize = await runMonitorAndSummarizePass(cfg, effectiveDeps);
  const resume = await runResumeStuckTasksPass(cfg, effectiveDeps);
  const outcome = formatOutcome(dryRun, 'poll', summarize, resume, null, null);
  return { dryRun, summarize, resume, outcome };
}

export async function runGeminiTaskSchedulerTick(
  rawConfig: GeminiTaskSchedulerConfig,
  ctx: { dryRunForced?: boolean } = {},
  deps?: GeminiTaskSchedulerDeps,
): Promise<{
  dryRun: boolean;
  summarize: SummarizePassReport | null;
  resume: ResumePassReport | null;
  reconcile: ReconcilePassReport | null;
  dispatch: DispatchPassReport | null;
  outcome: JobRunOutcome;
}> {
  const effectiveDeps = deps ?? createLiveSchedulerDeps(rawConfig.port);
  const dryRun = ctx.dryRunForced ? true : rawConfig.dryRun !== false;
  const cfg: GeminiTaskSchedulerConfig = { ...DEFAULT_GEMINI_TASK_SCHEDULER_CONFIG, ...rawConfig, dryRun };
  const mode = cfg.mode ?? 'all';

  if (mode === 'poll') {
    const polled = await pollBrowserTaskUpdates(cfg, ctx, effectiveDeps);
    return { dryRun, summarize: polled.summarize, resume: polled.resume, reconcile: null, dispatch: null, outcome: polled.outcome };
  }

  const summarize =
    mode === 'dispatch' || mode === 'reconcile' || mode === 'resume'
      ? null
      : await runMonitorAndSummarizePass(cfg, effectiveDeps);
  const resume =
    mode === 'dispatch' || mode === 'reconcile' || mode === 'summarize'
      ? null
      : await runResumeStuckTasksPass(cfg, effectiveDeps);
  const reconcile =
    mode === 'summarize' || mode === 'resume'
      ? null
      : await runReconcileStatesPass(cfg, effectiveDeps);
  const dispatch =
    mode === 'summarize' || mode === 'reconcile' || mode === 'resume'
      ? null
      : await runDispatchPass(cfg, effectiveDeps);

  const outcome = formatOutcome(dryRun, mode, summarize, resume, reconcile, dispatch);
  return { dryRun, summarize, resume, reconcile, dispatch, outcome };
}

export const DEFAULT_REALTIME_DISPATCH_DEBOUNCE_MS = 150;

export interface RealtimeDispatchStatus {
  lastRealtimeDispatchAt: string | null;
  lastTriggerAt: string | null;
  lastTriggerReason: string | null;
  realtimeDispatchCount: number;
  realtimeLaunchedCount: number;
  lastRealtimeResult: string | null;
  lastRealtimeStatus: 'ok' | 'error' | null;
  isDispatching: boolean;
  rerunPending: boolean;
  debounceMs: number;
  suppressedCount: number;
}

export interface RealtimeGeminiTaskDispatcherOptions {
  /** Return whether the scheduler job is currently enabled (and not env-disabled). */
  isEnabled: () => boolean;
  /** Return the current scheduler configuration (`dryRun` MUST be `false` to dispatch). */
  getConfig: () => GeminiTaskSchedulerConfig;
  /** Debounce delay in milliseconds before running a dispatch pass. Default 150ms. */
  debounceMs?: number;
  /** Optional custom clock for tests. */
  now?: () => number;
  /** Optional custom dispatch runner (defaults to `dispatchReadyTasks`). */
  runDispatch?: (config: GeminiTaskSchedulerConfig) => Promise<DispatchReadyTasksResult>;
  /** Optional logger callback on each completed real-time dispatch pass. */
  onPassComplete?: (entry: {
    reason: string;
    result: DispatchReadyTasksResult;
    at: string;
  }) => void;
}

/**
 * Debounced, single-flight (re-entrant coalescing) event-driven dispatcher.
 *
 * - Coalesces burst task creates/updates within `debounceMs` into one pass.
 * - If a pass is already in flight when another trigger arrives, sets `rerunRequested`
 *   and executes exactly one follow-up pass upon completion so tasks are never
 *   double-dispatched and concurrency/exclusiveKey guards never race.
 * - Strictly refuses to dispatch unless `isEnabled() === true` AND `config.dryRun === false`.
 */
export class RealtimeGeminiTaskDispatcher {
  private readonly isEnabledFn: () => boolean;
  private readonly getConfigFn: () => GeminiTaskSchedulerConfig;
  private readonly debounceMs: number;
  private readonly nowFn: () => number;
  private readonly runDispatchFn: (config: GeminiTaskSchedulerConfig) => Promise<DispatchReadyTasksResult>;
  private readonly onPassComplete?: RealtimeGeminiTaskDispatcherOptions['onPassComplete'];

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private rerunRequested = false;
  private pendingReason = 'event';
  private disposed = false;

  private status: RealtimeDispatchStatus;

  constructor(opts: RealtimeGeminiTaskDispatcherOptions) {
    this.isEnabledFn = opts.isEnabled;
    this.getConfigFn = opts.getConfig;
    this.debounceMs = Math.max(0, opts.debounceMs ?? DEFAULT_REALTIME_DISPATCH_DEBOUNCE_MS);
    this.nowFn = opts.now ?? (() => Date.now());
    this.runDispatchFn = opts.runDispatch ?? ((cfg) => dispatchReadyTasks(cfg));
    this.onPassComplete = opts.onPassComplete;
    this.status = {
      lastRealtimeDispatchAt: null,
      lastTriggerAt: null,
      lastTriggerReason: null,
      realtimeDispatchCount: 0,
      realtimeLaunchedCount: 0,
      lastRealtimeResult: null,
      lastRealtimeStatus: null,
      isDispatching: false,
      rerunPending: false,
      debounceMs: this.debounceMs,
      suppressedCount: 0,
    };
  }

  private canDispatch(): { ok: boolean; cfg: GeminiTaskSchedulerConfig } {
    if (this.disposed) return { ok: false, cfg: {} };
    if (!this.isEnabledFn()) return { ok: false, cfg: {} };
    const cfg = this.getConfigFn() || {};
    if (cfg.dryRun !== false) return { ok: false, cfg };
    return { ok: true, cfg };
  }

  /**
   * Schedule a debounced real-time dispatch pass for `reason`.
   * Returns `true` if scheduled/coalesced, `false` if suppressed (disabled / dryRun / disposed).
   */
  trigger(reason: string): boolean {
    const cleanReason = reason || 'event';
    this.status.lastTriggerReason = cleanReason;
    this.status.lastTriggerAt = new Date(this.nowFn()).toISOString();
    this.pendingReason = cleanReason;

    if (!this.canDispatch().ok) {
      this.status.suppressedCount += 1;
      return false;
    }

    if (this.inFlight) {
      this.rerunRequested = true;
      this.status.rerunPending = true;
      return true;
    }

    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.debounceMs === 0) {
      void this.executeLoop();
      return true;
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.executeLoop();
    }, this.debounceMs);
    this.timer.unref?.();
    return true;
  }

  /**
   * Cancel any pending debounce timer and wait for any active (+ coalesced follow-up)
   * dispatch pass to finish. Useful for deterministic tests and graceful shutdown.
   */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      await this.executeLoop();
      return;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
  }

  private executeLoop(): Promise<void> {
    if (this.inFlight) {
      this.rerunRequested = true;
      this.status.rerunPending = true;
      return this.inFlight;
    }

    const run = async () => {
      do {
        this.rerunRequested = false;
        this.status.rerunPending = false;
        const gate = this.canDispatch();
        if (!gate.ok) {
          this.status.suppressedCount += 1;
          break;
        }
        const reason = this.pendingReason;
        this.status.isDispatching = true;
        try {
          const res = await this.runDispatchFn({ ...gate.cfg, dryRun: false });
          const atIso = new Date(this.nowFn()).toISOString();
          this.status.lastRealtimeDispatchAt = atIso;
          this.status.realtimeDispatchCount += 1;
          this.status.realtimeLaunchedCount += res.dispatch.dispatched.length;
          this.status.lastRealtimeResult = res.outcome.result;
          this.status.lastRealtimeStatus = res.outcome.status === 'error' ? 'error' : 'ok';
          this.onPassComplete?.({ reason, result: res, at: atIso });
        } catch (err) {
          const atIso = new Date(this.nowFn()).toISOString();
          this.status.lastRealtimeDispatchAt = atIso;
          this.status.realtimeDispatchCount += 1;
          this.status.lastRealtimeResult = `Error: ${(err as Error)?.message || String(err)}`;
          this.status.lastRealtimeStatus = 'error';
        } finally {
          this.status.isDispatching = false;
        }
      } while (this.rerunRequested && !this.disposed);
    };

    const p = run().finally(() => {
      if (this.inFlight === p) {
        this.inFlight = null;
      }
      this.status.isDispatching = false;
      this.status.rerunPending = false;
    });
    this.inFlight = p;
    return p;
  }

  getStatus(): RealtimeDispatchStatus {
    return { ...this.status };
  }

  dispose(): void {
    this.disposed = true;
    this.rerunRequested = false;
    this.status.rerunPending = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
