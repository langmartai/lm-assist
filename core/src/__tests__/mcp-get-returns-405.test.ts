import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import type { AddressInfo } from 'net';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-get-405-'));
process.env.LM_MCP_PLUGINS = '0';
process.env.LM_BOOTSTRAP_GATE = 'off';

import { handleMcpRequest } from '../routes/core/mcp.routes';

test('GET /mcp returns 405 immediately instead of hanging an SSE stream', async () => {
  const srv = http.createServer((req, res) => {
    handleMcpRequest(req, res).catch(() => { try { res.end(); } catch { /* closed */ } });
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const start = Date.now();
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: AbortSignal.timeout(2000),
    });
    const elapsed = Date.now() - start;
    const body = await res.json() as { error?: { code?: number; message?: string } };
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST, DELETE, OPTIONS');
    assert.ok(elapsed < 1000, `expected immediate 405, got ${elapsed}ms`);
    assert.match(String(body.error?.message || ''), /stateless/i);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
