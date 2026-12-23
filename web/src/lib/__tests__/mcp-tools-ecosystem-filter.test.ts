import { describe, it, expect } from 'vitest';
import { filterToolsByEcosystemAndQuery, type McpToolRow } from '../mcp-tools';

function mkTool(name: string, category: string, description = 'desc'): McpToolRow {
  return {
    name,
    category,
    module: 'core/src/mcp-server/tools/test.ts',
    scope: 'read',
    protected: false,
    defaultDescription: description,
    effectiveDescription: description,
    enabled: true,
    hasOverride: false,
  };
}

describe('filterToolsByEcosystemAndQuery', () => {
  it('filters by ecosystem tab and matches queries against readable category labels', () => {
    const rows = [
      mkTool('list_recent_sessions', 'session', 'Recent transcripts'),
      mkTool('list_projects', 'session', 'Repos and checkouts'),
      mkTool('gemini_web_query', 'gemini-web', 'Gemini Web CDP'),
      mkTool('antigravity_list_sessions', 'antigravity', 'Antigravity sessions'),
      mkTool('list_nodes', 'fleet', 'Online hosts'),
    ];

    expect(filterToolsByEcosystemAndQuery(rows, 'all', '').map((r) => r.name)).toHaveLength(5);
    expect(filterToolsByEcosystemAndQuery(rows, 'claude', '').map((r) => r.name)).toEqual(['list_recent_sessions']);
    expect(filterToolsByEcosystemAndQuery(rows, 'google', '').map((r) => r.name)).toEqual([
      'gemini_web_query',
      'antigravity_list_sessions',
    ]);
    expect(filterToolsByEcosystemAndQuery(rows, 'shared', '').map((r) => r.name)).toEqual([
      'list_projects',
      'list_nodes',
    ]);

    // Query matches readable display label "Claude Sessions" even though raw slug is "session".
    expect(filterToolsByEcosystemAndQuery(rows, 'all', 'claude session').map((r) => r.name)).toEqual([
      'list_recent_sessions',
      'list_projects',
    ]);
    expect(filterToolsByEcosystemAndQuery(rows, 'claude', 'claude session').map((r) => r.name)).toEqual([
      'list_recent_sessions',
    ]);
  });
});
