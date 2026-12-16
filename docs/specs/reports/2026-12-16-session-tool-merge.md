# Session tools: one `session` tool

Status: Built. No benchmark was run, only tool names changed.

## Context

The session tools were two: `session_search` and `session_read`. Both only read. They are now one tool, `session`, with no approval.

- `op` is `search` (default) or `read`.
- Each op keeps its argument names and its result shape.
- Wire error codes are the same (`session_search_failed` and `session_read_failed` for unexpected errors).

The goal is shorter tool names and descriptions in the model context.

## Gated texts that changed

- `AGENTS.md`: the naming table example `session_search` is now `memory_search`. No rule changed. The row `repository_agent_instructions` has the new hash.

## What did not change

- The system prompt, the agent instructions and the other tool descriptions.
- The behaviour of the search and the read services.

## Not measured

How well a model picks the right `op` was not measured. The `session` description names both ops and their arguments.
