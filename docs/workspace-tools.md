# Cross-Platform Workspace Tools (`workspace` Category)

Non-Claude engineering tools included in the `gemini` MCP profile (bringing it to **106 tools**), enabling full autonomous development, testing, validation, and git workflows on both Windows and Linux hosts.

## Modules

- `core/src/workspace/types.ts` — types and `WorkspaceError`
- `core/src/workspace/shell-exec.ts` — `shellExec` (non-elevated `powershell`/`cmd`/`bash`/`sh`)
- `core/src/workspace/fs-ops.ts` — `fsWrite`, `fsEdit`, `fsGrep`
- `core/src/workspace/git-ops.ts` — `gitQuery`, `gitMutate`
- `core/src/workspace/http-probe.ts` — `httpProbe`
- `core/src/workspace/web-check.ts` — `webCheck` (lazy `puppeteer-core` + `findBrowser('any-chromium')`)
- `core/src/routes/core/workspace.routes.ts` — `/workspace/*` REST endpoints
- `core/src/mcp-server/tools/workspace.ts` — MCP tool definitions and handlers

## Tools & Scopes

| Tool | Scope | REST endpoint | Purpose |
|---|---|---|---|
| `shell_exec` | `admin` | `POST /workspace/shell-exec` | Run non-elevated command with `{ exitCode, stdout, stderr, truncated, timedOut, durationMs }` (preserves native PowerShell exit codes; `windowsVerbatimArguments` for `cmd`; `tree-kill` on timeout) |
| `fs_write` | `write` | `POST /workspace/fs-write` | Atomic file creation/overwrite inside allowed roots (`sensitiveReadReason` blocked) |
| `fs_edit` | `write` | `POST /workspace/fs-edit` | Exact-string replacement (atomic, refuses ambiguous match unless `replace_all=true`) |
| `fs_grep` | `read` | `POST /workspace/fs-grep` | Bounded substring/regex/glob search (skips `.git`, `node_modules`, `dist`, `.next`, binaries, symlinks, secrets) |
| `git_query` | `read` | `POST /workspace/git-query` | Argv-only `status`, `diff`, `log`, `branches`, `show` |
| `git_mutate` | `write` | `POST /workspace/git-mutate` | Argv-only `checkout`, `stage`, `commit`, `push` (refuses `--force`, `--no-verify`, leading `-` refs) |
| `http_probe` | `read` | `POST /workspace/http-probe` | Bounded `http:`/`https:` request with sensitive header redaction |
| `web_check` | `read` | `POST /workspace/web-check` | Headless Chromium check capturing HTTP status, title, text excerpt, console/page errors, failed requests, optional `wait_for`/`fill`/`click`/`eval_expr`/`screenshot_path` |

## Security boundaries

- Every filesystem/cwd/git/screenshot path resolves realpath and must pass `isCwdAllowed()` (`~/.lm-assist/cwd-roots` or `LM_ASSIST_CWD_ROOTS`).
- `fs_write`, `fs_edit`, `fs_grep`, and `web_check` screenshots refuse paths matched by `sensitiveReadReason()` (`.ssh`, `.aws`, `.lm-assist`, `.env`, private keys, etc.).
- `git_query` and `git_mutate` use `execFile('git', argv)` with no shell interpolation.
- `http_probe` and `web_check` allow `http://` and `https://` URLs only.
