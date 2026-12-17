# Skill tools: `skill_read` and `skill_write`

Status: Built. No benchmark was run: one read tool was added and one description was shortened.

## Context

The model had one skills tool, `skill_write` (`create`, `edit`, `delete`). It had no read op of its own for the skills it owns. There are now two tools, in plugin `skills-authored`:

- `skill_read` reads and asks no one. `op` is `list` (default) or `get`.
- `skill_write` is unchanged in behaviour. `op` is `create` (default), `edit` or `delete`. A person approves every call.

Approval is set per tool, not per op. This is why reads and writes are two tools.

## Shape of `skill_read`

- `op` `list`: `{ items: [{ name, description, when_to_use, loading, scope }] }`. `scope` (`user` or `project`) limits it; when it is left out, `user` and `project` both show (only `user` when the session has no project).
- `op` `get`: `name`, optional `scope` (`user` first, then `project`, when it is left out). The result has `name`, `scope`, `description`, `when_to_use`, `loading`, `disable_model_invocation`, `user_invocable`, `tools`, `body` and `files` (path to text).
- It uses the same folders, the same project root rule and the same loader as `skill_write` and `skills.list`. It adds no data path.

## Gated texts that changed

- `config/agents/orchestrator.agent.yaml`: `tools.enabled` lists `skill_read`. The instructions text did not change. The row `orchestrator_agent_instructions` has the new hash.
- The description of `skill_write` is not a row of the gate. Its text lost the last sentence, "A person approves every call", and the approval is unchanged because it comes from the tool access. No other word changed.
- `config/system_prompt.md` and `AGENTS.md` did not change.

## Not measured

- How well a model picks `skill_read` for an own-skill read, and not the `skills` tool (which loads a skill to follow it), was not measured.
- Whether the shorter `skill_write` description changes how a model writes skills was not measured.
