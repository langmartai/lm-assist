import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getAntigravitySession, probeSqliteDriver } from '../antigravity';

test('getAntigravitySession falls back to conversations_fts for legacy .pb sessions without transcript.jsonl', async (t) => {
  if (probeSqliteDriver() === 'none') {
    t.skip('No SQLite driver available');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-detail-fts-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  fs.mkdirSync(path.join(desktopDir, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, 'conversations', `${id}.pb`), 'legacy');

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
      chunk_first_step UNINDEXED,
      chunk_last_step UNINDEXED,
      title,
      user_body,
      agent_body
    );
  `);
  db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, app_data_dir) VALUES (?, ?, ?, ?, ?)`)
    .run(id, 'Legacy PB Session', 6, '2025-12-23 06:56:28+00:00', 'antigravity');
  db.prepare(`INSERT INTO conversations_fts (conversation_id, chunk_index, chunk_first_step, chunk_last_step, title, user_body, agent_body) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, -1, 0, 0, 'Legacy PB Session', '', '');
  db.prepare(`INSERT INTO conversations_fts (conversation_id, chunk_index, chunk_first_step, chunk_last_step, title, user_body, agent_body) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 0, 0, 5, '', 'Legacy question', 'Legacy answer');
  db.close();

  const detail = await getAntigravitySession(id, {
    dataDirs: { antigravity: desktopDir },
    section: 'conversation',
  });
  assert.equal(detail.session.storage.format, 'pb');
  assert.equal(detail.transcriptSource, 'fts');
  assert.equal(detail.conversation?.total, 2);
  assert.equal(detail.conversation?.items[0].role, 'user');
  assert.equal(detail.conversation?.items[0].text, 'Legacy question');
  assert.equal(detail.conversation?.items[1].role, 'assistant');
  assert.equal(detail.conversation?.items[1].text, 'Legacy answer');

  fs.rmSync(tmp, { recursive: true, force: true });
});
