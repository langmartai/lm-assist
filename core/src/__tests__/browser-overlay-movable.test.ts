import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { buildDraggableOverlayHelperJs } from '../utils/browser-overlay-drag';
import { buildBannerScript } from '../utils/claudeai-banner';
import { snippetSendMessage as geminiSnippetSend } from '../utils/gemini-web-via-chrome';
import { snippetSendMessage as claudeSnippetSend } from '../utils/claudeai-via-chrome';

test('buildDraggableOverlayHelperJs generates valid JS with drag, clamp, collapse, and localStorage persistence', () => {
  const js = buildDraggableOverlayHelperJs();
  assert.doesNotThrow(() => new Function(js), 'helper snippet should parse cleanly');
  assert.match(js, /function makeLmOverlayMovable/);
  assert.match(js, /pointerdown/);
  assert.match(js, /localStorage\.setItem/);
  assert.match(js, /clampPos/);
});

test('buildBannerScript generates valid movable, collapsible, dismissible banner JS', () => {
  const src = buildBannerScript({
    id: 'lm-assist-gemini-login',
    title: 'lm-assist · sign in to Gemini Web',
    status: 'Signed in as test@example.com — Gemini Web bridge is ready.',
    statusKind: 'ok',
    note: 'Why: dedicated Chrome profile.',
    theme: 'dark',
    match: { include: ['gemini.google.com', '*.google.com'] },
    onMismatch: { action: 'hide' },
  });
  assert.doesNotThrow(() => new Function(src), 'banner script should parse cleanly');
  assert.match(src, /makeLmOverlayMovable/);
  assert.match(src, /data-lm-movable/);
  assert.match(src, /lm-banner-collapse/);
  assert.match(src, /dismissed = true/);
  assert.doesNotMatch(src, /top:0;left:0;right:0;/, 'must not span full top edge');
});

test('via-Chrome send overlays (Gemini and Claude) are movable and collapsible', () => {
  const gem = geminiSnippetSend('hello', { showOverlay: true }).snippet;
  assert.match(gem, /makeLmOverlayMovable/);
  assert.match(gem, /data-lm-movable/);
  assert.match(gem, /lm-collapse/);

  const claude = claudeSnippetSend('11111111-1111-4111-8111-111111111111', 'hello', {
    showOverlay: true,
  }).snippet;
  assert.match(claude, /makeLmOverlayMovable/);
  assert.match(claude, /data-lm-movable/);
  assert.match(claude, /lm-collapse/);
});
