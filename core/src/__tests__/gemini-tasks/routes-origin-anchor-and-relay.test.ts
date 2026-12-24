import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiRelayHandler } from '../../hub-client/api-relay-handler';
import {
  handleGeminiTaskCreate,
  handleGeminiTaskClaim,
  handleGeminiTaskReport,
  handleGeminiTaskList,
  handleGeminiTaskGet,
} from '../../routes/core/gemini-tasks.routes';
import type { GeminiTasksPort } from '../../gemini-tasks/store';
import type { GeminiTaskDoc } from '../../gemini-tasks/model';

function memPort(): GeminiTasksPort {
  const map = new Map<string, GeminiTaskDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => map.get(name) ?? null,
    list: async () => [...map.values()],
    put: async (d) => { map.set(d.name, d); },
  };
}

test('routes enforce relay allowlist, origin-anchoring, 403 OWNER_MISMATCH, and read-never-creates', async () => {
  assert.equal(ApiRelayHandler.isApiPathAllowed('/gemini-tasks'), true);
  assert.equal(ApiRelayHandler.isApiPathAllowed('/gemini-tasks/graph'), true);
  assert.equal(ApiRelayHandler.isApiPathAllowed('/gemini-tasks/gt_abcd1234/report'), true);

  let writes = 0;
  const port: GeminiTasksPort = {
    isEnabled: () => true,
    get: async () => null,
    list: async () => [],
    put: async () => { writes += 1; },
  };
  const emptyList = await handleGeminiTaskList({}, port);
  assert.equal(emptyList.success, true);
  assert.equal(writes, 0);

  // Origin-anchor proxies writes when remote origin owns dataset
  let proxiedPath = '';
  const remoteOrigin = {
    getOrigin: async () => 'node-origin',
    thisNode: () => 'node-replica',
    proxyPost: async (_n: string, p: string) => {
      proxiedPath = p;
      return { success: true, data: { proxied: true } };
    },
  };
  const anchored = await handleGeminiTaskCreate(
    { title: 'Remote', prompt: 'Do remote', node: 'node-replica' },
    port,
    undefined,
    remoteOrigin,
  );
  assert.equal(anchored.success, true);
  assert.equal(proxiedPath, '/gemini-tasks');

  // Local full lifecycle + 403 OWNER_MISMATCH
  const livePort = memPort();
  const c = await handleGeminiTaskCreate({ title: 'Local task', prompt: 'Run build' }, livePort);
  assert.equal(c.success, true);
  const id = (c.data as { item: { id: string } }).item.id;
  const claim = await handleGeminiTaskClaim(id, { runtime: 'gemini-task', account: 'alice' }, livePort);
  assert.equal(claim.success, true);

  const badReport = await handleGeminiTaskReport(id, { ownerToken: 'gtk_' + 'f'.repeat(32), summary: 'bad' }, livePort);
  assert.equal(badReport.success, false);
  assert.equal(badReport.error?.code, 'OWNER_MISMATCH');
  assert.equal(badReport.httpStatus, 403);

  const got = await handleGeminiTaskGet(id, {}, livePort);
  assert.equal(got.success, true);
  assert.equal(JSON.stringify(got.data).includes('claimDigest'), false);
  assert.equal(JSON.stringify(got.data).includes('ownerTokenHash'), false);
});
