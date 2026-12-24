'use client';
import { useState } from 'react';
import { X, Link2, RotateCcw, Sparkles, Trash2, Unlink } from 'lucide-react';
import { useGeminiTaskActions, useGeminiTaskDetail } from '@/hooks/useGeminiTasks';
import {
  RUNTIME_LABELS,
  STATUS_COLORS,
  formatRelativeTime,
  type GeminiTaskListRow,
  type GeminiTaskStatus,
} from '@/lib/gemini-tasks-types';

interface Props {
  taskId: string;
  allTasks: GeminiTaskListRow[];
  onClose: () => void;
  onChanged: () => void;
  onSelectTask: (id: string) => void;
}

export function TaskDetailDrawer({ taskId, allTasks, onClose, onChanged, onSelectTask }: Props) {
  const [refreshKey, setRefreshKey] = useState(0);
  const { item, loading, error } = useGeminiTaskDetail(taskId, refreshKey);
  const actions = useGeminiTaskActions();
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [linkTarget, setLinkTarget] = useState('');
  const [linkKind, setLinkKind] = useState<'depends-on' | 'soft-depends-on' | 'relates-to'>('depends-on');
  const [editSummary, setEditSummary] = useState('');
  const [editStatus, setEditStatus] = useState<GeminiTaskStatus | ''>('');

  const bump = () => {
    setRefreshKey((k) => k + 1);
    onChanged();
  };

  const runOp = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionMsg(null);
    try {
      await fn();
      setActionMsg(`${label} succeeded`);
      bump();
    } catch (e) {
      setActionMsg(`Error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-xl flex-col border-l border-neutral-800 bg-neutral-950 text-xs text-neutral-100 shadow-2xl">
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-neutral-400">{taskId}</span>
            {item && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                style={{ backgroundColor: `${STATUS_COLORS[item.status]}22`, color: STATUS_COLORS[item.status] }}
              >
                {item.status}
              </span>
            )}
            {item?.removed && (
              <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-300">removed</span>
            )}
          </div>
          <h3 className="mt-0.5 truncate text-sm font-semibold">{item?.title || 'Loading…'}</h3>
        </div>
        <button onClick={onClose} className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {loading && <div className="text-neutral-400">Loading task details…</div>}
        {error && <div className="rounded border border-red-500/40 bg-red-500/10 p-2 text-red-300">{error}</div>}
        {actionMsg && (
          <div className="rounded border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-neutral-200">{actionMsg}</div>
        )}

        {item && (
          <>
            {/* Quick operator controls */}
            <div className="flex flex-wrap gap-2">
              {(item.status === 'running' || item.status === 'waiting_for_user') && (
                <>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void runOp('Summarize', () =>
                        actions.runScheduler({ mode: 'summarize', dryRun: false, taskId: item.id, forceSummarize: true }),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-blue-300 hover:bg-blue-500/20"
                  >
                    <Sparkles size={12} /> Summarize Now
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void runOp('Release to pending', () =>
                        actions.rawUpdate(item.id, { releaseToPending: true, note: 'Released by operator' }),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-amber-300 hover:bg-amber-500/20"
                  >
                    <RotateCcw size={12} /> Release
                  </button>
                </>
              )}
              {item.status === 'pending' && item.ready && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void runOp('Dispatch', () =>
                      actions.runScheduler({ mode: 'dispatch', dryRun: false, taskId: item.id }),
                    )
                  }
                  className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-500"
                >
                  Dispatch Now
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => void runOp(item.removed ? 'Restore' : 'Remove', () => actions.remove(item.id, item.removed))}
                className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2.5 py-1 text-neutral-300 hover:bg-neutral-800"
              >
                <Trash2 size={12} /> {item.removed ? 'Restore' : 'Remove'}
              </button>
            </div>

            {/* Metadata */}
            <div className="grid grid-cols-2 gap-2 rounded border border-neutral-800 bg-neutral-900/50 p-3 text-[11px]">
              <div><span className="text-neutral-500">Priority:</span> {item.priority}</div>
              <div><span className="text-neutral-500">Target:</span> {RUNTIME_LABELS[item.targetRuntime]}</div>
              <div><span className="text-neutral-500">Mode / @:</span> {item.geminiMode} / @{item.connectorMention}</div>
              <div><span className="text-neutral-500">Progress:</span> {item.progressPct ?? '—'}{item.progressPct !== null ? '%' : ''}</div>
              {item.repo && <div><span className="text-neutral-500">Repo:</span> {item.repo}</div>}
              {item.branch && <div><span className="text-neutral-500">Branch:</span> {item.branch}</div>}
              {item.parallelGroup && <div><span className="text-neutral-500">Parallel:</span> {item.parallelGroup}</div>}
              {item.exclusiveKey && <div><span className="text-neutral-500">Exclusive:</span> {item.exclusiveKey}</div>}
              {item.backlogId && <div><span className="text-neutral-500">Backlog:</span> <span className="font-mono">{item.backlogId}</span></div>}
              <div><span className="text-neutral-500">Rev:</span> v{item.rev}</div>
            </div>

            {/* Assignment */}
            {item.assignment && (
              <div className="rounded border border-blue-500/20 bg-blue-500/5 p-3">
                <div className="mb-1.5 font-semibold text-blue-300">Active Assignment</div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] text-neutral-300">
                  <div>Runtime: {RUNTIME_LABELS[item.assignment.runtime]}</div>
                  <div>Account: {item.assignment.account || '—'}</div>
                  <div>By: {item.assignment.dispatchedBy}</div>
                  <div>Node: {item.assignment.node || '—'}</div>
                  {item.assignment.conversationId && (
                    <div className="col-span-2 font-mono text-[10px] text-neutral-400">
                      Conv: {item.assignment.conversationId}
                    </div>
                  )}
                  {item.assignment.sessionId && (
                    <div className="col-span-2 font-mono text-[10px] text-neutral-400">
                      Session: {item.assignment.sessionId}
                    </div>
                  )}
                  <div>Self-report: {formatRelativeTime(item.lastSelfReportAt)}</div>
                  <div>Summary ({item.lastSummarySource}): {formatRelativeTime(item.lastSummaryAt)}</div>
                </div>
              </div>
            )}

            {/* Prompt */}
            <div>
              <div className="mb-1 font-semibold uppercase tracking-wide text-neutral-400">Implementation Prompt</div>
              <pre className="max-h-52 overflow-auto whitespace-pre-wrap rounded border border-neutral-800 bg-neutral-900 p-3 font-mono text-[11px] text-neutral-200">
                {item.prompt}
              </pre>
            </div>

            {/* Summary & Handoff */}
            {(item.summary || item.handoff || item.phase) && (
              <div className="space-y-2 rounded border border-neutral-800 bg-neutral-900/40 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-neutral-200">Current State</span>
                  <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-300">
                    {item.lastSummarySource}
                  </span>
                </div>
                {item.phase && <div className="text-neutral-300"><span className="text-neutral-500">Phase:</span> {item.phase}</div>}
                {item.summary && <div className="whitespace-pre-wrap text-neutral-200">{item.summary}</div>}
                {item.handoff && (
                  <div className="rounded border border-emerald-500/20 bg-emerald-500/5 p-2">
                    <div className="mb-0.5 text-[10px] font-semibold uppercase text-emerald-300">Handoff for Downstream Tasks</div>
                    <div className="whitespace-pre-wrap text-neutral-200">{item.handoff}</div>
                  </div>
                )}
              </div>
            )}

            {/* Dependencies */}
            <div className="space-y-2">
              <div className="font-semibold uppercase tracking-wide text-neutral-400">
                Upstream Dependencies ({item.dependencies.length})
              </div>
              {item.dependencies.map((d) => (
                <div key={d.taskId} className="rounded border border-neutral-800 bg-neutral-900/50 p-2.5">
                  <div className="flex items-center gap-2">
                    <button onClick={() => onSelectTask(d.taskId)} className="font-mono text-blue-400 hover:underline">
                      {d.taskId}
                    </button>
                    <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px]">{d.kind}</span>
                    <span className={`text-[10px] ${d.satisfied ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {d.satisfied ? 'satisfied' : 'UNMET'}
                    </span>
                    <button
                      disabled={busy}
                      onClick={() => void runOp('Unlink', () => actions.unlink(item.id, d.taskId))}
                      className="ml-auto text-neutral-500 hover:text-red-400"
                      title="Remove dependency"
                    >
                      <Unlink size={12} />
                    </button>
                  </div>
                  <div className="mt-1 text-neutral-200">{d.title || '(missing task)'}</div>
                  {d.summary && <div className="mt-1 text-[11px] text-neutral-400">{d.summary.slice(0, 220)}</div>}
                </div>
              ))}
              <div className="flex gap-1.5">
                <select
                  value={linkTarget}
                  onChange={(e) => setLinkTarget(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px]"
                >
                  <option value="">Add dependency…</option>
                  {allTasks
                    .filter((t) => !t.removed && t.id !== item.id && !item.dependencies.some((d) => d.taskId === t.id))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.id} — {t.title}
                      </option>
                    ))}
                </select>
                <select
                  value={linkKind}
                  onChange={(e) => setLinkKind(e.target.value as 'depends-on' | 'soft-depends-on' | 'relates-to')}
                  className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px]"
                >
                  <option value="depends-on">depends-on</option>
                  <option value="soft-depends-on">soft</option>
                  <option value="relates-to">relates</option>
                </select>
                <button
                  disabled={busy || !linkTarget}
                  onClick={() =>
                    void runOp('Link', async () => {
                      await actions.link(item.id, { taskId: linkTarget, kind: linkKind });
                      setLinkTarget('');
                    })
                  }
                  className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2 py-1 hover:bg-neutral-800 disabled:opacity-40"
                >
                  <Link2 size={12} /> Link
                </button>
              </div>
            </div>

            {/* Dependents */}
            {item.dependents.length > 0 && (
              <div className="space-y-1">
                <div className="font-semibold uppercase tracking-wide text-neutral-400">
                  Downstream Dependents ({item.dependents.length})
                </div>
                {item.dependents.map((dn) => (
                  <button
                    key={dn.taskId}
                    onClick={() => onSelectTask(dn.taskId)}
                    className="flex w-full items-center gap-2 rounded border border-neutral-800 bg-neutral-900/40 px-2.5 py-1.5 text-left hover:bg-neutral-800/70"
                  >
                    <span className="font-mono text-blue-400">{dn.taskId}</span>
                    <span className="truncate text-neutral-200">{dn.title}</span>
                    <span className="ml-auto text-[10px] text-neutral-400">{dn.status}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Operator Raw Update */}
            <div className="space-y-2 rounded border border-neutral-800 bg-neutral-900/40 p-3">
              <div className="font-semibold text-neutral-300">Operator Raw Override</div>
              <div className="flex gap-2">
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as GeminiTaskStatus | '')}
                  className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px]"
                >
                  <option value="">Keep status ({item.status})</option>
                  {(['pending', 'running', 'waiting_for_user', 'blocked', 'completed', 'failed', 'cancelled'] as const).map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <input
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  placeholder="Optional summary/note…"
                  className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px]"
                />
                <button
                  disabled={busy || (!editStatus && !editSummary.trim())}
                  onClick={() =>
                    void runOp('Raw update', async () => {
                      await actions.rawUpdate(item.id, {
                        ...(editStatus ? { status: editStatus } : {}),
                        ...(editSummary.trim() ? { summary: editSummary.trim(), note: editSummary.trim() } : {}),
                      });
                      setEditStatus('');
                      setEditSummary('');
                    })
                  }
                  className="rounded bg-neutral-700 px-3 py-1 text-[11px] hover:bg-neutral-600 disabled:opacity-40"
                >
                  Apply
                </button>
              </div>
            </div>

            {/* Updates Timeline */}
            <div className="space-y-2">
              <div className="font-semibold uppercase tracking-wide text-neutral-400">
                Updates Timeline ({item.updates.length})
              </div>
              {[...item.updates].reverse().map((u, idx) => (
                <div key={idx} className="rounded border border-neutral-800 bg-neutral-900/40 p-2.5 text-[11px]">
                  <div className="flex items-center gap-2 text-neutral-400">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        u.source === 'self-report'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : u.source === 'scheduler-summary'
                            ? 'bg-purple-500/20 text-purple-300'
                            : 'bg-neutral-800 text-neutral-300'
                      }`}
                    >
                      {u.source}
                    </span>
                    {u.status && <span>{u.status}</span>}
                    {typeof u.progressPct === 'number' && <span>{u.progressPct}%</span>}
                    <span className="ml-auto">{formatRelativeTime(u.at)}</span>
                  </div>
                  {u.summary && <div className="mt-1 text-neutral-200">{u.summary}</div>}
                  {u.note && u.note !== u.summary && <div className="mt-0.5 text-neutral-400">{u.note}</div>}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
