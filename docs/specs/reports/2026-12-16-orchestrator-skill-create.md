# Skill tools: `skills` (read) and `skill_write` (write)

Status: Built. No benchmark was run.

## Context

The skill tools were four: `skills` (load), `list_skills`, `skill_resource` and `skill_create`. They are now two:

- `skills` reads. `op` is `load` (default), `list` or `file`. No approval.
- `skill_write` writes. `op` is `create` (default) or `edit`. The person approves every call.

Approval is set per tool, not per operation. This is why reads and writes are two tools.

## Gated texts that changed

- `config/agents/orchestrator.agent.yaml`: `skill_write` is in `tools.enabled`. The instructions text is the same.
- `config/system_prompt.md`: the tool name `skill_create` is now `skill_write`. No other word changed.

## What did not change

- `tools.enabled` only narrows. The desktop app mounts `skill_write`. Other installs do not, and the Agents tab shows it as missing there.

## Evidence

None measured. The routing benchmark of [2026-12-13](2026-12-13-orchestrator-routing-benchmark.md) covers the orchestrator instructions, which are unchanged. The rows name this report because the file hashes changed.
