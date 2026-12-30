/**
 * Gemini content catalog completeness, size limits, and non-Claude purity tests.
 * Ensures zero drift between GEMINI_GUIDES and getGeminiContentCatalog(), and
 * verifies no Claude-only tool or surface names leak into Gemini playbooks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getGeminiContentCatalog,
  GEMINI_CONTENT_GROUP_ORDER,
} from '../mcp-server/registry/gemini-content-catalog';
import {
  validateGeminiContentId,
  MAX_GEMINI_CONTENT_OVERRIDE_BYTES,
  MAX_GEMINI_BLURB_OVERRIDE_BYTES,
} from '../mcp-server/registry/gemini-content-model';
import {
  GEMINI_GUIDES,
  GEMINI_BLURBS,
  GEMINI_BOOTSTRAP_ORDER,
  GEMINI_BOOTSTRAP_HEADER,
  GEMINI_INSTRUCTIONS_BODY,
  GEMINI_INDEX_PREAMBLE_DEFAULT,
} from '../mcp-server/tools/gemini-guide';

test('Gemini catalog ids are EXACTLY the code-derived set (overview + header + instructions + index + all topics)', () => {
  const catalog = getGeminiContentCatalog();
  const expected = new Set<string>([
    'content.overview',
    'bootstrap.header',
    'bootstrap.instructions',
    'guide.index',
    ...Object.keys(GEMINI_GUIDES).map((k) => `guide.${k}`),
  ]);
  assert.deepEqual(new Set(catalog.keys()), expected);
  assert.equal(catalog.size, Object.keys(GEMINI_GUIDES).length + 4);
});

test('content.overview links every other Gemini unit id as a #doc: link and carries mermaid map', () => {
  const catalog = getGeminiContentCatalog();
  const body = catalog.get('content.overview')!.defaultBody;
  for (const id of catalog.keys()) {
    if (id === 'content.overview') continue;
    assert.ok(body.includes(`(#doc:${id})`), `overview must link ${id}`);
  }
  assert.ok(body.includes('```mermaid'), 'overview carries the map diagram');
  assert.deepEqual([...catalog.get('content.overview')!.renderedIn], []);
});

test('every Gemini catalog id passes the model id grammar', () => {
  for (const id of getGeminiContentCatalog().keys()) {
    assert.equal(validateGeminiContentId(id).ok, true, `${id} must satisfy the grammar`);
  }
});

test('bootstrap sections, instructions, index, and speaking-only guide map cleanly', () => {
  const catalog = getGeminiContentCatalog();
  assert.ok(GEMINI_BOOTSTRAP_ORDER.length >= 20);
  for (const key of GEMINI_BOOTSTRAP_ORDER) {
    assert.ok(GEMINI_GUIDES[key], `bootstrap section "${key}" must exist in GEMINI_GUIDES`);
    const unit = catalog.get(`guide.${key}`)!;
    assert.ok(unit.renderedIn.includes('bootstrap'), `guide.${key} rendered in bootstrap`);
    assert.ok(unit.renderedIn.includes('guide'), `guide.${key} rendered in guide`);
  }

  const speaking = catalog.get('guide.speaking')!;
  assert.equal(speaking.renderedIn.includes('bootstrap'), false);
  assert.ok(speaking.renderedIn.includes('guide'));

  const header = catalog.get('bootstrap.header')!;
  assert.equal(header.group, 'bootstrap');
  assert.deepEqual([...header.renderedIn], ['bootstrap']);
  assert.equal(header.defaultBody, GEMINI_BOOTSTRAP_HEADER);

  const instructions = catalog.get('bootstrap.instructions')!;
  assert.equal(instructions.group, 'bootstrap');
  assert.deepEqual([...instructions.renderedIn], ['bootstrap']);
  assert.equal(instructions.defaultBody, GEMINI_INSTRUCTIONS_BODY);

  const index = catalog.get('guide.index')!;
  assert.equal(index.group, 'guide');
  assert.deepEqual([...index.renderedIn], ['guide']);
  assert.equal(index.defaultBody, GEMINI_INDEX_PREAMBLE_DEFAULT);
});

test('every Gemini topic blurb matches GEMINI_GUIDES and fits override limits', () => {
  const catalog = getGeminiContentCatalog();
  assert.deepEqual(Object.keys(GEMINI_BLURBS).sort(), Object.keys(GEMINI_GUIDES).sort());
  for (const [key, blurb] of Object.entries(GEMINI_BLURBS)) {
    const unit = catalog.get(`guide.${key}`)!;
    assert.equal(unit.hasBlurb, true, `guide.${key} exposes blurb`);
    assert.equal(unit.defaultBlurb, blurb);
  }
  assert.equal(catalog.get('bootstrap.header')!.hasBlurb, false);
  assert.equal(catalog.get('bootstrap.instructions')!.hasBlurb, false);
  assert.equal(catalog.get('guide.index')!.hasBlurb, false);

  for (const unit of catalog.values()) {
    const bodyBytes = Buffer.byteLength(unit.defaultBody, 'utf8');
    assert.ok(
      bodyBytes <= MAX_GEMINI_CONTENT_OVERRIDE_BYTES,
      `${unit.id} default body is ${bodyBytes} B > ${MAX_GEMINI_CONTENT_OVERRIDE_BYTES}`,
    );
    if (!unit.hasBlurb) continue;
    const blurbBytes = Buffer.byteLength(unit.defaultBlurb ?? '', 'utf8');
    assert.ok(
      blurbBytes <= MAX_GEMINI_BLURB_OVERRIDE_BYTES,
      `${unit.id} default blurb is ${blurbBytes} B > ${MAX_GEMINI_BLURB_OVERRIDE_BYTES}`,
    );
  }
});

test('group order is overview -> bootstrap -> guide', () => {
  assert.deepEqual([...GEMINI_CONTENT_GROUP_ORDER], ['overview', 'bootstrap', 'guide']);
});

test('non-Claude purity: no Claude-only tools or surfaces leak into Gemini guide topics or instructions', () => {
  const banned = [
    'CLAUDE.md',
    'claude.ai',
    'agent_execute',
    'list_recent_sessions',
    'list_claudeai_conversations',
    'terminal_prompt',
    'cc_sessions',
    'mission_control_status',
    'auth_status',
    'session_footprints',
    'includeClaudeMemory',
    'claude-agent-sdk',
  ];

  for (const [topic, body] of Object.entries(GEMINI_GUIDES)) {
    for (const token of banned) {
      assert.equal(
        body.includes(token),
        false,
        `Claude-only token "${token}" must not appear in GEMINI_GUIDES["${topic}"]`,
      );
    }
  }
  for (const [label, text] of [
    ['GEMINI_INSTRUCTIONS_BODY', GEMINI_INSTRUCTIONS_BODY],
    ['GEMINI_INDEX_PREAMBLE_DEFAULT', GEMINI_INDEX_PREAMBLE_DEFAULT],
  ] as const) {
    for (const token of banned) {
      assert.equal(text.includes(token), false, `Claude-only token "${token}" must not appear in ${label}`);
    }
  }
});
