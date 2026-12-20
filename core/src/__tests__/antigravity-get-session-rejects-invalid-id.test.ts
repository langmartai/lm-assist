import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AntigravityError, getAntigravitySession } from '../antigravity';

test('getAntigravitySession rejects invalid IDs with BAD_ID and missing UUIDs with NOT_FOUND', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-detail-err-'));
  const dataDirs = { antigravity: path.join(tmp, 'antigravity') };

  await assert.rejects(
    () => getAntigravitySession('../oauth_creds.json', { dataDirs }),
    (err: unknown) => err instanceof AntigravityError && err.code === 'BAD_ID',
  );
  await assert.rejects(
    () => getAntigravitySession('99999999-9999-4999-8999-999999999999', { dataDirs, disableSqlite: true }),
    (err: unknown) => err instanceof AntigravityError && err.code === 'NOT_FOUND',
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});
