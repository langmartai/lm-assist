/**
 * Per-tool output-size budget — the standing guard against the class of failure
 * that killed a conversation on 2026-07-25.
 *
 * WHAT HAPPENED: one `mission_list` call returned 1,757 KB and consumed 58% of a
 * live 110-message conversation, leaving it permanently unable to accept input.
 * The user-visible text in that whole conversation was only ~44K chars. Nobody
 * knew a single tool could do that until the conversation died.
 *
 * WHY A BUDGET FILE AND NOT JUST A CEILING: a ceiling alone tells you a tool is
 * too big today; it cannot tell you a NEW tool arrived unclassified, and it
 * cannot stop a tool that is under the ceiling from creeping toward it. The
 * audit that produced these numbers is a snapshot, and a snapshot rots. This
 * file is the ratchet that keeps it honest:
 *
 *   - every tool on the surface must be CLASSIFIED here (see the test); a tool
 *     that appears in `tools/list` with no entry FAILS the guard, so the next
 *     person to add a tool has to state what bounds its output,
 *   - a tool may SHRINK freely, but growing past its recorded budget FAILS,
 *   - the known-unbounded offenders are recorded with their measured size and a
 *     verdict, so they are tracked debt rather than silent breakage.
 *
 * Sizes are `textBytes`: the concatenated text of the MCP `content` blocks —
 * what actually lands in a conversation's context. Image blocks are deliberately
 * NOT counted by byte length: Claude tokenizes an image by its dimensions
 * (~≤1600 tokens), so a 950 KB base64 screenshot costs far less context than
 * 950 KB of text. Byte-counting images would flag the wrong tools.
 *
 * Measured 2026-07-26 on node 117 against live fleet data (50 missions, 1,313
 * memory records, 92 claude.ai plugins, 55 sessions, 22 backlog items).
 * Full audit: docs/mcp-tool-output-audit.md
 *
 * THE CONNECT-TIME TAX IS A SEPARATE BUDGET AND LIVES ELSEWHERE. Everything here
 * bounds what a tool RETURNS. `tools/list` itself cost 350,402 B / ~87.6K tokens
 * for 244 tools — paid by every conversation before a single call — and 40.3% of
 * it was ONE 751-byte `node` paragraph repeated on 188 tools. That is guarded by
 * mcp-catalog-size.test.ts, whose rule is different in kind: shared boilerplate is
 * multiplied by the surface, so its cost is length x tool count.
 */

/**
 * The ADVISORY budget, in bytes of result text.
 *
 * There is deliberately no hard ceiling in this file. The enforced ceiling is
 * `DEFAULT_MAX_RESULT_BYTES` in `result-cap.ts` (64 KiB, landed by
 * mission_f4055461 at the `configureMcpServer` seam both surfaces share,
 * overridable per node with `MCP_RESULT_MAX_BYTES`). Anything needing the hard
 * number imports it from there — one hard number, one owner. Even an alias here
 * would be a second name for it, and a second name is how two numbers start
 * drifting apart.
 *
 * SOFT does a different job from the cap. The cap is an enforcement backstop that
 * CUTS a result; SOFT is where a tool becomes worth *looking at*, well before
 * anything gets cut. Set from the measured distribution — of the 70 read-only
 * tools measured pre-cap, 60 already returned under 20 KB — so it keeps pressure
 * on the tools that need design work without nagging about the majority.
 *
 * A 50 KB hard ceiling was proposed by this audit and rejected on measurement:
 * `bootstrap` is 55,572 B by design (it loads every use case in one call), so
 * 50 KB would have truncated session onboarding on EVERY fresh connect, making a
 * truncation marker the first thing a new session read.
 */
export const TOOL_OUTPUT_SOFT_BYTES = 25 * 1024;

/** What bounds a tool's output today. */
export type BoundKind =
  /** A server-enforced maximum that holds regardless of arguments. */
  | 'HARD_LIMIT'
  /** offset+limit or cursor paging, with a bounded page. */
  | 'PAGINATED'
  /** A caller `limit` arg AND a sane default applied when it is omitted. */
  | 'CALLER_LIMIT_SANE_DEFAULT'
  /** A caller `limit` arg but unbounded when omitted — a trap for the default caller. */
  | 'CALLER_LIMIT_NO_DEFAULT'
  /** Returns an ack/scalar that cannot grow with fleet data. */
  | 'SMALL_BY_CONSTRUCTION'
  /** Serialises a whole collection with no bound at all. */
  | 'NOTHING';

export type Verdict =
  /** Under the soft ceiling and structurally bounded. */
  | 'SAFE'
  /** The generic per-result ceiling is a sufficient fix. */
  | 'NEEDS-CAP'
  /** A byte cap alone leaves it useless — needs a compact projection + paging. */
  | 'NEEDS-SUMMARY'
  /** Deliberately large but self-pages: each page stays under the ceiling and a `page`
   *  argument reaches the rest, so no page is ever truncated. */
  | 'PAGED';

export interface ToolBudget {
  /** Measured result text bytes on the audit fleet, or 0 for never-invoked tools. */
  measuredBytes: number;
  /** Ceiling for THIS tool. Growth past it fails the guard. */
  budgetBytes: number;
  bound: BoundKind;
  verdict: Verdict;
  /** True when the tool mutates state and is therefore never invoked by the guard. */
  write?: boolean;
  /** Why it is unbounded / what dominates the payload. */
  note?: string;
}

/**
 * Tools whose size the guard actually measures, because they are READ-ONLY and
 * safe to invoke repeatedly. `budgetBytes` is set above the measured value with
 * headroom for normal fleet drift — tight enough that a real regression trips it.
 */
export const MEASURED_BUDGETS: Record<string, ToolBudget> = {
  mcp_profile: {
    measuredBytes: 1249, budgetBytes: 4000, bound: 'HARD_LIMIT', verdict: 'SAFE',
    write: true,
    note: 'Fixed shape: this connector\'s effective profile/source/pin, the node default, one entry ' +
      'per SHIPPED profile (4 today: description + connector URL), the unpinned URL and a one-line ' +
      'connectorsHint. 1249 B = an unpinned read on a langmart-hub node (2026-09-23); a `set` adds ' +
      'a ~500 B note (~1.8 KB worst). Cannot grow with fleet, session or plugin count — only if ' +
      'someone adds a profile or writes a longer description, which is what the 4 KB ceiling is ' +
      'here to catch (mcp-profile-tool.test.ts checks it). Makes no claude.ai call. Marked write ' +
      'because `set` mutates the node default; called with no arguments it is a pure read.',
  },
  // ── the unbounded registry dumps (tracked debt) ─────────────────────────
  claudeai_list_plugins: {
    measuredBytes: 32995, budgetBytes: 46000, bound: 'NOTHING', verdict: 'NEEDS-SUMMARY',
    note: 'PRE-CAP 1,156,396 B (~12.6 KB per plugin x 92) — 82.3% of it the per-plugin skills manifest. Now projected to a capability count map. Grows with an ecosystem outside this repo.',
  },
  mission_query: {
    measuredBytes: 34102, budgetBytes: 48000, bound: 'NOTHING', verdict: 'NEEDS-SUMMARY',
    note: 'PRE-CAP 960,675 B (~19.2 KB per mission). Was 168 KB at the incident, grew 5.6x, now projected.',
  },
  mission_list: {
    measuredBytes: 34132, budgetBytes: 48000, bound: 'NOTHING', verdict: 'NEEDS-SUMMARY',
    note: 'PRE-CAP 923,758 B, 54.6% of it per-record REVISION HISTORY. Schema was {node} only — no way to ask for less; now takes detail/limit/offset/id.',
  },
  memory_map: {
    measuredBytes: 36053, budgetBytes: 50000, bound: 'PAGINATED', verdict: 'NEEDS-CAP',
    note: 'PRE-CAP 827,724 B = 1,313 records x 629 B. NO fat field (widest 143 B), so projection could ' +
      'not fix it — paginated instead (default 60). THE MONOTONIC GROWTH IS NOT THEORETICAL: the same ' +
      'map measured 1,323 records on 2026-07-26, up 10 from the audit days earlier, because records ' +
      'are never pruned and every host mirror re-emits the whole set. Being bounded was not enough — ' +
      'it returned a BARE ARRAY, so 60 of 1,323 read as the complete map; it now reports ' +
      'total/shown/offset/hasMore plus the next call (bl_8a737823).',
  },
  mission_workflow_list: {
    measuredBytes: 13498, budgetBytes: 30000, bound: 'PAGINATED', verdict: 'SAFE',
    note: 'WAS 65,829 B — truncated at the ceiling with a {node}-only schema, the second dead end. ' +
      'Fixed by the body projection + detail/limit/offset: 13,498 B measured 2026-07-26, a 4.9x cut, ' +
      'and it no longer truncates at all.',
  },
  mission_changes: {
    measuredBytes: 23013, budgetBytes: 40000, bound: 'PAGINATED', verdict: 'NEEDS-CAP',
    note: 'WAS 65,829 B (truncated). Now 23,013 B via the actor projection + paging. Revs only ' +
      'accumulate, so this one keeps climbing by construction — narrow with sinceRev/sinceTs.',
  },
  bootstrap: { measuredBytes: 51388, budgetBytes: 65536, bound: 'PAGINATED', verdict: 'PAGED', note: 'Deliberately large — loads every use-case playbook. As of 2026-08-05 (bl_057c3e0b) it ' +
    'SELF-PAGES: the no-arg call returns page 1 (a manifest + the first run of playbooks) and a ' +
    '`page` argument reaches the rest. Each page is packed from whole sections to stay under the ' +
    'result ceiling (page-1 measured 51,388 B against the 65,536 default), so NO page is ever ' +
    'truncated — the pagination adapts to MCP_RESULT_MAX_BYTES (a raised ceiling collapses it back ' +
    'to one page). The bulk is STATIC prose (GUIDES sections) + admin content-registry overrides + ' +
    'a clusterBlock that grows with CLUSTER count (2-3), not nodes/sessions/missions; prose is what ' +
    'moves the number, and paging is what keeps any single result safe.' },
  data_keys: {
    measuredBytes: 61574, budgetBytes: 78000, bound: 'PAGINATED', verdict: 'NEEDS-CAP',
    note: 'PRE-PAGING 61,574 B and climbing — it was 55,967 B at the audit and reached 94% of the ' +
      'ceiling before anyone touched it, purely from the fleet issuing keys. Its handler took ' +
      '`_args` and enumerated everything. Now limit/offset with a 25 default AT THE MCP LAYER ONLY: ' +
      'GET /data/keys is what the web UI Data page reads.',
  },
  cc_sessions: { measuredBytes: 20578, budgetBytes: 29000, bound: 'NOTHING', verdict: 'NEEDS-SUMMARY', note: '~950 B per session x 55.' },
  windows_terminal_list: { measuredBytes: 52395, budgetBytes: 73000, bound: 'NOTHING', verdict: 'NEEDS-SUMMARY', note: '~950 B per terminal x 55.' },
  mission_graph: { measuredBytes: 42771, budgetBytes: 60000, bound: 'NOTHING', verdict: 'NEEDS-CAP', note: 'Nodes+edges for every mission.' },
  ccr_cloud_list: { measuredBytes: 41480, budgetBytes: 58000, bound: 'NOTHING', verdict: 'NEEDS-CAP', note: '~829 B per cloud session x 50.' },
  gemini_task_list: {
    measuredBytes: 12000, budgetBytes: 25000, bound: 'PAGINATED', verdict: 'SAFE',
    note: 'Paged summary (default limit 30, slimmed rows, summaryExcerpt<=300 chars) + graph mode (default 50 nodes).',
  },
  backlog_list: { measuredBytes: 22351, budgetBytes: 30000, bound: 'PAGINATED', verdict: 'SAFE', note:
    'WAS 65,833 B on 2026-08-12 (90 visible items x ~800 B full rows; 24,015 -> 46,625 -> 65,833 in under three ' +
    'weeks) — past both its 60,000 budget AND the 65,536 enforced ceiling, so the ROUTINE no-arg call was being ' +
    'silently TRUNCATED, the exact failure the cap must never shape. Fixed by bounding the page, not the budget ' +
    '(bl_9df7c6d4): default limit 30 (was 100), rows slimmed (the lastUpdatedBy actor — ~240 B/row of addressing ' +
    'detail — collapses to a kind:id8 `by`; dup `version` and `removed:false` dropped), meta stays ' +
    'total/shown/offset/hasMore + the route counts so a page never reads as the whole set. 30 slim rows + result ' +
    'footers measured 22,351 B e2e on the same 90-item fleet data. Budget 30,000: the page COUNT is fixed, so ' +
    'only per-row width (titles/tags/edges) moves this — 1.34x headroom, in line with the other paged entries. ' +
    'Pinned offline by backlog-output-size.test.ts.' },
  session_footprints: { measuredBytes: 19547, budgetBytes: 27000, bound: 'NOTHING', verdict: 'NEEDS-CAP' },
  backlog_graph: { measuredBytes: 20179, budgetBytes: 32000, bound: 'PAGINATED', verdict: 'SAFE', note:
    'GREW 13,146 -> 25,461 -> 47,843 B (2026-08-06 -> 08-12; the fleet backlog only accumulates) — on the ' +
    'backlog_list slope toward the ceiling. Now paged at the MCP layer (the /backlog web page keeps the full ' +
    'route): nodes sorted updatedAt-desc, default limit 50, slimmed to id/title/type/status/priority/tags ' +
    '(counts/updatedAt dropped, removed only when true, ~274 B each); edges are those WITHIN the shown page ' +
    'with edgesTotal/edgesShown reported so the omission is explicit — a raised {limit} reaches the whole ' +
    'graph. 50 nodes + within-page edges + result footers measured 20,179 B e2e on the 90-node/66-edge fleet ' +
    'data. Budget 32,000 = 1.59x headroom for node width + within-page edge density. Pinned offline by ' +
    'backlog-output-size.test.ts.' },
  list_session_messages: {
    measuredBytes: 65865, budgetBytes: 66000, bound: 'NOTHING', verdict: 'NEEDS-CAP',
    note: 'GREW 19,362 -> 27,840 B (+44%) DURING the audit session, and the guard caught it — the ' +
      'only live demonstration we have of the ratchet firing on real growth. Cause: it returns ' +
      'EVERY stored session-message with its full free-text body plus ack history, filterable by ' +
      'session/status but with NO limit. The audit itself sent four long messages to a sibling ' +
      'mission; that alone moved it 8 KB. It therefore grows with ordinary fleet chatter, not with ' +
      'anything rare. Budget raised deliberately to 45,000 with the reclassification, not to ' +
      'silence the failure. 2026-08-05: measured 65,865 B — it now RIDES THE 64 KiB RESULT CAP ' +
      '(truncated every call), so the byte number can no longer grow; what it needs is the sane ' +
      'default limit flagged below, not more budget. Budget set to the cap so the guard watches ' +
      'for the cap itself moving.',
  },
  terminal_list: { measuredBytes: 9007, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  machine_access: { measuredBytes: 6254, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  // Desktop automation reads. desktop_screenshot returns a FIXED caption plus an
  // IMAGE block — the image is deliberately NOT byte-counted (Claude tokenizes it
  // by dimensions), so its text is a couple hundred bytes regardless of screen
  // size. desktop_windows renders one line per window, hard-capped at MAX_WINDOWS
  // (100). desktop_status is a fixed readiness table. Measured on 117 (GNOME/4K)
  // 2026-08-05.
  desktop_screenshot: { measuredBytes: 520, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE', note: 'Text = a fixed caption + coord-mapping sentence; the screenshot itself is an image block, not counted by bytes.' },
  desktop_windows: { measuredBytes: 3200, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: '~130 B per window row, hard-capped at MAX_WINDOWS=100.' },
  desktop_status: { measuredBytes: 900, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE', note: 'Fixed readiness table + backend inventory + a few warnings.' },
  desktop_process: { measuredBytes: 3600, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE', note: '~65 B per row, hard-capped at MAX_PROCESS_ROWS=50.' },
  desktop_wait_for: { measuredBytes: 200, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE', note: 'One matched-window line or a timeout line.' },
  desktop_find_text: { measuredBytes: 5000, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: '~80 B per OCR line, hard-capped at MAX_TEXT_MATCHES=60.' },
  // VM + container doctors (loopback to /vm/status and /container/status). Both
  // return a fixed status block plus an inventory the service HARD-CAPS and
  // reports honestly: vm_status at MAX_VMS_LISTED=100 (vm/service.ts),
  // container_status at MAX_CONTAINERS_LISTED=100 (docker-backend list), each
  // with {total, truncated}; images are also capped at 100 and only fetched
  // when images=true. Env VALUES and secret-shaped argv tokens are redacted on
  // the container read path, which also keeps rows narrow. Measured 2026-08-12
  // on 117 (KVM doctor, empty VM inventory; Docker Engine 27.5.1 with the
  // node's production containers).
  vm_status: { measuredBytes: 390, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: 'Doctor + inventory capped at MAX_VMS_LISTED=100 with total/truncated; name= returns ONE VM in full.' },
  container_status: { measuredBytes: 2285, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: 'Doctor + inventory capped at MAX_CONTAINERS_LISTED=100 with total/truncated; env keys only, secret argv redacted; name=/images= widen deliberately.' },
  // Pluggable-UI reads. ui_pages renders one block per LOCAL lmui state file
  // (~/.lmui/dev-*.json) — bounded by how many dev servers a human runs on ONE
  // node, not by fleet data; ui_list is the gateway's registration list for
  // THIS owner (~230 B per UI) merged with the same local state. Honestly
  // NOTHING-bound (no cap, no paging) — the machine_access precedent. Measured
  // 2026-08-12 on 117 (9 local pages / 5 registrations).
  ui_pages: { measuredBytes: 1672, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  ui_list: { measuredBytes: 1185, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  // Honestly 'NOTHING': both serialise a whole collection with no caller limit (the
  // machine_access precedent). SAFE only because the collection is the IN-CLUSTER NODE
  // LIST — one row per node, a handful of tokens plus <=4KB of notes — not user data.
  // If a cluster ever grew large enough to matter, these need paging, not a bigger
  // budget: a cap that truncates a node list would hide candidates and make
  // "why not node X?" unanswerable, which is the whole point of the tool.
  node_profile: { measuredBytes: 2400, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  node_select: { measuredBytes: 3200, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  mission_control_status: { measuredBytes: 5442, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  memory_projects: { measuredBytes: 5149, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  guide: { measuredBytes: 8984, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: 'One topic per call. Measured on the LARGEST topic (`missions`, 8,984 B on 2026-07-26) — ' +
    'the earlier 5,127 B was a mid-sized one, so a growing topic read as flat. Still ~3x headroom.' },
  data_catalog: { measuredBytes: 4617, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  search_memory: { measuredBytes: 4359, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  list_projects: { measuredBytes: 4185, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  rule_sync_status: { measuredBytes: 1630, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  ccr_local_bridges: { measuredBytes: 3354, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  ccr_bridge_registry: { measuredBytes: 3354, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  ccr_live_list: { measuredBytes: 4614, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE', note:
    'Measured on 117, 2026-07-29, against a real account of 357 sessions. Default call (live only, ' +
    'limit 25, 1 page) = 4,614 B. The RAW upstream page this projects from is 544,910 B — the row ' +
    'projection is what makes the tool safe, so do not widen it back out. The limit ceiling is 40, ' +
    'set BY measurement: at ~495 B/row a ceiling of 100 measured 49,982 B, i.e. 2x over budget, so ' +
    'the bound would only have fired after the damage. `pages` (max 5) widens the SCAN, not the ' +
    'result, so it does not move this number.' },
  memory_sync_status: { measuredBytes: 1486, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  scheduler_jobs: { measuredBytes: 3031, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  rule_map: { measuredBytes: 2392, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  mission_sessions: { measuredBytes: 2185, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  list_recent_sessions: { measuredBytes: 4810, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  session_status: { measuredBytes: 2070, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  search: { measuredBytes: 1715, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  cluster_list: { measuredBytes: 1168, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  list_claudeai_connectors: { measuredBytes: 1168, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  bus_topics: { measuredBytes: 1059, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  claudeai_list_marketplaces: { measuredBytes: 998, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  claudeai_active_sessions: { measuredBytes: 974, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  list_nodes: { measuredBytes: 737, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  stall_status: { measuredBytes: 558, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  claudeai_account: { measuredBytes: 492, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  list_port_forwards: { measuredBytes: 451, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  rule_projects: { measuredBytes: 421, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  auth_status: { measuredBytes: 416, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  claude_code_account: { measuredBytes: 415, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  whatsapp_status: { measuredBytes: 353, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  claude_code_usage: { measuredBytes: 342, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  node_status: { measuredBytes: 331, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  data_sync_status: { measuredBytes: 263, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  fs_drives: { measuredBytes: 203, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  preview_files: { measuredBytes: 640, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: 'Capped at 200 items per set; returns compact URL + metadata lines, never raw file bytes.' },
  preview_consume_handoff: { measuredBytes: 960, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE', note: 'Text = prompt + sanitized labels + normalized annotation coords/notes; images are native MCP image blocks (not counted by text bytes).' },
  elevated_status: { measuredBytes: 168, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  transfer_stats: { measuredBytes: 156, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  node_builds: { measuredBytes: 155, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  port_forward_stats: { measuredBytes: 145, budgetBytes: 25000, bound: 'SMALL_BY_CONSTRUCTION', verdict: 'SAFE' },
  rule_import_candidates: { measuredBytes: 133, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  list_executions: { measuredBytes: 129, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  list_workers: { measuredBytes: 127, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  mission_view_list: { measuredBytes: 97, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },

  // ── read-only but need a target id; measured with a real id ─────────────
  fs_read: {
    measuredBytes: 65856, budgetBytes: 92000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'NEEDS-CAP',
    note: 'BETTER BOUNDED than this audit first classified it. Default 64 KiB (READ_DEFAULT_BYTES) ' +
      'and a HARD server clamp a caller cannot exceed: Math.min(maxBytes, READ_MAX_BYTES=1 MiB) in ' +
      'file-transfer/fs-inspect.ts, raisable only by the LM_FS_READ_MAX env var, never by a request ' +
      'arg. Also refuses secret files. Not the arbitrary-read hole it looked like.',
  },
  mission_neighbors: { measuredBytes: 26267, budgetBytes: 37000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'NEEDS-CAP', note: 'Depth arg; full records per neighbour.' },
  memory_file: { measuredBytes: 16760, budgetBytes: 25000, bound: 'NOTHING', verdict: 'NEEDS-CAP', note: 'Whole memory file; bounded only by the file on disk.' },
  mission_history: { measuredBytes: 13661, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  terminal_capture: { measuredBytes: 6279, budgetBytes: 25000, bound: 'HARD_LIMIT', verdict: 'SAFE', note: 'One pane of terminal text.' },
  backlog_get: {
    measuredBytes: 5860, budgetBytes: 25000, bound: 'NOTHING', verdict: 'NEEDS-CAP',
    note: 'MEASURED SMALL, STRUCTURALLY THE WORST COMPOUNDING CASE on the surface — and the ' +
      'clearest example of a SAFE rating that is an accident of which item got sampled. ' +
      'backlog.routes.ts reads it with includeHistory:true, and each OverlayChange embeds a FULL ' +
      'post-change state snapshot (doc-model.ts `state: S`), capped at 20 revs. So one call can ' +
      'return the current item PLUS 20 complete copies of its prior states, each carrying ' +
      'discussion (<=200 notes x 4000 chars) and reviews (<=100 x 4000). An item with an active ' +
      'discussion revised 20x is 300KB+; at the caps it is multi-MB. Unlike mission_list this IS ' +
      'full-state-per-rev, not diffs.',
  },
  mission_workflow_get: { measuredBytes: 5127, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  detail: { measuredBytes: 1119, budgetBytes: 25000, bound: 'PAGINATED', verdict: 'SAFE' },
  mission_workflow_history: { measuredBytes: 715, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  session_dag: { measuredBytes: 2213, budgetBytes: 25000, bound: 'NOTHING', verdict: 'SAFE' },
  data_search: { measuredBytes: 108, budgetBytes: 25000, bound: 'CALLER_LIMIT_SANE_DEFAULT', verdict: 'SAFE' },
  data_query: {
    measuredBytes: 65856, budgetBytes: 92000, bound: 'PAGINATED', verdict: 'NEEDS-CAP',
    note: 'PRE-PAGING 962,799 B on the `knowledge` dataset (997 records x ~966 B summarised) — it ' +
      'TRUNCATED at the ceiling and its schema offered no way to ask for less, the only true dead ' +
      'end on the surface. Fixed in three places because one was not enough (bl_47b5c8d8): ' +
      'top-level limit/offset with a 25 default at the MCP layer; a MAX_QUERY_ROWS ceiling in ' +
      'DataService.query so the REST path and the natively-paging sql backend are bounded too; and ' +
      'coercion of a numeric-STRING limit, which the relay sends and which made ' +
      'slice(offset, offset+limit) CONCATENATE (10 + "50" = "1050" -> 1,040 rows). ' +
      'Remeasure after deploy; datasets are user-extensible so this budget bounds the TOOL, not the data.',
  },
  data_export: {
    measuredBytes: 0, budgetBytes: 24000, bound: 'HARD_LIMIT', verdict: 'SAFE',
    write: true,
    note: 'Called with no arguments it is the INVENTORY — a pure read (one raw record count per ' +
      'dataset, plus a hub roster read when a replica exists), which is what the guard measures. ' +
      'Marked write because create writes a bundle file and delete removes one. Every list the ' +
      'renderer prints is capped by rows AND bytes (60 datasets / 11 KB, 10 orphans, 6 hints) and ' +
      'says what it dropped; worst cases (400 datasets, 500 orphans) are asserted under this budget ' +
      'by data-bundle/mcp-output-size.test.ts. Never prints records — counts and ids only.',
  },
};

/**
 * Tools the guard never invokes, each with the reason. Listed so coverage is a
 * checkable claim rather than an implicit gap: the test asserts every tool on
 * the live surface is either measured above or excused here.
 */
export const NOT_MEASURED: Record<string, string> = Object.fromEntries([
  // Mutating registry / state writes. NOTE: these are NOT safe by virtue of
  // being writes — a write echoes the full record plus its rev history, which
  // is exactly how backlog_create reached 63 KB in the incident. They need the
  // ceiling too; they simply cannot be measured by an automated guard.
  ...['mission_create', 'mission_update', 'mission_place', 'mission_spawn', 'mission_tag',
    'mission_onboard', 'mission_schedule', 'mission_view_set', 'mission_view_delete',
    'mission_session_drive', 'mission_session_answer', 'mission_session_control',
    'mission_session_resume', 'mission_workflow_set', 'mission_workflow_rollback',
    'backlog_create', 'backlog_update', 'backlog_link', 'backlog_unlink', 'backlog_review',
    'backlog_discuss', 'backlog_remove', 'feedback', 'memory_record', 'memory_write',
    'rule_record', 'data_put', 'data_delete', 'data_admin', 'data_create_dataset',
    'data_drop_dataset', 'data_revoke_key', 'data_sync', 'data_request_access',
    'set_role', 'report_status', 'decide_gate', 'bus_publish', 'cluster_assign',
    'cluster_unassign', 'cluster_describe', 'cowork_create_task', 'send_session_message',
    'rename_session',
  ].map((n) => [n, 'write: mutates state (echoes full record + rev history — still needs the ceiling)']),
  // Lifecycle / destructive.
  ...['agent_execute', 'agent_abort', 'agent_resume', 'node_upgrade', 'node_lifecycle',
    'ccr_load', 'ccr_mirror', 'ccr_connect', 'ccr_drive', 'ccr_remote_stop', 'ccr_restart',
    'ccr_cloud_restart', 'ccr_cloud_start', 'ccr_cloud_stop', 'ccr_cloud_drive',
    'ccr_cloud_answer', 'open_port_forward', 'close_port_forward', 'transfer_send_file',
    'transfer_queue', 'transfer_cancel', 'elevated_exec', 'elevated_grant', 'elevated_revoke',
    'terminal_prompt', 'terminal_slash', 'terminal_send', 'terminal_interrupt', 'terminal_open_tab',
    'windows_terminal_launch', 'windows_terminal_create', 'windows_terminal_send',
    'windows_terminal_auto_handle', 'windows_terminal_close', 'github_mutate', 'colab_mutate',
    'refresh_connector_tools', 'set_connector_tool_access', 'set_connector_auto_approve',
    // create/delete write the claude.ai account; `list` is bounded by construction (one line per
    // profile, never tool names), but the guard must not auto-invoke a tool that can create.
    'mcp_connectors',
    'claudeai_add_marketplace', 'claudeai_remove_marketplace', 'claudeai_set_plugin_enabled',
    'claudeai_login', 'browser_task',
  ].map((n) => [n, 'destructive/lifecycle: starts, stops or reconfigures real resources']),
  // Third-party side effects (sends a message, creates a conversation, spends).
  ...['claudeai_create_conversation', 'claudeai_completion', 'rename_conversation',
    'conversation_fork', 'delete_conversation', 'whatsapp_send', 'whatsapp_get_media',
  ].map((n) => [n, 'third-party side effect: writes to claude.ai or WhatsApp']),
  // Read-only, but need an id/argument the guard cannot synthesise safely, or
  // reach a remote/offline peer. Covered statically in the audit doc.
  ...['get_execution', 'mission_session_read', 'get_message_status', 'transfer_status',
    'ccr_cloud_read', 'ccr_cloud_repos', 'github_query', 'colab_query', 'whatsapp_list_chats',
    'whatsapp_read_messages', 'whatsapp_search', 'claudeai_list_marketplace_plugins',
    'read_conversation', 'conversation_tokens', 'data_get', 'memory_cross_host', 'memory_import_candidates',
    'rule_cross_host', 'worker_status', 'transfer_list_remote', 'bus_read',
    'windows_terminal_state', 'list_claudeai_conversations', 'ccr_preflight',
    'fabric_probe', 'mission_executor_status', 'fs_list', 'fs_stat',
    // Found by this guard's own coverage check on its first run — proof the
    // check works: both were missed by the hand-built audit list.
    'windows_terminal_capture', 'mission_view_get',
  ].map((n) => [n, 'read-only but needs a target id or a live peer; covered statically']),
  // Backup collector. These only resolve on the node that HOLDS the backup root
  // (107); anywhere else they return a short pointer, so an automated sweep here
  // would measure the pointer, not the tool. Bounds are structural instead:
  // backup_search caps `limit` at 100 with a per-hit snippet, backup_read caps
  // `maxBytes` at 1 MiB (64 KiB default), and backup_status renders a fixed
  // table of at most 5 targets plus a truncated secrets list.
  // Bounded by an explicit page the route clamps (search 25 hits, list 100 rows,
  // read 24 KiB) and asserted by backup-output-size.test.ts, which renders
  // worst-case data through the real renderers and measures the bytes.
  ...['gemini_task_get', 'gemini_task_create', 'gemini_task_claim', 'gemini_task_report', 'gemini_task_manage',
  ].map((n) => [n, 'gemini-tasks: single-task read (updatesLimit default 20, history opt-in) or state-mutating write/claim/admin action']),
  ...['backup_status', 'backup_list', 'backup_search', 'backup_read',
  ].map((n) => [n, 'collector-only read; page-bounded, size asserted by backup-output-size.test.ts']),
  ...['backup_run', 'backup_remove',
  ].map((n) => [n, 'write: starts a capture or deletes backed-up data (repacking an archive)']),
  // Data bundles. plan is a read, but apply/fetch/takeover write (and a received:<name>
  // plan copies a file into the store), so the tool classifies by its worst action. Its
  // renderer caps section rows (40 / 9 KB) and detail blocks (7 KB), and says what it
  // dropped; worst cases are asserted by data-bundle/mcp-output-size.test.ts.
  ...['data_import',
  ].map((n) => [n, 'write: imports a bundle into the data service, fetches one from a peer, or takes over a dataset']),
  // Desktop automation writes. desktop_input can also return a screenshot IMAGE
  // block (not byte-counted by design), but it synthesizes real pointer/keyboard
  // events, so it is a write and never auto-invoked by the guard.
  ...['desktop_window', 'desktop_input',
  ].map((n) => [n, 'write: synthesizes real pointer/keyboard/window events on the live desktop']),
  ...['desktop_clipboard',
  ].map((n) => [n, 'write: mutates the system clipboard (and get can echo arbitrary user-copied text)']),
  ...['desktop_click_text',
  ].map((n) => [n, 'write: OCRs then clicks a real pointer on the live desktop']),
  // Gmail + LinkedIn connectors. EVERY tool here (reads included) drives a real
  // logged-in CDP browser session, so the guard MUST NOT auto-invoke them — a
  // sweep would navigate the operator's live mailbox/feed. Bounds are structural
  // instead (route-level limits + the 64 KiB result cap), like the backup
  // collector above. 🔴 These were on the advertised surface with NO
  // classification until 2026-08-05: the coverage guard only fires against a live
  // Core that advertises them, and CI runs no live Core, so the gap slipped in
  // when the Gmail/LinkedIn connectors landed. Exposed by the desktop-automation
  // full-build test run on a live dev :3200 and classified here.
  ...['gmail_status', 'gmail_summary', 'gmail_drafts', 'gmail_forward', 'gmail_triage', 'gmail_login',
    'gmail_list_threads', 'gmail_read_thread', 'gmail_search', 'gmail_search_local', 'gmail_sync',
    'gmail_sync_status', 'gmail_attachments', 'gmail_attachment_download', 'gmail_bulk', 'gmail_schedule_cancel',
    'gmail_draft_send', 'gmail_draft_delete', 'gmail_untrash', 'gmail_settings', 'gmail_schedule_send',
    'gmail_rename_label', 'gmail_delete_label', 'gmail_labels', 'gmail_selfcheck', 'gmail_aliases',
    'gmail_send', 'gmail_reply', 'gmail_draft', 'gmail_archive', 'gmail_trash', 'gmail_mark_read',
    'gmail_star', 'gmail_spam', 'gmail_apply_label', 'gmail_remove_label', 'gmail_create_label', 'gmail_move_to',
  ].map((n) => [n, 'connector: drives a live logged-in Gmail CDP browser; unsafe to auto-invoke — route-bounded + 64 KiB capped']),
  ...['linkedin_status', 'linkedin_login', 'linkedin_list_conversations', 'linkedin_read_messages',
    'linkedin_search', 'linkedin_send_message', 'linkedin_read_feed', 'linkedin_read_notifications',
    'linkedin_post', 'linkedin_publish_article', 'linkedin_search_people', 'linkedin_follow',
    'linkedin_connect', 'linkedin_message_profile', 'linkedin_comment', 'linkedin_delete_post',
  ].map((n) => [n, 'connector: drives a live logged-in LinkedIn CDP browser; unsafe to auto-invoke — route-bounded + 64 KiB capped']),
  // windows_terminal_restart — the newer sibling of the already-classified
  // windows_terminal_* lifecycle tools; kills + relaunches a terminal.
  ...['windows_terminal_restart',
  ].map((n) => [n, 'destructive/lifecycle: restarts a Windows Terminal session']),
  // VM + container lifecycle writes (docs/vm-management.md, container-management.md).
  // Same class as the desktop writes: they allocate/power/destroy real host
  // resources — and this fleet serves production from containers — so the guard
  // must never auto-invoke them. vm_snapshot's `list` action is a read, but the
  // guard cannot choose the safe action, so the tool classifies by its worst one.
  // Echoes are a single VmInfo/ContainerInfo or an ack — route-bounded + 64 KiB capped.
  ...['vm_create', 'vm_power', 'vm_snapshot', 'vm_delete',
  ].map((n) => [n, 'write: creates/powers/snapshots/destroys a real VM on the host hypervisor']),
  ...['container_run', 'container_power', 'container_delete',
  ].map((n) => [n, 'write: runs/stops/removes a real container (this fleet serves production from containers)']),
  // container_logs is read-only but needs a container name the guard cannot
  // synthesise. Its output IS bounded: lines default 100 / max 1000 plus a hard
  // MAX_LOG_BYTES=100,000 keeping the TAIL with `truncated` reported — note
  // that 100,000 exceeds the 64 KiB result cap, so a max-size tail is trimmed
  // by the cap; `lines`/`since` are the narrowing arguments.
  ...['container_logs',
  ].map((n) => [n, 'read-only but needs a container name; tail bounded at lines<=1000 / MAX_LOG_BYTES=100,000']),
  // Pluggable-UI tools (docs -> ui-pages/manager.ts + /ui-pages/* routes).
  // ui_grants is the one id-scoped read: one UI's scope catalog + declared +
  // runtime grants as the gateway returns them — bounded by that UI's grant
  // list, small. The writes mutate gateway registration state or this node's
  // local lmui serving processes; every echo is a few fixed lines. ui_screenshot
  // UPLOADS a local image file to the platform — its RESULT is a one-line text
  // ack, NOT an image block, so the image-token accounting above never applies.
  ...['ui_grants', 'ui_entry_links',
  ].map((n) => [n, 'read-only but needs a uiId; one UI\'s scope catalog, grant list, or active multi-time entry links from the gateway']),
  ...['ui_register', 'ui_unregister', 'ui_enable', 'ui_grant_release', 'ui_multi_time_url', 'ui_entry_link_revoke', 'ui_one_time_url',
  ].map((n) => [n, 'write: mutates a pluggable-UI registration/grant or mints/revokes an entry URL on the platform gateway']),
  ...['ui_pages_control', 'ui_local_url',
  ].map((n) => [n, 'write: starts/stops a local lmui server process, its boot-respawn policy, or mints a LAN entry token']),
  ...['ui_screenshot',
  ].map((n) => [n, 'write: uploads a screenshot file to the platform gateway (returns a short text ack, no image block)']),
]);

/**
 * Read-only tools that the guard cannot safely auto-measure (they need a target
 * id or a live peer) but that are KNOWN UNBOUNDED when called without arguments.
 *
 * These are the audit's blind spot made explicit. They sit in `NOT_MEASURED`
 * because no id can be synthesised for them, which means an empirical sweep says
 * nothing about them — and "not measured" reads as "fine" unless it is written
 * down. Each returns a full transcript on a plain call.
 *
 * All three are now backstopped by the central 64 KiB ceiling, so they can no
 * longer kill a conversation; they will simply truncate. They are listed so the
 * follow-up work (a sane default, not just a cap) has a target.
 */
export const UNBOUNDED_BY_DEFAULT_UNMEASURED: Record<string, string> = {
  get_execution:
    'Merges the agent execution\'s FULL result text into the status object; grows with whatever the agent produced. No limit argument at all.',
  ccr_cloud_read:
    'The sneakiest of the three: its description implies `last_n` bounds the read, but there is NO default — omit it and the whole cloud-session transcript is returned.',
  mission_session_read:
    '`lastN` is undefined when omitted and forwarded as such, so a plain call returns the full session transcript. The route clamps to [1,2000] only when a value is supplied.',
};

/**
 * Third-party plugin tools (`ext__<plugin>__<tool>`) are exempt from per-tool
 * classification because the aggregator already enforces a universal hard cap
 * that no plugin can exceed: 1 MiB across all content blocks, over which the
 * whole result is replaced by a 4 KiB excerpt plus an explicit "too large"
 * notice (core/src/mcp-server/plugins/client.ts capResult), backed by an 8 MiB
 * unframed-output guard that kills a runaway child rather than the Core.
 *
 * That makes the ext surface the BEST-bounded one on the server — the opposite
 * of the intuition that third-party code is the least controlled. The guard
 * asserts this cap still exists rather than measuring 55 device-driving tools.
 */
export const EXT_TOOL_PREFIX = 'ext__';
export const EXT_AGGREGATOR_CAP_BYTES = 1024 * 1024;

/**
 * Tools observed hitting the enforced ceiling and being TRUNCATED, that expose
 * NO argument a caller could use to ask for less.
 *
 * This pairs a fact from each side of the guardrail. The truncation marker tells
 * the model, correctly, to "narrow the call instead of repeating it — pass this
 * tool's paging/filter arguments (limit / offset / cursor / status / since)".
 * But a tool whose input schema is `{node}` has no such argument, so the only
 * advice the marker can give is advice the caller cannot follow, and repeating
 * the call returns the same prefix forever.
 *
 * The cap still does its job — the conversation survives, which is the point.
 * These are the tools where it degrades into a dead end rather than a nudge, and
 * they are therefore the remaining projection/pagination work.
 *
 * This is a RATCHET, not a permanent excuse: the guard fails if a tool truncates
 * and is neither narrowable nor listed here, so a new one cannot appear quietly.
 * Entries should be DELETED as narrowing arguments are added, never appended to
 * out of convenience.
 */
export const TRUNCATING_WITHOUT_NARROWING: Record<string, string> = {
  // EMPTY, and that is the point — every tool observed truncating now exposes a way
  // to ask for less, so the marker's advice is always followable.
  //
  //   - data_query   (bl_47b5c8d8) took top-level limit/offset with a 25-row default;
  //                  the hard row ceiling moved into DataService.query so the REST path
  //                  and every backend are bounded too. 962,799 B -> a bounded page.
  //   - mission_workflow_list  gained detail/limit/offset + a body projection and now
  //                  measures 13,498 B, so it no longer truncates at all.
  //
  // Do not append here to make a failing guard pass. An entry is an admission that a
  // tool truncates into a dead end; the fix is a paging/filter argument.
};

/**
 * Argument names that let a caller ask for less. Used by the guard to decide
 * whether a truncating tool leaves its caller a way forward.
 */
export const NARROWING_ARG_PATTERN = /^(limit|offset|cursor|page|pageSize|max|maxBytes|count|lastN|depth|since|sinceRev|sinceTs|status|detail|before|after)$/i;

/** The marker `result-cap.ts` injects when it truncates. Detected, never parsed. */
export const TRUNCATION_MARKER = 'RESULT TRUNCATED';
