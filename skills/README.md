# lm-assist Agent Skills

Reusable multi-step runbooks, reference docs, and helper scripts for Antigravity and Claude Code.

- **Antigravity workspace discovery:** automatically loaded via [`.agents/skills.json`](../.agents/skills.json) (`entries: [{ path: "skills" }]`).
- **Antigravity global install (optional):** copy a skill directory to `~/.gemini/config/skills/<skill-name>/` to make it available across every workspace.
- **Claude Code plugin discovery:** exported via [`.claude-plugin/plugin.json`](../.claude-plugin/plugin.json) (`"skills": "./skills"`).

## Available Skills

| Skill | Purpose | Helper Script |
|---|---|---|
| [`gemini-task-decompose`](./gemini-task-decompose/SKILL.md) | Break implementation work into `gt_…` tasks with parallel/sequential DAG dependencies, `exclusiveKey` locks, natural human prompts, and enforced `subtasks[]` checklists. | [`validate-task-plan.mjs`](./gemini-task-decompose/scripts/validate-task-plan.mjs) |
| [`gemini-task-orchestrate`](./gemini-task-orchestrate/SKILL.md) | Check the Gemini Task System, inspect rolling `5h`/`weekly` account usage & `@Lm Assist` connectors, dry-run or kick off/arm `gemini-task-scheduler`, monitor progress, and diagnose/resume stuck tasks. | [`check-gemini-tasks.mjs`](./gemini-task-orchestrate/scripts/check-gemini-tasks.mjs) |
| [`llm-event-emit`](./llm-event-emit/SKILL.md) | Emit typed events into the LLM-native event store via `ler event llm-emit`. | — |

## Related Documentation

- [docs/gemini-tasks.md](../docs/gemini-tasks.md) — Cross-Gemini & Antigravity Task System reference
- [examples/gemini-tasks/README.md](../examples/gemini-tasks/README.md) — Illustrated walkthrough
- [docs/README.md](../docs/README.md) — Full documentation index
