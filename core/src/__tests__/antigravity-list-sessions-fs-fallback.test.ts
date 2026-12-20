import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { listAntigravitySessions } from '../antigravity';

test('listAntigravitySessions falls back to annotations and brain transcripts when SQLite is disabled', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-list-fs-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const logsDir = path.join(desktopDir, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'annotations'), { recursive: true });
  fs.writeFileSync(
    path.join(desktopDir, 'annotations', `${id}.pbtxt`),
    'title:"Fallback Title" last_user_view_time:{seconds:1797379095 nanos:0} plan_execute:true',
  );
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: '<USER_REQUEST>hello</USER_REQUEST>' }) + '\n',
  );

  const res = listAntigravitySessions({
    dataDirs: { antigravity: desktopDir },
    disableSqlite: true,
    scope: 'all',
  });
  assert.equal(res.sqliteDriver, 'none');
  assert.equal(res.total, 1);
  assert.equal(res.sessions[0].id, id);
  assert.equal(res.sessions[0].title, 'Fallback Title');
  assert.equal(res.sessions[0].planExecute, true);
  assert.equal(res.sessions[0].storage.format, 'transcript-only');
  assert.equal(res.sessions[0].storage.hasTranscript, true);
  assert.ok(res.warnings.length > 0);

  fs.rmSync(tmp, { recursive: true, force: true });
});
