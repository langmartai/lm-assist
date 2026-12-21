import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _configureFleetMcpRouter, maybeForwardMcpRequest } from '../mcp-server/fleet-mcp-router';

test('untargeted mutating fs_write with Windows path on Linux refuses cross-OS write with actionable hint', async () => {
  let forwardCalls = 0;
  _configureFleetMcpRouter({
    hubConfigured: () => true,
    selfGatewayId: () => 'gw-linux',
    selfPlatform: () => 'linux',
    selfHostname: () => 'ubuntu-vm',
    selfVersion: () => '0.2.6',
    selfCluster: () => 'prod',
    selfProfiles: () => ['basic', 'gemini', 'admin'],
    selfDefaultProfile: () => 'admin',
    selfToolNames: () => ['fs_write'],
    listOnlineMachines: async () => [
      { gatewayId: 'gw-linux', hostname: 'ubuntu-vm', platform: 'linux', connectedAt: null, lastHeartbeat: null },
      { gatewayId: 'gw-win', hostname: 'DESKTOP-GDKLATG', platform: 'win32', connectedAt: null, lastHeartbeat: null },
    ],
    fetchPeerProfile: async () => ({ data: { profiles: [] } }),
    fetchPeerTools: async () => ({ data: { tools: [] } }),
    fetchPeerBuild: async () => ({ data: { current: '0.2.6' } }),
    forwardPost: async () => {
      forwardCalls++;
      return { status: 200, contentType: 'application/json', body: '{}', headers: {} };
    },
    now: () => 1000,
  });
  try {
    const decision = await maybeForwardMcpRequest(
      { method: 'POST', url: '/mcp', headers: {} },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fs_write', arguments: { path: 'C:\\home\\lm-assist\\x.txt', content: 'hi' } } },
      { name: 'admin', source: 'node-default' },
      undefined,
    );
    assert.equal(forwardCalls, 0);
    assert.equal(decision.action, 'local-error');
    if (decision.action === 'local-error') {
      assert.match(decision.message, /OS_MISMATCH/);
      assert.match(decision.message, /DESKTOP-GDKLATG/);
    }
  } finally {
    _configureFleetMcpRouter(null);
  }
});
