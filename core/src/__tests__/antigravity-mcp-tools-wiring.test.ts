import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../mcp-server/configure';
import { EXPANDED_HANDLERS } from '../mcp-server/tools/expanded';
import { categoryOf } from '../mcp-server/registry/categories';
import { PROFILE_DEFINITIONS, resolveProfileTools } from '../mcp-server/registry/profiles';

test('antigravity session MCP tools are wired as read-only under antigravity category and gemini profile only', () => {
  const names = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  const tools = ['antigravity_list_sessions', 'antigravity_get_session', 'antigravity_search_sessions'];

  for (const t of tools) {
    assert.ok(names.includes(t), `${t} must be advertised in LM_ASSIST_TOOL_DEFS`);
    assert.equal(TOOL_SCOPES[t], 'read', `${t} must have read scope`);
    assert.equal(typeof EXPANDED_HANDLERS[t], 'function', `${t} must have an EXPANDED_HANDLERS entry`);
    assert.equal(categoryOf(t), 'antigravity', `${t} must live in antigravity category`);
  }

  const geminiKeep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, names);
  const basicKeep = resolveProfileTools(PROFILE_DEFINITIONS.basic, names);
  const platformKeep = resolveProfileTools(PROFILE_DEFINITIONS.platform, names);
  const extendedKeep = resolveProfileTools(PROFILE_DEFINITIONS.extended, names);
  for (const t of tools) {
    assert.ok(geminiKeep.has(t), `gemini profile must include ${t}`);
    assert.ok(!basicKeep.has(t), `basic profile must not include ${t}`);
    assert.ok(!platformKeep.has(t), `platform profile must not include ${t}`);
    assert.ok(!extendedKeep.has(t), `extended profile must not include ${t}`);
  }
});
