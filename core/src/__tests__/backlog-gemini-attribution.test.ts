/** Backlog attribution for Gemini & Antigravity callers: never cross-attributes to
 *  stale Claude sessions when profile==="gemini", and supports antigravity/gemini
 *  session kinds on backlog_discuss. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actorFor, handleBacklogCreate, handleBacklogDiscuss, handleBacklogGet } from '../routes/core/backlog.routes';
import { BACKLOG_TOOL_DEFS } from '../mcp-server/tools/backlog';
import { SESSION_KINDS, type BacklogDoc } from '../mcp-server/registry/backlog-model';
import type { BacklogPort } from '../mcp-server/registry/backlog-store';

function createMemoryBacklogPort(): BacklogPort {
  const docs = new Map<string, BacklogDoc>();
  return {
    isEnabled: () => true,
    get: async (name) => docs.get(name) ?? null,
    list: async () => [...docs.values()],
    put: async (d) => { docs.set(d.name, d); },
  };
}

test('SESSION_KINDS includes antigravity and gemini alongside existing kinds', () => {
  assert.ok(SESSION_KINDS.includes('antigravity'));
  assert.ok(SESSION_KINDS.includes('gemini'));
  for (const legacy of ['conversation', 'code', 'remote', 'web', 'api']) {
    assert.ok((SESSION_KINDS as readonly string[]).includes(legacy), legacy);
  }
});

test('backlog_discuss schema advertises antigravity and gemini sessionKind values', () => {
  const def = BACKLOG_TOOL_DEFS.find((d) => d.name === 'backlog_discuss');
  assert.ok(def);
  const schema = def.inputSchema as unknown as { properties: { sessionKind: { enum: string[] } } };
  assert.ok(schema.properties.sessionKind.enum.includes('antigravity'));
  assert.ok(schema.properties.sessionKind.enum.includes('gemini'));
  assert.match(def.description, /gemini/i);
  assert.match(def.description, /antigravity/i);
});

test('actorFor: gemini profile attributes to gemini-conversation without calling Claude recency', async () => {
  const body: Record<string, unknown> = { _actor: { channel: 'mcp', toolUseId: null, profile: 'gemini' } };
  const actor = await actorFor(body);
  assert.equal(actor.kind, 'gemini-conversation');
  assert.equal(actor.id, 'gemini');
  assert.equal(actor.channel, 'mcp');
  assert.equal(body._actor, undefined, '_actor hint must be consumed');
});

test('actorFor: gemini profile with explicit antigravity session attributes to antigravity-session', async () => {
  const body: Record<string, unknown> = {
    _actor: { channel: 'mcp', toolUseId: null, profile: 'gemini' },
    session: { id: 'ag-1234', kind: 'antigravity', label: 'Create Gemini MCP Profile' },
  };
  const actor = await actorFor(body);
  assert.equal(actor.kind, 'antigravity-session');
  assert.equal(actor.id, 'ag-1234');
  assert.equal(actor.label, 'Create Gemini MCP Profile');
});

test('discuss: gemini-conversation and antigravity-session actors map to matching sessionKind', async () => {
  const port = createMemoryBacklogPort();
  const created = await handleBacklogCreate({ title: 'Gemini test item' }, port);
  assert.equal(created.success, true);
  const id = ((created.data as { item: { id: string } }).item).id;

  const r1 = await handleBacklogDiscuss(id, { note: 'from gemini' }, port, {
    kind: 'gemini-conversation', id: 'gemini', channel: 'mcp', label: 'Gemini', at: 1,
  });
  assert.equal(r1.success, true);
  assert.deepEqual((r1.data as { attached: unknown }).attached, { sessionId: 'gemini', sessionKind: 'gemini' });

  const r2 = await handleBacklogDiscuss(id, { note: 'from antigravity' }, port, {
    kind: 'antigravity-session', id: 'ag-5678', channel: 'mcp', label: 'My session', at: 2,
  });
  assert.equal(r2.success, true);
  assert.deepEqual((r2.data as { attached: unknown }).attached, { sessionId: 'ag-5678', sessionKind: 'antigravity' });

  const doc = (await handleBacklogGet(id, port)).data as { item: { discussion: Array<Record<string, unknown>> } };
  assert.equal(doc.item.discussion.length, 2);
  assert.equal(doc.item.discussion[0].sessionKind, 'gemini');
  assert.equal(doc.item.discussion[1].sessionKind, 'antigravity');
});
