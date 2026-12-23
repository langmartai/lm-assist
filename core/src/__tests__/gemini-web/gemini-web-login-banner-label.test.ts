import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatGeminiLoginBanner } from '../../utils/gemini-web-login';

test('formatGeminiLoginBanner includes label, email, profile, and port clearly', () => {
  const b = formatGeminiLoginBanner({
    profile: 'alice',
    port: 9226,
    email: 'alice@example.com',
    label: 'Work Account',
  });
  assert.equal(b.title, 'SIGN IN AS: Work Account — alice@example.com');
  assert.match(b.status, /alice@example\.com/);
  assert.match(b.status, /Profile: alice/);
  assert.match(b.status, /Port: 9226/);
  assert.match(b.note, /ONLY alice@example\.com/);
  assert.equal(b.titleTag, '[Work Account: alice@example.com] ');

  const fallback = formatGeminiLoginBanner({ profile: 'alice', port: 9225 });
  assert.equal(fallback.title, 'SIGN IN AS: alice');
  assert.equal(fallback.titleTag, '[alice: alice] ');
});
