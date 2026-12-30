import { describe, it, expect } from 'vitest';
import { NAV_GROUPS, OTHER_CONNECTORS } from '@/lib/nav-catalog';

describe('Sidebar nav catalog coverage and icon uniqueness', () => {
  it('groups all dashboard routes across core/google/claude/ops/others with zero duplicate iconIds', () => {
    const groupIds = NAV_GROUPS.map((g) => g.id);
    expect(groupIds).toEqual(['core', 'google', 'claude', 'ops', 'others']);

    const allItems = NAV_GROUPS.flatMap((g) => g.items);
    const hrefs = allItems.map((i) => i.href);
    const iconIds = allItems.map((i) => i.iconId);

    // Every item has a unique route and a unique icon.
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(new Set(iconIds).size).toBe(iconIds.length);

    // Key routes are placed in their intended groups.
    const expected: Record<string, string[]> = {
      core: ['/', '/components', '/mcp-tools', '/machines', '/clusters'],
      google: ['/gemini', '/gemini-tasks', '/antigravity', '/colab', '/gemini-playbooks'],
      claude: [
        '/sessions',
        '/session-dashboard',
        '/ccr',
        '/cowork',
        '/missions',
        '/mission-graph',
        '/mission-processes',
        '/harness',
        '/projects',
        '/tasks',
        '/search',
        '/memory',
        '/knowledge',
        '/skills',
        '/assist-content',
      ],
      ops: [
        '/backlog',
        '/data',
        '/scheduler',
        '/terminal-dashboard',
        '/process-dashboard',
        '/assist-resources',
      ],
      others: ['/gmail'],
    };

    for (const [groupId, routes] of Object.entries(expected)) {
      const group = NAV_GROUPS.find((g) => g.id === groupId);
      expect(group).toBeTruthy();
      expect(group!.items.map((i) => i.href)).toEqual(routes);
    }

    // Connectors section covers Gmail, WhatsApp, LinkedIn, GitHub, Desktop GUI, and VMs/Containers.
    expect(OTHER_CONNECTORS.map((c) => c.id)).toEqual([
      'gmail',
      'whatsapp',
      'linkedin',
      'github',
      'desktop-gui',
      'infra-virt',
    ]);
  });
});
