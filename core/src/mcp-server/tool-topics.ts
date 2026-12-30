// Which PLAYBOOK governs which tool — the single source of truth for the tool→topic
// mapping, deliberately free of dependencies (no prose, no store, no config).
//
// Two consumers, which is why it lives here rather than inside guide.ts:
//   1. `guide.ts` folds it into ALIASES, so guide(topic="data_get") resolves a TOOL name
//      to its topic.
//   2. `result-origin.ts` folds it into the per-result trailer, so a result names the
//      playbook that governs the tool that produced it (design layer 2).
//
// Keeping the map here means the trailer cannot drift from the playbooks it points at,
// and the trailer does not drag the whole guide content module into its import graph.
export const TOPIC_TOOLS: Record<string, string[]> = {
  sessions: ['list_recent_sessions', 'list_session_messages', 'session_dag', 'list_executions', 'get_execution', 'list_projects', 'rename_session'],
  knowledge: ['search', 'detail', 'search_memory', 'memory_projects', 'memory_map', 'memory_cross_host', 'memory_record', 'memory_file', 'memory_write', 'memory_import_candidates', 'memory_sync_status', 'rule_map', 'feedback'],
  data: ['data_catalog', 'data_request_access', 'data_get', 'data_query', 'data_search', 'data_put', 'data_delete', 'data_create_dataset', 'data_drop_dataset', 'data_keys', 'data_revoke_key', 'data_sync', 'data_sync_status', 'data_admin', 'data_export', 'data_import'],
  agents: ['agent_execute', 'agent_resume', 'agent_abort', 'get_execution', 'list_executions', 'browser_task'],
  terminals: ['terminal_open_tab', 'terminal_list', 'terminal_capture', 'terminal_prompt', 'terminal_slash', 'terminal_send', 'terminal_interrupt', 'send_session_message', 'get_message_status', 'cc_sessions', 'windows_terminal_create', 'windows_terminal_list', 'windows_terminal_send', 'windows_terminal_restart', 'windows_terminal_capture', 'windows_terminal_state', 'windows_terminal_launch', 'windows_terminal_close', 'windows_terminal_auto_handle'],
  ccr: ['ccr_preflight', 'ccr_load', 'ccr_mirror', 'ccr_connect', 'ccr_local_bridges', 'ccr_bridge_registry', 'ccr_remote_list', 'ccr_live_list', 'ccr_remote_stop', 'cc_sessions'],
  // node_profile/node_select join the NODES playbook: choosing WHERE work runs is a
  // cross-node concern, and a tool maps to exactly ONE topic.
  nodes: [
    'list_nodes', 'open_port_forward', 'close_port_forward', 'list_port_forwards', 'port_forward_stats',
    'node_profile', 'node_select', 'node_status', 'node_lifecycle', 'node_builds', 'node_upgrade',
    'fabric_probe', 'bus_publish', 'bus_read', 'bus_topics', 'scheduler_jobs',
    'component_list', 'component_manage', 'mcp_profile',
  ],
  'claude-ai': ['list_claudeai_conversations', 'read_conversation', 'conversation_tokens', 'conversation_fork', 'claudeai_create_conversation', 'claudeai_completion', 'delete_conversation', 'rename_conversation', 'claudeai_list_marketplaces', 'claudeai_list_marketplace_plugins', 'claudeai_list_plugins', 'claudeai_add_marketplace', 'claudeai_remove_marketplace', 'claudeai_set_plugin_enabled', 'list_claudeai_connectors', 'refresh_connector_tools', 'set_connector_tool_access', 'mcp_connectors'],
  account: ['auth_status', 'claude_code_usage', 'claude_code_account', 'claudeai_account', 'claudeai_active_sessions'],
  github: ['github_query', 'github_mutate'],
  colab: ['colab_query', 'colab_mutate', 'colab_web_query', 'colab_web_mutate'],
  files: ['fs_drives', 'fs_list', 'fs_stat', 'fs_read', 'preview_files', 'preview_consume_handoff', 'transfer_queue', 'transfer_send_file', 'transfer_list_remote', 'transfer_stats', 'transfer_cancel', 'transfer_status'],
  'ui-pages': ['ui_pages', 'ui_pages_control', 'ui_enable', 'ui_register', 'ui_list', 'ui_grants', 'ui_grant_release', 'ui_unregister', 'ui_screenshot', 'ui_multi_time_url', 'ui_entry_links', 'ui_entry_link_revoke', 'ui_one_time_url', 'ui_local_url'],
  roles: ['set_role', 'report_status', 'worker_status', 'list_workers', 'decide_gate'],
  // `mission_place`/`mission_schedule` live HERE, not on mission-controller: their trap
  // (go:true / ready is NOT placement) is documented in the missions playbook, and that
  // topic — unlike mission-controller — is part of bootstrap. A tool maps to ONE topic.
  missions: ['mission_create', 'mission_list', 'mission_query', 'mission_update', 'mission_control_status', 'mission_schedule', 'mission_place', 'mission_spawn'],
  'mission-controller': ['mission_executor_status', 'mission_sessions', 'mission_session_read', 'mission_session_drive', 'mission_session_control'],
  clusters: ['cluster_list', 'cluster_assign', 'cluster_unassign', 'cluster_describe'],
  'machine-access': ['machine_access'],
  backup: ['backup_run', 'backup_status', 'backup_list', 'backup_search', 'backup_read', 'backup_remove'],
  vm: ['vm_status', 'vm_create', 'vm_power', 'vm_snapshot', 'vm_delete'],
  antigravity: ['antigravity_list_sessions', 'antigravity_get_session', 'antigravity_search_sessions', 'antigravity_web_query', 'antigravity_web_mutate'],
  'gemini-web': ['gemini_web_query', 'gemini_web_mutate'],
  'gemini-tasks': ['gemini_task_list', 'gemini_task_get', 'gemini_task_create', 'gemini_task_claim', 'gemini_task_report', 'gemini_task_manage'],
  'host-execution': ['shell_exec', 'fs_write', 'fs_edit', 'fs_grep', 'git_query', 'git_mutate', 'http_probe', 'web_check'],
  backlog: ['backlog_list', 'backlog_get', 'backlog_create', 'backlog_update', 'backlog_link', 'backlog_unlink', 'backlog_review', 'backlog_discuss', 'backlog_remove', 'backlog_graph'],
  desktop: ['desktop_status', 'desktop_windows', 'desktop_screenshot', 'desktop_window', 'desktop_input', 'desktop_clipboard', 'desktop_process', 'desktop_wait_for', 'desktop_find_text', 'desktop_click_text'],
  elevated: ['elevated_status', 'elevated_exec', 'elevated_grant', 'elevated_revoke'],
  container: ['container_status', 'container_run', 'container_power', 'container_logs', 'container_delete'],
};

/** tool name → topic, built once from TOPIC_TOOLS. A tool listed under two topics
 *  (e.g. `cc_sessions` under terminals AND ccr) resolves to the LAST one declared —
 *  the more specific playbook, which is the one worth pointing a caller at. */
const TOOL_TO_TOPIC: Record<string, string> = {};
for (const [topic, tools] of Object.entries(TOPIC_TOOLS)) for (const t of tools) TOOL_TO_TOPIC[t] = topic;

/**
 * PURE — the playbook topic governing `tool`, or null when the tool has no playbook
 * (bootstrap/guide themselves, plugin `ext__*` tools, anything unmapped). Callers treat
 * null as "say nothing": an unmapped tool must never produce a broken pointer.
 */
export function playbookTopicForTool(tool: string): string | null {
  if (!tool) return null;
  return TOOL_TO_TOPIC[tool] ?? null;
}
