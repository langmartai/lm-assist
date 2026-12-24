/** Shared TypeScript types and badge helpers for `/gemini-tasks` Web UI. */

export type GeminiTaskStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_user'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type GeminiTaskPriority = 'low' | 'med' | 'high' | 'critical';

export type GeminiTaskRuntime =
  | 'gemini-task'
  | 'gemini-chat'
  | 'antigravity-local'
  | 'antigravity-web';

export type GeminiTaskTargetRuntime = 'any' | GeminiTaskRuntime;

export type GeminiTaskDepKind = 'depends-on' | 'soft-depends-on' | 'relates-to';

export type GeminiTaskProgressState =
  | 'unknown'
  | 'progressing'
  | 'completed'
  | 'stuck'
  | 'needs_user'
  | 'failed';

export type GeminiTaskStuckReason =
  | 'none'
  | 'connector_disconnected'
  | 'missing_connector_tag'
  | 'rate_limit_5h'
  | 'rate_limit_weekly'
  | 'transient_error'
  | 'paused_mid_work'
  | 'waiting_approval'
  | 'needs_user_input'
  | 'unknown';

export type GeminiTaskResumeStrategy =
  | 'none'
  | 'same_conversation'
  | 'same_conversation_with_tag'
  | 'wait_for_quota_reset'
  | 'failover_new_account'
  | 'needs_human';

export const STUCK_REASON_LABELS: Record<GeminiTaskStuckReason, string> = {
  none: 'None',
  connector_disconnected: 'Connector disconnected',
  missing_connector_tag: 'Missing @Lm Assist tag',
  rate_limit_5h: '5h quota limit',
  rate_limit_weekly: 'Weekly quota limit',
  transient_error: 'Transient error',
  paused_mid_work: 'Paused mid-work',
  waiting_approval: 'Waiting approval',
  needs_user_input: 'Needs user input',
  unknown: 'Stalled',
};

export type GeminiSubTaskStatus =
  | 'pending'
  | 'in_progress'
  | 'blocked'
  | 'completed'
  | 'skipped'
  | 'failed';

export type GeminiSubTaskOrigin = 'author' | 'ai-decomposed';

export interface HydratedSubTask {
  id: string;
  title: string;
  acceptance?: string;
  status: GeminiSubTaskStatus;
  dependsOn: string[];
  required: boolean;
  key?: boolean;
  origin?: GeminiSubTaskOrigin;
  evidence?: string;
  updatedAt?: number;
  unmetDeps: string[];
  ready: boolean;
  effectiveBlocked: boolean;
}

export interface SubTaskSummary {
  total: number;
  completed: number;
  inProgress: number;
  pendingReady: number;
  blocked: number;
  failed: number;
  skipped: number;
  requiredTotal: number;
  requiredRemaining: number;
  keyTotal: number;
  keyRemaining: number;
  percentComplete: number | null;
  incompleteRequired: Array<{ id: string; title: string; status: GeminiSubTaskStatus; key: boolean }>;
  nextReadyIds: string[];
}

export interface KeySubTaskPreview {
  id: string;
  title: string;
  status: GeminiSubTaskStatus;
  required: boolean;
  ready: boolean;
}

export interface PublicGeminiTaskAssignment {
  runtime: GeminiTaskRuntime;
  account?: string | null;
  node?: string | null;
  conversationId?: string | null;
  sessionId?: string | null;
  mode?: 'task' | 'chat' | null;
  url?: string | null;
  claimedAt: number;
  dispatchedAt?: number | null;
  dispatchedBy: 'scheduler' | 'user' | 'self';
  lastObservedDigest?: string | null;
  lastObservedTurnCount?: number | null;
  lastObservedAt?: number | null;
  lastDigestChangedAt?: number | null;
  lastIdleCheckAt?: number | null;
  resumeCount?: number;
  lastResumeAt?: number | null;
  lastResumeReason?: GeminiTaskStuckReason | null;
  lastResumeStrategy?: GeminiTaskResumeStrategy | null;
  resumeAfterAt?: number | null;
}

export interface GeminiTaskListRow {
  id: string;
  rev: number;
  title: string;
  status: GeminiTaskStatus;
  priority: GeminiTaskPriority;
  ready: boolean;
  project: string;
  repo: string;
  branch: string;
  targetNode: string;
  targetRuntime: GeminiTaskTargetRuntime;
  preferredAccount: string;
  geminiMode: 'task' | 'chat';
  connectorMention: string;
  backlogId: string;
  parallelGroup: string;
  exclusiveKey: string;
  tags: string[];
  assignment: PublicGeminiTaskAssignment | null;
  phase: string;
  progressPct: number | null;
  summaryExcerpt: string;
  hasHandoff: boolean;
  blockedByCount: number;
  blockedByIds: string[];
  exclusiveConflict: { taskId: string; title: string; status: GeminiTaskStatus } | null;
  dependenciesCount: number;
  dependentsCount: number;
  subtaskSummary?: SubTaskSummary;
  subtasksCount?: number;
  subtasksCompleted?: number;
  requiredSubtasksRemaining?: number;
  keySubtasks?: KeySubTaskPreview[];
  lastSelfReportAt: number | null;
  lastSummaryAt: number | null;
  lastSummarySource: 'none' | 'self-report' | 'scheduler-summary' | 'operator';
  progressState?: GeminiTaskProgressState;
  stuckReason?: GeminiTaskStuckReason;
  stuckDetail?: string;
  resumable?: boolean;
  suggestedResumeStrategy?: GeminiTaskResumeStrategy;
  suggestedResumePrompt?: string;
  stuckDetectedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  removed: boolean;
}

export interface HydratedDependency {
  taskId: string;
  kind: GeminiTaskDepKind;
  requiredStatus: 'completed' | 'any-report';
  note?: string;
  exists: boolean;
  removed: boolean;
  satisfied: boolean;
  title: string | null;
  status: GeminiTaskStatus | 'missing';
  phase: string;
  progressPct: number | null;
  summary: string;
  handoff: string;
  artifacts: string[];
  commits: string[];
  filesChanged: string[];
  lastSelfReportAt: number | null;
  lastSummaryAt: number | null;
  updatedAt: number | null;
}

export interface DependentEntry {
  taskId: string;
  title: string;
  status: GeminiTaskStatus;
  kind: GeminiTaskDepKind;
  note?: string;
}

export interface GeminiTaskUpdate {
  at: number;
  source: 'self-report' | 'scheduler-summary' | 'scheduler-dispatch' | 'scheduler-resume' | 'claim' | 'operator';
  by: string;
  status?: GeminiTaskStatus;
  phase?: string;
  progressPct?: number | null;
  summary?: string;
  handoff?: string;
  note?: string;
  summaryConvId?: string | null;
}

export interface GeminiTaskFull {
  id: string;
  rev: number;
  title: string;
  prompt: string;
  description: string;
  status: GeminiTaskStatus;
  priority: GeminiTaskPriority;
  ready: boolean;
  tags: string[];
  project: string;
  repo: string;
  branch: string;
  targetNode: string;
  targetRuntime: GeminiTaskTargetRuntime;
  preferredAccount: string;
  geminiMode: 'task' | 'chat';
  model: string;
  thinkingLevel: string;
  connectorMention: string;
  backlogId: string;
  parallelGroup: string;
  exclusiveKey: string;
  assignment: PublicGeminiTaskAssignment | null;
  phase: string;
  progressPct: number | null;
  summary: string;
  handoff: string;
  artifacts: string[];
  commits: string[];
  filesChanged: string[];
  blockers: string[];
  nextSteps: string[];
  lastSelfReportAt: number | null;
  lastSummaryAt: number | null;
  lastSummarySource: 'none' | 'self-report' | 'scheduler-summary' | 'operator';
  progressState?: GeminiTaskProgressState;
  stuckReason?: GeminiTaskStuckReason;
  stuckDetail?: string;
  resumable?: boolean;
  suggestedResumeStrategy?: GeminiTaskResumeStrategy;
  suggestedResumePrompt?: string;
  stuckDetectedAt?: number | null;
  updatesCount: number;
  updates: GeminiTaskUpdate[];
  dependencies: HydratedDependency[];
  dependents: DependentEntry[];
  blockedBy: Array<{ taskId: string; title: string; status: GeminiTaskStatus | 'missing'; requiredStatus: string }>;
  exclusiveConflict: { taskId: string; title: string; status: GeminiTaskStatus } | null;
  subtasks?: HydratedSubTask[];
  subtaskSummary?: SubTaskSummary;
  createdAt: number;
  updatedAt: number;
  removed: boolean;
}

export interface GeminiTaskCounts {
  shown: number;
  total: number;
  removed: number;
  pending: number;
  ready: number;
  blocked: number;
  running: number;
  waiting: number;
  completed: number;
  failed: number;
}

export interface GeminiTaskGraphNode {
  id: string;
  title: string;
  status: GeminiTaskStatus;
  priority: GeminiTaskPriority;
  ready: boolean;
  runtime: GeminiTaskRuntime | null;
  account: string | null;
  project: string | null;
  parallelGroup: string | null;
  exclusiveKey: string | null;
  progressPct: number | null;
  blockedByCount: number;
  dependentsCount: number;
  subtasksTotal?: number;
  subtasksCompleted?: number;
  requiredSubtasksRemaining?: number;
  keySubtasksCount?: number;
  updatedAt: number;
  removed: boolean;
}

export interface GeminiTaskGraphEdge {
  from: string;
  to: string;
  kind: GeminiTaskDepKind;
  requiredStatus?: 'completed' | 'any-report';
  note?: string;
  satisfied: boolean;
}

export interface AccountCandidateView {
  runtime: 'gemini' | 'antigravity-web';
  profile: string;
  email: string | null;
  label: string | null;
  node: string | null;
  hostname: string | null;
  port: number | null;
  isDefault: boolean;
  enabled: boolean;
  loggedIn: boolean;
  activeTaskCount: number;
  activeTaskIds: string[];
  headroomPct: number;
  usageKnown: boolean;
  eligible: boolean;
  reasons: string[];
  usage: {
    subscriptionTier: string | null;
    fiveHourlyUsedPct: number | null;
    fiveHourlyRemainingCredits?: number | null;
    fiveHourlyRefreshAt?: string | null;
    weeklyUsedPct: number | null;
    weeklyRemainingCredits?: number | null;
    weeklyRefreshAt?: string | null;
    dailyUsedPct: number | null;
    dailyRefreshAt?: string | null;
    lastUpdated: string | null;
  };
}

export interface ActiveSessionRow {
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
  trackedByTaskStatus: GeminiTaskStatus | null;
}

export interface SchedulerJobView {
  id: string;
  name?: string;
  enabled: boolean;
  intervalMinutes: number;
  config: Record<string, unknown>;
  lastRunAt: string | null;
  lastResult: string | null;
  lastStatus: 'ok' | 'error' | 'skipped' | null;
  nextRunAt?: string | null;
  isRunning?: boolean;
  disabledByEnv?: boolean;
}

export const STATUS_COLORS: Record<GeminiTaskStatus, string> = {
  pending: '#94a3b8',
  running: '#60a5fa',
  waiting_for_user: '#fbbf24',
  blocked: '#f97316',
  completed: '#34d399',
  failed: '#f87171',
  cancelled: '#64748b',
};

export const PRIORITY_COLORS: Record<GeminiTaskPriority, string> = {
  critical: '#ef4444',
  high: '#f59e0b',
  med: '#60a5fa',
  low: '#94a3b8',
};

export const RUNTIME_LABELS: Record<GeminiTaskRuntime | 'any', string> = {
  any: 'Any',
  'gemini-task': 'Gemini Task',
  'gemini-chat': 'Gemini Chat',
  'antigravity-local': 'Antigravity Local',
  'antigravity-web': 'Antigravity Web',
};

export function formatRelativeTime(ts: number | string | null | undefined): string {
  if (ts === null || ts === undefined) return 'never';
  const ms = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return '?';
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'just now';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`;
  return `${Math.floor(diff / 86400_000)}d ago`;
}
