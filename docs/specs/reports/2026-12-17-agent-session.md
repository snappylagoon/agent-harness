# agent_session: inspect any session

Status: Built (steps a1 to a4); live proof: see its section. No benchmark was run for the instructions change, only a tool name changed.

## Context

The tool `agent_output` (earlier `delegate_output`) returned one line while a delegate worked, and only the final message when it was done. It worked for the caller's own delegates only. An orchestrator asked "how is the builder doing?" could not answer. Plan: [2026-12-17-agent-session-plan.md](../2026-12-17-agent-session-plan.md).

## What changed

- The tool `agent_session` replaces `agent_output`. `AGENT_SESSION` replaces `DELEGATE_OUTPUT` in `packages/core/src/DelegateTalk.ts`. `agent_message` and `agent_ask_parent` keep their names.
- It reads any session the person may view, by session id or job id, with the access check of the `session` tool (`view`, then the host tenant). A missing, hidden or foreign-tenant session gives the same `session_not_found`. It needs no approval.
- Arguments: `target`, `detail` (`status`, `messages`, `full`), `last` (10, at most 50), `before` (cursor), `wait` (seconds, at most 600).
- The result is the `<agent_session>` block with the state (`working`, `idle`, `done`, `failed`, `stopped`), derived by `agentSessionStateOf` and never stored. A finished session adds its result.
- Never shown: reasoning, embedding and cache_point parts, file bytes, system messages. Every text is scrubbed, its tag-like markup escaped, and capped (1,200 characters per message, 400 per tool input or output, 16,000 for the block).
- Code: `AgentSessionState.ts`, `AgentSessionRender.ts`, `AgentSessionRead.ts` and `DelegateTalkTools.ts` in `packages/sessions/src`, with tests in `tests/sessions`. The shipped configs, the routing benchmark script and the agent tests use the new name.
- Docs: how it works is in `docs/JOBS_AND_SUBAGENT_SESSIONS.md` ("Looking at a session"); the name is in `docs/TOOL_GROUPS.md` and `docs/AGENTS.md`; `CHANGELOG.md` has the entry.

## Gated texts that changed

- The row `orchestrator_agent_instructions` in `tests/guards/evidence-gate.json` has a new hash and names this report. The text changed in two places only: `agent_output` is `agent_session` (in the instructions and in `tools.enabled`). No rule or word budget changed.
- The tool description of `agent_session` has no row in the gate, so no hash changed.

## What did not change

- The system prompt, the other agent instructions and the other tool descriptions.
- `agent_message` and `agent_ask_parent`: arguments, results and descriptions.
- The wire: no error code was added; the tool uses the codes the `session` tool uses.
- The glossary.

## Not measured

- No benchmark of the orchestrator routing was run after the rename.
- How well a model picks `detail`, `last` or `wait` was not measured.
- Whether the three-line caps are enough for a long tool output was not measured; the `full` level cuts each input and output at 400 characters.

## Live proof

Pending: written by the live proof step.
