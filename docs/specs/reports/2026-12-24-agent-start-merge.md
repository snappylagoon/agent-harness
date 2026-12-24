Status: Built, not benchmarked.

# agent_list and agent_start merged into dev

Commit f844b791c replaced the per-agent `agent_<id>` tools with `agent_list` and `agent_start`, but stayed on the branch `agent-start-tools`. Without it, a chat on the default agent had no tool that starts a sub-agent.

## Gated text that changed

- `agha_orchestrator_skill`: names `agent_list` and `agent_start` and declares them in `allowed-tools`.

## Checked offline

`tests/host/OrchestratorSkill.test.ts` runs a real host with a scripted model, for the default agent and for an agent whose tool list names only the talk tools. Each starts a sub-agent, and the child is offered no `agent_start`.

## Not measured

How live models delegate with the new tools and skill text. Measuring it needs a paid run.
