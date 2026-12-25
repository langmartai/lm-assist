import test from 'node:test';
import assert from 'node:assert/strict';
import {
  snippetCreateConversation,
  snippetSelectTool,
} from '../../utils/gemini-web-via-chrome';

function makeBtn(text: string, opts: { attrs?: Record<string, string>; visible?: boolean; onClick?: () => void } = {}) {
  const attrs = opts.attrs || {};
  const visible = opts.visible !== false;
  return {
    innerText: text,
    textContent: text,
    disabled: false,
    focus() {},
    click() {
      opts.onClick?.();
    },
    getAttribute(k: string) {
      return attrs[k] ?? null;
    },
    getBoundingClientRect() {
      return visible ? { width: 120, height: 36 } : { width: 0, height: 0 };
    },
  };
}

test('snippetSelectTool dismisses stale overlay backdrop and retries past stale model menu', async () => {
  let backdropPresent = true;
  let clickCount = 0;
  let createImageClicked = false;

  const backdrop = makeBtn('', {
    onClick() {
      backdropPresent = false;
    },
  });
  const toolsBtn = makeBtn('Upload & tools', {
    attrs: { 'aria-label': 'Upload & tools' },
    onClick() {
      clickCount += 1;
    },
  });
  const staleModelItem = makeBtn('Neon', {
    attrs: { 'data-test-id': 'bard-mode-option-neon' },
  });
  const createImageItem = makeBtn('Create image', {
    onClick() {
      createImageClicked = true;
    },
  });

  const fakeDoc = {
    dispatchEvent() {},
    querySelector(sel: string) {
      if (sel === '.cdk-overlay-backdrop') return backdropPresent ? backdrop : null;
      if (sel.includes('Upload & tools') || sel.includes('tools')) return toolsBtn;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel.includes('menuitem')) {
        if (clickCount === 0) return [];
        if (clickCount === 1) return [staleModelItem];
        return [createImageItem];
      }
      if (sel.includes('Deselect') && createImageClicked) {
        return [makeBtn('Create image', { attrs: { 'aria-label': 'Deselect Create image' } })];
      }
      return [];
    },
  };

  const snippet = snippetSelectTool('image').snippet;
  const fn = new Function('document', 'location', `return (${snippet});`);
  const res = await fn(fakeDoc, { hostname: 'gemini.google.com', href: 'https://gemini.google.com/app' });

  assert.equal(res.ok, true);
  assert.equal(backdropPresent, false);
  assert.equal(clickCount, 2);
  assert.equal(createImageClicked, true);
  assert.equal(res.selected, 'Create image');
});

test('snippetSelectTool returns Task-mode Nano Banana hint when Create image is absent in Task mode', async () => {
  let menuOpen = false;
  const toolsBtn = makeBtn('Upload & tools', {
    attrs: { 'aria-label': 'Upload & tools' },
    onClick() {
      menuOpen = true;
    },
  });
  const uploadItem = makeBtn('Upload files');
  const taskModeBtn = makeBtn('Task', { attrs: { 'aria-pressed': 'true' } });

  const fakeDoc = {
    dispatchEvent() {},
    querySelector(sel: string) {
      if (sel === '.cdk-overlay-backdrop') return null;
      if (sel.includes('Upload & tools') || sel.includes('tools')) return toolsBtn;
      if (sel.includes('gem-segmented-button-action')) return taskModeBtn;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel.includes('menuitem')) return menuOpen ? [uploadItem] : [];
      return [];
    },
  };

  const snippet = snippetSelectTool('image').snippet;
  const fn = new Function('document', 'location', `return (${snippet});`);
  const res = await fn(fakeDoc, { hostname: 'gemini.google.com', href: 'https://gemini.google.com/app' });

  assert.equal(res.ok, false);
  assert.equal(res.error, 'tool_not_found');
  assert.equal(res.activeMode, 'task');
  assert.match(String(res.hint || ''), /Nano Banana|generate_image/i);
});

test('snippetCreateConversation skips Create image in Task mode with native_in_task_mode', () => {
  const s = snippetCreateConversation({ mode: 'task', model: 'Neon', tool: 'image' });
  assert.match(s.snippet, /native_in_task_mode/);
  assert.match(s.snippet, /Nano Banana/);
});
