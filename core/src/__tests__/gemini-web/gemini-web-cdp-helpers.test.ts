import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_WEB_READ_ACTIONS,
  GEMINI_WEB_WRITE_ACTIONS,
  geminiWebCdpAction,
  geminiWebCdpEvalSnippet,
} from '../../utils/gemini-web-cdp';

test('geminiWebCdpEvalSnippet and geminiWebCdpAction validate inputs and closed CDP ports cleanly', async () => {
  const closed = await geminiWebCdpEvalSnippet({ snippet: '1+1' }, { port: 59997 });
  assert.equal(closed.ok, false);
  if (!closed.ok) assert.equal(closed.code, 'DEBUG_PORT_UNREACHABLE');

  const unknown = await geminiWebCdpAction('does-not-exist', { port: 59997 });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, 'UNKNOWN_ACTION');

  const missingConv = await geminiWebCdpAction('conversation', { port: 59997 });
  assert.equal(missingConv.ok, false);
  if (!missingConv.ok) assert.equal(missingConv.code, 'MISSING_CONV_ID');

  const missingRename = await geminiWebCdpAction('rename', { port: 59997, convId: '4935b1d94c4d20e6' });
  assert.equal(missingRename.ok, false);
  if (!missingRename.ok) assert.equal(missingRename.code, 'MISSING_TITLE');

  const badDownload = await geminiWebCdpAction('download', { port: 59997, url: 'https://evil.example/x' });
  assert.equal(badDownload.ok, false);
  if (!badDownload.ok) assert.equal(badDownload.code, 'INVALID_REQUEST');

  const missingUpload = await geminiWebCdpAction('upload', { port: 59997, filename: 'a.txt' });
  assert.equal(missingUpload.ok, false);
  if (!missingUpload.ok) assert.equal(missingUpload.code, 'MISSING_CONTENT');

  const missingRpc = await geminiWebCdpAction('rpc', { port: 59997 });
  assert.equal(missingRpc.ok, false);
  if (!missingRpc.ok) assert.equal(missingRpc.code, 'MISSING_RPC_ID');

  const badRpcArgs = await geminiWebCdpAction('rpc', { port: 59997, rpcId: 'otAQ7b', args: 'bad' });
  assert.equal(badRpcArgs.ok, false);
  if (!badRpcArgs.ok) assert.equal(badRpcArgs.code, 'INVALID_ARGS');

  const missingTurn = await geminiWebCdpAction('turn', { port: 59997 });
  assert.equal(missingTurn.ok, false);
  if (!missingTurn.ok) assert.equal(missingTurn.code, 'MISSING_RESPONSE_ID');

  const modelsClosed = await geminiWebCdpAction('models', { port: 59997 });
  assert.equal(modelsClosed.ok, false);
  if (!modelsClosed.ok) assert.equal(modelsClosed.code, 'DEBUG_PORT_UNREACHABLE');

  assert.ok(GEMINI_WEB_READ_ACTIONS.includes('conversations'));
  assert.ok(GEMINI_WEB_READ_ACTIONS.includes('download'));
  assert.ok(GEMINI_WEB_WRITE_ACTIONS.includes('rename'));
  assert.ok(GEMINI_WEB_WRITE_ACTIONS.includes('rpc'));
});
