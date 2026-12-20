import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LM_ASSIST_TOOL_DEFS, TOOL_SCOPES } from '../mcp-server/configure';
import { EXPANDED_HANDLERS } from '../mcp-server/tools/expanded';
import { categoryOf } from '../mcp-server/registry/categories';
import { PROFILE_DEFINITIONS, resolveProfileTools } from '../mcp-server/registry/profiles';

test('workspace tools and antigravity_search_sessions are wired with proper scopes and gemini-only profile membership', () => {
  const names = LM_ASSIST_TOOL_DEFS.map((d) => d.name);
  const expectedScopes: Record<string, string> = {
    antigravity_search_sessions: 'read',
    shell_exec: 'admin',
    fs_write: 'write',
    fs_edit: 'write',
    fs_grep: 'read',
    git_query: 'read',
    git_mutate: 'write',
    http_probe: 'read',
    web_check: 'read',
  };

  const geminiKeep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, names);
  const basicKeep = resolveProfileTools(PROFILE_DEFINITIONS.basic, names);
  const platformKeep = resolveProfileTools(PROFILE_DEFINITIONS.platform, names);
  const extendedKeep = resolveProfileTools(PROFILE_DEFINITIONS.extended, names);

  for (const [tool, scope] of Object.entries(expectedScopes)) {
    assert.ok(names.includes(tool), `${tool} must be advertised`);
    assert.equal(TOOL_SCOPES[tool], scope, `${tool} scope`);
    assert.equal(typeof EXPANDED_HANDLERS[tool], 'function', `${tool} handler`);
    const expectedCat = tool.startsWith('antigravity_') ? 'antigravity' : 'workspace';
    assert.equal(categoryOf(tool), expectedCat, `${tool} category`);
    assert.ok(geminiKeep.has(tool), `gemini must include ${tool}`);
    assert.ok(!basicKeep.has(tool), `basic must not include ${tool}`);
    assert.ok(!platformKeep.has(tool), `platform must not include ${tool}`);
    assert.ok(!extendedKeep.has(tool), `extended must not include ${tool}`);
  }
});
