import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { webCheck, WorkspaceError } from '../workspace';

test('webCheck rejects non-http URLs and secret screenshot paths, and verifies a local page when Chromium exists', async () => {
  await assert.rejects(
    () => webCheck({ url: 'file:///C:/Windows/win.ini' }),
    (e: unknown) => e instanceof WorkspaceError && e.code === 'UNSUPPORTED_URL',
  );
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-web-'));
  const prevRoots = process.env.LM_ASSIST_CWD_ROOTS;
  process.env.LM_ASSIST_CWD_ROOTS = tmp;
  await assert.rejects(
    () => webCheck({ url: 'http://127.0.0.1:1/', screenshotPath: path.join(tmp, '.env') }),
    (e: unknown) => e instanceof WorkspaceError && e.code === 'PATH_BLOCKED',
  );

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Probe Page</title></head><body><h1>Hello WebCheck</h1><script>console.error("boom-test");</script></body></html>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  try {
    const res = await webCheck({
      url: `http://127.0.0.1:${addr.port}/`,
      evalExpr: 'document.querySelector("h1").textContent',
    });
    if (res.available) {
      assert.equal(res.status, 200);
      assert.equal(res.title, 'Probe Page');
      assert.match(res.textExcerpt || '', /Hello WebCheck/);
      assert.equal(res.evalResult, 'Hello WebCheck');
      assert.ok(res.consoleErrors.some((e) => e.includes('boom-test')));
    } else {
      assert.ok(res.reason);
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    if (prevRoots === undefined) delete process.env.LM_ASSIST_CWD_ROOTS;
    else process.env.LM_ASSIST_CWD_ROOTS = prevRoots;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
