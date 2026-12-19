# Task Board plugin agent instructions extraction: built, not benchmarked

Status: Built, not benchmarked.

## Context

Task Board is now owned by the bundled core plugin `@agent-harness/plugin-task-board`. Previously, shipped agent definitions (`orchestrator`, `builder`, `core-builder`, `reviewer`) hardcoded `issue_read`, `issue_write`, and `issue_review` in `tools.enabled` and referenced those tools in their `instructions`, which broke agents when Task Board was disabled.

## Gated texts that changed

- `orchestrator_agent_instructions` (`config/agents/orchestrator.agent.yaml`): removed issue-tool workflow lines and `issue_read`/`issue_write` from `tools.enabled`.
- `reviewer_agent_instructions` (`config/agents/reviewer.agent.yaml`): removed `issue_review` workflow lines and `issue_read`/`issue_review` from `tools.enabled`.

## What was built

`@agent-harness/plugin-task-board` registers scoped agent extensions (`ctx.agentExtensions`) for `orchestrator`, `builder`, `core-builder`, and `reviewer`. When the plugin is active, `BoundAgent.ts` merges the exact task workflow instructions and optional tool grants into each bound agent's overlay. When Task Board is disabled or draining, those instructions and tools are omitted so agents remain functional without referencing missing tools.

## What was NOT measured

- Live LLM task delegation and review accuracy with Task Board instructions appended via `ctx.agentExtensions` compared to inline in the agent YAML.

## Benchmark design

Run the orchestrator/builder/reviewer live golden suite with Task Board enabled (verifying identical issue creation, progress, review verdict, and close behavior) and with Task Board disabled (verifying delegation proceeds without calling missing `issue_*` tools). Requires approval for a paid run.
