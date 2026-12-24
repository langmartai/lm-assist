'use client';

import { useMemo, useState, type CSSProperties } from 'react';
import {
  Plus,
  RefreshCw,
  Play,
  Sparkles,
  Eye,
  GitBranch,
  LayoutGrid,
  List,
  Radio,
  Circle,
  Ban,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Clock,
  XCircle,
  ArrowLeft,
  ArrowRight,
  SlidersHorizontal,
} from 'lucide-react';
import { useDeviceInfo } from '@/hooks/useDeviceInfo';
import { useGeminiTaskActions, useGeminiTasksOverview } from '@/hooks/useGeminiTasks';
import {
  RUNTIME_LABELS,
  STUCK_REASON_LABELS,
  formatRelativeTime,
  type AccountCandidateView,
  type ActiveSessionRow,
  type GeminiTaskListRow,
  type GeminiTaskPriority,
  type GeminiTaskStatus,
} from '@/lib/gemini-tasks-types';
import { TaskCreateModal } from './TaskCreateModal';
import { TaskDetailDrawer } from './TaskDetailDrawer';

type ViewLayout = 'kanban' | 'list' | 'graph' | 'sessions';
type GroupBy = 'none' | 'project' | 'account' | 'parallelGroup';
type StatusFilter = 'all' | GeminiTaskStatus;
type KanbanColId = 'ready' | 'blocked' | 'active' | 'ended';

const STATUS_META: Record<
  GeminiTaskStatus,
  { label: string; color: string; badgeClass: string; Icon: typeof Circle }
> = {
  pending: { label: 'Pending', color: 'var(--color-status-yellow)', badgeClass: 'badge-yellow', Icon: Circle },
  blocked: { label: 'Blocked', color: 'var(--color-status-red)', badgeClass: 'badge-red', Icon: Ban },
  running: { label: 'Running', color: 'var(--color-status-blue)', badgeClass: 'badge-blue', Icon: Loader2 },
  waiting_for_user: { label: 'Waiting', color: 'var(--color-status-orange)', badgeClass: 'badge-orange', Icon: Clock },
  completed: { label: 'Completed', color: 'var(--color-status-green)', badgeClass: 'badge-green', Icon: CheckCircle2 },
  failed: { label: 'Failed', color: 'var(--color-status-red)', badgeClass: 'badge-red', Icon: AlertCircle },
  cancelled: { label: 'Cancelled', color: 'var(--color-text-tertiary)', badgeClass: 'badge-default', Icon: XCircle },
};

const PRIORITY_BADGE: Record<GeminiTaskPriority, string> = {
  critical: 'badge-red',
  high: 'badge-orange',
  med: 'badge-amber',
  low: 'badge-default',
};

const KANBAN_COLUMNS: Array<{
  id: KanbanColId;
  label: string;
  color: string;
  badgeClass: string;
  Icon: typeof Circle;
  match: (t: GeminiTaskListRow) => boolean;
}> = [
  {
    id: 'ready',
    label: 'Ready Pending',
    color: 'var(--color-status-yellow)',
    badgeClass: 'badge-yellow',
    Icon: Circle,
    match: (t) => t.status === 'pending' && t.ready,
  },
  {
    id: 'blocked',
    label: 'Blocked',
    color: 'var(--color-status-red)',
    badgeClass: 'badge-red',
    Icon: Ban,
    match: (t) => t.status === 'blocked' || (t.status === 'pending' && !t.ready),
  },
  {
    id: 'active',
    label: 'Active',
    color: 'var(--color-status-blue)',
    badgeClass: 'badge-blue',
    Icon: Loader2,
    match: (t) => t.status === 'running' || t.status === 'waiting_for_user',
  },
  {
    id: 'ended',
    label: 'Completed / Ended',
    color: 'var(--color-status-green)',
    badgeClass: 'badge-green',
    Icon: CheckCircle2,
    match: (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled',
  },
];

function cardAccentColor(t: GeminiTaskListRow): string {
  if (t.status === 'pending' && !t.ready) return 'var(--color-status-red)';
  return STATUS_META[t.status]?.color ?? 'var(--color-text-tertiary)';
}

export function GeminiTasksPage() {
  const [includeRemoved, setIncludeRemoved] = useState(false);
  const [view, setView] = useState<ViewLayout>('kanban');
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [projectFilter, setProjectFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [showAgQuota, setShowAgQuota] = useState(false);
  const [mobileCol, setMobileCol] = useState<KanbanColId>('active');
  const [adoptSeed, setAdoptSeed] = useState<{
    title: string;
    prompt: string;
    runtime: string;
    account?: string;
    conversationId?: string;
    sessionId?: string;
    project?: string;
    claim: boolean;
  } | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { viewMode } = useDeviceInfo();
  const isMobile = viewMode === 'mobile';

  const { tasks, graph, capacity, sessions, schedulerJob, loading, refreshingUsage, error, refresh } =
    useGeminiTasksOverview(includeRemoved);
  const actions = useGeminiTaskActions();

  const allItems = useMemo(() => tasks?.items ?? [], [tasks]);

  const projectNames = useMemo(() => {
    const set = new Set<string>();
    for (const t of allItems) {
      const p = t.project || t.repo;
      if (p) set.add(p);
    }
    return [...set].sort();
  }, [allItems]);

  const accountNames = useMemo(() => {
    const set = new Set<string>();
    for (const c of capacity?.gemini ?? []) set.add(c.profile);
    for (const t of allItems) {
      if (t.assignment?.account) set.add(t.assignment.account);
      else if (t.preferredAccount) set.add(t.preferredAccount);
    }
    return [...set].sort();
  }, [allItems, capacity]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allItems.filter((t) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'blocked') {
          if (!(t.status === 'blocked' || (t.status === 'pending' && !t.ready))) return false;
        } else if (t.status !== statusFilter) {
          return false;
        }
      }
      if (projectFilter && (t.project || t.repo) !== projectFilter) return false;
      if (accountFilter) {
        const acct = t.assignment?.account || t.preferredAccount || '';
        if (acct !== accountFilter) return false;
      }
      if (q) {
        const hit =
          t.title.toLowerCase().includes(q) ||
          t.id.toLowerCase().includes(q) ||
          t.project.toLowerCase().includes(q) ||
          t.repo.toLowerCase().includes(q) ||
          t.tags.some((tag) => tag.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [allItems, statusFilter, projectFilter, accountFilter, search]);

  const groups = useMemo(() => {
    if (groupBy === 'none') {
      return [{ key: 'all', label: '', sublabel: '', tasks: filtered }];
    }
    const map = new Map<string, GeminiTaskListRow[]>();
    for (const t of filtered) {
      const k =
        groupBy === 'project'
          ? t.project || t.repo || '(no project)'
          : groupBy === 'account'
            ? t.assignment?.account || t.preferredAccount || '(unassigned)'
            : t.parallelGroup || '(ungrouped)';
      const list = map.get(k);
      if (list) list.push(t);
      else map.set(k, [t]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, list]) => ({
        key,
        label: key,
        sublabel:
          groupBy === 'project'
            ? 'project'
            : groupBy === 'account'
              ? 'account'
              : 'parallel group',
        tasks: list,
      }));
  }, [filtered, groupBy]);

  const counts = tasks?.counts ?? {
    shown: allItems.length,
    total: allItems.length,
    removed: 0,
    pending: 0,
    ready: allItems.filter((t) => t.status === 'pending' && t.ready).length,
    blocked: allItems.filter((t) => t.status === 'blocked' || (t.status === 'pending' && !t.ready)).length,
    running: allItems.filter((t) => t.status === 'running').length,
    waiting: allItems.filter((t) => t.status === 'waiting_for_user').length,
    completed: allItems.filter((t) => t.status === 'completed').length,
    failed: allItems.filter((t) => t.status === 'failed').length,
  };

  const visibleTotal = includeRemoved ? counts.total : Math.max(0, counts.total - counts.removed);

  const hasActiveFilters =
    statusFilter !== 'all' || Boolean(projectFilter) || Boolean(accountFilter) || Boolean(search.trim());

  const runSched = async (
    label: string,
    body: { mode?: 'all' | 'reconcile' | 'dispatch' | 'summarize' | 'resume'; dryRun?: boolean; taskId?: string },
  ) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = (await actions.runScheduler(body)) as { outcome?: { result?: string } };
      setBanner(`${label}: ${res?.outcome?.result || 'completed'}`);
      await refresh();
    } catch (e) {
      setBanner(`${label} failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const toggleScheduler = async () => {
    if (!schedulerJob) return;
    setBusy(true);
    setBanner(null);
    try {
      await actions.updateSchedulerJob({ enabled: !schedulerJob.enabled });
      setBanner(`Scheduler ${!schedulerJob.enabled ? 'enabled' : 'paused'}`);
      await refresh();
    } catch (e) {
      setBanner(`Failed toggling scheduler: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const toggleDryRun = async () => {
    if (!schedulerJob) return;
    const nextDryRun = !(schedulerJob.config?.dryRun !== false);
    setBusy(true);
    setBanner(null);
    try {
      await actions.updateSchedulerJob({
        config: { ...(schedulerJob.config || {}), dryRun: nextDryRun },
      });
      setBanner(`Scheduler mode set to ${nextDryRun ? 'dry-run' : 'armed (live)'}`);
      await refresh();
    } catch (e) {
      setBanner(`Failed updating scheduler mode: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const adoptSession = (s: ActiveSessionRow) => {
    setAdoptSeed({
      title: s.title,
      prompt: `Continue tracked work for "${s.title}" (${s.runtime} ${s.id}).`,
      runtime: s.runtime,
      account: s.account || undefined,
      conversationId: s.runtime.startsWith('gemini') || s.runtime === 'antigravity-web' ? s.id : undefined,
      sessionId: s.runtime.startsWith('antigravity') ? s.id : undefined,
      project: s.project || undefined,
      claim: true,
    });
    setCreateOpen(true);
  };

  const isDryRun = schedulerJob ? schedulerJob.config?.dryRun !== false : true;

  return (
    <div
      className="tasks-layout"
      style={{ display: 'flex', height: '100%', background: 'var(--color-bg-root)' }}
    >
      {/* Mobile filter toggle (matches Claude Tasks) */}
      <button
        type="button"
        className="tasks-filter-toggle"
        onClick={() => setFilterOpen((o) => !o)}
      >
        <SlidersHorizontal size={14} />
        <span>Filters</span>
        {hasActiveFilters && (
          <span className="badge badge-amber" style={{ fontSize: 9 }}>
            Active
          </span>
        )}
      </button>

      {/* Left Filter Panel (matches Claude Tasks) */}
      <aside
        className={`tasks-filter-panel scrollbar-thin ${filterOpen ? 'open' : ''}`}
        style={{
          borderRight: '1px solid var(--color-border-default)',
          padding: 16,
          overflow: 'auto',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 14,
          }}
        >
          <h3 style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', margin: 0 }}>
            Gemini Tasks
          </h3>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              setAdoptSeed(null);
              setCreateOpen(true);
            }}
            style={{ gap: 4 }}
          >
            <Plus size={12} /> New
          </button>
        </div>

        {/* Monospace Summary Box (matches Claude Tasks) */}
        <div
          style={{
            padding: 10,
            background: 'var(--color-bg-surface)',
            border: '1px solid var(--color-border-subtle)',
            borderRadius: 'var(--radius-md)',
            marginBottom: 16,
            fontSize: 11,
            fontFamily: 'var(--font-mono)',
            lineHeight: 1.6,
          }}
        >
          <div style={{ color: 'var(--color-text-secondary)', marginBottom: 2 }}>
            {visibleTotal} total tasks
          </div>
          <div style={{ color: 'var(--color-status-yellow)' }}>{counts.ready} ready</div>
          <div style={{ color: 'var(--color-status-red)' }}>{counts.blocked} blocked</div>
          <div style={{ color: 'var(--color-status-blue)' }}>
            {counts.running + counts.waiting} active
          </div>
          <div style={{ color: 'var(--color-status-green)' }}>{counts.completed} completed</div>
          {counts.failed > 0 && (
            <div style={{ color: 'var(--color-status-orange)' }}>{counts.failed} failed</div>
          )}
        </div>

        {/* Search */}
        <div style={{ marginBottom: 14 }}>
          <input
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter title, id, tag…"
            style={{ fontSize: 11 }}
          />
        </div>

        {/* View toggle */}
        <div style={{ marginBottom: 16 }}>
          <h4 style={sectionLabelStyle}>View</h4>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
            <button
              type="button"
              className={`btn btn-sm ${view === 'kanban' ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={() => setView('kanban')}
              style={{ justifyContent: 'flex-start', gap: 5 }}
            >
              <LayoutGrid size={12} /> Kanban
            </button>
            <button
              type="button"
              className={`btn btn-sm ${view === 'list' ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={() => setView('list')}
              style={{ justifyContent: 'flex-start', gap: 5 }}
            >
              <List size={12} /> List
            </button>
            <button
              type="button"
              className={`btn btn-sm ${view === 'graph' ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={() => setView('graph')}
              style={{ justifyContent: 'flex-start', gap: 5 }}
            >
              <GitBranch size={12} /> Graph
            </button>
            <button
              type="button"
              className={`btn btn-sm ${view === 'sessions' ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={() => setView('sessions')}
              style={{ justifyContent: 'flex-start', gap: 5 }}
            >
              <Radio size={12} /> Sessions
            </button>
          </div>
        </div>

        {/* Group by */}
        <div style={{ marginBottom: 16 }}>
          <h4 style={sectionLabelStyle}>Group by</h4>
          {(
            [
              { id: 'none', label: 'Flat' },
              { id: 'project', label: 'Project' },
              { id: 'account', label: 'Account' },
              { id: 'parallelGroup', label: 'Parallel Group' },
            ] as const
          ).map((g) => (
            <label key={g.id} style={radioLabelStyle(groupBy === g.id)}>
              <input
                type="radio"
                name="gtGroupBy"
                checked={groupBy === g.id}
                onChange={() => setGroupBy(g.id)}
                style={{ accentColor: 'var(--color-accent)' }}
              />
              {g.label}
            </label>
          ))}
        </div>

        {/* Status filter */}
        <div style={{ marginBottom: 16 }}>
          <h4 style={sectionLabelStyle}>Status</h4>
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'pending', label: 'Pending' },
              { id: 'blocked', label: 'Blocked' },
              { id: 'running', label: 'Running' },
              { id: 'waiting_for_user', label: 'Waiting' },
              { id: 'completed', label: 'Completed' },
              { id: 'failed', label: 'Failed' },
              { id: 'cancelled', label: 'Cancelled' },
            ] as const
          ).map((s) => (
            <label key={s.id} style={radioLabelStyle(statusFilter === s.id)}>
              <input
                type="radio"
                name="gtStatus"
                checked={statusFilter === s.id}
                onChange={() => setStatusFilter(s.id)}
                style={{ accentColor: 'var(--color-accent)' }}
              />
              {s.label}
            </label>
          ))}
        </div>

        {/* Project filter */}
        {projectNames.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <h4 style={sectionLabelStyle}>Project</h4>
            <select
              className="input"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              style={{ fontSize: 11 }}
            >
              <option value="">All projects</option>
              {projectNames.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Account filter */}
        {accountNames.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <h4 style={sectionLabelStyle}>Account</h4>
            <select
              className="input"
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              style={{ fontSize: 11 }}
            >
              <option value="">All accounts</option>
              {accountNames.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
        )}

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
            color: 'var(--color-text-tertiary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={includeRemoved}
            onChange={(e) => setIncludeRemoved(e.target.checked)}
            style={{ accentColor: 'var(--color-accent)' }}
          />
          Show removed
        </label>
      </aside>

      {/* Right Main Area */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          overflow: 'hidden',
        }}
      >
        {/* Top Control Bar */}
        <header
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid var(--color-border-default)',
            background: 'var(--color-bg-surface)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          {schedulerJob && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void toggleScheduler()}
                style={{
                  background: schedulerJob.enabled
                    ? 'rgba(74, 222, 128, 0.14)'
                    : 'var(--color-bg-elevated)',
                  color: schedulerJob.enabled
                    ? 'var(--color-status-green)'
                    : 'var(--color-text-secondary)',
                  border: `1px solid ${schedulerJob.enabled ? 'rgba(74, 222, 128, 0.35)' : 'var(--color-border-default)'}`,
                }}
              >
                Scheduler: {schedulerJob.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void toggleDryRun()}
                title="Toggle between dry-run preview and armed live dispatch"
                style={{
                  background: isDryRun
                    ? 'rgba(253, 224, 71, 0.12)'
                    : 'rgba(74, 222, 128, 0.14)',
                  color: isDryRun
                    ? 'var(--color-status-yellow)'
                    : 'var(--color-status-green)',
                  border: `1px solid ${isDryRun ? 'rgba(253, 224, 71, 0.35)' : 'rgba(74, 222, 128, 0.35)'}`,
                }}
              >
                {isDryRun ? 'Dry-Run (click to Arm Live)' : 'Armed Live'}
              </button>
            </>
          )}

          {/* Right-aligned toolbar actions */}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void runSched('Preview tick', { mode: 'all', dryRun: true })}
              style={{ gap: 4 }}
            >
              <Eye size={12} /> Preview
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void runSched('Reconcile states', { mode: 'reconcile', dryRun: false })}
              style={{ gap: 4 }}
            >
              <GitBranch size={12} /> Reconcile
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void runSched('Summarize silent', { mode: 'summarize', dryRun: false })}
              style={{ gap: 4 }}
            >
              <Sparkles size={12} /> Summarize
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void runSched('Resume stuck', { mode: 'resume', dryRun: false })}
              style={{ gap: 4 }}
            >
              <Play size={12} /> Resume Stuck
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={busy}
              onClick={() => void runSched('Dispatch ready', { mode: 'dispatch', dryRun: false })}
              style={{ gap: 4 }}
            >
              <Play size={12} /> Dispatch
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setAdoptSeed(null);
                setCreateOpen(true);
              }}
              style={{ gap: 4 }}
            >
              <Plus size={12} /> New Task
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost btn-icon"
              onClick={() => void refresh()}
              disabled={loading}
              title="Refresh"
            >
              <RefreshCw
                size={13}
                style={loading ? { animation: 'spin 1s linear infinite' } : undefined}
              />
            </button>
          </div>
        </header>

        {/* Dedicated Account Quotas Strip (5h & Weekly remaining limits) */}
        {((capacity?.gemini.length ?? 0) > 0 || (capacity?.antigravityWeb.length ?? 0) > 0) && (
          <div
            style={{
              padding: '7px 16px',
              borderBottom: '1px solid var(--color-border-subtle)',
              background: 'var(--color-bg-root)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-tertiary)',
                  marginRight: 2,
                }}
              >
                Quota
              </span>
              {capacity?.gemini.map((c) => (
                <AccountQuotaChip key={`${c.node || 'local'}:${c.profile}`} candidate={c} />
              ))}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                {(capacity?.antigravityWeb.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className={`btn btn-sm ${showAgQuota ? 'btn-secondary' : 'btn-ghost'}`}
                    onClick={() => setShowAgQuota((v) => !v)}
                    style={{ fontSize: 10, padding: '2px 7px', fontFamily: 'var(--font-mono)' }}
                    title="Toggle Antigravity Web 5h & weekly account quotas"
                  >
                    AG ({capacity?.antigravityWeb.length})
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={loading || refreshingUsage}
                  onClick={() => void refresh({ refreshUsage: true })}
                  style={{ fontSize: 10, padding: '2px 7px', gap: 4 }}
                  title="Live-refresh 5h and weekly usage from connected accounts"
                >
                  <RefreshCw
                    size={11}
                    style={refreshingUsage ? { animation: 'spin 1s linear infinite' } : undefined}
                  />
                  Refresh Usage
                </button>
              </div>
            </div>
            {showAgQuota && (capacity?.antigravityWeb.length ?? 0) > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    color: 'var(--color-text-tertiary)',
                    marginRight: 2,
                  }}
                >
                  AG Web
                </span>
                {capacity?.antigravityWeb.map((c) => (
                  <AccountQuotaChip key={`ag:${c.node || 'local'}:${c.profile}`} candidate={c} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Banner / Error */}
        {banner && (
          <div
            style={{
              padding: '7px 16px',
              fontSize: 11,
              fontFamily: 'var(--font-mono)',
              color: 'var(--color-text-primary)',
              background: 'var(--color-bg-elevated)',
              borderBottom: '1px solid var(--color-border-subtle)',
            }}
          >
            {banner}
          </div>
        )}
        {error && (
          <div
            style={{
              padding: '7px 16px',
              fontSize: 11,
              color: 'var(--color-status-red)',
              background: 'rgba(248, 113, 113, 0.1)',
              borderBottom: '1px solid rgba(248, 113, 113, 0.3)',
            }}
          >
            {error}
          </div>
        )}

        {/* Scrollable Content Pane */}
        <div
          style={{ flex: 1, overflow: 'auto', padding: 16 }}
          className="scrollbar-thin"
        >
          {loading && allItems.length === 0 && (
            <div className="empty-state" style={{ height: '100%' }}>
              <Loader2 size={24} style={{ animation: 'spin 1s linear infinite' }} />
              <span style={{ fontSize: 12 }}>Loading tasks…</span>
            </div>
          )}

          {view === 'kanban' && (!loading || allItems.length > 0) && (
            <>
              {filtered.length === 0 ? (
                <div className="empty-state" style={{ padding: '64px 16px' }}>
                  <Circle size={28} className="empty-state-icon" />
                  <span style={{ fontSize: 13 }}>
                    {allItems.length > 0 ? 'No matching tasks' : 'No execution tasks yet'}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                    {allItems.length > 0
                      ? 'Try adjusting your filters'
                      : 'Create a task or adopt a live session to track work across Gemini & Antigravity'}
                  </span>
                </div>
              ) : (
                groups.map((group) => (
                  <div key={group.key} style={{ marginBottom: 20 }}>
                    {groupBy !== 'none' && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          marginBottom: 12,
                          padding: '8px 12px',
                          background: 'var(--color-bg-surface)',
                          borderRadius: 'var(--radius-md)',
                          border: '1px solid var(--color-border-default)',
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                          {group.label}
                        </span>
                        {group.sublabel && (
                          <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
                            {group.sublabel}
                          </span>
                        )}
                        <div style={{ flex: 1 }} />
                        <span
                          style={{
                            fontSize: 10,
                            color: 'var(--color-text-tertiary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {group.tasks.length} task{group.tasks.length !== 1 ? 's' : ''}
                        </span>
                      </div>
                    )}

                    <div className="kanban-board">
                      {KANBAN_COLUMNS.map((col) => {
                        if (isMobile && col.id !== mobileCol) return null;
                        const items = group.tasks.filter(col.match);
                        return (
                          <div key={col.id} className="kanban-column">
                            <div className="kanban-column-header">
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <col.Icon size={14} style={{ color: col.color }} />
                                <span style={{ color: 'var(--color-text-primary)' }}>{col.label}</span>
                              </div>
                              <span className={`badge ${col.badgeClass}`} style={{ fontSize: 10 }}>
                                {items.length}
                              </span>
                            </div>
                            <div className="kanban-column-body scrollbar-thin">
                              {items.map((task) => (
                                <GeminiKanbanCard
                                  key={task.id}
                                  task={task}
                                  busy={busy}
                                  onSelect={() => setSelectedId(task.id)}
                                  onDispatch={() =>
                                    void runSched(`Dispatch ${task.id}`, {
                                      mode: 'dispatch',
                                      dryRun: false,
                                      taskId: task.id,
                                    })
                                  }
                                  onResume={() => {
                                    setBusy(true);
                                    setBanner(null);
                                    void actions
                                      .resume(task.id, { force: true })
                                      .then(async (res) => {
                                        setBanner(`Resume ${task.id}: ${res?.outcome?.result || 'sent'}`);
                                        await refresh();
                                      })
                                      .catch((e) => setBanner(`Resume ${task.id} failed: ${(e as Error).message}`))
                                      .finally(() => setBusy(false));
                                  }}
                                />
                              ))}
                              {items.length === 0 && (
                                <div
                                  style={{
                                    padding: 12,
                                    fontSize: 11,
                                    color: 'var(--color-text-tertiary)',
                                    textAlign: 'center',
                                  }}
                                >
                                  No tasks
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {view === 'list' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {filtered.length === 0 ? (
                <div className="empty-state" style={{ padding: '64px 16px' }}>
                  <List size={28} className="empty-state-icon" />
                  <span style={{ fontSize: 13 }}>No tasks found</span>
                </div>
              ) : (
                filtered.map((task) => {
                  const meta = STATUS_META[task.status];
                  return (
                    <div
                      key={task.id}
                      onClick={() => setSelectedId(task.id)}
                      className="card task-list-row"
                      style={{
                        padding: '8px 10px',
                        fontSize: 12,
                        cursor: 'pointer',
                        borderLeft: `2px solid ${cardAccentColor(task)}`,
                        opacity: task.removed ? 0.55 : 1,
                        alignItems: 'center',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--color-text-tertiary)',
                          fontSize: 11,
                        }}
                      >
                        {task.id}
                      </span>
                      <span
                        style={{
                          color: 'var(--color-text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {task.title}
                      </span>
                      <span
                        className={`badge ${meta.badgeClass} task-list-status`}
                        style={{ fontSize: 10, width: 'fit-content' }}
                      >
                        {meta.label}
                      </span>
                      <span
                        className="task-list-project"
                        style={{
                          fontSize: 10,
                          color: 'var(--color-text-tertiary)',
                          fontFamily: 'var(--font-mono)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span>
                          {task.assignment?.account || task.project || task.repo || '—'}
                          {typeof task.progressPct === 'number' ? ` · ${task.progressPct}%` : ''}
                        </span>
                        {task.status === 'pending' && task.ready && (
                          <button
                            type="button"
                            className="btn btn-sm btn-secondary"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void runSched(`Dispatch ${task.id}`, {
                                mode: 'dispatch',
                                dryRun: false,
                                taskId: task.id,
                              });
                            }}
                            style={{ padding: '2px 6px', fontSize: 10 }}
                          >
                            Dispatch
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {view === 'graph' && (
            <>
              {!graph || graph.nodes.length === 0 ? (
                <div className="empty-state" style={{ padding: '64px 16px' }}>
                  <GitBranch size={28} className="empty-state-icon" />
                  <span style={{ fontSize: 13 }}>No tasks in the dependency graph yet</span>
                </div>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                    gap: 12,
                  }}
                >
                  {graph.nodes.map((node) => {
                    const meta = STATUS_META[node.status];
                    const outs = graph.edges.filter((e) => e.from === node.id);
                    const ins = graph.edges.filter((e) => e.to === node.id);
                    return (
                      <div
                        key={node.id}
                        className="card"
                        onClick={() => setSelectedId(node.id)}
                        style={{
                          padding: 12,
                          cursor: 'pointer',
                          borderLeft: `3px solid ${meta.color}`,
                          opacity: node.removed ? 0.55 : 1,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 10,
                              color: 'var(--color-text-tertiary)',
                            }}
                          >
                            {node.id}
                          </span>
                          <span className={`badge ${meta.badgeClass}`} style={{ fontSize: 9 }}>
                            {meta.label}
                          </span>
                          {node.parallelGroup && (
                            <span
                              className="badge badge-cyan"
                              style={{ fontSize: 9, marginLeft: 'auto' }}
                            >
                              {node.parallelGroup}
                            </span>
                          )}
                          {(node.subtasksTotal ?? 0) > 0 && (
                            <span
                              className={`badge ${(node.requiredSubtasksRemaining ?? 0) === 0 ? 'badge-green' : 'badge-amber'}`}
                              style={{
                                fontSize: 9,
                                fontFamily: 'var(--font-mono)',
                                ...(node.parallelGroup ? {} : { marginLeft: 'auto' }),
                              }}
                            >
                              {node.subtasksCompleted ?? 0}/{node.subtasksTotal} steps
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: 'var(--color-text-primary)',
                            marginBottom: outs.length > 0 || ins.length > 0 ? 8 : 0,
                          }}
                        >
                          {node.title}
                        </div>
                        {outs.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {outs.map((e) => (
                              <div
                                key={`${e.from}-${e.to}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  fontSize: 11,
                                  color: 'var(--color-text-secondary)',
                                }}
                              >
                                <ArrowLeft size={10} style={{ color: e.satisfied ? 'var(--color-status-green)' : 'var(--color-status-yellow)' }} />
                                <span>{e.kind}</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10 }}>{e.to}</span>
                                <span
                                  style={{
                                    marginLeft: 'auto',
                                    fontSize: 10,
                                    color: e.satisfied
                                      ? 'var(--color-status-green)'
                                      : 'var(--color-status-yellow)',
                                  }}
                                >
                                  {e.satisfied ? 'ok' : 'waiting'}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {ins.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              marginTop: 6,
                              fontSize: 10,
                              color: 'var(--color-status-blue)',
                            }}
                          >
                            <ArrowRight size={10} /> Unblocks {ins.length} task{ins.length !== 1 ? 's' : ''}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {view === 'sessions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {sessions.length === 0 ? (
                <div className="empty-state" style={{ padding: '64px 16px' }}>
                  <Radio size={28} className="empty-state-icon" />
                  <span style={{ fontSize: 13 }}>No cached Gemini or local Antigravity sessions found</span>
                </div>
              ) : (
                sessions.map((s) => (
                  <div
                    key={`${s.runtime}:${s.id}`}
                    className="card"
                    style={{
                      padding: '10px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span className="badge badge-default" style={{ fontSize: 10 }}>
                      {RUNTIME_LABELS[s.runtime]}
                    </span>
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          color: 'var(--color-text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {s.title}
                      </div>
                      <div
                        style={{
                          fontSize: 10,
                          fontFamily: 'var(--font-mono)',
                          color: 'var(--color-text-tertiary)',
                        }}
                      >
                        {s.id}
                        {s.account ? ` · ${s.account}` : ''}
                        {s.project ? ` · ${s.project}` : ''}
                      </div>
                    </div>
                    {s.trackedByTaskId ? (
                      <button
                        type="button"
                        className="badge badge-green"
                        onClick={() => setSelectedId(s.trackedByTaskId)}
                        style={{ cursor: 'pointer', border: 'none' }}
                      >
                        Tracked: {s.trackedByTaskId} ({s.trackedByTaskStatus})
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => adoptSession(s)}
                      >
                        Adopt as Task
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile Kanban FAB bar (matches Claude Tasks) */}
      {isMobile && view === 'kanban' && (
        <div className="kanban-fab-bar">
          {KANBAN_COLUMNS.map((col) => {
            const count = filtered.filter(col.match).length;
            return (
              <button
                key={col.id}
                type="button"
                className={`kanban-fab-btn ${mobileCol === col.id ? 'active' : ''}`}
                style={{ '--fab-color': col.color } as CSSProperties}
                onClick={() => setMobileCol(col.id)}
              >
                <col.Icon size={12} />
                <span>{col.id === 'ended' ? 'Done' : col.label.split(' ')[0]}</span>
                <span className="kanban-fab-count">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Detail Drawer */}
      {selectedId && (
        <TaskDetailDrawer
          taskId={selectedId}
          allTasks={allItems}
          onClose={() => setSelectedId(null)}
          onChanged={() => void refresh()}
          onSelectTask={setSelectedId}
        />
      )}

      {/* Create / Adopt Modal */}
      {createOpen && (
        <TaskCreateModal
          existingTasks={allItems}
          initialValues={adoptSeed ?? undefined}
          onClose={() => {
            setCreateOpen(false);
            setAdoptSeed(null);
          }}
          onCreated={(id) => {
            setCreateOpen(false);
            setAdoptSeed(null);
            setSelectedId(id);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function GeminiKanbanCard({
  task,
  busy,
  onSelect,
  onDispatch,
  onResume,
}: {
  task: GeminiTaskListRow;
  busy: boolean;
  onSelect: () => void;
  onDispatch: () => void;
  onResume: () => void;
}) {
  const isBlocked = task.status === 'blocked' || (task.status === 'pending' && !task.ready);
  const accent = cardAccentColor(task);
  const progress = typeof task.progressPct === 'number' ? Math.max(0, Math.min(100, task.progressPct)) : null;

  return (
    <div
      className="kanban-card"
      onClick={onSelect}
      style={{
        borderLeftColor: accent,
        opacity: task.removed ? 0.45 : isBlocked ? 0.85 : 1,
      }}
    >
      {/* Top badges row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          marginBottom: 5,
          flexWrap: 'wrap',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 10,
            color: 'var(--color-text-tertiary)',
          }}
        >
          {task.id}
        </span>
        <span className={`badge ${PRIORITY_BADGE[task.priority]}`} style={{ fontSize: 9, padding: '1px 6px' }}>
          {task.priority}
        </span>
        {(task.project || task.repo) && (
          <span className="badge badge-default" style={{ fontSize: 9, padding: '1px 6px' }}>
            {task.project || task.repo}
          </span>
        )}
        {task.parallelGroup && (
          <span className="badge badge-cyan" style={{ fontSize: 9, padding: '1px 6px' }}>
            {task.parallelGroup}
          </span>
        )}
      </div>

      {/* Title */}
      <div
        style={{
          fontSize: 12,
          color: 'var(--color-text-primary)',
          lineHeight: 1.4,
          fontWeight: 500,
        }}
      >
        {task.title}
      </div>

      {/* Phase / excerpt */}
      {(task.phase || task.summaryExcerpt) && (
        <div
          style={{
            marginTop: 4,
            fontSize: 11,
            color: 'var(--color-text-secondary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {task.phase ? `[${task.phase}] ` : ''}
          {task.summaryExcerpt}
        </div>
      )}

      {/* Stuck / needs-user diagnosis badge */}
      {task.progressState === 'stuck' && (
        <div
          style={{
            marginTop: 5,
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            flexWrap: 'wrap',
          }}
        >
          <span
            className="badge badge-orange"
            style={{ fontSize: 9, padding: '1px 6px' }}
            title={task.stuckDetail || 'Detected as stuck'}
          >
            Stuck: {STUCK_REASON_LABELS[task.stuckReason ?? 'unknown']}
          </span>
        </div>
      )}
      {task.progressState === 'needs_user' && (
        <div style={{ marginTop: 5 }}>
          <span className="badge badge-yellow" style={{ fontSize: 9, padding: '1px 6px' }}>
            Needs input
          </span>
        </div>
      )}

      {/* Sub-tasks & key item highlight */}
      {(task.subtasksCount ?? 0) > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <span
              className={`badge ${(task.requiredSubtasksRemaining ?? 0) === 0 ? 'badge-green' : 'badge-amber'}`}
              style={{ fontSize: 9, padding: '1px 6px', fontFamily: 'var(--font-mono)' }}
            >
              Steps {task.subtasksCompleted ?? 0}/{task.subtasksCount}
            </span>
            {(task.requiredSubtasksRemaining ?? 0) > 0 && (
              <span style={{ fontSize: 10, color: 'var(--color-status-orange)' }}>
                {task.requiredSubtasksRemaining} req left
              </span>
            )}
          </div>
          {task.keySubtasks && task.keySubtasks.length > 0 && (
            <div
              style={{
                padding: '3px 7px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(251, 191, 36, 0.08)',
                border: '1px solid rgba(251, 191, 36, 0.25)',
                fontSize: 10,
                color: 'var(--color-text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={task.keySubtasks.map((k) => `${k.id}: ${k.title}`).join('\n')}
            >
              <span style={{ color: 'var(--color-status-yellow)', fontWeight: 600 }}>★ Key:</span>{' '}
              {task.keySubtasks[0].title}
              {task.keySubtasks.length > 1 ? ` +${task.keySubtasks.length - 1}` : ''}
            </div>
          )}
        </div>
      )}

      {/* Progress bar */}
      {progress !== null && (
        <div
          style={{
            marginTop: 6,
            height: 3,
            borderRadius: 99,
            background: 'var(--color-bg-active)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${progress}%`,
              height: '100%',
              background:
                task.status === 'completed'
                  ? 'var(--color-status-green)'
                  : 'var(--color-status-blue)',
            }}
          />
        </div>
      )}

      {/* Footer: dep arrows, runtime/account, quick dispatch */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          marginTop: 7,
          fontSize: 10,
          color: 'var(--color-text-tertiary)',
          flexWrap: 'wrap',
        }}
      >
        {task.blockedByCount > 0 && (
          <span
            style={{
              color: 'var(--color-status-red)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
            }}
            title={`Blocked by: ${task.blockedByIds.join(', ')}`}
          >
            <ArrowLeft size={9} /> {task.blockedByCount}
          </span>
        )}
        {task.dependentsCount > 0 && (
          <span
            style={{
              color: 'var(--color-status-blue)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
            }}
            title={`Unblocks ${task.dependentsCount} task(s)`}
          >
            <ArrowRight size={9} /> {task.dependentsCount}
          </span>
        )}
        {task.assignment && (
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10 }}>
            {RUNTIME_LABELS[task.assignment.runtime]}
            {task.assignment.account ? ` · ${task.assignment.account}` : ''}
            {(task.assignment.resumeCount ?? 0) > 0 ? ` · ↻${task.assignment.resumeCount}` : ''}
          </span>
        )}
        {!task.assignment && task.lastSummaryAt && (
          <span>{formatRelativeTime(task.lastSummaryAt)}</span>
        )}
        {task.progressState === 'stuck' && task.resumable && (
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onResume();
            }}
            style={{ marginLeft: 'auto', padding: '2px 7px', fontSize: 10 }}
          >
            Resume
          </button>
        )}
        {task.status === 'pending' && task.ready && (
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onDispatch();
            }}
            style={{ marginLeft: 'auto', padding: '2px 7px', fontSize: 10 }}
          >
            Dispatch
          </button>
        )}
      </div>
    </div>
  );
}

const sectionLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--color-text-tertiary)',
  marginBottom: 8,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
};

const radioLabelStyle = (active: boolean): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  padding: '3px 0',
  cursor: 'pointer',
  color: active ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
});

function lowQuotaStyle(left: number | null): CSSProperties | undefined {
  if (left === null) return { color: 'var(--color-text-tertiary)' };
  if (left <= 15) return { color: 'var(--color-status-red)', fontWeight: 600 };
  if (left <= 35) return { color: 'var(--color-status-orange)', fontWeight: 600 };
  if (left <= 60) return { color: 'var(--color-status-yellow)', fontWeight: 600 };
  return undefined;
}

function AccountQuotaChip({ candidate: c }: { candidate: AccountCandidateView }) {
  const fiveHLeft =
    c.usage.fiveHourlyUsedPct !== null
      ? Math.max(0, Math.round(100 - c.usage.fiveHourlyUsedPct))
      : null;
  const weeklyLeft =
    c.usage.weeklyUsedPct !== null
      ? Math.max(0, Math.round(100 - c.usage.weeklyUsedPct))
      : null;
  const dailyLeft =
    c.usage.dailyUsedPct !== null
      ? Math.max(0, Math.round(100 - c.usage.dailyUsedPct))
      : null;

  const tooltipLines = [
    c.eligible
      ? 'Eligible for dispatch'
      : `Unavailable: ${c.reasons.join(', ') || 'ineligible'}`,
    `5h: ${fiveHLeft !== null ? `${fiveHLeft}% left (${c.usage.fiveHourlyUsedPct}% used)` : 'unknown'}${
      typeof c.usage.fiveHourlyRemainingCredits === 'number'
        ? ` · ${c.usage.fiveHourlyRemainingCredits} credits`
        : ''
    }${c.usage.fiveHourlyRefreshAt ? ` · resets ${c.usage.fiveHourlyRefreshAt}` : ''}`,
    `Weekly: ${weeklyLeft !== null ? `${weeklyLeft}% left (${c.usage.weeklyUsedPct}% used)` : 'unknown'}${
      typeof c.usage.weeklyRemainingCredits === 'number'
        ? ` · ${c.usage.weeklyRemainingCredits} credits`
        : ''
    }${c.usage.weeklyRefreshAt ? ` · resets ${c.usage.weeklyRefreshAt}` : ''}`,
    ...(dailyLeft !== null
      ? [`Daily: ${dailyLeft}% left (${c.usage.dailyUsedPct}% used)${c.usage.dailyRefreshAt ? ` · resets ${c.usage.dailyRefreshAt}` : ''}`]
      : []),
    `Active tasks: ${c.activeTaskCount} · Updated ${formatRelativeTime(c.usage.lastUpdated)}`,
  ];

  return (
    <span
      className={`badge ${c.eligible ? 'badge-blue' : 'badge-default'}`}
      title={tooltipLines.join('\n')}
      style={{
        fontFamily: 'var(--font-mono)',
        fontSize: 10,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
      }}
    >
      <span>{c.profile}</span>
      <span>·</span>
      {c.usageKnown ? (
        <>
          <span style={lowQuotaStyle(fiveHLeft)}>5h {fiveHLeft ?? '—'}%</span>
          <span>·</span>
          <span style={lowQuotaStyle(weeklyLeft)}>wk {weeklyLeft ?? '—'}%</span>
          {dailyLeft !== null && dailyLeft < 100 && (
            <>
              <span>·</span>
              <span style={lowQuotaStyle(dailyLeft)}>24h {dailyLeft}%</span>
            </>
          )}
        </>
      ) : (
        <span>quota ?</span>
      )}
      <span>·</span>
      <span>{c.activeTaskCount} active</span>
    </span>
  );
}
