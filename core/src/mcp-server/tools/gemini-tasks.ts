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
  'reconcile',
  'sync-summarize',
  'resume',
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
      'List tasks in the shared auto-tracked task system across Gemini & Antigravity (active & pending work, or view="graph" for dependency DAG). ' +
      'Separate from backlog (ideas/design). Any conversation can read all tasks to coordinate. Read-only.',
    annotations: { readOnlyHint: true },
    inputSchema: obj({
      view: { ...S, enum: ['list', 'graph'], description: '"list" (default) or "graph" for dependency DAG.' },
      status: { ...S, enum: STATUSES, description: 'Filter by task status.' },
      readyOnly: { ...B, description: 'Only return pending tasks with all dependencies satisfied and ready to claim.' },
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
      'Read ONE task record (gt_...) from the shared auto-tracked task system: full prompt, current assignment ' +
      '(no ownerToken), hydrated sub-tasks with intra-task dependencies and key deliverables, upstream dependencies ' +
      '(status, summary, handoff, commits, artifacts), downstream dependents, readiness, and recent updates. ' +
      'Use anytime to check peer progress. Read-only.',
    annotations: { readOnlyHint: true },
    inputSchema: obj({
      id: { ...S, description: 'Task ID (gt_...).' },
      includeHistory: { ...B, description: 'Include revision history (default false).' },
      updatesLimit: { ...N, description: 'Max recent update entries to return (default 20).' },
    }, ['id']),
  },
  {
    name: 'gemini_task_create',
    description:
      'Create an implementation task (gt_...) in the shared auto-tracked task system (separate from backlog). ' +
      'Supports subtasks (individual checklist items with intra-task dependsOn, required completion enforcement, and key highlights), ' +
      'parallelGroup, exclusiveKey, and dependsOn for parallel or sequential work. ' +
      'Set claim=true when starting work right away to receive your one-time ownerToken. Idempotent via requestId.',
    inputSchema: obj(
      {
        title: { ...S, description: 'Short task title.' },
        prompt: { ...S, description: 'Clear implementation prompt describing what to build and verify.' },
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
        dependsOn: { type: 'array' as const, items: {}, description: 'Task IDs (gt_...) or {taskId, kind: depends-on|soft-depends-on|relates-to, requiredStatus?: completed|any-report, note?} objects.' },
        subtasks: {
          type: 'array' as const,
          items: {},
          description:
            'Optional checklist of individual sub-tasks: string titles or {id?, title, acceptance?, dependsOn?: string[], required?: boolean, key?: boolean}. ' +
            'Required sub-tasks must be completed in dependency order before the parent task can be marked completed.',
        },
        parallelGroup: { ...S, description: 'Group label for independent tasks that can run in parallel.' },
        exclusiveKey: { ...S, description: 'Shared resource key preventing concurrent runs on the same branch/target.' },
        tags: { type: 'array' as const, items: S },
        requestId: S,
        claim: { ...B, description: 'Claim immediately for this conversation and return one-time ownerToken.' },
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
      'Claim an unassigned ready task (by id, or pickNext=true for highest-priority ready task) in the shared auto-tracked task system. ' +
      'Returns your one-time ownerToken (keep it for gemini_task_report), full task prompt, hydrated upstream dependencies, and downstream dependents.',
    inputSchema: obj({
      id: { ...S, description: 'Specific pending task ID (gt_...) to claim.' },
      pickNext: { ...B, description: 'Automatically pick the highest-priority ready pending task matching filters.' },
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
      'Actively update YOUR OWN task record in the shared auto-tracked task system (requires the matching ownerToken from gemini_task_claim or your task prompt). ' +
      'Call at start, milestones, blockers/waiting, and completion so downstream tasks can read your summary, handoff, commits, and files. ' +
      'If a task has no subtasks yet or unclear scope, self-decompose via subtasks=[...]. Tick sub-tasks off in dependency order via subtaskUpdates=[...] — ' +
      'marking status="completed" is enforced and returns SUBTASKS_INCOMPLETE if any required sub-task remains unfinished. Refuses writes to other tasks (OWNER_MISMATCH).',
    inputSchema: obj(
      {
        id: { ...S, description: 'Your own task ID (gt_...).' },
        ownerToken: { ...S, description: 'Your one-time ownerToken (gtk_...) for this task.' },
        status: { ...S, enum: STATUSES },
        phase: { ...S, description: 'Short current phase (e.g. inspecting, coding, testing, done).' },
        progressPct: { ...N, description: 'Completion estimate 0-100.' },
        summary: { ...S, description: 'Concise progress summary.' },
        handoff: { ...S, description: 'Concrete details, paths, APIs, or decisions follow-up tasks need.' },
        note: S,
        artifacts: { type: 'array' as const, items: S },
        commits: { type: 'array' as const, items: S },
        filesChanged: { type: 'array' as const, items: S },
        blockers: { type: 'array' as const, items: S },
        nextSteps: { type: 'array' as const, items: S },
        subtasks: {
          type: 'array' as const,
          items: {},
          description:
            'Self-decompose or update sub-tasks list (author-required items cannot be removed or downgraded). ' +
            'Entries: string titles or {id?, title, acceptance?, status?, dependsOn?: string[], required?: boolean, key?: boolean, evidence?}.',
        },
        subtaskUpdates: {
          type: 'array' as const,
          items: {},
          description:
            'Incremental sub-task updates or additions: [{id, status?: pending|in_progress|blocked|completed|skipped|failed, evidence?, title?, acceptance?, dependsOn?, required?, key?}].',
        },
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
      'Admin task management for gemini-tasks: raw-update, link, unlink, release, ' +
      'reassign, remove, restore, dispatch, reconcile, sync-summarize, resume, scheduler-status, accounts-capacity, active-sessions.',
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
        force: B,
        checkFirst: B,
        strategy: S,
        message: S,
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
      const subtasks = coerceArr(a.subtasks);
      if (subtasks !== undefined) body.subtasks = subtasks;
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
      const subtasks = coerceArr(a.subtasks);
      if (subtasks !== undefined) body.subtasks = subtasks;
      const subtaskUpdates = coerceArr(a.subtaskUpdates);
      if (subtaskUpdates !== undefined) body.subtaskUpdates = subtaskUpdates;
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
        case 'reconcile':
          return pretty(
            await workerPost(
              '/gemini-tasks/scheduler/run',
              hinted({ mode: 'reconcile', ...(a.dryRun !== undefined ? { dryRun: flag(a.dryRun) } : {}), ...(id ? { taskId: id } : {}) }),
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
        case 'resume':
          if (id) {
            return pretty(
              await workerPost(
                `/gemini-tasks/${encodeURIComponent(id)}/resume`,
                hinted({
                  ...(a.dryRun !== undefined ? { dryRun: flag(a.dryRun) } : {}),
                  ...(a.force !== undefined ? { force: flag(a.force) } : {}),
                  ...(a.checkFirst !== undefined ? { checkFirst: flag(a.checkFirst) } : {}),
                  ...(typeof a.strategy === 'string' && a.strategy ? { strategy: a.strategy } : {}),
                  ...(typeof a.message === 'string' && a.message ? { message: a.message } : {}),
                  ...(typeof a.account === 'string' && a.account ? { account: a.account } : {}),
                }),
              ),
            );
          }
          return pretty(
            await workerPost(
              '/gemini-tasks/scheduler/run',
              hinted({
                mode: 'resume',
                ...(a.dryRun !== undefined ? { dryRun: flag(a.dryRun) } : {}),
                ...(a.force !== undefined ? { forceResume: flag(a.force) } : {}),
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
