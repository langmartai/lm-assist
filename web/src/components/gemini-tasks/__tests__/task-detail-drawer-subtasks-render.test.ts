import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskDetailDrawer } from '../TaskDetailDrawer';

vi.mock('@/hooks/useGeminiTasks', () => ({
  useGeminiTaskDetail: () => ({
    loading: false,
    error: null,
    item: {
      id: 'gt_sub1',
      rev: 2,
      title: 'Wire retry backoff',
      prompt: 'Integrate retry backoff and verify storm recovery.',
      description: '',
      status: 'running',
      priority: 'high',
      ready: false,
      tags: [],
      project: 'lm-assist',
      repo: 'langmartai/lm-assist',
      branch: 'main',
      targetNode: '',
      targetRuntime: 'gemini-task',
      preferredAccount: '',
      geminiMode: 'task',
      model: '',
      thinkingLevel: '',
      connectorMention: 'Lm Assist',
      backlogId: '',
      parallelGroup: 'auth-v2',
      exclusiveKey: '',
      assignment: null,
      phase: 'testing',
      progressPct: 50,
      summary: '',
      handoff: '',
      artifacts: [],
      commits: [],
      filesChanged: [],
      blockers: [],
      nextSteps: [],
      lastSelfReportAt: null,
      lastSummaryAt: null,
      lastSummarySource: 'none',
      updatesCount: 0,
      updates: [],
      dependencies: [],
      dependents: [],
      blockedBy: [],
      exclusiveConflict: null,
      subtasks: [
        {
          id: 'st_1',
          title: 'Add backoff helper',
          status: 'completed',
          dependsOn: [],
          required: true,
          key: true,
          origin: 'author',
          evidence: 'Exported retryWithBackoff',
          unmetDeps: [],
          ready: false,
          effectiveBlocked: false,
        },
        {
          id: 'st_2',
          title: 'Pass storm recovery tests',
          acceptance: '50/50 disconnect cycles green',
          status: 'in_progress',
          dependsOn: ['st_1'],
          required: true,
          key: true,
          origin: 'ai-decomposed',
          unmetDeps: [],
          ready: false,
          effectiveBlocked: false,
        },
      ],
      subtaskSummary: {
        total: 2,
        completed: 1,
        inProgress: 1,
        pendingReady: 0,
        blocked: 0,
        failed: 0,
        skipped: 0,
        requiredTotal: 2,
        requiredRemaining: 1,
        keyTotal: 2,
        keyRemaining: 1,
        percentComplete: 50,
        incompleteRequired: [{ id: 'st_2', title: 'Pass storm recovery tests', status: 'in_progress', key: true }],
        nextReadyIds: [],
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      removed: false,
    },
  }),
  useGeminiTaskActions: () => ({
    create: async () => ({ item: { id: 'gt_new' } }),
    rawUpdate: async () => ({}),
    link: async () => ({}),
    unlink: async () => ({}),
    remove: async () => ({}),
    runScheduler: async () => ({ outcome: { result: 'ok' } }),
    updateSchedulerJob: async () => ({}),
  }),
}));

describe('TaskDetailDrawer subtasks render', () => {
  it('renders sub-task IDs, KEY/REQ/AI badges, dependency pill, acceptance, and evidence above navbar z-index', () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailDrawer, {
        taskId: 'gt_sub1',
        allTasks: [],
        onClose: () => {},
        onChanged: () => {},
        onSelectTask: () => {},
      }),
    );
    expect(html).toContain('z-index:1000');
    expect(html).toContain('Sub-Tasks (1/2)');
    expect(html).toContain('1 required left');
    expect(html).toContain('AI-decomposed');
    expect(html).toContain('st_1');
    expect(html).toContain('st_2');
    expect(html).toContain('KEY');
    expect(html).toContain('REQ');
    expect(html).toContain('← st_1');
    expect(html).toContain('50/50 disconnect cycles green');
    expect(html).toContain('Exported retryWithBackoff');
  });
});
