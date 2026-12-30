# lm-assist Documentation

**Full component registry: [components.md](./components.md)** — every shipped component with its path, doors, docs, and freshness (first built / last touched).

Organized index of everything under `docs/`. Files keep their historical paths (many are deep-linked
from elsewhere); this page is the navigation layer.

## Start here

- [../examples/gemini-mcp-connector-install/](../examples/gemini-mcp-connector-install/README.md) — **Gemini Web MCP connector install guide**: step-by-step illustrated walkthrough for adding `https://mcp.langmart.ai/mcp/gemini` in Gemini Web
- [../examples/gemini-tasks/](../examples/gemini-tasks/README.md) — **Cross-Gemini & Antigravity Execution Tasks walkthrough**: illustrated guide to the Kanban board, 5h/weekly quota routing, dependency DAG, enforced sub-tasks & AI self-decomposition, and MCP/scheduler workflows
- [../skills/](../skills/README.md) — **Agent Skills**: reusable Antigravity & Claude Code runbooks and scripts (`gemini-task-decompose`, `gemini-task-orchestrate`, `llm-event-emit`)
- [../examples/](../examples/README.md) — per-use-case walkthroughs with screenshots: MCP connector install, claude.ai browser auth, conversation search, Gmail/WhatsApp/LinkedIn connectors
- [how-it-works.md](./how-it-works.md) — how the pieces fit: Core API, Web UI, MCP server, hooks, statusline
- [install-and-modes.md](./install-and-modes.md) — install paths, dev vs prod modes, which port is serving
- [build-pack-install-upgrade.md](./build-pack-install-upgrade.md) — the authoritative build → pack → install → upgrade → deploy reference
- [deploy-prod.md](./deploy-prod.md) — production deployment
- [experimental.md](./experimental.md) — experimental flags and features

## Architecture & internals

- [architecture.md](./architecture.md) — Core/Web split, route handler pattern, `RouteContext`, `ApiResponse` (+ [diagram](./architecture-diagram.svg))
- [claude-code-session-internals.md](./claude-code-session-internals.md) — the JSONL session format lm-assist parses
- [cross-node-transport-map.md](./cross-node-transport-map.md) — how bytes move between nodes: relay, bus, port-forward
- [cloud-worker-orchestration.md](./cloud-worker-orchestration.md) — cloud worker sessions and their lifecycle
- [session-knowledge-reuse.md](./session-knowledge-reuse.md) — knowledge extraction and reuse pipeline
- [terminal-refactor.md](./terminal-refactor.md) — terminal subsystem design notes

## API reference

- [api-endpoints.md](./api-endpoints.md) — the Core REST API: endpoints, query params, the three session indexing dimensions
- [claude-code-routes.md](./claude-code-routes.md) — Claude Code OAuth proxy surface & auto-activated IDE/CLI MCP integrations (Antigravity/`agy` `/antigravity`, Gemini CLI/App `/gemini`, VS Code, Cursor, Codex, etc.)
- [claude-ai-routes.md](./claude-ai-routes.md) — claude.ai web-session proxy surface (28 endpoints, cookie + via-Chrome paths)
- [gemini-web-routes.md](./gemini-web-routes.md) — Gemini Web (`gemini.google.com`) multi-account registry, via-Chrome JS bridge, direct Core-side CDP REST routes, `gemini_web_query`/`gemini_web_mutate` MCP tools, and `/gemini` Web UI
- [antigravity-sessions.md](./antigravity-sessions.md) — local Antigravity Desktop/CLI session reader, `/antigravity-sessions` REST API, and `antigravity_list_sessions` / `antigravity_get_session` MCP tools
- [gemini-autonomy-workflow.md](./gemini-autonomy-workflow.md) — starter prompt, Windows/Linux host-execution cheat-sheet, and end-to-end engineering workflow for Gemini chat (`gemini` MCP profile)
- [gemini-tasks.md](./gemini-tasks.md) — cross-Gemini & Antigravity execution task system (`gemini-tasks` dataset, `gt_*` IDs, write-own-only `ownerToken` isolation, dependency DAG, quota-aware scheduler, silent-task summarization, `/gemini-tasks` Web UI)
- [workspace-tools.md](./workspace-tools.md) — non-Claude cross-platform workspace tools (`shell_exec`, `fs_write`, `fs_edit`, `fs_grep`, `git_query`, `git_mutate`, `http_probe`, `web_check`) and `/workspace/*` REST API
- [github-routes.md](./github-routes.md) — GitHub integration routes
- [colab-routes.md](./colab-routes.md) — Google Colab CLI (`colab_query`, `colab_mutate`) and multi-account Colab Web CDP bridge (`/colab-web/*`, `colab_web_query`, `colab_web_mutate` with runtime switching & SSH setup), `/colab` Web UI, and `lm-assist colab` CLI
- [terminal-api.md](./terminal-api.md) — web terminal + tmux driving API
- [cowork-web-endpoints.md](./cowork-web-endpoints.md) — claude.ai Cowork control-channel endpoints

## Feature guides

- [mission-control.md](./mission-control.md) — missions, the controller, auto-resume, model fallback, scheduled passes
- [session-messaging.md](./session-messaging.md) — sending input to live sessions; submit/delivery verification
- [memory-reads.md](./memory-reads.md) — memory files, cross-host memory, project resolution
- [backlog-registry.md](./backlog-registry.md) — the backlog graph and fleet-synced registry write rules
- [node-placement.md](./node-placement.md) — node identity, clusters, selection, placement
- [hub-client.md](./hub-client.md) — hub connection, config resolution, relay
- [web-deployment-and-hub-auth.md](./web-deployment-and-hub-auth.md) — web deployment + hub authentication flow
- [ui-panes-deploy.md](./ui-panes-deploy.md) — pluggable UI panes: build, sync, tokens, gateway-hosted panes
- [ui-access-modes-implementation-guide.md](./ui-access-modes-implementation-guide.md) — **Universal UI access modes implementation guide**: how to build & secure Owner Access UI, One-Time Access UI (no-OAuth single-use URL), and Multi-Time URL-Based Access UI across `lm-assist` and `ui-gateway`
- [ai-ui-kit-design.md](./ai-ui-kit-design.md) — cross-UI conversation provenance (`origin`), lifecycle state machine, and shared `lmui-kit` primitives
- [claude-ai.md](./claude-ai.md) — claude.ai integration: conversations, rename, tokens, fork
- [voice.md](./voice.md) — browser voice for claude.ai conversations (+ [HTTPS transport](./voice-https-transport.md), [wire protocol](./claude-ai-voice-protocol.md))

## MCP & plugins

- [mcp-connector.md](./mcp-connector.md) — **the main door**: what the connector is, how to add it (Claude Code at enrollment, claude.ai once per account), one connector per tool loading profile, why the hub relays, bootstrap, governance, troubleshooting
- [mcp-surfaces.md](./mcp-surfaces.md) — the MCP server: tool registration, resolver hot path, description budgets, tool loading profiles and the per-request pin
- [mcp-plugins-bundled.md](./mcp-plugins-bundled.md) — bundled first-party plugins: vendoring, trust, checksums, opt-out
- [mcp-plugin-contract.md](./mcp-plugin-contract.md) — the ext-plugin contract (`ext__<plugin>__<tool>`) + [JSON schema](./mcp-plugin.schema.json)
- [plugin-and-hooks.md](./plugin-and-hooks.md) — the Claude Code plugin, hooks, statusline, slash commands
- [mcp-tool-output-audit.md](./mcp-tool-output-audit.md) — output-bound audit across all tools
- [mcp-output-size-offenders.md](./mcp-output-size-offenders.md) — result-size ceiling findings

## Service connectors

- [gmail-connector.md](./gmail-connector.md) — Gmail over CDP: endpoint strategy, profiles, tools
- [linkedin-connector.md](./linkedin-connector.md) — LinkedIn over CDP: virtualized lists, accumulation model
- [whatsapp-connector.md](./whatsapp-connector.md) — WhatsApp connector
- [vm-management.md](./vm-management.md) — VM tools over Hyper-V and KVM; input charset boundaries
- [container-management.md](./container-management.md) — Docker tools; managed labels, volume roots

## Articles

- [articles/](./articles/README.md) — stories from the developer: [From a terminal to an iPad](./articles/2026-09-developing-lm-assist-from-an-ipad.md) — three months of lm-assist building itself, and what 99% from the Claude app looks like (September 2026) · [The server build behind it](./articles/2026-09-the-server-build-behind-it.md) — the Windows 11 Hyper-V host and the Ubuntu VMs that do all the work

## Working notes & records

- [perf/](./perf/) — performance investigations
- [reviews/](./reviews/) — review records
- [plans/](./plans/) — implementation plans
- [superpowers/](./superpowers/) — design specs (`specs/`) and plans written with the superpowers workflow
- [skills-reference/](./skills-reference/) — skills reference material
- [mission-onboarding-multiphase-review.md](./mission-onboarding-multiphase-review.md) — multi-phase review record of mission onboarding
- [screenshots/](./screenshots/) — UI screenshots used by the README and npm page
