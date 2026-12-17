# Agent tools: `agent_message`, `agent_output` and `agent_ask_parent`

Status: Built. No benchmark was run: only tool names changed.

## Context

The three tools a lead and its delegates talk with (the tool topic group `Agents`) had names that did not show they belong together. They are renamed:

| Old name | New name |
|---|---|
| `send_message` | `agent_message` |
| `delegate_output` | `agent_output` |
| `ask_parent` | `agent_ask_parent` |

Arguments, results, approval, error codes and descriptions are the same. The result blocks `<delegate_result>` and `<delegate_question>` keep their names: they are not tool names. The constants `SEND_MESSAGE`, `DELEGATE_OUTPUT` and `ASK_PARENT` (`packages/core/src/DelegateTalk.ts`) keep their names and now hold the new values.

## Stored sessions

Like the earlier tool merges, stored sessions are not rewritten. A transcript that holds a call to an old name shows that name as written. The history of the earlier reports and specs keeps the old names too.

## Gated texts that changed

- `config/agents/orchestrator.agent.yaml`: the tool names in the instructions (`agent_output`, `agent_message`) and in `tools.enabled`. The row `orchestrator_agent_instructions` has the new hash.
- `config/system_prompt.md`, `AGENTS.md` and the tool descriptions did not change.

## Word budget

The orchestrator instructions still count the same words: each new name is one word, like the old one (see 2026-12-17-orchestrator-word-budget.md).

## Not measured

Whether a model calls the renamed tools as often and as correctly as before was not measured.
