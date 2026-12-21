import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFleetMcpHealthReport } from '../mcp-server/fleet-mcp-router';

test('buildFleetMcpHealthReport identifies likely default node and flags profile, tool, and OS skew', () => {
  const report = buildFleetMcpHealthReport(
    [
      {
        gatewayId: 'gw-win',
        hostname: 'DESKTOP-GDKLATG',
        platform: 'win32',
        connectedAt: '2026-12-21T18:32:22.000Z',
        lastHeartbeat: null,
        isSelf: true,
        isDefaultLikely: false,
        cluster: 'stage',
        version: '0.2.6',
        nodeDefaultProfile: 'admin',
        profiles: ['basic', 'platform', 'gemini', 'extended', 'admin'],
        toolCount: 472,
        probeError: null,
      },
      {
        gatewayId: 'gw-linux',
        hostname: 'ubuntu-Virtual-Machine',
        platform: 'linux',
        connectedAt: '2026-12-21T19:47:09.000Z',
        lastHeartbeat: null,
        isSelf: false,
        isDefaultLikely: false,
        cluster: 'prod',
        version: '0.2.6',
        nodeDefaultProfile: 'admin',
        profiles: ['basic', 'platform', 'extended', 'admin'],
        toolCount: 457,
        probeError: null,
      },
    ],
    'gw-win',
    '2026-12-21T20:20:00.000Z',
  );
  assert.equal(report.likelyDefaultGatewayId, 'gw-linux');
  assert.equal(report.nodes[0].isDefaultLikely, true);
  assert.ok(report.skew.some((s) => s.startsWith('tool_count_mismatch:')));
  assert.ok(report.skew.some((s) => s.startsWith('profile_missing:gemini:')));
  assert.ok(report.skew.some((s) => s.startsWith('mixed_os_default:')));
});
