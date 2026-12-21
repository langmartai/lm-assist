import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickGeminiTab } from '../utils/gemini-web-login';

test('pickGeminiTab prefers gemini.google.com/app over colab.research.google.com and other google tabs', () => {
  const colabFirst = [
    { id: '1', type: 'page', title: 'Colab', url: 'https://colab.research.google.com/drive/abc' },
    { id: '2', type: 'page', title: 'Usage', url: 'https://gemini.google.com/usage?pli=1' },
    { id: '3', type: 'page', title: 'Gemini', url: 'https://gemini.google.com/app?pli=1' },
  ];
  assert.equal(pickGeminiTab(colabFirst)?.id, '3');

  const usageOnly = [
    { id: '1', type: 'page', title: 'Colab', url: 'https://colab.research.google.com/' },
    { id: '2', type: 'page', title: 'Usage', url: 'https://gemini.google.com/usage?pli=1' },
  ];
  assert.equal(pickGeminiTab(usageOnly)?.id, '2');

  const loginOnly = [
    { id: '1', type: 'page', title: 'Colab', url: 'https://colab.research.google.com/' },
    { id: '2', type: 'page', title: 'Sign in', url: 'https://accounts.google.com/ServiceLogin?continue=...' },
  ];
  assert.equal(pickGeminiTab(loginOnly)?.id, '2');

  const fallback = [
    { id: '1', type: 'page', title: 'New Tab', url: 'chrome://newtab/' },
  ];
  assert.equal(pickGeminiTab(fallback)?.id, '1');
});
