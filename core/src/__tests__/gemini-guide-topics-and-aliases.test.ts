import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-guide-'));

import { GUIDE_HANDLERS } from '../mcp-server/tools/guide';
import { runWithMcpContext } from '../mcp-server/principal-context';
import { resolveEffectiveProfile, _resetProfileCacheForTests } from '../mcp-server/registry/profiles';

_resetProfileCacheForTests();

test('gemini guide index and topic lookups serve Gemini playbooks and tool-name aliases', async () => {
  const profile = resolveEffectiveProfile('gemini');
  await runWithMcpContext({ principal: { type: 'local' }, profile }, async () => {
    const index = (await GUIDE_HANDLERS.guide({})).content[0].text as string;
    assert.match(index, /Gemini & Antigravity playbooks/);
    assert.match(index, /`antigravity`/);
    assert.match(index, /`container`/);
    assert.match(index, /`colab`/);
    assert.match(index, /`elevated`/);
    assert.doesNotMatch(index, /list_claudeai_conversations|list_recent_sessions|CLAUDE\.md/);

    const ag = (await GUIDE_HANDLERS.guide({ topic: 'antigravity_get_session' })).content[0].text as string;
    assert.match(ag, /conversations_fts/);
    assert.match(ag, /transcript_full\.jsonl/);

    const proj = (await GUIDE_HANDLERS.guide({ topic: 'list_projects' })).content[0].text as string;
    assert.match(proj, /list_projects/);

    const ctr = (await GUIDE_HANDLERS.guide({ topic: 'container_run' })).content[0].text as string;
    assert.match(ctr, /lm-assist-managed/);

    const colab = (await GUIDE_HANDLERS.guide({ topic: 'colab_query' })).content[0].text as string;
    assert.match(colab, /google-colab-cli/);

    for (const alias of ['nodes', 'lifecycle', 'restart', 'stop', 'node_lifecycle']) {
      const text = (await GUIDE_HANDLERS.guide({ topic: alias })).content[0].text as string;
      assert.match(text, /Restarting or stopping lm-assist without interruption/, `alias "${alias}"`);
      assert.match(text, /node_lifecycle/, `alias "${alias}"`);
      assert.match(text, /target: "web"/, `alias "${alias}"`);
      assert.match(text, /LmAssistCoreInteractive/, `alias "${alias}"`);
    }
  });
});
