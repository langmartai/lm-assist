'use client';
import { useCallback, useEffect, useState } from 'react';
import { useAppMode } from '@/contexts/AppModeContext';
import type {
  AccountCandidateView,
  ActiveSessionRow,
  GeminiTaskCounts,
  GeminiTaskFull,
  GeminiTaskGraphEdge,
  GeminiTaskGraphNode,
  GeminiTaskListRow,
  SchedulerJobView,
} from '@/lib/gemini-tasks-types';

export interface TasksListData {
  items: GeminiTaskListRow[];
  counts: GeminiTaskCounts;
}

export interface CapacityData {
  gemini: AccountCandidateView[];
  antigravityWeb: AccountCandidateView[];
  totals: {
    geminiAccounts: number;
    geminiEligible: number;
    antigravityAccounts: number;
    antigravityEligible: number;
    activeTasks: number;
    readyPendingTasks: number;
  };
}

export function useGeminiTasksOverview(includeRemoved = false) {
  const { apiClient, proxy } = useAppMode();
  const [tasks, setTasks] = useState<TasksListData | null>(null);
  const [graph, setGraph] = useState<{ nodes: GeminiTaskGraphNode[]; edges: GeminiTaskGraphEdge[] } | null>(null);
  const [capacity, setCapacity] = useState<CapacityData | null>(null);
  const [sessions, setSessions] = useState<ActiveSessionRow[]>([]);
  const [schedulerJob, setSchedulerJob] = useState<SchedulerJobView | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (opts?: { refreshUsage?: boolean }) => {
    const isUsageRefresh = Boolean(opts?.refreshUsage);
    setLoading(true);
    if (isUsageRefresh) setRefreshingUsage(true);
    setError(null);
    const machineId = proxy.machineId || undefined;
    const qs = includeRemoved ? '?includeRemoved=true' : '';
    const capPath = isUsageRefresh ? '/gemini-tasks/capacity?refresh=1' : '/gemini-tasks/capacity';
    try {
      const [listRes, graphRes, capRes, sessRes, schedRes] = await Promise.allSettled([
        apiClient.fetchPath<TasksListData>(`/gemini-tasks${qs}`, { machineId }),
        apiClient.fetchPath<{ nodes: GeminiTaskGraphNode[]; edges: GeminiTaskGraphEdge[] }>(`/gemini-tasks/graph${qs}`, { machineId }),
        apiClient.fetchPath<CapacityData>(capPath, { machineId }),
        apiClient.fetchPath<{ sessions: ActiveSessionRow[] }>('/gemini-tasks/active-sessions', { machineId }),
        apiClient.fetchPath<{ job: SchedulerJobView }>('/gemini-tasks/scheduler/status', { machineId }),
      ]);
      if (listRes.status === 'fulfilled' && listRes.value) setTasks(listRes.value);
      if (listRes.status === 'rejected') setError((listRes.reason as Error)?.message || 'Failed loading tasks');
      if (graphRes.status === 'fulfilled' && graphRes.value) setGraph(graphRes.value);
      if (capRes.status === 'fulfilled' && capRes.value) setCapacity(capRes.value);
      if (sessRes.status === 'fulfilled' && sessRes.value) setSessions(sessRes.value.sessions || []);
      if (schedRes.status === 'fulfilled' && schedRes.value?.job) setSchedulerJob(schedRes.value.job);
    } finally {
      setLoading(false);
      if (isUsageRefresh) setRefreshingUsage(false);
    }
  }, [apiClient, proxy.machineId, includeRemoved]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { tasks, graph, capacity, sessions, schedulerJob, loading, refreshingUsage, error, refresh };
}

export function useGeminiTaskDetail(id: string | null, refreshKey = 0) {
  const { apiClient, proxy } = useAppMode();
  const [item, setItem] = useState<GeminiTaskFull | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) {
      setItem(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiClient
      .fetchPath<{ item: GeminiTaskFull }>(`/gemini-tasks/${encodeURIComponent(id)}`, {
        machineId: proxy.machineId || undefined,
      })
      .then((res) => {
        if (!cancelled) setItem(res?.item ?? null);
      })
      .catch((e) => {
        if (!cancelled) {
          setItem(null);
          setError((e as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, apiClient, proxy.machineId, refreshKey]);

  return { item, loading, error };
}

export function useGeminiTaskActions() {
  const { apiClient, proxy } = useAppMode();
  const machineId = proxy.machineId || undefined;

  const post = useCallback(
    <T = Record<string, unknown>>(path: string, body: Record<string, unknown>) =>
      apiClient.fetchPath<T>(path, { method: 'POST', body, machineId }),
    [apiClient, machineId],
  );

  const put = useCallback(
    <T = Record<string, unknown>>(path: string, body: Record<string, unknown>) =>
      apiClient.fetchPath<T>(path, { method: 'PUT', body, machineId }),
    [apiClient, machineId],
  );

  return {
    create: (body: Record<string, unknown>) => post<{ item: GeminiTaskFull; ownerToken?: string }>('/gemini-tasks', body),
    rawUpdate: (id: string, body: Record<string, unknown>) =>
      post<{ item: GeminiTaskFull }>(`/gemini-tasks/${encodeURIComponent(id)}/raw`, body),
    link: (id: string, body: { taskId: string; kind: string; requiredStatus?: string; note?: string }) =>
      post<{ item: GeminiTaskFull }>(`/gemini-tasks/${encodeURIComponent(id)}/link`, body),
    unlink: (id: string, taskId: string) =>
      post<{ item: GeminiTaskFull }>(`/gemini-tasks/${encodeURIComponent(id)}/unlink`, { taskId }),
    remove: (id: string, restore = false) =>
      post<{ item: GeminiTaskFull }>(`/gemini-tasks/${encodeURIComponent(id)}/remove`, { restore }),
    resume: (
      id: string,
      body: {
        dryRun?: boolean;
        force?: boolean;
        checkFirst?: boolean;
        strategy?: string;
        message?: string;
        account?: string;
        attachConnector?: boolean;
      } = {},
    ) => post<{ item: GeminiTaskFull; outcome?: { result?: string } }>(`/gemini-tasks/${encodeURIComponent(id)}/resume`, body),
    runScheduler: (body: { mode?: 'all' | 'reconcile' | 'dispatch' | 'summarize' | 'resume'; dryRun?: boolean; taskId?: string; forceSummarize?: boolean; forceResume?: boolean }) =>
      post('/gemini-tasks/scheduler/run', body),
    updateSchedulerJob: (body: { enabled?: boolean; intervalMinutes?: number; config?: Record<string, unknown> }) =>
      put('/scheduler/jobs/gemini-task-scheduler', body),
  };
}
