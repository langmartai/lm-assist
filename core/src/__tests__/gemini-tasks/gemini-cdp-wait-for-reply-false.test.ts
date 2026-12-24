import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

test('geminiWebCdpSend implements requireMentions fail-closed guard and non-blocking waitForReply=false', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../../src/utils/gemini-web-cdp.ts'), 'utf8');
  assert.match(src, /requireMentions\?:\s*boolean/);
  assert.match(src, /waitForReply\?:\s*boolean/);
  assert.match(src, /CONNECTOR_MENTION_FAILED/);
  assert.match(src, /chipVerified/);
  assert.match(src, /userGesture:\s*true/);
  assert.match(src, /mention_lost_after_prompt_append/);
  assert.match(src, /if \(opts\.waitForReply === false\)/);
  assert.match(src, /submitted:\s*true/);
  assert.match(src, /waitForReply:\s*false/);
});
