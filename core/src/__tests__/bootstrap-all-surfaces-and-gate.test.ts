/**
 * All-surface bootstrap awareness & universal BOOTSTRAP_REQUIRED gate coverage.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { playbookTopicForTool } from '../mcp-server/tool-topics';
import {
  GUIDES_TEST_EXPORT,
  bootstrapEntries,
  paginateEntries,
  buildBootstrapPage,
  BOOTSTRAP_WRAP_RESERVE,
} from '../mcp-server/tools/guide';
import {
  evaluateBootstrapGate,
  recordBootstrapped,
  gateCandidatesFor,
  buildBootstrapRefusal,
  SESSION_STATUS_HANDLERS,
  resolveRecencyCandidates,
  __registryLookupForTest,
  __resetBootstrapRegistryForTest,
  __resetRecencyCacheForTest,
  type CallerCandidates,
} from '../mcp-server/mcp-session-resolver';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { __resetPersistForTest } from '../mcp-server/bootstrap-persist';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';
import { maxResultBytes } from '../mcp-server/result-cap';

const GEMINI = resolveEffectiveProfile('gemini');
const ADMIN = resolveEffectiveProfile('admin');

beforeEach(() => {
  process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bsurf-'));
  _resetProfileCacheForTests();
  __resetPersistForTest();
  __resetBootstrapRegistryForTest();
});

test('all built-in Antigravity, Gemini Web, Workspace, Backlog, Desktop, Elevated, Container, and Node tools are playbook-governed', () => {
  const expected: Array<[string, string]> = [
    ['antigravity_list_sessions', 'antigravity'],
    ['antigravity_get_session', 'antigravity'],
    ['antigravity_search_sessions', 'antigravity'],
    ['antigravity_web_query', 'antigravity'],
    ['antigravity_web_mutate', 'antigravity'],
    ['gemini_web_query', 'gemini-web'],
    ['gemini_web_mutate', 'gemini-web'],
    ['colab_web_query', 'colab'],
    ['colab_web_mutate', 'colab'],
    ['shell_exec', 'host-execution'],
    ['fs_write', 'host-execution'],
    ['fs_edit', 'host-execution'],
    ['fs_grep', 'host-execution'],
    ['git_query', 'host-execution'],
    ['git_mutate', 'host-execution'],
    ['http_probe', 'host-execution'],
    ['web_check', 'host-execution'],
    ['backlog_list', 'backlog'],
    ['backlog_create', 'backlog'],
    ['desktop_screenshot', 'desktop'],
    ['desktop_click_text', 'desktop'],
    ['elevated_exec', 'elevated'],
    ['container_status', 'container'],
    ['node_status', 'nodes'],
    ['node_lifecycle', 'nodes'],
    ['component_list', 'nodes'],
  ];
  for (const [tool, topic] of expected) {
    assert.equal(playbookTopicForTool(tool), topic, `${tool} -> ${topic}`);
    assert.ok(GUIDES_TEST_EXPORT[topic], `GUIDES["${topic}"] must exist`);
  }
});

test('gemini profile gate is isolated from Claude bootstrap and always instructs bootstrap() first', () => {
  // Claude session already bootstrapped under admin (bare key)
  const reg: Record<string, { bootstrappedAt?: number; gateRefusedAt?: number }> = {
    'claude-conv-1': { bootstrappedAt: Date.now() },
  };
  const lookup = (id: string) => reg[id];

  // Caller has Claude candidate AND Antigravity candidate
  const c: CallerCandidates = {
    claudeAi: { id: 'claude-conv-1' },
    antigravity: { id: 'ag:sess-1' },
    resolvedAt: Date.now(),
  };

  // Under gemini profile, Claude's bootstrap does NOT satisfy the gate -> first-offence
  const v = evaluateBootstrapGate('antigravity_list_sessions', playbookTopicForTool('antigravity_list_sessions'), c, lookup, GEMINI);
  assert.equal(v.block, true);
  assert.equal(v.reason, 'first-offence');
  assert.equal(v.topic, 'antigravity');

  // Even when no local Antigravity or Gemini Web candidate is present, gemini profile still gates via synthetic fallback
  const emptyCaller: CallerCandidates = { resolvedAt: Date.now() };
  assert.equal(gateCandidatesFor(emptyCaller, GEMINI)[0].id, 'gemini-surface');
  const vEmpty = evaluateBootstrapGate('shell_exec', playbookTopicForTool('shell_exec'), emptyCaller, lookup, GEMINI);
  assert.equal(vEmpty.block, true);
  assert.equal(vEmpty.reason, 'first-offence');

  // Recording bootstrap under gemini unlocks gemini calls without claiming admin
  recordBootstrapped(c, GEMINI);
  assert.ok(__registryLookupForTest('ag:sess-1#gemini')?.bootstrappedAt);
  assert.equal(__registryLookupForTest('claude-conv-1'), undefined);
  const after = evaluateBootstrapGate('antigravity_list_sessions', 'antigravity', c, __registryLookupForTest, GEMINI);
  assert.equal(after.block, false);
  assert.equal(after.reason, 'bootstrapped');
});

test('non-gemini profile falls back to Antigravity/Gemini Web candidates when no Claude candidate exists', () => {
  const c: CallerCandidates = {
    geminiWeb: { id: 'gw:acct1:c_999' },
    resolvedAt: Date.now(),
  };
  const v = evaluateBootstrapGate('list_nodes', playbookTopicForTool('list_nodes'), c, () => undefined, ADMIN);
  assert.equal(v.block, true);
  assert.equal(v.reason, 'first-offence');

  const refusal = buildBootstrapRefusal('list_nodes', v.topic);
  assert.equal(refusal.isError, true);
  const text = String((refusal.content[0] as { text: string }).text);
  assert.match(text, /BOOTSTRAP_REQUIRED/);
  assert.match(text, /bootstrap\(\)/);
});

test('buildBootstrapPage includes optional cross-surface overview on page 1', () => {
  const entries = bootstrapEntries(null);
  const pages = paginateEntries(entries, maxResultBytes() - BOOTSTRAP_WRAP_RESERVE);
  const surfaces = '\n\n## Active surfaces overview\n- Cached Gemini chat: "Deploy Plan"';
  const p1 = buildBootstrapPage(1, { entries, pages, lookup: null, identity: 'ID', auth: '\nAUTH', cluster: '\nCL', surfaces });
  assert.match(p1, /Active surfaces overview/);
  assert.match(p1, /Deploy Plan/);
});

test('session_status surfaces Antigravity & Gemini Web candidates and excludes Claude surfaces under gemini profile', async () => {
  __resetRecencyCacheForTest();
  await resolveRecencyCandidates({
    conversations: async () => ({ status: 200, statusText: 'OK', headers: {}, body: { data: [] } }),
    sessions: () => [],
    antigravity: () => ({ id: 'ag:sess-42', label: 'AG Task', updatedAt: '2026-12-23T00:00:00Z' }),
    geminiWeb: () => ({ id: 'gw:acct1:c_77', label: 'Gemini Chat', updatedAt: '2026-12-23T01:00:00Z' }),
  });

  const res = await runWithMcpContext(
    { principal: { type: 'local' }, profile: GEMINI },
    () => SESSION_STATUS_HANDLERS.session_status({}),
  );
  const text = String((res.content[0] as { text: string }).text);
  const body = JSON.parse(text.slice(text.indexOf('\n\n') + 2));
  assert.equal(body.claudeAiConversation, undefined);
  assert.equal(body.claudeCodeSession, undefined);
  assert.equal(body.antigravitySession.id, 'ag:sess-42');
  assert.equal(body.geminiWebConversation.id, 'gw:acct1:c_77');
  assert.equal(body.bootstrapped, false);

  recordBootstrapped({ antigravity: { id: 'ag:sess-42' }, resolvedAt: Date.now() }, GEMINI);
  const resAfter = await runWithMcpContext(
    { principal: { type: 'local' }, profile: GEMINI },
    () => SESSION_STATUS_HANDLERS.session_status({}),
  );
  const textAfter = String((resAfter.content[0] as { text: string }).text);
  const bodyAfter = JSON.parse(textAfter.slice(textAfter.indexOf('\n\n') + 2));
  assert.equal(bodyAfter.bootstrapped, true);
  assert.equal(bodyAfter.antigravitySession.bootstrapped, true);
});
