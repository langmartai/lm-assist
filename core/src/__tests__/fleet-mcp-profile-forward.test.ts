import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _configureFleetMcpRouter, maybeForwardMcpRequest } from '../mcp-server/fleet-mcp-router';

test('maybeForwardMcpRequest forwards unknown profile pin one hop to capable peer', async () => {
  const forwarded: Array<{ gw: string; path: string; body: unknown }> = [];
  _configureFleetMcpRouter({
    hubConfigured: () => true,
    selfGatewayId: () => 'gw-old',
    selfPlatform: () => 'linux',
    selfHostname: () => 'linux-old',
    selfVersion: () => '0.2.6',
    selfCluster: () => 'prod',
    selfProfiles: () => ['basic', 'admin'],
    selfDefaultProfile: () => 'admin',
    selfToolNames: () => ['search'],
    listOnlineMachines: async () => [
      { gatewayId: 'gw-old', hostname: 'linux-old', platform: 'linux', connectedAt: null, lastHeartbeat: null },
      { gatewayId: 'gw-win', hostname: 'win-new', platform: 'win32', connectedAt: null, lastHeartbeat: null },
    ],
    fetchPeerProfile: async () => ({ success: true, data: { profiles: [{ name: 'basic' }, { name: 'gemini' }, { name: 'admin' }] } }),
    fetchPeerTools: async () => ({ success: true, data: { tools: [] } }),
    fetchPeerBuild: async () => ({ success: true, data: { current: '0.2.6' } }),
    forwardPost: async (gw, urlPath, body) => {
      forwarded.push({ gw, path: urlPath, body });
      return { status: 200, contentType: 'text/event-stream', body: 'event: message\ndata: {"ok":true}\n\n', headers: {} };
    },
    now: () => 1000,
  });
  try {
    const decision = await maybeForwardMcpRequest(
      { method: 'POST', url: '/mcp?profile=gemini', headers: {} },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { name: 'admin', source: 'node-default', pin: 'gemini', unknownPin: true },
      'gemini',
    );
    assert.equal(decision.action, 'proxy');
    if (decision.action === 'proxy') {
      assert.equal(decision.targetGatewayId, 'gw-win');
      assert.equal(decision.reason, 'profile:gemini');
    }
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].gw, 'gw-win');
    assert.equal(forwarded[0].path, '/mcp?profile=gemini&_hop=1');
  } finally {
    _configureFleetMcpRouter(null);
  }
});
