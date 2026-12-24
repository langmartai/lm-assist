import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiTaskGraph,
  computeTaskReadiness,
  detectDependencyCycle,
  type GeminiTaskDoc,
} from '../../gemini-tasks/model';

function makeDoc(id: string, overrides: Partial<GeminiTaskDoc> = {}): GeminiTaskDoc {
  return {
    name: id,
    rev: 1,
    history: [],
    createdBy: { kind: 'user', channel: 'api', at: 1 },
    lastUpdatedBy: { kind: 'user', channel: 'api', at: 1 },
    createdAt: 1,
    updatedAt: 1,
    title: `Task ${id}`,
    prompt: 'do work',
    description: '',
    status: 'pending',
    priority: 'med',
    tags: [],
    project: '',
    repo: '',
    branch: '',
    targetNode: '',
    targetRuntime: 'any',
    preferredAccount: '',
    geminiMode: 'task',
    model: '',
    thinkingLevel: '',
    connectorMention: 'Lm Assist',
    backlogId: '',
    parallelGroup: '',
    exclusiveKey: '',
    dependencies: [],
    subtasks: [],
    assignment: null,
    phase: '',
    progressPct: null,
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
    updates: [],
    removed: false,
    ...overrides,
  };
}

test('dependency DAG resolves ready vs blocked, any-report, exclusive conflicts, and cycles', () => {
  const a = makeDoc('gt_aaa1', { status: 'running', exclusiveKey: 'branch-main' });
  const b = makeDoc('gt_bbb2', {
    status: 'pending',
    dependencies: [{ taskId: 'gt_aaa1', kind: 'depends-on', requiredStatus: 'completed' }],
  });
  const c = makeDoc('gt_ccc3', {
    status: 'pending',
    dependencies: [{ taskId: 'gt_aaa1', kind: 'depends-on', requiredStatus: 'any-report' }],
  });
  const d = makeDoc('gt_ddd4', { status: 'pending', exclusiveKey: 'branch-main' });
  const e = makeDoc('gt_eee5', {
    status: 'pending',
    dependencies: [{ taskId: 'gt_aaa1', kind: 'soft-depends-on' }],
  });

  // No summary yet on A -> both B and C blocked
  assert.equal(computeTaskReadiness(b, [a, b, c, d, e]).ready, false);
  assert.equal(computeTaskReadiness(c, [a, b, c, d, e]).ready, false);
  // D blocked by exclusiveKey conflict with running A
  assert.equal(computeTaskReadiness(d, [a, b, c, d, e]).ready, false);
  assert.equal(computeTaskReadiness(d, [a, b, c, d, e]).exclusiveConflict?.taskId, 'gt_aaa1');
  // E is soft-depends-on -> stays ready
  assert.equal(computeTaskReadiness(e, [a, b, c, d, e]).ready, true);

  // Add a self-report summary to A -> C unblocks, B stays blocked
  const aReported = makeDoc('gt_aaa1', { status: 'running', summary: 'API contract ready', exclusiveKey: 'branch-main' });
  assert.equal(computeTaskReadiness(b, [aReported, b, c]).ready, false);
  assert.equal(computeTaskReadiness(c, [aReported, b, c]).ready, true);

  // Cycle detection: B -> A when B depends on A
  const cycle = detectDependencyCycle([a, b], 'gt_aaa1', [{ taskId: 'gt_bbb2', kind: 'depends-on' }]);
  assert.ok(cycle && cycle.includes('gt_aaa1') && cycle.includes('gt_bbb2'));

  // Self-edge cycle
  const self = detectDependencyCycle([a], 'gt_aaa1', [{ taskId: 'gt_aaa1', kind: 'depends-on' }]);
  assert.deepEqual(self, ['gt_aaa1', 'gt_aaa1']);

  const graph = buildGeminiTaskGraph([aReported, b, c]);
  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.edges.length, 2);
});
