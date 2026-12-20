import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildSafeFtsQuery, probeSqliteDriver, searchAntigravitySessions } from '../antigravity';

test('searchAntigravitySessions quotes FTS queries safely and returns BM25 hits from conversations_fts', async (t) => {
  assert.equal(buildSafeFtsQuery('fix "auth": bug-1'), '"fix" """auth"":" "bug-1"');
  if (probeSqliteDriver() === 'none') {
    t.skip('No SQLite driver available');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fts-s-'));
  const desktopDir = path.join(tmp, 'antigravity');
  fs.mkdirSync(desktopDir, { recursive: true });
  const id = '12121212-1212-4121-8121-121212121212';

  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(desktopDir, 'conversation_summaries.db'));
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
      app_data_dir TEXT NOT NULL DEFAULT 'antigravity'
    );
    CREATE VIRTUAL TABLE conversations_fts USING fts5(
      conversation_id UNINDEXED,
      chunk_index UNINDEXED,
      title,
      user_body,
      agent_body
    );
  `);
  db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, app_data_dir) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, 'VWAP Overlay Fix', 40, '2026-12-20 12:00:00+00:00', '["file:///c%3A/home/gen1"]', 'antigravity');
  db.prepare(`INSERT INTO conversations_fts (conversation_id, chunk_index, title, user_body, agent_body) VALUES (?, ?, ?, ?, ?)`)
    .run(id, 0, 'VWAP Overlay Fix', 'fix quantum_flux indicator lag', 'Updated quantum_flux window calculation.');
  db.close();

  const res = await searchAntigravitySessions({
    query: 'quantum_flux lag',
    dataDirs: { antigravity: desktopDir },
  });
  assert.equal(res.searchSource, 'fts');
  assert.equal(res.hits.length, 1);
  assert.equal(res.hits[0].sessionId, id);
  assert.equal(res.hits[0].project, 'gen1');
  assert.equal(res.hits[0].field, 'user');
  assert.match(res.hits[0].snippet, /quantum_flux/);

  fs.rmSync(tmp, { recursive: true, force: true });
});
