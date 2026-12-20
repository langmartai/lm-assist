import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getAntigravitySession, probeSqliteDriver } from '../antigravity';

test('getAntigravitySession lists primary artifacts (excluding sidecars/internal dirs) and child subagents', async (t) => {
  if (probeSqliteDriver() === 'none') {
    t.skip('No SQLite driver available');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-detail-art-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const parentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const childId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const brainDir = path.join(desktopDir, 'brain', parentId);
  fs.mkdirSync(path.join(brainDir, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(brainDir, 'scratch'), { recursive: true });
  fs.mkdirSync(path.join(brainDir, 'browser_sandbox'), { recursive: true });
  fs.writeFileSync(path.join(brainDir, 'plan.md'), '# Plan');
  fs.writeFileSync(path.join(brainDir, 'plan.md.metadata.json'), '{}');
  fs.writeFileSync(path.join(brainDir, 'plan.md.resolved'), '# Plan');
  fs.writeFileSync(path.join(brainDir, 'plan.md.resolved.0'), '# Plan');
  fs.writeFileSync(path.join(brainDir, 'scratch', 'temp.js'), '1');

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
  `);
  const ins = db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, step_count, last_modified_time, parent_conversation_id, nesting_depth, agent_name, app_data_dir) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run(parentId, 'Parent', 20, '2026-12-20 12:00:00+00:00', '', 0, '', 'antigravity');
  ins.run(childId, 'Child', 5, '2026-12-20 12:01:00+00:00', parentId, 1, 'browser', 'antigravity');
  db.close();

  const detail = await getAntigravitySession(parentId, {
    dataDirs: { antigravity: desktopDir },
    section: 'all',
  });
  assert.deepEqual(detail.artifacts?.map((a) => a.name), ['plan.md']);
  assert.equal(detail.subagents?.length, 1);
  assert.equal(detail.subagents?.[0].id, childId);
  assert.equal(detail.subagents?.[0].agentName, 'browser');

  fs.rmSync(tmp, { recursive: true, force: true });
});
