import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _configureFleetMcpRouter, isHoppedMcpRequest, maybeForwardMcpRequest } from '../mcp-server/fleet-mcp-router';

test('already-hopped request (header or _hop=1 query) never forwards again', async () => {
  assert.equal(isHoppedMcpRequest({ headers: { 'x-lm-mcp-hop': '1' }, url: '/mcp' }), true);
  assert.equal(isHoppedMcpRequest({ headers: {}, url: '/mcp?profile=gemini&_hop=1' }), true);
  assert.equal(isHoppedMcpRequest({ headers: {}, url: '/mcp?profile=gemini' }), false);

  let forwardCalls = 0;
  _configureFleetMcpRouter({
    hubConfigured: () => true,
    selfGatewayId: () => 'gw-old',
    selfPlatform: () => 'linux',
    selfHostname: () => 'linux-old',
    selfVersion: () => '0.2.6',
    selfCluster: () => 'prod',
    selfProfiles: () => ['basic'],
    selfDefaultProfile: () => 'basic',
    selfToolNames: () => ['search'],
    listOnlineMachines: async () => [{ gatewayId: 'gw-win', hostname: 'win-new', platform: 'win32', connectedAt: null, lastHeartbeat: null }],
    fetchPeerProfile: async () => ({ data: { profiles: [{ name: 'gemini' }] } }),
    fetchPeerTools: async () => ({ data: { tools: [{ name: 'shell_exec' }] } }),
    fetchPeerBuild: async () => ({ data: { current: '0.2.6' } }),
    forwardPost: async () => {
      forwardCalls++;
      return { status: 200, contentType: 'application/json', body: '{}', headers: {} };
    },
    now: () => 1000,
  });
  try {
    const d1 = await maybeForwardMcpRequest(
      { method: 'POST', url: '/mcp?profile=gemini', headers: { 'x-lm-mcp-hop': '1' } },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'shell_exec', arguments: {} } },
      { name: 'basic', source: 'node-default', pin: 'gemini', unknownPin: true },
      'gemini',
    );
    const d2 = await maybeForwardMcpRequest(
      { method: 'POST', url: '/mcp?profile=gemini&_hop=1', headers: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'shell_exec', arguments: {} } },
      { name: 'basic', source: 'node-default', pin: 'gemini', unknownPin: true },
      'gemini',
    );
    assert.equal(d1.action, 'local');
    assert.equal(d2.action, 'local');
    assert.equal(forwardCalls, 0);
  } finally {
    _configureFleetMcpRouter(null);
  }
});
