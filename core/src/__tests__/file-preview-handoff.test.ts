import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { FilePreviewStore, FilePreviewError } from '../file-preview/store';
import {
  PreviewHandoffStore,
  validateAnnotations,
  DEFAULT_HANDOFF_TTL_SEC,
} from '../file-preview/handoff';
import { renderAnnotatedOverlay } from '../file-preview/overlay';
import { createFilePreviewRoutes } from '../routes/core/file-preview.routes';
import { formatConsumedHandoffResult } from '../mcp-server/tools/file-preview';

function makeTempDir(prefix = 'lm-fp-ho-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeReq(overrides: Record<string, unknown> = {}): any {
  return {
    method: 'POST',
    path: '/',
    params: {},
    query: {},
    headers: {},
    body: undefined,
    ...overrides,
  };
}

async function makeTestPng(width = 160, height = 120): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 20, g: 40, b: 80, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  return Buffer.concat([len, t, data, crc]);
}

test('validateAnnotations accepts normalized rect/point/lasso and rejects out-of-range coords', () => {
  const valid = validateAnnotations([
    { index: 1, kind: 'rect', bbox: [0.1, 0.2, 0.5, 0.4], note: 'Check button' },
    { index: 2, kind: 'point', points: [[0.5, 0.5]], note: 'Center spot' },
    { index: 3, kind: 'lasso', points: [[0.1, 0.1], [0.4, 0.1], [0.3, 0.5]] },
  ]);
  assert.equal(valid.length, 3);
  assert.equal(valid[0].note, 'Check button');
  assert.deepEqual(valid[1].points, [[0.5, 0.5]]);

  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'rect', bbox: [-0.1, 0.2, 0.5, 0.4] }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'rect', bbox: [0.6, 0.2, 0.6, 0.4] }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'rect', bbox: [0.1, 0.2, 0, 0.4] }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'point', points: [[1.2, 0.5]] }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'lasso', points: [[0.1, 0.1]] }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
  assert.throws(
    () => validateAnnotations([{ index: 1, kind: 'circle' as any }]),
    (e: unknown) => e instanceof FilePreviewError && e.code === 'INVALID_ANNOTATION',
  );
});

test('renderAnnotatedOverlay composites numbered shapes onto PNG buffer in memory', async () => {
  const basePng = await makeTestPng(200, 150);
  const overlay = await renderAnnotatedOverlay(basePng, [
    { index: 1, kind: 'rect', bbox: [0.1, 0.1, 0.4, 0.4], note: 'Region A' },
    { index: 2, kind: 'point', points: [[0.75, 0.25]] },
    { index: 3, kind: 'lasso', points: [[0.2, 0.6], [0.5, 0.65], [0.4, 0.9], [0.15, 0.85]] },
  ]);

  assert.equal(overlay.mime, 'image/png');
  assert.equal(overlay.width, 200);
  assert.equal(overlay.height, 150);
  assert.ok(overlay.buffer.length > 0);
  assert.equal(Buffer.compare(basePng, overlay.buffer) !== 0, true);
  const meta = await sharp(overlay.buffer).metadata();
  assert.equal(meta.width, 200);
  assert.equal(meta.height, 150);
  assert.equal(meta.exif, undefined);
});

test('PreviewHandoffStore enforces atomic one-time consumption, replay 410, expiry 410, and unknown 404', async () => {
  const dir = makeTempDir('secret-ho-dir-');
  let now = 1_700_000_000_000;
  const previewStore = new FilePreviewStore(() => now);
  const handoffStore = new PreviewHandoffStore(() => now);

  try {
    const basePng = await makeTestPng(120, 90);
    const secretFile = path.join(dir, 'super_secret_name_999.png');
    fs.writeFileSync(secretFile, basePng);

    const { set } = await previewStore.createSet({ items: [{ path: secretFile, label: 'Image A' }] });
    const itemId = set.items[0].itemId;

    // Unknown code -> 404
    await assert.rejects(
      () => handoffStore.consumeHandoff('fpc_does_not_exist_123456', {}, previewStore),
      (e: unknown) => e instanceof FilePreviewError && e.code === 'CODE_NOT_FOUND' && e.httpStatus === 404,
    );

    // Mint handoff
    const created = handoffStore.createHandoff(
      {
        setId: set.setId,
        prompt: 'What is in box #1?',
        items: [
          {
            itemId,
            annotations: [{ index: 1, kind: 'rect', bbox: [0.1, 0.1, 0.5, 0.5], note: 'Inspect this' }],
          },
        ],
      },
      previewStore,
    );

    assert.match(created.code, /^fpc_[A-Za-z0-9_-]{24}$/);
    assert.equal(created.ttlSec, DEFAULT_HANDOFF_TTL_SEC);
    assert.equal(created.itemCount, 1);
    assert.ok(created.handoffText.includes('What is in box #1?'));
    assert.ok(created.handoffText.includes(`[lm-preview-handoff code=${created.code}]`));
    assert.equal(created.handoffText.includes('super_secret_name_999'), false);
    assert.equal(created.handoffText.includes(dir), false);

    // Concurrent consumption: exactly one wins, the other fails closed with 410 CODE_CONSUMED
    const results = await Promise.allSettled([
      handoffStore.consumeHandoff(created.code, {}, previewStore),
      handoffStore.consumeHandoff(created.code, {}, previewStore),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof FilePreviewError);
    assert.equal(rejected[0].reason.code, 'CODE_CONSUMED');
    assert.equal(rejected[0].reason.httpStatus, 410);

    // Replay -> 410 CODE_CONSUMED
    await assert.rejects(
      () => handoffStore.consumeHandoff(created.code, {}, previewStore),
      (e: unknown) => e instanceof FilePreviewError && e.code === 'CODE_CONSUMED' && e.httpStatus === 410,
    );

    // Expiry -> 410 CODE_EXPIRED
    const expiring = handoffStore.createHandoff(
      { setId: set.setId, prompt: 'Soon expired', items: [{ itemId }], ttlSec: 60 },
      previewStore,
    );
    now += 61_000;
    await assert.rejects(
      () => handoffStore.consumeHandoff(expiring.code, {}, previewStore),
      (e: unknown) => e instanceof FilePreviewError && e.code === 'CODE_EXPIRED' && e.httpStatus === 410,
    );
  } finally {
    handoffStore.dispose();
    previewStore.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file-preview handoff routes + MCP formatConsumedHandoffResult preserve zero-leak and multimodal image blocks', async () => {
  const dir = makeTempDir('private-route-dir-');
  const previewStore = new FilePreviewStore();
  const handoffStore = new PreviewHandoffStore();
  const routes = createFilePreviewRoutes({} as any, {
    store: previewStore,
    handoffStore,
    resolveUrls: async (setId) => ({ url: `https://ui.example/${setId}`, localUrl: null }),
  });

  const find = (method: string, routePath: string) =>
    routes.find((r) => r.method === method && r.pattern.test(routePath))!;

  try {
    const rawPng = await makeTestPng(180, 120);
    const metaSecret = 'EMBEDDED_SECRET_PATH_XYZ';
    const pngWithMeta = Buffer.concat([
      rawPng.subarray(0, 33),
      makePngChunk('tEXt', Buffer.from(`Comment\0${metaSecret}`, 'utf8')),
      rawPng.subarray(33),
    ]);
    const filePath = path.join(dir, 'passport_scan_secret.png');
    fs.writeFileSync(filePath, pngWithMeta);

    const { set } = await previewStore.createSet({ items: [{ path: filePath, label: 'Proof 1' }] });
    const itemId = set.items[0].itemId;

    // Foreign itemId must be rejected
    const badItemRes = (await find('POST', `/file-preview/sets/${set.setId}/handoff`).handler(
      makeFakeReq({ params: { setId: set.setId }, body: { prompt: 'x', items: [{ itemId: 'it_foreign' }] } }),
      {} as any,
    )) as any;
    assert.equal(badItemRes.success, false);
    assert.equal(badItemRes.httpStatus, 404);
    assert.equal(badItemRes.error.code, 'ITEM_UNAVAILABLE');

    // Create valid handoff via pane route
    const hoRes = (await find('POST', `/file-preview/sets/${set.setId}/handoff`).handler(
      makeFakeReq({
        params: { setId: set.setId },
        body: {
          prompt: 'Verify region #1',
          items: [
            {
              itemId,
              annotations: [{ index: 1, kind: 'rect', bbox: [0.2, 0.2, 0.3, 0.3], note: 'Header area' }],
            },
          ],
        },
      }),
      {} as any,
    )) as any;
    assert.equal(hoRes.success, true);
    const code = hoRes.data.code;
    assert.match(code, /^fpc_/);

    // Consume via internal route
    const consumeRes = (await find('POST', '/file-preview/handoff/consume').handler(
      makeFakeReq({ body: { code, includeAnnotatedOverlay: true, includeOriginal: true } }),
      {} as any,
    )) as any;
    assert.equal(consumeRes.success, true);
    const payload = consumeRes.data;
    assert.equal(payload.items.length, 1);
    assert.ok(payload.items[0].annotatedBase64);
    assert.ok(payload.items[0].originalBase64);

    // Verify metadata was stripped from original image returned in consume
    const origBuf = Buffer.from(payload.items[0].originalBase64, 'base64');
    assert.equal(origBuf.includes(Buffer.from(metaSecret, 'utf8')), false);

    // Replay via route -> 410 CODE_CONSUMED
    const replayRes = (await find('POST', '/file-preview/handoff/consume').handler(
      makeFakeReq({ body: { code } }),
      {} as any,
    )) as any;
    assert.equal(replayRes.success, false);
    assert.equal(replayRes.httpStatus, 410);
    assert.equal(replayRes.error.code, 'CODE_CONSUMED');

    // Verify MCP multimodal formatting
    const mcpResult = formatConsumedHandoffResult(payload);
    const textBlocks = mcpResult.content.filter((c) => c.type === 'text');
    const imageBlocks = mcpResult.content.filter((c) => c.type === 'image');
    assert.equal(imageBlocks.length, 2); // annotated overlay + clean original
    assert.equal(imageBlocks[0].mimeType, 'image/png');
    assert.ok(imageBlocks[0].data && imageBlocks[0].data.length > 0);
    const joinedText = textBlocks.map((b) => b.text || '').join('\n');
    assert.ok(joinedText.includes('Verify region #1'));
    assert.ok(joinedText.includes('Proof 1'));
    assert.ok(joinedText.includes('Header area'));
    assert.ok(joinedText.includes('bbox=[0.2, 0.2, 0.3, 0.3]'));
    assert.equal(joinedText.includes('passport_scan_secret'), false);
    assert.equal(joinedText.includes(dir), false);
  } finally {
    handoffStore.dispose();
    previewStore.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
