# Orchestrator instructions: word budget

Status: Built. No benchmark was run.

## Context

The orchestrator instructions had 204 words. The coordination budget is 200 (`tests/agents/ShippedAgents.test.ts`).

## Gated text that changed

`config/agents/orchestrator.agent.yaml`, instructions. Five words were cut. No rule changed:

- "quick" before "read-only discovery".
- "Act on results;" (the next clause already says to answer and steer).
- "tell the person" became "report".

## Evidence

None measured. The routing benchmark of [2026-12-13](2026-12-13-orchestrator-routing-benchmark.md) covers the same rules. The row names this report because the file hash changed.
