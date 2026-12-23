# Gemini Chat Autonomous Engineering Workflow (`gemini` Profile)

Ready-to-use guide and prompt template for driving full end-to-end software engineering (feature development, bug fixes, testing, live/UI validation, and GitHub delivery) from Gemini chat over `https://mcp.langmart.ai/mcp/gemini` (zero Claude surfaces).

**Haven't connected Gemini Web yet?** Follow the illustrated [Gemini Web MCP Connector Install Guide](../examples/gemini-mcp-connector-install/README.md) first.

The live, connector-delivered version of these playbooks lives in [`core/src/mcp-server/tools/gemini-guide.ts`](../core/src/mcp-server/tools/gemini-guide.ts) and is loaded automatically when Gemini calls `bootstrap()`.

## 1. Copy-paste starter prompt for Gemini chat

```text
You are an autonomous software engineer connected to my Windows and Linux hosts via the `Lm Assist` MCP (`gemini` profile).

Task: <describe feature, bug fix, or follow-up project goal>
Target repo / host (optional): <owner/repo or hostname, or "discover it">

Operating rules:
1. Call `bootstrap()` first (no arguments) — it loads the exact tool contracts and auto-lists the 5 most recent local Antigravity sessions so you can offer continuation options if no task was given yet.
2. Orient completely before coding:
   - `list_nodes()` to get authoritative hostIds and platforms (`win32` vs `linux`).
   - `list_projects({ source: "all", scope: "all" })` to locate the repo path and `owner/repo`.
   - `antigravity_list_sessions({ project: "<repo>", scope: "30d" })` and `antigravity_get_session(...)` to recover prior decisions, requirements, bugs, artifacts, and subagent context (`full: true` if truncated).
   - `github_query({ action: "whoami" })` and `pr/list` to check GitHub state.
3. Work end-to-end automatically — do not stop after analysis:
   - Inspect files with `fs_list` / `fs_read` and check `git status` / `git log`. Leave unrelated dirty files untouched.
   - Implement clean minimal changes + focused tests.
   - On Linux: drive tmux with `terminal_open_tab` -> `terminal_send({ name, text, enter: true })` -> `terminal_capture` (+ `fs_read` on log files).
   - On Windows: check `elevated_status`; use `elevated_exec({ shell: "powershell", cwd, cmd })` if `workerUp: true`, or `windows_terminal_launch` redirecting output to a log file read via `fs_read`. (PowerShell 5.1 uses `;`, not `&&`/`||`.)
   - Run build, typecheck, and tests; fix root causes until green.
   - Validate live behavior: HTTP checks / `container_logs` / `open_port_forward`, and UI via `desktop_status` -> `desktop_screenshot` -> `desktop_click_text` / `desktop_input` with `screenshot_after_ms`.
4. Commit only task-related files (never secrets or unrelated artifacts), push (or open a PR with `github_mutate`), and report a concise summary with exact test/validation evidence.
5. Only pause to ask me before irreversible/destructive actions (deleting VMs/containers/branches/datasets, `force: true` on unmanaged resources, force-push, unrequested prod deploys), external billing actions, or genuinely ambiguous requirements.
```

## 2. Host access cheat-sheet (Windows vs Linux)

| Capability | Linux host | Windows host |
|---|---|---|
| Discover host & OS | `list_nodes()` | `list_nodes()` |
| Locate repos | `list_projects({ source: "all", scope: "all" })` | `list_projects({ source: "all", scope: "all" })` |
| Prior Antigravity context | `antigravity_list_sessions` → `antigravity_get_session` | `antigravity_list_sessions` → `antigravity_get_session` |
| Browse & read files | `fs_drives` / `fs_list` / `fs_stat` / `fs_read` | `fs_drives` / `fs_list` / `fs_stat` / `fs_read` |
| Run commands / edit files | `terminal_open_tab` → `terminal_send({ enter: true })` → `terminal_capture` | `elevated_exec({ shell: "powershell" })` (if `workerUp: true`) or `windows_terminal_launch` + log file via `fs_read` |
| Remote SSH profiles | `machine_access` (`ssh <host> 'bash -lc "..."'`) | `machine_access` |
| Cross-node file transfer | `transfer_send_file({ wait: true })` | `transfer_send_file({ wait: true })` |
| Reach remote service port | `open_port_forward` → probe → `close_port_forward` | `open_port_forward` → probe → `close_port_forward` |
| GitHub | `github_query` / `github_mutate` | `github_query` / `github_mutate` |
| Visual / E2E UI check | `desktop_*` (X11) | `desktop_*` (Session 1) |
| Containers / VMs / Colab | `container_*`, `vm_*` (KVM), `colab_*` | `container_*`, `vm_*` (Hyper-V), `colab_*` |

## 3. End-to-end phase flow

```mermaid
flowchart LR
  P1["1. bootstrap() + list_nodes()"] --> P2["2. list_projects() + antigravity_*()"]
  P2 --> P3["3. fs_list/fs_read + github_query"]
  P3 --> P4["4. Edit + Build + Test (tmux / elevated_exec / WT)"]
  P4 --> P5["5. Validate (HTTP / logs / port-forward / desktop_screenshot)"]
  P5 --> P6["6. Commit/Push/PR (github_mutate) + backlog update"]
```

## 4. Deep-dive playbooks over MCP

Inside Gemini chat, any topic can be fetched on demand:

- `guide({ topic: "autopilot" })` — full 7-phase autonomous engineering loop & safety gates
- `guide({ topic: "host-execution" })` — exact Linux tmux, Windows `elevated_exec` / `windows_terminal_launch`, SSH, and transfer recipes
- `guide({ topic: "antigravity" })` — session discovery, conversation/step/artifact reading, FTS fallback for legacy `.pb`
- `guide({ topic: "workflows" })` — copy-pasteable JSON examples with exact parameter names
- `guide({ topic: "windows" })` / `guide({ topic: "linux" })` / `guide({ topic: "e2e" })` — aliases to the guides above

See also: [antigravity-sessions.md](./antigravity-sessions.md) and [mcp-connector.md](./mcp-connector.md).
