import test from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'os';
import * as path from 'path';
import {
  parseImageDimensions,
  resolveGeminiDownloadSavePath,
} from '../../utils/gemini-web-cdp';
import { geminiWebQueryToolDef } from '../../mcp-server/tools/gemini-web';

function makePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeJpegHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(20);
  buf[0] = 0xff;
  buf[1] = 0xd8; // SOI
  buf[2] = 0xff;
  buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4); // length
  buf[6] = 8; // precision
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  return buf;
}

function makeWebpVp8xHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

test('parseImageDimensions parses PNG, JPEG, WebP, and returns null for non-images', () => {
  assert.deepEqual(parseImageDimensions(makePngHeader(864, 1152)), { width: 864, height: 1152 });
  assert.deepEqual(parseImageDimensions(makeJpegHeader(1024, 768)), { width: 1024, height: 768 });
  assert.deepEqual(parseImageDimensions(makeWebpVp8xHeader(1200, 900)), { width: 1200, height: 900 });
  assert.deepEqual(parseImageDimensions(Buffer.from('plain text payload not an image')), { width: null, height: null });
});

test('resolveGeminiDownloadSavePath validates safe absolute paths and rejects unsafe targets', () => {
  const validPath = path.join(os.tmpdir(), 'lm-assist-test-downloads', 'portrait.png');
  const okRes = resolveGeminiDownloadSavePath(validPath);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.ok(okRes.resolvedPath.endsWith(path.join('lm-assist-test-downloads', 'portrait.png')));
  }

  const relRes = resolveGeminiDownloadSavePath('relative/portrait.png');
  assert.equal(relRes.ok, false);
  if (!relRes.ok) assert.equal(relRes.code, 'INVALID_SAVE_PATH');

  const nulRes = resolveGeminiDownloadSavePath(path.join(os.tmpdir(), 'bad\0name.png'));
  assert.equal(nulRes.ok, false);
  if (!nulRes.ok) assert.equal(nulRes.code, 'INVALID_SAVE_PATH');

  const dirRes = resolveGeminiDownloadSavePath(os.tmpdir());
  assert.equal(dirRes.ok, false);
  if (!dirRes.ok) assert.equal(dirRes.code, 'INVALID_SAVE_PATH');

  const secretRes = resolveGeminiDownloadSavePath(path.join(os.homedir(), '.ssh', 'id_rsa'));
  assert.equal(secretRes.ok, false);
  if (!secretRes.ok) assert.equal(secretRes.code, 'FORBIDDEN_PATH');
});

test('geminiWebQueryToolDef advertises savePath on download action', () => {
  const props = geminiWebQueryToolDef.inputSchema.properties as Record<string, { type?: string; description?: string }>;
  assert.equal(props.savePath?.type, 'string');
  assert.match(String(props.savePath?.description || ''), /64KB|disk|savedPath/i);
  assert.match(String(props.url?.description || ''), /blob:https:\/\/gemini\.google\.com/i);
});
