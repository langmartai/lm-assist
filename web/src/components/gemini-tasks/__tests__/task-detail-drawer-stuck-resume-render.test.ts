import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskDetailDrawer } from '../TaskDetailDrawer';

vi.mock('@/hooks/useGeminiTasks', () => ({
  useGeminiTaskDetail: () => ({
    loading: false,
    error: null,
    item: {
      id: 'gt_stk1',
      rev: 3,
      title: 'Fix reconnect backoff',
      prompt: 'Implement backoff and run tests.',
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
      parallelGroup: '',
      exclusiveKey: '',
      assignment: {
        runtime: 'gemini-task',
        account: 'gemini-acct-1',
        conversationId: 'c_stk1',
        claimedAt: Date.now(),
        dispatchedBy: 'scheduler',
        resumeCount: 2,
        lastResumeReason: 'connector_disconnected',
        lastResumeStrategy: 'same_conversation_with_tag',
      },
      phase: 'testing',
      progressPct: 40,
      summary: 'Interrupted during restart.',
      handoff: '',
      artifacts: [],
      commits: [],
      filesChanged: [],
      blockers: [],
      nextSteps: [],
      lastSelfReportAt: null,
      lastSummaryAt: Date.now(),
      lastSummarySource: 'scheduler-summary',
      progressState: 'stuck',
      stuckReason: 'connector_disconnected',
      stuckDetail: 'Connector dropped during lm-assist restart',
      resumable: true,
      suggestedResumeStrategy: 'same_conversation_with_tag',
      suggestedResumePrompt: 'Re-check git status and finish tests.',
      stuckDetectedAt: Date.now(),
      updatesCount: 1,
      updates: [
        {
          at: Date.now(),
          source: 'scheduler-resume',
          by: 'gemini-task-scheduler',
          status: 'running',
          note: 'Resumed in conversation c_stk1',
        },
      ],
      dependencies: [],
      dependents: [],
      blockedBy: [],
      exclusiveConflict: null,
      subtasks: [],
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
    resume: async () => ({ item: { id: 'gt_stk1' }, outcome: { result: 'ok' } }),
    runScheduler: async () => ({ outcome: { result: 'ok' } }),
    updateSchedulerJob: async () => ({}),
  }),
}));

describe('TaskDetailDrawer stuck diagnosis and resume panel', () => {
  it('renders Health & Resume panel, stuck reason label, detail, resume count, Resume Now, Check & Resume, and scheduler-resume timeline badge', () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailDrawer, {
        taskId: 'gt_stk1',
        allTasks: [],
        onClose: () => {},
        onChanged: () => {},
        onSelectTask: () => {},
      }),
    );
    expect(html).toContain('Health &amp; Resume');
    expect(html).toContain('Connector disconnected');
    expect(html).toContain('Connector dropped during lm-assist restart');
    expect(html).toContain('2 attempts');
    expect(html).toContain('Resume Now');
    expect(html).toContain('Check &amp; Resume');
    expect(html).toContain('scheduler-resume');
    expect(html).toContain('badge-cyan');
  });
});
