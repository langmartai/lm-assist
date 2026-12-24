/**
 * Cross-Gemini & Antigravity Execution Task MCP tools (`gemini-tasks` category).
 *
 * Distinct from `backlog_*` (design/ideas) and Claude Missions.
 * Security model:
 *  - Every task can READ any task (`gemini_task_list`, `gemini_task_get`).
 *  - A running task can WRITE ONLY to its own task record via `gemini_task_report`
 *    with the one-time `ownerToken` issued at claim/dispatch.
 *  - `gemini_task_manage` (`admin` scope) is reserved for the scheduler/operator.
 */
import type { McpToolResult } from '../configure';
import { ok, err, workerGet, workerPost } from './_passthrough';
import { currentMcpContext } from '../principal-context';
import { withActorHint } from './mission-query';
import { intArg, paginate } from './projections';

const S = { type: 'string' as const };
const B = { type: 'boolean' as const };
const N = { type: 'number' as const };
const obj = (props: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties: props,
  required,
});
const pretty = (v: unknown): McpToolResult => ok(JSON.stringify(v, null, 2));

const STATUSES = ['pending', 'running', 'waiting_for_user', 'blocked', 'completed', 'failed', 'cancelled'];
const PRIORITIES = ['low', 'med', 'high', 'critical'];
const RUNTIMES = ['gemini-task', 'gemini-chat', 'antigravity-local', 'antigravity-web'];
const TARGET_RUNTIMES = ['any', ...RUNTIMES];
const DEP_KINDS = ['depends-on', 'soft-depends-on', 'relates-to'];
const MANAGE_ACTIONS = [
  'raw-update',
  'link',
  'unlink',
  'release',
  'reassign',
  'remove',
  'restore',
  'dispatch',
  'sync-summarize',
  'scheduler-status',
  'accounts-capacity',
  'active-sessions',
] as const;

export const GEMINI_TASK_LIST_DEFAULT_LIMIT = 30;
export const GEMINI_TASK_GRAPH_DEFAULT_NODES = 50;

const flag = (v: unknown): boolean => v === true || v === 'true';

function coerceArr(v: unknown): unknown[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parsed;
      } catch { /* fall through */ }
    }
    return s.split(',').map((x) => x.trim()).filter(Boolean);
  }
  return undefined;
}

function hinted(a: Record<string, unknown>): Record<string, unknown> {
  const ctx = currentMcpContext();
  const base = withActorHint(a, ctx?.toolUseId);
  if (ctx?.profile?.name) {
    const actor = (base._actor ?? { channel: 'mcp', toolUseId: null }) as Record<string, unknown>;
    base._actor = { ...actor, profile: ctx.profile.name };
  }
  return base;
}

export function projectGeminiTaskList(
  res: Record<string, unknown>,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const all = Array.isArray(res?.items) ? (res.items as Array<Record<string, unknown>>) : [];
  const { rows, meta } = paginate(all, intArg(args.limit, GEMINI_TASK_LIST_DEFAULT_LIMIT), intArg(args.offset, 0));
  return {
    ...res,
    ...meta,
    hint: 'Paged summary. Narrow with {status, readyOnly, runtime, account, project, tag}. Read full prompt/deps/handoff via gemini_task_get({id}).',
    items: rows,
  };
}

export function projectGeminiTaskGraph(
  g: Record<string, unknown>,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const allNodes = Array.isArray(g?.nodes) ? (g.nodes as Array<Record<string, unknown>>) : [];
  const allEdges = Array.isArray(g?.edges) ? (g.edges as Array<Record<string, unknown>>) : [];
  const sorted = [...allNodes].sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  const { rows, meta } = paginate(sorted, intArg(args.limit, GEMINI_TASK_GRAPH_DEFAULT_NODES), intArg(args.offset, 0));
  const shown = new Set(rows.map((n) => String(n.id)));
  const edges = allEdges.filter((e) => shown.has(String(e.from)) && shown.has(String(e.to)));
  return {
    ...meta,
    edgesTotal: allEdges.length,
    edgesShown: edges.length,
    nodes: rows,
    edges,
  };
}

export const GEMINI_TASK_TOOL_DEFS = [
  {
    name: 'gemini_task_list',
    description:
      'List active & pending Gemini/Antigravity execution tasks (or view="graph" for dependency DAG). ' +
      'Distinct from backlog (ideas/design). Any task may read any other task. Read-only.',
    annotations: { readOnlyHint: true },
    inputSchema: obj({
      view: { ...S, enum: ['list', 'graph'] },
      status: { ...S, enum: STATUSES },
      readyOnly: B,
      runtime: { ...S, enum: RUNTIMES },
      account: S,
      project: S,
      tag: S,
      includeRemoved: B,
      limit: N,
      offset: N,
    }),
  },
  {
    name: 'gemini_task_get',
    description:
      'Get ONE Gemini/Antigravity execution task by id (gt_...): full prompt, sanitized assignment ' +
      '(no ownerToken), hydrated upstream dependencies (status/summary/handoff/commits/artifacts), ' +
      'downstream dependents, readiness, and recent updates. Read-only.',
    annotations: { readOnlyHint: true },
    inputSchema: obj({ id: S, includeHistory: B, updatesLimit: N }, ['id']),
  },
  {
    name: 'gemini_task_create',
    description:
      'Create an execution task (gt_...) for Gemini Task/Chat or Antigravity. Distinct from backlog. ' +
      'Set claim=true to immediately assign it to the current conversation and receive a one-time ownerToken. ' +
      'Idempotent via requestId.',
    inputSchema: obj(
      {
        title: S,
        prompt: S,
        description: S,
        priority: { ...S, enum: PRIORITIES },
        project: S,
        repo: S,
        branch: S,
        targetNode: S,
        targetRuntime: { ...S, enum: TARGET_RUNTIMES },
        preferredAccount: S,
        geminiMode: { ...S, enum: ['task', 'chat'] },
        model: S,
        thinkingLevel: S,
        connectorMention: S,
        backlogId: S,
        dependsOn: { type: 'array' as const, items: {}, description: 'Task IDs (gt_...) or {taskId, kind, requiredStatus?, note?} objects.' },
        parallelGroup: S,
        exclusiveKey: S,
        tags: { type: 'array' as const, items: S },
        requestId: S,
        claim: B,
        runtime: { ...S, enum: RUNTIMES },
        account: S,
        conversationId: S,
        sessionId: S,
      },
      ['title', 'prompt'],
    ),
  },
  {
    name: 'gemini_task_claim',
    description:
      'Claim a pending task (by id, or pickNext=true for highest-priority ready task) for the current ' +
      'Gemini conversation or Antigravity session. Returns one-time ownerToken (required for gemini_task_report), ' +
      'full prompt, hydrated dependencies, and downstream dependents.',
    inputSchema: obj({
      id: S,
      pickNext: B,
      project: S,
      repo: S,
      targetNode: S,
      tag: S,
      runtime: { ...S, enum: RUNTIMES },
      account: S,
      conversationId: S,
      sessionId: S,
      mode: { ...S, enum: ['task', 'chat'] },
      allowBlocked: B,
      note: S,
    }),
  },
  {
    name: 'gemini_task_report',
    description:
      'Report progress, status, handoff, commits, or blockers to YOUR OWN task ONLY (requires the matching ' +
      'ownerToken issued by gemini_task_claim / launch prompt). Refuses writes to other tasks with OWNER_MISMATCH; ' +
      'read peer tasks with gemini_task_get / gemini_task_list.',
    inputSchema: obj(
      {
        id: S,
        ownerToken: S,
        status: { ...S, enum: STATUSES },
        phase: S,
        progressPct: N,
        summary: S,
        handoff: S,
        note: S,
        artifacts: { type: 'array' as const, items: S },
        commits: { type: 'array' as const, items: S },
        filesChanged: { type: 'array' as const, items: S },
        blockers: { type: 'array' as const, items: S },
        nextSteps: { type: 'array' as const, items: S },
        conversationId: S,
        sessionId: S,
        account: S,
        url: S,
      },
      ['id', 'ownerToken'],
    ),
  },
  {
    name: 'gemini_task_manage',
    description:
      'Scheduler/operator raw management for gemini-tasks (admin): raw-update, link, unlink, release, ' +
      'reassign, remove, restore, dispatch, sync-summarize, scheduler-status, accounts-capacity, active-sessions.',
    inputSchema: obj(
      {
        action: { ...S, enum: [...MANAGE_ACTIONS] },
        id: S,
        taskId: S,
        kind: { ...S, enum: DEP_KINDS },
        requiredStatus: { ...S, enum: ['completed', 'any-report'] },
        note: S,
        dryRun: B,
        forceSummarize: B,
        refresh: B,
        patch: { type: 'object' as const, properties: {} },
        runtime: { ...S, enum: RUNTIMES },
        account: S,
        conversationId: S,
        sessionId: S,
      },
      ['action'],
    ),
  },
] as const;

export const GEMINI_TASK_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  gemini_task_list: async (a) => {
    try {
      if (a.view === 'graph') {
        const qs = flag(a.includeRemoved) ? '?includeRemoved=true' : '';
        const g = (await workerGet(`/gemini-tasks/graph${qs}`)) as Record<string, unknown>;
        return pretty(projectGeminiTaskGraph(g, a));
      }
      const qs = new URLSearchParams();
      for (const k of ['status', 'runtime', 'account', 'project', 'tag'] as const) {
        if (typeof a[k] === 'string' && a[k]) qs.set(k, String(a[k]));
      }
      if (flag(a.readyOnly)) qs.set('readyOnly', 'true');
      if (flag(a.includeRemoved)) qs.set('includeRemoved', 'true');
      const res = (await workerGet(`/gemini-tasks${qs.toString() ? `?${qs}` : ''}`)) as Record<string, unknown>;
      return pretty(projectGeminiTaskList(res, a));
    } catch (e) {
      return err((e as Error).message);
    }
  },
  gemini_task_get: async (a) => {
    try {
      const id = String(a.id || '').trim();
      if (!id) return err('id is required');
      const qs = new URLSearchParams();
      if (flag(a.includeHistory)) qs.set('includeHistory', 'true');
      if (a.updatesLimit !== undefined) qs.set('updatesLimit', String(intArg(a.updatesLimit, 20)));
      else qs.set('updatesLimit', '20');
      return pretty(await workerGet(`/gemini-tasks/${encodeURIComponent(id)}?${qs}`));
    } catch (e) {
      return err((e as Error).message);
    }
  },
  gemini_task_create: async (a) => {
    try {
      const body: Record<string, unknown> = {};
      for (const k of [
        'title', 'prompt', 'description', 'priority', 'project', 'repo', 'branch',
        'targetNode', 'targetRuntime', 'preferredAccount', 'geminiMode', 'model',
        'thinkingLevel', 'connectorMention', 'backlogId', 'parallelGroup', 'exclusiveKey',
        'requestId', 'runtime', 'account', 'conversationId', 'sessionId',
      ] as const) {
        if (a[k] !== undefined) body[k] = a[k];
      }
      if (flag(a.claim)) body.claim = true;
      const tags = coerceArr(a.tags);
      if (tags !== undefined) body.tags = tags;
      const deps = coerceArr(a.dependsOn);
      if (deps !== undefined) body.dependsOn = deps;
      return pretty(await workerPost('/gemini-tasks', hinted(body)));
    } catch (e) {
      return err((e as Error).message);
    }
  },
  gemini_task_claim: async (a) => {
    try {
      const body: Record<string, unknown> = {};
      for (const k of ['runtime', 'account', 'conversationId', 'sessionId', 'mode', 'note', 'project', 'repo', 'targetNode', 'tag'] as const) {
        if (a[k] !== undefined) body[k] = a[k];
      }
      if (flag(a.allowBlocked)) body.allowBlocked = true;
      if (flag(a.pickNext) || !a.id) {
        return pretty(await workerPost('/gemini-tasks/claim-next', hinted(body)));
      }
      const id = String(a.id).trim();
      return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/claim`, hinted(body)));
    } catch (e) {
      return err((e as Error).message);
    }
  },
  gemini_task_report: async (a) => {
    try {
      const id = String(a.id || '').trim();
      if (!id) return err('id is required');
      if (typeof a.ownerToken !== 'string' || !a.ownerToken.trim()) {
        return err('ownerToken is required (tasks may only write to their own task record)');
      }
      const body: Record<string, unknown> = { ownerToken: a.ownerToken.trim() };
      for (const k of ['status', 'phase', 'progressPct', 'summary', 'handoff', 'note', 'conversationId', 'sessionId', 'account', 'url'] as const) {
        if (a[k] !== undefined) body[k] = a[k];
      }
      for (const k of ['artifacts', 'commits', 'filesChanged', 'blockers', 'nextSteps'] as const) {
        const arr = coerceArr(a[k]);
        if (arr !== undefined) body[k] = arr;
      }
      return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/report`, hinted(body)));
    } catch (e) {
      return err((e as Error).message);
    }
  },
  gemini_task_manage: async (a) => {
    try {
      const action = String(a.action || '').trim();
      const id = typeof a.id === 'string' ? a.id.trim() : '';
      switch (action) {
        case 'scheduler-status':
          return pretty(await workerGet('/gemini-tasks/scheduler/status'));
        case 'accounts-capacity':
          return pretty(await workerGet(`/gemini-tasks/capacity${flag(a.refresh) ? '?refresh=1' : ''}`));
        case 'active-sessions':
          return pretty(await workerGet('/gemini-tasks/active-sessions'));
        case 'dispatch':
          return pretty(
            await workerPost(
              '/gemini-tasks/scheduler/run',
              hinted({ mode: 'dispatch', ...(a.dryRun !== undefined ? { dryRun: flag(a.dryRun) } : {}), ...(id ? { taskId: id } : {}) }),
            ),
          );
        case 'sync-summarize':
          return pretty(
            await workerPost(
              '/gemini-tasks/scheduler/run',
              hinted({
                mode: 'summarize',
                ...(a.dryRun !== undefined ? { dryRun: flag(a.dryRun) } : {}),
                ...(a.forceSummarize !== undefined ? { forceSummarize: flag(a.forceSummarize) } : {}),
                ...(id ? { taskId: id } : {}),
              }),
            ),
          );
        case 'raw-update': {
          if (!id) return err('id is required for raw-update');
          const patch = a.patch && typeof a.patch === 'object' ? (a.patch as Record<string, unknown>) : {};
          return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/raw`, hinted({ ...patch, ...(a.note ? { note: a.note } : {}) })));
        }
        case 'release': {
          if (!id) return err('id is required for release');
          return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/raw`, hinted({ releaseToPending: true, ...(a.note ? { note: a.note } : {}) })));
        }
        case 'reassign': {
          if (!id) return err('id is required for reassign');
          return pretty(
            await workerPost(
              `/gemini-tasks/${encodeURIComponent(id)}/raw`,
              hinted({
                reassign: {
                  runtime: a.runtime ?? 'gemini-task',
                  account: a.account,
                  conversationId: a.conversationId,
                  sessionId: a.sessionId,
                },
                ...(a.note ? { note: a.note } : {}),
              }),
            ),
          );
        }
        case 'link': {
          if (!id || !a.taskId) return err('id and taskId are required for link');
          return pretty(
            await workerPost(
              `/gemini-tasks/${encodeURIComponent(id)}/link`,
              hinted({
                taskId: a.taskId,
                ...(a.kind ? { kind: a.kind } : {}),
                ...(a.requiredStatus ? { requiredStatus: a.requiredStatus } : {}),
                ...(a.note ? { note: a.note } : {}),
              }),
            ),
          );
        }
        case 'unlink': {
          if (!id || !a.taskId) return err('id and taskId are required for unlink');
          return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/unlink`, hinted({ taskId: a.taskId })));
        }
        case 'remove': {
          if (!id) return err('id is required for remove');
          return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/remove`, hinted({ restore: false })));
        }
        case 'restore': {
          if (!id) return err('id is required for restore');
          return pretty(await workerPost(`/gemini-tasks/${encodeURIComponent(id)}/remove`, hinted({ restore: true })));
        }
        default:
          return err(`gemini_task_manage action must be one of: ${MANAGE_ACTIONS.join(', ')}`);
      }
    } catch (e) {
      return err((e as Error).message);
    }
  },
};
