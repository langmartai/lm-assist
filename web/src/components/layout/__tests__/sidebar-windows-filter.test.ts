import { describe, it, expect } from 'vitest';
import {
  buildNavHref,
  getVisibleNavGroups,
  isNavHrefActive,
} from '@/lib/nav-catalog';

describe('Sidebar filtering, active matching, and proxy href building', () => {
  it('filters linux-only and experiment-only items and handles root vs nested active/proxy URLs', () => {
    const winGroups = getVisibleNavGroups({ isWindows: true, isExperiment: false });
    const winHrefs = winGroups.flatMap((g) => g.items.map((i) => i.href));
    expect(winHrefs).not.toContain('/terminal-dashboard');
    expect(winHrefs).not.toContain('/process-dashboard');
    expect(winHrefs).not.toContain('/session-dashboard');
    expect(winHrefs).toContain('/gemini');
    expect(winHrefs).toContain('/antigravity');
    expect(winHrefs).toContain('/colab');

    const linuxExpGroups = getVisibleNavGroups({ isWindows: false, isExperiment: true });
    const linuxExpHrefs = linuxExpGroups.flatMap((g) => g.items.map((i) => i.href));
    expect(linuxExpHrefs).toContain('/terminal-dashboard');
    expect(linuxExpHrefs).toContain('/process-dashboard');
    expect(linuxExpHrefs).toContain('/session-dashboard');

    // Exact match for root `/`, prefix match for other routes.
    expect(isNavHrefActive('/', '/')).toBe(true);
    expect(isNavHrefActive('/', '')).toBe(true);
    expect(isNavHrefActive('/', '/sessions')).toBe(false);
    expect(isNavHrefActive('/gemini', '/gemini')).toBe(true);
    expect(isNavHrefActive('/gemini', '/gemini/settings')).toBe(true);
    expect(isNavHrefActive('/mcp-tools', '/mcp-tools-extra')).toBe(false);

    // Proxy-safe href generation.
    expect(buildNavHref('/', '')).toBe('/');
    expect(buildNavHref('/gemini', '')).toBe('/gemini');
    expect(buildNavHref('/', '/w/node-1/assist')).toBe('/w/node-1/assist/');
    expect(buildNavHref('/gemini', '/w/node-1/assist')).toBe('/w/node-1/assist/gemini');
  });
});
