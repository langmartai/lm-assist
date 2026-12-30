import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUiPagesRoutes } from '../routes/core/ui-pages.routes';
import {
  buildFilePreviewGrantOverride,
  createPreviewFilesHandler,
  DEFAULT_ONE_TIME_ENTRY_TTL_SEC,
  FILE_PREVIEW_UI_ID,
  previewFilesToolDef,
} from '../mcp-server/tools/file-preview';

function makeFakeReq(body: Record<string, unknown> = {}): any {
  return {
    method: 'POST',
    path: '/ui-pages/one-time-url',
    params: {},
    query: {},
    headers: {},
    body,
  };
}

function findOneTimeRoute(deps?: Parameters<typeof createUiPagesRoutes>[1]) {
  const routes = createUiPagesRoutes({} as any, deps);
  const route = routes.find((r) => r.method === 'POST' && r.pattern.test('/ui-pages/one-time-url'));
  assert.ok(route, 'POST /ui-pages/one-time-url route must exist');
  return route;
}

test('POST /ui-pages/one-time-url builds safe returnTo, forwards grantOverride/ttls, and strips extra/secret fields', async () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const route = findOneTimeRoute({
    gatewayUiRefFn: (uiId) => `owner123-${uiId}`,
    gatewayCallFn: async (method, pathName, body) => {
      calls.push({ method, path: pathName, body });
      return {
        status: 201,
        data: {
          url: 'https://ui-owner123-assist-file-preview.langmart.ai/auth/app-callback?code=ote_abc123&returnTo=%2F%3Fset%3Dfp_0123456789abcdef',
          expiresAt: '2026-12-30T01:05:00.000Z',
          ttlSec: 300,
          singleUse: true,
          // Simulate unexpected extra field that must NOT leak
          apiKey: 'sk-should-never-leak',
        },
      };
    },
  });

  const grantOverride = buildFilePreviewGrantOverride('fp_0123456789abcdef');
  const res = (await route.handler(
    makeFakeReq({
      uiId: 'assist-file-preview',
      params: { set: 'fp_0123456789abcdef', lt: 'dropped', token: 'dropped', returnTo: 'https://evil.test' },
      ttlSec: 300,
      sessionTtlSec: 1800,
      grantOverride,
    }),
    {} as any,
  )) as any;

  assert.equal(res.success, true);
  assert.deepEqual(res.data, {
    url: 'https://ui-owner123-assist-file-preview.langmart.ai/auth/app-callback?code=ote_abc123&returnTo=%2F%3Fset%3Dfp_0123456789abcdef',
    expiresAt: '2026-12-30T01:05:00.000Z',
    ttlSec: 300,
    singleUse: true,
  });
  assert.equal(JSON.stringify(res).includes('sk-should-never-leak'), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/registry/uis/owner123-assist-file-preview/one-time-entry');
  assert.deepEqual(calls[0].body, {
    returnTo: '/?set=fp_0123456789abcdef',
    ttlSec: 300,
    sessionTtlSec: 1800,
    grantOverride,
  });
});

test('POST /ui-pages/one-time-url rejects missing/bad uiId, invalid params, empty grantOverride, and propagates 404', async () => {
  const route = findOneTimeRoute({
    gatewayUiRefFn: (uiId) => uiId,
    gatewayCallFn: async () => ({ status: 404, data: { error: 'Not Found' } }),
  });

  const missingUi = (await route.handler(makeFakeReq({}), {} as any)) as any;
  assert.equal(missingUi.success, false);
  assert.equal(missingUi.httpStatus, 400);

  const badUi = (await route.handler(makeFakeReq({ uiId: '../evil' }), {} as any)) as any;
  assert.equal(badUi.success, false);
  assert.equal(badUi.httpStatus, 400);

  const badParams = (await route.handler(makeFakeReq({ uiId: 'assist-file-preview', params: ['not-obj'] }), {} as any)) as any;
  assert.equal(badParams.success, false);
  assert.equal(badParams.httpStatus, 400);

  const emptyGrant = (await route.handler(makeFakeReq({ uiId: 'assist-file-preview', grantOverride: [] }), {} as any)) as any;
  assert.equal(emptyGrant.success, false);
  assert.equal(emptyGrant.httpStatus, 400);

  const gw404 = (await route.handler(
    makeFakeReq({ uiId: 'assist-file-preview', params: { set: 'fp_0123456789abcdef' } }),
    {} as any,
  )) as any;
  assert.equal(gw404.success, false);
  assert.equal(gw404.httpStatus, 404);
});

test('preview_files schema exposes oneTimeAccess and entryTtlSec and buildFilePreviewGrantOverride pins strictly to one setId', () => {
  const props = previewFilesToolDef.inputSchema.properties as Record<string, any>;
  assert.equal(props.oneTimeAccess.type, 'boolean');
  assert.equal(props.entryTtlSec.type, 'number');

  const setId = 'fp_deadbeef01234567';
  const rules = buildFilePreviewGrantOverride(setId);
  assert.deepEqual(rules, [
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}`, verbs: ['GET'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/items/*`, verbs: ['GET'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/handoff`, verbs: ['POST'], exact: true },
    { service: 'node', pathPrefix: `/file-preview/sets/${setId}/comments`, verbs: ['POST'], exact: true },
  ]);
  for (const r of rules) {
    assert.equal(r.exact, true);
    assert.equal(r.service, 'node');
    assert.ok(r.pathPrefix.startsWith(`/file-preview/sets/${setId}`));
  }
});

test('preview_files defaults to oneTimeAccess=true, pins grantOverride, returns all 3 URLs, and leaks zero filenames/paths', async () => {
  const setId = 'fp_1122334455667788';
  const secretFile = 'C:\\secret_vault\\passport_scan_private.png';
  const secretRejected = 'C:\\secret_vault\\id_card_back.env';
  let capturedOneTimeBody: Record<string, unknown> | null = null;

  const handler = createPreviewFilesHandler({
    postPreviewSet: async () => ({
      setId,
      title: 'File Preview',
      createdAt: '2026-12-30T01:00:00.000Z',
      expiresAt: '2026-12-30T01:30:00.000Z',
      ttlSec: 1800,
      count: 1,
      kinds: { image: 1 },
      uiId: FILE_PREVIEW_UI_ID,
      url: `https://ui-owner-assist-file-preview.langmart.ai/?set=${setId}`,
      localUrl: `http://192.168.1.10:3849/ui/assist-file-preview/?lt=tok123&set=${setId}`,
      items: [
        {
          itemId: 'it_aabbccddeeff',
          index: 1,
          label: 'Image 1',
          ext: '.png',
          kind: 'image',
          mime: 'image/png',
          size: 2048,
          width: 800,
          height: 600,
        },
      ],
      rejected: [{ path: secretRejected, reason: 'blocked: sensitive credential file' }],
    }),
    postOneTimeUrl: async (body) => {
      capturedOneTimeBody = body;
      return {
        status: 200,
        body: {
          success: true,
          data: {
            url: `https://ui-owner-assist-file-preview.langmart.ai/auth/app-callback?code=ote_xyz&returnTo=%2F%3Fset%3D${setId}`,
            expiresAt: '2026-12-30T01:05:00.000Z',
            ttlSec: DEFAULT_ONE_TIME_ENTRY_TTL_SEC,
            singleUse: true,
          },
        },
      };
    },
  });

  const result = await handler({ paths: [secretFile, secretRejected] });
  const text = result.content[0].text;
  assert.equal(result.isError, undefined);

  assert.deepEqual(capturedOneTimeBody, {
    uiId: FILE_PREVIEW_UI_ID,
    params: { set: setId },
    ttlSec: 300,
    grantOverride: buildFilePreviewGrantOverride(setId),
  });

  assert.match(text, /oneTimeUrl: https:\/\/ui-owner-assist-file-preview\.langmart\.ai\/auth\/app-callback\?code=ote_xyz/);
  assert.match(text, /url: https:\/\/ui-owner-assist-file-preview\.langmart\.ai\/\?set=fp_1122334455667788/);
  assert.match(text, /localUrl \(LAN\): http:\/\/192\.168\.1\.10:3849\/ui\/assist-file-preview\/\?lt=tok123&set=fp_1122334455667788/);

  // Zero original filenames or disk paths in response text
  assert.equal(text.includes('passport_scan_private'), false);
  assert.equal(text.includes('id_card_back'), false);
  assert.equal(text.includes('secret_vault'), false);
  assert.equal(text.includes(secretFile), false);
  assert.equal(text.includes(secretRejected), false);
});

test('preview_files gracefully falls back to standard url on gateway 404 and skips minting when oneTimeAccess=false', async () => {
  const setId = 'fp_9988776655443322';
  const basePreview = {
    setId,
    title: 'File Preview',
    createdAt: '2026-12-30T01:00:00.000Z',
    expiresAt: '2026-12-30T01:30:00.000Z',
    ttlSec: 1800,
    count: 1,
    kinds: { image: 1 },
    uiId: FILE_PREVIEW_UI_ID,
    url: `https://ui-owner-assist-file-preview.langmart.ai/?set=${setId}`,
    localUrl: `http://192.168.1.10:3849/ui/assist-file-preview/?lt=tok456&set=${setId}`,
    items: [
      { itemId: 'it_112233445566', index: 1, label: 'Image 1', ext: '.png', kind: 'image', mime: 'image/png', size: 1024 },
    ],
  };

  // 404 fallback
  const fallbackHandler = createPreviewFilesHandler({
    postPreviewSet: async () => basePreview,
    postOneTimeUrl: async () => ({ status: 404, body: { success: false, error: 'Not Found' } }),
  });
  const res404 = await fallbackHandler({ paths: ['C:\\tmp\\img.png'], entryTtlSec: 180 });
  assert.equal(res404.isError, undefined);
  assert.match(res404.content[0].text, /404/);
  assert.match(res404.content[0].text, /falling back to standard OAuth url/);
  assert.match(res404.content[0].text, /url: https:\/\/ui-owner-assist-file-preview\.langmart\.ai\/\?set=fp_9988776655443322/);

  // oneTimeAccess: false skips minting entirely
  let called = false;
  const skipHandler = createPreviewFilesHandler({
    postPreviewSet: async () => basePreview,
    postOneTimeUrl: async () => {
      called = true;
      return { status: 200, body: { success: true, data: {} } };
    },
  });
  const resSkip = await skipHandler({ paths: ['C:\\tmp\\img.png'], oneTimeAccess: false });
  assert.equal(called, false);
  assert.equal(resSkip.content[0].text.includes('oneTimeUrl:'), false);
  assert.match(resSkip.content[0].text, /url: https:\/\/ui-owner-assist-file-preview\.langmart\.ai\/\?set=fp_9988776655443322/);
});
