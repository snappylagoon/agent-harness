# Issue tools: `issue_read` and `issue_write`

Status: Built. No benchmark was run, only tool names changed.

## Context

The issue tools were four: `issue_create`, `issue_update`, `issue_list` and `issue_comment`. They are now two, to keep the tool names and descriptions in the model context short:

- `issue_read` reads. `op` is `list` (default).
- `issue_write` writes. `op` is `create`, `update` or `comment`.

Access is set per tool, not per op. This is why reads and writes are two tools. Both keep the access the four tools had: no approval.

## Gated texts that changed

- `config/agents/orchestrator.agent.yaml`: `tools.enabled` lists `issue_read` and `issue_write`. In the instructions, the tool names changed and no other rule did. The text stays within the 200 word budget.

## What did not change

- The argument names and meaning of each op.
- The system prompt, the repository `AGENTS.md` and the other tool descriptions.

## Evidence

No benchmark was run. The model may call the new tools differently from the old ones. The row `orchestrator_agent_instructions` of `tests/guards/evidence-gate.json` names this report until a benchmark replaces it.
