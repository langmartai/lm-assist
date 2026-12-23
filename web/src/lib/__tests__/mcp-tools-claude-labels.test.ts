import { describe, it, expect } from 'vitest';
import { categoryDisplayMeta, toolEcosystem } from '../mcp-tools';

describe('MCP Claude category labels and ecosystem classification', () => {
  it('labels Claude and Google AI categories clearly and distinguishes Claude-only vs shared tools', () => {
    expect(categoryDisplayMeta('session').label).toBe('Claude Sessions');
    expect(categoryDisplayMeta('mission').label).toBe('Claude Missions');
    expect(categoryDisplayMeta('worker').label).toBe('Claude Worker Role');
    expect(categoryDisplayMeta('agent').label).toBe('Claude Agents');
    expect(categoryDisplayMeta('memory').label).toBe('Claude Memory & Rules');
    expect(categoryDisplayMeta('ccr').label).toBe('Claude Code Remote (CCR)');
    expect(categoryDisplayMeta('claudeai').label).toBe('claude.ai Web');
    expect(categoryDisplayMeta('auth').label).toBe('Claude Auth');
    expect(categoryDisplayMeta('backup').label).toBe('Claude Backup');
    expect(categoryDisplayMeta('gemini-web').label).toBe('Gemini Web');
    expect(categoryDisplayMeta('antigravity').label).toBe('Antigravity');
    expect(categoryDisplayMeta('colab').label).toBe('Google Colab');

    expect(toolEcosystem({ name: 'list_recent_sessions', category: 'session' })).toBe('claude');
    expect(toolEcosystem({ name: 'search', category: 'core' })).toBe('claude');
    expect(toolEcosystem({ name: 'terminal_prompt', category: 'terminal' })).toBe('claude');
    expect(toolEcosystem({ name: 'windows_terminal_list', category: 'terminal' })).toBe('claude');

    expect(toolEcosystem({ name: 'list_projects', category: 'session' })).toBe('shared');
    expect(toolEcosystem({ name: 'session_status', category: 'core' })).toBe('shared');
    expect(toolEcosystem({ name: 'terminal_list', category: 'terminal' })).toBe('shared');
    expect(toolEcosystem({ name: 'windows_terminal_launch', category: 'terminal' })).toBe('shared');

    expect(toolEcosystem({ name: 'gemini_web_query', category: 'gemini-web' })).toBe('google');
    expect(toolEcosystem({ name: 'antigravity_list_sessions', category: 'antigravity' })).toBe('google');
    expect(toolEcosystem({ name: 'colab_web_query', category: 'colab' })).toBe('google');
  });
});
