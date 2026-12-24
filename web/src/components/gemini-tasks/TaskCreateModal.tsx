'use client';

import { useState, type CSSProperties } from 'react';
import { X, Plus } from 'lucide-react';
import { useGeminiTaskActions } from '@/hooks/useGeminiTasks';
import type {
  GeminiTaskListRow,
  GeminiTaskPriority,
  GeminiTaskTargetRuntime,
} from '@/lib/gemini-tasks-types';

interface Props {
  existingTasks: GeminiTaskListRow[];
  initialValues?: {
    title?: string;
    prompt?: string;
    runtime?: string;
    account?: string;
    conversationId?: string;
    sessionId?: string;
    project?: string;
    claim?: boolean;
  };
  onClose: () => void;
  onCreated: (id: string) => void;
}

export function TaskCreateModal({ existingTasks, initialValues, onClose, onCreated }: Props) {
  const actions = useGeminiTaskActions();
  const [title, setTitle] = useState(initialValues?.title || '');
  const [prompt, setPrompt] = useState(initialValues?.prompt || '');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<GeminiTaskPriority>('med');
  const [targetRuntime, setTargetRuntime] = useState<GeminiTaskTargetRuntime>('any');
  const [geminiMode, setGeminiMode] = useState<'task' | 'chat'>('task');
  const [preferredAccount, setPreferredAccount] = useState(initialValues?.account || '');
  const [connectorMention, setConnectorMention] = useState('Lm Assist');
  const [project, setProject] = useState(initialValues?.project || '');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [backlogId, setBacklogId] = useState('');
  const [parallelGroup, setParallelGroup] = useState('');
  const [exclusiveKey, setExclusiveKey] = useState('');
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [subtasks, setSubtasks] = useState<Array<{ id: string; title: string; dependsOn: string; required: boolean; key: boolean }>>([]);
  const [stTitle, setStTitle] = useState('');
  const [stDep, setStDep] = useState('');
  const [stRequired, setStRequired] = useState(true);
  const [stKey, setStKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleDep = (id: string) => {
    setDependsOn((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !prompt.trim()) {
      setError('Title and implementation prompt are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        prompt: prompt.trim(),
        description: description.trim(),
        priority,
        targetRuntime,
        geminiMode,
        connectorMention: connectorMention.trim() || 'Lm Assist',
        preferredAccount: preferredAccount.trim(),
        project: project.trim(),
        repo: repo.trim(),
        branch: branch.trim(),
        backlogId: backlogId.trim(),
        parallelGroup: parallelGroup.trim(),
        exclusiveKey: exclusiveKey.trim(),
        dependsOn,
        ...(subtasks.length > 0
          ? {
              subtasks: subtasks.map((s) => ({
                id: s.id,
                title: s.title,
                dependsOn: s.dependsOn ? [s.dependsOn] : [],
                required: s.required,
                key: s.key,
              })),
            }
          : {}),
      };
      if (initialValues?.claim) {
        payload.claim = true;
        payload.runtime = initialValues.runtime || 'gemini-task';
        payload.account = initialValues.account || preferredAccount.trim();
        if (initialValues.conversationId) payload.conversationId = initialValues.conversationId;
        if (initialValues.sessionId) payload.sessionId = initialValues.sessionId;
      }
      const res = await actions.create(payload);
      onCreated(res.item.id);
    } catch (err) {
      setError((err as Error).message || 'Failed to create task');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0, 0, 0, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="card scrollbar-thin"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 640,
          maxHeight: '90vh',
          overflowY: 'auto',
          padding: 20,
          background: 'var(--color-bg-surface)',
          boxShadow: '0 12px 48px rgba(0, 0, 0, 0.6)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingBottom: 12,
            marginBottom: 14,
            borderBottom: '1px solid var(--color-border-default)',
          }}
        >
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--color-text-primary)' }}>
            {initialValues?.claim ? 'Adopt Live Session as Active Task' : 'New Execution Task'}
          </h2>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}>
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

          <div>
            <label style={labelStyle}>Title *</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Implement OAuth token refresh retry"
            />
          </div>

          <div>
            <label style={labelStyle}>Implementation Prompt *</label>
            <textarea
              className="input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={5}
              placeholder="Exact prompt to send to the next available Gemini Task or Antigravity session..."
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11, resize: 'vertical' }}
            />
          </div>

          <div>
            <label style={labelStyle}>Short Context / Notes (optional)</label>
            <input
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional context separate from the prompt"
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
            <div>
              <label style={labelStyle}>Priority</label>
              <select
                className="input"
                value={priority}
                onChange={(e) => setPriority(e.target.value as GeminiTaskPriority)}
              >
                <option value="critical">critical</option>
                <option value="high">high</option>
                <option value="med">med</option>
                <option value="low">low</option>
              </select>
            </div>
            <div>
              <label style={labelStyle}>Target Runtime</label>
              <select
                className="input"
                value={targetRuntime}
                onChange={(e) => setTargetRuntime(e.target.value as GeminiTaskTargetRuntime)}
              >
                <option value="any">any</option>
                <option value="gemini-task">gemini-task</option>
                <option value="gemini-chat">gemini-chat</option>
                <option value="antigravity-local">antigravity-local</option>
                <option value="antigravity-web">antigravity-web</option>
              </select>
            </div>
            <div>
              <label style={labelStyle}>Gemini Mode</label>
              <select
                className="input"
                value={geminiMode}
                onChange={(e) => setGeminiMode(e.target.value as 'task' | 'chat')}
              >
                <option value="task">task</option>
                <option value="chat">chat</option>
              </select>
            </div>
            <div>
              <label style={labelStyle}>@Connector</label>
              <input
                className="input"
                value={connectorMention}
                onChange={(e) => setConnectorMention(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            <div>
              <label style={labelStyle}>Preferred Account</label>
              <input
                className="input"
                value={preferredAccount}
                onChange={(e) => setPreferredAccount(e.target.value)}
                placeholder="auto (highest quota)"
              />
            </div>
            <div>
              <label style={labelStyle}>Repo / Owner</label>
              <input
                className="input"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="org/repo"
              />
            </div>
            <div>
              <label style={labelStyle}>Branch</label>
              <input
                className="input"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            <div>
              <label style={labelStyle}>Project</label>
              <input
                className="input"
                value={project}
                onChange={(e) => setProject(e.target.value)}
                placeholder="lm-assist"
              />
            </div>
            <div>
              <label style={labelStyle}>Parallel Group</label>
              <input
                className="input"
                value={parallelGroup}
                onChange={(e) => setParallelGroup(e.target.value)}
                placeholder="e.g. phase-2"
              />
            </div>
            <div>
              <label style={labelStyle}>Exclusive Key</label>
              <input
                className="input"
                value={exclusiveKey}
                onChange={(e) => setExclusiveKey(e.target.value)}
                placeholder="e.g. deploy-prod"
              />
            </div>
          </div>

          <div>
            <label style={labelStyle}>Origin Backlog ID (optional)</label>
            <input
              className="input"
              value={backlogId}
              onChange={(e) => setBacklogId(e.target.value)}
              placeholder="bl_..."
              style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
            />
          </div>

          <div>
            <label style={labelStyle}>
              Sub-Tasks (optional — leave empty to let the AI self-decompose)
            </label>
            <div
              style={{
                padding: 8,
                borderRadius: 'var(--radius-md)',
                background: 'var(--color-bg-root)',
                border: '1px solid var(--color-border-default)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {subtasks.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11,
                    padding: '4px 6px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--color-bg-surface)',
                  }}
                >
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--color-text-tertiary)' }}>
                    {s.id}
                  </span>
                  {s.key && <span className="badge badge-yellow" style={{ fontSize: 9, padding: '0 4px' }}>KEY</span>}
                  {s.required && <span className="badge badge-default" style={{ fontSize: 9, padding: '0 4px' }}>REQ</span>}
                  {s.dependsOn && (
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--color-status-orange)' }}>
                      ← {s.dependsOn}
                    </span>
                  )}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.title}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost btn-icon"
                    style={{ width: 20, height: 20 }}
                    onClick={() =>
                      setSubtasks((prev) =>
                        prev
                          .filter((x) => x.id !== s.id)
                          .map((x) => (x.dependsOn === s.id ? { ...x, dependsOn: '' } : x)),
                      )
                    }
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  value={stTitle}
                  onChange={(e) => setStTitle(e.target.value)}
                  placeholder="Step title…"
                  style={{ flex: 1, minWidth: 160, fontSize: 11 }}
                />
                {subtasks.length > 0 && (
                  <select
                    className="input"
                    value={stDep}
                    onChange={(e) => setStDep(e.target.value)}
                    style={{ width: 96, fontSize: 10 }}
                  >
                    <option value="">No dep</option>
                    {subtasks.map((s) => (
                      <option key={s.id} value={s.id}>
                        after {s.id}
                      </option>
                    ))}
                  </select>
                )}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, cursor: 'pointer' }}>
                  <input type="checkbox" checked={stRequired} onChange={(e) => setStRequired(e.target.checked)} style={{ accentColor: 'var(--color-accent)' }} />
                  Req
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: 'var(--color-status-yellow)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={stKey} onChange={(e) => setStKey(e.target.checked)} style={{ accentColor: 'var(--color-accent)' }} />
                  Key
                </label>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={!stTitle.trim()}
                  style={{ gap: 3, fontSize: 10 }}
                  onClick={() => {
                    const used = new Set(subtasks.map((x) => x.id));
                    let n = 1;
                    while (used.has(`st_${n}`)) n++;
                    setSubtasks((prev) => [
                      ...prev,
                      { id: `st_${n}`, title: stTitle.trim(), dependsOn: stDep, required: stRequired, key: stKey },
                    ]);
                    setStTitle('');
                    setStDep('');
                    setStRequired(true);
                    setStKey(false);
                  }}
                >
                  <Plus size={11} /> Add
                </button>
              </div>
            </div>
          </div>

          {existingTasks.length > 0 && (
            <div>
              <label style={labelStyle}>Depends On (blocking upstream tasks)</label>
              <div
                className="scrollbar-thin"
                style={{
                  maxHeight: 130,
                  overflowY: 'auto',
                  padding: 8,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-root)',
                  border: '1px solid var(--color-border-default)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {existingTasks
                  .filter((t) => !t.removed)
                  .map((t) => (
                    <label
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 11,
                        cursor: 'pointer',
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={dependsOn.includes(t.id)}
                        onChange={() => toggleDep(t.id)}
                        style={{ accentColor: 'var(--color-accent)' }}
                      />
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-tertiary)' }}>
                        {t.id}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {t.title}
                      </span>
                      <span style={{ marginLeft: 'auto', color: 'var(--color-text-tertiary)', fontSize: 10 }}>
                        {t.status}
                      </span>
                    </label>
                  ))}
              </div>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
              paddingTop: 12,
              borderTop: '1px solid var(--color-border-default)',
            }}
          >
            <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
              {saving ? 'Saving…' : initialValues?.claim ? 'Adopt Task' : 'Create Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const labelStyle: CSSProperties = {
  display: 'block',
  marginBottom: 4,
  fontSize: 11,
  color: 'var(--color-text-secondary)',
};
