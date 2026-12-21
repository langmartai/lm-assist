import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferPathOs } from '../mcp-server/fleet-mcp-router';

test('inferPathOs classifies Windows, POSIX, relative, and ambiguous paths', () => {
  assert.equal(inferPathOs({ path: 'C:\\home\\lm-assist' }), 'win32');
  assert.equal(inferPathOs({ cwd: 'D:/projects/app' }), 'win32');
  assert.equal(inferPathOs({ path: '\\\\server\\share\\dir' }), 'win32');
  assert.equal(inferPathOs({ path: '/home/ubuntu/lm-assist' }), 'posix');
  assert.equal(inferPathOs({ cwd: '/var/log' }), 'posix');
  assert.equal(inferPathOs({ path: './relative/file.ts' }), null);
  assert.equal(inferPathOs({ path: 'C:\\foo', cwd: '/home/ubuntu' }), null);
  assert.equal(inferPathOs({}), null);
});
