import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LandingFeatureGroups } from '../LandingFeatureGroups';
import type { LandingSnapshot } from '../types';

const SNAPSHOT_FIXTURE: LandingSnapshot = {
  health: { status: 'healthy', uptime: 120, version: '0.2.7' },
  componentsAvailable: true,
  components: [
    { id: 'lm-kernel', title: 'Minimal Core Kernel', required: true, enabled: true, state: 'ready' },
    { id: 'antigravity', title: 'Antigravity', required: false, enabled: true, state: 'ready' },
    { id: 'browser-bridges', title: 'Browser Bridges', required: false, enabled: true, state: 'ready' },
    { id: 'sessions-claude', title: 'Claude Sessions', required: false, enabled: true, state: 'stopped' },
    { id: 'integrations', title: 'Integrations', required: false, enabled: true, state: 'ready' },
    { id: 'desktop-gui', title: 'Desktop GUI', required: false, enabled: true, state: 'stopped' },
    { id: 'infra-virt', title: 'VMs & Docker', required: false, enabled: false, state: 'disabled' },
  ],
  profileStatus: {
    active: 'gemini',
    profiles: [{ name: 'gemini', tools: 112, active: true }],
  },
  categoryCounts: { gmail: 18, whatsapp: 9, linkedin: 12, github: 2, desktop: 6, vm: 4 },
  totalMcpTools: 288,
  antigravityMcp: { installed: true, mode: 'both' },
  geminiCliMcp: { installed: true, mode: 'both' },
  claudeCodeMcp: null,
  geminiAccounts: { total: 2, enabled: 2, defaultProfile: 'main' },
  gmailAccounts: { total: 2, enabled: 0, defaultProfile: 'gmail' },
  geminiTasks: { total: 5, running: 1, waiting: 0, ready: 2, blocked: 1, completed: 1, failed: 0 },
};

describe('LandingFeatureGroups SSR rendering', () => {
  it('renders Google AI, Core & Kernel, optional Claude, Platform & Ops, and Others & Connectors sections', () => {
    const html = renderToStaticMarkup(
      createElement(LandingFeatureGroups, {
        snapshot: SNAPSHOT_FIXTURE,
        isWindows: true,
        isExperiment: false,
        onlineMachinesCount: 2,
        totalMachinesCount: 3,
        basePath: '',
      }),
    );

    expect(html).toContain('Google AI');
    expect(html).toContain('2 shared Chrome CDP accounts (9225+)');
    expect(html).toContain('Gemini');
    expect(html).toContain('Gemini Tasks');
    expect(html).toContain('1 active · 2 ready');
    expect(html).toContain('Antigravity');
    expect(html).toContain('Colab');
    const tasksCardIdx = html.indexOf('href="/gemini-tasks"');
    expect(tasksCardIdx).toBeGreaterThan(-1);
    const tasksCardSlice = html.slice(tasksCardIdx, tasksCardIdx + 900);
    expect(tasksCardSlice).not.toContain('GPU/TPU + SSH');
    expect(html).toContain('Core &amp; Kernel');
    expect(html).toContain('2/3 online');
    expect(html).toContain('Claude Ecosystem');
    expect(html).toContain('Optional');
    expect(html).toContain('Platform &amp; Ops');
    expect(html).toContain('Others &amp; Connectors');
    expect(html).toContain('Gmail');
    expect(html).toContain('0/2 active');
    expect(html).toContain('WhatsApp');
    expect(html).toContain('9 tools');
    expect(html).toContain('LinkedIn');
    expect(html).toContain('12 tools');
    expect(html).toContain('GitHub');
    expect(html).toContain('Desktop GUI &amp; OCR');
    expect(html).toContain('VMs &amp; Containers');
    // Windows omits Linux-only terminal/process pages.
    expect(html).not.toContain('href="/terminal-dashboard"');
    expect(html).not.toContain('href="/process-dashboard"');
  });
});
