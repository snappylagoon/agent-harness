# Nested database lease guard: plan

Status: Plan, proposed 2026-12-24. Steps n1, n2 and n3 are built. n1: the flow-aware detector. n2: hooks get the unit, audit, rule. n3: strict mode on in every test file (preload `tests/setup/NestedLeaseStrict.ts`, set in `bunfig.toml`), a per-plugin table test and the `agent_session` wait test.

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

## Audit result

Step n2 audited each site that runs inside a unit and may open a unit.

| Site | Result | Reason |
|---|---|---|
| `IssueService` `reviewRequired` (`plugin-task-board/TaskBoard.ts`, `plugin-tools/Issues.ts`, `sessions/IssueTools.ts`, `sessions/services/Issues.ts`) | fixed (`eb80df532`) | The hook opened a unit while the service held one. It now takes the service's own unit. |
| `Host.ts` hook lookups (`hostLookupSource`, `HookLookups.ts`) | fixed | A hook runs inside the unit of the event. It now uses `withCurrentEnv`. |
| `Host.ts` meter reader (`meterReaderOf`) | fixed | It is read inside a generation unit. It now uses `withCurrentEnv`. |
| `Host.ts` `withGrantStore` | fixed | A grant check can run inside a unit. It now uses `withCurrentEnv`. |
| `Host.ts` `withEnv` and `withReadEnv` (public entry points) | not nested | They open the unit for the caller. Callers that may already hold a unit use `withCurrentEnv`. |
| `Host.ts` `openUnitNow` and kept units | not nested | A kept unit is opened at the start of a flow and no hook opens another under it. |
| `sessions/DelegateTalkTools.ts` `calling` (`init.open`) | not nested | It opens the one unit of the tool call, at the start of the call. |
| `sessions/DelegateTalkTools.ts` `envOf` and `commitAndRun` | not nested | They use the unit given to them. `startAgentMessageTurn` runs after `commit`. |
| `sessions/DelegateTalkTools.ts` `agent_session` wait loop (`readAgentSession`, `resultNotes`) | not nested | The outer unit is released (`drop`) before the wait. Each poll opens a short unit and releases it. |
| `plugin-tools` `open` options (`DelegateTalk`, `Files`, `Issues`, `Memory`, `Timers`, `Worktrees`, `Runtime`) | not nested | Each tool call opens its unit at its start and no tool callback opens a second one. |
| `plugin-task-board/TaskBoard.ts` `open` option | not nested | Same as the plugin tools: one unit per call. Its `reviewRequired` is the fixed row above. |
| `host/Env.ts`, `CouncilDelegate.ts`, `selfedit/Preparation.ts` | not nested | No hook in them opens a unit inside another unit. |

## n3 result

Strict mode is on for all tests (`tests/setup/NestedLeaseStrict.ts`). The suites of storage, sessions, plugins and host found these nestings:

| Where | Kind | Fix |
|---|---|---|
| `PluginAudit.record` and `PluginGrants.enqueue` (`packages/host`) | Detached work started inside a unit (a grant write records its audit, the publish opens a unit) inherited the lease context and waited for the unit it was started in. | The start runs in `runDetached`. |
| `ConnectionTransactions.acquire` (`packages/storage`) | The detector ignored which lease a flow held. A flow that holds the write lease and opens a read-only unit (a separate connection and lease) was reported as nested. | A flow token names its lease; only a request for the same lease is nested. |
| `tests/storage/TransactionOwner.test.ts` | The test opened the competing units in the flow of the holder. | They start in `runDetached`, as separate requests. |
