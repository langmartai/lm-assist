import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiWebRoutes } from '../../routes/core/gemini-web.routes';

const routes = createGeminiWebRoutes({} as never);

function callRoute(method: string, path: string, body: unknown = {}, query: Record<string, string> = {}) {
  const match = routes.find((r) => r.method === method && r.pattern.test(path));
  assert.ok(match, `No route matched ${method} ${path}`);
  const params = (path.match(match!.pattern)?.groups || {}) as Record<string, string>;
  return match!.handler(
    { method, path, params, query, body } as never,
    undefined as never,
  );
}

test('direct CDP /gemini-web/browser/* routes cover read/write ops, ordering, and closed-port errors', async () => {
  const readRoutes = [
    '/gemini-web/browser/health-check',
    '/gemini-web/browser/identify',
    '/gemini-web/browser/models',
    '/gemini-web/browser/conversations',
    '/gemini-web/browser/conversations/c_4935b1d94c4d20e6',
    '/gemini-web/browser/conversations/4935b1d94c4d20e6/attachments',
    '/gemini-web/browser/usage',
    '/gemini-web/browser/profile',
    '/gemini-web/browser/gems',
    '/gemini-web/browser/saved-info',
    '/gemini-web/browser/scheduled-tasks',
    '/gemini-web/browser/extensions',
    '/gemini-web/browser/notebooks',
    '/gemini-web/browser/subscription',
    '/gemini-web/browser/turns/r_1122334455667788',
  ];

  for (const p of readRoutes) {
    const res = (await callRoute('GET', p, {}, { port: '59996' })) as { success: boolean; error?: { code: string } };
    assert.equal(res.success, false, `expected closed-port error for GET ${p}`);
    assert.equal(res.error?.code, 'DEBUG_PORT_UNREACHABLE', `unexpected error code for GET ${p}`);
  }

  // /conversations/create must match static POST route before :id
  const createRes = (await callRoute('POST', '/gemini-web/browser/conversations/create', { port: 59996 })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(createRes.success, false);
  assert.equal(createRes.error?.code, 'DEBUG_PORT_UNREACHABLE');

  const renameMissing = (await callRoute('POST', '/gemini-web/browser/conversations/4935b1d94c4d20e6/rename', { port: 59996 })) as {
    success: boolean;
    error?: { code: string };
  };
  assert.equal(renameMissing.success, false);
  assert.equal(renameMissing.error?.code, 'MISSING_TITLE');

  const postRoutes: Array<[string, Record<string, unknown>]> = [
    ['/gemini-web/browser/models/switch', { port: 59996, model: 'Auto' }],
    ['/gemini-web/browser/tools/select', { port: 59996, tool: 'image' }],
    ['/gemini-web/browser/conversations/4935b1d94c4d20e6/rename', { port: 59996, title: 'Renamed' }],
    ['/gemini-web/browser/attachments/upload', { port: 59996, filename: 'a.txt', contentBase64: 'aGVsbG8=' }],
    ['/gemini-web/browser/attachments/process-file', { port: 59996, blobPath: '/contrib_service/x', filename: 'a.txt', mimeType: 'text/plain' }],
    ['/gemini-web/browser/attachments/download', { port: 59996, url: 'https://lh3.googleusercontent.com/rd-gg/test' }],
    ['/gemini-web/browser/rpc', { port: 59996, rpcId: 'otAQ7b', args: [1] }],
  ];
  for (const [p, body] of postRoutes) {
    const res = (await callRoute('POST', p, body)) as { success: boolean; error?: { code: string } };
    assert.equal(res.success, false, `expected closed-port error for POST ${p}`);
    assert.equal(res.error?.code, 'DEBUG_PORT_UNREACHABLE', `unexpected error code for POST ${p}`);
  }
});
