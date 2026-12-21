import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _configureFleetMcpRouter, maybeForwardMcpRequest } from '../mcp-server/fleet-mcp-router';

test('unknown built-in tool forwards one hop to the peer that advertises it', async () => {
  const calls: string[] = [];
  _configureFleetMcpRouter({
    hubConfigured: () => true,
    selfGatewayId: () => 'gw-old',
    selfPlatform: () => 'linux',
    selfHostname: () => 'linux-old',
    selfVersion: () => '0.2.6',
    selfCluster: () => 'prod',
    selfProfiles: () => ['basic', 'admin'],
    selfDefaultProfile: () => 'admin',
    selfToolNames: () => ['search', 'fs_list'],
    listOnlineMachines: async () => [
      { gatewayId: 'gw-old', hostname: 'linux-old', platform: 'linux', connectedAt: null, lastHeartbeat: null },
      { gatewayId: 'gw-new', hostname: 'win-new', platform: 'win32', connectedAt: null, lastHeartbeat: null },
    ],
    fetchPeerProfile: async () => ({ data: { profiles: [] } }),
    fetchPeerTools: async () => ({ data: { tools: [{ name: 'shell_exec' }, { name: 'antigravity_list_sessions' }] } }),
    fetchPeerBuild: async () => ({ data: { current: '0.2.6' } }),
    forwardPost: async (gw, urlPath) => {
      calls.push(`${gw}:${urlPath}`);
      return { status: 200, contentType: 'text/event-stream', body: 'event: message\ndata: {}\n\n', headers: {} };
    },
    now: () => 1000,
  });
  try {
    const decision = await maybeForwardMcpRequest(
      { method: 'POST', url: '/mcp', headers: {} },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'antigravity_list_sessions', arguments: {} } },
      { name: 'admin', source: 'node-default' },
      undefined,
    );
    assert.equal(decision.action, 'proxy');
    if (decision.action === 'proxy') {
      assert.equal(decision.targetGatewayId, 'gw-new');
      assert.equal(decision.reason, 'tool:antigravity_list_sessions');
    }
    assert.deepEqual(calls, ['gw-new:/mcp?_hop=1']);
  } finally {
    _configureFleetMcpRouter(null);
  }
});
