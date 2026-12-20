import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { searchAntigravitySessions } from '../antigravity';

test('searchAntigravitySessions falls back to JSONL transcript scan when SQLite is disabled', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-jsonl-s-'));
  const desktopDir = path.join(tmp, 'antigravity');
  const id = '34343434-3434-4343-8343-343434343434';
  const logsDir = path.join(desktopDir, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, 'annotations', `${id}.pbtxt`), 'title:"Fallback Search"');
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>debug zebratoken timeout</USER_REQUEST>' }) + '\n',
  );

  const res = await searchAntigravitySessions({
    query: 'zebratoken timeout',
    dataDirs: { antigravity: desktopDir },
    disableSqlite: true,
  });
  assert.equal(res.searchSource, 'jsonl-fallback');
  assert.equal(res.hits.length, 1);
  assert.equal(res.hits[0].sessionId, id);
  assert.equal(res.hits[0].field, 'user');
  assert.match(res.hits[0].snippet, /zebratoken/);

  fs.rmSync(tmp, { recursive: true, force: true });
});
