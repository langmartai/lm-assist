'use client';

import { useState, type CSSProperties } from 'react';
import { X, Link2, RotateCcw, Sparkles, Trash2, Unlink, ArrowLeft, ArrowRight, Play } from 'lucide-react';
import { useGeminiTaskActions, useGeminiTaskDetail } from '@/hooks/useGeminiTasks';
import {
  RUNTIME_LABELS,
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
        zIndex: 80,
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
          style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}
        >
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
