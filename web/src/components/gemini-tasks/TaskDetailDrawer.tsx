'use client';

import { useState, type CSSProperties } from 'react';
import { X, Link2, RotateCcw, Sparkles, Trash2, Unlink, ArrowLeft, ArrowRight, Play, Plus, CheckCircle2, Circle, Loader2, Lock } from 'lucide-react';
import { useGeminiTaskActions, useGeminiTaskDetail } from '@/hooks/useGeminiTasks';
import {
  RUNTIME_LABELS,
  STUCK_REASON_LABELS,
  formatRelativeTime,
  type GeminiSubTaskStatus,
  type GeminiTaskListRow,
  type GeminiTaskStatus,
  type HydratedSubTask,
} from '@/lib/gemini-tasks-types';

interface Props {
  taskId: string;
  allTasks: GeminiTaskListRow[];
  onClose: () => void;
  onChanged: () => void;
  onSelectTask: (id: string) => void;
}

const STATUS_BADGE: Record<GeminiTaskStatus, string> = {
  pending: 'badge-yellow',
  blocked: 'badge-red',
  running: 'badge-blue',
  waiting_for_user: 'badge-orange',
  completed: 'badge-green',
  failed: 'badge-red',
  cancelled: 'badge-default',
};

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
  const [newStTitle, setNewStTitle] = useState('');
  const [newStAccept, setNewStAccept] = useState('');
  const [newStDep, setNewStDep] = useState('');
  const [newStRequired, setNewStRequired] = useState(true);
  const [newStKey, setNewStKey] = useState(false);
  const [resumeStrategy, setResumeStrategy] = useState('auto');
  const [resumeNote, setResumeNote] = useState('');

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
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0, 0, 0, 0.55)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--color-bg-surface)',
          borderLeft: '1px solid var(--color-border-default)',
          color: 'var(--color-text-primary)',
          boxShadow: '0 12px 48px rgba(0, 0, 0, 0.55)',
          fontSize: 12,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            borderBottom: '1px solid var(--color-border-default)',
            flexShrink: 0,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: 'var(--color-text-tertiary)',
                }}
              >
                {taskId}
              </span>
              {item && (
                <span className={`badge ${STATUS_BADGE[item.status]}`} style={{ fontSize: 10 }}>
                  {item.status}
                </span>
              )}
              {item?.removed && (
                <span className="badge badge-red" style={{ fontSize: 10 }}>
                  removed
                </span>
              )}
            </div>
            <h3
              style={{
                margin: 0,
                fontSize: 15,
                fontWeight: 600,
                color: 'var(--color-text-primary)',
                wordBreak: 'break-word',
              }}
            >
              {item?.title || 'Loading…'}
            </h3>
          </div>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        {/* Scrollable body */}
        <div
          className="scrollbar-thin"
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 18 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {loading && <div style={{ color: 'var(--color-text-tertiary)' }}>Loading task details…</div>}
          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-md)',
                background: 'rgba(248, 113, 113, 0.12)',
                border: '1px solid rgba(248, 113, 113, 0.3)',
                color: 'var(--color-status-red)',
              }}
            >
              {error}
            </div>
          )}
          {actionMsg && (
            <div
              style={{
                padding: '7px 10px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--color-bg-elevated)',
                border: '1px solid var(--color-border-default)',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                color: 'var(--color-text-primary)',
              }}
            >
              {actionMsg}
            </div>
          )}

          {item && (
            <>
              {/* Quick operator controls */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {(item.status === 'running' || item.status === 'waiting_for_user' || item.status === 'blocked') &&
                  item.assignment && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          void runOp('Summarize', () =>
                            actions.runScheduler({
                              mode: 'summarize',
                              dryRun: false,
                              taskId: item.id,
                              forceSummarize: true,
                            }),
                          )
                        }
                        style={{ gap: 4 }}
                      >
                        <Sparkles size={12} /> Summarize Now
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() =>
                          void runOp('Resume', () =>
                            actions.resume(item.id, {
                              force: true,
                              strategy: resumeStrategy,
                              ...(resumeNote.trim() ? { message: resumeNote.trim() } : {}),
                            }),
                          )
                        }
                        style={{ gap: 4 }}
                      >
                        <Play size={12} /> Resume
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() =>
                          void runOp('Release to pending', () =>
                            actions.rawUpdate(item.id, {
                              releaseToPending: true,
                              note: 'Released by operator',
                            }),
                          )
                        }
                        style={{ gap: 4 }}
                      >
                        <RotateCcw size={12} /> Release
                      </button>
                    </>
                  )}
                {item.status === 'pending' && item.ready && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy}
                    onClick={() =>
                      void runOp('Dispatch', () =>
                        actions.runScheduler({ mode: 'dispatch', dryRun: false, taskId: item.id }),
                      )
                    }
                    style={{ gap: 4 }}
                  >
                    <Play size={12} /> Dispatch Now
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-sm ${item.removed ? 'btn-secondary' : 'btn-destructive'}`}
                  disabled={busy}
                  onClick={() =>
                    void runOp(item.removed ? 'Restore' : 'Remove', () =>
                      actions.remove(item.id, item.removed),
                    )
                  }
                  style={{ gap: 4 }}
                >
                  <Trash2 size={12} /> {item.removed ? 'Restore' : 'Remove'}
                </button>
              </div>

              {/* Metadata grid */}
              <div className="card" style={{ padding: 12, background: 'var(--color-bg-elevated)' }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '6px 14px',
                    fontSize: 11,
                  }}
                >
                  <div><span style={metaKey}>Priority:</span> {item.priority}</div>
                  <div><span style={metaKey}>Target:</span> {RUNTIME_LABELS[item.targetRuntime]}</div>
                  <div><span style={metaKey}>Mode / @:</span> {item.geminiMode} / @{item.connectorMention}</div>
                  <div>
                    <span style={metaKey}>Progress:</span>{' '}
                    {item.progressPct ?? '—'}
                    {item.progressPct !== null ? '%' : ''}
                  </div>
                  {item.repo && <div><span style={metaKey}>Repo:</span> {item.repo}</div>}
                  {item.branch && <div><span style={metaKey}>Branch:</span> {item.branch}</div>}
                  {item.parallelGroup && <div><span style={metaKey}>Parallel:</span> {item.parallelGroup}</div>}
                  {item.exclusiveKey && <div><span style={metaKey}>Exclusive:</span> {item.exclusiveKey}</div>}
                  {item.backlogId && (
                    <div>
                      <span style={metaKey}>Backlog:</span>{' '}
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{item.backlogId}</span>
                    </div>
                  )}
                  <div><span style={metaKey}>Rev:</span> v{item.rev}</div>
                </div>
              </div>

              {/* Active assignment */}
              {item.assignment && (
                <div
                  className="card"
                  style={{
                    padding: 12,
                    background: 'rgba(96, 165, 250, 0.06)',
                    borderColor: 'rgba(96, 165, 250, 0.25)',
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 11, color: 'var(--color-status-blue)', marginBottom: 6 }}>
                    Active Assignment
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px', fontSize: 11 }}>
                    <div><span style={metaKey}>Runtime:</span> {RUNTIME_LABELS[item.assignment.runtime]}</div>
                    <div><span style={metaKey}>Account:</span> {item.assignment.account || '—'}</div>
                    <div><span style={metaKey}>By:</span> {item.assignment.dispatchedBy}</div>
                    <div><span style={metaKey}>Node:</span> {item.assignment.node || '—'}</div>
                    {item.assignment.conversationId && (
                      <div style={{ gridColumn: '1 / -1', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-secondary)' }}>
                        Conv: {item.assignment.conversationId}
                      </div>
                    )}
                    {item.assignment.sessionId && (
                      <div style={{ gridColumn: '1 / -1', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-secondary)' }}>
                        Session: {item.assignment.sessionId}
                      </div>
                    )}
                    <div><span style={metaKey}>Self-report:</span> {formatRelativeTime(item.lastSelfReportAt)}</div>
                    <div>
                      <span style={metaKey}>Summary ({item.lastSummarySource}):</span>{' '}
                      {formatRelativeTime(item.lastSummaryAt)}
                    </div>
                  </div>
                </div>
              )}

              {/* Stuck Diagnosis & Resume Panel */}
              {item.assignment &&
                (item.progressState === 'stuck' ||
                  item.progressState === 'needs_user' ||
                  (item.stuckReason && item.stuckReason !== 'none') ||
                  (item.assignment.resumeCount ?? 0) > 0) && (
                  <div
                    className="card"
                    style={{
                      padding: 12,
                      background:
                        item.progressState === 'stuck'
                          ? 'rgba(251, 146, 60, 0.08)'
                          : 'var(--color-bg-elevated)',
                      borderColor:
                        item.progressState === 'stuck'
                          ? 'rgba(251, 146, 60, 0.35)'
                          : 'var(--color-border-default)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600, fontSize: 11, color: item.progressState === 'stuck' ? 'var(--color-status-orange)' : 'var(--color-text-primary)' }}>
                        Health &amp; Resume
                      </span>
                      <span
                        className={`badge ${
                          item.progressState === 'stuck'
                            ? 'badge-orange'
                            : item.progressState === 'needs_user'
                              ? 'badge-yellow'
                              : 'badge-green'
                        }`}
                        style={{ fontSize: 9 }}
                      >
                        {item.progressState || 'unknown'}
                      </span>
                      {item.stuckReason && item.stuckReason !== 'none' && (
                        <span className="badge badge-default" style={{ fontSize: 9 }}>
                          {STUCK_REASON_LABELS[item.stuckReason]}
                        </span>
                      )}
                      {(item.assignment.resumeCount ?? 0) > 0 && (
                        <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-tertiary)' }}>
                          ↻ {item.assignment.resumeCount} attempt{item.assignment.resumeCount !== 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    {item.stuckDetail && (
                      <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>
                        {item.stuckDetail}
                      </div>
                    )}
                    {item.assignment.resumeAfterAt && (
                      <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--color-status-yellow)' }}>
                        Deferred until: {new Date(item.assignment.resumeAfterAt).toISOString()}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <select
                        className="input"
                        value={resumeStrategy}
                        onChange={(e) => setResumeStrategy(e.target.value)}
                        style={{ width: 175, fontSize: 11 }}
                      >
                        <option value="auto">Auto ({item.suggestedResumeStrategy && item.suggestedResumeStrategy !== 'none' ? item.suggestedResumeStrategy : 'best'})</option>
                        <option value="same_conversation_with_tag">Same Conv + @Lm Assist</option>
                        <option value="same_conversation">Same Conv</option>
                        <option value="failover_new_account">Failover New Account</option>
                      </select>
                      <input
                        className="input"
                        value={resumeNote}
                        onChange={(e) => setResumeNote(e.target.value)}
                        placeholder="Optional follow-up note…"
                        style={{ flex: 1, minWidth: 140, fontSize: 11 }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() =>
                          void runOp('Resume Now', async () => {
                            await actions.resume(item.id, {
                              force: true,
                              strategy: resumeStrategy,
                              ...(resumeNote.trim() ? { message: resumeNote.trim() } : {}),
                            });
                            setResumeNote('');
                          })
                        }
                        style={{ gap: 4 }}
                      >
                        <Play size={11} /> Resume Now
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          void runOp('Check & Resume', async () => {
                            await actions.resume(item.id, {
                              force: true,
                              checkFirst: true,
                              strategy: resumeStrategy,
                              ...(resumeNote.trim() ? { message: resumeNote.trim() } : {}),
                            });
                            setResumeNote('');
                          })
                        }
                        style={{ gap: 4 }}
                      >
                        <Sparkles size={11} /> Check &amp; Resume
                      </button>
                    </div>
                  </div>
                )}

              {/* Blockers */}
              {item.blockers && item.blockers.length > 0 && (
                <div
                  className="card"
                  style={{
                    padding: 12,
                    background: 'rgba(248, 113, 113, 0.07)',
                    borderColor: 'rgba(248, 113, 113, 0.28)',
                  }}
                >
                  <div style={{ ...sectionHead, color: 'var(--color-status-red)' }}>Blockers</div>
                  <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: 'var(--color-text-secondary)' }}>
                    {item.blockers.map((b, i) => (
                      <li key={i} style={{ marginBottom: 2 }}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Prompt */}
              <div>
                <h4 style={sectionHead}>Implementation Prompt</h4>
                <pre
                  className="scrollbar-thin"
                  style={{
                    margin: 0,
                    maxHeight: 210,
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-root)',
                    border: '1px solid var(--color-border-default)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: 'var(--color-text-primary)',
                  }}
                >
                  {item.prompt}
                </pre>
              </div>

              {/* Sub-Tasks & Completion Enforcement */}
              {(() => {
                const stList: HydratedSubTask[] = item.subtasks ?? [];
                const stSum = item.subtaskSummary;
                const doneCount = stSum ? stSum.completed + stSum.skipped : stList.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
                const reqLeft = stSum ? stSum.requiredRemaining : stList.filter((s) => s.required && s.status !== 'completed' && s.status !== 'skipped').length;
                const hasAiDecomposed = stList.some((s) => s.origin === 'ai-decomposed');
                const pct = stSum?.percentComplete ?? (stList.length > 0 ? Math.round((doneCount / stList.length) * 100) : null);
                const statusById = new Map(stList.map((s) => [s.id, s.status]));

                const nextStatusFor = (st: HydratedSubTask): GeminiSubTaskStatus => {
                  if (st.status === 'pending' || st.status === 'blocked' || st.status === 'failed') return 'in_progress';
                  if (st.status === 'in_progress') return 'completed';
                  return 'pending';
                };

                return (
                  <div className="card" style={{ padding: 12, background: 'var(--color-bg-elevated)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                      <h4 style={{ ...sectionHead, marginBottom: 0 }}>
                        Sub-Tasks ({doneCount}/{stList.length})
                      </h4>
                      {stList.length > 0 && (
                        <span
                          className={`badge ${reqLeft === 0 ? 'badge-green' : 'badge-amber'}`}
                          style={{ fontSize: 9 }}
                        >
                          {reqLeft === 0 ? 'All required done' : `${reqLeft} required left`}
                        </span>
                      )}
                      {hasAiDecomposed && (
                        <span className="badge badge-purple" style={{ fontSize: 9 }}>
                          AI-decomposed
                        </span>
                      )}
                      {pct !== null && (
                        <span style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-tertiary)' }}>
                          {pct}%
                        </span>
                      )}
                    </div>

                    {pct !== null && (
                      <div
                        style={{
                          height: 3,
                          borderRadius: 99,
                          background: 'var(--color-bg-active)',
                          overflow: 'hidden',
                          marginBottom: 10,
                        }}
                      >
                        <div
                          style={{
                            width: `${pct}%`,
                            height: '100%',
                            background: reqLeft === 0 ? 'var(--color-status-green)' : 'var(--color-status-blue)',
                          }}
                        />
                      </div>
                    )}

                    {stList.length === 0 ? (
                      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 8 }}>
                        No sub-tasks defined yet — add items below or let the AI self-decompose when working on this task.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                        {stList.map((st) => {
                          const isDone = st.status === 'completed' || st.status === 'skipped';
                          const isBlocked = st.unmetDeps.length > 0 && !isDone;
                          const targetNext = nextStatusFor(st);
                          return (
                            <div
                              key={st.id}
                              style={{
                                padding: '8px 9px',
                                borderRadius: 'var(--radius-md)',
                                background: st.key && !isDone ? 'rgba(251, 191, 36, 0.06)' : 'var(--color-bg-root)',
                                border: `1px solid ${st.key && !isDone ? 'rgba(251, 191, 36, 0.3)' : 'var(--color-border-subtle)'}`,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                              }}
                            >
                              <button
                                type="button"
                                disabled={busy || (targetNext === 'completed' && isBlocked)}
                                onClick={() =>
                                  void runOp(`Sub-task ${st.id}`, () =>
                                    actions.rawUpdate(item.id, {
                                      subtaskUpdates: [{ id: st.id, status: targetNext }],
                                    }),
                                  )
                                }
                                title={
                                  targetNext === 'completed' && isBlocked
                                    ? `Blocked by: ${st.unmetDeps.join(', ')}`
                                    : `Click to set ${targetNext}`
                                }
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  padding: '1px 0 0 0',
                                  cursor: targetNext === 'completed' && isBlocked ? 'not-allowed' : 'pointer',
                                  flexShrink: 0,
                                  color: isDone
                                    ? 'var(--color-status-green)'
                                    : st.status === 'in_progress'
                                      ? 'var(--color-status-blue)'
                                      : isBlocked
                                        ? 'var(--color-status-orange)'
                                        : 'var(--color-text-tertiary)',
                                }}
                              >
                                {isDone ? (
                                  <CheckCircle2 size={14} />
                                ) : st.status === 'in_progress' ? (
                                  <Loader2 size={14} />
                                ) : isBlocked ? (
                                  <Lock size={13} />
                                ) : (
                                  <Circle size={14} />
                                )}
                              </button>

                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 2 }}>
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-tertiary)' }}>
                                    {st.id}
                                  </span>
                                  {st.key && (
                                    <span className="badge badge-yellow" style={{ fontSize: 9, padding: '0 5px' }}>
                                      KEY
                                    </span>
                                  )}
                                  {st.required && (
                                    <span className="badge badge-default" style={{ fontSize: 9, padding: '0 5px' }}>
                                      REQ
                                    </span>
                                  )}
                                  {st.origin === 'ai-decomposed' && (
                                    <span className="badge badge-purple" style={{ fontSize: 9, padding: '0 5px' }}>
                                      AI
                                    </span>
                                  )}
                                  {st.dependsOn.map((depId) => {
                                    const ds = statusById.get(depId);
                                    const sat = ds === 'completed' || ds === 'skipped';
                                    return (
                                      <span
                                        key={depId}
                                        style={{
                                          fontFamily: 'var(--font-mono)',
                                          fontSize: 9,
                                          padding: '0 5px',
                                          borderRadius: 99,
                                          background: sat ? 'rgba(74, 222, 128, 0.12)' : 'rgba(251, 146, 60, 0.12)',
                                          color: sat ? 'var(--color-status-green)' : 'var(--color-status-orange)',
                                        }}
                                      >
                                        ← {depId} {sat ? '✓' : 'waiting'}
                                      </span>
                                    );
                                  })}
                                </div>
                                <div
                                  style={{
                                    fontSize: 11,
                                    fontWeight: st.key && !isDone ? 600 : 500,
                                    color: isDone ? 'var(--color-text-tertiary)' : 'var(--color-text-primary)',
                                    textDecoration: isDone ? 'line-through' : 'none',
                                  }}
                                >
                                  {st.title}
                                </div>
                                {st.acceptance && (
                                  <div style={{ fontSize: 10, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                                    Acceptance: {st.acceptance}
                                  </div>
                                )}
                                {st.evidence && (
                                  <div style={{ fontSize: 10, color: 'var(--color-status-green)', marginTop: 2 }}>
                                    Evidence: {st.evidence}
                                  </div>
                                )}
                              </div>

                              <button
                                type="button"
                                className="btn btn-sm btn-ghost btn-icon"
                                disabled={busy}
                                title="Remove sub-task"
                                style={{ width: 20, height: 20, flexShrink: 0 }}
                                onClick={() => {
                                  const remaining = stList
                                    .filter((x) => x.id !== st.id)
                                    .map(({ id, title, acceptance, status, dependsOn, required, key, origin, evidence }) => ({
                                      id,
                                      title,
                                      ...(acceptance ? { acceptance } : {}),
                                      status,
                                      dependsOn: dependsOn.filter((d) => d !== st.id),
                                      required,
                                      key,
                                      origin,
                                      ...(evidence ? { evidence } : {}),
                                    }));
                                  void runOp(`Remove ${st.id}`, () =>
                                    actions.rawUpdate(item.id, { subtasks: remaining }),
                                  );
                                }}
                              >
                                <X size={11} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Inline Add Sub-Task composer */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--color-border-subtle)' }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          className="input"
                          value={newStTitle}
                          onChange={(e) => setNewStTitle(e.target.value)}
                          placeholder="Add sub-task title…"
                          style={{ flex: 1, fontSize: 11 }}
                        />
                        {stList.length > 0 && (
                          <select
                            className="input"
                            value={newStDep}
                            onChange={(e) => setNewStDep(e.target.value)}
                            style={{ width: 105, fontSize: 10 }}
                          >
                            <option value="">No dep</option>
                            {stList.map((s) => (
                              <option key={s.id} value={s.id}>
                                after {s.id}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <input
                          className="input"
                          value={newStAccept}
                          onChange={(e) => setNewStAccept(e.target.value)}
                          placeholder="Acceptance criteria (optional)"
                          style={{ flex: 1, minWidth: 140, fontSize: 10 }}
                        />
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={newStRequired}
                            onChange={(e) => setNewStRequired(e.target.checked)}
                            style={{ accentColor: 'var(--color-accent)' }}
                          />
                          Required
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--color-status-yellow)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={newStKey}
                            onChange={(e) => setNewStKey(e.target.checked)}
                            style={{ accentColor: 'var(--color-accent)' }}
                          />
                          Key
                        </label>
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          disabled={busy || !newStTitle.trim()}
                          style={{ gap: 4, fontSize: 10 }}
                          onClick={() =>
                            void runOp('Add sub-task', async () => {
                              await actions.rawUpdate(item.id, {
                                subtaskUpdates: [
                                  {
                                    title: newStTitle.trim(),
                                    ...(newStAccept.trim() ? { acceptance: newStAccept.trim() } : {}),
                                    ...(newStDep ? { dependsOn: [newStDep] } : {}),
                                    required: newStRequired,
                                    key: newStKey,
                                  },
                                ],
                              });
                              setNewStTitle('');
                              setNewStAccept('');
                              setNewStDep('');
                              setNewStRequired(true);
                              setNewStKey(false);
                            })
                          }
                        >
                          <Plus size={11} /> Add
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Current state / summary / handoff */}
              {(item.summary || item.handoff || item.phase) && (
                <div className="card" style={{ padding: 12, background: 'var(--color-bg-elevated)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <h4 style={{ ...sectionHead, marginBottom: 0 }}>Current State</h4>
                    <span className="badge badge-default" style={{ fontSize: 9 }}>
                      {item.lastSummarySource}
                    </span>
                  </div>
                  {item.phase && (
                    <div style={{ fontSize: 11, marginBottom: 4 }}>
                      <span style={metaKey}>Phase:</span> {item.phase}
                    </div>
                  )}
                  {item.summary && (
                    <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5, color: 'var(--color-text-primary)' }}>
                      {item.summary}
                    </div>
                  )}
                  {item.handoff && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: 8,
                        borderRadius: 'var(--radius-md)',
                        background: 'rgba(74, 222, 128, 0.08)',
                        border: '1px solid rgba(74, 222, 128, 0.25)',
                      }}
                    >
                      <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--color-status-green)', textTransform: 'uppercase', marginBottom: 3 }}>
                        Handoff for Downstream Tasks
                      </div>
                      <div style={{ whiteSpace: 'pre-wrap', fontSize: 11, color: 'var(--color-text-primary)' }}>
                        {item.handoff}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Upstream Dependencies */}
              <div>
                <h4 style={sectionHead}>Upstream Dependencies ({item.dependencies.length})</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                  {item.dependencies.map((d) => (
                    <div
                      key={d.taskId}
                      className="card"
                      style={{ padding: '8px 10px', background: 'var(--color-bg-elevated)' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ArrowLeft size={10} style={{ color: d.satisfied ? 'var(--color-status-green)' : 'var(--color-status-red)' }} />
                        <button
                          type="button"
                          onClick={() => onSelectTask(d.taskId)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            color: 'var(--color-status-blue)',
                            cursor: 'pointer',
                          }}
                        >
                          {d.taskId}
                        </button>
                        <span className="badge badge-default" style={{ fontSize: 9 }}>
                          {d.kind}
                        </span>
                        <span
                          className={`badge ${d.satisfied ? 'badge-green' : 'badge-yellow'}`}
                          style={{ fontSize: 9 }}
                        >
                          {d.satisfied ? 'satisfied' : 'UNMET'}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost btn-icon"
                          disabled={busy}
                          onClick={() => void runOp('Unlink', () => actions.unlink(item.id, d.taskId))}
                          style={{ marginLeft: 'auto', width: 22, height: 22 }}
                          title="Remove dependency"
                        >
                          <Unlink size={11} />
                        </button>
                      </div>
                      <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-primary)' }}>
                        {d.title || '(missing task)'}
                      </div>
                      {d.summary && (
                        <div style={{ marginTop: 2, fontSize: 10, color: 'var(--color-text-secondary)' }}>
                          {d.summary.slice(0, 220)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    className="input"
                    value={linkTarget}
                    onChange={(e) => setLinkTarget(e.target.value)}
                    style={{ flex: 1, fontSize: 11 }}
                  >
                    <option value="">Add dependency…</option>
                    {allTasks
                      .filter(
                        (t) =>
                          !t.removed &&
                          t.id !== item.id &&
                          !item.dependencies.some((d) => d.taskId === t.id),
                      )
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.id} — {t.title}
                        </option>
                      ))}
                  </select>
                  <select
                    className="input"
                    value={linkKind}
                    onChange={(e) =>
                      setLinkKind(e.target.value as 'depends-on' | 'soft-depends-on' | 'relates-to')
                    }
                    style={{ width: 116, fontSize: 11 }}
                  >
                    <option value="depends-on">depends-on</option>
                    <option value="soft-depends-on">soft</option>
                    <option value="relates-to">relates</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={busy || !linkTarget}
                    onClick={() =>
                      void runOp('Link', async () => {
                        await actions.link(item.id, { taskId: linkTarget, kind: linkKind });
                        setLinkTarget('');
                      })
                    }
                    style={{ gap: 4 }}
                  >
                    <Link2 size={12} /> Link
                  </button>
                </div>
              </div>

              {/* Downstream Dependents */}
              {item.dependents.length > 0 && (
                <div>
                  <h4 style={sectionHead}>Downstream Dependents ({item.dependents.length})</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {item.dependents.map((dn) => (
                      <button
                        key={dn.taskId}
                        type="button"
                        className="card"
                        onClick={() => onSelectTask(dn.taskId)}
                        style={{
                          padding: '7px 10px',
                          background: 'var(--color-bg-elevated)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <ArrowRight size={10} style={{ color: 'var(--color-status-blue)' }} />
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--color-status-blue)' }}>
                          {dn.taskId}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--color-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {dn.title}
                        </span>
                        <span className={`badge ${STATUS_BADGE[dn.status]}`} style={{ fontSize: 9, marginLeft: 'auto' }}>
                          {dn.status}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Operator Raw Override */}
              <div className="card" style={{ padding: 12, background: 'var(--color-bg-elevated)' }}>
                <h4 style={sectionHead}>Operator Raw Override</h4>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <select
                    className="input"
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as GeminiTaskStatus | '')}
                    style={{ width: 160, fontSize: 11 }}
                  >
                    <option value="">Keep status ({item.status})</option>
                    {(['pending', 'running', 'waiting_for_user', 'blocked', 'completed', 'failed', 'cancelled'] as const).map(
                      (s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ),
                    )}
                  </select>
                  <input
                    className="input"
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    placeholder="Optional summary/note…"
                    style={{ flex: 1, minWidth: 140, fontSize: 11 }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={busy || (!editStatus && !editSummary.trim())}
                    onClick={() =>
                      void runOp('Raw update', async () => {
                        await actions.rawUpdate(item.id, {
                          ...(editStatus ? { status: editStatus } : {}),
                          ...(editSummary.trim()
                            ? { summary: editSummary.trim(), note: editSummary.trim() }
                            : {}),
                        });
                        setEditStatus('');
                        setEditSummary('');
                      })
                    }
                  >
                    Apply
                  </button>
                </div>
              </div>

              {/* Updates Timeline */}
              <div>
                <h4 style={sectionHead}>Updates Timeline ({item.updates.length})</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[...item.updates].reverse().map((u, idx) => (
                    <div
                      key={idx}
                      className="card"
                      style={{ padding: '8px 10px', background: 'var(--color-bg-elevated)', fontSize: 11 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--color-text-tertiary)' }}>
                        <span
                          className={`badge ${
                            u.source === 'self-report'
                              ? 'badge-green'
                              : u.source === 'scheduler-summary'
                                ? 'badge-purple'
                                : u.source === 'scheduler-resume'
                                  ? 'badge-cyan'
                                  : 'badge-default'
                          }`}
                          style={{ fontSize: 9 }}
                        >
                          {u.source}
                        </span>
                        {u.status && <span>{u.status}</span>}
                        {typeof u.progressPct === 'number' && <span>{u.progressPct}%</span>}
                        <span style={{ marginLeft: 'auto', fontSize: 10 }}>{formatRelativeTime(u.at)}</span>
                      </div>
                      {u.summary && (
                        <div style={{ marginTop: 4, color: 'var(--color-text-primary)' }}>{u.summary}</div>
                      )}
                      {u.note && u.note !== u.summary && (
                        <div style={{ marginTop: 2, color: 'var(--color-text-secondary)' }}>{u.note}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}

const sectionHead: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--color-text-tertiary)',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  margin: '0 0 6px 0',
};

const metaKey: CSSProperties = {
  color: 'var(--color-text-tertiary)',
};
