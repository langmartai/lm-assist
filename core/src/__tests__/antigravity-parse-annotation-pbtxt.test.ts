import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnnotationPbtxt } from '../antigravity';

test('parseAnnotationPbtxt parses escaped title, timestamp, and plan_execute flag', () => {
  const raw = 'title:"Always \\"On Top\\" Price Tag"  last_user_view_time:{seconds:1797379095  nanos:777000000} plan_execute:true';
  const parsed = parseAnnotationPbtxt(raw);
  assert.equal(parsed.title, 'Always "On Top" Price Tag');
  assert.equal(parsed.lastUserViewMs, 1797379095777);
  assert.equal(parsed.lastUserViewAt, new Date(1797379095777).toISOString());
  assert.equal(parsed.planExecute, true);

  const untitled = parseAnnotationPbtxt('last_user_view_time:{seconds:1797454798 nanos:660000000}');
  assert.equal(untitled.title, undefined);
  assert.equal(untitled.planExecute, undefined);
  assert.equal(untitled.lastUserViewMs, 1797454798660);
});
