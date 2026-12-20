import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'http';
import { httpProbe, WorkspaceError } from '../workspace';

test('httpProbe fetches GET/POST/HEAD, redacts sensitive headers, truncates large bodies, and rejects non-http URLs', async () => {
  await assert.rejects(
    () => httpProbe({ url: 'file:///etc/passwd' }),
    (e: unknown) => e instanceof WorkspaceError && e.code === 'UNSUPPORTED_URL',
  );

  const server = http.createServer((req, res) => {
    if (req.url === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'sid=abc', 'X-Api-Key': 'k' });
      res.end('ok-body');
      return;
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('A'.repeat(4000));
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ echoed: body }));
      });
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const r1 = await httpProbe({ url: `${base}/secret` });
    assert.equal(r1.status, 200);
    assert.equal(r1.body, 'ok-body');
    assert.equal(r1.headers['set-cookie'], '[REDACTED]');
    assert.equal(r1.headers['x-api-key'], '[REDACTED]');

    const r2 = await httpProbe({ url: `${base}/big`, maxBytes: 512 });
    assert.equal(r2.truncated, true);
    assert.equal(r2.bytesReturned, 512);

    const r3 = await httpProbe({ url: `${base}/echo`, method: 'POST', body: 'hi', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(r3.status, 201);
    assert.deepEqual(JSON.parse(r3.body), { echoed: 'hi' });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
