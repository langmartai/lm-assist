import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createAntigravitySessionsRoutes } from '../routes/core/antigravity-sessions.routes';

test('antigravity-sessions routes list sessions and return detail and typed errors', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-routes-'));
  const prevDir = process.env.LM_ASSIST_ANTIGRAVITY_DIR;
  const prevCli = process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;
  process.env.LM_ASSIST_ANTIGRAVITY_DIR = tmp;
  delete process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR;

  const id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const logsDir = path.join(tmp, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'annotations', `${id}.pbtxt`), 'title:"Route Session"');
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>route test</USER_REQUEST>' }) + '\n',
  );

  try {
    const routes = createAntigravitySessionsRoutes({} as any);
    const listRoute = routes.find((r) => r.method === 'GET' && r.pattern.test('/antigravity-sessions'))!;
    const detailRoute = routes.find((r) => r.method === 'GET' && r.pattern.test(`/antigravity-sessions/${id}`))!;

    const listRes = await listRoute.handler({ query: { scope: 'all' }, params: {} } as any, {} as any) as any;
    assert.equal(listRes.success, true);
    assert.equal(listRes.data.total, 1);
    assert.equal(listRes.data.sessions[0].title, 'Route Session');

    const match = detailRoute.pattern.exec(`/antigravity-sessions/${id}`);
    assert.ok(match?.groups?.id === id, 'pattern must capture named group id');
    const detRes = await detailRoute.handler({ query: { section: 'conversation' }, params: { ...match.groups } } as any, {} as any) as any;
    assert.equal(detRes.success, true);
    assert.equal(detRes.data.conversation.items[0].text, 'route test');

    const badMatch = detailRoute.pattern.exec('/antigravity-sessions/not-a-uuid');
    assert.ok(badMatch?.groups?.id === 'not-a-uuid');
    const badRes = await detailRoute.handler({ query: {}, params: { ...badMatch.groups } } as any, {} as any) as any;
    assert.equal(badRes.success, false);
    assert.equal(badRes.error.code, 'BAD_ID');
  } finally {
    if (prevDir === undefined) delete process.env.LM_ASSIST_ANTIGRAVITY_DIR;
    else process.env.LM_ASSIST_ANTIGRAVITY_DIR = prevDir;
    if (prevCli !== undefined) process.env.LM_ASSIST_ANTIGRAVITY_CLI_DIR = prevCli;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
