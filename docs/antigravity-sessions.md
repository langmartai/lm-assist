# Antigravity Local Sessions

Read-only local session reader for Google Antigravity Desktop (`~/.gemini/antigravity`) and Antigravity CLI (`~/.gemini/antigravity-cli`), kept strictly separate from Claude Code session indexing and tools.

## Storage layout read

| Source | Purpose |
|---|---|
| `<root>/conversation_summaries.db` | Read-only SQLite summary rows (`conversation_summaries`) + `conversations_fts` fallback for legacy `.pb` conversations without JSONL transcripts |
| `<root>/annotations/<uuid>.pbtxt` | `title`, `last_user_view_time`, `plan_execute` |
| `<root>/conversations/<uuid>.db` / `.pb` | Storage format detection |
| `<root>/brain/<uuid>/.system_generated/logs/transcript.jsonl` | Compact step log (streamed line-by-line) |
| `<root>/brain/<uuid>/.system_generated/logs/transcript_full.jsonl` | Untruncated step log when `full=true` |
| `<root>/brain/<uuid>/*` | Primary top-level artifacts (skips hidden dirs, `scratch`, `browser_sandbox`, `browser_evidence`, `*.metadata.json`, `*.resolved*`, and symlinks) |

`core/src/antigravity/sqlite-reader.ts` prefers `better-sqlite3` when compiled, falls back to Node 22+'s built-in `node:sqlite`, and degrades cleanly to filesystem-only reading (`annotations/*.pbtxt` + `brain/*/transcript.jsonl`) when neither driver is available. Override paths with `LM_ASSIST_ANTIGRAVITY_DIR` and `LM_ASSIST_ANTIGRAVITY_CLI_DIR`.

Never reads credential or account files (`oauth_creds.json`, `google_accounts.json`, `user_settings.pb`, or `raw_summary` blobs).

## Modules

- `core/src/antigravity/types.ts` — types and `AntigravityError`
- `core/src/antigravity/sqlite-reader.ts` — read-only SQLite adapter (`better-sqlite3` → `node:sqlite` → `none`)
- `core/src/antigravity/sessions.ts` — `listAntigravitySessions`, `getAntigravitySession`, pure parsers
- `core/src/routes/core/antigravity-sessions.routes.ts` — REST endpoints
- `core/src/mcp-server/tools/antigravity-sessions.ts` — MCP tools (`antigravity` category, included in `gemini` profile)

## REST API

- `GET /antigravity-sessions` — query params: `scope` (`24h|3d|7d|30d|all`, default `30d`), `project`, `query`, `app` (`desktop|cli|all`, default `desktop`), `includeSubagents` (`true|1`), `limit` (1–100, default 20), `offset` (default 0).
- `GET /antigravity-sessions/search` — query params: `query` (required), `scope` (default `all`), `project`, `app` (default `all`), `includeSubagents`, `limit` (1–50, default 15). Searches `conversations_fts` (BM25) with safe quoted terms, falling back to JSONL transcript scan.
- `GET /antigravity-sessions/:id` — query params: `section` (`summary|conversation|steps|artifacts|subagents|all`, default `summary`), `offset` (default 0), `limit` (1–200, default 20), `full` (`true|1`), `maxChars` (200–20000, default 4000), `includeThinking` (`true|1`), `includeToolCalls` (`true|1`).

Returns `{ success: true, data }` or `{ success: false, error: { code, message } }` (`BAD_ID`, `NOT_FOUND`, `READ_FAILED`).

## MCP Tools

All three tools are `read`-scoped and carry the fleet `node` selector:

- `antigravity_list_sessions` — list local Antigravity sessions (`scope`, `project`, `query`, `app`, `include_subagents`, `limit`, `offset`).
- `antigravity_search_sessions` — full-text BM25 search across Antigravity session bodies (`query`, `scope`, `project`, `app`, `include_subagents`, `limit`).
- `antigravity_get_session` — inspect a session by UUID (`id`, `section`, `offset`, `limit`, `full`, `max_chars`, `include_thinking`, `include_tool_calls`).
