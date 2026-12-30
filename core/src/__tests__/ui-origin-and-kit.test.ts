import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';

import {
  NEUTRAL_CONVERSATION_TITLE,
  buildSurfaceReturnUrl,
  sanitizeOriginContext,
  sanitizeOriginText,
  sanitizeReturnUrl,
} from '../ui-pages/origin';
import { FilePreviewStore } from '../file-preview/store';
import { PreviewHandoffStore } from '../file-preview/handoff';
import { createFilePreviewRoutes } from '../routes/core/file-preview.routes';
import {
  buildFilePreviewGrantOverride,
  createPreviewFilesHandler,
} from '../mcp-server/tools/file-preview';
import type { ParsedRequest, RouteContext } from '../routes/index';

// 1x1 valid PNG
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d49444154789c6360f8cf000000040001c79c73110000000049454e44ae426082',
  'hex',
);

function makeTempPng(): { dir: string; file: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-origin-test-'));
  const file = path.join(dir, 'sample-photo.png');
  fs.writeFileSync(file, TINY_PNG);
  return {
    dir,
    file,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('sanitizeOriginText strips emails, disk paths, secrets, and raw UUIDs', () => {
  const dirty =
    'Review C:\\Users\\alice\\secret.png and /Users/bob/Desktop/shot.jpg from alice@example.com ' +
    'with sk-1234567890abcdef1234 and fpc_secretcode1234567890 for 550e8400-e29b-41d4-a716-446655440000';
  const clean = sanitizeOriginText(dirty, 200);
  assert.doesNotMatch(clean, /alice@example\.com/i);
  assert.doesNotMatch(clean, /C:\\Users/i);
  assert.doesNotMatch(clean, /\/Users\/bob/i);
  assert.doesNotMatch(clean, /sk-123456/);
  assert.doesNotMatch(clean, /fpc_secretcode/);
  assert.doesNotMatch(clean, /550e8400-e29b-41d4-a716-446655440000/i);
  assert.match(clean, /Review/);
});

test('sanitizeReturnUrl allows safe https/localhost links and rejects unsafe schemes or creds', () => {
  assert.equal(
    sanitizeReturnUrl('https://gemini.google.com/app/a6101f00b138eaf9?token=abc&tab=1'),
    'https://gemini.google.com/app/a6101f00b138eaf9?tab=1',
  );
  assert.equal(
    sanitizeReturnUrl('http://localhost:3000/chat/123?lt=secret&view=compact'),
    'http://localhost:3000/chat/123?view=compact',
  );
  assert.equal(sanitizeReturnUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeReturnUrl('data:text/html,<h1>x</h1>'), undefined);
  assert.equal(sanitizeReturnUrl('file:///C:/Users/alice/index.html'), undefined);
  assert.equal(sanitizeReturnUrl('http://example.com/insecure'), undefined);
  assert.equal(sanitizeReturnUrl('https://user:pass@gemini.google.com/app/123'), undefined);
});

test('sanitizeOriginContext enforces strictExternalShare and isolates internal keys', () => {
  const normal = sanitizeOriginContext(
    {
      surface: 'gemini-web',
      conversationTitle: 'Landing page hero review for alice@example.com',
      taskTitle: 'Hero QA C:\\secret\\path.png',
      aiIntent: 'Mark any misaligned buttons and pick the sharpest candidate.',
      turnLabel: 'Turn 4',
      returnUrl: 'https://gemini.google.com/app/a6101f00b138eaf9',
      conversationKey: 'gemini-web:c_a6101f00b138eaf9',
      taskId: 'gt_38033a65',
    },
    { nowMs: 1700000000000 },
  );

  assert.equal(normal.origin.surface, 'gemini-web');
  assert.equal(normal.origin.conversationTitle, 'Landing page hero review for');
  assert.equal(normal.origin.taskTitle, 'Hero QA');
  assert.equal(normal.origin.handoffStatus, 'waiting_for_user');
  assert.equal(normal.origin.returnUrl, 'https://gemini.google.com/app/a6101f00b138eaf9');
  assert.equal(normal.internal.conversationKey, 'gemini-web:c_a6101f00b138eaf9');
  assert.equal(normal.internal.taskId, 'gt_38033a65');
  assert.equal('conversationKey' in normal.origin, false);
  assert.equal('taskId' in normal.origin, false);

  const strict = sanitizeOriginContext(
    {
      surface: 'gemini-web',
      conversationTitle: 'Confidential Q4 Deck',
      taskTitle: 'Internal Task',
      aiIntent: 'Approve slide 2 layout.',
      returnUrl: 'https://gemini.google.com/app/a6101f00b138eaf9',
      strictExternalShare: true,
    },
    { nowMs: 1700000000000 },
  );
  assert.equal(strict.origin.conversationTitle, NEUTRAL_CONVERSATION_TITLE);
  assert.equal(strict.origin.taskTitle, undefined);
  assert.equal(strict.origin.returnUrl, undefined);
  assert.equal(strict.origin.aiIntent, 'Approve slide 2 layout.');
});

test('buildSurfaceReturnUrl produces canonical safe deep links', () => {
  assert.equal(
    buildSurfaceReturnUrl('gemini-web', 'c_a6101f00b138eaf9'),
    'https://gemini.google.com/app/a6101f00b138eaf9',
  );
  assert.equal(
    buildSurfaceReturnUrl('claude-ai', 'chat_12345678'),
    'https://claude.ai/chat/chat_12345678',
  );
  assert.equal(buildSurfaceReturnUrl('claude-code', 'local-session'), undefined);
});

test('FilePreviewStore + PreviewHandoffStore lifecycle transitions and reverse conversation index', async () => {
  let now = 1_700_000_000_000;
  const store = new FilePreviewStore(() => now);
  const handoffStore = new PreviewHandoffStore(() => now);
  const tmp = makeTempPng();

  try {
    // Backward-compatible set without origin
    const legacy = await store.createSet({ paths: [tmp.file], title: 'Legacy Set' });
    assert.equal(legacy.set.origin, undefined);

    // Set with origin provenance
    const created = await store.createSet({
      paths: [tmp.file],
      title: 'Candidate Review',
      ttlSec: 300,
      origin: {
        surface: 'gemini-web',
        conversationTitle: 'Photo Curation',
        taskTitle: 'Select Hero',
        aiIntent: 'Pick top 1 image and mark any artifacts.',
        returnUrl: 'https://gemini.google.com/app/a6101f00b138eaf9',
        conversationKey: 'gemini-web:c_a6101f00b138eaf9',
        taskId: 'gt_38033a65',
      },
    });

    assert.equal(created.set.origin?.handoffStatus, 'waiting_for_user');
    assert.equal(JSON.stringify(created.set).includes('conversationKey'), false);
    assert.equal(JSON.stringify(created.set).includes('gt_38033a65'), false);

    // Reverse index lookup by conversationKey and taskId
    const byConv = store.listSetsByOrigin({ conversationKey: 'gemini-web:c_a6101f00b138eaf9' });
    assert.equal(byConv.length, 1);
    assert.equal(byConv[0].setId, created.set.setId);
    assert.equal(byConv[0].origin?.handoffStatus, 'waiting_for_user');

    const byTask = store.listSetsByOrigin({ taskId: 'gt_38033a65' });
    assert.equal(byTask.length, 1);

    // Handoff creation transitions status -> handoff_ready
    const ho = handoffStore.createHandoff(
      {
        setId: created.set.setId,
        prompt: 'Looks great!',
        items: [{ itemId: created.set.items[0].itemId }],
      },
      store,
    );
    assert.equal(store.getSet(created.set.setId)?.origin?.handoffStatus, 'handoff_ready');

    // Handoff consume transitions status -> consumed_by_ai
    await handoffStore.consumeHandoff(ho.code, { includeAnnotatedOverlay: false }, store);
    assert.equal(store.getSet(created.set.setId)?.origin?.handoffStatus, 'consumed_by_ai');

    // Advance clock past TTL -> set expires and is retained in expiredOriginIndex
    now += 301_000;
    assert.equal(store.getSet(created.set.setId), null);
    assert.equal(store.listSetsByOrigin({ conversationKey: 'gemini-web:c_a6101f00b138eaf9' }).length, 0);

    const withExpired = store.listSetsByOrigin({
      conversationKey: 'gemini-web:c_a6101f00b138eaf9',
      includeExpired: true,
    });
    assert.equal(withExpired.length, 1);
    assert.equal(withExpired[0].origin?.handoffStatus, 'expired');
  } finally {
    store.dispose();
    handoffStore.dispose();
    tmp.cleanup();
  }
});

test('file-preview routes accept origin/aiIntent and support reverse-index filtering', async () => {
  const store = new FilePreviewStore();
  const handoffStore = new PreviewHandoffStore();
  const tmp = makeTempPng();

  try {
    const routes = createFilePreviewRoutes({} as RouteContext, {
      store,
      handoffStore,
      resolveUrls: async (setId) => ({ url: `https://ui.example.test/?set=${setId}`, localUrl: null }),
    });
    const postSets = routes.find((r) => r.method === 'POST' && r.pattern.test('/file-preview/sets'))!;
    const getSets = routes.find((r) => r.method === 'GET' && r.pattern.test('/file-preview/sets'))!;
    const getOne = routes.find((r) => r.method === 'GET' && r.pattern.test('/file-preview/sets/fp_abc'))!;

    const createRes = (await postSets.handler({
      method: 'POST',
      path: '/file-preview/sets',
      params: {},
      query: {},
      headers: {},
      body: {
        paths: [tmp.file],
        title: 'Route Origin Test',
        aiIntent: 'Check lighting on Image 1.',
        origin: {
          surface: 'antigravity',
          conversationTitle: 'Lighting QA /Users/dev/secret.png',
          conversationKey: 'antigravity:sess-1',
        },
      },
    } as unknown as ParsedRequest)) as { success: boolean; data: { setId: string; origin?: { surface: string; conversationTitle: string; aiIntent?: string } } };

    assert.equal(createRes.success, true);
    assert.equal(createRes.data.origin?.surface, 'antigravity');
    assert.equal(createRes.data.origin?.conversationTitle, 'Lighting QA');
    assert.equal(createRes.data.origin?.aiIntent, 'Check lighting on Image 1.');

    const getRes = (await getOne.handler({
      method: 'GET',
      path: `/file-preview/sets/${createRes.data.setId}`,
      params: { setId: createRes.data.setId },
      query: {},
      headers: {},
    } as unknown as ParsedRequest)) as { success: boolean; data: Record<string, unknown> };

    assert.equal(getRes.success, true);
    const json = JSON.stringify(getRes.data);
    assert.equal(json.includes('/Users/dev/secret.png'), false);
    assert.equal(json.includes('antigravity:sess-1'), false);

    const listRes = (await getSets.handler({
      method: 'GET',
      path: '/file-preview/sets',
      params: {},
      query: { conversationKey: 'antigravity:sess-1' },
      headers: {},
    } as unknown as ParsedRequest)) as { success: boolean; data: { sets: Array<{ setId: string }> } };

    assert.equal(listRes.success, true);
    assert.equal(listRes.data.sets.length, 1);
    assert.equal(listRes.data.sets[0].setId, createRes.data.setId);
  } finally {
    store.dispose();
    handoffStore.dispose();
    tmp.cleanup();
  }
});

test('preview_files MCP tool merges auto-populated caller origin with explicit aiIntent/origin and keeps exact-leaf grants', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  let capturedGrantOverride: unknown = null;

  const handler = createPreviewFilesHandler({
    resolveCallerOrigin: async () => ({
      surface: 'gemini-web',
      conversationTitle: 'Auto Chat Title',
      conversationKey: 'gemini-web:c_12345678',
      returnUrl: 'https://gemini.google.com/app/12345678',
    }),
    postPreviewSet: async (body) => {
      capturedBody = body;
      return {
        setId: 'fp_test1234',
        title: 'Review',
        createdAt: '2026-12-29T00:00:00.000Z',
        expiresAt: '2026-12-29T00:30:00.000Z',
        ttlSec: 1800,
        count: 1,
        kinds: { image: 1 },
        uiId: 'assist-file-preview',
        url: 'https://ui.langmart.ai/u/test/?set=fp_test1234',
        localUrl: null,
        origin: {
          surface: 'gemini-web',
          conversationTitle: 'Auto Chat Title',
          aiIntent: 'Circle any defects.',
          createdAt: 1700000000000,
          returnUrl: 'https://gemini.google.com/app/12345678',
          handoffStatus: 'waiting_for_user',
        },
        items: [
          { itemId: 'it_1', index: 1, label: 'Image 1', ext: '.png', kind: 'image', mime: 'image/png', size: 120 },
        ],
      };
    },
    postOneTimeUrl: async (body) => {
      capturedGrantOverride = body.grantOverride;
      return {
        status: 200,
        body: { success: true, data: { url: 'https://ui.langmart.ai/ot/abc', expiresAt: '2026-12-29T00:05:00.000Z', ttlSec: 300 } },
      };
    },
  });

  const res = await handler({
    paths: ['C:\\fake\\img.png'],
    title: 'Review',
    aiIntent: 'Circle any defects.',
  });

  assert.equal(res.isError, undefined);
  assert.ok(capturedBody);
  const sentOrigin = (capturedBody as { origin?: Record<string, unknown> }).origin;
  assert.equal(sentOrigin?.surface, 'gemini-web');
  assert.equal(sentOrigin?.conversationTitle, 'Auto Chat Title');
  assert.equal(sentOrigin?.aiIntent, 'Circle any defects.');

  // Verify exact 4 leaf grants are preserved
  assert.deepEqual(capturedGrantOverride, buildFilePreviewGrantOverride('fp_test1234'));
  const text = (res.content[0] as { text?: string }).text || '';
  assert.match(text, /origin: gemini-web — Auto Chat Title \[waiting_for_user\]/);
  assert.match(text, /aiIntent: Circle any defects\./);
});

test('lmui-kit shared assets are byte-identical in assist-file-preview and pure helpers work', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const sharedJs = fs.readFileSync(path.join(repoRoot, 'ui-apps', '_shared', 'lmui-kit.js'), 'utf8');
  const paneJs = fs.readFileSync(path.join(repoRoot, 'ui-apps', 'assist-file-preview', 'assets', 'lmui-kit.js'), 'utf8');
  const sharedCss = fs.readFileSync(path.join(repoRoot, 'ui-apps', '_shared', 'lmui-kit.css'), 'utf8');
  const paneCss = fs.readFileSync(path.join(repoRoot, 'ui-apps', 'assist-file-preview', 'assets', 'lmui-kit.css'), 'utf8');

  assert.equal(paneJs, sharedJs, 'assist-file-preview/assets/lmui-kit.js must match ui-apps/_shared/lmui-kit.js');
  assert.equal(paneCss, sharedCss, 'assist-file-preview/assets/lmui-kit.css must match ui-apps/_shared/lmui-kit.css');

  // Execute lmui-kit.js in an isolated VM context and test pure helpers
  const sandbox: Record<string, unknown> = { URL };
  sandbox.window = sandbox;
  vm.runInNewContext(sharedJs, sandbox);
  const kit = sandbox.lmuiKit as {
    formatHandoffTarget: (o: unknown) => string;
    formatHandoffHeading: (o: unknown) => string;
    computeTtlState: (exp: number, now: number) => { expired: boolean; warning: boolean; label: string };
    safeReturnUrl: (u: string) => string;
  };

  assert.equal(
    kit.formatHandoffTarget({ surface: 'gemini-web', conversationTitle: 'Design Review' }),
    'Gemini Web — Design Review',
  );
  assert.equal(
    kit.formatHandoffHeading({ surface: 'gemini-web', conversationTitle: 'Design Review' }),
    'Ready for Gemini Web — Design Review',
  );

  const now = 1_700_000_000_000;
  const okTtl = kit.computeTtlState(now + 600_000, now);
  assert.equal(okTtl.expired, false);
  assert.equal(okTtl.warning, false);

  const warnTtl = kit.computeTtlState(now + 120_000, now);
  assert.equal(warnTtl.expired, false);
  assert.equal(warnTtl.warning, true);

  const expTtl = kit.computeTtlState(now - 1000, now);
  assert.equal(expTtl.expired, true);
  assert.equal(expTtl.label, 'Expired');

  assert.equal(kit.safeReturnUrl('javascript:alert(1)'), '');
  assert.equal(kit.safeReturnUrl('https://gemini.google.com/app/12345678'), 'https://gemini.google.com/app/12345678');
});
