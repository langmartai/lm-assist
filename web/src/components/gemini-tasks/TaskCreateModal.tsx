'use client';
import { useState } from 'react';
import { X } from 'lucide-react';
import { useGeminiTaskActions } from '@/hooks/useGeminiTasks';
import type { GeminiTaskListRow, GeminiTaskPriority, GeminiTaskTargetRuntime } from '@/lib/gemini-tasks-types';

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-950 p-5 text-neutral-100 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-neutral-800 pb-3">
          <h2 className="text-sm font-semibold">
            {initialValues?.claim ? 'Adopt Live Session as Active Task' : 'New Execution Task'}
          </h2>
          <button onClick={onClose} className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          {error && (
            <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-300">{error}</div>
          )}

          <div>
            <label className="mb-1 block text-neutral-400">Title *</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Implement OAuth token refresh retry"
              className="w-full rounded border border-neutral-700 bg-neutral-900 px-3 py-2 text-neutral-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-neutral-400">Implementation Prompt *</label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={5}
              placeholder="Exact prompt to send to the next available Gemini Task or Antigravity session..."
              className="w-full rounded border border-neutral-700 bg-neutral-900 px-3 py-2 font-mono text-xs text-neutral-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-neutral-400">Short Context / Notes (optional)</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional context separate from the prompt"
              className="w-full rounded border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-neutral-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-neutral-400">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as GeminiTaskPriority)}
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              >
                <option value="critical">critical</option>
                <option value="high">high</option>
                <option value="med">med</option>
                <option value="low">low</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Target Runtime</label>
              <select
                value={targetRuntime}
                onChange={(e) => setTargetRuntime(e.target.value as GeminiTaskTargetRuntime)}
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              >
                <option value="any">any</option>
                <option value="gemini-task">gemini-task</option>
                <option value="gemini-chat">gemini-chat</option>
                <option value="antigravity-local">antigravity-local</option>
                <option value="antigravity-web">antigravity-web</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Gemini Mode</label>
              <select
                value={geminiMode}
                onChange={(e) => setGeminiMode(e.target.value as 'task' | 'chat')}
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              >
                <option value="task">task</option>
                <option value="chat">chat</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">@Connector</label>
              <input
                value={connectorMention}
                onChange={(e) => setConnectorMention(e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-neutral-400">Preferred Account</label>
              <input
                value={preferredAccount}
                onChange={(e) => setPreferredAccount(e.target.value)}
                placeholder="auto (highest quota)"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Repo / Owner</label>
              <input
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="org/repo"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Branch</label>
              <input
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-neutral-400">Project</label>
              <input
                value={project}
                onChange={(e) => setProject(e.target.value)}
                placeholder="lm-assist"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Parallel Group</label>
              <input
                value={parallelGroup}
                onChange={(e) => setParallelGroup(e.target.value)}
                placeholder="e.g. phase-2"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
            <div>
              <label className="mb-1 block text-neutral-400">Exclusive Key</label>
              <input
                value={exclusiveKey}
                onChange={(e) => setExclusiveKey(e.target.value)}
                placeholder="e.g. deploy-prod"
                className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-neutral-400">Origin Backlog ID (optional)</label>
            <input
              value={backlogId}
              onChange={(e) => setBacklogId(e.target.value)}
              placeholder="bl_..."
              className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5"
            />
          </div>

          {existingTasks.length > 0 && (
            <div>
              <label className="mb-1 block text-neutral-400">Depends On (blocking upstream tasks)</label>
              <div className="max-h-32 space-y-1 overflow-y-auto rounded border border-neutral-800 bg-neutral-900/50 p-2">
                {existingTasks
                  .filter((t) => !t.removed)
                  .map((t) => (
                    <label key={t.id} className="flex cursor-pointer items-center gap-2 text-[11px]">
                      <input
                        type="checkbox"
                        checked={dependsOn.includes(t.id)}
                        onChange={() => toggleDep(t.id)}
                      />
                      <span className="font-mono text-neutral-500">{t.id}</span>
                      <span className="truncate text-neutral-200">{t.title}</span>
                      <span className="ml-auto text-neutral-500">{t.status}</span>
                    </label>
                  ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-neutral-800 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-neutral-700 px-3 py-1.5 text-neutral-300 hover:bg-neutral-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded bg-blue-600 px-4 py-1.5 font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initialValues?.claim ? 'Adopt Task' : 'Create Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
