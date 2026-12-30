/**
 * Fleet-synced store for the Cross-Gemini & Antigravity Execution Task System
 * (dataset `gemini-tasks`) — fourth instantiation of `createOverlayDocStore`.
 *
 * Enforces:
 *  - Reads NEVER create the dataset (prevents fleet split-brain).
 *  - Writes are origin-anchored at the routes layer.
 *  - Create is idempotent on `requestId` or exact normalized title+prompt within 10 min.
 *  - Strict owner-token write isolation on `reportGeminiTask` (throws `OWNER_MISMATCH`).
 *  - Privileged raw writes via `rawUpdateGeminiTask` for the scheduler/operator only.
 */
import {
  AUTO_BLOCKED_PHASES,
  DEFAULT_CONNECTOR_MENTION,
  GEMINI_TASKS_DATASET,
  GEMINI_TASKS_HISTORY_CAP,
  MAX_UPDATE_NOTE_CHARS,
  MAX_UPDATES,
  appendCapped,
  checkSubTaskCompletionDependencies,
  compareTasksByPriority,
  computeTaskReadiness,
  countOf,
  detectDependencyCycle,
  evaluateAutoDependencyState,
  findIdempotentMatch,
  findPossibleDuplicates,
  genGeminiTaskId,
  hashOwnerToken,
  hydrateSubTasks,
  jsonEq,
  mergeSubTaskUpdates,
  mintOwnerToken,
  normalizeSubTasks,
  normalizeTitleKey,
  presenceOf,
  refuseSelfDependencies,
  validateAccountRole,
  validateAssignment,
  validateBoolean,
  validateDependencies,
  validateDescription,
  validateGeminiMode,
  validateGeminiTaskId,
  validateHandoff,
  validateNullableTimestamp,
  validatePriority,
  validateProgressPct,
  validateProgressState,
  validatePrompt,
  validateRemoved,
  validateRequestIdField,
  validateResumePrompt,
  validateResumeStrategy,
  validateShortString,
  validateStatus,
  validateStringList,
  validateStuckDetail,
  validateStuckReason,
  validateSubTasks,
  validateSummary,
  validateSummarySource,
  validateTags,
  validateTargetRuntime,
  validateTitle,
  validateUpdates,
  verifyOwnerToken,
  type GeminiSubTask,
  type GeminiTaskAssignment,
  type GeminiTaskDep,
  type GeminiTaskDoc,
  type GeminiTaskMode,
  type GeminiTaskProgressState,
  type GeminiTaskResumeStrategy,
  type GeminiTaskRuntime,
  type GeminiTaskState,
  type GeminiTaskStatus,
  type GeminiTaskStuckReason,
  type GeminiTaskUpdate,
  type GeminiTaskUpdateSource,
} from './model';
import { lenOf, type OverlayDocPort } from '../mcp-server/registry/doc-model';
import { createOverlayDocStore } from '../mcp-server/registry/doc-store';
import type { MissionActor } from '../mission/mission-model';

export { GEMINI_TASKS_DATASET };

export type GeminiTasksPort = OverlayDocPort<GeminiTaskState>;

export type GeminiTasksChangeReason =
  | 'create'
  | 'report'
  | 'raw-update'
  | 'unlink'
  | 'remove'
  | 'restore'
  | 'rollback'
  | 'sync-apply'
  | 'scheduler-armed';

export interface GeminiTasksChangeEvent {
  reason: GeminiTasksChangeReason;
  taskId?: string;
  at: number;
}

export type GeminiTasksChangeListener = (event: GeminiTasksChangeEvent) => void;

const changeListeners = new Set<GeminiTasksChangeListener>();

/** Subscribe to gemini-tasks state mutations that may make tasks ready or free slots. */
export function onGeminiTasksChanged(listener: GeminiTasksChangeListener): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** Notify subscribed listeners of a gemini-tasks state change. Never throws. */
export function emitGeminiTasksChanged(reason: GeminiTasksChangeReason, taskId?: string): void {
  if (changeListeners.size === 0) return;
  const event: GeminiTasksChangeEvent = { reason, ...(taskId ? { taskId } : {}), at: Date.now() };
  for (const listener of [...changeListeners]) {
    try {
      listener(event);
    } catch { /* listener errors must never break store mutations */ }
  }
}

function throwCoded(code: string, message: string, data?: unknown): never {
  const e = new Error(message) as Error & { code: string; data?: unknown };
  e.code = code;
  if (data !== undefined) e.data = data;
  throw e;
}

const geminiTasksStore = createOverlayDocStore<GeminiTaskState>({
  dataset: GEMINI_TASKS_DATASET,
  datasetTitle: 'Cross-Gemini & Antigravity execution tasks',
  label: 'gemini-tasks',
  historyCap: GEMINI_TASKS_HISTORY_CAP,
  validateName: validateGeminiTaskId,
  fields: [
    { key: 'title', defaultValue: '', validate: validateTitle },
    { key: 'prompt', defaultValue: '', validate: validatePrompt, summarize: (v) => lenOf(v as string) },
    { key: 'description', defaultValue: '', validate: validateDescription, summarize: (v) => lenOf(v as string) },
    { key: 'status', defaultValue: 'pending', validate: validateStatus },
    { key: 'priority', defaultValue: 'med', validate: validatePriority },
    { key: 'tags', defaultValue: [], validate: validateTags, equals: jsonEq, summarize: countOf },
    { key: 'project', defaultValue: '', validate: validateShortString('project', 300) },
    { key: 'repo', defaultValue: '', validate: validateShortString('repo', 300) },
    { key: 'branch', defaultValue: '', validate: validateShortString('branch', 200) },
    { key: 'targetNode', defaultValue: '', validate: validateShortString('targetNode', 200) },
    { key: 'targetRuntime', defaultValue: 'any', validate: validateTargetRuntime },
    { key: 'preferredAccount', defaultValue: '', validate: validateShortString('preferredAccount', 200) },
    { key: 'accountRole', defaultValue: '', validate: validateAccountRole },
    { key: 'geminiMode', defaultValue: 'task', validate: validateGeminiMode },
    { key: 'model', defaultValue: '', validate: validateShortString('model', 200) },
    { key: 'thinkingLevel', defaultValue: '', validate: validateShortString('thinkingLevel', 80) },
    { key: 'connectorMention', defaultValue: DEFAULT_CONNECTOR_MENTION, validate: validateShortString('connectorMention', 120) },
    { key: 'backlogId', defaultValue: '', validate: validateShortString('backlogId', 64) },
    { key: 'parallelGroup', defaultValue: '', validate: validateShortString('parallelGroup', 120) },
    { key: 'exclusiveKey', defaultValue: '', validate: validateShortString('exclusiveKey', 120) },
    { key: 'dependencies', defaultValue: [], validate: validateDependencies, equals: jsonEq, summarize: countOf },
    { key: 'subtasks', defaultValue: [], validate: validateSubTasks, equals: jsonEq, summarize: countOf },
    { key: 'assignment', defaultValue: null, validate: validateAssignment, equals: jsonEq, summarize: presenceOf },
    { key: 'phase', defaultValue: '', validate: validateShortString('phase', 200) },
    { key: 'progressPct', defaultValue: null, validate: validateProgressPct },
    { key: 'summary', defaultValue: '', validate: validateSummary, summarize: (v) => lenOf(v as string) },
    { key: 'handoff', defaultValue: '', validate: validateHandoff, summarize: (v) => lenOf(v as string) },
    { key: 'artifacts', defaultValue: [], validate: validateStringList('artifacts'), equals: jsonEq, summarize: countOf },
    { key: 'commits', defaultValue: [], validate: validateStringList('commits'), equals: jsonEq, summarize: countOf },
    { key: 'filesChanged', defaultValue: [], validate: validateStringList('filesChanged'), equals: jsonEq, summarize: countOf },
    { key: 'blockers', defaultValue: [], validate: validateStringList('blockers'), equals: jsonEq, summarize: countOf },
    { key: 'nextSteps', defaultValue: [], validate: validateStringList('nextSteps'), equals: jsonEq, summarize: countOf },
    { key: 'lastSelfReportAt', defaultValue: null, validate: validateNullableTimestamp('lastSelfReportAt') },
    { key: 'lastSummaryAt', defaultValue: null, validate: validateNullableTimestamp('lastSummaryAt') },
    { key: 'lastSummarySource', defaultValue: 'none', validate: validateSummarySource },
    { key: 'progressState', defaultValue: 'unknown', validate: validateProgressState },
    { key: 'stuckReason', defaultValue: 'none', validate: validateStuckReason },
    { key: 'stuckDetail', defaultValue: '', validate: validateStuckDetail, summarize: (v) => lenOf(v as string) },
    { key: 'resumable', defaultValue: false, validate: validateBoolean('resumable') },
    { key: 'suggestedResumeStrategy', defaultValue: 'none', validate: validateResumeStrategy },
    { key: 'suggestedResumePrompt', defaultValue: '', validate: validateResumePrompt, summarize: (v) => lenOf(v as string) },
    { key: 'stuckDetectedAt', defaultValue: null, validate: validateNullableTimestamp('stuckDetectedAt') },
    { key: 'updates', defaultValue: [], validate: validateUpdates, equals: jsonEq, summarize: countOf },
    { key: 'removed', defaultValue: false, validate: validateRemoved },
    { key: 'requestId', defaultValue: '', validate: validateRequestIdField },
  ],
  refuseWrite: refuseSelfDependencies,
});

export async function getGeminiTaskDoc(id: string, port?: GeminiTasksPort): Promise<GeminiTaskDoc | null> {
  return geminiTasksStore.get(id, port);
}

export async function listGeminiTaskDocs(port?: GeminiTasksPort): Promise<GeminiTaskDoc[]> {
  return geminiTasksStore.list(port);
}

const createLocks = new Map<string, Promise<unknown>>();
function withCreateLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = createLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  createLocks.set(key, tail);
  void tail.finally(() => {
    if (createLocks.get(key) === tail) createLocks.delete(key);
  });
  return run;
}

export interface ClaimInfo {
  runtime: GeminiTaskRuntime;
  account?: string | null;
  node?: string | null;
  conversationId?: string | null;
  sessionId?: string | null;
  mode?: GeminiTaskMode | null;
  url?: string | null;
  dispatchedBy?: 'scheduler' | 'user' | 'self';
  allowBlocked?: boolean;
  note?: string;
}

export interface GeminiTaskCreateResult {
  doc: GeminiTaskDoc;
  changed: boolean;
  ownerToken?: string;
  idempotent?: { reason: 'requestId' | 'exact-repeat' };
  possibleDuplicates?: Array<{ id: string; title: string; score: number }>;
}

function validateDepTargetsAndCycles(
  docs: readonly GeminiTaskDoc[],
  fromId: string,
  deps: readonly GeminiTaskDep[],
): void {
  const known = new Set(docs.filter((d) => !d.removed).map((d) => d.name));
  for (const dep of deps) {
    if (dep.taskId === fromId) {
      throwCoded('SELF_DEPENDENCY', `task ${fromId} cannot depend on itself`);
    }
    if (!known.has(dep.taskId)) {
      throwCoded('DEPENDENCY_NOT_FOUND', `dependency target "${dep.taskId}" does not exist (or is removed)`);
    }
  }
  const cycle = detectDependencyCycle(docs, fromId, deps);
  if (cycle) {
    throwCoded('CYCLE_DETECTED', `dependency cycle detected: ${cycle.join(' -> ')}`, { cycle });
  }
}

export interface ReconciledTaskTransition {
  taskId: string;
  fromStatus: GeminiTaskStatus;
  toStatus: GeminiTaskStatus;
  phase: string;
  action: 'block' | 'unblock' | 'refresh-blockers';
  reason: string;
}

/**
 * Reconcile `status`/`phase`/`blockers` for every unassigned non-removed task whose
 * dependency or exclusive-lock readiness changed. Mutates via `geminiTasksStore.mutate`
 * directly so callers can invoke this after any state change without recursion.
 */
export async function reconcileTaskDependencyStates(
  actor: MissionActor,
  port?: GeminiTasksPort,
  now: number = Date.now(),
): Promise<ReconciledTaskTransition[]> {
  const docs = await listGeminiTaskDocs(port);
  const transitions: ReconciledTaskTransition[] = [];
  for (const doc of docs) {
    if (doc.removed || doc.assignment || (doc.status !== 'pending' && doc.status !== 'blocked')) {
      continue;
    }
    const dec = evaluateAutoDependencyState(doc, docs);
    if (dec.action === 'none') continue;
    await geminiTasksStore.mutate(
      doc.name,
      (prev) => {
        if (!prev || prev.removed || prev.assignment || (prev.status !== 'pending' && prev.status !== 'blocked')) {
          return null;
        }
        const entry: GeminiTaskUpdate = {
          at: now,
          source: 'scheduler-dispatch',
          by: actor.id || actor.kind,
          status: dec.targetStatus,
          phase: dec.targetPhase,
          note: dec.reason.slice(0, MAX_UPDATE_NOTE_CHARS),
        };
        return {
          status: dec.targetStatus,
          phase: dec.targetPhase,
          blockers: dec.targetBlockers,
          updates: appendCapped(prev.updates, entry, MAX_UPDATES),
        };
      },
      actor,
      port,
    );
    transitions.push({
      taskId: doc.name,
      fromStatus: doc.status,
      toStatus: dec.targetStatus,
      phase: dec.targetPhase,
      action: dec.action,
      reason: dec.reason,
    });
  }
  return transitions;
}

export async function createGeminiTask(
  fields: Partial<GeminiTaskState> & { title: string; prompt: string },
  actor: MissionActor,
  opts: { claim?: ClaimInfo } = {},
  port?: GeminiTasksPort,
  idGen: () => string = genGeminiTaskId,
  tokenGen: () => string = mintOwnerToken,
  now: number = Date.now(),
): Promise<GeminiTaskCreateResult> {
  const vt = validateTitle(fields.title);
  if (!vt.ok) throwCoded(vt.code, vt.message);
  const vp = validatePrompt(fields.prompt);
  if (!vp.ok) throwCoded(vp.code, vp.message);

  const requestId = typeof fields.requestId === 'string' ? fields.requestId : '';
  const lockKey = requestId ? `rid:${requestId}` : `title:${normalizeTitleKey(fields.title)}`;

  return withCreateLock(lockKey, async () => {
    const docs = await listGeminiTaskDocs(port);
    const hit = findIdempotentMatch(docs, { requestId, title: fields.title, prompt: fields.prompt, now });
    if (hit) {
      return { doc: hit.doc, changed: false, idempotent: { reason: hit.reason } };
    }

    const dups = findPossibleDuplicates(docs, fields.title);
    const id = idGen();
    const deps = Array.isArray(fields.dependencies) ? fields.dependencies : [];
    if (deps.length > 0) {
      validateDepTargetsAndCycles(docs, id, deps);
    }

    let mintedToken: string | undefined;
    const r = await geminiTasksStore.mutate(
      id,
      (prev) => {
        if (prev) throwCoded('ID_COLLISION', `task id ${id} already exists — retry the create`);
        const initial: Partial<GeminiTaskState> = {
          ...fields,
          dependencies: deps,
          subtasks: fields.subtasks ?? [],
          status: fields.status ?? 'pending',
          connectorMention: fields.connectorMention ?? DEFAULT_CONNECTOR_MENTION,
          ...(requestId ? { requestId } : {}),
        };
        if (!opts.claim && fields.status === undefined) {
          const preview: GeminiTaskDoc = {
            name: id,
            rev: 1,
            history: [],
            createdBy: actor,
            lastUpdatedBy: actor,
            createdAt: now,
            updatedAt: now,
            title: fields.title,
            prompt: fields.prompt,
            description: fields.description ?? '',
            status: 'pending',
            priority: fields.priority ?? 'med',
            tags: fields.tags ?? [],
            project: fields.project ?? '',
            repo: fields.repo ?? '',
            branch: fields.branch ?? '',
            targetNode: fields.targetNode ?? '',
            targetRuntime: fields.targetRuntime ?? 'any',
            preferredAccount: fields.preferredAccount ?? '',
            accountRole: fields.accountRole ?? '',
            geminiMode: fields.geminiMode ?? 'task',
            model: fields.model ?? '',
            thinkingLevel: fields.thinkingLevel ?? '',
            connectorMention: fields.connectorMention ?? DEFAULT_CONNECTOR_MENTION,
            backlogId: fields.backlogId ?? '',
            parallelGroup: fields.parallelGroup ?? '',
            exclusiveKey: fields.exclusiveKey ?? '',
            dependencies: deps,
            subtasks: fields.subtasks ?? [],
            assignment: null,
            phase: fields.phase ?? '',
            progressPct: fields.progressPct ?? null,
            summary: fields.summary ?? '',
            handoff: fields.handoff ?? '',
            artifacts: fields.artifacts ?? [],
            commits: fields.commits ?? [],
            filesChanged: fields.filesChanged ?? [],
            blockers: fields.blockers ?? [],
            nextSteps: fields.nextSteps ?? [],
            lastSelfReportAt: null,
            lastSummaryAt: null,
            lastSummarySource: 'none',
            updates: [],
            removed: false,
          };
          const dec = evaluateAutoDependencyState(preview, docs);
          if (dec.action === 'block') {
            initial.status = dec.targetStatus;
            initial.phase = dec.targetPhase;
            initial.blockers = dec.targetBlockers;
          }
        }
        if (opts.claim) {
          mintedToken = tokenGen();
          const c = opts.claim;
          initial.status = 'running';
          initial.assignment = {
            runtime: c.runtime,
            account: c.account ?? null,
            node: c.node ?? null,
            conversationId: c.conversationId ?? null,
            sessionId: c.sessionId ?? null,
            mode: c.mode ?? (fields.geminiMode ?? 'task'),
            url: c.url ?? null,
            claimedAt: now,
            dispatchedAt: c.conversationId || c.sessionId ? now : null,
            dispatchedBy: c.dispatchedBy ?? 'user',
            claimDigest: hashOwnerToken(mintedToken),
          };
          initial.updates = [
            {
              at: now,
              source: c.dispatchedBy === 'scheduler' ? 'scheduler-dispatch' : 'claim',
              by: actor.id || actor.kind,
              status: 'running',
              ...(c.note ? { note: c.note.slice(0, MAX_UPDATE_NOTE_CHARS) } : {}),
            },
          ];
        }
        return initial;
      },
      actor,
      port,
    );

    if (r.changed && !opts.claim) {
      emitGeminiTasksChanged('create', id);
    }

    return {
      doc: r.doc as GeminiTaskDoc,
      changed: r.changed,
      ...(mintedToken ? { ownerToken: mintedToken } : {}),
      ...(dups.length ? { possibleDuplicates: dups } : {}),
    };
  });
}

export async function claimGeminiTask(
  id: string,
  claimInfo: ClaimInfo,
  actor: MissionActor,
  port?: GeminiTasksPort,
  tokenGen: () => string = mintOwnerToken,
  now: number = Date.now(),
): Promise<{ doc: GeminiTaskDoc; ownerToken: string; readiness: ReturnType<typeof computeTaskReadiness> }> {
  const allDocs = await listGeminiTaskDocs(port);
  let mintedToken = '';
  let capturedReadiness!: ReturnType<typeof computeTaskReadiness>;

  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      if (prev.removed) throwCoded('TASK_REMOVED', `task "${id}" is removed`);
      if (prev.status === 'running' || prev.status === 'waiting_for_user') {
        throwCoded('ALREADY_ASSIGNED', `task "${id}" is already ${prev.status} (assigned to ${prev.assignment?.runtime ?? 'unknown'})`);
      }
      if (prev.status !== 'pending' && !(prev.status === 'blocked' && !prev.assignment)) {
        throwCoded('INVALID_STATE', `task "${id}" cannot be claimed from status "${prev.status}" (must be "pending")`);
      }
      const readiness = computeTaskReadiness({ ...prev, status: 'pending' }, allDocs);
      capturedReadiness = readiness;
      if (!claimInfo.allowBlocked) {
        if (readiness.blockedBy.length > 0) {
          const list = readiness.blockedBy.map((b) => `${b.taskId} (${b.status})`).join(', ');
          throwCoded('DEPENDENCIES_UNMET', `task "${id}" is blocked by unmet dependencies: ${list}`, {
            blockedBy: readiness.blockedBy,
          });
        }
        if (readiness.exclusiveConflict) {
          throwCoded(
            'EXCLUSIVE_CONFLICT',
            `task "${id}" shares exclusiveKey "${prev.exclusiveKey}" with active task ${readiness.exclusiveConflict.taskId} (${readiness.exclusiveConflict.status})`,
            { conflict: readiness.exclusiveConflict },
          );
        }
      }

      mintedToken = tokenGen();
      const assignment: GeminiTaskAssignment = {
        runtime: claimInfo.runtime,
        account: claimInfo.account ?? null,
        node: claimInfo.node ?? null,
        conversationId: claimInfo.conversationId ?? null,
        sessionId: claimInfo.sessionId ?? null,
        mode: claimInfo.mode ?? prev.geminiMode,
        url: claimInfo.url ?? null,
        claimedAt: now,
        dispatchedAt: claimInfo.conversationId || claimInfo.sessionId ? now : null,
        dispatchedBy: claimInfo.dispatchedBy ?? 'user',
        claimDigest: hashOwnerToken(mintedToken),
      };
      const update: GeminiTaskUpdate = {
        at: now,
        source: claimInfo.dispatchedBy === 'scheduler' ? 'scheduler-dispatch' : 'claim',
        by: actor.id || actor.kind,
        status: 'running',
        note: (claimInfo.note || `claimed by ${claimInfo.runtime}${claimInfo.account ? ` (${claimInfo.account})` : ''}`).slice(
          0,
          MAX_UPDATE_NOTE_CHARS,
        ),
      };
      const clearAutoPhase =
        prev.phase === 'ready' || (AUTO_BLOCKED_PHASES as readonly string[]).includes(prev.phase);
      return {
        status: 'running',
        ...(clearAutoPhase ? { phase: '' } : {}),
        blockers: [],
        progressState: 'progressing',
        stuckReason: 'none',
        stuckDetail: '',
        resumable: false,
        suggestedResumeStrategy: 'none',
        suggestedResumePrompt: '',
        stuckDetectedAt: null,
        assignment,
        updates: appendCapped(prev.updates, update, MAX_UPDATES),
      };
    },
    actor,
    port,
  );

  await reconcileTaskDependencyStates(actor, port, now).catch(() => []);
  return { doc: r.doc as GeminiTaskDoc, ownerToken: mintedToken, readiness: capturedReadiness };
}

export interface PickNextFilter {
  project?: string;
  repo?: string;
  targetNode?: string;
  runtime?: GeminiTaskRuntime;
  tag?: string;
}

export async function pickAndClaimNextTask(
  filter: PickNextFilter,
  claimInfo: ClaimInfo,
  actor: MissionActor,
  port?: GeminiTasksPort,
  tokenGen: () => string = mintOwnerToken,
  now: number = Date.now(),
): Promise<{ doc: GeminiTaskDoc; ownerToken: string; readiness: ReturnType<typeof computeTaskReadiness> }> {
  const allDocs = await listGeminiTaskDocs(port);
  const candidates = allDocs
    .filter((d) => !d.removed)
    .filter(
      (d) =>
        d.status === 'pending' ||
        (d.status === 'blocked' && !d.assignment && evaluateAutoDependencyState(d, allDocs).action === 'unblock'),
    )
    .filter((d) => !filter.project || d.project.toLowerCase().includes(filter.project.toLowerCase()))
    .filter((d) => !filter.repo || d.repo.toLowerCase().includes(filter.repo.toLowerCase()))
    .filter((d) => !filter.targetNode || !d.targetNode || d.targetNode.toLowerCase() === filter.targetNode.toLowerCase())
    .filter((d) => !filter.runtime || d.targetRuntime === 'any' || d.targetRuntime === filter.runtime)
    .filter((d) => !filter.tag || d.tags.includes(filter.tag.toLowerCase()))
    .filter((d) => computeTaskReadiness({ ...d, status: 'pending' }, allDocs).ready)
    .sort(compareTasksByPriority);

  if (candidates.length === 0) {
    throwCoded('NO_READY_TASK', 'no unblocked pending task matches the requested criteria');
  }

  let lastErr: unknown = null;
  for (const cand of candidates) {
    try {
      return await claimGeminiTask(cand.name, claimInfo, actor, port, tokenGen, now);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'ALREADY_ASSIGNED' || code === 'EXCLUSIVE_CONFLICT' || code === 'DEPENDENCIES_UNMET') {
        lastErr = e;
        continue;
      }
      throw e;
    }
  }
  throw lastErr ?? new Error('no ready task could be claimed');
}

export interface TaskSelfReport {
  status?: GeminiTaskStatus;
  phase?: string;
  progressPct?: number | null;
  summary?: string;
  handoff?: string;
  note?: string;
  artifacts?: string[];
  commits?: string[];
  filesChanged?: string[];
  blockers?: string[];
  nextSteps?: string[];
  subtasks?: unknown;
  subtaskUpdates?: Array<Partial<GeminiSubTask> & { id?: string }>;
  conversationId?: string | null;
  sessionId?: string | null;
  account?: string | null;
  node?: string | null;
  url?: string | null;
  mode?: GeminiTaskMode | null;
}

/**
 * STRICT WRITE-OWN-ONLY self-report.
 * Requires the exact `ownerToken` returned when this task was claimed.
 * Never allows writing to another task's record.
 */
export async function reportGeminiTask(
  id: string,
  ownerToken: unknown,
  report: TaskSelfReport,
  actor: MissionActor,
  port?: GeminiTasksPort,
  now: number = Date.now(),
): Promise<{ doc: GeminiTaskDoc; changed: boolean }> {
  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      if (prev.removed) throwCoded('TASK_REMOVED', `task "${id}" is removed`);
      if (!prev.assignment || !verifyOwnerToken(ownerToken, prev.assignment.claimDigest)) {
        throwCoded(
          'OWNER_MISMATCH',
          'Tasks may only write to their own task record with their matching ownerToken; read other tasks with gemini_task_get / gemini_task_list.',
        );
      }

      const patch: Partial<GeminiTaskState> = {};
      if (report.status !== undefined) patch.status = report.status;
      if (report.phase !== undefined) patch.phase = report.phase;
      if (report.progressPct !== undefined) patch.progressPct = report.progressPct;
      if (report.summary !== undefined) patch.summary = report.summary;
      if (report.handoff !== undefined) patch.handoff = report.handoff;
      if (report.artifacts !== undefined) patch.artifacts = report.artifacts;
      if (report.commits !== undefined) patch.commits = report.commits;
      if (report.filesChanged !== undefined) patch.filesChanged = report.filesChanged;
      if (report.blockers !== undefined) patch.blockers = report.blockers;
      if (report.nextSteps !== undefined) patch.nextSteps = report.nextSteps;

      const prevSubtasks: GeminiSubTask[] = Array.isArray(prev.subtasks) ? prev.subtasks : [];
      let nextSubtasks: GeminiSubTask[] = prevSubtasks;

      if (report.subtasks !== undefined) {
        const norm = normalizeSubTasks(report.subtasks, { defaultOrigin: 'ai-decomposed', now });
        if (!norm.ok) throwCoded(norm.code, norm.message, norm.data);
        const byNewId = new Map(norm.subtasks.map((s) => [s.id, s]));
        const byPrevId = new Map(prevSubtasks.map((s) => [s.id, s]));
        // Preserve author origin on existing author items and forbid dropping or weakening them.
        const merged = norm.subtasks.map((s) => {
          const old = byPrevId.get(s.id);
          if (old && old.origin !== 'ai-decomposed') {
            return { ...s, origin: old.origin ?? ('author' as const) };
          }
          return s;
        });
        for (const old of prevSubtasks) {
          if (old.origin !== 'ai-decomposed' && old.required !== false) {
            const kept = byNewId.get(old.id);
            if (!kept) {
              throwCoded(
                'REQUIRED_SUBTASK_PROTECTED',
                `cannot remove author-required subtask "${old.id}" (${old.title})`,
              );
            }
            if (kept.required === false) {
              throwCoded(
                'REQUIRED_SUBTASK_PROTECTED',
                `cannot mark author-required subtask "${old.id}" (${old.title}) as optional`,
              );
            }
          }
        }
        const newlyCompleted = new Set(
          merged
            .filter((s) => s.status === 'completed' && byPrevId.get(s.id)?.status !== 'completed')
            .map((s) => s.id),
        );
        if (newlyCompleted.size > 0) {
          const depCheck = checkSubTaskCompletionDependencies(merged, newlyCompleted);
          if (!depCheck.ok) throwCoded(depCheck.code, depCheck.message, depCheck.data);
        }
        nextSubtasks = merged;
        patch.subtasks = nextSubtasks;
      }

      if (report.subtaskUpdates !== undefined) {
        if (!Array.isArray(report.subtaskUpdates)) {
          throwCoded('INVALID_INPUT', 'subtaskUpdates must be an array');
        }
        const res = mergeSubTaskUpdates(nextSubtasks, report.subtaskUpdates, {
          defaultOrigin: 'ai-decomposed',
          allowModifyAuthorRequired: false,
          enforceCompletionDeps: true,
          now,
        });
        if (!res.ok) throwCoded(res.code, res.message, res.data);
        nextSubtasks = res.subtasks;
        patch.subtasks = nextSubtasks;
      }

      const { summary: stSummary } = hydrateSubTasks(nextSubtasks);
      if (report.status === 'completed' && stSummary.incompleteRequired.length > 0) {
        const list = stSummary.incompleteRequired
          .map((s) => `${s.id}${s.key ? ' [KEY]' : ''} (${s.status}): ${s.title}`)
          .join('; ');
        throwCoded(
          'SUBTASKS_INCOMPLETE',
          `cannot mark task completed with ${stSummary.incompleteRequired.length} incomplete required subtask(s): ${list}`,
          { incompleteRequired: stSummary.incompleteRequired },
        );
      }
      if (nextSubtasks.length > 0 && report.progressPct === undefined && (report.subtasks !== undefined || report.subtaskUpdates !== undefined)) {
        patch.progressPct = stSummary.percentComplete;
      }

      const assignPatch: Partial<GeminiTaskAssignment> = {};
      if (report.conversationId !== undefined) assignPatch.conversationId = report.conversationId;
      if (report.sessionId !== undefined) assignPatch.sessionId = report.sessionId;
      if (report.account !== undefined) assignPatch.account = report.account;
      if (report.node !== undefined) assignPatch.node = report.node;
      if (report.url !== undefined) assignPatch.url = report.url;
      if (report.mode !== undefined) assignPatch.mode = report.mode;
      if (report.status === 'running' || report.status === 'completed') {
        patch.progressState = report.status === 'completed' ? 'completed' : 'progressing';
        patch.stuckReason = 'none';
        patch.stuckDetail = '';
        patch.resumable = false;
        patch.suggestedResumeStrategy = 'none';
        patch.suggestedResumePrompt = '';
        patch.stuckDetectedAt = null;
        assignPatch.resumeAfterAt = null;
        assignPatch.lastDigestChangedAt = now;
      } else if (report.status === 'failed') {
        patch.progressState = 'failed';
        patch.resumable = false;
      } else if (report.status === 'waiting_for_user') {
        patch.progressState = 'needs_user';
      }

      if (Object.keys(assignPatch).length > 0) {
        // Never allow self-report to overwrite claimDigest.
        patch.assignment = {
          ...prev.assignment,
          ...assignPatch,
          claimDigest: prev.assignment.claimDigest,
        };
      }

      patch.lastSelfReportAt = now;
      if (
        (report.summary !== undefined && report.summary.trim()) ||
        (report.handoff !== undefined && report.handoff.trim()) ||
        (report.note !== undefined && report.note.trim())
      ) {
        patch.lastSummaryAt = now;
        patch.lastSummarySource = 'self-report';
      }

      const updateEntry: GeminiTaskUpdate = {
        at: now,
        source: 'self-report',
        by: actor.id || prev.assignment.conversationId || prev.assignment.sessionId || actor.kind,
        ...(report.status !== undefined ? { status: report.status } : {}),
        ...(report.phase !== undefined ? { phase: report.phase } : {}),
        ...(report.progressPct !== undefined ? { progressPct: report.progressPct } : {}),
        ...(report.summary !== undefined ? { summary: report.summary.slice(0, 1000) } : {}),
        ...(report.handoff !== undefined ? { handoff: report.handoff.slice(0, 1000) } : {}),
        ...(report.note !== undefined ? { note: report.note.slice(0, MAX_UPDATE_NOTE_CHARS) } : {}),
      };
      patch.updates = appendCapped(prev.updates, updateEntry, MAX_UPDATES);
      return patch;
    },
    actor,
    port,
  );

  if (r.changed) {
    await reconcileTaskDependencyStates(actor, port, now).catch(() => []);
    emitGeminiTasksChanged('report', id);
  }
  return { doc: r.doc as GeminiTaskDoc, changed: r.changed };
}

export interface RawTaskUpdateInput {
  title?: string;
  prompt?: string;
  description?: string;
  status?: GeminiTaskStatus;
  priority?: GeminiTaskState['priority'];
  tags?: string[];
  project?: string;
  repo?: string;
  branch?: string;
  targetNode?: string;
  targetRuntime?: GeminiTaskState['targetRuntime'];
  preferredAccount?: string;
  accountRole?: string;
  geminiMode?: GeminiTaskMode;
  model?: string;
  thinkingLevel?: string;
  connectorMention?: string;
  backlogId?: string;
  parallelGroup?: string;
  exclusiveKey?: string;
  dependencies?: GeminiTaskDep[];
  subtasks?: unknown;
  subtaskUpdates?: Array<Partial<GeminiSubTask> & { id?: string }>;
  forceSubtasks?: boolean;
  phase?: string;
  progressPct?: number | null;
  summary?: string;
  handoff?: string;
  artifacts?: string[];
  commits?: string[];
  filesChanged?: string[];
  blockers?: string[];
  nextSteps?: string[];
  progressState?: GeminiTaskProgressState;
  stuckReason?: GeminiTaskStuckReason;
  stuckDetail?: string;
  resumable?: boolean;
  suggestedResumeStrategy?: GeminiTaskResumeStrategy;
  suggestedResumePrompt?: string;
  stuckDetectedAt?: number | null;
  removed?: boolean;
  /** Clear current assignment and return task to `pending`. */
  releaseToPending?: boolean;
  /** Update existing assignment fields (never modifies claimDigest unless mintNewOwnerToken is true). */
  assignmentPatch?: Partial<Omit<GeminiTaskAssignment, 'claimDigest'>>;
  /** Replace/reassign the task with a fresh assignment and newly minted ownerToken. */
  reassign?: ClaimInfo;
  /** Explicit update entry to append. */
  appendUpdate?: {
    source: GeminiTaskUpdateSource;
    by?: string;
    status?: GeminiTaskStatus;
    phase?: string;
    progressPct?: number | null;
    summary?: string;
    handoff?: string;
    note?: string;
    summaryConvId?: string | null;
  };
}

/**
 * Privileged RAW write — reserved for the Scheduler and Operator/Admin API.
 * Can update any task, release stranded assignments, reassign with a fresh
 * `ownerToken`, or write `scheduler-summary` records on behalf of silent tasks.
 */
export async function rawUpdateGeminiTask(
  id: string,
  input: RawTaskUpdateInput,
  actor: MissionActor,
  port?: GeminiTasksPort,
  tokenGen: () => string = mintOwnerToken,
  now: number = Date.now(),
): Promise<{ doc: GeminiTaskDoc; changed: boolean; ownerToken?: string }> {
  const allDocs = input.dependencies !== undefined ? await listGeminiTaskDocs(port) : [];
  if (input.dependencies !== undefined) {
    validateDepTargetsAndCycles(allDocs, id, input.dependencies);
  }

  let mintedToken: string | undefined;
  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      const patch: Partial<GeminiTaskState> = {};
      const directKeys: Array<keyof RawTaskUpdateInput & keyof GeminiTaskState> = [
        'title', 'prompt', 'description', 'status', 'priority', 'tags',
        'project', 'repo', 'branch', 'targetNode', 'targetRuntime',
        'preferredAccount', 'accountRole', 'geminiMode', 'model', 'thinkingLevel',
        'connectorMention', 'backlogId', 'parallelGroup', 'exclusiveKey',
        'dependencies', 'phase', 'progressPct', 'summary', 'handoff',
        'artifacts', 'commits', 'filesChanged', 'blockers', 'nextSteps',
        'progressState', 'stuckReason', 'stuckDetail', 'resumable',
        'suggestedResumeStrategy', 'suggestedResumePrompt', 'stuckDetectedAt',
        'removed',
      ];
      for (const k of directKeys) {
        if (input[k] !== undefined) {
          (patch as Record<string, unknown>)[k] = input[k];
        }
      }

      if (input.subtasks !== undefined) {
        const norm = normalizeSubTasks(input.subtasks, { defaultOrigin: 'author', now });
        if (!norm.ok) throwCoded(norm.code, norm.message, norm.data);
        patch.subtasks = norm.subtasks;
        if (input.progressPct === undefined && norm.subtasks.length > 0) {
          patch.progressPct = hydrateSubTasks(norm.subtasks).summary.percentComplete;
        }
      }
      if (input.subtaskUpdates !== undefined) {
        if (!Array.isArray(input.subtaskUpdates)) {
          throwCoded('INVALID_INPUT', 'subtaskUpdates must be an array');
        }
        const base = (patch.subtasks ?? (Array.isArray(prev.subtasks) ? prev.subtasks : [])) as GeminiSubTask[];
        const res = mergeSubTaskUpdates(base, input.subtaskUpdates, {
          defaultOrigin: 'author',
          allowModifyAuthorRequired: true,
          enforceCompletionDeps: !input.forceSubtasks,
          now,
        });
        if (!res.ok) throwCoded(res.code, res.message, res.data);
        patch.subtasks = res.subtasks;
        if (input.progressPct === undefined && res.subtasks.length > 0) {
          patch.progressPct = hydrateSubTasks(res.subtasks).summary.percentComplete;
        }
      }

      if (input.releaseToPending) {
        patch.assignment = null;
        if (input.status === undefined) patch.status = 'pending';
        if (input.progressState === undefined) patch.progressState = 'unknown';
        if (input.stuckReason === undefined) patch.stuckReason = 'none';
        if (input.stuckDetail === undefined) patch.stuckDetail = '';
        if (input.resumable === undefined) patch.resumable = false;
        if (input.suggestedResumeStrategy === undefined) patch.suggestedResumeStrategy = 'none';
        if (input.suggestedResumePrompt === undefined) patch.suggestedResumePrompt = '';
        if (input.stuckDetectedAt === undefined) patch.stuckDetectedAt = null;
      } else if (input.reassign) {
        mintedToken = tokenGen();
        const c = input.reassign;
        patch.assignment = {
          runtime: c.runtime,
          account: c.account ?? null,
          node: c.node ?? null,
          conversationId: c.conversationId ?? null,
          sessionId: c.sessionId ?? null,
          mode: c.mode ?? prev.geminiMode,
          url: c.url ?? null,
          claimedAt: now,
          dispatchedAt: c.conversationId || c.sessionId ? now : null,
          dispatchedBy: c.dispatchedBy ?? 'scheduler',
          claimDigest: hashOwnerToken(mintedToken),
        };
        if (input.status === undefined) patch.status = 'running';
      } else if (input.assignmentPatch && prev.assignment) {
        patch.assignment = {
          ...prev.assignment,
          ...input.assignmentPatch,
          claimDigest: prev.assignment.claimDigest,
        };
      }

      if (input.appendUpdate) {
        const u = input.appendUpdate;
        const entry: GeminiTaskUpdate = {
          at: now,
          source: u.source,
          by: u.by || actor.id || actor.kind,
          ...(u.status !== undefined ? { status: u.status } : {}),
          ...(u.phase !== undefined ? { phase: u.phase } : {}),
          ...(u.progressPct !== undefined ? { progressPct: u.progressPct } : {}),
          ...(u.summary !== undefined ? { summary: u.summary.slice(0, 1000) } : {}),
          ...(u.handoff !== undefined ? { handoff: u.handoff.slice(0, 1000) } : {}),
          ...(u.note !== undefined ? { note: u.note.slice(0, MAX_UPDATE_NOTE_CHARS) } : {}),
          ...(u.summaryConvId !== undefined ? { summaryConvId: u.summaryConvId } : {}),
        };
        patch.updates = appendCapped(prev.updates, entry, MAX_UPDATES);
        if (u.source === 'scheduler-summary') {
          patch.lastSummaryAt = now;
          patch.lastSummarySource = 'scheduler-summary';
        } else if (u.source === 'operator' && (u.summary || u.handoff)) {
          patch.lastSummaryAt = now;
          patch.lastSummarySource = 'operator';
        } else if (u.source === 'self-report') {
          patch.lastSelfReportAt = now;
          patch.lastSummaryAt = now;
          patch.lastSummarySource = 'self-report';
        }
      }
      return patch;
    },
    actor,
    port,
  );

  if (
    r.changed &&
    (input.status !== undefined ||
      input.dependencies !== undefined ||
      input.exclusiveKey !== undefined ||
      input.removed !== undefined ||
      input.releaseToPending ||
      input.reassign !== undefined)
  ) {
    await reconcileTaskDependencyStates(actor, port, now).catch(() => []);
    emitGeminiTasksChanged('raw-update', id);
  }

  return {
    doc: r.doc as GeminiTaskDoc,
    changed: r.changed,
    ...(mintedToken ? { ownerToken: mintedToken } : {}),
  };
}

export async function linkGeminiTaskDep(
  id: string,
  dep: GeminiTaskDep,
  actor: MissionActor,
  port?: GeminiTasksPort,
): Promise<{ doc: GeminiTaskDoc; changed: boolean }> {
  const allDocs = await listGeminiTaskDocs(port);
  const target = allDocs.find((d) => d.name === dep.taskId && !d.removed);
  if (!target) {
    throwCoded('DEPENDENCY_NOT_FOUND', `dependency target "${dep.taskId}" does not exist (or is removed)`);
  }
  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      if (dep.taskId === id) throwCoded('SELF_DEPENDENCY', `task ${id} cannot depend on itself`);
      const next = [...prev.dependencies];
      const idx = next.findIndex((x) => x.taskId === dep.taskId);
      if (idx >= 0) {
        if (jsonEq(next[idx], dep)) return null;
        next[idx] = dep;
      } else {
        next.push(dep);
      }
      const cycle = detectDependencyCycle(allDocs, id, next);
      if (cycle) throwCoded('CYCLE_DETECTED', `dependency cycle detected: ${cycle.join(' -> ')}`, { cycle });
      return { dependencies: next };
    },
    actor,
    port,
  );
  if (r.changed) {
    await reconcileTaskDependencyStates(actor, port).catch(() => []);
  }
  return { doc: r.doc as GeminiTaskDoc, changed: r.changed };
}

export async function unlinkGeminiTaskDep(
  id: string,
  taskId: string,
  actor: MissionActor,
  port?: GeminiTasksPort,
): Promise<{ doc: GeminiTaskDoc; changed: boolean }> {
  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      const next = prev.dependencies.filter((d) => d.taskId !== taskId);
      if (next.length === prev.dependencies.length) return null;
      return { dependencies: next };
    },
    actor,
    port,
  );
  if (r.changed) {
    await reconcileTaskDependencyStates(actor, port).catch(() => []);
    emitGeminiTasksChanged('unlink', id);
  }
  return { doc: r.doc as GeminiTaskDoc, changed: r.changed };
}

export async function removeGeminiTask(
  id: string,
  restore: boolean,
  actor: MissionActor,
  port?: GeminiTasksPort,
): Promise<{ doc: GeminiTaskDoc; changed: boolean }> {
  const r = await geminiTasksStore.mutate(
    id,
    (prev) => {
      if (!prev) throwCoded('NOT_FOUND', `no task "${id}"`);
      const wantRemoved = !restore;
      if (prev.removed === wantRemoved) return null;
      return { removed: wantRemoved };
    },
    actor,
    port,
  );
  if (r.changed) {
    await reconcileTaskDependencyStates(actor, port).catch(() => []);
    emitGeminiTasksChanged(restore ? 'restore' : 'remove', id);
  }
  return { doc: r.doc as GeminiTaskDoc, changed: r.changed };
}

export async function rollbackGeminiTask(
  id: string,
  toRev: number,
  actor: MissionActor,
  port?: GeminiTasksPort,
): Promise<{ doc: GeminiTaskDoc } | { error: { code: string; message: string } }> {
  const r = await geminiTasksStore.rollback(id, toRev, actor, port);
  if (!('error' in r)) {
    emitGeminiTasksChanged('rollback', id);
  }
  return r;
}
