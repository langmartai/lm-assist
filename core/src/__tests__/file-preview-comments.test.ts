import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  hashFilePath,
  loadFileComments,
  saveFileComments,
  SIDECAR_FILENAME,
} from '../file-preview/comments';
import { FilePreviewStore } from '../file-preview/store';
import { PreviewHandoffStore } from '../file-preview/handoff';
import { createFilePreviewRoutes } from '../routes/core/file-preview.routes';
import { createPreviewFilesHandler, FILE_PREVIEW_UI_ID } from '../mcp-server/tools/file-preview';

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-comments-'));
  const photosDir = path.join(root, 'photos');
  const primaryDir = path.join(root, 'primary-store');
  fs.mkdirSync(photosDir, { recursive: true });
  fs.mkdirSync(primaryDir, { recursive: true });
  return { root, photosDir, primaryDir };
}

function makeFakePng(filePath: string): Buffer {
  // Minimal valid-looking PNG header (24 bytes with IHDR 64x48)
  const buf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x30,
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  fs.writeFileSync(filePath, buf);
  return buf;
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function withEnvDir<T>(primaryDir: string, fn: () => Promise<T> | T): Promise<T> | T {
  const prev = process.env.LM_FILE_PREVIEW_COMMENTS_DIR;
  process.env.LM_FILE_PREVIEW_COMMENTS_DIR = primaryDir;
  const restore = () => {
    if (prev === undefined) delete process.env.LM_FILE_PREVIEW_COMMENTS_DIR;
    else process.env.LM_FILE_PREVIEW_COMMENTS_DIR = prev;
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<T>).then === 'function') {
      return (out as Promise<T>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

test('dual persistence writes to primary store and photo sidecar without altering image bytes', () => {
  const { root, photosDir, primaryDir } = makeTempDirs();
  try {
    const imgPath = path.join(photosDir, 'secret_portrait_01.png');
    const origBytes = makeFakePng(imgPath);
    const origHash = sha256(origBytes);

    withEnvDir(primaryDir, () => {
      const saved = saveFileComments(imgPath, {
        comments: [{ text: 'Check lighting\x00on left cheek' }],
        annotations: [{ index: 1, kind: 'rect', bbox: [0.1, 0.2, 0.3, 0.4], note: 'bright spot' }],
      });

      assert.equal(saved.comments.length, 1);
      assert.equal(saved.comments[0].text, 'Check lighting on left cheek');
      assert.equal(saved.annotations.length, 1);
      assert.ok(saved.updatedAt);

      // Zero filename/path leakage in public payload
      const raw = JSON.stringify(saved);
      assert.equal(raw.includes('secret_portrait_01'), false);
      assert.equal(raw.includes(photosDir), false);

      // Primary file exists
      const primaryFile = path.join(primaryDir, `${hashFilePath(imgPath)}.json`);
      assert.ok(fs.existsSync(primaryFile), 'primary store JSON must exist');

      // Sidecar file exists next to photo keyed by basename
      const sidecarFile = path.join(photosDir, SIDECAR_FILENAME);
      assert.ok(fs.existsSync(sidecarFile), 'photo sidecar JSON must exist');
      const sidecarJson = JSON.parse(fs.readFileSync(sidecarFile, 'utf8'));
      assert.ok(sidecarJson['secret_portrait_01.png']);
      assert.equal(sidecarJson['secret_portrait_01.png'].comments[0].text, 'Check lighting on left cheek');

      // Original image bytes untouched
      const afterHash = sha256(fs.readFileSync(imgPath));
      assert.equal(afterHash, origHash);

      // loadFileComments prefers newer updatedAt between primary & sidecar
      const newerIso = new Date(Date.parse(saved.updatedAt) + 60_000).toISOString();
      sidecarJson['secret_portrait_01.png'].updatedAt = newerIso;
      sidecarJson['secret_portrait_01.png'].comments = [{ id: 'c_new', text: 'Updated from sidecar', createdAt: newerIso }];
      fs.writeFileSync(sidecarFile, JSON.stringify(sidecarJson), 'utf8');

      const reloaded = loadFileComments(imgPath);
      assert.equal(reloaded.comments[0].text, 'Updated from sidecar');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('POST /file-preview/sets/:setId/comments round-trip, whitelist enforcement, and zero leakage', async () => {
  const { root, photosDir, primaryDir } = makeTempDirs();
  const store = new FilePreviewStore();
  const handoffStore = new PreviewHandoffStore();
  try {
    const imgPath = path.join(photosDir, 'confidential_scan.png');
    makeFakePng(imgPath);

    await withEnvDir(primaryDir, async () => {
      const { set } = await store.createSet({
        items: [{ path: imgPath, label: 'Image 1' }],
        title: 'Test Preview',
      });
      const itemId = set.items[0].itemId;
      const routes = createFilePreviewRoutes({} as any, {
        store,
        handoffStore,
        resolveUrls: async () => ({ url: null, localUrl: null }),
      });

      const commentsRoute = routes.find((r) => r.method === 'POST' && r.pattern.test(`/file-preview/sets/${set.setId}/comments`));
      const getSetRoute = routes.find((r) => r.method === 'GET' && r.pattern.test(`/file-preview/sets/${set.setId}`));
      const handoffRoute = routes.find((r) => r.method === 'POST' && r.pattern.test(`/file-preview/sets/${set.setId}/handoff`));
      assert.ok(commentsRoute, 'POST comments route must exist');
      assert.ok(getSetRoute, 'GET set route must exist');
      assert.ok(handoffRoute, 'POST handoff route must exist');

      // 404 for unknown setId
      const badSet = (await commentsRoute.handler(
        { method: 'POST', path: `/file-preview/sets/fp_missing/comments`, params: { setId: 'fp_missing' }, query: {}, headers: {}, body: { itemId, comments: [] } } as any,
        {} as any,
      )) as any;
      assert.equal(badSet.success, false);
      assert.equal(badSet.httpStatus, 404);
      assert.equal(badSet.error.code, 'SET_NOT_FOUND');

      // 404 for unknown itemId (whitelist enforced)
      const badItem = (await commentsRoute.handler(
        { method: 'POST', path: `/file-preview/sets/${set.setId}/comments`, params: { setId: set.setId }, query: {}, headers: {}, body: { itemId: 'it_not_in_set', comments: [] } } as any,
        {} as any,
      )) as any;
      assert.equal(badItem.success, false);
      assert.equal(badItem.httpStatus, 404);
      assert.equal(badItem.error.code, 'ITEM_UNAVAILABLE');

      // Save comment
      const saveRes = (await commentsRoute.handler(
        {
          method: 'POST',
          path: `/file-preview/sets/${set.setId}/comments`,
          params: { setId: set.setId },
          query: {},
          headers: {},
          body: {
            itemId,
            comments: [{ text: 'Looks sharp overall' }],
            annotations: [{ index: 1, kind: 'point', points: [[0.5, 0.5]], note: 'center mark' }],
          },
        } as any,
        {} as any,
      )) as any;
      assert.equal(saveRes.success, true);
      assert.equal(saveRes.data.itemId, itemId);
      assert.equal(saveRes.data.comments[0].text, 'Looks sharp overall');
      assert.equal(saveRes.data.annotations[0].note, 'center mark');
      assert.equal(JSON.stringify(saveRes).includes('confidential_scan'), false);
      assert.equal(JSON.stringify(saveRes).includes(photosDir), false);

      // Reload via GET /file-preview/sets/:setId hydrates saved comments & annotations
      const reloadedRes = (await getSetRoute.handler(
        { method: 'GET', path: `/file-preview/sets/${set.setId}`, params: { setId: set.setId }, query: {}, headers: {}, body: {} } as any,
        {} as any,
      )) as any;
      assert.equal(reloadedRes.success, true);
      assert.equal(reloadedRes.data.items[0].comments[0].text, 'Looks sharp overall');
      assert.equal(reloadedRes.data.items[0].annotations[0].note, 'center mark');

      // Handoff with new annotation persists it while preserving existing comments
      const hoRes = (await handoffRoute.handler(
        {
          method: 'POST',
          path: `/file-preview/sets/${set.setId}/handoff`,
          params: { setId: set.setId },
          query: {},
          headers: {},
          body: {
            prompt: 'Inspect this area',
            items: [{ itemId, annotations: [{ index: 1, kind: 'rect', bbox: [0.2, 0.2, 0.2, 0.2], note: 'from handoff' }] }],
          },
        } as any,
        {} as any,
      )) as any;
      assert.equal(hoRes.success, true);

      const afterHo = store.getSet(set.setId);
      assert.ok(afterHo);
      assert.equal(afterHo.items[0].comments?.[0].text, 'Looks sharp overall');
      assert.equal(afterHo.items[0].annotations?.[0].note, 'from handoff');
    });
  } finally {
    store.dispose();
    handoffStore.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preview_files MCP output surfaces saved comments and annotations without leaking filenames', async () => {
  const { root, photosDir, primaryDir } = makeTempDirs();
  const store = new FilePreviewStore();
  try {
    const imgPath = path.join(photosDir, 'private_family_photo.png');
    makeFakePng(imgPath);

    await withEnvDir(primaryDir, async () => {
      saveFileComments(imgPath, {
        comments: [{ text: 'Crop tighter on the top edge' }],
        annotations: [{ index: 1, kind: 'rect', bbox: [0.1, 0.15, 0.4, 0.5], note: 'glare here' }],
      });

      const { set } = await store.createSet({ items: [{ path: imgPath, label: 'Image 1' }], title: 'Review' });
      const handler = createPreviewFilesHandler({
        postPreviewSet: async () => ({
          ...set,
          uiId: FILE_PREVIEW_UI_ID,
          url: `https://ui-owner-assist-file-preview.langmart.ai/?set=${set.setId}`,
          localUrl: null,
        }),
        postOneTimeUrl: async () => ({ status: 404, body: { success: false, error: 'Not Found' } }),
      });

      const result = await handler({ paths: [imgPath] });
      const text = result.content[0].text ?? '';
      assert.match(text, /Saved comments \(1\):/);
      assert.match(text, /Crop tighter on the top edge/);
      assert.match(text, /Saved annotations \(1\):/);
      assert.match(text, /#1 \(rect\) bbox=\[0\.1, 0\.15, 0\.4, 0\.5\] — note: "glare here"/);

      // Zero leakage
      assert.equal(text.includes('private_family_photo'), false);
      assert.equal(text.includes(photosDir), false);
    });
  } finally {
    store.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
