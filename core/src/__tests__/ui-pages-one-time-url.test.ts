import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUiPagesRoutes } from '../routes/core/ui-pages.routes';
import {
  buildFilePreviewGrantOverride,
  createPreviewFilesHandler,
  DEFAULT_MULTI_TIME_ENTRY_TTL_SEC,
  DEFAULT_MULTI_TIME_MAX_USES,
  DEFAULT_ONE_TIME_ENTRY_TTL_SEC,
  FILE_PREVIEW_UI_ID,
  previewFilesToolDef,
} from '../mcp-server/tools/file-preview';

const TEST_ORIGIN = 'https://' + 'ui-owner123-assist-file-preview.example.test';
const TEST_LAN_ORIGIN = 'http://' + '192.168.1.10:3849';

function makeFakeReq(body: Record<string, unknown> = {}, path = '/ui-pages/one-time-url'): any {
  return {
    method: 'POST',
    path,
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
  const expectedUrl = `${TEST_ORIGIN}/auth/app-callback?code=ote_abc123&returnTo=%2F%3Fset%3Dfp_0123456789abcdef`;
  const route = findOneTimeRoute({
    gatewayUiRefFn: (uiId) => `owner123-${uiId}`,
    gatewayCallFn: async (method, pathName, body) => {
      calls.push({ method, path: pathName, body });
      return {
        status: 201,
        data: {
          url: expectedUrl,
          expiresAt: '2026-12-30T01:05:00.000Z',
          ttlSec: 300,
          singleUse: true,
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
    url: expectedUrl,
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

test('POST /ui-pages/multi-time-url, GET /ui-pages/entry-links/:uiId, and DELETE /ui-pages/entry-links/:uiId/:linkId forward cleanly and strip secrets', async () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const expectedUrl = `${TEST_ORIGIN}/auth/app-callback?code=mte_xyz&returnTo=%2F%3Fset%3Dfp_1`;
  const routes = createUiPagesRoutes({} as any, {
    gatewayUiRefFn: (uiId) => `owner123-${uiId}`,
    gatewayCallFn: async (method, pathName, body) => {
      calls.push({ method, path: pathName, body });
      if (method === 'POST') {
        return {
          status: 201,
          data: {
            linkId: 'lnk_abc123',
            url: expectedUrl,
            expiresAt: '2026-12-30T02:00:00.000Z',
            ttlSec: 3600,
            sessionTtlSec: 1800,
            maxUses: 12,
            singleUse: false,
            apiKey: 'sk-should-never-leak',
          },
        };
      }
      if (method === 'GET') {
        return {
          status: 200,
          data: {
            uiId: 'assist-file-preview',
            links: [{ linkId: 'lnk_abc123', useCount: 2, maxUses: 12, active: true }],
          },
        };
      }
      return { status: 200, data: { ok: true, linkId: 'lnk_abc123' } };
    },
  });

  const mtRoute = routes.find((r) => r.method === 'POST' && r.pattern.test('/ui-pages/multi-time-url'));
  const listRoute = routes.find((r) => r.method === 'GET' && r.pattern.test('/ui-pages/entry-links/assist-file-preview'));
  const revokeRoute = routes.find((r) => r.method === 'DELETE' && r.pattern.test('/ui-pages/entry-links/assist-file-preview/lnk_abc123'));
  assert.ok(mtRoute && listRoute && revokeRoute);

  const grantOverride = buildFilePreviewGrantOverride('fp_1');
  const mtRes = (await mtRoute.handler(
    makeFakeReq(
      { uiId: 'assist-file-preview', params: { set: 'fp_1', token: 'drop' }, ttlSec: 3600, maxUses: 12, grantOverride },
      '/ui-pages/multi-time-url',
    ),
    {} as any,
  )) as any;
  assert.equal(mtRes.success, true);
  assert.equal(mtRes.data.linkId, 'lnk_abc123');
  assert.equal(mtRes.data.url, expectedUrl);
  assert.equal(mtRes.data.maxUses, 12);
  assert.equal(mtRes.data.singleUse, false);
  assert.equal(JSON.stringify(mtRes).includes('sk-should-never-leak'), false);

  const listRes = (await listRoute.handler({ params: { uiId: 'assist-file-preview' } } as any, {} as any)) as any;
  assert.equal(listRes.success, true);
  assert.equal(listRes.data.links.length, 1);

  const revokeRes = (await revokeRoute.handler({ params: { uiId: 'assist-file-preview', linkId: 'lnk_abc123' } } as any, {} as any)) as any;
  assert.equal(revokeRes.success, true);
  assert.equal(revokeRes.data.linkId, 'lnk_abc123');

  assert.equal(calls.length, 3);
  assert.equal(calls[0].path, '/registry/uis/owner123-assist-file-preview/multi-time-entry');
  assert.equal(calls[1].path, '/registry/uis/owner123-assist-file-preview/entry-links');
  assert.equal(calls[2].path, '/registry/uis/owner123-assist-file-preview/entry-links/lnk_abc123');
});

test('preview_files schema exposes accessMode, maxUses, oneTimeAccess, and entryTtlSec and buildFilePreviewGrantOverride pins strictly to one setId', () => {
  const props = previewFilesToolDef.inputSchema.properties as Record<string, any>;
  assert.deepEqual(props.accessMode.enum, ['multi-time', 'one-time', 'owner']);
  assert.equal(props.maxUses.type, 'number');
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

test('preview_files defaults to multi-time no-OAuth, pins grantOverride, returns multiTimeUrl + url + localUrl, and leaks zero filenames/paths', async () => {
  const setId = 'fp_1122334455667788';
  const secretFile = 'C:\\secret_vault\\passport_scan_private.png';
  const secretRejected = 'C:\\secret_vault\\id_card_back.env';
  let capturedMultiTimeBody: Record<string, unknown> | null = null;
  let oneTimeCalled = false;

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
      url: `${TEST_ORIGIN}/?set=${setId}`,
      localUrl: `${TEST_LAN_ORIGIN}/ui/assist-file-preview/?lt=tok123&set=${setId}`,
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
    postMultiTimeUrl: async (body) => {
      capturedMultiTimeBody = body;
      return {
        status: 200,
        body: {
          success: true,
          data: {
            linkId: 'lnk_preview123',
            url: `${TEST_ORIGIN}/auth/app-callback?code=mte_xyz&returnTo=%2F%3Fset%3D${setId}`,
            expiresAt: '2026-12-30T02:00:00.000Z',
            ttlSec: DEFAULT_MULTI_TIME_ENTRY_TTL_SEC,
            maxUses: DEFAULT_MULTI_TIME_MAX_USES,
            singleUse: false,
          },
        },
      };
    },
    postOneTimeUrl: async () => {
      oneTimeCalled = true;
      return { status: 200, body: { success: true, data: {} } };
    },
  });

  const result = await handler({ paths: [secretFile, secretRejected] });
  const text = result.content[0].text;
  assert.equal(result.isError, undefined);
  assert.equal(oneTimeCalled, false);

  assert.deepEqual(capturedMultiTimeBody, {
    uiId: FILE_PREVIEW_UI_ID,
    params: { set: setId },
    ttlSec: DEFAULT_MULTI_TIME_ENTRY_TTL_SEC,
    maxUses: DEFAULT_MULTI_TIME_MAX_USES,
    grantOverride: buildFilePreviewGrantOverride(setId),
  });

  assert.ok(text.includes(`multiTimeUrl: ${TEST_ORIGIN}/auth/app-callback?code=mte_xyz`));
  assert.match(text, /maxUses=10/);
  assert.match(text, /linkId=lnk_preview123/);
  assert.ok(text.includes(`url: ${TEST_ORIGIN}/?set=${setId}`));
  assert.ok(text.includes(`localUrl (LAN): ${TEST_LAN_ORIGIN}/ui/assist-file-preview/?lt=tok123&set=${setId}`));

  // Zero original filenames or disk paths in response text
  assert.equal(text.includes('passport_scan_private'), false);
  assert.equal(text.includes('id_card_back'), false);
  assert.equal(text.includes('secret_vault'), false);
  assert.equal(text.includes(secretFile), false);
  assert.equal(text.includes(secretRejected), false);
});

test('preview_files falls back multi-time 404 -> one-time -> OAuth url and skips minting on owner / oneTimeAccess=false', async () => {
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
    url: `${TEST_ORIGIN}/?set=${setId}`,
    localUrl: `${TEST_LAN_ORIGIN}/ui/assist-file-preview/?lt=tok456&set=${setId}`,
    items: [
      { itemId: 'it_112233445566', index: 1, label: 'Image 1', ext: '.png', kind: 'image', mime: 'image/png', size: 1024 },
    ],
  };

  // Multi-time 404 -> falls back cleanly to one-time entry
  const fallbackToOneTime = createPreviewFilesHandler({
    postPreviewSet: async () => basePreview,
    postMultiTimeUrl: async () => ({ status: 404, body: { success: false, error: 'Not Found' } }),
    postOneTimeUrl: async () => ({
      status: 200,
      body: {
        success: true,
        data: {
          url: `${TEST_ORIGIN}/auth/app-callback?code=ote_fb&returnTo=%2F%3Fset%3D${setId}`,
          expiresAt: '2026-12-30T01:05:00.000Z',
          ttlSec: DEFAULT_ONE_TIME_ENTRY_TTL_SEC,
          singleUse: true,
        },
      },
    }),
  });
  const resFbOt = await fallbackToOneTime({ paths: ['C:\\tmp\\img.png'] });
  assert.equal(resFbOt.isError, undefined);
  assert.match(resFbOt.content[0].text, /falling back to one-time entry/);
  assert.ok(resFbOt.content[0].text.includes(`oneTimeUrl: ${TEST_ORIGIN}/auth/app-callback?code=ote_fb`));

  // Both 404 -> falls back to standard OAuth url
  const fallbackBoth = createPreviewFilesHandler({
    postPreviewSet: async () => basePreview,
    postMultiTimeUrl: async () => ({ status: 404, body: { success: false, error: 'Not Found' } }),
    postOneTimeUrl: async () => ({ status: 404, body: { success: false, error: 'Not Found' } }),
  });
  const res404 = await fallbackBoth({ paths: ['C:\\tmp\\img.png'], entryTtlSec: 180 });
  assert.equal(res404.isError, undefined);
  assert.match(res404.content[0].text, /404/);
  assert.match(res404.content[0].text, /falling back to standard OAuth url/);
  assert.ok(res404.content[0].text.includes(`url: ${TEST_ORIGIN}/?set=${setId}`));

  // oneTimeAccess: false (legacy) skips minting entirely
  let called = false;
  const skipHandler = createPreviewFilesHandler({
    postPreviewSet: async () => basePreview,
    postMultiTimeUrl: async () => {
      called = true;
      return { status: 200, body: { success: true, data: {} } };
    },
    postOneTimeUrl: async () => {
      called = true;
      return { status: 200, body: { success: true, data: {} } };
    },
  });
  const resSkip = await skipHandler({ paths: ['C:\\tmp\\img.png'], oneTimeAccess: false });
  assert.equal(called, false);
  assert.equal(resSkip.content[0].text.includes('multiTimeUrl:'), false);
  assert.equal(resSkip.content[0].text.includes('oneTimeUrl:'), false);
  assert.ok(resSkip.content[0].text.includes(`url: ${TEST_ORIGIN}/?set=${setId}`));
});
