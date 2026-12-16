# Orchestrator: `skill_create` in `tools.enabled`

Status: Built. No benchmark was run.

## Context

The evidence gate hashes the whole `orchestrator.agent.yaml`. The file changed in one place only: `skill_create` was added to `tools.enabled`.

## Why

A person asks the orchestrator to add a skill. The orchestrator did not have `skill_create`, so it wrote a `SKILL.md` into the repository. The app does not list that folder.

## What did not change

- The instructions text of the orchestrator is the same.
- `tools.enabled` only narrows. The desktop app mounts `skill_create`. Other installs do not mount it, and the Agents tab shows it as missing there.
- `skill_create` is a write tool. The person approves every call.

## Evidence

None measured. The routing benchmark of [2026-12-13](2026-12-13-orchestrator-routing-benchmark.md) covers the instructions, which are unchanged. The hash row names this report because the file hash changed.
