/**
 * Canonical Claude-ecosystem labeling for MCP tool definitions.
 *
 * Pure, zero-IO module (safe to import from configure.ts and the stdio server).
 * Adds an explicit `[Claude ...]` / `[claude.ai]` prefix to `description`,
 * optional disambiguation against Gemini / Antigravity surfaces, and a readable
 * `annotations.title` on every Claude-only tool — while keeping tool names, raw
 * category slugs, and shared/Gemini tools completely untouched.
 */

export type ClaudeToolTag =
  | 'Claude Code'
  | 'Claude'
  | 'Claude Memory'
  | 'Claude Rules'
  | 'Claude Mission'
  | 'Claude Worker'
  | 'Claude Agent'
  | 'Claude Chrome'
  | 'Claude CCR'
  | 'claude.ai'
  | 'Claude Cowork'
  | 'Claude Auth'
  | 'Claude Backup';

export interface ClaudeToolLabelSpec {
  tag: ClaudeToolTag;
  title: string;
  disambiguate?: string;
}

/**
 * Exact map of every ADVERTISED Claude-only MCP tool → its explicit tag, title,
 * and optional disambiguation note. Shared/non-Claude tools (`bootstrap`, `guide`,
 * `mcp_profile`, `session_status`, `list_projects`, generic `terminal_*`,
 * `windows_terminal_launch`, etc.) are deliberately excluded.
 */
export const CLAUDE_TOOL_LABELS: Readonly<Record<string, ClaudeToolLabelSpec>> = {
  // ── core (Claude-only: 3) ────────────────────────────────────────────────
  search: {
    tag: 'Claude Code',
    title: 'Claude Code: Search sessions',
    disambiguate: 'Claude Code only — for Antigravity/Gemini use antigravity_search_sessions or gemini_web_query.',
  },
  detail: {
    tag: 'Claude Code',
    title: 'Claude Code: Session or knowledge detail',
    disambiguate: 'Claude Code only — for Antigravity use antigravity_get_session.',
  },
  feedback: {
    tag: 'Claude Code',
    title: 'Claude Code: Session/knowledge feedback',
  },

  // ── session (Claude-only: 8; excludes shared list_projects) ──────────────
  list_recent_sessions: {
    tag: 'Claude Code',
    title: 'Claude Code: List recent sessions',
    disambiguate: 'Claude Code only — for Antigravity/Gemini use antigravity_list_sessions or gemini_web_query.',
  },
  stall_status: {
    tag: 'Claude Code',
    title: 'Claude Code: Session stall monitor status',
  },
  session_dag: {
    tag: 'Claude Code',
    title: 'Claude Code: Session message DAG',
    disambiguate: 'Claude Code sessions only (not Antigravity/Gemini).',
  },
  session_footprints: {
    tag: 'Claude Code',
    title: 'Claude Code: Cross-fleet session footprints',
    disambiguate: 'Claude Code sessions only (not Antigravity/Gemini).',
  },
  send_session_message: {
    tag: 'Claude Code',
    title: 'Claude Code: Send session message',
  },
  list_session_messages: {
    tag: 'Claude Code',
    title: 'Claude Code: List session messages',
  },
  get_message_status: {
    tag: 'Claude Code',
    title: 'Claude Code: Session message status',
  },
  rename_session: {
    tag: 'Claude',
    title: 'Claude: Rename session',
    disambiguate: 'Claude Code/CCR/Cowork sessions only (not Antigravity/Gemini).',
  },

  // ── memory & rules (15) ──────────────────────────────────────────────────
  search_memory: { tag: 'Claude Memory', title: 'Claude Memory: Search memory' },
  memory_projects: { tag: 'Claude Memory', title: 'Claude Memory: List projects' },
  memory_sync_status: { tag: 'Claude Memory', title: 'Claude Memory: Sync status' },
  memory_cross_host: { tag: 'Claude Memory', title: 'Claude Memory: Cross-host search' },
  memory_import_candidates: { tag: 'Claude Memory', title: 'Claude Memory: Import candidates' },
  memory_file: { tag: 'Claude Memory', title: 'Claude Memory: Read file' },
  memory_map: { tag: 'Claude Memory', title: 'Claude Memory: Query map' },
  memory_record: { tag: 'Claude Memory', title: 'Claude Memory: Read record' },
  memory_write: { tag: 'Claude Memory', title: 'Claude Memory: Write file' },
  rule_map: { tag: 'Claude Rules', title: 'Claude Rules: Query map' },
  rule_record: { tag: 'Claude Rules', title: 'Claude Rules: Read record' },
  rule_sync_status: { tag: 'Claude Rules', title: 'Claude Rules: Sync status' },
  rule_cross_host: { tag: 'Claude Rules', title: 'Claude Rules: Cross-host search' },
  rule_import_candidates: { tag: 'Claude Rules', title: 'Claude Rules: Import candidates' },
  rule_projects: { tag: 'Claude Rules', title: 'Claude Rules: Project summary' },

  // ── mission (30) ─────────────────────────────────────────────────────────
  mission_create: { tag: 'Claude Mission', title: 'Claude Mission: Create' },
  mission_list: { tag: 'Claude Mission', title: 'Claude Mission: List' },
  mission_update: { tag: 'Claude Mission', title: 'Claude Mission: Update' },
  mission_control_status: { tag: 'Claude Mission', title: 'Claude Mission: Controller status' },
  mission_place: { tag: 'Claude Mission', title: 'Claude Mission: Placement check' },
  mission_spawn: { tag: 'Claude Mission', title: 'Claude Mission: Spawn executor' },
  mission_executor_status: { tag: 'Claude Mission', title: 'Claude Mission: Executor status' },
  mission_sessions: { tag: 'Claude Mission', title: 'Claude Mission: List sessions' },
  mission_session_read: { tag: 'Claude Mission', title: 'Claude Mission: Read session' },
  mission_session_drive: { tag: 'Claude Mission', title: 'Claude Mission: Drive session' },
  mission_session_answer: { tag: 'Claude Mission', title: 'Claude Mission: Answer question' },
  mission_session_control: { tag: 'Claude Mission', title: 'Claude Mission: Control session' },
  mission_session_resume: { tag: 'Claude Mission', title: 'Claude Mission: Resume session' },
  mission_tag: { tag: 'Claude Mission', title: 'Claude Mission: Update tags' },
  mission_history: { tag: 'Claude Mission', title: 'Claude Mission: History' },
  mission_onboard: { tag: 'Claude Mission', title: 'Claude Mission: Onboard session' },
  mission_query: { tag: 'Claude Mission', title: 'Claude Mission: Query' },
  mission_neighbors: { tag: 'Claude Mission', title: 'Claude Mission: Neighbors' },
  mission_graph: { tag: 'Claude Mission', title: 'Claude Mission: Graph' },
  mission_view_set: { tag: 'Claude Mission', title: 'Claude Mission: Save view' },
  mission_view_list: { tag: 'Claude Mission', title: 'Claude Mission: List views' },
  mission_view_get: { tag: 'Claude Mission', title: 'Claude Mission: Get view' },
  mission_view_delete: { tag: 'Claude Mission', title: 'Claude Mission: Delete view' },
  mission_schedule: { tag: 'Claude Mission', title: 'Claude Mission: Schedule' },
  mission_changes: { tag: 'Claude Mission', title: 'Claude Mission: Recent changes' },
  mission_workflow_list: { tag: 'Claude Mission', title: 'Claude Mission: List workflows' },
  mission_workflow_get: { tag: 'Claude Mission', title: 'Claude Mission: Get workflow' },
  mission_workflow_set: { tag: 'Claude Mission', title: 'Claude Mission: Set workflow' },
  mission_workflow_history: { tag: 'Claude Mission', title: 'Claude Mission: Workflow history' },
  mission_workflow_rollback: { tag: 'Claude Mission', title: 'Claude Mission: Rollback workflow' },

  // ── worker (5) ───────────────────────────────────────────────────────────
  set_role: { tag: 'Claude Worker', title: 'Claude Worker: Set role' },
  report_status: { tag: 'Claude Worker', title: 'Claude Worker: Report status' },
  worker_status: { tag: 'Claude Worker', title: 'Claude Worker: Status' },
  list_workers: { tag: 'Claude Worker', title: 'Claude Worker: List workers' },
  decide_gate: { tag: 'Claude Worker', title: 'Claude Worker: Decide gate' },

  // ── agent (6) ────────────────────────────────────────────────────────────
  list_executions: { tag: 'Claude Agent', title: 'Claude Agent: List executions' },
  get_execution: { tag: 'Claude Agent', title: 'Claude Agent: Get execution' },
  agent_execute: { tag: 'Claude Agent', title: 'Claude Agent: Execute' },
  agent_abort: { tag: 'Claude Agent', title: 'Claude Agent: Abort execution' },
  agent_resume: { tag: 'Claude Agent', title: 'Claude Agent: Resume execution' },
  browser_task: { tag: 'Claude Chrome', title: 'Claude Chrome: Remote browser task' },

  // ── terminal (Claude-only: 11; excludes generic terminal_* & windows_terminal_launch) ─
  terminal_prompt: { tag: 'Claude Code', title: 'Claude Code Terminal: Send prompt' },
  terminal_slash: { tag: 'Claude Code', title: 'Claude Code Terminal: Send slash command' },
  terminal_interrupt: { tag: 'Claude Code', title: 'Claude Code Terminal: Interrupt (Ctrl-C)' },
  windows_terminal_list: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: List sessions' },
  windows_terminal_capture: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Capture screen' },
  windows_terminal_state: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Screen state' },
  windows_terminal_create: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Create session' },
  windows_terminal_send: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Send input' },
  windows_terminal_restart: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Restart session' },
  windows_terminal_auto_handle: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Auto-handle prompt' },
  windows_terminal_close: { tag: 'Claude Code', title: 'Claude Code Windows Terminal: Close session' },

  // ── ccr (18 advertised) ──────────────────────────────────────────────────
  cc_sessions: { tag: 'Claude Code', title: 'Claude Code: List live sessions' },
  ccr_preflight: { tag: 'Claude CCR', title: 'Claude CCR: Preflight check' },
  ccr_local_bridges: { tag: 'Claude CCR', title: 'Claude CCR: Local bridges' },
  ccr_live_list: { tag: 'Claude CCR', title: 'Claude CCR: List live sessions' },
  ccr_load: { tag: 'Claude CCR', title: 'Claude CCR: Load session replay' },
  ccr_mirror: { tag: 'Claude CCR', title: 'Claude CCR: One-way mirror' },
  ccr_connect: { tag: 'Claude CCR', title: 'Claude CCR: Connect remote control' },
  ccr_drive: { tag: 'Claude CCR', title: 'Claude CCR: Drive session' },
  ccr_remote_stop: { tag: 'Claude CCR', title: 'Claude CCR: Stop remote bridge' },
  ccr_restart: { tag: 'Claude CCR', title: 'Claude CCR: Restart local session' },
  ccr_cloud_restart: { tag: 'Claude CCR', title: 'Claude CCR: Restart cloud session' },
  ccr_cloud_start: { tag: 'Claude CCR', title: 'Claude CCR: Start cloud session' },
  ccr_cloud_repos: { tag: 'Claude CCR', title: 'Claude CCR: List cloud repos' },
  ccr_cloud_drive: { tag: 'Claude CCR', title: 'Claude CCR: Drive cloud session' },
  ccr_cloud_answer: { tag: 'Claude CCR', title: 'Claude CCR: Answer cloud question' },
  ccr_cloud_read: { tag: 'Claude CCR', title: 'Claude CCR: Read cloud transcript' },
  ccr_cloud_stop: { tag: 'Claude CCR', title: 'Claude CCR: Stop cloud session' },
  ccr_cloud_list: { tag: 'Claude CCR', title: 'Claude CCR: List cloud sessions' },

  // ── claudeai (21) ────────────────────────────────────────────────────────
  list_claudeai_conversations: { tag: 'claude.ai', title: 'claude.ai: List conversations' },
  read_conversation: { tag: 'claude.ai', title: 'claude.ai: Read conversation' },
  conversation_tokens: { tag: 'claude.ai', title: 'claude.ai: Conversation token usage' },
  conversation_fork: { tag: 'claude.ai', title: 'claude.ai: Fork conversation' },
  claudeai_list_marketplaces: { tag: 'claude.ai', title: 'claude.ai: List marketplaces' },
  claudeai_list_marketplace_plugins: { tag: 'claude.ai', title: 'claude.ai: List marketplace plugins' },
  claudeai_list_plugins: { tag: 'claude.ai', title: 'claude.ai: List plugins' },
  claudeai_create_conversation: { tag: 'claude.ai', title: 'claude.ai: Create conversation' },
  claudeai_completion: { tag: 'claude.ai', title: 'claude.ai: Send completion' },
  claudeai_add_marketplace: { tag: 'claude.ai', title: 'claude.ai: Add marketplace' },
  claudeai_remove_marketplace: { tag: 'claude.ai', title: 'claude.ai: Remove marketplace' },
  claudeai_set_plugin_enabled: { tag: 'claude.ai', title: 'claude.ai: Set plugin enabled' },
  delete_conversation: { tag: 'claude.ai', title: 'claude.ai: Delete conversation' },
  rename_conversation: { tag: 'claude.ai', title: 'claude.ai: Rename conversation' },
  list_claudeai_connectors: { tag: 'claude.ai', title: 'claude.ai: List connectors' },
  refresh_connector_tools: { tag: 'claude.ai', title: 'claude.ai: Refresh connector tools' },
  set_connector_tool_access: { tag: 'claude.ai', title: 'claude.ai: Set connector tool access' },
  set_connector_auto_approve: { tag: 'claude.ai', title: 'claude.ai: Set connector auto-approve' },
  mcp_connectors: { tag: 'claude.ai', title: 'claude.ai: Manage profile connectors' },
  claudeai_active_sessions: { tag: 'claude.ai', title: 'claude.ai: Active device sessions' },
  cowork_create_task: { tag: 'Claude Cowork', title: 'Claude Cowork: Create task' },

  // ── auth (5) ─────────────────────────────────────────────────────────────
  auth_status: {
    tag: 'Claude Auth',
    title: 'Claude Auth: Credential status',
    disambiguate: 'Claude credentials only (claude.ai cookie & Claude Code OAuth — not Gemini/Google).',
  },
  claude_code_account: { tag: 'Claude Code', title: 'Claude Code: OAuth account' },
  claude_code_usage: { tag: 'Claude Code', title: 'Claude Code: Quota & rate limits' },
  claudeai_account: { tag: 'claude.ai', title: 'claude.ai: Web account & plan' },
  claudeai_login: { tag: 'Claude Auth', title: 'Claude Auth: Guided re-login' },

  // ── backup (6) ───────────────────────────────────────────────────────────
  backup_run: { tag: 'Claude Backup', title: 'Claude Backup: Run capture' },
  backup_status: { tag: 'Claude Backup', title: 'Claude Backup: Health status' },
  backup_list: { tag: 'Claude Backup', title: 'Claude Backup: List items' },
  backup_search: { tag: 'Claude Backup', title: 'Claude Backup: Search items' },
  backup_read: { tag: 'Claude Backup', title: 'Claude Backup: Read item' },
  backup_remove: { tag: 'Claude Backup', title: 'Claude Backup: Remove item' },
};

/** True when `name` is a Claude-only MCP tool (own-key check avoids prototype keys). */
export function isClaudeOnlyTool(name: string): boolean {
  return Object.hasOwn(CLAUDE_TOOL_LABELS, name);
}

/**
 * Pure, idempotent decorator returning a shallow copy of a Claude-only tool def
 * with `[<tag>] ` prepended to `description`, optional disambiguation appended,
 * and `annotations.title` set. Non-Claude tools are returned untouched by reference.
 */
export function withClaudeLabeling<
  T extends { name: string; description?: string; annotations?: Record<string, unknown> },
>(def: T): T {
  if (!Object.hasOwn(CLAUDE_TOOL_LABELS, def.name)) return def;
  const spec = CLAUDE_TOOL_LABELS[def.name];
  const prefix = `[${spec.tag}] `;
  let description = def.description;
  if (typeof description === 'string') {
    if (!description.startsWith(prefix)) {
      description = `${prefix}${description}`;
    }
    if (spec.disambiguate && !description.includes(spec.disambiguate)) {
      description = `${description} (${spec.disambiguate})`;
    }
  }
  const nextAnnotations = {
    ...(def.annotations || {}),
    title: spec.title,
  };
  return {
    ...def,
    ...(typeof description === 'string' ? { description } : {}),
    annotations: nextAnnotations,
  };
}
