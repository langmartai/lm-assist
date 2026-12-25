import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_DOWNLOAD_HOSTS,
  snippetDownloadAttachment,
  validateGeminiDownloadUrl,
} from '../../utils/gemini-web-via-chrome';
import {
  fetchAllowedUrlWithCdpCookies,
  upgradeLh3FullResUrl,
} from '../../utils/gemini-web-cdp';

type TestCdpCookie = Parameters<typeof fetchAllowedUrlWithCdpCookies>[1][number];

test('validateGeminiDownloadUrl allows same-origin blob: and lh3.google.com while rejecting foreign origins', () => {
  assert.ok(ALLOWED_DOWNLOAD_HOSTS.has('lh3.google.com'));
  assert.ok(ALLOWED_DOWNLOAD_HOSTS.has('lh3.googleusercontent.com'));

  const blobRes = validateGeminiDownloadUrl('blob:https://gemini.google.com/11111111-2222-3333-4444-555555555555');
  assert.equal(blobRes.kind, 'blob');
  assert.equal(blobRes.host, 'gemini.google.com');

  const lh3Res = validateGeminiDownloadUrl('https://lh3.google.com/rd-gg/abc123=s0');
  assert.equal(lh3Res.kind, 'https');
  assert.equal(lh3Res.host, 'lh3.google.com');

  assert.throws(
    () => validateGeminiDownloadUrl('blob:https://evil.example/11111111-2222-3333-4444-555555555555'),
    /gemini\.google\.com/i,
  );
  assert.throws(
    () => validateGeminiDownloadUrl('https://evil.example/image.png'),
    /Disallowed attachment host/i,
  );
});

test('upgradeLh3FullResUrl upgrades bare lh3 /gg/ URLs to =s0 without double-upgrading', () => {
  assert.equal(
    upgradeLh3FullResUrl('https://lh3.googleusercontent.com/gg/AMW1QxXYZ'),
    'https://lh3.googleusercontent.com/gg/AMW1QxXYZ=s0',
  );
  assert.equal(
    upgradeLh3FullResUrl('https://lh3.googleusercontent.com/gg/AMW1QxXYZ=s0'),
    null,
  );
  assert.equal(
    upgradeLh3FullResUrl('https://lh3.googleusercontent.com/gg/AMW1QxXYZ=w1024-h768'),
    null,
  );
  assert.equal(
    upgradeLh3FullResUrl('https://contribution.usercontent.google.com/download?c=1'),
    null,
  );
});

test('snippetDownloadAttachment fetches same-origin blob: URL and preserves HTTP status detail on errors', async () => {
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
  const blobUrl = 'blob:https://gemini.google.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const snippet = snippetDownloadAttachment(blobUrl).snippet;

  let seenInit: Record<string, unknown> | undefined;
  const fakeFetch = async (_u: string, init?: Record<string, unknown>) => {
    seenInit = init;
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      url: blobUrl,
      headers: {
        get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/png' : null),
      },
      arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
    };
  };

  const fn = new Function('location', 'fetch', 'btoa', 'Uint8Array', `return (${snippet});`);
  const res = await fn(
    { hostname: 'gemini.google.com', href: 'https://gemini.google.com/app' },
    fakeFetch,
    (s: string) => Buffer.from(s, 'binary').toString('base64'),
    Uint8Array,
  );

  assert.equal(res.ok, true);
  assert.equal(res.contentType, 'image/png');
  assert.equal(res.base64, payload.toString('base64'));
  assert.equal(seenInit?.credentials, undefined);

  const errSnippet = snippetDownloadAttachment('https://contribution.usercontent.google.com/download?c=test').snippet;
  const errFetch = async (u: string) => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    url: u,
    headers: { get: () => null },
    text: async () => 'Access denied by upstream',
  });
  const errFn = new Function('location', 'fetch', 'btoa', 'Uint8Array', `return (${errSnippet});`);
  const errRes = await errFn(
    { hostname: 'gemini.google.com', href: 'https://gemini.google.com/app' },
    errFetch,
    (s: string) => Buffer.from(s, 'binary').toString('base64'),
    Uint8Array,
  );

  assert.equal(errRes.ok, false);
  assert.equal(errRes.error, 'http_error');
  assert.equal(errRes.status, 403);
  assert.equal(errRes.statusText, 'Forbidden');
  assert.match(String(errRes.message), /HTTP 403 Forbidden/);
  assert.match(String(errRes.body), /Access denied/);
});

test('fetchAllowedUrlWithCdpCookies follows lh3.googleusercontent.com -> lh3.google.com -> lh3.googleusercontent.com with cookies', async () => {
  const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);
  const cookies: TestCdpCookie[] = [
    { name: 'SID', value: 'sid-google', domain: '.google.com', path: '/', secure: true, httpOnly: true, expires: 0, session: true },
    { name: 'OSID', value: 'osid-guc', domain: '.googleusercontent.com', path: '/', secure: true, httpOnly: true, expires: 0, session: true },
  ];

  const seenCalls: Array<{ url: string; cookie: string | undefined }> = [];
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    const headersObj = (init?.headers || {}) as Record<string, string>;
    seenCalls.push({ url: u, cookie: headersObj.Cookie });
    if (u === 'https://lh3.googleusercontent.com/gg/TEST=s0') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://lh3.google.com/rd-gg/STEP2=s0' },
      });
    }
    if (u === 'https://lh3.google.com/rd-gg/STEP2=s0') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://lh3.googleusercontent.com/rd-gg/FINAL=s0' },
      });
    }
    return new Response(imgBytes, {
      status: 200,
      headers: {
        'content-type': 'image/png',
        'content-disposition': 'attachment; filename="generated.png"',
      },
    });
  }) as typeof fetch;

  const res = await fetchAllowedUrlWithCdpCookies(
    'https://lh3.googleusercontent.com/gg/TEST=s0',
    cookies,
    { fetchFn: mockFetch },
  );

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.buffer, imgBytes);
    assert.equal(res.finalUrl, 'https://lh3.googleusercontent.com/rd-gg/FINAL=s0');
    assert.equal(res.contentType, 'image/png');
    assert.equal(res.filename, 'generated.png');
  }
  assert.equal(seenCalls.length, 3);
  assert.equal(seenCalls[0].cookie, 'OSID=osid-guc');
  assert.equal(seenCalls[1].cookie, 'SID=sid-google');
  assert.equal(seenCalls[2].cookie, 'OSID=osid-guc');
});

test('fetchAllowedUrlWithCdpCookies blocks disallowed redirect hosts and preserves HTTP_ERROR details', async () => {
  const redirectEvilFetch = (async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example/steal' },
    })) as typeof fetch;

  const blocked = await fetchAllowedUrlWithCdpCookies(
    'https://lh3.googleusercontent.com/gg/TEST=s0',
    [],
    { fetchFn: redirectEvilFetch },
  );
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'DISALLOWED_REDIRECT_HOST');
  }

  const forbiddenFetch = (async () =>
    new Response('Forbidden cookie missing', { status: 403, statusText: 'Forbidden' })) as typeof fetch;

  const forbidden = await fetchAllowedUrlWithCdpCookies(
    'https://lh3.googleusercontent.com/rd-gg/TEST=s0',
    [],
    { fetchFn: forbiddenFetch },
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) {
    assert.equal(forbidden.code, 'HTTP_ERROR');
    assert.match(forbidden.message, /HTTP 403 Forbidden/);
    assert.match(forbidden.message, /Forbidden cookie missing/);
  }
});
