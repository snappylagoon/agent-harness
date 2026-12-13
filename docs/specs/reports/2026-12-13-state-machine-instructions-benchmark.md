Status: Design regression benchmark completed on 2026-12-13, before updating root agent instructions.

# State-machine implementation guidance benchmark

## Scope

Baseline: main at `3fd3861`. Requested instruction change: implementations should
start from states and transitions, use named enum values or discriminated unions,
and avoid collections of loosely related boolean lifecycle flags.

## Existing design cases

| Owner | Named states and observable rule |
| --- | --- |
| apps/agent-harness-app/src/BootState.ts | Connecting, Ready, Restarting, Failed; events preserve valid connection/error payloads and ignore stale completion after failure |
| apps/agent-harness-app/src/features/chat/ModelPick.ts | Settled, Saving; only Saving carries in-flight and queued choices; newest selection survives an older completion |
| apps/agent-harness-app/src/features/chat/ComposerState.ts | Pending and editing kinds; duplicate starts are ignored and cancellation restores the stashed draft |

These are already repository-native const-object enums and discriminated unions.
They provide concrete examples for the new rule without introducing a state-machine
dependency or rewriting unrelated behavior. Independent boolean facts remain valid
inputs; the rule targets mutually exclusive modes and coupled lifecycle state.

## Measured regression run

Command: `bun test tests/app/BootState.test.ts tests/app/ModelPick.test.ts tests/app/ComposerState.test.ts --timeout 10000`.

- 95 tests passed across 3 files; 0 failed; 124 assertions.
- Bun reported 314 ms for the test run on this machine.
- A wrapper enforced a 30-second command deadline and printed the step before running.
- No command went stale or timed out.

## Candidate instruction acceptance

- Identify states, events, legal transitions and invariants before implementation.
- Represent mutually exclusive modes with one enum or discriminated union.
- Keep state-specific payloads in the matching union member.
- Give transitions one owner; derive presentation flags from state.
- Cover cancellation, failure, stale events and transition boundaries with focused tables.
- Keep simple independent boolean facts and avoid unnecessary frameworks or broad refactors.

This is design and regression evidence for adopting an existing repository pattern,
not an A/B measurement of model compliance or a claim that the instruction improves
agent performance. No provider calls, product behavior or fixed prompt text changed
during this benchmark.
