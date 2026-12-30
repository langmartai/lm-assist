import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  FilePreviewStore,
  FilePreviewError,
  classifyFile,
  extFromMime,
  sanitizedDownloadFilename,
  probeImageDimensions,
  MIN_TTL_SEC,
  MAX_TTL_SEC,
} from '../file-preview/store';
import { stripImageMetadata } from '../file-preview/strip-metadata';
import { createFilePreviewRoutes } from '../routes/core/file-preview.routes';

// Minimal valid 1x1 PNG buffer (67 bytes)
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Minimal GIF89a header claiming 12x34
const GIF_12X34 = Buffer.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x0c, 0x00, 0x22, 0x00, 0x00, 0x00, 0x00,
]);

function makeTempDir(prefix = 'lm-fp-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeReq(overrides: Record<string, unknown> = {}): any {
  return {
    method: 'GET',
    path: '/',
    params: {},
    query: {},
    headers: {},
    body: undefined,
    ...overrides,
  };
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); // dummy CRC for parser tests
  return Buffer.concat([len, t, data, crc]);
}

function makeJpegWithMetadata(secret: string): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0Payload = Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'binary');
  const app0 = Buffer.alloc(4 + app0Payload.length);
  app0[0] = 0xff; app0[1] = 0xe0; app0.writeUInt16BE(app0Payload.length + 2, 2); app0Payload.copy(app0, 4);

  const exifPayload = Buffer.from(`Exif\0\0${secret}`, 'utf8');
  const app1 = Buffer.alloc(4 + exifPayload.length);
  app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(exifPayload.length + 2, 2); exifPayload.copy(app1, 4);

  const comPayload = Buffer.from(`comment:${secret}`, 'utf8');
  const com = Buffer.alloc(4 + comPayload.length);
  com[0] = 0xff; com[1] = 0xfe; com.writeUInt16BE(comPayload.length + 2, 2); comPayload.copy(com, 4);

  const sos = Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, com, sos]);
}

function makeWebpWithMetadata(secret: string): Buffer {
  const vp8xPayload = Buffer.alloc(10);
  vp8xPayload[0] = 0x0c; // EXIF (0x08) | XMP (0x04)
  const vp8x = Buffer.alloc(8 + vp8xPayload.length);
  vp8x.write('VP8X', 0, 'ascii'); vp8x.writeUInt32LE(vp8xPayload.length, 4); vp8xPayload.copy(vp8x, 8);

  const exifData = Buffer.from(`EXIF:${secret}`, 'utf8');
  const exifPad = exifData.length & 1;
  const exif = Buffer.alloc(8 + exifData.length + exifPad);
  exif.write('EXIF', 0, 'ascii'); exif.writeUInt32LE(exifData.length, 4); exifData.copy(exif, 8);

  const xmpData = Buffer.from(`<xmp>${secret}</xmp>`, 'utf8');
  const xmpPad = xmpData.length & 1;
  const xmp = Buffer.alloc(8 + xmpData.length + xmpPad);
  xmp.write('XMP ', 0, 'ascii'); xmp.writeUInt32LE(xmpData.length, 4); xmpData.copy(xmp, 8);

  const vp8Data = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
  const vp8 = Buffer.alloc(8 + vp8Data.length);
  vp8.write('VP8 ', 0, 'ascii'); vp8.writeUInt32LE(vp8Data.length, 4); vp8Data.copy(vp8, 8);

  const body = Buffer.concat([vp8x, exif, xmp, vp8]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii'); riff.writeUInt32LE(4 + body.length, 4); riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

test('classifyFile categorizes common extensions, derives ext from MIME, and treats html as plain text', () => {
  assert.equal(classifyFile('/a/b/photo.PNG').kind, 'image');
  assert.equal(classifyFile('/a/b/photo.PNG').mime, 'image/png');
  assert.equal(classifyFile('/a/b/photo.PNG').ext, '.png');
  assert.equal(classifyFile('/a/b/photo.JPEG').ext, '.jpg');
  assert.equal(classifyFile('/a/b/notes.md').kind, 'markdown');
  assert.equal(classifyFile('/a/b/notes.mdx').ext, '.md');
  assert.equal(classifyFile('/a/b/readme.txt').kind, 'text');
  assert.equal(classifyFile('/a/b/page.html').kind, 'text');
  assert.equal(classifyFile('/a/b/page.html').mime, 'text/plain; charset=utf-8');
  assert.equal(classifyFile('/a/b/page.html').ext, '.txt');
  assert.equal(classifyFile('/a/b/doc.pdf').kind, 'pdf');
  assert.equal(classifyFile('/a/b/blob.secret_ext').kind, 'other');
  assert.equal(classifyFile('/a/b/blob.secret_ext').ext, '.bin');
  assert.equal(extFromMime('image/jpeg'), '.jpg');
  assert.equal(sanitizedDownloadFilename({ index: 1, ext: '.png' }), 'item-01.png');
  assert.equal(sanitizedDownloadFilename({ index: 12, ext: '.jpg' }), 'item-12.jpg');
});

test('probeImageDimensions extracts width and height from PNG and GIF headers', async () => {
  const dir = makeTempDir();
  try {
    const pngPath = path.join(dir, 'pixel.png');
    const gifPath = path.join(dir, 'anim.gif');
    fs.writeFileSync(pngPath, PNG_1X1);
    fs.writeFileSync(gifPath, GIF_12X34);

    assert.deepEqual(await probeImageDimensions(pngPath, '.png'), { width: 1, height: 1 });
    assert.deepEqual(await probeImageDimensions(gifPath, '.gif'), { width: 12, height: 34 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stripImageMetadata removes EXIF/XMP/COM/tEXt/iTXt/eXIf chunks from JPEG, PNG, and WebP', () => {
  const secret = 'C:\\secret_dir\\private_camera_gps_987654';

  const jpegIn = makeJpegWithMetadata(secret);
  const jpegOut = stripImageMetadata(jpegIn, 'image/jpeg');
  assert.equal(jpegOut.includes(Buffer.from(secret, 'utf8')), false);
  assert.equal(jpegOut[0], 0xff);
  assert.equal(jpegOut[1], 0xd8);
  assert.ok(jpegOut.includes(Buffer.from('JFIF', 'ascii')));
  assert.ok(jpegOut.includes(Buffer.from([0xff, 0xda])));

  const pngSig = PNG_1X1.subarray(0, 8);
  const ihdr = PNG_1X1.subarray(8, 33);
  const idat = PNG_1X1.subarray(33, 55);
  const iend = PNG_1X1.subarray(55);
  const pngIn = Buffer.concat([
    pngSig,
    ihdr,
    makePngChunk('tEXt', Buffer.from(`Source\0${secret}`, 'utf8')),
    makePngChunk('iTXt', Buffer.from(`XML\0\0\0\0\0${secret}`, 'utf8')),
    makePngChunk('eXIf', Buffer.from(`Exif\0\0${secret}`, 'utf8')),
    idat,
    iend,
  ]);
  const pngOut = stripImageMetadata(pngIn, 'image/png');
  assert.equal(pngOut.includes(Buffer.from(secret, 'utf8')), false);
  assert.deepEqual(pngOut, PNG_1X1);

  const webpIn = makeWebpWithMetadata(secret);
  const webpOut = stripImageMetadata(webpIn, 'image/webp');
  assert.equal(webpOut.includes(Buffer.from(secret, 'utf8')), false);
  assert.equal(webpOut.toString('ascii', 0, 4), 'RIFF');
  assert.equal(webpOut.toString('ascii', 8, 12), 'WEBP');
  assert.equal(webpOut.readUInt32LE(4), webpOut.length - 8);
  // VP8X flags should have EXIF (0x08) and XMP (0x04) cleared
  assert.equal(webpOut[20] & 0x0c, 0);
});

test('FilePreviewStore creates opaque zero-leak whitelist set, dedupes, rejects dirs/relative/missing', async () => {
  const dir = makeTempDir('secret-folder-xyz-');
  const store = new FilePreviewStore();
  try {
    const imgPath = path.join(dir, 'ultra_private_shot_123.png');
    const mdPath = path.join(dir, 'confidential_notes_456.md');
    fs.writeFileSync(imgPath, PNG_1X1);
    fs.writeFileSync(mdPath, '# hello');

    const { set, rejected } = await store.createSet({
      items: [{ path: imgPath, label: 'Proof A' }],
      paths: [imgPath, mdPath, dir, 'relative/file.txt', path.join(dir, 'missing.png')],
    });

    assert.match(set.setId, /^fp_[0-9a-f]{16}$/);
    // Default title MUST never derive from filename or parent folder
    assert.equal(set.title, 'File Preview');
    assert.equal(set.count, 2);
    assert.equal(set.kinds.image, 1);
    assert.equal(set.kinds.markdown, 1);
    assert.equal(rejected.length, 3);

    const serialized = JSON.stringify(set);
    assert.equal(serialized.includes('ultra_private_shot_123'), false);
    assert.equal(serialized.includes('confidential_notes_456'), false);
    assert.equal(serialized.includes('secret-folder-xyz-'), false);
    assert.equal(serialized.includes(dir), false);

    for (const item of set.items) {
      assert.match(item.itemId, /^it_[0-9a-f]{12}$/);
      assert.equal((item as unknown as Record<string, unknown>).name, undefined);
      assert.equal((item as unknown as Record<string, unknown>).absPath, undefined);
      assert.equal((item as unknown as Record<string, unknown>).path, undefined);
      assert.equal((item as unknown as Record<string, unknown>).mtimeMs, undefined);
    }

    assert.equal(set.items[0].index, 1);
    assert.equal(set.items[0].label, 'Proof A');
    assert.equal(set.items[0].width, 1);
    assert.equal(set.items[0].height, 1);

    assert.equal(set.items[1].index, 2);
    assert.equal(set.items[1].label, 'Item 2');

    const read = await store.readItem(set.setId, set.items[0].itemId);
    assert.deepEqual(read.buffer, PNG_1X1);

    assert.equal(store.getSet(set.setId)?.setId, set.setId);
    assert.equal(store.listSets().length, 1);
    assert.equal(store.deleteSet(set.setId), true);
    assert.equal(store.getSet(set.setId), null);
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FilePreviewStore blocks sensitive credential files and respects allowedKinds', async () => {
  const dir = makeTempDir();
  const store = new FilePreviewStore();
  try {
    const envPath = path.join(dir, '.env');
    const keyPath = path.join(dir, 'server.pem');
    const imgPath = path.join(dir, 'ok.png');
    const txtPath = path.join(dir, 'notes.txt');
    fs.writeFileSync(envPath, 'SECRET=123');
    fs.writeFileSync(keyPath, 'PRIVATE KEY');
    fs.writeFileSync(imgPath, PNG_1X1);
    fs.writeFileSync(txtPath, 'plain text');

    const { set, rejected } = await store.createSet({
      paths: [envPath, keyPath, txtPath, imgPath],
      allowedKinds: ['image'],
    });
    assert.equal(set.count, 1);
    assert.equal(set.items[0].label, 'Image 1');
    assert.equal(set.items[0].index, 1);
    assert.equal(rejected.length, 3);
    assert.ok(rejected.some((r) => r.path === envPath && r.reason.startsWith('blocked:')));
    assert.ok(rejected.some((r) => r.path === keyPath && r.reason.startsWith('blocked:')));
    assert.ok(rejected.some((r) => r.path === txtPath && r.reason.includes('allowedKinds')));

    await assert.rejects(
      () => store.createSet({ paths: [envPath] }),
      (e: unknown) => e instanceof FilePreviewError && e.code === 'NO_VALID_FILES',
    );
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FilePreviewStore enforces TTL clamping and expiry', async () => {
  const dir = makeTempDir();
  let now = 1_700_000_000_000;
  const store = new FilePreviewStore(() => now);
  try {
    const imgPath = path.join(dir, 'ok.png');
    fs.writeFileSync(imgPath, PNG_1X1);

    const low = await store.createSet({ paths: [imgPath], ttlSec: 5 });
    assert.equal(low.set.ttlSec, MIN_TTL_SEC);

    const high = await store.createSet({ paths: [imgPath], ttlSec: 999_999 });
    assert.equal(high.set.ttlSec, MAX_TTL_SEC);

    now += (MIN_TTL_SEC + 1) * 1000;
    assert.equal(store.getSet(low.set.setId), null);
    await assert.rejects(
      () => store.readItem(low.set.setId, low.set.items[0].itemId),
      (e: unknown) => e instanceof FilePreviewError && e.code === 'SET_NOT_FOUND',
    );
    assert.ok(store.getSet(high.set.setId));
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file-preview routes: zero filename/path leakage across JSON, headers, metadata, and error responses', async () => {
  const dir = makeTempDir('top-secret-dir-999-');
  const store = new FilePreviewStore();
  const routes = createFilePreviewRoutes({} as any, {
    store,
    resolveUrls: async (setId) => ({
      url: `https://ui.langmart.ai/assist-file-preview/?set=${setId}`,
      localUrl: `http://10.0.0.5:3849/ui/assist-file-preview/?set=${setId}`,
    }),
  });

  const find = (method: string, routePath: string) =>
    routes.find((r) => r.method === method && r.pattern.test(routePath))!;

  try {
    const secretName = 'my_private_passport_scan_777';
    const embeddedSecret = 'embedded_exif_path_888';
    const pngWithMeta = Buffer.concat([
      PNG_1X1.subarray(0, 33),
      makePngChunk('tEXt', Buffer.from(`Comment\0${embeddedSecret}`, 'utf8')),
      PNG_1X1.subarray(33),
    ]);
    const pngPath = path.join(dir, `${secretName}.png`);
    const svgPath = path.join(dir, 'secret_vector_555.svg');
    fs.writeFileSync(pngPath, pngWithMeta);
    fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    // POST /file-preview/sets (caller omits title -> defaults to "File Preview")
    const createRes = (await find('POST', '/file-preview/sets').handler(
      makeFakeReq({ method: 'POST', body: { paths: [pngPath, svgPath] } }),
      {} as any,
    )) as any;
    assert.equal(createRes.success, true);
    assert.equal(createRes.data.title, 'File Preview');
    assert.equal(createRes.data.uiId, 'assist-file-preview');
    assert.match(createRes.data.url, /https:\/\/ui\.langmart\.ai\/assist-file-preview\/\?set=fp_/);
    const setId = createRes.data.setId;
    const pngId = createRes.data.items[0].itemId;
    const svgId = createRes.data.items[1].itemId;

    // GET /file-preview/sets/:setId — zero substrings of filename or dir
    const getRes = (await find('GET', `/file-preview/sets/${setId}`).handler(
      makeFakeReq({ params: { setId } }),
      {} as any,
    )) as any;
    assert.equal(getRes.success, true);
    const getJson = JSON.stringify(getRes);
    assert.equal(getJson.includes(secretName), false);
    assert.equal(getJson.includes('secret_vector_555'), false);
    assert.equal(getJson.includes('top-secret-dir-999-'), false);
    assert.equal(getJson.includes(dir), false);

    // GET /file-preview/sets/:setId/items/:itemId (inline PNG)
    const itemRes = (await find('GET', `/file-preview/sets/${setId}/items/${pngId}`).handler(
      makeFakeReq({ params: { setId, itemId: pngId }, query: {} }),
      {} as any,
    )) as any;
    assert.equal(itemRes.success, true);
    assert.equal(itemRes.binary, true);
    assert.equal(itemRes.data.includes(Buffer.from(embeddedSecret, 'utf8')), false);
    assert.deepEqual(itemRes.data, PNG_1X1);
    assert.equal(itemRes.headers['Content-Type'], 'image/png');
    assert.equal(itemRes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(itemRes.headers['Content-Disposition'], 'inline');
    assert.equal(itemRes.headers['ETag'], undefined);
    const hdrJson = JSON.stringify(itemRes.headers);
    assert.equal(hdrJson.includes(secretName), false);
    assert.equal(hdrJson.includes('top-secret-dir-999-'), false);

    // GET with download=1 -> forced sanitized filename item-01.png
    const dlRes = (await find('GET', `/file-preview/sets/${setId}/items/${pngId}`).handler(
      makeFakeReq({ params: { setId, itemId: pngId }, query: { download: '1' } }),
      {} as any,
    )) as any;
    assert.equal(dlRes.headers['Content-Disposition'], 'attachment; filename="item-01.png"');

    // SVG gets strict CSP and sanitized item-02.svg
    const svgRes = (await find('GET', `/file-preview/sets/${setId}/items/${svgId}`).handler(
      makeFakeReq({ params: { setId, itemId: svgId }, query: { download: '1' } }),
      {} as any,
    )) as any;
    assert.equal(svgRes.headers['Content-Security-Policy'], "default-src 'none'; sandbox");
    assert.equal(svgRes.headers['Content-Disposition'], 'attachment; filename="item-02.svg"');

    // Remove underlying file on disk -> error response must NOT leak path or ENOENT
    fs.unlinkSync(pngPath);
    const missingItemRes = (await find('GET', `/file-preview/sets/${setId}/items/${pngId}`).handler(
      makeFakeReq({ params: { setId, itemId: pngId }, query: {} }),
      {} as any,
    )) as any;
    assert.equal(missingItemRes.success, false);
    assert.equal(missingItemRes.httpStatus, 404);
    assert.equal(missingItemRes.error.code, 'ITEM_UNAVAILABLE');
    const errJson = JSON.stringify(missingItemRes);
    assert.equal(errJson.includes(secretName), false);
    assert.equal(errJson.includes('top-secret-dir-999-'), false);
    assert.equal(errJson.includes('ENOENT'), false);

    // DELETE /file-preview/sets/:setId
    const delRes = (await find('DELETE', `/file-preview/sets/${setId}`).handler(
      makeFakeReq({ method: 'DELETE', params: { setId } }),
      {} as any,
    )) as any;
    assert.equal(delRes.success, true);
    assert.equal(delRes.data.deleted, true);

    // GET deleted set -> 404 SET_NOT_FOUND
    const missRes = (await find('GET', `/file-preview/sets/${setId}`).handler(
      makeFakeReq({ params: { setId } }),
      {} as any,
    )) as any;
    assert.equal(missRes.success, false);
    assert.equal(missRes.httpStatus, 404);
    assert.equal(missRes.error.code, 'SET_NOT_FOUND');
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
