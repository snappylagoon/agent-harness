# Nested database lease guard: plan

Status: Plan, proposed 2026-12-24 (nothing built; steps n1 to n3).

## Problem

The database has one connection and one lease (`ConnectionTransactions` in `packages/storage/src/orm/mikro/Unit.ts`). A unit takes the lease at its first statement and keeps it until `commit` or `rollback`. Code that runs inside a unit and opens a second unit waits for a lease that its own flow holds. It fails after 15 s with `LeaseTimeoutError`. Found so far: the `reviewRequired` hook of `IssueService` (fixed in `eb80df532`) and the `agent_session` wait. The code has 29 places that open a unit, so more cases are likely.

`NestedLeaseError` and `assertNotHeld` exist but only a test calls them. They look at any holder, so they cannot tell a nested call from a request that waits behind another request.

## Steps

| Step | Layer | Change |
|---|---|---|
| n1 | Detect | Flow-aware nested lease detector in `ConnectionTransactions`. |
| n2 | Design | A hook or callback that runs inside a unit receives that unit; audit and fix all such hooks; rule in `AGENTS.md`. |
| n3 | Tests | Strict mode in the shared test setup; one table test per plugin that opens units. |

n1 and n2 are independent. n3 needs both.

### n1. Detector

- Use `AsyncLocalStorage` in `Unit.ts`. When a flow gets the lease, store a token `{ label, released }` in the async context of the caller (set it after `await acquire()` in the caller, not inside the lock queue). Mark the token released when the lease is released (`commit`, `rollback`, dispose).
- In `acquire()`, read the context first. If it holds a token that is not released, this flow already holds the lease: that wait can never end. Behaviour:
  - Strict mode (tests; also a setting for developers): throw `NestedLeaseError` at once. The message names both labels and the error keeps the stack of the waiter.
  - Normal mode: log `nested_lease` (warn, with both labels and the stack) at once, wait a short grace of 2 s, then throw `NestedLeaseError`. A detached task that was started inside a unit also inherits the context and may legitimately wait for the unit to end; the grace and the log make such a case visible without a 15 s hang. Provide `runDetached(fn)` (it runs `fn` with the lease context cleared) and use it where the code starts detached work from inside a unit (for example `startAgentMessageTurn` after `commit`, bus handlers, timers).
- Other requests have another async context: they wait normally. A flow that opens a unit after its own `commit` passes.
- `NestedLeaseError` is not a lost connection (`lostConnection()` stays false for it). Map it to the cause `database_busy` or to an internal error, as `LeaseTimeoutError`: choose one and say which in the docs.
- Log kind `nested_lease` in `HostLogKind`; document in the host-log docs.
- Tests (`tests/storage/ConnectionLease.test.ts`, tables): nested in the same flow throws; two parallel requests wait without error; open after commit passes; open after rollback passes; detached via `runDetached` waits without error; strict versus normal mode.

### n2. Hooks get the unit

Audit every callback or option that runs inside a unit and opens its own unit. Start with these and grep for more (`unitOfWork(`, `open(`, `openUnitNow`, `envOf`, `after commit` callbacks, plugin `ctx` hooks, `delegateLifecycle`, `tracker.acquireRun`, `reviewRequired`):

- `packages/sessions/src/DelegateTalkTools.ts` (`calling`, `envOf`, `commitAndRun`, `readAgentSession` with `resultNotes`)
- `packages/plugin-tools/src/*.ts` and `packages/plugin-task-board/src/*.ts` (`open` options)
- `packages/host/src/Host.ts` (`withEnv`, `openUnitNow`, kept units)
- any service option that is a function and calls storage.

For each: pass the unit (or `uow`) as a parameter, do not open a new one. Write the rule in `AGENTS.md` (Implementation section): "A hook that runs inside a unit receives that unit and never opens its own." Add a short section to `docs/STORAGE.md` or the page that describes the lease.

### n3. Tests

- Turn strict mode on in the shared test setup (find the preload used by `bun test`), so any test that nests fails with `NestedLeaseError`. Fix what it finds (or report it).
- One table test per plugin that opens units: files, memory, timers, worktrees, issues, task_board, delegate_talk. Each calls its tools from a flow that already holds a unit and expects no `NestedLeaseError` and no timeout. Reuse the helpers of `tests/plugins/UnitLabels.test.ts` and `tests/sessions/DelegateTalkWait.test.ts`.

## Acceptance

- A unit opened inside a flow that holds the lease fails at once in tests with both labels in the message.
- No existing test nests (strict mode is on and the suites of storage, sessions, plugins and host pass).
- The `agent_session` wait with `wait: 60` and a parallel `issue_write` does not time out on the lease (a test).
- `AGENTS.md` and the storage docs state the rule.
