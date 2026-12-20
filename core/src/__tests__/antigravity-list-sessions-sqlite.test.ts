import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { listAntigravitySessions, probeSqliteDriver } from '../antigravity';

function createSummaryDb(dbPath: string, rows: Array<Record<string, unknown>>): void {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time TEXT NOT NULL,
      workspace_uris TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      project_id TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      killed INTEGER NOT NULL DEFAULT 0,
      last_user_input_time TEXT NOT NULL DEFAULT '',
      last_user_input_step_index INTEGER NOT NULL DEFAULT -1,
      app_data_dir TEXT NOT NULL DEFAULT ''
    );
  `);
  const ins = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
      status, source, project_id, agent_name, parent_conversation_id, nesting_depth,
      killed, last_user_input_time, last_user_input_step_index, app_data_dir
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    ins.run(
      r.id, r.title ?? '', r.preview ?? '', r.stepCount ?? 0, r.lastModified,
      r.workspaceUris ?? '[]', r.status ?? 'CASCADE_RUN_STATUS_IDLE', r.source ?? '',
      r.projectId ?? '', r.agentName ?? '', r.parentId ?? '', r.depth ?? 0,
      r.killed ?? 0, r.lastUserInput ?? '0001-01-01 00:00:00+00:00', r.lastUserIdx ?? -1,
      r.appDir ?? 'antigravity',
    );
  }
  db.close();
}

test('listAntigravitySessions reads SQLite summaries, filters by app/project/scope/subagents, and counts children', (t) => {
  if (probeSqliteDriver() === 'none') {
    t.skip('No SQLite driver available');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-list-sql-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const cliDir = path.join(tmp, 'antigravity-cli');
  fs.mkdirSync(path.join(desktopDir, 'conversations'), { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });

  const parentId = '11111111-1111-4111-8111-111111111111';
  const childId = '22222222-2222-4222-8222-222222222222';
  const oldId = '33333333-3333-4333-8333-333333333333';
  const cliId = '44444444-4444-4444-8444-444444444444';
  fs.writeFileSync(path.join(desktopDir, 'conversations', `${parentId}.db`), '');

  createSummaryDb(path.join(desktopDir, 'conversation_summaries.db'), [
    {
      id: parentId,
      title: 'Main Desktop Session',
      preview: 'Main preview',
      stepCount: 42,
      lastModified: '2026-12-20 12:00:00.123456+00:00',
      workspaceUris: '["file:///c%3A/home/lm-assist"]',
      status: 'CASCADE_RUN_STATUS_RUNNING',
      appDir: 'antigravity',
    },
    {
      id: childId,
      title: '',
      stepCount: 9,
      lastModified: '2026-12-20 12:05:00+00:00',
      workspaceUris: '["file:///c%3A/home/lm-assist"]',
      parentId,
      depth: 1,
      agentName: 'browser',
      appDir: 'antigravity',
    },
    {
      id: oldId,
      title: 'Old Session',
      stepCount: 5,
      lastModified: '2026-09-01 00:00:00+00:00',
      workspaceUris: '["file:///c%3A/home/other"]',
      appDir: 'antigravity',
    },
    {
      id: cliId,
      title: 'CLI Session',
      stepCount: 7,
      lastModified: '2026-12-20 11:00:00+00:00',
      workspaceUris: '["file:///c%3A/home/gen1"]',
      appDir: 'antigravity-cli',
    },
  ]);

  // Duplicate stale entry in CLI DB should lose to newer desktop row.
  createSummaryDb(path.join(cliDir, 'conversation_summaries.db'), [
    {
      id: parentId,
      title: 'Stale Copy',
      stepCount: 10,
      lastModified: '2026-12-19 00:00:00+00:00',
      appDir: 'antigravity',
    },
  ]);

  const nowMs = Date.parse('2026-12-21T00:00:00Z');
  const dataDirs = { antigravity: desktopDir, 'antigravity-cli': cliDir };

  const desktopOnly = listAntigravitySessions({ dataDirs, nowMs, scope: '7d' });
  assert.equal(desktopOnly.total, 1);
  assert.equal(desktopOnly.sessions[0].id, parentId);
  assert.equal(desktopOnly.sessions[0].title, 'Main Desktop Session');
  assert.equal(desktopOnly.sessions[0].project, 'lm-assist');
  assert.equal(desktopOnly.sessions[0].childCount, 1);
  assert.equal(desktopOnly.sessions[0].storage.format, 'db');

  const withSubs = listAntigravitySessions({ dataDirs, nowMs, scope: '7d', includeSubagents: true });
  assert.equal(withSubs.total, 2);

  const cliOnly = listAntigravitySessions({ dataDirs, nowMs, app: 'cli', scope: 'all' });
  assert.deepEqual(cliOnly.sessions.map((s) => s.id), [cliId]);

  const allFiltered = listAntigravitySessions({ dataDirs, nowMs, app: 'all', scope: 'all', project: 'gen1' });
  assert.deepEqual(allFiltered.sessions.map((s) => s.id), [cliId]);

  const queried = listAntigravitySessions({ dataDirs, nowMs, app: 'all', scope: 'all', query: 'old session' });
  assert.deepEqual(queried.sessions.map((s) => s.id), [oldId]);

  fs.rmSync(tmp, { recursive: true, force: true });
});
