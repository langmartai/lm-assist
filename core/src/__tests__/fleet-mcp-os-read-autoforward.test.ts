import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _configureFleetMcpRouter, maybeForwardMcpRequest } from '../mcp-server/fleet-mcp-router';

test('untargeted read-only fs_list with Windows path on Linux auto-forwards to unique Windows peer', async () => {
  const calls: string[] = [];
  _configureFleetMcpRouter({
    hubConfigured: () => true,
    selfGatewayId: () => 'gw-linux',
    selfPlatform: () => 'linux',
    selfHostname: () => 'ubuntu-vm',
    selfVersion: () => '0.2.6',
    selfCluster: () => 'prod',
    selfProfiles: () => ['basic', 'gemini', 'admin'],
    selfDefaultProfile: () => 'admin',
    selfToolNames: () => ['fs_list'],
    listOnlineMachines: async () => [
      { gatewayId: 'gw-linux', hostname: 'ubuntu-vm', platform: 'linux', connectedAt: null, lastHeartbeat: null },
      { gatewayId: 'gw-win', hostname: 'DESKTOP-GDKLATG', platform: 'win32', connectedAt: null, lastHeartbeat: null },
    ],
    fetchPeerProfile: async () => ({ data: { profiles: [] } }),
    fetchPeerTools: async () => ({ data: { tools: [] } }),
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
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fs_list', arguments: { path: 'C:\\home\\lm-assist' } } },
      { name: 'admin', source: 'node-default' },
      undefined,
    );
    assert.equal(decision.action, 'proxy');
    if (decision.action === 'proxy') {
      assert.equal(decision.targetGatewayId, 'gw-win');
      assert.equal(decision.reason, 'os:win32');
    }
    assert.deepEqual(calls, ['gw-win:/mcp?_hop=1']);
  } finally {
    _configureFleetMcpRouter(null);
  }
});
