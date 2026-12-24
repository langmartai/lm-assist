import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GeminiTasksPage } from '../GeminiTasksPage';

vi.mock('@/hooks/useDeviceInfo', () => ({
  useDeviceInfo: () => ({ viewMode: 'desktop' }),
}));

vi.mock('@/hooks/useGeminiTasks', () => ({
  useGeminiTasksOverview: () => ({
    tasks: {
      items: [
        {
          id: 'gt_aaa1',
          rev: 1,
          title: 'Active Gemini task',
          status: 'running',
          priority: 'high',
          ready: false,
          project: 'lm-assist',
          repo: 'langmartai/lm-assist',
          branch: 'main',
          targetNode: '',
          targetRuntime: 'gemini-task',
          preferredAccount: '',
          geminiMode: 'task',
          connectorMention: 'Lm Assist',
          backlogId: '',
          parallelGroup: 'p1',
          exclusiveKey: '',
          tags: [],
          assignment: { runtime: 'gemini-task', account: 'alice', claimedAt: Date.now(), dispatchedBy: 'scheduler' },
          phase: 'coding',
          progressPct: 40,
          summaryExcerpt: 'Editing routes',
          hasHandoff: false,
          blockedByCount: 0,
          blockedByIds: [],
          exclusiveConflict: null,
          dependenciesCount: 0,
          dependentsCount: 1,
          subtasksCount: 3,
          subtasksCompleted: 1,
          requiredSubtasksRemaining: 2,
          keySubtasks: [
            { id: 'st_2', title: 'Verify OAuth retry unit tests', status: 'in_progress', required: true, ready: true },
          ],
          lastSelfReportAt: Date.now(),
          lastSummaryAt: Date.now(),
          lastSummarySource: 'self-report',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          removed: false,
        },
      ],
      counts: { shown: 1, total: 1, removed: 0, pending: 0, ready: 0, blocked: 0, running: 1, waiting: 0, completed: 0, failed: 0 },
    },
    graph: { nodes: [], edges: [] },
    capacity: {
      gemini: [
        {
          runtime: 'gemini',
          profile: 'alice',
          email: null,
          label: null,
          node: 'win1',
          hostname: 'win1',
          port: 9225,
          isDefault: true,
          enabled: true,
          loggedIn: true,
          activeTaskCount: 1,
          activeTaskIds: ['gt_aaa1'],
          headroomPct: 72,
          usageKnown: true,
          eligible: false,
          reasons: ['at-concurrency-limit (1/1)'],
          usage: { subscriptionTier: null, fiveHourlyUsedPct: 28, weeklyUsedPct: 12, dailyUsedPct: null, lastUpdated: null },
        },
      ],
      antigravityWeb: [],
      totals: { geminiAccounts: 1, geminiEligible: 0, antigravityAccounts: 0, antigravityEligible: 0, activeTasks: 1, readyPendingTasks: 0 },
    },
    sessions: [],
    schedulerJob: { id: 'gemini-task-scheduler', enabled: false, intervalMinutes: 3, config: { dryRun: true }, lastRunAt: null, lastResult: null, lastStatus: null },
    loading: false,
    refreshingUsage: false,
    error: null,
    refresh: async () => {},
  }),
  useGeminiTaskDetail: () => ({ item: null, loading: false, error: null }),
  useGeminiTaskActions: () => ({
    create: async () => ({ item: { id: 'gt_new' } }),
    rawUpdate: async () => ({}),
    link: async () => ({}),
    unlink: async () => ({}),
    remove: async () => ({}),
    resume: async () => ({ item: { id: 'gt_aaa1' }, outcome: { result: 'ok' } }),
    runScheduler: async () => ({ outcome: { result: 'ok' } }),
    updateSchedulerJob: async () => ({}),
  }),
}));

describe('GeminiTasksPage render', () => {
  it('renders Claude-style tasks-layout, filter panel, kanban-board, controls, account chip, and active card', () => {
    const html = renderToStaticMarkup(createElement(GeminiTasksPage));
    expect(html).toContain('tasks-layout');
    expect(html).toContain('tasks-filter-panel');
    expect(html).toContain('kanban-board');
    expect(html).toContain('Ready Pending');
    expect(html).toContain('Blocked');
    expect(html).toContain('Active');
    expect(html).toContain('Completed / Ended');
    expect(html).toContain('Scheduler: OFF');
    expect(html).toContain('Dry-Run (click to Arm Live)');
    expect(html).toContain('Reconcile');
    expect(html).toContain('Resume Stuck');
    expect(html).toContain('alice');
    expect(html).toContain('5h 72%');
    expect(html).toContain('wk 88%');
    expect(html).toContain('Refresh Usage');
    expect(html).toContain('1 total tasks');
    expect(html).toContain('1/3');
    expect(html).toContain('Verify OAuth retry unit tests');
    expect(html).toContain('Active Gemini task');
  });
});
