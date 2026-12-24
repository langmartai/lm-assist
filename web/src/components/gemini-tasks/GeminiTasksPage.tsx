'use client';
import { useMemo, useState } from 'react';
import { Plus, RefreshCw, Play, Sparkles, Eye, GitBranch, LayoutList, Radio } from 'lucide-react';
import { useGeminiTaskActions, useGeminiTasksOverview } from '@/hooks/useGeminiTasks';
import {
  PRIORITY_COLORS,
  RUNTIME_LABELS,
  STATUS_COLORS,
  formatRelativeTime,
  type ActiveSessionRow,
  type GeminiTaskListRow,
} from '@/lib/gemini-tasks-types';
import { TaskCreateModal } from './TaskCreateModal';
import { TaskDetailDrawer } from './TaskDetailDrawer';

type ViewMode = 'board' | 'graph' | 'sessions';

export function GeminiTasksPage() {
  const [includeRemoved, setIncludeRemoved] = useState(false);
  const [view, setView] = useState<ViewMode>('board');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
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

  const { tasks, graph, capacity, sessions, schedulerJob, loading, error, refresh } =
    useGeminiTasksOverview(includeRemoved);
  const actions = useGeminiTaskActions();

  const allItems = useMemo(() => tasks?.items ?? [], [tasks]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.project.toLowerCase().includes(q) ||
        t.repo.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.includes(q)),
    );
  }, [allItems, search]);

  const activeTasks = filtered.filter((t) => t.status === 'running' || t.status === 'waiting_for_user');
  const readyPending = filtered.filter((t) => t.status === 'pending' && t.ready);
  const blockedTasks = filtered.filter((t) => t.status === 'blocked' || (t.status === 'pending' && !t.ready));
  const finishedTasks = filtered.filter((t) =>
    t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled',
  );

  const runSched = async (
    label: string,
    body: { mode?: 'all' | 'reconcile' | 'dispatch' | 'summarize'; dryRun?: boolean; taskId?: string },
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

  return (
    <div className="flex h-full flex-col bg-neutral-950 text-neutral-100">
      {/* Header & Scheduler Strip */}
      <div className="border-b border-neutral-800 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-base font-semibold">Gemini &amp; Antigravity Execution Tasks</h1>
            <p className="text-xs text-neutral-400">
              Cross-conversation active &amp; pending implementation queue (distinct from Backlog ideas)
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <button
              disabled={busy}
              onClick={() => void runSched('Preview tick', { mode: 'all', dryRun: true })}
              className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2.5 py-1.5 hover:bg-neutral-800 disabled:opacity-50"
            >
              <Eye size={13} /> Preview Tick
            </button>
            <button
              disabled={busy}
              onClick={() => void runSched('Reconcile states', { mode: 'reconcile', dryRun: false })}
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <GitBranch size={13} /> Reconcile
            </button>
            <button
              disabled={busy}
              onClick={() => void runSched('Summarize silent', { mode: 'summarize', dryRun: false })}
              className="inline-flex items-center gap-1 rounded border border-purple-500/40 bg-purple-500/10 px-2.5 py-1.5 text-purple-300 hover:bg-purple-500/20 disabled:opacity-50"
            >
              <Sparkles size={13} /> Summarize Silent
            </button>
            <button
              disabled={busy}
              onClick={() => void runSched('Dispatch ready', { mode: 'dispatch', dryRun: false })}
              className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1.5 text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
            >
              <Play size={13} /> Dispatch Ready
            </button>
            <button
              onClick={() => {
                setAdoptSeed(null);
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-500"
            >
              <Plus size={13} /> New Task
            </button>
            <button
              onClick={() => void refresh()}
              disabled={loading}
              className="rounded border border-neutral-700 p-1.5 text-neutral-300 hover:bg-neutral-800"
              title="Refresh"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Scheduler status & account headroom strip */}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
          {schedulerJob && (
            <>
              <button
                onClick={() => void toggleScheduler()}
                disabled={busy}
                className={`rounded border px-2 py-1 ${
                  schedulerJob.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-neutral-700 bg-neutral-900 text-neutral-400'
                }`}
              >
                Scheduler: {schedulerJob.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                onClick={() => void toggleDryRun()}
                disabled={busy}
                className={`rounded border px-2 py-1 ${
                  schedulerJob.config?.dryRun !== false
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                }`}
                title="Toggle between dry-run preview and armed live dispatch"
              >
                {schedulerJob.config?.dryRun !== false ? 'Dry-Run (click to Arm Live)' : 'Armed Live'}
              </button>
            </>
          )}
          {tasks?.counts && (
            <div className="flex flex-wrap items-center gap-1.5 rounded border border-neutral-800 bg-neutral-900/70 px-2 py-1 text-[11px] text-neutral-300">
              <span>Running: <strong>{tasks.counts.running}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Waiting: <strong>{tasks.counts.waiting}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Ready: <strong>{tasks.counts.ready}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Blocked: <strong>{tasks.counts.blocked}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Completed: <strong>{tasks.counts.completed}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Failed: <strong>{tasks.counts.failed}</strong></span>
              <span className="text-neutral-600">·</span>
              <span>Total: <strong>{tasks.counts.total}</strong></span>
            </div>
          )}
          {capacity?.gemini.map((c) => (
            <div
              key={`${c.node || 'local'}:${c.profile}`}
              className={`rounded border px-2 py-1 ${
                c.eligible
                  ? 'border-blue-500/30 bg-blue-500/10 text-blue-200'
                  : 'border-neutral-800 bg-neutral-900 text-neutral-400'
              }`}
              title={c.reasons.join(', ') || 'Eligible for dispatch'}
            >
              <span className="font-medium">{c.profile}</span>
              <span className="ml-1.5 text-neutral-400">
                {c.usageKnown ? `${Math.round(c.headroomPct)}% free` : 'quota ?'} · {c.activeTaskCount} active
              </span>
            </div>
          ))}
        </div>

        {banner && (
          <div className="mt-2 rounded border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs text-neutral-200">
            {banner}
          </div>
        )}
        {error && (
          <div className="mt-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
            {error}
          </div>
        )}
      </div>

      {/* View Switcher & Filters */}
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 px-4 py-2 text-xs">
        <button
          onClick={() => setView('board')}
          className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${view === 'board' ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-neutral-200'}`}
        >
          <LayoutList size={13} /> Board ({allItems.length})
        </button>
        <button
          onClick={() => setView('graph')}
          className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${view === 'graph' ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-neutral-200'}`}
        >
          <GitBranch size={13} /> Dependencies ({graph?.edges.length ?? 0})
        </button>
        <button
          onClick={() => setView('sessions')}
          className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${view === 'sessions' ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-neutral-200'}`}
        >
          <Radio size={13} /> Observed Sessions ({sessions.length})
        </button>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by title, repo, tag, or id…"
          className="ml-auto w-60 rounded border border-neutral-700 bg-neutral-900 px-2.5 py-1 text-xs"
        />
        <label className="flex cursor-pointer items-center gap-1.5 text-neutral-400">
          <input
            type="checkbox"
            checked={includeRemoved}
            onChange={(e) => setIncludeRemoved(e.target.checked)}
          />
          Removed
        </label>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {view === 'board' && (
          <div className="space-y-6">
            <TaskSection
              title={`Active Running (${activeTasks.length})`}
              tasks={activeTasks}
              emptyText="No active running tasks."
              onSelect={setSelectedId}
            />
            <TaskSection
              title={`Ready Pending (${readyPending.length})`}
              tasks={readyPending}
              emptyText="No unblocked pending tasks."
              onSelect={setSelectedId}
              actionLabel="Dispatch"
              onAction={(t) => void runSched(`Dispatch ${t.id}`, { mode: 'dispatch', dryRun: false, taskId: t.id })}
            />
            <TaskSection
              title={`Blocked (${blockedTasks.length})`}
              tasks={blockedTasks}
              emptyText="No blocked tasks."
              onSelect={setSelectedId}
            />
            {finishedTasks.length > 0 && (
              <TaskSection
                title={`Completed / Failed / Cancelled (${finishedTasks.length})`}
                tasks={finishedTasks}
                emptyText=""
                onSelect={setSelectedId}
              />
            )}
          </div>
        )}

        {view === 'graph' && (
          <div className="space-y-3">
            {(!graph || graph.nodes.length === 0) ? (
              <div className="rounded border border-neutral-800 bg-neutral-900/40 p-6 text-center text-xs text-neutral-400">
                No tasks in the dependency graph yet.
              </div>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                {graph.nodes.map((node) => {
                  const outs = graph.edges.filter((e) => e.from === node.id);
                  const ins = graph.edges.filter((e) => e.to === node.id);
                  return (
                    <button
                      key={node.id}
                      onClick={() => setSelectedId(node.id)}
                      className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3 text-left transition hover:border-neutral-600"
                    >
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-mono text-neutral-500">{node.id}</span>
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                          style={{ backgroundColor: `${STATUS_COLORS[node.status]}22`, color: STATUS_COLORS[node.status] }}
                        >
                          {node.status}
                        </span>
                        {node.parallelGroup && (
                          <span className="ml-auto rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
                            {node.parallelGroup}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 text-sm font-medium text-neutral-100">{node.title}</div>
                      {outs.length > 0 && (
                        <div className="mt-2 space-y-0.5 text-[11px] text-neutral-400">
                          {outs.map((e) => (
                            <div key={`${e.from}-${e.to}`}>
                              ↳ {e.kind} <span className="font-mono text-neutral-300">{e.to}</span>{' '}
                              <span className={e.satisfied ? 'text-emerald-400' : 'text-amber-400'}>
                                ({e.satisfied ? 'ok' : 'waiting'})
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {ins.length > 0 && (
                        <div className="mt-1 text-[10px] text-neutral-500">
                          Unblocks {ins.length} downstream task(s)
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {view === 'sessions' && (
          <div className="space-y-2">
            {sessions.length === 0 ? (
              <div className="rounded border border-neutral-800 bg-neutral-900/40 p-6 text-center text-xs text-neutral-400">
                No cached Gemini or local Antigravity sessions found.
              </div>
            ) : (
              sessions.map((s) => (
                <div
                  key={`${s.runtime}:${s.id}`}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-800 bg-neutral-900/50 px-3 py-2.5 text-xs"
                >
                  <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-300">
                    {RUNTIME_LABELS[s.runtime]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-neutral-100">{s.title}</div>
                    <div className="truncate font-mono text-[10px] text-neutral-500">
                      {s.id} {s.account ? `· ${s.account}` : ''} {s.project ? `· ${s.project}` : ''}
                    </div>
                  </div>
                  {s.trackedByTaskId ? (
                    <button
                      onClick={() => setSelectedId(s.trackedByTaskId)}
                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Tracked: {s.trackedByTaskId} ({s.trackedByTaskStatus})
                    </button>
                  ) : (
                    <button
                      onClick={() => adoptSession(s)}
                      className="rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] text-blue-300 hover:bg-blue-500/20"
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

      {selectedId && (
        <TaskDetailDrawer
          taskId={selectedId}
          allTasks={allItems}
          onClose={() => setSelectedId(null)}
          onChanged={() => void refresh()}
          onSelectTask={setSelectedId}
        />
      )}
    </div>
  );
}

function TaskSection({
  title,
  tasks,
  emptyText,
  onSelect,
  actionLabel,
  onAction,
}: {
  title: string;
  tasks: GeminiTaskListRow[];
  emptyText: string;
  onSelect: (id: string) => void;
  actionLabel?: string;
  onAction?: (t: GeminiTaskListRow) => void;
}) {
  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">{title}</h2>
      {tasks.length === 0 ? (
        emptyText ? <div className="rounded border border-dashed border-neutral-800 p-3 text-xs text-neutral-500">{emptyText}</div> : null
      ) : (
        <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {tasks.map((t) => (
            <div
              key={t.id}
              onClick={() => onSelect(t.id)}
              className="cursor-pointer rounded-lg border border-neutral-800 bg-neutral-900/60 p-3 transition hover:border-neutral-600"
            >
              <div className="flex items-center gap-1.5 text-[10px]">
                <span className="font-mono text-neutral-500">{t.id}</span>
                <span
                  className="rounded px-1.5 py-0.5 font-medium uppercase"
                  style={{ backgroundColor: `${STATUS_COLORS[t.status]}22`, color: STATUS_COLORS[t.status] }}
                >
                  {t.status}
                </span>
                <span
                  className="rounded px-1.5 py-0.5 font-medium uppercase"
                  style={{ backgroundColor: `${PRIORITY_COLORS[t.priority]}22`, color: PRIORITY_COLORS[t.priority] }}
                >
                  {t.priority}
                </span>
                {t.lastSummarySource !== 'none' && (
                  <span className="ml-auto rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-300">
                    {t.lastSummarySource === 'scheduler-summary' ? 'summary' : t.lastSummarySource}
                  </span>
                )}
              </div>

              <div className="mt-1.5 text-sm font-medium text-neutral-100">{t.title}</div>

              {t.summaryExcerpt && (
                <div className="mt-1 line-clamp-2 text-xs text-neutral-400">{t.summaryExcerpt}</div>
              )}

              {typeof t.progressPct === 'number' && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-800">
                  <div className="h-full rounded-full bg-blue-500" style={{ width: `${t.progressPct}%` }} />
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-neutral-400">
                {t.assignment && (
                  <span>
                    {RUNTIME_LABELS[t.assignment.runtime]}
                    {t.assignment.account ? ` · ${t.assignment.account}` : ''}
                  </span>
                )}
                {!t.assignment && (t.repo || t.project) && <span>{t.repo || t.project}</span>}
                {t.blockedByIds.length > 0 && (
                  <span className="text-amber-400">blocked by {t.blockedByIds.join(', ')}</span>
                )}
                {t.dependentsCount > 0 && (
                  <span className="text-neutral-500">{t.dependentsCount} downstream</span>
                )}
                <span className="ml-auto text-neutral-500">{formatRelativeTime(t.updatedAt)}</span>
                {actionLabel && onAction && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onAction(t);
                    }}
                    className="rounded border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-300 hover:bg-blue-500/20"
                  >
                    {actionLabel}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
