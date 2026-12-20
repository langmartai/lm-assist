/**
 * Antigravity local session MCP tools — read-only surface over
 * `/antigravity-sessions` and `/antigravity-sessions/:id`.
 *
 * Separate from Claude Code session tools (`list_recent_sessions` / `detail`).
 * Every tool carries the fleet `node` selector (withNodeParam in configure.ts),
 * so inspecting another node's Antigravity sessions works out of the box.
 */

import { ok, err, workerGetRaw, type McpToolResult } from './_passthrough';
import type {
  AntigravityListResult,
  AntigravitySearchResult,
  AntigravitySessionDetail,
  AntigravitySessionSummary,
} from '../../antigravity/types';

function fmtRelative(isoOrMs: string | number | null): string {
  if (isoOrMs === null || isoOrMs === undefined) return '?';
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return '?';
  const age = Date.now() - ms;
  if (age < 0) return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  if (age < 60_000) return 'just now';
  if (age < 3600_000) return `${Math.floor(age / 60_000)}m ago`;
  if (age < 86400_000) return `${Math.floor(age / 3600_000)}h ago`;
  if (age < 30 * 86400_000) return `${Math.floor(age / 86400_000)}d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

function shortStatus(status: string): string {
  return status.replace(/^CASCADE_RUN_STATUS_/, '').toLowerCase();
}

function formatList(data: AntigravityListResult): string {
  if (data.sessions.length === 0) {
    const extra = data.warnings.length ? `\nNote: ${data.warnings.join(' ')}` : '';
    return `No Antigravity sessions found (scope=${data.scope}, app=${data.app}, total=${data.total}).${extra}`;
  }
  const lines: string[] = [
    `Antigravity sessions (${data.sessions.length} of ${data.total}, offset=${data.offset}, scope=${data.scope}, app=${data.app}, sqlite=${data.sqliteDriver}):`,
    '',
  ];
  for (const s of data.sessions) {
    const title = s.title || '(untitled)';
    const when = fmtRelative(s.lastModifiedAt);
    const meta: string[] = [when, shortStatus(s.status), `${s.stepCount} steps`, s.storage.format];
    if (s.app === 'antigravity-cli') meta.push('cli');
    if (s.agentName) meta.push(`subagent:${s.agentName}`);
    if (s.childCount > 0) meta.push(`${s.childCount} subagent${s.childCount === 1 ? '' : 's'}`);
    if (s.storage.artifactCount > 0) meta.push(`${s.storage.artifactCount} artifact${s.storage.artifactCount === 1 ? '' : 's'}`);
    lines.push(`- ${s.id}  ·  ${meta.join(' · ')}`);
    lines.push(`  title: ${title}`);
    if (s.project || s.repo) {
      lines.push(`  project: ${s.project || '?'}${s.repo ? `  ·  repo: ${s.repo}` : ''}`);
    } else if (s.workspaces.length > 0) {
      lines.push(`  workspace: ${s.workspaces[0]}`);
    }
    if (s.parentConversationId) {
      lines.push(`  parent: ${s.parentConversationId}`);
    }
    lines.push(`  → antigravity_get_session(id="${s.id}")`);
  }
  if (data.hasMore) {
    lines.push('');
    lines.push(`More available: antigravity_list_sessions(offset=${data.offset + data.limit}, limit=${data.limit}, scope="${data.scope}", app="${data.app}")`);
  }
  if (data.warnings.length > 0) {
    lines.push('');
    lines.push(`Warnings: ${data.warnings.join(' | ')}`);
  }
  return lines.join('\n');
}

function formatSessionHeader(s: AntigravitySessionSummary): string[] {
  const lines: string[] = [
    `━━━ Antigravity session ${s.id} ━━━`,
    `title: ${s.title || '(untitled)'}`,
    `app: ${s.app} · status: ${shortStatus(s.status)} · steps: ${s.stepCount} · storage: ${s.storage.format}${s.storage.hasFullTranscript ? ' (+full)' : ''}`,
    `modified: ${s.lastModifiedAt ?? '?'} (${fmtRelative(s.lastModifiedAt)})`,
  ];
  if (s.lastUserInputAt) lines.push(`last user input: ${s.lastUserInputAt}`);
  if (s.lastUserViewAt) lines.push(`last user view: ${s.lastUserViewAt}`);
  if (s.project || s.repo || s.workspaces.length > 0) {
    const parts: string[] = [];
    if (s.project) parts.push(`project: ${s.project}`);
    if (s.repo) parts.push(`repo: ${s.repo}`);
    if (s.workspaces.length > 0) parts.push(`workspaces: ${s.workspaces.join(', ')}`);
    lines.push(parts.join(' · '));
  }
  if (s.parentConversationId) lines.push(`parent: ${s.parentConversationId}${s.agentName ? ` (agent: ${s.agentName})` : ''}`);
  if (s.planExecute) lines.push('plan_execute: true');
  if (s.killed) lines.push('killed: true');
  return lines;
}

function formatDetail(data: AntigravitySessionDetail): string {
  const lines: string[] = formatSessionHeader(data.session);
  const st = data.stats;
  lines.push(
    `transcript: ${data.transcriptSource} · step_lines: ${st.stepLines} · turns: ${st.conversationTurns} · prompts: ${st.userPrompts}` +
    (st.truncatedSteps > 0 ? ` · truncated_steps: ${st.truncatedSteps} (pass full=true for untruncated)` : ''),
  );
  if (st.usage) {
    lines.push(
      `tokens: in=${st.usage.inputTokens} cache_read=${st.usage.cacheReadTokens} out=${st.usage.outputTokens}` +
      (st.usage.models.length ? ` · models: ${st.usage.models.join(', ')}` : ''),
    );
  }

  if (data.recentPrompts && data.recentPrompts.length > 0) {
    lines.push('', `Recent user prompts (last ${data.recentPrompts.length}):`);
    for (const p of data.recentPrompts) {
      lines.push(`  [${p.stepIndex}] ${p.text}`);
    }
  }

  if (data.conversation) {
    lines.push('', `Conversation (${data.conversation.items.length} of ${data.conversation.total}, offset=${data.conversation.offset}):`);
    for (const turn of data.conversation.items) {
      const tag = turn.role === 'user' ? 'USER' : `ASSISTANT${turn.model ? ` (${turn.model})` : ''}`;
      const ts = turn.createdAt ? ` · ${turn.createdAt}` : '';
      lines.push('', `--- [${turn.stepIndex}] ${tag}${ts} ---`);
      if (turn.thinking) lines.push(`<thinking>\n${turn.thinking}\n</thinking>`);
      if (turn.text) lines.push(turn.text);
      if (turn.toolCalls && turn.toolCalls.length > 0) {
        lines.push(`tools: ${turn.toolCalls.map((t) => (t.argsPreview ? `${t.name}(${t.argsPreview})` : t.name)).join(', ')}`);
      }
      if (turn.truncatedFields && turn.truncatedFields.length > 0) {
        lines.push(`[compact truncated fields: ${turn.truncatedFields.join(', ')} — pass full=true]`);
      }
    }
    if (data.conversation.hasMore) {
      lines.push('', `More turns: antigravity_get_session(id="${data.session.id}", section="conversation", offset=${data.conversation.offset + data.conversation.limit}, limit=${data.conversation.limit})`);
    }
  }

  if (data.steps) {
    lines.push('', `Steps (${data.steps.items.length} of ${data.steps.total}, offset=${data.steps.offset}):`);
    for (const step of data.steps.items) {
      const extra: string[] = [step.source, step.status];
      if (step.model) extra.push(step.model);
      if (typeof step.exitCode === 'number') extra.push(`exit=${step.exitCode}`);
      if (step.createdAt) extra.push(step.createdAt);
      lines.push('', `--- [${step.stepIndex}] ${step.type} (${extra.join(' · ')}) ---`);
      if (step.thinking) lines.push(`<thinking>\n${step.thinking}\n</thinking>`);
      if (step.error) lines.push(`error: ${step.error}`);
      if (step.toolCalls && step.toolCalls.length > 0) {
        for (const tc of step.toolCalls) {
          lines.push(`tool: ${tc.name}${tc.argsPreview ? ` ${tc.argsPreview}` : ''}`);
        }
      }
      if (step.content) lines.push(step.content);
      if (step.truncatedFields && step.truncatedFields.length > 0) {
        lines.push(`[compact truncated fields: ${step.truncatedFields.join(', ')} — pass full=true]`);
      }
    }
    if (data.steps.hasMore) {
      lines.push('', `More steps: antigravity_get_session(id="${data.session.id}", section="steps", offset=${data.steps.offset + data.steps.limit}, limit=${data.steps.limit})`);
    }
  }

  if (data.artifacts && data.artifacts.length > 0) {
    lines.push('', `Artifacts (${data.artifacts.length}):`);
    for (const a of data.artifacts) {
      lines.push(`  - ${a.name} (${a.size} B, ${a.modifiedAt})  ${a.path}`);
    }
  } else if (data.section === 'artifacts') {
    lines.push('', 'Artifacts: (none)');
  }

  if (data.subagents && data.subagents.length > 0) {
    lines.push('', `Subagents (${data.subagents.length}):`);
    for (const sub of data.subagents) {
      lines.push(`  - ${sub.id} · ${sub.agentName || 'subagent'} · ${shortStatus(sub.status)} · ${sub.stepCount} steps · ${fmtRelative(sub.lastModifiedAt)}`);
    }
  } else if (data.section === 'subagents') {
    lines.push('', 'Subagents: (none)');
  }

  if (data.section === 'summary') {
    lines.push('', `Next: antigravity_get_session(id="${data.session.id}", section="conversation"|"steps"|"artifacts"|"subagents")`);
  }
  if (data.warnings.length > 0) {
    lines.push('', `Warnings: ${data.warnings.join(' | ')}`);
  }
  return lines.join('\n');
}

// ─── Tool definitions ────────────────────────────────────────────────────────

export const antigravityListSessionsToolDef = {
  name: 'antigravity_list_sessions',
  description:
    'List local Antigravity desktop (and optional CLI) sessions stored under ~/.gemini/antigravity. ' +
    'Separate from Claude Code sessions. Supports scope, project/repo, text query, app filter, ' +
    'and subagent visibility. Follow up with `antigravity_get_session(id=...)`. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      scope: { type: 'string', enum: ['24h', '3d', '7d', '30d', 'all'], description: 'Recency filter (default 30d).' },
      project: { type: 'string', description: 'Filter by workspace path, project name, or owner/repo.' },
      query: { type: 'string', description: 'Substring match across title, preview, workspace, id.' },
      app: { type: 'string', enum: ['desktop', 'cli', 'all'], description: 'Which app store (default desktop).' },
      include_subagents: { type: 'boolean', description: 'Include nested subagent conversations (default false).' },
      limit: { type: 'number', description: 'Max results 1-100 (default 20).' },
      offset: { type: 'number', description: 'Pagination offset (default 0).' },
    },
  },
};

export const antigravityGetSessionToolDef = {
  name: 'antigravity_get_session',
  description:
    'Get details for one local Antigravity session by UUID: summary (default), conversation turns ' +
    '(with FTS fallback for legacy .pb sessions), raw steps, artifacts, subagents, or all. ' +
    'Pass full=true to read transcript_full.jsonl. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      id: { type: 'string', description: 'Antigravity session UUID.' },
      section: {
        type: 'string',
        enum: ['summary', 'conversation', 'steps', 'artifacts', 'subagents', 'all'],
        description: 'View section (default summary).',
      },
      offset: { type: 'number', description: 'Turn/step offset (default 0).' },
      limit: { type: 'number', description: 'Page size 1-200 (default 20).' },
      full: { type: 'boolean', description: 'Read transcript_full.jsonl for untruncated fields.' },
      max_chars: { type: 'number', description: 'Per-entry char cap 200-20000 (default 4000).' },
      include_thinking: { type: 'boolean', description: 'Include model thinking blocks.' },
      include_tool_calls: { type: 'boolean', description: 'Include tool calls in conversation view.' },
    },
    required: ['id'],
  },
};

export const antigravitySearchSessionsToolDef = {
  name: 'antigravity_search_sessions',
  description:
    'Full-text search across local Antigravity session bodies (FTS5 BM25 with JSONL fallback). ' +
    'Finds prior decisions/errors/code inside past conversations. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      query: { type: 'string', description: 'Search terms (AND-matched).' },
      scope: { type: 'string', enum: ['24h', '3d', '7d', '30d', 'all'], description: 'Recency (default all).' },
      project: { type: 'string', description: 'Filter by workspace, project, or owner/repo.' },
      app: { type: 'string', enum: ['desktop', 'cli', 'all'], description: 'Store filter (default all).' },
      include_subagents: { type: 'boolean', description: 'Include nested subagents (default false).' },
      limit: { type: 'number', description: 'Max hits 1-50 (default 15).' },
    },
    required: ['query'],
  },
};

export const ANTIGRAVITY_SESSION_TOOL_DEFS = [
  antigravityListSessionsToolDef,
  antigravityGetSessionToolDef,
  antigravitySearchSessionsToolDef,
] as const;

// ─── Handlers ────────────────────────────────────────────────────────────────

function formatRawErr(raw: { error?: { code?: string; message?: string } }): string {
  const code = raw.error?.code;
  const msg = raw.error?.message || 'request failed';
  return code ? `${code}: ${msg}` : msg;
}

async function handleAntigravityListSessions(args: Record<string, unknown>): Promise<McpToolResult> {
  const qs = new URLSearchParams();
  if (args.scope) qs.set('scope', String(args.scope));
  if (args.project) qs.set('project', String(args.project));
  if (args.query) qs.set('query', String(args.query));
  if (args.app) qs.set('app', String(args.app));
  if (args.include_subagents === true) qs.set('includeSubagents', 'true');
  if (args.limit !== undefined) qs.set('limit', String(args.limit));
  if (args.offset !== undefined) qs.set('offset', String(args.offset));
  const url = qs.toString() ? `/antigravity-sessions?${qs}` : '/antigravity-sessions';
  const raw = await workerGetRaw(url, 20_000);
  if (!raw.success || !raw.data) return err(formatRawErr(raw));
  return ok(formatList(raw.data as AntigravityListResult));
}

async function handleAntigravityGetSession(args: Record<string, unknown>): Promise<McpToolResult> {
  const id = String(args.id || '').trim();
  if (!id) return err('id is required.');
  const qs = new URLSearchParams();
  if (args.section) qs.set('section', String(args.section));
  if (args.offset !== undefined) qs.set('offset', String(args.offset));
  if (args.limit !== undefined) qs.set('limit', String(args.limit));
  if (args.full === true) qs.set('full', 'true');
  if (args.max_chars !== undefined) qs.set('maxChars', String(args.max_chars));
  if (args.include_thinking === true) qs.set('includeThinking', 'true');
  if (args.include_tool_calls === true) qs.set('includeToolCalls', 'true');
  const url = `/antigravity-sessions/${encodeURIComponent(id)}${qs.toString() ? `?${qs}` : ''}`;
  const raw = await workerGetRaw(url, 30_000);
  if (!raw.success || !raw.data) return err(formatRawErr(raw));
  return ok(formatDetail(raw.data as AntigravitySessionDetail));
}

async function handleAntigravitySearchSessions(args: Record<string, unknown>): Promise<McpToolResult> {
  const query = String(args.query || '').trim();
  if (!query) return err('query is required.');
  const qs = new URLSearchParams({ query });
  if (args.scope) qs.set('scope', String(args.scope));
  if (args.project) qs.set('project', String(args.project));
  if (args.app) qs.set('app', String(args.app));
  if (args.include_subagents === true) qs.set('includeSubagents', 'true');
  if (args.limit !== undefined) qs.set('limit', String(args.limit));
  const raw = await workerGetRaw(`/antigravity-sessions/search?${qs}`, 25_000);
  if (!raw.success || !raw.data) return err(formatRawErr(raw));
  const data = raw.data as AntigravitySearchResult;
  if (data.hits.length === 0) {
    return ok(`No Antigravity session matches for "${data.query}" (source=${data.searchSource}, sqlite=${data.sqliteDriver}).`);
  }
  const lines = [`Antigravity search "${data.query}" (${data.hits.length} hit${data.hits.length === 1 ? '' : 's'}, source=${data.searchSource}, sqlite=${data.sqliteDriver}):`, ''];
  for (const h of data.hits) {
    const loc = h.repo || h.project || '';
    lines.push(`- ${h.sessionId} · ${fmtRelative(h.lastModifiedAt)} · ${h.field}${loc ? ` · ${loc}` : ''}`);
    lines.push(`  title: ${h.title || '(untitled)'}`);
    lines.push(`  snippet: ${h.snippet}`);
    lines.push(`  → antigravity_get_session(id="${h.sessionId}", section="conversation")`);
  }
  if (data.warnings.length) lines.push('', `Warnings: ${data.warnings.join(' | ')}`);
  return ok(lines.join('\n'));
}

export const ANTIGRAVITY_SESSION_HANDLERS: Record<
  string,
  (args: Record<string, unknown>) => Promise<McpToolResult>
> = {
  antigravity_list_sessions: handleAntigravityListSessions,
  antigravity_get_session: handleAntigravityGetSession,
  antigravity_search_sessions: handleAntigravitySearchSessions,
};
