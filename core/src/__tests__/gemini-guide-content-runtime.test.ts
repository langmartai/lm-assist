/**
 * Runtime overlay resolution tests for Gemini bootstrap, guide, and initialize instructions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiBootstrapPage,
  buildGeminiGuideResponse,
  GEMINI_BOOTSTRAP_HEADER,
  GEMINI_GUIDES,
} from '../mcp-server/tools/gemini-guide';
import { getLmAssistInstructions } from '../mcp-server/configure';
import { resolveEffectiveProfile } from '../mcp-server/registry/profiles';
import {
  createLiveGeminiContentOverlayProvider,
  sharedGeminiContentOverlay,
  _replaceSharedGeminiContentOverlayForTests,
} from '../mcp-server/registry/gemini-content-live';
import type { ContentLookup } from '../mcp-server/tools/guide';

test('buildGeminiBootstrapPage applies live overrides for header, topic body, and manifest blurb', () => {
  const map: Record<string, { contentOverride: string | null; blurbOverride: string | null }> = {
    'bootstrap.header': { contentOverride: '# Custom Gemini Header', blurbOverride: null },
    'guide.orientation': { contentOverride: '# Custom Orientation Body', blurbOverride: 'custom orientation one-liner' },
  };
  const lookup: ContentLookup = (id) => map[id] ?? null;

  const page1 = buildGeminiBootstrapPage(1, { contentBudget: 200_000, lookup });
  assert.ok(page1.includes('# Custom Gemini Header'), 'header override rendered');
  assert.ok(!page1.includes(GEMINI_BOOTSTRAP_HEADER), 'default header replaced');
  assert.ok(page1.includes('# Custom Orientation Body'), 'topic body override rendered');
  assert.ok(page1.includes('custom orientation one-liner'), 'blurb override rendered in manifest');
});

test('buildGeminiBootstrapPage falls back to code defaults when lookup is null or override is null', () => {
  const page1 = buildGeminiBootstrapPage(1, {
    contentBudget: 200_000,
    lookup: () => ({ contentOverride: null, blurbOverride: null }),
  });
  assert.ok(page1.includes(GEMINI_BOOTSTRAP_HEADER));
  assert.ok(page1.includes(GEMINI_GUIDES.orientation));
});

test('buildGeminiGuideResponse applies overrides for guide.index, topic body, and topic blurbs', () => {
  const map: Record<string, { contentOverride: string | null; blurbOverride: string | null }> = {
    'guide.index': { contentOverride: '# Custom Gemini Index Preamble', blurbOverride: null },
    'guide.vm': { contentOverride: '# Custom VM Playbook', blurbOverride: 'custom vm blurb' },
  };
  const lookup: ContentLookup = (id) => map[id] ?? null;

  const idx = buildGeminiGuideResponse('index', { lookup });
  assert.ok(idx.includes('# Custom Gemini Index Preamble'));
  assert.ok(idx.includes('custom vm blurb'));

  const vm = buildGeminiGuideResponse('vm', { lookup });
  assert.equal(vm, '# Custom VM Playbook');

  const data = buildGeminiGuideResponse('data', { lookup });
  assert.equal(data, GEMINI_GUIDES.data);
});

test('getLmAssistInstructions resolves cached bootstrap.instructions override for gemini profile only', async () => {
  const prev = sharedGeminiContentOverlay();
  const provider = createLiveGeminiContentOverlayProvider({
    ttlMs: 60_000,
    list: async () => [
      {
        name: 'bootstrap.instructions',
        contentOverride: 'CUSTOM GEMINI INIT INSTRUCTIONS',
        blurbOverride: null,
        rev: 1,
        history: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  _replaceSharedGeminiContentOverlayForTests(provider);
  await provider.get();

  try {
    const geminiProfile = resolveEffectiveProfile('gemini', 'admin');
    const defaultProfile = resolveEffectiveProfile('admin', 'admin');

    const geminiOut = getLmAssistInstructions(geminiProfile);
    assert.ok(geminiOut.includes('CUSTOM GEMINI INIT INSTRUCTIONS'));

    const defaultOut = getLmAssistInstructions(defaultProfile);
    assert.ok(!defaultOut.includes('CUSTOM GEMINI INIT INSTRUCTIONS'), 'non-gemini profile must not use gemini override');
  } finally {
    _replaceSharedGeminiContentOverlayForTests(prev);
  }
});
