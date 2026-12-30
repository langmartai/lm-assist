/**
 * /gemini-content route handlers, origin-anchoring, and api-relay allowlist tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  handleGeminiContentList,
  handleGeminiContentOverlay,
  handleGeminiContentGet,
  handleGeminiContentSet,
  handleGeminiContentHistory,
  handleGeminiContentRollback,
} from '../routes/core/gemini-content.routes';
import type { OriginAnchorDeps } from '../routes/core/origin-anchor';
import type { GeminiContentPort } from '../mcp-server/registry/gemini-content-store';
import type { GeminiContentDoc } from '../mcp-server/registry/gemini-content-model';
import { getGeminiContentCatalog } from '../mcp-server/registry/gemini-content-catalog';
import { isApiPathAllowed } from '../hub-client/api-relay-handler';
import type { MissionActor } from '../mission/mission-model';

const actor: MissionActor = { kind: 'user', channel: 'api', node: 'gw-117', at: 1 };

function memPort(): GeminiContentPort & { docs: Map<string, GeminiContentDoc>; puts: () => number } {
  const docs = new Map<string, GeminiContentDoc>();
  let puts = 0;
  return {
    docs,
    puts: () => puts,
    isEnabled: () => true,
    get: async (name) => docs.get(name) ?? null,
    list: async () => [...docs.values()],
    put: async (d) => {
      puts++;
      docs.set(d.name, d);
    },
  };
}

function originDeps(opts: {
  origin: string | null;
  self?: string;
  onProxy?: (node: string, path: string, body: unknown) => unknown;
}): { deps: OriginAnchorDeps; calls: Array<{ node: string; path: string; body: unknown }> } {
  const calls: Array<{ node: string; path: string; body: unknown }> = [];
  return {
    calls,
    deps: {
      getOrigin: async () => opts.origin,
      thisNode: () => opts.self ?? 'gw-117',
      proxyPost: async (node, path, body) => {
        calls.push({ node, path, body });
        if (!opts.onProxy) throw new Error('unexpected proxy');
        return opts.onProxy(node, path, body);
      },
    },
  };
}

test('list joins the Gemini code catalog with registry deltas, counts, and orphans', async () => {
  const port = memPort();
  await handleGeminiContentSet('guide.data', { contentOverride: '# custom gemini data' }, port, actor);
  await handleGeminiContentSet('guide.zz-probe', { contentOverride: 'scratch' }, port, actor);
  const r = await handleGeminiContentList(port);
  assert.equal(r.success, true);
  const d = r.data as any;
  assert.equal(d.units.length, getGeminiContentCatalog().size);
  const dataRow = d.units.find((u: any) => u.id === 'guide.data');
  assert.equal(dataRow.hasOverride, true);
  assert.equal(dataRow.rev, 1);
  assert.ok(dataRow.overrideBytes > 0);
  const instrRow = d.units.find((u: any) => u.id === 'bootstrap.instructions');
  assert.equal(instrRow.group, 'bootstrap');
  assert.deepEqual(instrRow.renderedIn, ['bootstrap']);
  assert.equal(d.orphanDocs.length, 1);
  assert.equal(d.orphanDocs[0].name, 'guide.zz-probe');
  assert.deepEqual(d.counts, { units: getGeminiContentCatalog().size, overridden: 1, orphans: 1 });
  assert.deepEqual([...d.groups], ['overview', 'bootstrap', 'guide']);
});

test('overlay returns the {byId} delta map', async () => {
  const port = memPort();
  await handleGeminiContentSet('guide.vm', { contentOverride: '# vm custom', blurbOverride: null }, port, actor);
  const r = await handleGeminiContentOverlay(port);
  assert.equal(r.success, true);
  assert.deepEqual((r.data as any).byId['guide.vm'], { contentOverride: '# vm custom', blurbOverride: null });
});

test('get returns default + effective body, override when stored, orphan as knownUnit:false, missing as NOT_FOUND', async () => {
  const port = memPort();
  const def = await handleGeminiContentGet('guide.antigravity', port);
  assert.equal(def.success, true);
  assert.equal((def.data as any).knownUnit, true);
  assert.equal((def.data as any).effectiveBody, (def.data as any).defaultBody);

  await handleGeminiContentSet('guide.antigravity', { contentOverride: '# custom agy' }, port, actor);
  const ov = await handleGeminiContentGet('guide.antigravity', port);
  assert.equal((ov.data as any).effectiveBody, '# custom agy');

  await handleGeminiContentSet('guide.zz-orphan', { contentOverride: 'orphan body' }, port, actor);
  const orp = await handleGeminiContentGet('guide.zz-orphan', port);
  assert.equal((orp.data as any).knownUnit, false);
  assert.equal((orp.data as any).effectiveBody, 'orphan body');

  const missing = await handleGeminiContentGet('guide.zz-missing', port);
  assert.equal(missing.success, false);
  assert.equal((missing as any).error.code, 'NOT_FOUND');
});

test('set validates types, size caps, id grammar, and blurbOverride eligibility', async () => {
  const port = memPort();
  assert.equal(((await handleGeminiContentSet('guide.data', { contentOverride: 42 }, port, actor)) as any).error.code, 'INVALID_INPUT');
  assert.equal(((await handleGeminiContentSet('guide.data', { contentOverride: 'x'.repeat(20000) }, port, actor)) as any).error.code, 'OVERRIDE_TOO_LARGE');
  assert.equal(((await handleGeminiContentSet('bad-id', { contentOverride: 'x' }, port, actor)) as any).error.code, 'INVALID_INPUT');

  for (const noBlurbId of ['bootstrap.header', 'bootstrap.instructions', 'guide.index']) {
    const r = await handleGeminiContentSet(noBlurbId, { blurbOverride: 'nope' }, port, actor);
    assert.equal(r.success, false);
    assert.equal((r as any).error.code, 'NO_BLURB');
  }
  const okBlurb = await handleGeminiContentSet('guide.data', { blurbOverride: 'updated blurb' }, port, actor);
  assert.equal(okBlurb.success, true);
  assert.equal((okBlurb.data as any).doc.blurbOverride, 'updated blurb');
});

test('history lists newest-first and rollback creates a new rev', async () => {
  const port = memPort();
  await handleGeminiContentSet('guide.files', { contentOverride: 'v1' }, port, actor);
  await handleGeminiContentSet('guide.files', { contentOverride: 'v2' }, port, actor);
  const h = (await handleGeminiContentHistory('guide.files', {}, port)).data as any;
  assert.deepEqual(h.history.map((x: any) => x.rev), [2, 1]);

  const rb = await handleGeminiContentRollback('guide.files', { toRev: 1 }, port, actor);
  assert.equal(rb.success, true);
  assert.equal((rb.data as any).doc.rev, 3);
  assert.equal((rb.data as any).doc.contentOverride, 'v1');
});

test('origin-anchoring proxies writes to origin, fails closed when unreachable, and honors _originHop', async () => {
  const port = memPort();
  const remote = { success: true, data: { doc: { name: 'guide.data', rev: 5 }, changed: true } };
  const { deps, calls } = originDeps({ origin: 'gw-123', onProxy: () => remote });
  const r = await handleGeminiContentSet('guide.data', { contentOverride: 'x' }, port, actor, deps);
  assert.equal(r.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/gemini-content/guide.data');
  assert.deepEqual(calls[0].body, { contentOverride: 'x', _originHop: true });
  assert.equal(port.puts(), 0);

  // Unreachable origin fails closed
  const { deps: downDeps } = originDeps({ origin: 'gw-123' });
  const fail = await handleGeminiContentSet('guide.data', { contentOverride: 'x' }, port, actor, downDeps);
  assert.equal(fail.success, false);
  assert.equal((fail as any).error.code, 'ORIGIN_UNREACHABLE');

  // _originHop stays local
  const hopped = await handleGeminiContentSet('guide.data', { contentOverride: 'local', _originHop: true }, port, actor, deps);
  assert.equal(hopped.success, true);
  assert.equal(port.puts(), 1);
});

test('/gemini-content paths are relay-allowed in api-relay-handler', () => {
  for (const p of [
    '/gemini-content',
    '/gemini-content/overlay',
    '/gemini-content/guide.data',
    '/gemini-content/bootstrap.instructions',
    '/gemini-content/guide.vm/history',
    '/gemini-content/bootstrap.header/rollback',
  ]) {
    assert.equal(isApiPathAllowed(p), true, `expected allowed: ${p}`);
  }
  assert.equal(isApiPathAllowed('/gemini-contentx'), false);
});
