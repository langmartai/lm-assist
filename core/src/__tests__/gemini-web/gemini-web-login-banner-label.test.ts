import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatGeminiLoginBanner } from '../../utils/gemini-web-login';

test('formatGeminiLoginBanner includes label, email, profile, and port clearly', () => {
  const b = formatGeminiLoginBanner({
    profile: 'yi.huang2013',
    port: 9226,
    email: 'yi.huang2013@gmail.com',
    label: 'Yi 2013',
  });
  assert.equal(b.title, 'SIGN IN AS: Yi 2013 — yi.huang2013@gmail.com');
  assert.match(b.status, /yi\.huang2013@gmail\.com/);
  assert.match(b.status, /Profile: yi\.huang2013/);
  assert.match(b.status, /Port: 9226/);
  assert.match(b.note, /ONLY yi\.huang2013@gmail\.com/);
  assert.equal(b.titleTag, '[Yi 2013: yi.huang2013@gmail.com] ');

  const fallback = formatGeminiLoginBanner({ profile: 'alice', port: 9225 });
  assert.equal(fallback.title, 'SIGN IN AS: alice');
  assert.equal(fallback.titleTag, '[alice: alice] ');
});
