Status: Design regression benchmark completed on 2026-12-13, before extending root implementation instructions.

# State machines, EventBus and vertical slices

## Scope and baseline

Main at `3fd3861`, with the preceding state-machine guidance present locally.
Requested extension: make state machines, typed events through the existing bus,
and feature-owned vertical slices the implementation approach.

## Existing architectural evidence

| Owner | Pattern used by the proposed guidance |
| --- | --- |
| packages/event-bus/src/Bus.ts | Typed publish/subscribe contract; transactional publication and cancellable subscriptions |
| packages/event-bus/src/Consumer.ts | Consumer offsets, lease ownership, retries and dead letters |
| apps/agent-harness-app/src/features/events/useBusInvalidation.ts | Existing SDK subscription maps shared event types to query invalidations; reconnect and gap recovery have one owner |
| apps/agent-harness-app/src/features/chat/ModelPick.ts | Feature-local state transitions keep pending choices coherent without a second event bus |
| docs/EVENT_BUS.md | Existing event envelope, publication semantics and application boundaries |

The guidance uses existing packages and public entrypoints. A vertical slice is
an observable feature change carried through the layers it actually needs; it
does not require a repository-wide folder move or copying shared infrastructure.
Cross-feature facts use the existing bus; synchronous local transitions keep
their existing reducer/function boundary.

## Measured regression run

Command: `bun test tests/event-bus/MemoryBus.test.ts tests/event-bus/Consumer.test.ts tests/app/BusRefresh.test.ts tests/app/ModelPick.test.ts --timeout 10000`.

- 59 tests passed across 4 files; 0 failed; 101 assertions.
- Bun reported 2.57 seconds for this run on this machine.
- The wrapper enforced a 45-second deadline and printed the step before running.
- No command went stale or timed out.

## Acceptance and limits

- Retain the state/enum/transition requirements and independent-boolean boundary.
- Scope changes as vertical slices with one observable outcome and explicit owners.
- Define commands separately from facts; use typed event payloads and shared event kinds.
- Use the existing transactional bus path, subscription lifecycle and replay handling.
- Reuse public contracts and shared infrastructure; keep feature internals owned by the slice.
- Add no framework, parallel event emitter or unrelated architecture rewrite.

This benchmark demonstrates existing design/regression compatibility. It does
not measure model compliance or prove that revised instructions improve agent
performance. No runtime implementation changed for this instruction update.
