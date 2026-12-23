import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SidebarContent } from '../Sidebar';

describe('SidebarContent SSR rendering', () => {
  it('renders grouped compact and expanded sidebars with Home, group labels, descriptive titles, and Settings', () => {
    const compactHtml = renderToStaticMarkup(
      createElement(SidebarContent, {
        effectivePath: '/',
        basePath: '',
        isWindows: false,
        isExperiment: false,
        expanded: false,
        onToggleExpanded: () => {},
      }),
    );
    expect(compactHtml).toContain('CORE');
    expect(compactHtml).toContain('GOOGLE');
    expect(compactHtml).toContain('CLAUDE');
    expect(compactHtml).toContain('OPS');
    expect(compactHtml).toContain('EXT');
    expect(compactHtml).toContain('href="/"');
    expect(compactHtml).toContain('href="/gemini"');
    expect(compactHtml).toContain('href="/antigravity"');
    expect(compactHtml).toContain('href="/colab"');
    expect(compactHtml).toContain('href="/gmail"');
    expect(compactHtml).toContain('href="/settings"');
    expect(compactHtml).toContain('title="Gemini — Multi-account Gemini Web CDP, CLI &amp; Desktop MCP"');

    const expandedHtml = renderToStaticMarkup(
      createElement(SidebarContent, {
        effectivePath: '/gemini',
        basePath: '/w/node-1/assist',
        isWindows: true,
        isExperiment: false,
        expanded: true,
        onToggleExpanded: () => {},
        collapsedGroups: { claude: true },
      }),
    );
    expect(expandedHtml).toContain('sidebar-expanded');
    expect(expandedHtml).toContain('Core &amp; Kernel');
    expect(expandedHtml).toContain('Google AI');
    expect(expandedHtml).toContain('Optional');
    expect(expandedHtml).toContain('Platform &amp; Ops');
    expect(expandedHtml).toContain('Connectors');
    expect(expandedHtml).toContain('href="/w/node-1/assist/"');
    expect(expandedHtml).toContain('href="/w/node-1/assist/gemini"');
    // Collapsed Claude group hides its child items while keeping header.
    expect(expandedHtml).not.toContain('href="/w/node-1/assist/sessions"');
    // Windows filter removes Linux-only dashboards.
    expect(expandedHtml).not.toContain('/terminal-dashboard');
    expect(expandedHtml).not.toContain('/process-dashboard');
  });
});
