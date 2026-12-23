/**
 * Gmail connector MCP tools.
 *
 * ONE CDP-backed surface: this node drives a logged-in mail.google.com session
 * (the operator's OWN account) over the Chrome DevTools Protocol. Reads are LIVE
 * reads of the mail app; writes drive the real UI (compose/send, reply, save
 * draft).
 *
 * TWO read paths, deliberately: Gmail itself (gmail_search — whole mailbox, any
 * age, but a browser round-trip) and a LOCAL WINDOW CACHE (gmail_sync →
 * gmail_search_local — instant, offline, but only the days that were synced).
 * The cache is a convenience index, never the source of truth: Gmail still owns
 * history and read-state, which is why it is bounded to a window instead of
 * mirroring the mailbox. gmail_sync_status is what says how far back it reaches
 * — an empty local hit usually means "out of window", not "no such mail".
 *
 * Message bodies are read from Gmail's RAW RFC822 source by default: the
 * rendered view clips long messages ("[Message clipped]") and hides trimmed
 * quotes, so DOM scraping is lossy. `gmail_read_thread full:false` opts back
 * into the rendered view.
 *
 * 🔴 TRIAGE + LABEL WRITES ARE VERIFIED-OR-NOT, NEVER JUST "DONE". Driving a real
 * UI is not the same as knowing the change took, so gmail/actions.ts and
 * gmail/labels.ts return `verified` — true ONLY when the new state (or a Gmail
 * toast) was actually OBSERVED. Every handler below renders that distinction in
 * its TEXT: `verified:false` prints as UNVERIFIED with an explicit "it may not
 * have taken, re-read before relying on it". Printing an unverified mutation as
 * plain success is the one failure mode these tools exist to avoid — a caller
 * told "archived" who was not archived will act on a mailbox that never changed.
 *
 * NOT EXPOSED, on purpose: permanent delete, snooze, mute, importance and the
 * bulk verb. They compile and are reachable from cdp-client, but permanent
 * deletion must not be one tool call away from an LLM and the rest are
 * unverified against a live mailbox. Adding them is a scope decision, not a
 * cleanup.
 *
 * Each tool wraps this node's own `/gmail/*` REST route on loopback (single
 * source of truth), so the same behavior is reachable from the stdio MCP, the
 * HTTP `/mcp` endpoint, and remotely via the hub relay.
 *
 * Wiring: registered in EXPANDED_TOOL_DEFS + EXPANDED_HANDLERS (expanded.ts),
 * scoped in configure.ts TOOL_SCOPES, catalogued in registry/catalog.ts.
 */

import { ok, err, workerGet, workerGetLong, workerPost, workerPostLong, workerPostRaw, type McpToolResult } from './_passthrough';

// ─── tool defs ───────────────────────────────────────────────────────────────

// NOTE ON LENGTH: every byte here is multiplied by the whole advertised tool
// count at connect time (see __tests__/mcp-catalog-size.test.ts). Keep the
// trigger words — they drive tool selection — and cut everything else. Say the
// one thing a caller could get wrong; nothing else earns its bytes.

export const gmailStatusToolDef = {
  name: 'gmail_status',
  description:
    'Gmail connector status on this node: provider, active/disabled state, driver-browser login state, signed-in address. ' +
    'If loggedIn is false, run gmail_login. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      account: { type: 'string' as const, description: 'Optional account profile, email, label, or port.' },
    },
  },
};

export const gmailSummaryToolDef = {
  name: 'gmail_summary',
  description:
    'Mailbox at a glance on this node: how many arrived TODAY and how many of those are unread, ' +
    'unread in the last 7 days, inbox total, drafts, labels, send-as aliases, the newest arrival, ' +
    'and checkedAt/ageMs saying WHEN that was observed. Prefer the today/week counts over the ' +
    'all-time unread number, which on a real mailbox is thousands of old messages. ' +
    'Trigger words: "any new email", "how many unread", "mailbox summary". Served from cache by ' +
    'default (refreshed by the keep-alive); pass refresh:true to observe live. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      account: { type: 'string' as const, description: 'Optional account profile, email, label, or port.' },
      refresh: {
        type: 'boolean' as const,
        description: 'Drive the live page instead of returning the cached read. Slower; use when freshness matters.',
      },
      window: {
        type: 'string' as const,
        description:
          'Count mail in a time frame instead: "today", "yesterday", or "<N>d" (e.g. 7d, 30d). ' +
          'Answered from the local synced cache, so it is fast and drives no browser. Returns covered:false ' +
          'when the cache does not reach back that far — the count is then a FLOOR; run gmail_sync with a larger days=.',
      },
    },
  },
};

export const gmailDraftsToolDef = {
  name: 'gmail_drafts',
  description:
    'Draft lifecycle: mode "list" (default) enumerates drafts, "send" sends one, "delete" discards one. ' +
    'Trigger words: "my drafts", "send that draft", "delete the draft". gmail_draft CREATES drafts; this is ' +
    'how they are listed, sent and removed. send/delete need draftId from a list.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      mode: { type: 'string' as const, enum: ['list', 'send', 'delete'], description: 'Default "list".' },
      draftId: { type: 'string' as const, description: 'Required for send/delete; from mode:"list".' },
      limit: { type: 'number' as const, description: 'list only: max drafts to return (default 25).' },
    },
  },
};

export const gmailForwardToolDef = {
  name: 'gmail_forward',
  description:
    'Forward a thread to someone, optionally with a note above the forwarded content. ' +
    'Trigger words: "forward this to", "pass this on". Sends REAL mail from the operator account.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string' as const, description: '16-hex thread id (from gmail_list_threads / gmail_search).' },
      to: { type: 'string' as const, description: 'Recipient(s), comma-separated.' },
      body: { type: 'string' as const, description: 'Optional note placed above the forwarded message.' },
    },
    required: ['threadId', 'to'],
  },
};

export const gmailTriageToolDef = {
  name: 'gmail_triage',
  description:
    'Adjust how a thread behaves: action "mute"/"unmute" (stop it returning to the inbox), ' +
    '"important"/"unimportant", or "snooze" with until=tomorrow|later-today|next-week. ' +
    'Trigger words: "mute this thread", "snooze until tomorrow", "mark important". ' +
    'One tool rather than four: each MCP tool costs connect-time budget on EVERY session, and these are ' +
    'variations of one action.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string' as const, description: '16-hex thread id.' },
      action: {
        type: 'string' as const,
        enum: ['mute', 'unmute', 'important', 'unimportant', 'snooze'],
        description: 'What to do to the thread.',
      },
      until: {
        type: 'string' as const,
        enum: ['tomorrow', 'later-today', 'next-week'],
        description: 'snooze only. Default "tomorrow".',
      },
    },
    required: ['threadId', 'action'],
  },
};

export const gmailLoginToolDef = {
  name: 'gmail_login',
  description:
    'Launch a Chrome at mail.google.com on THIS node so the user can sign in (Google account + 2FA). ' +
    'Trigger words: "log in to Gmail", "connect Gmail". One-time — the session persists in a dedicated ' +
    'profile. ADMIN: launches a real browser. An already-authenticated profile returns loggedIn:true; ' +
    'otherwise a window opens, then poll gmail_status. Debug port 9224 (or 9240+ for extra profiles).',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      port: { type: 'number', description: 'Debug port (default auto-allocated: 9224 primary, 9240+ extra).' },
      headless: { type: 'boolean', description: 'No window (default false).' },
      profile: { type: 'string', description: "Persistent profile name (default 'gmail')." },
      account: { type: 'string', description: 'Optional account selector.' },
      label: { type: 'string', description: 'Optional human label.' },
      enabled: { type: 'boolean', description: 'Active state (default false).' },
    },
  },
};

export const gmailListThreadsToolDef = {
  name: 'gmail_list_threads',
  description:
    'List email threads in a Gmail view, newest first. Trigger words: "my email", "check my inbox", ' +
    '"what mail did I get". Returns sender, subject, snippet, date, unread flag and a threadId for ' +
    'gmail_read_thread. Defaults to the inbox; pass `label` for other views. Virtualized: returns the ' +
    'most-recent RENDERED threads up to `limit`, not full history — use gmail_search for older mail.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      account: { type: 'string', description: 'Optional account profile, email, label, or port.' },
      limit: { type: 'number', description: 'Default 25, max 100.' },
      label: { type: 'string', description: "Mailbox/label (default 'inbox'), e.g. 'Sent', 'Starred'." },
    },
  },
};

export const gmailReadThreadToolDef = {
  name: 'gmail_read_thread',
  description:
    'Open ONE Gmail thread and read its messages in order — sender, address, timestamp, body. Trigger ' +
    'words: "read that email", "open the thread from …". Pass `threadId` from gmail_list_threads or ' +
    'gmail_search.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      account: { type: 'string', description: 'Optional account profile, email, label, or port.' },
      threadId: { type: 'string', description: 'Thread id from a list/search result.' },
      full: {
        type: 'boolean',
        description:
          'Default true: read the raw RFC822 source, which is COMPLETE. false scrapes the rendered view, ' +
          'which clips long bodies ("[Message clipped]") and drops trimmed quotes.',
      },
    },
    required: ['threadId'],
  },
};

export const gmailSearchToolDef = {
  name: 'gmail_search',
  description:
    "Search Gmail SERVER-SIDE with its OWN query syntax — `from:a@b.com`, `is:unread`, " +
    '`has:attachment`, `subject:x`, `after:2026/01/01`, `label:work`, or plain words. Trigger words: ' +
    '"find the email from …", "search my mail for …", "unread email". Reaches the WHOLE mailbox at any ' +
    'age, but needs the browser — gmail_search_local is instant and covers only synced days.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      account: { type: 'string', description: 'Optional account profile, email, label, or port.' },
      query: { type: 'string', description: 'Gmail query, e.g. "from:bob is:unread".' },
      limit: { type: 'number', description: 'Default 25, max 100.' },
    },
    required: ['query'],
  },
};

export const gmailSearchLocalToolDef = {
  name: 'gmail_search_local',
  description:
    'Search the LOCAL cache of synced mail — instant, no browser. Plain words over sender/subject/' +
    'body; Gmail operators (`from:`, `is:unread`) are NOT parsed. Covers only the synced WINDOW, so ' +
    'no hits can mean out-of-window rather than absent (see gmail_sync_status) — for older mail or ' +
    'operator syntax use gmail_search.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      q: { type: 'string', description: 'Words to match.' },
      limit: { type: 'number', description: 'Default 25, max 100.' },
    },
    required: ['q'],
  },
};

export const gmailSyncToolDef = {
  name: 'gmail_sync',
  description:
    'Pull recent Gmail into this node\'s local cache so gmail_search_local answers instantly. Trigger ' +
    'words: "sync my mail", "refresh the Gmail cache". Drives the browser and is SLOW — a wide `days` ' +
    'can outlast the call budget, so widen in steps. Fetches only; sends nothing.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      days: { type: 'number', description: 'Window to pull (default 10, max 60).' },
      label: { type: 'string', description: "Mailbox to sync (default 'inbox')." },
    },
  },
};

export const gmailSyncStatusToolDef = {
  name: 'gmail_sync_status',
  description:
    'What this node\'s local Gmail cache holds: thread + message counts, oldest/newest dates, last ' +
    'sync, window size, data dir. The cache is a WINDOW (default 10 days), NOT the mailbox — older ' +
    'mail was never fetched, so check here before trusting an empty gmail_search_local. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object' as const, properties: {} },
};

export const gmailAttachmentsToolDef = {
  name: 'gmail_attachments',
  description:
    'List the attachments on ONE Gmail thread — filename, MIME type, size, which message, downloadable ' +
    'or not. Trigger words: "what\'s attached", "any attachments on that email". Pass `threadId` from ' +
    'a list/search. Metadata only — it does not download.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string', description: 'Thread id from a list/search result.' },
      limit: { type: 'number', description: 'Default 50, max 200.' },
    },
    required: ['threadId'],
  },
};

export const gmailSettingsToolDef = {
  name: 'gmail_settings',
  description:
    'Audit the account\'s Gmail settings — signature, vacation responder, forwarding addresses and ' +
    'filters. READ ONLY, changes nothing. Trigger words: "what\'s my signature", "is my out-of-office ' +
    'on", "is my mail being forwarded", "what filters do I have". Useful as a security check: an ' +
    'unexpected forwarding address is a classic account-compromise signal.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      filters: { type: 'number', description: 'How many filters to return. Default 40, max 200; the true total is always reported.' },
    },
  },
};

export const gmailScheduleSendToolDef = {
  name: 'gmail_schedule_send',
  description:
    'Compose a message and SCHEDULE it to go out later instead of sending now. Trigger words: ' +
    '"send this tomorrow morning", "schedule this email", "send it Monday". Real mail from the ' +
    "operator's account — it WILL be delivered at the chosen time unless cancelled in Gmail. " +
    'Presets depend on the current time of day; if one is not offered the error names what is.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      to: { type: 'string', description: 'Recipient address (or comma-separated addresses).' },
      subject: { type: 'string', description: 'Subject line.' },
      body: { type: 'string', description: 'Message body.' },
      when: {
        type: 'string',
        enum: ['tomorrow-morning', 'tomorrow-afternoon', 'monday-morning'],
        description: 'When to send. Default tomorrow-morning.',
      },
      cc: { type: 'string', description: 'Optional Cc.' },
      bcc: { type: 'string', description: 'Optional Bcc.' },
    },
    required: ['to', 'body'],
  },
};

export const gmailRenameLabelToolDef = {
  name: 'gmail_rename_label',
  description:
    'Rename an existing Gmail label. Trigger words: "rename that label", "call it something else". ' +
    'Use the label\'s FULL path for a nested label ("Parent/Child") — that is its real name. ' +
    'Renaming keeps every message on the label.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      from: { type: 'string', description: 'Current label name (full path if nested).' },
      to: { type: 'string', description: 'New label name.' },
    },
    required: ['from', 'to'],
  },
};

export const gmailDeleteLabelToolDef = {
  name: 'gmail_delete_label',
  description:
    'Delete a Gmail label. The LABEL is removed; the messages it was applied to are NOT deleted and stay ' +
    'in All Mail. Trigger words: "delete that label", "get rid of the label". Irreversible — a deleted ' +
    'label cannot be restored, only recreated empty.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      name: { type: 'string', description: 'Label name to delete (full path if nested).' },
    },
    required: ['name'],
  },
};

export const gmailBulkToolDef = {
  name: 'gmail_bulk',
  description:
    'Apply ONE action to MANY threads at once: archive, trash, read, unread, star, unstar. ' +
    'Trigger words: "archive all of these", "mark them all read", "star these three", "bin the lot". ' +
    'Capped at 25 threads per call — ids beyond the cap are REPORTED as failures, never silently ' +
    'dropped. Only threads whose change was CONFIRMED count as succeeded.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Thread ids from gmail_list_threads or gmail_search. Max 25 per call.',
      },
      action: {
        type: 'string',
        enum: ['archive', 'trash', 'read', 'unread', 'star', 'unstar'],
        description: 'The single action to apply to every listed thread.',
      },
    },
    required: ['threadIds', 'action'],
  },
};

export const gmailScheduleCancelToolDef = {
  name: 'gmail_schedule_cancel',
  description:
    'Cancel a scheduled send before it goes out. The message returns to Drafts, UNDELIVERED. ' +
    'Trigger words: "cancel that scheduled email", "don\'t send it after all", "un-schedule it", ' +
    '"stop that from sending". Takes the threadId from gmail_list_threads with label "scheduled". ' +
    'Only works while it is still pending — once Gmail sends it, it cannot be recalled.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string', description: 'Thread id from the scheduled view.' },
    },
    required: ['threadId'],
  },
};

export const gmailDraftSendToolDef = {
  name: 'gmail_draft_send',
  description:
    'Send a draft that is already saved in Gmail. Trigger words: "send that draft", "go ahead and send it", ' +
    '"send the draft I saved". Takes the `draftId` from gmail_drafts. This DELIVERS real mail from the ' +
    "operator's account — there is no undo.",
  inputSchema: {
    type: 'object' as const,
    properties: {
      draftId: { type: 'string', description: 'Draft id from gmail_drafts.' },
    },
    required: ['draftId'],
  },
};

export const gmailDraftDeleteToolDef = {
  name: 'gmail_draft_delete',
  description:
    'Discard a saved Gmail draft. Trigger words: "delete that draft", "throw away the draft", "never mind, ' +
    'bin it". Takes the `draftId` from gmail_drafts. Deletes the DRAFT only — it never touches a sent or ' +
    'received message. Irreversible.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      draftId: { type: 'string', description: 'Draft id from gmail_drafts.' },
    },
    required: ['draftId'],
  },
};

export const gmailUntrashToolDef = {
  name: 'gmail_untrash',
  description:
    'Restore a thread OUT of Trash and back to the Inbox. Use after a mistaken gmail_trash, or when the ' +
    'user says "undelete that", "get that back", "restore it from trash", "I deleted it by accident". ' +
    'Only works while the thread is still in Trash — Gmail purges Trash after 30 days and a purged ' +
    'thread is gone for good.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string', description: 'Thread id, e.g. from gmail_list_threads with label "trash".' },
    },
    required: ['threadId'],
  },
};

export const gmailAttachmentDownloadToolDef = {
  name: 'gmail_attachment_download',
  description:
    'Download ONE attachment from a Gmail thread and write the BYTES to disk on the node that runs it. ' +
    'Returns the saved path, true size, content-type and sha256 — not the file contents. Choose the file ' +
    'with `name`, or `index` (0-based) into gmail_attachments. Set inline:true to also get base64, which ' +
    'is refused above 256 KB. Trigger words: "download the attachment", "save that PDF", "get the file ' +
    'off that email".',
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string', description: 'Thread id from a list/search result.' },
      name: { type: 'string', description: 'Filename to download. Omit to use index.' },
      index: { type: 'number', description: '0-based index into the thread attachments. Default 0.' },
      saveDir: { type: 'string', description: 'Directory to write into. Defaults under the Gmail data dir.' },
      inline: { type: 'boolean', description: 'Also return base64 when the file is small. Default false.' },
    },
    required: ['threadId'],
  },
};

export const gmailSelfcheckToolDef = {
  name: 'gmail_selfcheck',
  description:
    'Drift check for the Gmail connector: probes the live mail app and returns a PASS/FAIL matrix. ' +
    "Run it when Gmail tools return plausible-but-WRONG data (one view serving another's rows, 0 " +
    'aliases, the wrong thread) or before trusting a bulk read. Never mutates mail: opens no unread ' +
    'thread, sends nothing, leaves no draft.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      deep: { type: 'boolean', description: 'Also probe attachments. Opens one more thread.' },
    },
  },
};

export const gmailLabelsToolDef = {
  name: 'gmail_labels',
  description:
    'List Gmail labels/mailboxes from the left nav with unread counts. Trigger words: "my Gmail ' +
    'labels", "what folders do I have". Pass a name as `label` to gmail_list_threads.',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object' as const, properties: {} },
};

export const gmailAliasesToolDef = {
  name: 'gmail_aliases',
  description:
    'List this Gmail account\'s "Send mail as" identities and which one is the DEFAULT. Trigger words: "which ' +
    'address do I send from", "my Gmail aliases". The default is NOT necessarily the signed-in address, so check ' +
    'here before sending, then pass `from` to gmail_send/gmail_reply/gmail_draft. Read-only.',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      refresh: { type: 'boolean', description: 'Re-read from Gmail settings instead of the cache (default false).' },
    },
  },
};

export const gmailSendToolDef = {
  name: 'gmail_send',
  description:
    'Compose and SEND a new email. Trigger words: "email X", "send an email to …". WRITE — sends real ' +
    "mail from the operator's real account immediately; no undo. Confirm recipient, subject and body " +
    'with the user first. Use gmail_draft to save without sending.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      to: { type: 'string', description: 'Recipient address(es), comma-separated.' },
      subject: { type: 'string', description: 'Subject.' },
      body: { type: 'string', description: 'Message body (markdown by default).' },
      from: {
        type: 'string',
        description: 'Send-as identity (see gmail_aliases). Defaults to the account default, which is NOT always the primary address.',
      },
      format: {
        type: 'string',
        enum: ['markdown', 'text', 'html'],
        description:
          "Default 'markdown' — rendered as real rich mail: bold, italics, links, bullet/numbered " +
          'lists, blockquotes.',
      },
    },
    required: ['to', 'body'],
  },
};

export const gmailReplyToolDef = {
  name: 'gmail_reply',
  description:
    'Reply to an existing Gmail thread. Trigger words: "reply to that email", "respond to the thread". ' +
    "Pass `threadId` plus `body`. WRITE — sent immediately to the thread's participants; no undo. " +
    'Confirm the wording first.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: {
      threadId: { type: 'string', description: 'Thread id to reply to.' },
      body: { type: 'string', description: 'Reply body (markdown by default).' },
      from: {
        type: 'string',
        description: 'Send-as identity (see gmail_aliases). Defaults to the account default, which is NOT always the primary address.',
      },
      format: {
        type: 'string',
        enum: ['markdown', 'text', 'html'],
        description: "Default 'markdown' (rich-rendered, as in gmail_send).",
      },
    },
    required: ['threadId', 'body'],
  },
};

export const gmailDraftToolDef = {
  name: 'gmail_draft',
  description:
    'Compose an email and SAVE AS DRAFT without sending. Trigger words: "draft an email to …", "write ' +
    'but do not send". Safer than gmail_send — lands in Drafts for review; delivers nothing.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      to: { type: 'string', description: 'Recipient address(es); may be empty.' },
      subject: { type: 'string', description: 'Subject.' },
      body: { type: 'string', description: 'Draft body (markdown by default).' },
      from: {
        type: 'string',
        description: 'Send-as identity (see gmail_aliases). Defaults to the account default, which is NOT always the primary address.',
      },
      format: {
        type: 'string',
        enum: ['markdown', 'text', 'html'],
        description: "Default 'markdown' (rich-rendered, as in gmail_send).",
      },
    },
    required: ['body'],
  },
};

// ─── triage + label defs ─────────────────────────────────────────────────────
//
// These nine are the tightest tools on this surface for a measured reason: the
// catalogue budget (252,000 B, __tests__/mcp-catalog-size.test.ts) had 6,605 B
// of headroom and 306 B per tool goes to the injected `node` selector before a
// word is written. So each carries exactly three things — what it does, the
// trigger words that drive selection, and the ONE thing a caller gets wrong —
// and nothing else. The `verified` contract is deliberately NOT re-explained
// here: it is a property of the RESULT, and the handlers print it every time.
//
// The REQUIRED booleans (`read`, `starred`, `spam`) carry no property
// description on purpose: the polarity of `read: true` is its own name, and a
// line restating the schema would cost bytes on every conversation to say
// nothing. What a caller can get wrong — that there is no default — is in the
// tool description, and the route refuses a missing flag outright.

/** Shared shape: every triage/label verb is scoped to ONE thread. */
const GM_THREAD_ID = { type: 'string', description: 'Thread id from a list/search.' };
const GM_LABEL = { type: 'string', description: 'Label name (gmail_labels).' };

export const gmailArchiveToolDef = {
  name: 'gmail_archive',
  description:
    'Archive a Gmail thread: removes the Inbox label. Trigger words: "archive that email". ' +
    'Reversible; it stays in All Mail.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID },
    required: ['threadId'],
  },
};

export const gmailTrashToolDef = {
  name: 'gmail_trash',
  description:
    'Move a Gmail thread to TRASH. Trigger words: "delete that email". DESTRUCTIVE: Google erases ' +
    'it after 30 days. gmail_archive only clears the inbox.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID },
    required: ['threadId'],
  },
};

export const gmailMarkReadToolDef = {
  name: 'gmail_mark_read',
  description:
    'Mark a Gmail thread read or unread. Trigger words: "mark as read", "mark unread". `read` is ' +
    'REQUIRED, no default.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, read: { type: 'boolean' } },
    required: ['threadId', 'read'],
  },
};

export const gmailStarToolDef = {
  name: 'gmail_star',
  description:
    'Star or unstar a Gmail thread. Trigger words: "star that email", "unstar it". `starred` is ' +
    'REQUIRED, no default.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, starred: { type: 'boolean' } },
    required: ['threadId', 'starred'],
  },
};

export const gmailSpamToolDef = {
  name: 'gmail_spam',
  description:
    "Report a Gmail thread as spam, or un-spam it. DESTRUCTIVE: TRAINS Google's filter account-wide, " +
    'hiding later mail from that sender. `spam` is REQUIRED.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, spam: { type: 'boolean' } },
    required: ['threadId', 'spam'],
  },
};

export const gmailApplyLabelToolDef = {
  name: 'gmail_apply_label',
  description:
    'Add an EXISTING Gmail label to a thread. Trigger words: "label that email", "tag it as". ' +
    'Unknown label FAILS with near-matches; see gmail_create_label.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, label: GM_LABEL },
    required: ['threadId', 'label'],
  },
};

export const gmailRemoveLabelToolDef = {
  name: 'gmail_remove_label',
  description:
    'Take a label off a Gmail thread. Trigger words: "unlabel", "remove the tag". The label ' +
    'itself survives.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, label: GM_LABEL },
    required: ['threadId', 'label'],
  },
};

export const gmailCreateLabelToolDef = {
  name: 'gmail_create_label',
  description:
    'Create a Gmail label. Trigger words: "make a label". Existing name = no-op. Gmail reads ' +
    '"/" in `name` as NESTING.',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: {
      name: { type: 'string', description: 'Label name.' },
      parent: { type: 'string', description: 'Parent label.' },
    },
    required: ['name'],
  },
};

export const gmailMoveToToolDef = {
  name: 'gmail_move_to',
  description:
    'Move a Gmail thread to a label: applies it AND archives out of the Inbox. Trigger words: ' +
    '"move that email to", "file it under".',
  annotations: { readOnlyHint: false, destructiveHint: false },
  inputSchema: {
    type: 'object' as const,
    properties: { threadId: GM_THREAD_ID, label: GM_LABEL },
    required: ['threadId', 'label'],
  },
};

interface SelfCheckRow { name: string; ok: boolean; detail: string; ms: number; severity: 'critical' | 'warn'; }
interface SelfCheckOut { ok: boolean; passed: number; failed: number; checks: SelfCheckRow[]; startedAt: number; ms: number; }

async function handleSelfcheck(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const deep = args.deep === true || String(args.deep ?? '') === 'true';
    // workerGet's 15s default is far too short — this drives a real browser through
    // ~8 navigations, and a timeout would report a transport failure as if the
    // connector itself were broken.
    const d = await workerGetLong<SelfCheckOut>(`/gmail/selfcheck${deep ? '?deep=true' : ''}`, 300000);
    const rows = Array.isArray(d.checks) ? d.checks : [];
    const crit = rows.filter((c) => !c.ok && c.severity === 'critical');
    const warn = rows.filter((c) => !c.ok && c.severity === 'warn');
    const w = rows.reduce((m, c) => Math.max(m, c.name.length), 0);
    const secs = (d.ms / 1000).toFixed(1);
    const head = d.ok
      ? `PASS — Gmail connector self-check: ${d.passed}/${rows.length} checks passed${warn.length ? `, ${warn.length} ambiguous` : ''} (${secs}s)`
      : `FAIL — Gmail connector self-check: ${crit.length} CRITICAL failure(s) across ${rows.length} checks (${secs}s). ` +
        'The connector is returning WRONG data, not no data — do not act on Gmail reads until the failing rows below are fixed.';
    const lines = [head, ''];
    for (const c of rows) {
      const tag = c.ok ? 'PASS' : c.severity === 'warn' ? 'WARN' : 'FAIL';
      lines.push(`  ${tag}  ${c.name.padEnd(w)}  ${String(c.ms).padStart(6)}ms  ${c.detail}`);
    }
    if (warn.length) lines.push('', 'WARN = the check could not decide (nothing to sample, or a legitimately empty account). Reported, not counted against the verdict.');
    if (!deep) lines.push('', 'Attachments were not probed — pass deep:true to include them.');
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

export const GMAIL_TOOL_DEFS = [
  gmailStatusToolDef,
  gmailSummaryToolDef,
  gmailDraftsToolDef,
  gmailForwardToolDef,
  gmailTriageToolDef,
  gmailLoginToolDef,
  gmailListThreadsToolDef,
  gmailReadThreadToolDef,
  gmailSearchToolDef,
  gmailSearchLocalToolDef,
  gmailSyncToolDef,
  gmailSyncStatusToolDef,
  gmailAttachmentsToolDef,
  gmailAttachmentDownloadToolDef,
  gmailBulkToolDef,
  gmailScheduleCancelToolDef,
  gmailDraftSendToolDef,
  gmailDraftDeleteToolDef,
  gmailUntrashToolDef,
  gmailSettingsToolDef,
  gmailScheduleSendToolDef,
  gmailRenameLabelToolDef,
  gmailDeleteLabelToolDef,
  gmailLabelsToolDef,
  gmailSelfcheckToolDef,
  gmailAliasesToolDef,
  gmailSendToolDef,
  gmailReplyToolDef,
  gmailDraftToolDef,
  gmailArchiveToolDef,
  gmailTrashToolDef,
  gmailMarkReadToolDef,
  gmailStarToolDef,
  gmailSpamToolDef,
  gmailApplyLabelToolDef,
  gmailRemoveLabelToolDef,
  gmailCreateLabelToolDef,
  gmailMoveToToolDef,
];

// ─── argument coercion ───────────────────────────────────────────────────────

/**
 * Connector-relayed MCP args do not always keep their JSON type — a number can
 * arrive as "25" and a boolean as "false". The pre-existing handlers below use
 * `typeof args.x === 'number'` and silently fall back to the default in that
 * case; that behavior is left untouched on purpose (it is the shipped contract
 * for those tools). New arguments use these tolerant readers instead.
 */
function numArg(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function boolArg(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
  }
  return undefined;
}

// ─── formatting helpers ──────────────────────────────────────────────────────

interface ThreadRow {
  threadId: string | null;
  unread: boolean;
  fromEmail: string | null;
  fromName: string | null;
  subject: string | null;
  snippet: string | null;
  date: string | null;
}

/** A local-cache hit is a thread row that may also name the matching message. */
interface LocalHit extends Omit<ThreadRow, 'unread'> {
  unread?: boolean;
  messageId?: string | null;
}

interface AttachmentRow {
  name: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  messageId: string | null;
  downloadable: boolean;
}

interface SyncStatusOut {
  threads: number;
  messages: number;
  oldestMs: number | null;
  newestMs: number | null;
  /** Epoch ms or an ISO string, depending on how the store persists it. */
  lastSyncAt: number | string | null;
  windowDays: number;
  dataDir: string;
}

function fmtThread(t: ThreadRow): string {
  const who = t.fromName || t.fromEmail || '(unknown sender)';
  const addr = t.fromEmail && t.fromName ? ` <${t.fromEmail}>` : '';
  const flag = t.unread ? '● ' : '  ';
  const when = t.date ? `  [${t.date}]` : '';
  const id = t.threadId ? `  id=${t.threadId}` : '';
  const snip = t.snippet ? `\n     ${t.snippet}` : '';
  return `${flag}${who}${addr}${when}\n     ${t.subject || '(no subject)'}${id}${snip}`;
}

function fmtThreadList(threads: ThreadRow[], header: string): string {
  if (!threads.length) return `${header}\n(no threads)`;
  return `${header}\n\n${threads.map(fmtThread).join('\n\n')}`;
}

/** Epoch-ms / ISO / null → a short, sortable stamp. */
function fmtWhen(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '(never)';
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toISOString().replace('T', ' ').slice(0, 16);
}

function fmtSize(bytes: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '? size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtAttachmentList(rows: AttachmentRow[], header: string): string {
  if (!rows.length) return `${header}\n(no attachments)`;
  const lines = rows.map((a) => {
    const bits = [fmtSize(a.sizeBytes), a.mimeType || 'unknown type'];
    if (!a.downloadable) bits.push('NOT downloadable');
    const msg = a.messageId ? `  msg=${a.messageId}` : '';
    return `  ${a.name || '(unnamed)'}  [${bits.join(' · ')}]${msg}`;
  });
  return `${header}\n${lines.join('\n')}`;
}

function fmtSyncStatus(d: SyncStatusOut): string {
  const span =
    d.oldestMs || d.newestMs ? `${fmtWhen(d.oldestMs)} → ${fmtWhen(d.newestMs)}` : '(empty cache)';
  return [
    `Local Gmail cache — a ${d.windowDays}-day WINDOW, not the whole mailbox.`,
    `  threads:   ${d.threads}`,
    `  messages:  ${d.messages}`,
    `  covers:    ${span}`,
    `  last sync: ${fmtWhen(d.lastSyncAt)}`,
    `  dataDir:   ${d.dataDir}`,
    '',
    'Mail older than the window was never fetched — widen it with gmail_sync, or query Gmail itself with gmail_search.',
  ].join('\n');
}

// ─── handlers ────────────────────────────────────────────────────────────────

async function handleStatus(args: Record<string, unknown> = {}): Promise<McpToolResult> {
  try {
    const q = new URLSearchParams();
    if (typeof args.account === 'string' && args.account.trim()) q.set('account', args.account.trim());
    const d = await workerGet<{
      provider: string; host: string; self: string | null; loggedIn: boolean | null; backend: string;
      profile?: string; port?: number; enabled?: boolean; disabled?: boolean;
      defaultSendAs?: string | null; sendAsCount?: number; ui?: string;
    }>(`/gmail/status${q.toString() ? `?${q}` : ''}`);
    // `sendAs` is reported separately from `account` on purpose: MEASURED, the
    // compose opens as an ALIAS, not as the signed-in address, so collapsing the
    // two would tell the caller the wrong thing about every message they send.
    const lines = [
      `Gmail connector on ${d.host}${d.profile ? ` (profile=${d.profile}, port=${d.port ?? '?'})` : ''}`,
      `  provider:  ${d.provider} (${d.backend})`,
      `  active:    ${d.enabled === false || d.disabled ? 'OFF (disabled — not checked)' : 'ON'}`,
      `  loggedIn:  ${d.loggedIn}`,
      `  account:   ${d.self || '(unknown)'}`,
      `  sends as:  ${d.defaultSendAs || '(unknown)'}${d.sendAsCount ? ` (${d.sendAsCount} identities — gmail_aliases)` : ''}`,
    ];
    if (d.enabled === false || d.disabled) {
      lines.push('', 'Account is disabled (default off). Enable it in the Gmail Web UI or POST /gmail/accounts/enabled before checking.');
    } else {
      if (d.ui && d.ui !== 'desktop') lines.push(`  UI:        ${d.ui} — reads/writes will refuse (MOBILE_UI)`);
      if (!d.loggedIn) lines.push('', 'Not logged in — run gmail_login and finish the Google sign-in in the browser window.');
    }
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

/** Shape of the `data` payload returned by POST /gmail/login. */
interface GmLoginOut {
  pid?: number;
  port?: number;
  profileDir?: string;
  loggedIn?: boolean;
  self?: string | null;
  note?: string;
}

async function handleLogin(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const body: Record<string, unknown> = {};
    if (args.port !== undefined) body.port = Number(args.port);
    if (typeof args.headless === 'boolean') body.headless = args.headless;
    if (typeof args.profile === 'string') body.profile = args.profile;
    if (typeof args.account === 'string' && args.account.trim()) body.account = args.account.trim();
    if (typeof args.label === 'string' && args.label.trim()) body.label = args.label.trim();
    if (typeof args.enabled === 'boolean') body.enabled = args.enabled;
    const resp = await workerPostRaw('/gmail/login', body);
    if (resp.success === false) {
      const bits = [`Gmail login failed: ${String(resp.error || 'unknown error')}`];
      if (resp.code) bits.push(`code: ${String(resp.code)}`);
      if (resp.hint) bits.push(`hint: ${String(resp.hint)}`);
      if (Array.isArray(resp.installedBrowsers)) bits.push(`installed browsers: ${resp.installedBrowsers.join(', ') || '(none)'}`);
      return err(bits.join('\n'));
    }
    const d = (resp.data || {}) as GmLoginOut;
    const lines = [
      d.loggedIn ? 'Gmail is logged in and driveable.' : 'Browser launched — the user still needs to sign in.',
      `  pid:        ${d.pid ?? '(unknown)'}`,
      `  debug port: ${d.port ?? '(unknown)'}`,
      `  profile:    ${d.profileDir ?? '(unknown)'}`,
      `  account:    ${d.self || '(unknown)'}`,
    ];
    if (d.note) lines.push('', String(d.note));
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleListThreads(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const q = new URLSearchParams();
    if (typeof args.account === 'string' && args.account.trim()) q.set('account', args.account.trim());
    if (typeof args.limit === 'number') q.set('limit', String(args.limit));
    if (typeof args.label === 'string' && args.label.trim()) q.set('label', args.label.trim());
    const d = await workerGet<{ label: string; count: number; limit: number; threads: ThreadRow[] }>(
      `/gmail/threads${q.toString() ? `?${q}` : ''}`,
    );
    const more = d.count >= d.limit ? ` (capped at limit=${d.limit}; ask for more or use gmail_search)` : '';
    return ok(fmtThreadList(d.threads, `${d.count} thread(s) in ${d.label}${more}`));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleReadThread(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  // `full` defaults to true at the route; only send it when the caller opted out.
  const full = boolArg(args.full);
  try {
    const q = new URLSearchParams({ id: threadId });
    if (typeof args.account === 'string' && args.account.trim()) q.set('account', args.account.trim());
    if (full === false) q.set('full', 'false');
    const d = await workerGet<{
      threadId: string;
      subject: string | null;
      source?: string;
      messages: Array<{
        messageId: string | null;
        fromName: string | null;
        fromEmail: string | null;
        date: string | null;
        body: string;
        truncated?: boolean;
      }>;
    }>(`/gmail/thread?${q}`);
    const src = d.source ? ` · read from ${d.source}` : '';
    const head = `Subject: ${d.subject || '(no subject)'}\nThread:  ${d.threadId}\n${d.messages.length} message(s)${src}`;
    const body = d.messages
      .map((m, i) => {
        const who = m.fromName ? `${m.fromName}${m.fromEmail ? ` <${m.fromEmail}>` : ''}` : m.fromEmail || '(unknown)';
        const clip = m.truncated ? '\n[body truncated by the connector — re-read with full:true for the raw source]' : '';
        return `\n─── [${i + 1}] ${who}${m.date ? `  ${m.date}` : ''} ───\n${m.body || '(empty body)'}${clip}`;
      })
      .join('\n');
    return ok(`${head}\n${body}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleSearch(args: Record<string, unknown>): Promise<McpToolResult> {
  const query = String(args.query ?? '').trim();
  if (!query) return err('query is required, e.g. "from:bob is:unread".');
  try {
    const q = new URLSearchParams({ q: query });
    if (typeof args.account === 'string' && args.account.trim()) q.set('account', args.account.trim());
    if (typeof args.limit === 'number') q.set('limit', String(args.limit));
    const d = await workerGet<{ query: string; count: number; limit: number; threads: ThreadRow[] }>(`/gmail/search?${q}`);
    const more = d.count >= d.limit ? ` (capped at limit=${d.limit})` : '';
    return ok(fmtThreadList(d.threads, `${d.count} thread(s) matching "${d.query}"${more}`));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleSearchLocal(args: Record<string, unknown>): Promise<McpToolResult> {
  const query = String(args.q ?? '').trim();
  if (!query) return err('q is required — the words to look for in the local cache.');
  try {
    const q = new URLSearchParams({ q: query });
    const limit = numArg(args.limit);
    if (limit !== undefined) q.set('limit', String(limit));
    const d = await workerGet<{
      query: string;
      count: number;
      limit: number;
      windowDays: number;
      results: LocalHit[];
    }>(`/gmail/search-local?${q}`);
    const rows: ThreadRow[] = (d.results || []).map((h) => ({ ...h, unread: h.unread === true }));
    const more = d.count >= d.limit ? ` (capped at limit=${d.limit}; narrow the words or raise limit)` : '';
    const scope = ` in the local ${d.windowDays}-day cache`;
    const head = `${d.count} match(es) for "${d.query}"${scope}${more}`;
    if (!rows.length) {
      return ok(
        `${head}\n(no threads)\n\nThe cache only holds the synced window — run gmail_sync_status to see how far back it reaches, or gmail_search to ask Gmail itself.`,
      );
    }
    return ok(fmtThreadList(rows, head));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleSync(args: Record<string, unknown>): Promise<McpToolResult> {
  const body: Record<string, unknown> = {};
  const days = numArg(args.days);
  if (days !== undefined) body.days = days;
  if (typeof args.label === 'string' && args.label.trim()) body.label = args.label.trim();
  try {
    // workerPostRaw, not workerPost: a sync drives the browser for far longer
    // than workerPost's 30s ceiling. 120s is still a ceiling — a wide window can
    // exceed it, which is why the tool tells callers to widen `days` in steps.
    const resp = await workerPostRaw('/gmail/sync', body);
    if (resp.success === false) {
      const bits = [`Gmail sync failed: ${String(resp.error || 'unknown error')}`];
      if (resp.code) bits.push(`code: ${String(resp.code)}`);
      return err(bits.join('\n'));
    }
    const d = (resp.data || {}) as { threadsSynced?: number; messagesSynced?: number; windowDays?: number; label?: string };
    const where = d.label ? ` from ${d.label}` : '';
    return ok(
      [
        `Synced ${d.threadsSynced ?? 0} thread(s) / ${d.messagesSynced ?? 0} message(s)${where} into the local cache.`,
        `Window: last ${d.windowDays ?? days ?? 10} day(s). Older mail was not fetched — gmail_search still reaches it.`,
        'gmail_search_local can now answer from this cache without a browser.',
      ].join('\n'),
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleSyncStatus(): Promise<McpToolResult> {
  try {
    return ok(fmtSyncStatus(await workerGet<SyncStatusOut>('/gmail/sync-status')));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleAttachments(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  try {
    const q = new URLSearchParams({ threadId });
    const limit = numArg(args.limit);
    if (limit !== undefined) q.set('limit', String(limit));
    const d = await workerGet<{
      threadId: string;
      count: number;
      limit: number;
      total?: number;
      attachments: AttachmentRow[];
    }>(`/gmail/attachments?${q}`);
    // `total` is the PRE-cap count, so a truncated list never reads as complete.
    // Without it, fall back to the weaker count>=limit signal.
    const total = typeof d.total === 'number' ? d.total : d.count;
    const capped = typeof d.total === 'number' ? d.total > d.count : d.count >= d.limit;
    const more = capped ? ` (capped at limit=${d.limit}, showing ${d.count} of ${total}; raise limit for the rest)` : '';
    return ok(fmtAttachmentList(d.attachments, `${d.count} attachment(s) on thread ${d.threadId}${more}`));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleLabels(): Promise<McpToolResult> {
  try {
    const d = await workerGet<{ labels: Array<{ name: string; unread: string | null }> }>('/gmail/labels');
    if (!d.labels.length) return ok('No labels found in the left nav.');
    return ok(`${d.labels.length} label(s):\n${d.labels.map((l) => `  ${l.name}${l.unread ? `  (${l.unread})` : ''}`).join('\n')}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}


interface AliasRow {
  email: string;
  name: string | null;
  isDefault: boolean;
  alias: boolean;
}

interface SummaryShape {
  account: string | null; aliases: number; defaultSendAs: string | null;
  inbox: { total: number | null; unread: number | null; rendered: number };
  drafts: number | null; labels: number | null;
  newest: { subject: string | null; from: string | null; when: string | null; unread: boolean } | null;
  recent?: { todayArrived: number | null; todayUnread: number | null; unread7d: number | null };
  checkedAt: number; ageMs?: number; cached?: boolean; note?: string | null;
}

/** "4m", "2h", "3d" — an age a reader can judge at a glance. */
function ageLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

async function handleSummary(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const acc = typeof args.account === 'string' && args.account.trim() ? args.account.trim() : '';
    const win = typeof args.window === 'string' ? args.window.trim() : '';
    if (win) {
      const qs = new URLSearchParams({ window: win });
      if (acc) qs.set('account', acc);
      const w = await workerGet<{
        window: string; threads: number; unread: number; undated: number;
        covered: boolean; lastSyncAt: number | null; note: string | null;
      }>(`/gmail/summary?${qs}`);
      const lines = [
        `Gmail — ${w.window}: ${w.threads.toLocaleString('en-US')} thread(s), ${w.unread.toLocaleString('en-US')} unread`,
        `  from the local cache${w.lastSyncAt ? `, last synced ${ageLabel(Date.now() - w.lastSyncAt)} ago` : ' (never synced)'}`,
      ];
      if (w.undated) lines.push(`  ${w.undated} cached thread(s) had an unparseable date and are in NEITHER count`);
      if (!w.covered) lines.push(`  ⚠️ ${w.note}`);
      return ok(lines.join('\n'));
    }
    const qs = new URLSearchParams();
    if (boolArg(args.refresh) === true) qs.set('refresh', 'true');
    if (acc) qs.set('account', acc);
    const d = await workerGet<SummaryShape>(`/gmail/summary${qs.toString() ? `?${qs}` : ''}`);
    const n = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString('en-US') : '?');
    const lines = [
      `Gmail — ${d.account || '(unknown account)'}${d.aliases ? `  (${d.aliases} send-as identities` + (d.defaultSendAs ? `, default ${d.defaultSendAs}` : '') + ')' : ''}`,
      // Lead with the numbers that answer "is there anything new?". The all-time
      // unread count is reported too, but LAST and labelled, because on a real
      // mailbox it is thousands deep and reads as alarming when it is just old.
      `  Today   ${n(d.recent?.todayArrived)} arrived, ${n(d.recent?.todayUnread)} still unread`,
      `  Week    ${n(d.recent?.unread7d)} unread in the last 7 days`,
      `  Inbox   ${n(d.inbox?.total)} total, ${n(d.inbox?.unread)} unread (all time)`,
      `  Drafts  ${n(d.drafts)}`,
      `  Labels  ${n(d.labels)}`,
    ];
    if (d.newest) {
      lines.push(
        `  Newest  ${JSON.stringify(d.newest.subject || '(no subject)')}` +
          `${d.newest.from ? ` from ${d.newest.from}` : ''}${d.newest.when ? ` at ${d.newest.when}` : ''}` +
          `${d.newest.unread ? '  [UNREAD]' : ''}`,
      );
    }
    // Always state the age. These are scraped numbers; a summary without a
    // timestamp cannot be told apart from a stale one, and "is there new mail?"
    // is exactly the question that gets the wrong answer from an old cache.
    const age = typeof d.ageMs === 'number' ? ageLabel(d.ageMs) : 'unknown age';
    lines.push(`  Checked ${age} ago${d.cached ? ' (cached — pass refresh:true to observe live)' : ' (live)'}`);
    if (d.note) lines.push(`  Note    ${d.note}`);
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleDrafts(args: Record<string, unknown>): Promise<McpToolResult> {
  const mode = (typeof args.mode === 'string' ? args.mode : 'list').trim().toLowerCase();
  const draftId = typeof args.draftId === 'string' ? args.draftId.trim() : '';
  try {
    if (mode === 'send' || mode === 'delete') {
      if (!draftId) return err(`mode:"${mode}" needs draftId — run gmail_drafts with mode:"list" first.`);
      const d = await workerPost<{ ok: boolean; verified?: boolean; note?: string }>(`/gmail/draft/${mode}`, { draftId });
      return ok(`Draft ${draftId} ${mode === 'send' ? 'sent' : 'deleted'}${d.verified === false ? ' (not independently confirmed)' : ''}.${d.note ? ` ${d.note}` : ''}`);
    }
    const limit = typeof args.limit === 'number' ? args.limit : 25;
    const d = await workerGet<{ count: number; drafts: Array<{ draftId: string; to: string | null; subject: string | null; date: string | null }> }>(
      `/gmail/drafts?limit=${encodeURIComponent(String(limit))}`,
    );
    if (!d.count) return ok('No drafts.');
    return ok(
      [`${d.count} draft(s):`, ...d.drafts.map((x) => `  ${x.draftId}  ${x.subject || '(no subject)'}${x.to ? ` -> ${x.to}` : ''}${x.date ? `  ${x.date}` : ''}`)].join('\n'),
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleForward(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerPost<{ ok: boolean; to: string[]; verified: boolean; note?: string }>('/gmail/forward', {
      threadId: args.threadId,
      to: args.to,
      body: args.body,
    });
    return ok(`Forwarded to ${(d.to || []).join(', ')}${d.verified ? '' : ' (recipients not independently confirmed)'}.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleTriage(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const d = await workerPost<{ ok: boolean; action?: string; verified?: boolean; note?: string }>('/gmail/triage', {
      threadId: args.threadId,
      action: args.action,
      until: args.until,
    });
    const what = typeof args.action === 'string' ? args.action : 'triage';
    return ok(`${what} applied${d.verified === false ? ' but NOT independently confirmed' : ''}.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleSettings(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const n = numArg(args.filters);
    const d = await workerGetLong<{
      signature: { present: boolean; text: string | null; chars: number };
      vacation: { enabled: boolean | null; subject: string | null; message: string | null; note?: string };
      forwarding: { addresses: string[]; read: boolean; note?: string };
      filters: { total: number; returned: number; capped: boolean; filters: { matches: string; actions: string }[] };
    }>(`/gmail/settings${n !== undefined ? `?filters=${n}` : ''}`, 300000);

    const lines: string[] = [];
    lines.push(
      d.signature.present
        ? `Signature: set (${d.signature.chars} chars) — ${String(d.signature.text || '').slice(0, 160)}`
        : 'Signature: none set',
    );
    // "unknown" and "off" are DIFFERENT answers and must not collapse.
    lines.push(
      d.vacation.enabled === null
        ? `Vacation responder: UNKNOWN — ${d.vacation.note || 'could not be read'}`
        : `Vacation responder: ${d.vacation.enabled ? 'ON' : 'off'}` +
          (d.vacation.subject ? ` — subject "${d.vacation.subject}"` : ''),
    );
    lines.push(
      !d.forwarding.read
        ? `Forwarding: UNKNOWN — ${d.forwarding.note || 'could not be read'}`
        : d.forwarding.addresses.length
          ? `Forwarding: ${d.forwarding.addresses.join(', ')} — verify these are expected`
          : 'Forwarding: none configured',
    );
    lines.push(
      `Filters: ${d.filters.total} total` +
        (d.filters.capped ? `, showing the first ${d.filters.returned}` : ''),
    );
    for (const f of d.filters.filters.slice(0, 40)) {
      lines.push(`  - ${f.matches}${f.actions ? ` -> ${f.actions}` : ''}`);
    }
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleScheduleSend(args: Record<string, unknown>): Promise<McpToolResult> {
  const toRaw = String(args.to ?? '').trim();
  if (!toRaw) return err('`to` is required.');
  const split = (v: unknown) =>
    String(v ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  try {
    const d = await workerPostLong<{
      to: string[]; subject?: string; when: string; picked: string | null; verified: boolean; note?: string;
    }>('/gmail/schedule-send', {
      to: split(toRaw),
      cc: args.cc ? split(args.cc) : undefined,
      bcc: args.bcc ? split(args.bcc) : undefined,
      subject: args.subject,
      body: args.body,
      when: args.when || 'tomorrow-morning',
    }, 300000);
    return ok(
      `Scheduled "${d.subject || '(no subject)'}" to ${d.to.join(', ')} for ${d.picked || d.when}` +
        `${d.verified ? ' — confirmed in Scheduled' : ' (NOT confirmed; check the Scheduled view)'}.` +
        `${d.note ? ` ${d.note}` : ''}`,
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleRenameLabel(args: Record<string, unknown>): Promise<McpToolResult> {
  const from = String(args.from ?? '').trim();
  const to = String(args.to ?? '').trim();
  if (!from || !to) return err('both `from` and `to` are required.');
  try {
    const d = await workerPostLong<{ label: string; verified: boolean; note?: string }>(
      '/gmail/label/rename', { from, to }, 300000);
    return ok(`Renamed "${from}" to "${d.label}"${d.verified ? '' : ' (NOT confirmed)'}.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleDeleteLabel(args: Record<string, unknown>): Promise<McpToolResult> {
  const name = String(args.name ?? '').trim();
  if (!name) return err('`name` is required.');
  try {
    const d = await workerPostLong<{ label: string; verified: boolean; note?: string }>(
      '/gmail/label/delete', { name }, 300000);
    return ok(`Deleted label "${d.label}"${d.verified ? '' : ' (NOT confirmed — it may still exist)'}. The messages it was on are untouched.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleBulk(args: Record<string, unknown>): Promise<McpToolResult> {
  const ids = Array.isArray(args.threadIds) ? args.threadIds.map((x) => String(x).trim()).filter(Boolean) : [];
  if (!ids.length) return err('threadIds must be a non-empty array (from gmail_list_threads or gmail_search).');
  const action = String(args.action ?? '').trim();
  if (!action) return err('action is required: archive, trash, read, unread, star or unstar.');
  try {
    const d = await workerPostLong<{
      action: string; requested: number; succeeded: number; failedCount: number;
      done: string[]; failed: { id: string; error: string }[];
    }>('/gmail/bulk', { threadIds: ids, action }, 600000);

    const lines = [`${action}: ${d.succeeded}/${d.requested} confirmed.`];
    if (d.failed.length) {
      // Name every failure. A bulk result that reports only successes reads as
      // "all of them worked" — which is exactly what a capped or partly-failed
      // run is not.
      lines.push(`${d.failedCount} not confirmed:`);
      for (const f of d.failed.slice(0, 25)) lines.push(`  - ${f.id}: ${f.error}`);
    }
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleScheduleCancel(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  if (!threadId) return err('threadId is required (list label "scheduled" to find one).');
  try {
    const d = await workerPostLong<{ threadId: string; verified: boolean; note?: string }>(
      '/gmail/schedule-cancel', { threadId }, 300000);
    return ok(
      `Cancelled the scheduled send for ${d.threadId}` +
        `${d.verified ? ' — confirmed gone from Scheduled; it is back in Drafts, undelivered' : ' (NOT confirmed — verify it will not go out)'}.` +
        `${d.note ? ` ${d.note}` : ''}`,
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleDraftSend(args: Record<string, unknown>): Promise<McpToolResult> {
  const draftId = String(args.draftId ?? '').trim();
  if (!draftId) return err('draftId is required (list drafts with gmail_drafts).');
  try {
    const d = await workerPostLong<{ ok: boolean; verified?: boolean; note?: string }>(
      '/gmail/draft/send', { draftId }, 300000);
    return ok(`Sent draft ${draftId}${d.verified === false ? ' (NOT independently confirmed)' : ''}.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleDraftDelete(args: Record<string, unknown>): Promise<McpToolResult> {
  const draftId = String(args.draftId ?? '').trim();
  if (!draftId) return err('draftId is required (list drafts with gmail_drafts).');
  try {
    const d = await workerPostLong<{ ok: boolean; verified?: boolean; note?: string }>(
      '/gmail/draft/delete', { draftId }, 300000);
    return ok(`Deleted draft ${draftId}${d.verified === false ? ' (NOT independently confirmed)' : ''}. No sent or received mail was touched.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleUntrash(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  if (!threadId) return err('threadId is required (list label "trash" to find one).');
  try {
    const d = await workerPostLong<{ ok: boolean; verified?: boolean; note?: string }>(
      '/gmail/untrash',
      { threadId },
      300000,
    );
    return ok(`Restored ${threadId} from Trash${d.verified === false ? ' (not independently confirmed)' : ''}.${d.note ? ` ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleAttachmentDownload(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  try {
    const d = await workerPostLong<{
      name: string;
      savedPath: string;
      bytes: number;
      contentType: string | null;
      reportedSizeBytes: number | null;
      sha256: string;
      base64?: string;
      inlineOmitted?: string;
    }>('/gmail/attachment/download', {
      threadId,
      name: args.name,
      index: numArg(args.index),
      saveDir: args.saveDir,
      inline: boolArg(args.inline) === true,
    }, 300000);

    // Report the TRUE size next to what the listing claimed: Gmail's label is
    // rounded ("1 KB" for 38 bytes), so a caller who saw the metadata first would
    // otherwise read the difference as a truncated download.
    const claimed =
      typeof d.reportedSizeBytes === 'number' && d.reportedSizeBytes !== d.bytes
        ? ` (the listing said ~${d.reportedSizeBytes} — Gmail rounds that label)`
        : '';
    const lines = [
      `Downloaded "${d.name}" — ${d.bytes} bytes${claimed}.`,
      `Saved to: ${d.savedPath}`,
      `Type: ${d.contentType || 'unknown'} · sha256: ${d.sha256}`,
    ];
    if (d.base64) lines.push(`base64: ${d.base64}`);
    else if (d.inlineOmitted) lines.push(`base64 omitted — ${d.inlineOmitted}`);
    return ok(lines.join('\n'));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleAliases(args: Record<string, unknown>): Promise<McpToolResult> {
  try {
    const q = boolArg(args.refresh) === true ? '?refresh=true' : '';
    const d = await workerGet<{ count: number; defaultSendAs: string | null; checkedAt: number | null; identities: AliasRow[] }>(
      `/gmail/aliases${q}`,
    );
    if (!d.identities.length) {
      return ok('No "Send mail as" identities could be read from Gmail settings — the account may have only its primary address.');
    }
    const rows = d.identities.map((a) => {
      const who = a.name ? `${a.name} <${a.email}>` : a.email;
      const flags = [a.isDefault ? 'DEFAULT' : '', a.alias ? '' : 'not an alias'].filter(Boolean).join(', ');
      return `  ${who}${flags ? `  [${flags}]` : ''}`;
    });
    return ok(
      [
        `${d.count} send-as identity(ies); default = ${d.defaultSendAs || '(unknown)'}`,
        ...rows,
        '',
        'Pass `from` to gmail_send / gmail_reply / gmail_draft to send as a specific one.',
      ].join('\n'),
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

/** `format` is validated at the route (which refuses an unknown value loudly);
 *  the tool only forwards what the caller asked for. */
function fmtArg(args: Record<string, unknown>): string | undefined {
  return typeof args.format === 'string' && args.format.trim() ? args.format.trim() : undefined;
}

function fmtNote(requested: string | undefined, applied: string | undefined): string {
  const f = applied || requested || 'markdown';
  return f === 'markdown' ? ' (markdown rendered as rich text)' : ` (${f})`;
}

async function handleSend(args: Record<string, unknown>): Promise<McpToolResult> {
  const to = String(args.to ?? '').trim();
  const body = String(args.body ?? '');
  if (!to) return err('to is required.');
  if (!body.trim()) return err('body is required.');
  const format = fmtArg(args);
  try {
    const payload: Record<string, unknown> = { to, subject: String(args.subject ?? ''), body };
    if (format) payload.format = format;
    if (typeof args.from === 'string' && args.from.trim()) payload.from = args.from.trim();
    const d = await workerPost<{ to: string; subject: string; format?: string; from?: string | null; note?: string }>(
      '/gmail/send',
      payload,
    );
    // `from` is READ BACK from the compose, never assumed — say which identity
    // actually sent, because the account default is not the primary address.
    const who = d.from ? ` as ${d.from}` : ' (sending identity UNVERIFIED)';
    return ok(`Sent to ${d.to}${d.subject ? ` — "${d.subject}"` : ''}${who}${fmtNote(format, d.format)}.${d.note ? `\nNote: ${d.note}` : ''}`);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleReply(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = String(args.threadId ?? '').trim();
  const body = String(args.body ?? '');
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  if (!body.trim()) return err('body is required.');
  const format = fmtArg(args);
  try {
    const payload: Record<string, unknown> = { threadId, body };
    if (format) payload.format = format;
    if (typeof args.from === 'string' && args.from.trim()) payload.from = args.from.trim();
    const d = await workerPost<{ threadId: string; mode?: string; format?: string; from?: string | null; note?: string }>(
      '/gmail/reply',
      payload,
    );
    const who = d.from ? ` as ${d.from}` : ' (sending identity UNVERIFIED)';
    return ok(
      `Replied to thread ${d.threadId}${d.mode === 'reply_all' ? ' (reply-all)' : ''}${who}${fmtNote(format, d.format)}.` +
        (d.note ? `\nNote: ${d.note}` : ''),
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

async function handleDraft(args: Record<string, unknown>): Promise<McpToolResult> {
  const body = String(args.body ?? '');
  if (!body.trim()) return err('body is required.');
  const format = fmtArg(args);
  try {
    const payload: Record<string, unknown> = {
      to: String(args.to ?? ''),
      subject: String(args.subject ?? ''),
      body,
    };
    if (format) payload.format = format;
    if (typeof args.from === 'string' && args.from.trim()) payload.from = args.from.trim();
    const d = await workerPost<{ to: string; subject: string; format?: string }>('/gmail/draft', payload);
    return ok(
      `Draft saved${d.to ? ` for ${d.to}` : ''}${d.subject ? ` — "${d.subject}"` : ''}${fmtNote(format, d.format)}. ` +
        "It is in Gmail's Drafts, not sent.",
    );
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

// ─── triage + label handlers ─────────────────────────────────────────────────

/**
 * What every triage/label route returns. `verified` is the load-bearing field:
 * gmail/actions.ts and gmail/labels.ts set it TRUE only when the new state (or a
 * Gmail toast) was actually OBSERVED, and FALSE when the control was driven but
 * the result could not be confirmed. `note` carries the strategy trace behind
 * that verdict; the label results name the label as GMAIL knows it, which is not
 * necessarily the string that was requested.
 */
interface MutationOut {
  threadId?: string;
  action?: string;
  verified?: boolean;
  note?: string;
  /** applyLabel: the label Gmail actually matched. */
  applied?: string;
  /** removeLabel: the label Gmail actually matched. */
  removed?: string;
  /** createLabel: the full (possibly nested) name Gmail created. */
  created?: string;
  /** Echoed by the route for move-to / apply / remove. */
  label?: string;
  requested?: string;
}

/**
 * Render a mutation, stating whether it was CONFIRMED — never as plain success.
 *
 * 🔴 THIS IS THE POINT OF THESE TOOLS. `success:true, verified:false` is a real,
 * routine outcome: the click landed, the DOM never showed the change. A caller
 * told "Archived." who was not archived will go on to act on a mailbox that did
 * not move, and nothing downstream can detect that. So an unverified mutation is
 * labelled UNVERIFIED, says what that means, and says what to do about it.
 */
function fmtMutation(headline: string, d: MutationOut): string {
  const lines: string[] = [];
  if (d.verified === true) {
    lines.push(`${headline} — CONFIRMED (Gmail was observed in the new state).`);
  } else {
    lines.push(
      `${headline} — UNVERIFIED. The control was driven in Gmail, but the change was NOT observed, ` +
        'so it may or may not have taken. Do not report this as done: re-check with gmail_read_thread ' +
        'or gmail_list_threads before relying on it.',
    );
  }
  if (d.note) lines.push(`Trace: ${d.note}`);
  return lines.join('\n');
}

/**
 * POST a triage/label route and render the result.
 *
 * workerPostRaw, not workerPost, for two reasons. (1) These drive a real browser
 * — gmail_move_to alone navigates, clicks, waits out a toast and re-reads the
 * chips — so workerPost's 30s ceiling is too low; 120s is the right bound.
 * (2) workerPost's unwrapEnvelope keeps only `error.message` and DROPS
 * `error.code`, and the code is the actionable part here: LABEL_NOT_FOUND (with
 * near-matches in the message) means "pick another name", NOT_ON_GMAIL means
 * "the driver browser wandered off", ARCHIVE_UNVERIFIED means "the label write
 * STANDS but the move did not".
 */
async function gmailMutate(
  route: string,
  payload: Record<string, unknown>,
  headline: (d: MutationOut) => string,
): Promise<McpToolResult> {
  try {
    const resp = await workerPostRaw(route, payload);
    if (resp.success === false) {
      const bits = [String(resp.error || 'unknown error')];
      if (resp.code) bits.push(`code: ${String(resp.code)}`);
      return err(bits.join('\n'));
    }
    const d = (resp.data || {}) as MutationOut;
    return ok(fmtMutation(headline(d), d));
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
}

/** A required, non-empty thread id. */
function threadIdArg(args: Record<string, unknown>): string {
  const v = args.threadId;
  return (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim();
}

/**
 * A REQUIRED boolean flag, or an explicit error result.
 *
 * 🔴 Never defaulted. `gmail_mark_read` falling back to `true` would silently
 * mark someone's mail read on a malformed call; the same reasoning covers
 * `starred` and `spam`. The route refuses it too — this check just fails faster
 * and names the tool's own argument.
 */
function flagArg(args: Record<string, unknown>, name: string): { value: boolean } | { error: McpToolResult } {
  const v = boolArg(args[name]);
  if (v === undefined) {
    return {
      error: err(
        `${name} is required and must be true or false — there is no default, because guessing would ` +
          "change the state of real mail nobody asked to change.",
      ),
    };
  }
  return { value: v };
}

/** A required, non-empty string argument. */
function reqStrArg(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  return (typeof v === 'string' ? v : '').trim();
}

async function handleArchive(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  return gmailMutate('/gmail/archive', { threadId }, (d) => `Archived thread ${d.threadId || threadId}`);
}

async function handleTrash(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  return gmailMutate(
    '/gmail/trash',
    { threadId },
    (d) => `Moved thread ${d.threadId || threadId} to Trash (recoverable for ~30 days, then Google erases it)`,
  );
}

async function handleMarkRead(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const f = flagArg(args, 'read');
  if ('error' in f) return f.error;
  return gmailMutate(
    '/gmail/mark-read',
    { threadId, read: f.value },
    (d) => `Marked thread ${d.threadId || threadId} ${f.value ? 'READ' : 'UNREAD'}`,
  );
}

async function handleStar(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const f = flagArg(args, 'starred');
  if ('error' in f) return f.error;
  return gmailMutate(
    '/gmail/star',
    { threadId, starred: f.value },
    (d) => `${f.value ? 'Starred' : 'Unstarred'} thread ${d.threadId || threadId}`,
  );
}

async function handleSpam(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const f = flagArg(args, 'spam');
  if ('error' in f) return f.error;
  return gmailMutate('/gmail/spam', { threadId, spam: f.value }, (d) =>
    f.value
      ? `Reported thread ${d.threadId || threadId} as SPAM — this also trains Google's filter for the whole account`
      : `Marked thread ${d.threadId || threadId} NOT spam and moved it back to the Inbox`,
  );
}

async function handleApplyLabel(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const label = reqStrArg(args, 'label');
  if (!label) return err('label is required — an EXISTING label name (list them with gmail_labels).');
  return gmailMutate('/gmail/label/apply', { threadId, label }, (d) => {
    // `applied` is the label as GMAIL matched it. Say so when it differs from
    // what was asked for, so a fuzzy match is visible rather than assumed.
    const got = d.applied || label;
    const via = got !== label ? ` (matched "${label}")` : '';
    return `Applied label "${got}"${via} to thread ${threadId}`;
  });
}

async function handleRemoveLabel(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const label = reqStrArg(args, 'label');
  if (!label) return err('label is required — the label to take off this thread (gmail_labels lists them).');
  return gmailMutate('/gmail/label/remove', { threadId, label }, (d) => {
    const got = d.removed || label;
    const via = got !== label ? ` (matched "${label}")` : '';
    return `Removed label "${got}"${via} from thread ${threadId} — the label itself still exists`;
  });
}

async function handleCreateLabel(args: Record<string, unknown>): Promise<McpToolResult> {
  const name = reqStrArg(args, 'name');
  if (!name) return err('name is required — the label to create.');
  const parent = reqStrArg(args, 'parent');
  const payload: Record<string, unknown> = { name };
  if (parent) payload.parent = parent;
  // "is now in Gmail" rather than "Created": an already-existing name is a no-op
  // SUCCESS, and claiming a create that did not happen is the same class of lie
  // as claiming an unverified mutation.
  return gmailMutate('/gmail/label/create', payload, (d) => `Label "${d.created || name}" is now in Gmail`);
}

async function handleMoveTo(args: Record<string, unknown>): Promise<McpToolResult> {
  const threadId = threadIdArg(args);
  if (!threadId) return err('threadId is required (get one from gmail_list_threads or gmail_search).');
  const label = reqStrArg(args, 'label');
  if (!label) return err('label is required — the destination label (gmail_labels lists them).');
  // Two steps behind one verb, and `verified` is the AND of both. A partial move
  // (label written, archive not confirmed) therefore reads as UNVERIFIED, which
  // is exactly right — the thread is labelled but may still be in the Inbox.
  return gmailMutate(
    '/gmail/move-to',
    { threadId, label },
    () => `Moved thread ${threadId} to "${label}" (label applied + archived out of the Inbox; other labels left in place)`,
  );
}

export const GMAIL_HANDLERS: Record<string, (args: Record<string, unknown>) => Promise<McpToolResult>> = {
  gmail_status: handleStatus,
  gmail_login: handleLogin,
  gmail_list_threads: handleListThreads,
  gmail_read_thread: handleReadThread,
  gmail_search: handleSearch,
  gmail_search_local: handleSearchLocal,
  gmail_sync: handleSync,
  gmail_sync_status: () => handleSyncStatus(),
  gmail_attachments: handleAttachments,
  gmail_attachment_download: handleAttachmentDownload,
  gmail_bulk: handleBulk,
  gmail_schedule_cancel: handleScheduleCancel,
  gmail_draft_send: handleDraftSend,
  gmail_draft_delete: handleDraftDelete,
  gmail_untrash: handleUntrash,
  gmail_settings: handleSettings,
  gmail_schedule_send: handleScheduleSend,
  gmail_rename_label: handleRenameLabel,
  gmail_delete_label: handleDeleteLabel,
  gmail_labels: () => handleLabels(),
  gmail_selfcheck: handleSelfcheck,
  gmail_aliases: handleAliases,
  gmail_summary: handleSummary,
  gmail_drafts: handleDrafts,
  gmail_forward: handleForward,
  gmail_triage: handleTriage,
  gmail_send: handleSend,
  gmail_reply: handleReply,
  gmail_draft: handleDraft,
  gmail_archive: handleArchive,
  gmail_trash: handleTrash,
  gmail_mark_read: handleMarkRead,
  gmail_star: handleStar,
  gmail_spam: handleSpam,
  gmail_apply_label: handleApplyLabel,
  gmail_remove_label: handleRemoveLabel,
  gmail_create_label: handleCreateLabel,
  gmail_move_to: handleMoveTo,
};
