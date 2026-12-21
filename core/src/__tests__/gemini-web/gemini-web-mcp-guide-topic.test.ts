import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_BOOTSTRAP_HEADER,
  GEMINI_GUIDES,
  GEMINI_INSTRUCTIONS_BODY,
  buildGeminiGuideResponse,
} from '../../mcp-server/tools/gemini-guide';

test('gemini-guide covers gemini-web, speaking topic, and updated 108-tool count', () => {
  assert.match(GEMINI_BOOTSTRAP_HEADER, /108 tools/);
  assert.match(GEMINI_INSTRUCTIONS_BODY, /gemini_web_query/);
  assert.ok(GEMINI_GUIDES['gemini-web']);
  assert.ok(GEMINI_GUIDES.speaking);

  const webGuide = buildGeminiGuideResponse('gemini-web');
  assert.match(webGuide, /gemini_web_query/);
  assert.match(webGuide, /gemini_web_mutate/);

  const toolLookup = buildGeminiGuideResponse('gemini_web_mutate');
  assert.match(toolLookup, /gemini_web_mutate/);

  const speaking = buildGeminiGuideResponse('speaking');
  assert.doesNotMatch(speaking, /No Gemini\/Antigravity guide titled/);
  assert.match(speaking, /never read bare IDs aloud/i);
});
