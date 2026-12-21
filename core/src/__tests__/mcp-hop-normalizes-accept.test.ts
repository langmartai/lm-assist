import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import type { AddressInfo } from 'net';

process.env.LM_ASSIST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-hop-accept-'));
process.env.LM_MCP_PLUGINS = '0';
process.env.LM_BOOTSTRAP_GATE = 'off';

import { handleMcpRequest } from '../routes/core/mcp.routes';

test('hopped POST /mcp?_hop=1 succeeds even when upstream proxy stripped the Accept header', async () => {
  const srv = http.createServer((req, res) => {
    handleMcpRequest(req, res).catch(() => { try { res.end(); } catch { /* closed */ } });
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const result = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/mcp?profile=basic&_hop=1',
        method: 'POST',
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          // Intentionally omit Accept — simulates hub machine-proxy stripping it.
        },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(result.status, 200);
    assert.match(result.text, /"tools":\[/);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
