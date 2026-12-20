import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PROFILE_DEFINITIONS, resolveProfileTools, profileNeedsExtTools, isNarrowedProfile,
} from '../mcp-server/registry/profiles';
import { LM_ASSIST_TOOL_DEFS } from '../mcp-server/configure';
import { toolsInCategory } from '../mcp-server/registry/categories';

const AVAILABLE = [
  ...LM_ASSIST_TOOL_DEFS.map((d) => d.name),
  'ext__langmart__models_list',
  'ext__other__tool',
];

test('gemini profile excludes Claude surfaces, unrelated connectors, and ext plugins', () => {
  const keep = resolveProfileTools(PROFILE_DEFINITIONS.gemini, AVAILABLE);

  const excludedCategories = [
    'ccr', 'claudeai', 'auth', 'mission', 'worker',
    'whatsapp', 'linkedin', 'gmail', 'backup', 'vm', 'container', 'ui',
  ];
  for (const cat of excludedCategories) {
    for (const tool of toolsInCategory(cat)) {
      assert.ok(!keep.has(tool), `gemini must exclude "${tool}" from category "${cat}"`);
    }
  }

  for (const tool of toolsInCategory('session')) {
    if (tool === 'list_projects') continue;
    assert.ok(!keep.has(tool), `gemini must exclude session tool "${tool}"`);
  }

  for (const tool of toolsInCategory('agent')) {
    if (tool === 'browser_task') continue;
    assert.ok(!keep.has(tool), `gemini must exclude agent tool "${tool}"`);
  }

  assert.ok(!keep.has('ext__langmart__models_list'), 'gemini must exclude ext__langmart plugin tools');
  assert.ok(!keep.has('ext__other__tool'), 'gemini must exclude third-party plugin tools');
  assert.equal(profileNeedsExtTools('gemini'), false);
  assert.equal(isNarrowedProfile('gemini'), true);
});
