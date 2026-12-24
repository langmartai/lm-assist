import { describe, it, expect } from 'vitest';
import { categoryDisplayMeta, toolEcosystem } from '@/lib/mcp-tools';

describe('gemini-tasks MCP category display', () => {
  it('classifies gemini-tasks under Google AI ecosystem', () => {
    expect(categoryDisplayMeta('gemini-tasks')).toEqual({
      label: 'Gemini Tasks',
      ecosystem: 'google',
    });
    expect(toolEcosystem({ name: 'gemini_task_list', category: 'gemini-tasks' })).toBe('google');
    expect(toolEcosystem({ name: 'gemini_task_report', category: 'gemini-tasks' })).toBe('google');
  });
});
