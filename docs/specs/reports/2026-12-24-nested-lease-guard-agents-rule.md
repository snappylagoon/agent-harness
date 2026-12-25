# Nested lease guard: one rule line in AGENTS.md

Status: Built. No benchmark was run. The change adds one rule for people and agents who write code. It does not change a prompt that a model reads at run time.

## Gated texts that changed

- `AGENTS.md`: one bullet in "Implementation: state machines, events and vertical slices". A hook that runs inside a unit receives that unit and never opens its own. A second unit opened while the flow holds the database lease waits for itself. The row `repository_agent_instructions` has the new hash.

## Not measured

The effect of the rule on agent behavior was not measured.
