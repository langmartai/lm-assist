/**
 * MCP Tool Definitions
 *
 * Two terminology groups — KEEP THEM DISJOINT in descriptions:
 *
 *   "code session" / "local session" / "Claude Code session"
 *      = a Claude Code terminal/CLI session on the user's machine.
 *        Identified by a UUID. Lives in the session cache (LMDB).
 *        Has cwd, model, turns, tasks.
 *
 *   "conversation" / "claude.ai conversation" / "web conversation"
 *      = a chat at claude.ai/chat/<uuid> (the web app).
 *        Identified by a UUID. Lives in the user's claude.ai account.
 *        Has chat_messages, project_uuid, model, name.
 *
 * Both use UUIDs but they index different stores. The trigger words in
 * the user's prompt are what disambiguates. Tool descriptions should
 * use the group's vocabulary heavily and explicitly say "not the
 * other one" so the model picks the right tool when a user says
 * "show me my X from yesterday".
 */

// ─── search ──────────────────────────────────────────────────

export const searchToolDef = {
  name: 'search',
  description:
    'Search the user\'s past CODE SESSIONS (Claude Code terminal sessions on their machine). ' +
    'Trigger words: "session", "code session", "local session", "my past work on X", ' +
    '"did I work on Y". Natural-language queries are ranked by bm25 full-text search over ' +
    'the USER PROMPTS of every session on this node — assistant output and injected ' +
    'boilerplate are excluded, so hits reflect what was ASKED, not how long the ' +
    'transcript was. Every response names the path that answered it; if the ranked index ' +
    'cannot answer, the reply says so and why rather than returning an unranked list. ' +
    'Literal IDs (a session UUID, or K001 / K001.2) jump straight to the item. Returns ' +
    'results with `→ detail(id)` hints.\n\n' +
    'Searches SESSIONS, not knowledge entries — for knowledge use ' +
    '`data_search({dataset:"knowledge"})` or `search_memory`. Does NOT search claude.ai ' +
    'web conversations — for those, use `list_claudeai_conversations` then ' +
    '`read_conversation`.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string',
        description:
          'Natural language ("brent oil regime change"), keywords, a file path, or an ID ' +
          '(K001, K001.2, or a code session UUID).',
      },
      scope: {
        type: 'string',
        enum: ['24h', '3d', '7d', '30d', 'all'],
        description: 'How far back. Default 7d. Use "all" only for weeks/months-old work.',
      },
      project: {
        type: 'string',
        description:
          'Filter to a single project directory (e.g. "/home/user/my-project"). ' +
          'Omit unless the user is clearly scoped to one repo.',
      },
      limit: {
        type: 'number',
        description: 'Results per page (default 5, max 20).',
      },
      includeSynthetic: {
        type: 'boolean',
        description:
          'Also rank injected boilerplate (skill preambles, controller passes, compaction ' +
          'carryovers, teammate envelopes, templated reviews). Default false. These are ' +
          'indexed but excluded, because they are ~88% of all user-channel messages and ' +
          'would otherwise dominate every query.',
      },
      offset: { type: 'number', description: 'Pagination offset (default 0).' },
    },
    required: ['query'],
  },
};

// ─── detail ──────────────────────────────────────────────────

export const detailToolDef = {
  name: 'detail',
  description:
    'Read the full content of a CODE SESSION (Claude Code, local terminal session), a ' +
    'knowledge document, or a knowledge part — by the ID you got from `search`. Trigger ' +
    'words: "show me the code session", "open session X", "read knowledge K001", ' +
    '"details of that session". Default response is a summary (project, model, turn ' +
    'count, prompts, tasks for sessions; facts + files for knowledge). Pass `section` ' +
    'to drill into a part.\n\n' +
    'Does NOT read claude.ai web conversations — for those, use `read_conversation` ' +
    '(which expects a claude.ai conversation UUID, not a code session UUID).',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      id: {
        type: 'string',
        description:
          'A knowledge ID (K001), knowledge part ID (K001.2), code session UUID, or ' +
          'sessionId:index reference (e.g. "abc123:5" for turn 5 of code session abc123).',
      },
      section: {
        type: 'string',
        enum: ['facts', 'files', 'content', 'conversation'],
        description:
          'Which part to expand. Omit for summary. NOTE: section="conversation" returns ' +
          'the turns of a CODE SESSION (Claude Code turns) — NOT a claude.ai conversation. ' +
          'For a claude.ai conversation, use `read_conversation` instead.',
      },
      offset: {
        type: 'number',
        description: 'Pagination offset within a section (e.g. session turns).',
      },
      limit: { type: 'number', description: 'Items per page (default 10).' },
    },
    required: ['id'],
  },
};

// ─── feedback ──────────────────────────────────────────────────

export const feedbackToolDef = {
  name: 'feedback',
  description:
    'Record the user\'s feedback on a knowledge entry or code-session result you ' +
    'previously surfaced to them. Trigger words: "K001 is wrong", "that was outdated", ' +
    '"useful, save it", "irrelevant". The feedback flows into the knowledge store and ' +
    'influences future ranking.\n\n' +
    'Does NOT apply to claude.ai conversations.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      id: {
        type: 'string',
        description:
          'The ID of the item the user is reacting to (K001.2, K001, code session UUID, ' +
          'sessionId:index). Should come from a recent `search` or `detail` response.',
      },
      type: {
        type: 'string',
        enum: ['outdated', 'wrong', 'irrelevant', 'needs_update', 'useful'],
        description:
          'outdated = was correct, now stale | wrong = factually incorrect | ' +
          'irrelevant = not helpful in this context | needs_update = partially correct, ' +
          'edit needed | useful = surfaced the right thing.',
      },
      content: {
        type: 'string',
        description:
          'What specifically about it — quote the user when possible. Vague feedback like ' +
          '"good" is unhelpful.',
      },
    },
    required: ['id', 'type', 'content'],
  },
};

// ─── list_recent_sessions ──────────────────────────────────────────

export const listRecentSessionsToolDef = {
  name: 'list_recent_sessions',
  description:
    'List the user\'s recent CODE SESSIONS (Claude Code terminal sessions on their ' +
    'machine), most-recent first. For each session returns the UUID + last-activity ' +
    'time + the LAST ~20 real user prompts so you have enough context to know what ' +
    'each session is about. Trigger words: "recent sessions", "recent code sessions", ' +
    '"what code sessions did I have", "what local sessions", "what was I working on ' +
    'in Claude Code", "yesterday\'s sessions". Follow up with `detail(<uuid>)` for the ' +
    'full transcript.\n\n' +
    'For claude.ai web conversations (chats at claude.ai/chat/*), use ' +
    '`list_claudeai_conversations` instead.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      scope: {
        type: 'string',
        enum: ['24h', '3d', '7d', '30d', 'all'],
        description: 'How far back (default 7d).',
      },
      project: {
        type: 'string',
        description:
          'Filter to code sessions in a specific project directory. Omit to see all projects.',
      },
      limit: {
        type: 'number',
        description: 'Max sessions to return (default 5, max 20). Each session can be sizeable.',
      },
      prompts_per_session: {
        type: 'number',
        description:
          'How many of the most-recent user prompts to include per session ' +
          '(default 20, max 50). Lower if you want a tighter overview.',
      },
      prompt_char_limit: {
        type: 'number',
        description: 'Truncate each prompt at this many characters (default 120, max 500).',
      },
    },
  },
};

// ─── list_projects ──────────────────────────────────────────

export const listProjectsToolDef = {
  name: 'list_projects',
  description:
    'List local projects (codebases / git & GitHub repos / directories) on this node, ' +
    'combining directories with indexed Claude Code sessions AND local git/GitHub checkouts ' +
    'discovered under configured CWD roots (LM_ASSIST_CWD_ROOTS, <dataDir>/cwd-roots), ' +
    '<dataDir>/github-workdirs, common workspace folders under the home directory, and ' +
    'C:\\home on Windows. Sorted by most-recent activity. Trigger words: "what projects", ' +
    '"what repos am I working on", "list my projects", "last project I touched". Each entry ' +
    'shows the path, origin `owner/repo` (when git remote is configured), session count and/or ' +
    'git repo marker, and last-activity time. Follow up with `fs_list(path="...")`, ' +
    '`list_recent_sessions(project="...")`, or `github_query(action="repo/list")` for uncloned ' +
    'remote GitHub repos.\n\n' +
    'Respects `excludedPaths` in project-settings.json. claude.ai web conversations have their ' +
    'own project concept; use `list_claudeai_conversations` for those.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      scope: {
        type: 'string',
        enum: ['24h', '3d', '7d', '30d', 'all'],
        description: 'Only count projects with activity within this window (default 30d).',
      },
      source: {
        type: 'string',
        enum: ['all', 'sessions', 'repos'],
        description: 'Which sources to include: "all" (default, sessions + local git/GitHub repos), "sessions" (indexed Claude Code sessions only), or "repos" (local git/GitHub repos only).',
      },
      limit: { type: 'number', description: 'Max projects to return (default 20, max 100).' },
    },
  },
};

// ─── search_memory ──────────────────────────────────────────

export const searchMemoryToolDef = {
  name: 'search_memory',
  description:
    'Search the user\'s curated Claude memory files for a project — the markdown files ' +
    'at `~/.claude/projects/<slug>/memory/` plus any host mirrors. Trigger words: ' +
    '"my memory", "do I have notes on X", "memory says", "what did I save about Y", ' +
    '"check memory". These are the operator\'s OWN captured facts, feedback, references, ' +
    'and project notes — distinct from the knowledge store (which `search` covers, ' +
    'auto-extracted from code sessions) and distinct from claude.ai conversations.\n\n' +
    'By default (no `project`) it sweeps EVERY project\'s memory and tags each hit ' +
    'with its project — the right call for general "do I have notes on X" queries. ' +
    'Returns matching files with project, title, description, and a snippet around the match.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string',
        description: 'Keywords to grep for in memory file bodies + filenames + frontmatter.',
      },
      project: {
        type: 'string',
        description:
          'Optional. Absolute project directory to scope the search to ONE project. ' +
          'Omit it to search across all projects (the usual case).',
      },
      include_repo_mirror: {
        type: 'boolean',
        description:
          'Also search repo-mirrored memory files from other hosts (default false — only ' +
          'the live local dir). Set true for cross-host queries.',
      },
      limit: { type: 'number', description: 'Max files to return (default 10, max 30).' },
    },
    required: ['query'],
  },
};

// ─── list_claudeai_conversations ──────────────────────────────────────

export const listClaudeaiConversationsToolDef = {
  name: 'list_claudeai_conversations',
  description:
    'List the user\'s claude.ai web CONVERSATIONS (chats at claude.ai/chat/*), ' +
    'most-recent first. For each conversation returns the UUID + name + summary + ' +
    'the LAST ~20 user/assistant messages so you have context to know what each chat ' +
    'is about. Trigger words: "my conversations", "claude.ai conversations", "my web ' +
    'chats", "recent conversations", "find that chat about X", "what conversations ' +
    'did I have". Follow up with `read_conversation(conversation_uuid=...)` for full ' +
    'message history.\n\n' +
    'Does NOT list Claude Code terminal sessions — use `list_recent_sessions` for those. ' +
    'Different store, different UUID space, different verb.\n\n' +
    'Default limit is 5 (low because each conversation costs a per-item read against ' +
    'claude.ai). Set `include_messages: false` for a fast metadata-only list.\n\n' +
    'Requires a configured claude.ai session — returns a clear error otherwise. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      limit: {
        type: 'number',
        description:
          'Max conversations (default 5, max 20). Keep low when including messages — each ' +
          'item requires a separate API call to fetch its message tail.',
      },
      starred: { type: 'boolean', description: 'If true, only starred conversations.' },
      project_uuid: { type: 'string', description: 'Filter to a specific claude.ai project UUID.' },
      include_messages: {
        type: 'boolean',
        description:
          'Include the last few messages of each conversation (default true). Set false ' +
          'for a fast metadata-only listing.',
      },
      messages_per_conv: {
        type: 'number',
        description:
          'How many of the most-recent messages to include per conversation (default 20, ' +
          'max 50). Ignored when include_messages is false.',
      },
      message_char_limit: {
        type: 'number',
        description: 'Truncate each message body at this many characters (default 120, max 500).',
      },
    },
  },
};

// ─── read_conversation ──────────────────────────────────────

export const readConversationToolDef = {
  name: 'read_conversation',
  description:
    'Read a single claude.ai web CONVERSATION in full — the message tree of a chat at ' +
    'claude.ai/chat/<uuid>. Trigger words: "show me conversation X", "open chat", ' +
    '"read that conversation", "details of conversation Y", "what did I say in that ' +
    'chat". Pass the conversation_uuid you got from `list_claudeai_conversations`. ' +
    'Returns the conversation header (name, model, timestamps) plus paginated messages, ' +
    'each with sender + content blocks (text, tool_use, tool_result).\n\n' +
    'Does NOT read Claude Code sessions — `detail(<code-session-uuid>)` is for those. ' +
    'Even though both use UUIDs, they index different stores; passing a code session UUID ' +
    'here will fail at claude.ai\'s API.\n\n' +
    'Read-only. Does NOT cost tokens (it just fetches stored message history).',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      conversation_uuid: {
        type: 'string',
        description:
          'The UUID of the claude.ai conversation (from `list_claudeai_conversations`). ' +
          'Standard v4 UUID format.',
      },
      limit: {
        type: 'number',
        description:
          'Max messages to include in this response (default 20, max 200). Long ' +
          'conversations should be paginated via offset.',
      },
      offset: {
        type: 'number',
        description:
          'Start at the Nth message (default 0). For pagination through a long thread.',
      },
      max_chars_per_message: {
        type: 'number',
        description:
          'Truncate each message body at this many characters (default 600, max 4000). ' +
          'Increase for messages where the user wants the full text.',
      },
    },
    required: ['conversation_uuid'],
  },
};

// ─── multi-node support ──────────────────────────────────────
//
// A single user can have several lm-assist nodes connected at once (a laptop,
// a workstation, a server). They all reach claude.ai through the same MCP
// connector. Two pieces make that usable:
//
//   1. NODE_PARAM — an optional `node` selector injected into EVERY tool
//      (done in configure.ts). The hub routes the call to that node; once a
//      call lands on a worker it is already on the right node, so the worker
//      ignores the field.
//   2. listNodesToolDef — a `list_nodes` tool so the model can discover which
//      nodes exist before targeting one. The hub answers it from its live
//      registry of the user's connected workers; a lone worker answers with
//      just itself (fallback in tools/list-nodes.ts).

/**
 * Optional per-tool node selector. Injected into every tool's inputSchema.
 *
 * KEEP THIS SHORT — its cost is its length TIMES the tool count. It is injected
 * into ~280 tools, so it is the one string on this surface where a sentence costs
 * ~280 sentences. At 751 bytes it was 141,188 B of `tools/list`: 40.3% of the
 * entire catalogue, and 97% of all repeated-string waste on the surface — a
 * fixed ~35K-token tax every conversation paid before calling anything, for 188
 * copies of one paragraph (measured on node 117, 2026-07-26). Trimmed again
 * 2026-08-12: the tool count had grown 188→280, so the SAME string's total cost
 * grew ~24 KB and pushed the catalogue over budget; each byte here now costs
 * ~280 bytes on the wire. Trimmed a third time 2026-09-06 (286 tools, 321 B over the
 * 300,000 B budget on main): "before concluding absent" → "first", ~5 KB back.
 *
 * What survives here is only what a caller needs AT THE CALL SITE: where a value
 * comes from, what omitting it does, and the empty-result heuristic (which exists
 * to stop a model concluding an item is absent when it merely lives elsewhere).
 * The full explanation — cluster grouping, the retry recipe, the trigger phrases
 * — moved into `list_nodes`'s own description and `guide("clusters")`, where it
 * is paid for ONCE. Guarded by mcp-catalog-size.test.ts.
 */
export const NODE_PARAM = {
  type: 'string' as const,
  description:
    'hostId or hostname from `list_nodes`; omit = your default node. Results are SCOPED to ' +
    'that node — an EMPTY/"not found" read may mean the item lives on ANOTHER node; check ' +
    '`list_nodes` first.',
};

export const listNodesToolDef = {
  name: 'list_nodes',
  description:
    'List the lm-assist NODES/HOSTS connected for this user. Each node is a separate ' +
    'machine (laptop, workstation, server) running an lm-assist worker behind this one ' +
    'MCP connector. Trigger words: "which machine", "which host", "my other node", "the ' +
    'server", "list nodes", "what hosts are connected". Also call this BEFORE targeting a ' +
    'tool at a specific node via the `node` parameter, so you know the valid hostIds. ' +
    'Returns each node\'s hostId, hostname, platform, and online status.\n\n' +
    'HOW `node` ROUTING WORKS (the full version of the one-line note on every tool\'s `node` ' +
    'parameter — it lives here so the surface pays for it once instead of on all 188 tools). ' +
    'Nodes are grouped into CLUSTERS (see `cluster_list`; e.g. prod, stage). A call is SERVED ' +
    'BY the target node, so its results — sessions, cloud CCR sessions, registries, files — ' +
    'are SCOPED to that node/cluster. Omitting `node` uses the default (most-recently-' +
    'connected) node in YOUR cluster, which is correct for the single-node case. IMPORTANT: ' +
    'if a read comes back EMPTY or "not found", the item may simply live on ANOTHER ' +
    'node/cluster rather than being absent — call `list_nodes` / `cluster_list` and retry ' +
    'with `node=<a node on that cluster>` BEFORE concluding it does not exist. Target a node ' +
    'when the user says "on my server", "the other machine", "prod", "node X", etc. Full ' +
    'playbook: guide("clusters").\n\n' +
    'This is about PHYSICAL HOSTS behind the connector — not Claude Code code sessions ' +
    '(`list_recent_sessions`) and not claude.ai web conversations ' +
    '(`list_claudeai_conversations`).',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {},
  },
};
