# lm-assist

**Cross-host AI engineering & control plane for Google Gemini, Antigravity, and multi-AI workflows** — one self-hosted platform that connects Gemini chat, Gemini Scheduled Tasks, Antigravity (IDE, CLI & Web), and Google Colab directly to your Windows and Linux machines from a dashboard, a REST API, or MCP.

[![Discord](https://img.shields.io/discord/1475647234669543558?logo=discord&label=Discord&color=5865F2)](https://discord.gg/xb2BNnk4)

## ✨ Turn Your Gemini Chat & Task Weekly Limit into Real Dev Work

> **You still need a PC, a workstation, or a server. You no longer need to sit in front of it — and your Gemini chat & task quota no longer has to stop at Q&A.**

Most developers on Google AI Pro or Ultra have generous **Gemini chat and Scheduled Task weekly limits** (plus rolling 5-hour windows) that sit underutilized on casual Q&A, while heavy coding sprints burn through IDE credits.

By connecting **Gemini chat** (web, mobile, or tablet) to your Windows and Linux dev machines through `lm-assist`'s dedicated **`gemini` MCP profile** (`https://mcp.langmart.ai/mcp/gemini` — 118 focused, non-Claude tools), **Gemini chat and Gemini Scheduled Tasks become an autonomous software engineer**:

1. **Pick up directly from Antigravity IDE & CLI**: Calling `bootstrap()` in Gemini chat automatically surfaces your recent local **Antigravity sessions** (`~/.gemini/antigravity`), lets Gemini search past transcripts with full-text BM25 (`antigravity_search_sessions`), and reads prior plans, subagents, and artifacts (`antigravity_get_session`) — so you never re-explain context when switching from your desktop IDE to Gemini chat on your phone.
2. **Do actual end-to-end engineering on your machines**: Gemini can inspect repos (`list_projects`, `fs_grep`, `fs_read`), edit code (`fs_write`, `fs_edit`), run builds and test suites (`shell_exec`, Linux `tmux`, Windows `elevated_exec`), validate live services and UIs (`http_probe`, headless Chromium `web_check`, cross-platform `desktop_*` screenshots/OCR/input), and deliver commits and PRs (`git_query`/`git_mutate`, multi-account `github_*`).
3. **Combine Gemini chat quota + Antigravity multi-account quotas + Colab GPU/TPU**: Track **5-hour and weekly rate limits** across all your Google accounts in **Antigravity Web** and **Gemini Web**, spin up **Google Colab GPU/TPU runtimes** (T4/L4/G4/A100/H100/TPU with isolated SSH tunnels), and route work to whichever account or machine has headroom.
4. **Run scheduled dev work automatically**: Pair Gemini Scheduled Tasks (or plain-language prompts from mobile/tablet) with `lm-assist` to run nightly test sweeps, PR reviews, repo health checks, or documentation updates using your weekly Gemini chat/task allowance.

**Starter workflow & copy-paste prompt:** [`docs/gemini-autonomy-workflow.md`](./docs/gemini-autonomy-workflow.md) · **Full story behind remote mobile-driven dev:** [`docs/articles`](./docs/articles/README.md).

---

## Visual Overview

All screenshots below are captured from a live multi-account deployment with personal account names, emails, hostnames, and conversation titles sanitized.

| | |
|---|---|
| <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/overview-landing-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/overview-landing-masked.png" alt="lm-assist Overview landing page — live Core Kernel health, Hub relay status, copyable profile MCP URLs, 4-stage MCP to Hub to Kernel to Optional Components flow, and grouped left navigation"></a><br><sub>**Overview landing page (`/`)** — live Core Kernel health, Hub relay status, copyable profile MCP URLs (`/mcp/gemini`, `/mcp/basic`, `/mcp/admin`), and 4-stage MCP → Hub → Kernel → Optional Components flow</sub> | <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/overview-groups-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/overview-groups-masked.png" alt="lm-assist grouped navigation and feature surfaces — expandable collapsible sidebar groups alongside Google AI, Core & Kernel, optional Claude Ecosystem, Platform & Ops, and Others & Connectors"></a><br><sub>**Grouped navigation & feature surfaces (`/`)** — expandable collapsible sidebar groups alongside **Google AI** (`Gemini`, `Gemini Tasks`, `Antigravity`, `Colab`), **Core & Kernel**, optional **Claude Ecosystem**, **Platform & Ops**, and **Others & Connectors**</sub> |
| <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-tasks-board-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-tasks-board-masked.png" alt="Gemini Execution Tasks Kanban board — 4 columns (Ready Pending, Blocked, Active, Completed / Ended), rolling 5h and weekly quota strip, sub-task counts, and key deliverable highlights"></a><br><sub>**Gemini Execution Tasks (`/gemini-tasks`)** — 4-column Kanban (`Ready Pending`, `Blocked`, `Active`, `Completed / Ended`), rolling **5h & weekly** quota strip, sub-task step counts, and `★ Key:` callouts ([walkthrough](./examples/gemini-tasks/README.md))</sub> | <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-tasks-graph-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-tasks-graph-masked.png" alt="Gemini Tasks dependency DAG view — upstream/downstream links, parallel groups, and sub-task completion badges"></a><br><sub>**Task Dependency DAG (`/gemini-tasks` → Graph)** — live `depends-on` / `soft-depends-on` status, `parallelGroup` tags, `exclusiveKey` lock protection, and automatic `blocked ↔ pending` reconciliation</sub> |
| <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-dashboard-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/gemini-dashboard-masked.png" alt="Google Gemini multi-account dashboard — isolated Chrome CDP profiles on ports 9225+, Gemini CLI and Desktop MCP status, prompt and media composer, and recent conversations"></a><br><sub>**Google Gemini dashboard (`/gemini`)** — multi-account Chrome CDP (`9225+`), Gemini CLI & Desktop MCP registration, model/thinking/media composer, and conversation switcher</sub> | <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/antigravity-dashboard-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/antigravity-dashboard-masked.png" alt="Antigravity multi-account dashboard — shared Chrome CDP accounts with 5-hour and weekly rate limit progress bars and per-model quota breakdown"></a><br><sub>**Antigravity dashboard (`/antigravity`)** — multi-account **5-hour & weekly rate limits** with reset countdowns, per-model quotas, remote machines, and IDE/CLI (`agy`) MCP controls</sub> |
| <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/colab-dashboard-masked.png"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/screenshots/colab-dashboard-masked.png" alt="Google Colab multi-account Web dashboard — total compute units across accounts, GPU/TPU runtime switcher, SSH tunnel controls, and quick notebook cell"></a><br><sub>**Google Colab dashboard (`/colab`)** — multi-account CCU balance across Chrome profiles (`9225+`), one-click GPU/TPU switcher (`T4`/`L4`/`G4`/`A100`/`H100`/`TPU`), and key-only SSH tunnel</sub> | <a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/capability-map.svg"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/capability-map.svg" alt="lm-assist capability map — four doors onto one Core: MCP connector, Web UI, CLI and IDE integrations, and Core REST API"></a><br><sub>**Four doors, one Core** — MCP connector (`/mcp/gemini`), Web UI (`:3848`), CLI & IDE auto-MCP, and REST API (`:3100`)</sub> |

---

## What's Covered

### Primary: Google Gemini, Antigravity, Colab & Cross-Host Engineering

| Surface | What lm-assist gives you |
|---|---|
| **Gemini Chat & Tasks (`gemini` MCP profile)** | Dedicated 118-tool non-Claude MCP surface (`https://mcp.langmart.ai/mcp/gemini`) with `bootstrap()` autonomous engineering playbooks — turns your Gemini chat/task 5h & weekly limits into real cross-host dev work |
| **Gemini Execution Tasks (`gemini_task_*`, `/gemini-tasks`)** | Fleet-synced cross-Gemini & Antigravity implementation queue with 7-state auto-reconciled dependency DAG, **enforced sub-tasks with intra-task dependencies & AI self-decomposition**, rolling **5h & weekly** quota-aware dispatch (`@Lm Assist` verified), **stuck detection & intelligent resume** (connector reconnect, `@Lm Assist` re-tag, quota reset wait & account failover), and write-own-only `ownerToken` handoffs ([walkthrough](./examples/gemini-tasks/README.md) · [spec](./docs/gemini-tasks.md)) |
| **Google Gemini (Web, CLI & Desktop App)** | Multi-account persistent Chrome CDP registry (`~/.lm-assist/gemini-web/accounts.json`, ports `9225+`), `gemini_web_query`/`gemini_web_mutate` (chats, models, thinking levels, `Create image`/`video`/`music`/`Canvas`, Gems, attachments, rolling usage limits), `/gemini` dashboard, and auto-activated MCP for Gemini CLI & Desktop App |
| **Google Antigravity (IDE, CLI `agy` & Web)** | Auto-activated MCP config (`~/.gemini/config/mcp_config.json`), local session reader & FTS5 BM25 search (`antigravity_list_sessions`, `antigravity_search_sessions`, `antigravity_get_session` for conversations, artifacts & subagents), and multi-account **Antigravity Web CDP** (`antigravity_web_query`/`mutate` for **5-hour & weekly quotas**, remote machines, cloud agents & interactive sessions) |
| **Cross-Platform Workspace & GitHub** | `shell_exec` (Windows PowerShell/cmd & Linux bash), `fs_write`/`fs_edit`/`fs_grep`, argv-only `git_query`/`git_mutate`, multi-account `github_query`/`github_mutate` (clone, commit-push, PRs), `http_probe`, and headless Chromium `web_check` |
| **Google Colab (Web CDP + CLI)** | Multi-account CCU credits & burn rate, GPU/TPU runtime switching (`T4`, `L4`, `G4`, `A100`, `H100`, `v5e-1`, `v6e-1`), notebook cell exec, and isolated key-only SSH tunnels (`cloudflared`/`ngrok`) |
| **Host Execution, GUI, Infra & Fleet** | Linux `tmux` & Windows `elevated_exec` (no per-command UAC), X11/Win32 desktop GUI screenshots/OCR/input, Docker containers, Hyper-V & KVM VMs, cross-node verified file transfer, TCP port forwards, fleet backlog graph, structured data service, and internal scheduler |

### Optional: Claude Ecosystem Compatibility

`lm-assist` also retains full compatibility with the Claude product line — **Claude Code** (local, remote/CCR, cloud), **claude.ai**, **Cowork**, **Agent SDK**, cross-node Claude memory/rules, mission autopilot, and the optional Claude Code plugin — via the `basic`, `extended`, or `admin` MCP profiles. When you connect via the **`gemini` profile**, all Claude surfaces are cleanly excluded so Gemini gets a fast, focused toolset with zero clutter. See [Optional: Claude ecosystem support](#optional-claude-ecosystem-support) below.

---

## Quick Start & Install

### 1. Install on Linux, macOS, or Windows

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/langmartai/lm-assist/main/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/langmartai/lm-assist/main/install.ps1 | iex
```

**Or via npm (Node.js >= 20.9):**
```bash
npm install -g lm-assist
lm-assist start
```

Core API starts on `:3100` and the Web UI dashboard starts on `:3848`.

### 2. Connect Gemini & Antigravity

- **Antigravity IDE / CLI (`agy`) & Gemini CLI / Desktop App** — auto-registered on boot, or manage explicitly:
  ```bash
  lm-assist mcp antigravity status
  lm-assist mcp antigravity add --mode both --profile gemini
  lm-assist mcp gemini status
  ```
- **Gemini Chat / App (remote access to all your machines)** — enroll your hosts with the optional LangMart Hub (`lm-assist login`), then add the **`gemini` profile** MCP connector URL in Gemini Web (**Connectors → `+ Custom`**):
  ```text
  https://mcp.langmart.ai/mcp/gemini
  ```
  In any Gemini chat or Scheduled Task, start with **`@Lm Assist bootstrap`** — it loads the autonomous engineering playbooks and lists your recent Antigravity sessions so you can resume or launch dev work immediately.

  **Step-by-step Gemini Web MCP Connector Setup:** [`examples/gemini-mcp-connector-install/`](./examples/gemini-mcp-connector-install/README.md)

  | Step 1: Connectors → `+ Custom` | Step 2: Paste MCP URL | Step 3: Allow Tool Actions | Step 4: `@Lm Assist bootstrap` |
  |---|---|---|---|
  | <a href="https://github.com/langmartai/lm-assist/blob/main/examples/gemini-mcp-connector-install/README.md"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/examples/gemini-mcp-connector-install/step1-connectors-page-masked.png" alt="Gemini Web Connectors page showing + Custom button" width="220"></a> | <a href="https://github.com/langmartai/lm-assist/blob/main/examples/gemini-mcp-connector-install/README.md"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/examples/gemini-mcp-connector-install/step2-add-connector-dialog-masked.png" alt="Connect to an MCP server dialog with https://mcp.langmart.ai/mcp/gemini" width="220"></a> | <a href="https://github.com/langmartai/lm-assist/blob/main/examples/gemini-mcp-connector-install/README.md"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/examples/gemini-mcp-connector-install/step3-connector-details-masked.png" alt="Lm Assist connector details showing Available actions set to Allow" width="220"></a> | <a href="https://github.com/langmartai/lm-assist/blob/main/examples/gemini-mcp-connector-install/README.md"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/examples/gemini-mcp-connector-install/step4-chat-mention-masked.png" alt="Gemini chat composer typing @Lm with Lm Assist under Connectors" width="220"></a> |
- **Multi-account Chrome CDP (Gemini Web, Antigravity Web & Colab Web)** — open `http://localhost:3848/gemini` and click **Open Login Browser** to sign in one or more Google accounts. Each account gets an isolated Chrome profile on ports `9225+`, automatically shared across `/gemini`, `/antigravity`, and `/colab`.

### 3. Join Additional Machines to Your Fleet

```bash
lm-assist login --new-node     # on an enrolled node: mint a one-time keypack
lm-assist login <lmkp_…>       # on the fresh Windows or Linux node: redeem it
```

Every tool accepts an optional `node` parameter (`list_nodes` lists online hosts), so a single Gemini chat or Antigravity session can edit code on your Linux server, run a Windows build on your workstation, and launch a GPU job on Google Colab.

---

## Four Doors, One Core

<a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/capability-map.svg"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/capability-map.svg" alt="lm-assist capability map — four doors onto one Core: MCP connector, Web UI, CLI and IDE integrations, and Core REST API" width="900"></a>

Every door talks to the same Core service (`:3100`):

- **MCP Connector (the main door)** — connect via streamable HTTP (`https://mcp.<domain>/mcp/<profile>`) or local stdio. Choose the profile that fits the client:
  - **`/mcp/gemini` (118 tools)** — purpose-built for Gemini chat, Gemini Scheduled Tasks, Gemini CLI, and Antigravity; includes Workspace tools, Gemini Execution Tasks, Antigravity sessions & Web CDP, Gemini Web CDP, Colab, GitHub, Docker, VMs, Desktop GUI, Backlog, Data, and Fleet tools with **zero Claude bloat**.
  - **`/mcp/basic` (~40 tools)**, **`/mcp/platform`**, **`/mcp/extended`**, **`/mcp/admin` (280+ tools)** — progressive profiles for multi-AI or Claude-heavy workflows ([details](./docs/mcp-connector.md#one-connector-per-profile)). Every Claude-only tool advertised on these profiles is explicitly tagged (`[Claude Code]`, `[Claude Memory]`, `[Claude Mission]`, `[claude.ai]`, etc. with `annotations.title`, and `/mcp-tools` groups such as `Claude Sessions`) so they are never confused with Gemini or Antigravity tools.
- **Web Dashboard (`:3848`)** — opens on the **Overview landing page (`/`)** mapping the MCP → Hub → Core Kernel → Optional Components flow and grouping all surfaces in the left navigation into **Core & Kernel**, **Google AI** (`/gemini`, `/gemini-tasks`, `/antigravity`, `/colab`), **Claude (Optional)**, **Platform & Ops** (`/backlog`, `/data`, `/scheduler`, terminals, playbooks), and **Others & Connectors** (`/gmail`, WhatsApp, LinkedIn, GitHub, Desktop GUI, VMs & Containers), with a one-click machine switcher across all enrolled nodes.
- **CLI & IDE Integrations** — `lm-assist` CLI (`start`, `stop`, `status`, `doctor`, `upgrade`, `mcp antigravity`, `mcp gemini`, `colab`), auto-configured MCP entries for Antigravity (`~/.gemini/config/mcp_config.json`) and Gemini CLI/Desktop (`~/.gemini/settings.json`), plus the optional Claude Code plugin.
- **REST API (`:3100`)** — 860+ token-authenticated endpoints covering every capability, with SSE streaming and cross-node relay over the Hub.

---

## Why lm-assist

| Without lm-assist | With lm-assist |
|---|---|
| Gemini chat & task weekly limits only answer questions | Gemini chat & tasks execute real builds, tests, GUI checks, and PRs on your hosts |
| Switching from Antigravity IDE to mobile loses all context | `bootstrap()` loads local Antigravity sessions, artifacts, and FTS5 search directly into Gemini chat |
| Checking 5h/weekly quotas across multiple Google accounts means tab-juggling | One `/antigravity` & `/gemini` dashboard tracks all accounts (`9225+`) with live & cached quota snapshots |
| Colab GPU/TPU notebooks need manual clicks and drop shells | Multi-account CCU monitor, hardware switcher, and isolated key-only SSH tunnels (`cloudflared`/`ngrok`) |
| One machine at a time, manual SSH & copy-paste | Enrolled Windows/Linux fleet over outbound WebSocket — zero inbound ports, verified cross-node file transfer |
| Every AI client needs its own bespoke scripts | One Core, profile-scoped MCP (`gemini`, `basic`, `admin`), Web UI, and REST API |

---

## Functional Documentation

> **Full-coverage registry:** [`docs/components.md`](./docs/components.md) — every component with its path, what it does, how it connects, and freshness status.
> **Common questions:** [`docs/faq.md`](./docs/faq.md) · **Doc map:** [`docs/README.md`](./docs/README.md).

### 1. Google Gemini & Antigravity (Primary)

- **Gemini Autonomous Engineering Workflow (`gemini` profile)** — `bootstrap()` delivers 24 tailored playbooks (`autopilot`, `host-execution`, `antigravity`, `gemini-tasks`, `gemini-web`, `colab`, `desktop`, `container`, `vm`, `github`, `files`, `nodes`, etc.) and auto-lists recent local Antigravity sessions plus active/ready execution tasks for immediate continuation. See [`docs/gemini-autonomy-workflow.md`](./docs/gemini-autonomy-workflow.md) and the illustrated [Gemini Web MCP connector install guide](./examples/gemini-mcp-connector-install/README.md).
- **Cross-Gemini & Antigravity Execution Tasks (`/gemini-tasks`, `gemini_task_*`)** — fleet-synced implementation queue separate from Backlog: 4-column Kanban with rolling **5h & weekly** quota strip (plus Antigravity Web toggle and live `Refresh Usage`), 7-state auto-reconciled cross-task DAG (`depends-on`, `soft-depends-on`, `parallelGroup`, `exclusiveKey`), **enforced sub-tasks with intra-task dependencies, key deliverable highlights, and AI self-decomposition** (`SUBTASKS_INCOMPLETE`, `SUBTASK_DEPENDENCIES_UNMET`, `REQUIRED_SUBTASK_PROTECTED`), **stuck detection & intelligent resume** (`connector_disconnected`, `missing_connector_tag`, `rate_limit_5h`/`rate_limit_weekly` wait or failover, `maxResumesPerTask` circuit breaker), write-own-only `ownerToken` handoffs, and reusable agent skills ([`skills/`](./skills/README.md): `gemini-task-decompose`, `gemini-task-orchestrate`). See [`examples/gemini-tasks/`](./examples/gemini-tasks/README.md) and [`docs/gemini-tasks.md`](./docs/gemini-tasks.md).
- **Antigravity Local Session Reader** — read-only inspection of `~/.gemini/antigravity` (Desktop) and `~/.gemini/antigravity-cli` (CLI), strictly separated from Claude Code sessions: SQLite (`better-sqlite3` → `node:sqlite` → filesystem fallback), `conversations_fts` BM25 full-text search, conversation/step pagination, `transcript_full.jsonl` untruncated reads, and artifact/subagent discovery. See [`docs/antigravity-sessions.md`](./docs/antigravity-sessions.md).
- **Antigravity Web Multi-Account CDP** — reuses the shared Chrome profile registry (`9225+`) to monitor **5-hour and weekly rate-limit buckets** with reset times across every account (`antigravity_web_query`), connect remote machine profiles or Google Cloud Remote Agents, list/inspect sessions, and dispatch prompts (`antigravity_web_mutate`) with instant cached snapshots and automatic background sync.
- **Gemini Web Multi-Account CDP** — isolated persistent Chrome profiles (`~/.lm-assist/gemini-web/accounts.json`, ports `9225+`) driving `gemini.google.com` natively via `gemini_web_query`/`gemini_web_mutate` and `/gemini-web/browser/*`: rolling usage pools (`5h`/`weekly`/`daily`), model & thinking-level switching, `Create image`/`Create video`/`Create music`/`Canvas`, conversation CRUD, attachment upload/download, Gems, Saved Info, Scheduled Tasks, and Notebooks. See [`docs/gemini-web-routes.md`](./docs/gemini-web-routes.md).
- **Auto-Activated IDE & CLI MCP** — automatically configures `lm-assist` + `lm-assist-hub` in Antigravity (`~/.gemini/config/mcp_config.json`) and Gemini CLI/Desktop (`~/.gemini/settings.json`), respecting manual Deactivate opt-outs, manageable from `/antigravity`, `/gemini`, or `lm-assist mcp`.

### 2. Cross-Platform Workspace, Colab & Infrastructure

- **Workspace Engineering Tools (`workspace` category)** — cross-platform `shell_exec` (non-elevated PowerShell/cmd/bash with native exit codes and timeout tree-kill), `fs_write`, `fs_edit`, `fs_grep`, argv-only `git_query`/`git_mutate` (refuses `--force`/`--no-verify`), `http_probe`, and headless Chromium `web_check` (console/page errors, failed requests, DOM interaction, screenshots). Every path is allowlist-gated and secret-denied. See [`docs/workspace-tools.md`](./docs/workspace-tools.md).
- **GitHub (Multi-Account)** — unified REST API, `gh` CLI, and git backend (`github_query`/`github_mutate`) with explicit `account` routing; tokens never leave the host. See [`docs/github-routes.md`](./docs/github-routes.md).
- **Google Colab (Web CDP + CLI)** — inspect CCU credits and burn rates across all Google accounts, switch hardware (`cpu`, `t4`, `l4`, `g4`, `a100`, `h100`, `v5e-1`, `v6e-1`, High-RAM), run notebook cells, and open isolated key-only SSH tunnels (`127.0.0.1:2229` via `cloudflared` http2 or `ngrok`) for direct `ssh-exec`. See [`docs/colab-routes.md`](./docs/colab-routes.md).
- **Host Execution & Desktop GUI** — Linux `tmux` (`terminal_*`), Windows resident elevated worker (`elevated_exec`, avoids per-command UAC prompts) + Windows Terminal launcher, node-local SSH profiles (`machine_access`), and cross-platform X11/Win32 desktop automation (`desktop_screenshot` with region zoom, OCR `desktop_find_text`/`desktop_click_text`, mouse/keyboard input, clipboard).
- **Containers, VMs, Data & Backlog** — Docker container lifecycle (`container_*`, managed-label guard & `volumeRoots` boundary), Hyper-V/KVM VMs (`vm_*`, snapshots & strict charset boundary), fleet-synced **Backlog graph** (`backlog_*` with typed edges `blocks`/`depends-on`/`parent-of`), generic **Data service** (`cache`/`vector`/`sql` datasets with scoped access keys), and an internal **Job scheduler**.
- **Service Connectors & Ext Plugins** — browser-driven CDP connectors for **Gmail**, **LinkedIn**, and **WhatsApp** ([Gmail](./docs/gmail-connector.md) · [LinkedIn](./docs/linkedin-connector.md) · [WhatsApp](./docs/whatsapp-connector.md)), plus third-party MCP plugins (`ext__<plugin>__<tool>`, [contract](./docs/mcp-plugin-contract.md)).

### 3. Fleet & Platform Layer

- **LangMart Hub Relay** — each node maintains a single outbound WebSocket to the optional Hub: one-time keypack enrollment, cross-node API/MCP relay, and binary console relay — **zero inbound ports** on any machine.
- **Hybrid Node-to-Node Transport** — hub relay floor + NAT-traversing direct UDP fast path + LAN TCP upgrades, powering verified cross-node file transfers (`transfer_send_file` with sha256 & resume), node-to-node TCP port forwards (`open_port_forward`), a durable event bus (`bus_*`), and cluster partitioning (`cluster_*`).
- **Security & Governance** — rotating local API token ring, platform SSO/OIDC for web access, scope-gated MCP tools with per-tool enable/disable and description overrides, and checksum-pinned bundled plugins.

**Go deeper:** [`docs/architecture.md`](./docs/architecture.md) · [`docs/hub-client.md`](./docs/hub-client.md) · [`docs/cross-node-transport-map.md`](./docs/cross-node-transport-map.md) · [`docs/node-placement.md`](./docs/node-placement.md) · [`docs/vm-management.md`](./docs/vm-management.md) · [`docs/container-management.md`](./docs/container-management.md) · [`docs/backlog-registry.md`](./docs/backlog-registry.md)

### 4. Optional: Claude Ecosystem Support

If you also use Claude alongside Gemini/Antigravity, `lm-assist` includes full observability and control for the Claude product line (enabled via `/mcp/basic`, `/mcp/extended`, or `/mcp/admin` — omitted from `/mcp/gemini`):

- **Claude Code & Agent SDK**: 15 insight views per session (Chat, Thinking, Agents, Plans, Team, Files, Git, DAG), per-model token & cost tracking, BM25/FTS5 prompt search, live web terminal (`ttyd`), and headless SDK execution.
- **CCR, claude.ai & Cowork**: bridge local sessions to `claude.ai/code`, search/fork/backup `claude.ai` conversations, drive Cowork tasks, and talk over voice.
- **Mission Autopilot, Memory & Rules**: fleet-elected controller sessions, auto-resume on stalls, model-limit fallback, cross-node Claude memory sync, and auto-converging rules.
- **Optional Claude Code Plugin**:
  ```text
  /plugin marketplace add langmartai/lm-assist
  /plugin install lm-assist@langmartai
  ```
  Adds `/sessions`, `/projects`, `/summary`, `/run`, `/assist-setup`, and the Claude Code statusline.

**Claude guides & examples:** [`docs/claude-ai.md`](./docs/claude-ai.md) · [`docs/mission-control.md`](./docs/mission-control.md) · [`docs/memory-reads.md`](./docs/memory-reads.md) · [`docs/ui-panes-deploy.md`](./docs/ui-panes-deploy.md) · [`docs/claude-code-session-internals.md`](./docs/claude-code-session-internals.md) · [all walkthroughs in `examples/`](./examples/).

---

## Technical Architecture & Build

### Architecture

<a href="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/architecture-observability.svg"><img src="https://raw.githubusercontent.com/langmartai/lm-assist/main/docs/architecture-observability.svg" alt="lm-assist architecture — cross-host AI engineering platform for Gemini, Antigravity, Colab, and multi-AI workflows" width="760"></a>

One Core, four doors. The **Core API** (`core/`) is a raw Node.js HTTP server — no framework runtime — with modular routes (`core/src/routes/core/`), a multi-profile MCP server (`gemini`, `basic`, `platform`, `extended`, `admin`), cross-platform workspace execution, a multi-account Chrome CDP manager (`9225+`) shared by Gemini Web, Antigravity Web, and Colab Web, a read-only Antigravity SQLite/FTS5/JSONL session reader, an LMDB-backed session cache, and a hub client holding an outbound WebSocket to the optional LangMart Hub. The **Web UI** (`web/`) is Next.js 16 (React 19, Zustand, Tailwind v4) talking to Core. There is no external database: all state lives in local files, SQLite/LMDB caches, and live process/browser state on your own machines.

Deep dives:

- [`docs/architecture.md`](./docs/architecture.md) — Core/Web split, key components, shared types
- [`docs/how-it-works.md`](./docs/how-it-works.md) — end-to-end flow across Core, Web UI, MCP server, and CLI
- [`docs/cross-node-transport-map.md`](./docs/cross-node-transport-map.md) — hub relay, direct peer fabric, file transfers, and sync layers
- [`docs/api-endpoints.md`](./docs/api-endpoints.md) — full 860+ REST endpoint reference

### API Reference Highlights

| Category | Highlights |
|---|---|
| **Gemini & Antigravity** | `/gemini-tasks/*`, `/gemini-web/browser/*`, `/antigravity-web/*` (5h/weekly quotas, machines, sessions), `/antigravity-sessions` & `/search` (SQLite/FTS5), `/mcp/antigravity/*`, `/mcp/gemini/*` |
| **Workspace & GitHub** | `/workspace/shell-exec`, `/fs-write`, `/fs-edit`, `/fs-grep`, `/git-query`, `/git-mutate`, `/http-probe`, `/web-check`, `/github/*` |
| **Colab & Infra** | `/colab/*`, `/colab-web/*` (credits, GPU/TPU switch, SSH setup/exec), `/desktop/*`, `/container/*`, `/vm/*`, `/elevated/*` |
| **Fleet & Coordination** | `/nodes`, `/clusters`, `/transfer/*`, `/port-forward/*`, `/bus/*`, `/backlog/*`, `/data/*`, `/scheduler/*` |
| **Claude (Optional)** | `/sessions/*`, `/monitor/*`, `/stream` (SSE), `/missions/*`, `/memory/*`, `/ccr/*`, `/claude-ai/*`, `/cowork/*` |

### Build, Services & Tests

Full reference: [`docs/build-pack-install-upgrade.md`](./docs/build-pack-install-upgrade.md).

**From source:**
```bash
git clone https://github.com/langmartai/lm-assist.git
cd lm-assist
npm install --ignore-scripts && npm run build
./core.sh start
```

**CLI commands:**
```bash
lm-assist start [target]              # Start all (default) or kernel|non-kernel|components|web|<id>
lm-assist stop [target]               # Stop all (default) or non-kernel (keeps lm-kernel alive)
lm-assist restart [target]            # Smart restart (preserves lm-kernel if unchanged) or scoped
lm-assist restart --dry-run           # Preview smart restart plan without changing services
lm-assist status [target] [--json]    # Health check + Kernel vs Non-Kernel component status
lm-assist doctor                      # Environment & connectivity diagnostics
lm-assist upgrade                     # Upgrade to the latest release
lm-assist mcp antigravity status      # Check Antigravity IDE / agy MCP status
lm-assist mcp gemini status           # Check Gemini CLI / Desktop App MCP status
lm-assist colab status                # Check Colab CLI auth, credits & running VMs
```

**Tests (500+ `node --test` suites):**
```bash
cd core && npm test
```

**Ports & modes:**

| Mode | Core API | Web UI | Managed by |
|---|---|---|---|
| **Prod** | 3100 | 3848 | `lm-assist start/stop` (npm package) |
| **Dev** | 3200 | 3948 | `./core.sh start/stop` (repo checkout) |

### Configuration & Security Model

No external API key is required for local operation. Optionally copy `.env.example` to `.env`:

```bash
API_PORT=3100                    # Core API port (default: 3100)
WEB_PORT=3848                    # Web UI port (default: 3848)
TIER_AGENT_HUB_URL=wss://...     # Optional hub gateway WebSocket URL
TIER_AGENT_API_KEY=sk-...        # Optional hub API key
```

- **Scope-gated MCP profiles** — every tool declares scopes (`read`, `write`, `admin`); per-tool overrides and on/off switches live in a fleet-synced registry ([`docs/mcp-surfaces.md`](./docs/mcp-surfaces.md)).
- **CWD allowlist & secret-path deny** — `fs_*`, `shell_exec`, `git_*`, and `web_check` resolve realpaths against `~/.lm-assist/cwd-roots` and refuse credential/key paths (`.ssh`, `.aws`, `.env`, `.lm-assist`, private keys).
- **Container & VM boundaries** — Docker bind mounts require explicit `volumeRoots` and lifecycle ops check the `lm-assist-managed` label; VM commands enforce strict input-charset validation.
- **One-time fleet enrollment** — fresh nodes join only by redeeming a one-time keypack minted on an already-enrolled node.

### Platform Support

| Platform | Support | Notes |
|---|---|---|
| **Linux** | Full | All features including `tmux`, web terminal (`ttyd`), KVM, Docker, X11 GUI, Colab CLI & Web CDP |
| **Windows** | Full core | Gemini/Antigravity/Colab Web CDP, `elevated_exec`, Windows Terminal, Hyper-V, Docker, Win32 GUI |
| **macOS** | Full | All core features including web terminal and CLI integrations |
| **Mobile / Tablet** | Gemini App & Web UI | Drive engineering tasks via Gemini chat/tasks or monitor from any browser |

---

## Requirements

- **Node.js >= 20.9**
- Google Gemini / Antigravity / Google Colab (for primary workflows) and/or Claude Code (optional)

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[AGPL-3.0-or-later](LICENSE)
