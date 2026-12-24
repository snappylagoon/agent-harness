# A failed turn must not block the session: plan

Status: Built 2026-12-24 (slices c1 to c5). c1: `abandon()` calls `closeOpenCalls` in its end unit (`services/TurnAbandon.ts`, `services/TurnCalls.ts`). c2: `hydrateTurns` (`Hydrate.ts`) closes the open calls of every ended turn on read; the repair is virtual and nothing is rewritten. c3: a lease timeout ends the turn with the retryable cause `database_busy`, and `lostConnection` is false for `LeaseTimeoutError`. c4: `NestedLeaseError` check, unit labels, and the `agent_session` wait opens its unit inside `try` and uses one short unit per poll. c5: tests. The acceptance points (the real sessions `26fbcd3d` and `6e049af9`, two 60 s waits blocking `turn.execute` for under 1 s) are proven by the tests, not run on real data. Findings come from the real session `6e049af9-f5f1-451e-b9d3-c31bf785b687`, read-only, and from `host.log`.

## Problem

A turn fails with "the session-service lost its database connection". Every later message on that session then fails with "the context ends mid-batch: [...] have no result". The session cannot continue.

## Findings

### F1. The session timeline

| Depth | Turn | State | Cause | Duration |
|---|---|---|---|---|
| 1, 2 | `877f4b4f`, `f7e5ebc2` | final_answer | none | normal |
| 3 | `97913aa6` | failed | `connection_lost` | 84 s |
| 3 | `96b21234` | final_answer | none | replaced the failed turn (the user asked again) |
| 4 | `7a87baf1` | failed | `connection_lost` | 84 s |
| 5 | `d011fc76` | failed | `invalid_context` | 5 s |
| 6 | `be9a5e3d` | failed | `invalid_context` | 4 s |

- The first failure did not block the session. The retry took the same depth and replaced the failed turn. (Inferred from the two turns at depth 3; confirm in the timeline code.)
- The second failure blocked the session. The next message got depth 5, so the failed turn stayed on the timeline.

### F2. Why the next turns fail (certain)

- Turn `7a87baf1` ended in the middle of a parallel tool batch: `issue_write` plus two `agent_session` calls with `wait: 60`. The persisted messages end with three tool_use parts that have no tool_result (`call_5508260046510411893`, `...412930`, `...414952`).
- `abandon()` (`packages/sessions/src/services/TurnAbandon.ts`) rolls back and moves the turn to Failed. It does not close open tool calls.
- The history of the next turn includes the failed turn. `packages/agent/src/Turn.ts` refuses a context that ends mid-batch (`context_has_open_calls`). This repeats on every later message.
- `closeOpenCalls` (`SessionRecovery.ts`) already does the repair. Cancel and the recovery sweep use it. The abandon path does not.

### F3. Why the "connection" is lost (strong evidence; the exact holder is not yet known)

- The database connection is not lost. `LeaseTimeoutError` says "waited N ms for the database connection". The `LOST` regex in `UnitOfWork.ts` matches "database connection". `lostConnection()` is therefore true, and the turn gets the `connection_lost` text.
- Timing. Both failures last 84 s. Both batches contain `agent_session` with `wait: 60`. Each wait started about 24 s after the turn start. The lease starvation starts exactly 60 s later (15:48:03 and 15:28:33). Nothing is logged before that: the polling units release the lease on each `commit()`.
- Then one unit with no label holds the lease for 15 s: 14 statements, `sqlMs` 3 to 10, `awaitMs` about 15 000. Twelve waiters queue (`turn.execute`, `host.withEnv`, `bus (event log)`, `embedding.drain`). A waiter with no label times out at 15 s in the same millisecond as the holder is released. This looks like a unit that holds the lease while it waits for a second unit (a nested lease): self-deadlock until the 15 s timeout.
- Open question: which code does this at the end of the `agent_session` wait? Candidates: the `calling()` helper in `packages/sessions/src/DelegateTalkTools.ts` (two parallel calls, each with its own unit; `init.open()` is outside the `try`), `readAgentSession` / `delegateLifecycle.resultNotes`, and the child turn finishing at the same time.

### F4. Common pattern

Both failures were during "Wait for agent session" in a turn that ran several calls in parallel. The same batch is common for the orchestrator.

## Plan

| Slice | Change | Why |
|---|---|---|
| c1 | In `abandon()`, call `closeOpenCalls` in the same unit as the move to Failed or Canceled. | New failures leave a clean history. |
| c2 | When history is built (`TurnExecute` and `Hydrate`), close open calls of every ended turn with `aiMessagesCloseOpenToolCalls`. | Recovers sessions that are stuck now (`26fbcd3d`, `6e049af9`) with no data fix. |
| c3 | `lostConnection()` returns false for `LeaseTimeoutError`. Add a cause such as `database_busy` (retryable) with its own text. | The user sees the real reason; no false "connection lost". |
| c4 | Label every unit. On `still_held` (5 s) log the stack of the holder and of the waiter. Reproduce with two parallel `agent_session` waits of 60 s on a fake delegate. Fix the nested lease. Move `init.open()` into the `try`. Do not hold a unit across the poll sleep. | Removes the cause of the timeout. |
| c5 | Tests (tables): abandon closes open calls and the next turn continues; history repair of an old stuck session; a lease timeout is not a lost connection; two parallel waits do not starve the lease. | One behavior per test. |

Order: c1, c2, c3, c5 first (small, certain). c4 needs the reproduction first.

## Acceptance

- After a turn fails mid-batch, the next message starts a normal turn and the model sees error results for the open calls.
- Sessions `26fbcd3d` and `6e049af9` accept a new message after c2.
- A lease timeout shows `database_busy`, not `connection_lost`.
- Two parallel `agent_session` waits of 60 s do not block `turn.execute` for more than 1 s.
