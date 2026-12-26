Status: Built, not benchmarked.

# agent_stop: stop a delegate session

The delegate talk tools of the plugin `delegate-talk` (`agent_message`, `agent_session`, `agent_ask_parent`) had no tool
that stops a delegate. `agent_stop(to)` is the fourth: the lead names a job id or a session id of its own direct child
and the child's current turn is cancelled, its queued messages are dropped and, when it runs as a background job, the job
ends `canceled` with the reason `its lead stopped it with agent_stop`.

## Gated text that changed

- `agha_orchestrator_skill`: names `agent_stop` and declares it in `allowed-tools`.

## Checked offline

- `tests/sessions/DelegateTalk.test.ts`: a running and a pending child turn are cancelled (marked, or closed) with no
  cancel action by a person; the queued message of the child is dropped; a running background job ends `canceled` with
  the lead's reason; a delegate that is not running answers `Nothing to stop`; a child the lead stopped takes
  `agent_message` again, one the person stopped is refused (`delegate_stopped_by_person`). Refusals for another lead's
  child (`delegate_not_yours`), an unknown id (`delegate_not_found`) and an empty target (`invalid_input`).
- `tests/sessions/DelegateTalkUnits.test.ts`: `agent_stop` opens its unit with the label `delegate_talk.agent_stop`.
- `tests/host/OrchestratorSkill.test.ts`: the loaded skill lists `agent_stop` among its available tools.
- `tests/app/SubAgentRows.test.ts`, `tests/app/TurnWork.test.ts`, `tests/app/ToolPresentationDom.test.tsx`: the row reads
  `Stop agent` (or `Stop <agent>` when the delegate is resolved), stays outside the work drawer and draws the agent icon.

## Not measured

How live models use `agent_stop`: when they stop a delegate instead of steering it with `agent_message`, and whether the
tool description makes them stop one they should keep. Measuring it needs a paid run.
