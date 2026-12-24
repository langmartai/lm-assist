import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LandingArchitectureFlow } from '../LandingArchitectureFlow';
import type { LandingSnapshot } from '../types';

const SNAPSHOT_FIXTURE: LandingSnapshot = {
  health: { status: 'healthy', uptime: 3660, version: '0.2.7' },
  componentsAvailable: true,
  components: [
    { id: 'lm-kernel', title: 'Minimal Core Kernel', required: true, enabled: true, state: 'ready' },
    { id: 'workspace-ops', title: 'Workspace Operations', required: true, enabled: true, state: 'ready' },
    { id: 'elevated', title: 'Windows Elevated Access', required: true, enabled: true, state: 'ready' },
    { id: 'antigravity', title: 'Antigravity', required: false, enabled: true, state: 'ready' },
    { id: 'browser-bridges', title: 'Browser Bridges', required: false, enabled: true, state: 'stopped' },
    { id: 'sessions-claude', title: 'Claude Sessions', required: false, enabled: false, state: 'disabled' },
    { id: 'integrations', title: 'Integrations', required: false, enabled: true, state: 'ready' },
  ],
  profileStatus: {
    active: 'gemini',
    profiles: [
      { name: 'gemini', tools: 112, active: true },
      { name: 'basic', tools: 42 },
      { name: 'admin', tools: 288 },
    ],
  },
  categoryCounts: { gmail: 18, whatsapp: 9, linkedin: 12, github: 2 },
  totalMcpTools: 288,
  antigravityMcp: { installed: true, mode: 'both' },
  geminiCliMcp: { installed: true, mode: 'hub' },
  claudeCodeMcp: { installed: false },
  geminiAccounts: { total: 3, enabled: 3, defaultProfile: 'main' },
  gmailAccounts: { total: 2, enabled: 0, defaultProfile: 'gmail' },
  geminiTasks: { total: 4, running: 1, waiting: 0, ready: 1, blocked: 1, completed: 1, failed: 0 },
};

describe('LandingArchitectureFlow SSR rendering', () => {
  it('renders Hub connection, profile MCP URLs, Core Kernel modules, and Optional Components summary', () => {
    const html = renderToStaticMarkup(
      createElement(LandingArchitectureFlow, {
        snapshot: SNAPSHOT_FIXTURE,
        hubConnected: true,
        hubUrl: 'wss://api.langmart.ai',
        hubDomain: 'langmart.ai',
        localGatewayId: 'gw-1234567890abcdef',
        basePath: '',
        copiedUrl: null,
      }),
    );

    expect(html).toContain('How MCP Connects to Hub, Core Kernel &amp; Optional Components');
    expect(html).toContain('Hub Connected');
    expect(html).toContain('href="/gemini-tasks"');
    expect(html).toContain('1 active · 1 ready · 1 blocked');
    expect(html).toContain('https://mcp.langmart.ai/mcp/gemini');
    expect(html).toContain('112 tools');
    expect(html).toContain('42 tools');
    expect(html).toContain('288 tools');
    expect(html).toContain('lm-kernel');
    expect(html).toContain('workspace-ops');
    expect(html).toContain('elevated');
    expect(html).toContain('2 ready');
    expect(html).toContain('1 on-demand');
    expect(html).toContain('1 disabled');
    expect(html).toContain('antigravity');
    expect(html).toContain('sessions-claude');
  });
});
