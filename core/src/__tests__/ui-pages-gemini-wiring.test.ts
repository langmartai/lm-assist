import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../mcp-server/configure';
import { categoryOf, toolsInCategory } from '../mcp-server/registry/categories';
import { PROFILE_DEFINITIONS, resolveProfileTools } from '../mcp-server/registry/profiles';
import { NOT_MEASURED } from '../mcp-server/tool-output-budget';
import { TOPIC_TOOLS } from '../mcp-server/tool-topics';
import { buildGeminiGuideResponse } from '../mcp-server/tools/gemini-guide';

test('ui_multi_time_url, ui_entry_links, ui_entry_link_revoke, ui_one_time_url, ui_local_url + full ui category are wired into catalog, scopes, budget, topics, and gemini profile', () => {
  const allNames = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  const expectedUiTools = [
    'ui_pages', 'ui_pages_control', 'ui_enable', 'ui_register', 'ui_list',
    'ui_grants', 'ui_grant_release', 'ui_unregister', 'ui_screenshot',
    'ui_multi_time_url', 'ui_entry_links', 'ui_entry_link_revoke',
    'ui_one_time_url', 'ui_local_url',
  ];

  for (const name of expectedUiTools) {
    assert.ok(allNames.includes(name), `${name} must be in LM_ASSIST_TOOL_DEFS`);
    assert.equal(categoryOf(name), 'ui', `${name} must belong to "ui" category`);
    assert.ok(name in TOOL_SCOPES, `${name} must have an explicit TOOL_SCOPES entry`);
    assert.ok(TOPIC_TOOLS['ui-pages'].includes(name), `${name} must be in TOPIC_TOOLS["ui-pages"]`);
    // Every ui_* tool resolves via Gemini guide() to the ui-access playbook
    const resolved = buildGeminiGuideResponse(name);
    assert.match(resolved, /Universal UI MCP Tools/, `guide("${name}") must resolve to ui-access playbook`);
  }

  assert.equal(TOOL_SCOPES.ui_multi_time_url, 'write');
  assert.equal(TOOL_SCOPES.ui_entry_links, 'read');
  assert.equal(TOOL_SCOPES.ui_entry_link_revoke, 'write');
  assert.equal(TOOL_SCOPES.ui_one_time_url, 'write');
  assert.equal(TOOL_SCOPES.ui_local_url, 'write');
  assert.ok('ui_multi_time_url' in NOT_MEASURED, 'ui_multi_time_url must be classified in NOT_MEASURED');
  assert.ok('ui_entry_links' in NOT_MEASURED, 'ui_entry_links must be classified in NOT_MEASURED');
  assert.ok('ui_entry_link_revoke' in NOT_MEASURED, 'ui_entry_link_revoke must be classified in NOT_MEASURED');
  assert.ok('ui_one_time_url' in NOT_MEASURED, 'ui_one_time_url must be classified in NOT_MEASURED');
  assert.ok('ui_local_url' in NOT_MEASURED, 'ui_local_url must be classified in NOT_MEASURED');

  const geminiKeep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, allNames);
  for (const name of toolsInCategory('ui')) {
    assert.ok(geminiKeep.has(name), `gemini profile must advertise "${name}"`);
  }

  const guideOut = buildGeminiGuideResponse('ui_multi_time_url');
  assert.match(guideOut, /ui_multi_time_url/);
  assert.match(guideOut, /ui_entry_links/);
  assert.match(guideOut, /ui_entry_link_revoke/);
  assert.match(guideOut, /ui_one_time_url/);
  assert.match(guideOut, /ui_register/);
  assert.match(guideOut, /ui_local_url/);
});
