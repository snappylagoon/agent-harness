Status: investigation, 2026-12-03, read-only review of `packages/sessions/src` and its storage mapping (`packages/storage/src/orm/mikro`) at main 5ff82bc. Nothing was changed in code. Numbers come from `rg` and one Bun counting script (listed in section 7).

# State machine review: sessions engine

Question: does the sessions engine follow state machine patterns (enum states, `switch`, no rogue booleans)?

Short answer: **mostly yes in the vocabulary, no in the transitions.** Every lifecycle that matters has an `as const` enum (27 enum objects in `records/`), and the multi-writer races are decided by conditional `UPDATE`s. What is missing is a transition function for the big machines (turn, session, request), a single definition of "which states are waiting / held / open", and any database constraint. Only one machine (the tool call, in `packages/agent`) has `whyNot(source, target)` and cross-field invariants.

## TOP 5 findings

| # | Finding | Severity | Effort |
|---|---|---|---|
| 1 | **Full-row `save` can resurrect or overwrite a state another unit just wrote.** `turns.save`, `sessions.save` and `requests.save` are `nativeUpdate` of every column (`Turns.ts:81`, `Sessions.ts:123`, `Requests.ts:24`). The heartbeat (`JournalHeartbeat.ts:155`) reads `liveness`, then writes the whole in-memory turn: a sweeper close, a `markCancel`, or a `resolve` that commits between the read and the write is overwritten (state back to `running`, `cancelRequestedAt` back to null). 14 `turns.save`, 13 `sessions.save`, 15 `requests.save` call sites. The good model already exists: `claim`, `resolve`, `cancelPending`, `markCancel`, `jobs.finish`, `approvalAsks.close` are one conditional `UPDATE`. | bug risk now (narrow window) | M |
| 2 | **No transition function or terminal guard for turns, sessions and requests.** `state = X` is assigned in 24 places (6 for `Session.state`). The terminal rule "a terminal turn never moves" is kept by convention: `close` does `stateOf` then `save` (check-then-act, `TurnClose.ts:79-88`); `timeOutTurn` (`SessionRecovery.ts:277`) and `recoverStaleTurns` write without a guard; `recoverStaleTurns` commits inside its loop (`closed()`, `SessionRecovery.ts:246`), which **releases the `FOR UPDATE SKIP LOCKED` that `stale()` took on the remaining rows**, so later rows are closed unlocked and unchecked. | bug risk now | M |
| 3 | **"Waiting on a person" and "held" are hand-listed 9 times and disagree.** `WAITING = [awaiting_input, awaiting_tool]` is defined 3 times (`SessionCancel.ts:58`, `SessionFeed.ts:60`, `SessionResolution.ts:38`) plus `AWAITING_PERSON` in storage (`Turns.ts:36`) and an inline copy (`SessionQueue.ts:315`). `waiting()` in storage lists `[awaiting_approval, awaiting_input]` (`Turns.ts:315`), so an `awaiting_tool` turn never shows in the "waiting" report. `HELD`/`CANCELLABLE` in `Turns.ts:38-44` and the inline `Running \|\| AwaitingApproval` at `SessionRecovery.ts:277` duplicate `sessionTurnStateHeld`. `sessionTurnStateTerminal` (`Turn.ts:48`) is a `!==` chain, so a new non-terminal state added to the enum is silently **terminal**. | bug risk (new state) + maintainability | S |
| 4 | **Rogue-field clusters with impossible combinations the schema allows.** Job delivery = `deliveredAt` + `delivery` + `deliveredTurnId`: a crash between `claimDelivery` and `recordDelivery` leaves `deliveredAt` set and `delivery` null forever, and `undelivered()` filters on `deliveredAt null`, so it is never retried (`SessionJobs.ts:216-221`). Turn "pending, fresh or answered-waiting-resume" and "resumed" are told apart by `Object.keys(turn.suspension).length` (3 sites). A steer's "taken by the running turn" lives in `options.taken_by_turn` JSON. File ingest lease (`ingestClaimedBy/Until`) is valid only in `extracting`. All `state` columns are free `text` with no `CHECK` (7 state columns, 0 checks), and "at most one open turn per session" has no partial unique index. | bug risk (job delivery) + maintainability | M to L |
| 5 | **One `assertNever`, two copies, and a thin `switch` discipline.** `core/src/Never.ts` and `apps/agent-harness-app/src/lib/Never.ts` are byte-for-byte the same function (only a comment differs). In `packages/sessions/src`: 14 `switch`, 7 with `assertNever`, 5 with a swallowing `default:`, 2 with neither. The best machines (`LeaseKind`, compaction outcome, command expansion) are already exhaustive; the lifecycle enums (`SessionTurnState`, `SessionRequestState`, `SessionState`, `FileIngestState`) are compared with `===` 62 times and never switched on exhaustively except `ingestNotice` (which has a `default:`). | maintainability | S |

---

## 1. Catalogue of the state machines

Legend: **E** = explicit enum, **T** = transition function or guard, **S** = spread across fields.

| Machine | Where | States | E | T | Guard of the real race |
|---|---|---|---|---|---|
| Session | `records/Session.ts:12` | `active`, `suspended`, `closed` | E | none (6 writers) | session row lock (`sessions.get lock`) |
| Turn | `records/Turn.ts:13` | `pending`, `running`, `awaiting_approval`, `awaiting_input`, `awaiting_tool`, `final_answer`, `exhausted`, `failed`, `canceled`, `timed_out` | E | partial: `sessionTurnStateOf`, `Terminal`, `Held` | conditional `UPDATE` for claim, resolve, cancel; none for close |
| Request | `records/Request.ts:36` | `queued`, `applied`, `coalesced`, `withdrawn`, `expired`, `dropped` | E | none (15 save sites) | session lock + `requests.locked` |
| Request kind | `records/Request.ts:16` | `message`, `steer`, `answer` | E, but **mutable** (`SessionQueue.ts:350`, `SessionQueueEdit.ts:115`) | none | session lock |
| Steer sub-state | `options.taken_by_turn`, `edited_at`, `promoted_at`, `edit_lease` | taken, promoted, edited | **S** (JSON) | none | request row lock in `withdraw` only |
| Edit lease | `services/QueueLeases.ts:19` | `none`, `held`, `expired` | E + discriminated union | `leaseState` | unique `session_id` |
| Job | `agent/tools/Jobs.ts:15` + `records/Job.ts` | `running`, `succeeded`, `failed`, `canceled`, `lost` | E | `aiJobStateTerminal` | `finish`: `WHERE state = running` |
| Job delivery | `deliveredAt`, `delivery`, `deliveredTurnId` | undelivered, claimed, delivered(kind) | **S** | none | `claimDelivery`: `deliveredAt IS NULL AND state <> running` |
| Approval ask | `records/ApprovalAsk.ts:15` | `pending`, `answered`, `expired`, `canceled` | E | none | `close`: `WHERE state = pending` |
| Tool call | `agent/tools/Call.ts:30` | 8 states | E | `whyNot` + `superRefine` (best in the repo) | the node |
| File ingest | `records/File.ts:19` | `pending`, `extracting`, `ready`, `failed`, `unsupported`, `skipped` + `deletedAt` + claim lease | E + S | none | `claimIngest` SQL, `setIngest` after a lease check |
| Embedding job | `records/Embedding.ts:124` | `pending`, `done`, `given_up` | E | `embeddingGivenUp` | not read |
| Memory fact | `supersededBy`, `clusterId`, row delete | unresolved, standing, superseded, (removed = gone) | **S** | `setSupersededBy(expected)` version check | conditional update (good) |
| Memory label | `system`, `origin`, `purpose` | system, user, model | E + 1 boolean | none | not read |
| Timeline / branch | `records/Timeline.ts` | `BranchReason` root, regenerate, edit; `activeTimelineId` pointer | E | none | session lock |
| Settings layer | `records/Settings.ts:337` | append-only `version` | n/a | `expectedVersion` check | session lock |
| Separator | `Separators.ts:28` | zod discriminated union | E | n/a | n/a |
| Turn trace span | `SessionTurnTrace.endedAt` | open / ended | **S** | none | none |

### 1.1 Turn (the central machine)

```mermaid
stateDiagram-v2
    [*] --> running: create inline (newSessionTurn default)
    [*] --> pending: queue drain
    pending --> running: claim (conditional UPDATE)
    pending --> canceled: cancelPending (conditional)
    running --> awaiting_input: suspend (TurnClose.suspend)
    running --> awaiting_tool: suspend
    running --> awaiting_approval: journal, held call
    awaiting_approval --> running: answer applied
    awaiting_input --> pending: resolve (conditional)
    awaiting_tool --> pending: resolve (conditional)
    awaiting_input --> canceled: cancelWaiting (conditional)
    awaiting_tool --> canceled: cancelWaiting
    running --> final_answer: close (unguarded save)
    running --> exhausted: close
    running --> timed_out: close or timeOutTurn
    running --> failed: close, abandon, recoverStaleTurns
    running --> canceled: close, abandon, recoverStaleTurns
    final_answer --> [*]
    exhausted --> [*]
    timed_out --> [*]
    failed --> [*]
    canceled --> [*]
```

Overlay fields that are not states but behave like sub-states of `running`: `cancelRequestedAt` ("cancelling", `sessionTurnCancelling` `Turn.ts:196`), `claimedBy` (a worker name, or the sentinel `INLINE`, 7 uses), `suspension` non-empty on `pending` ("answered, waiting to resume", `SessionCancel.ts:127`, `TurnExecute.ts:130`).

Allowed transitions today (what the code does) versus the rule the types would pin:

| From | To | Written by | Guard |
|---|---|---|---|
| pending | running | `claim` `Turns.ts:165` | conditional UPDATE (good) |
| pending | canceled | `cancelPending` | conditional UPDATE (good) |
| awaiting_* | pending | `resolve` | conditional UPDATE (good) |
| awaiting_* | canceled | `cancelWaiting` | conditional UPDATE (good) |
| running, awaiting_approval | terminal | `close` `TurnClose.ts:67` | `stateOf` read then full-row `save` (check-then-act) |
| running | awaiting_input | `suspend` `TurnClose.ts:144` | same, plus two saves in one function |
| running | failed / canceled | `abandon` `TurnAbandon.ts:99` | `reload` + `claimedBy` check, then `save` |
| running | failed / canceled | `recoverStaleTurns` `SessionRecovery.ts:182` | `stale()` lock lost after first commit |
| running, awaiting_approval | timed_out | `timeOutTurn` `SessionRecovery.ts:274` | read, hand-listed states, no lock |
| any | any | `turns.save` (14 sites) | none: whatever the object holds is written |

### 1.2 Session

```mermaid
stateDiagram-v2
    [*] --> active
    active --> suspended: TurnClose.suspend (turn awaiting)
    suspended --> active: resolve, expireWaitingTurns, giveUpWaiting, steer redirect
    active --> closed: updateSession(state=closed)
    closed --> active: updateSession(state=active)
    suspended --> closed: refused (session_state)
```

`suspended` is a **copy** of "the current turn is `awaiting_input` or `awaiting_tool`", written at 6 sites by hand: `TurnClose.ts:190`, `SessionResolution.ts:73`, `:204`, `SessionCancel.ts:154`, `SessionQueue.ts:340`, `Sessions.ts:313`. There is no check that the two agree. `closed` with a `pending` turn leaves the turn unclaimable and unexpirable (`claimNext` only takes `OPEN_SESSIONS = [active]`, `Turns.ts:34`, `:189`), until the session is reopened. The doc comment at `repositories/Turns.ts:102` still says "`active` or `idle`": there is no `idle` state.

### 1.3 Request

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> applied: drain (survivor of a group)
    queued --> coalesced: drain (earlier of a group, coalescedIntoId)
    queued --> expired: drain check or expireQueuedRequests
    queued --> dropped: drain refuse, createTurn refused, dropQueue (cancel)
    queued --> withdrawn: withdrawRequest
    queued --> applied: redirect applied to waiting turn
    note right of queued
      sub-state in options JSON:
      taken_by_turn (steer handed to a turn)
      promoted_at, edited_at, edit_lease
    end note
```

`applied`, `coalesced` and `dropped` each also write one or more of `appliedToTurnId`, `appliedAt`, `coalescedIntoId`, `reason`; nothing stops `state = queued` with `appliedAt` set, or `state = expired` with `appliedToTurnId`. The requests of kind `answer` follow a second, undocumented path: `queued` to `applied` in the heartbeat (`JournalHeartbeat.ts:147`), outside the drain.

### 1.4 Job and its delivery

```mermaid
stateDiagram-v2
    [*] --> running
    running --> succeeded: finish
    running --> failed: finish
    running --> canceled: finish
    running --> lost: markLost
    state "delivery (3 fields)" as D {
      [*] --> undelivered: deliveredAt null
      undelivered --> claimed: claimDelivery (deliveredAt set)
      claimed --> delivered: recordDelivery (delivery set)
    }
```

`claimed` is a real state ("deliveredAt set, delivery null") with no name and no recovery. It is entered in one transaction (`SessionJobs.ts:216`, commit) and left in a second (`:221`).

### 1.5 Approval ask (good), edit lease (good), file ingest

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> answered: close (conditional)
    pending --> expired: close, sweep
    pending --> canceled: close, cancelApprovalsOf
```

```mermaid
stateDiagram-v2
    [*] --> pending: attach with extractor
    [*] --> skipped: attach without extractor
    pending --> extracting: claimIngest (lease set)
    extracting --> ready: writeReady
    extracting --> failed: given up, or ended
    extracting --> unsupported
    extracting --> pending: lease lapsed, attempts + 1
    skipped --> extracting: re-drain
```

Edit lease: `none` -> `held` -> (`committed` or `cancelled` or `expired`), derived from the clock against `expiresAt` (`QueueLeases.ts:34`), never stored as a flag. This is the pattern to copy.

---

## 2. Rogue boolean and nullable-field clusters

Counts (records in `packages/sessions/src/records`, 34 record types, 20 files; "lifecycle dates" = nullable `Date` fields other than `createdAt`/`updatedAt`):

| Measure | Value |
|---|---|
| Boolean fields in all records | 4 (`SessionType.active`, `SessionMemoryLabel.system`, `SessionMessageUsage.priced`, `SessionMessageContext.reported`) |
| Nullable lifecycle dates in all records | 28 |
| Records with at least 1 boolean or lifecycle date | 18 of 34 |
| Records with at least 2 | 8 of 34 |
| Records with at least 3 | 3 of 34 (`SessionTurn` 6, `ApiToken` 3, `SessionFile` 3) |
| Records with at least 4 | 1 (`SessionTurn`) |
| `state` columns that are free `text` (no `CHECK`) | 7 of 7 |
| `CHECK` constraints on any lifecycle column | 0 (the only checks are `rating in (1, 2, 3)`) |

The repo is **not** boolean-heavy: 4 booleans in total, none lifecycle. The risk is in **nullable timestamps and nullable ids standing in for state**.

| Cluster | file:line | What it really encodes | Impossible combinations the schema allows | Proposal |
|---|---|---|---|---|
| `SessionJob.deliveredAt`, `delivery`, `deliveredTurnId` | `records/Job.ts` (fields), `Jobs.ts:84` (storage `claimDelivery`) | `undelivered` / `claimed` / `delivered(steered, continuation, new_turn)` / `gave_up(none)` | `deliveredAt` null with `delivery` set; `deliveredAt` set, `delivery` null forever after a crash (never retried); `delivery = steered` with `deliveredTurnId` null | `deliveryState: "undelivered" \| "claimed" \| "delivered" \| "undeliverable"` plus `delivery` kind; sweep `claimed` older than N minutes back to `undelivered` |
| `SessionJob.state` x `finishedAt` x `output`/`error` | `records/Job.ts` | `running` has no `finishedAt`; `succeeded` has `output`, `failed` has `error` | `running` with `finishedAt`; `succeeded` with `error` | zod `superRefine` as `AiToolCallSchema` has (`Call.ts:104`) |
| `SessionTurn` wait group: `resumeState`, `suspendedAt`, `suspension`, `resolutions`, `deadlineAt` | `records/Turn.ts` fields; cleared by hand in `TurnClose.ts:106-111` and `SessionCancel.ts:146-152` | wait data, valid only in `awaiting_*`, or `pending` after a resolve | `running` with a non-empty `suspension` is legal (a resumed run) and indistinguishable from stale data; `awaiting_input` with `deadlineAt` null and `suspension` `{}` | a `wait: { node, since, suspension, deadline } \| null` sub-object; one `clearWait(turn)` helper (today the 5-line reset is written twice) |
| `SessionTurn` pending flavour | `Object.keys(turn.suspension).length > 0` at `TurnExecute.ts:130`, `SessionCancel.ts:127`, `SessionResolution.ts:103` | fresh `pending` vs `pending` resuming after an answer | none enforced; relies on JSON emptiness | `pending` split in the record view: `PendingKind = "fresh" \| "resume"`, or a `resumedFrom` field |
| `SessionTurn.cancelRequestedAt` + `cancelReason` + state | `Turn.ts:196`, `Turns.ts:268`, 4 `!== null` reads | "cancelling" | `cancelReason` set with `cancelRequestedAt` null (handled by `liveness`: `reason \|\| "canceled"`); cancel mark on a `pending` turn | acceptable as an overlay; make `cancelling` a derived discriminant (already `sessionTurnCancelling`) and use it at all 4 sites |
| `SessionTurn.claimedBy` | 2 `!== null` reads, `INLINE` sentinel 7 uses (`TurnExecute.ts:~198`, `SessionRecovery.ts`) | "executed inline by the API" vs "by worker X" vs "none" | `running` with `claimedBy` null; `pending` with `claimedBy` set | `executor: { kind: "inline" } \| { kind: "worker", name } \| null` |
| `SessionTurn.endedAt` | `Turns.ts:151`, `:405` (`costUsd === null && endedAt !== null`) | used as a second "is terminal" test in SQL-less code | `endedAt` set on a non-terminal state, or null on a terminal | use `sessionTurnStateTerminal(state)`; add the invariant to the record |
| `SessionTurn` cause group: `causeCategory/Code/Message/Detail`, `errorCode`, `errorMessage` | `Turn.ts` | cause of a non-`final_answer` terminal | terminal-non-final with all null; `final_answer` with a cause | already enforced at write by `fillMissingCause` (`Turns.ts:82`): good, but only as a runtime fill, not a type |
| `SessionRequest` outcome: `state`, `appliedToTurnId`, `appliedAt`, `coalescedIntoId`, `reason`, `expiresAt` | `records/Request.ts` | one outcome per terminal state | `queued` with `appliedAt`; `coalesced` with `coalescedIntoId` null; `dropped` with `reason` null | discriminated union `QueuedRequest \| AppliedRequest{turnId, at} \| CoalescedRequest{into} \| ...`; at least a `requestOutcomeValid` check in the repo `save` |
| `SessionRequest.options` JSON: `taken_by_turn`, `promoted_at`, `edited_at`, `edit_lease`, `when_idle` | `Request.ts:56-66`, `QueueDrain.ts:101`, `SessionQueue.ts:203-210` | steer sub-states (taken, promoted, edited) and a second vocabulary `when_idle` = `"next_turn" \| "refuse"` that overlaps `SessionRequestDisposition.NextTurn` | none; a JSON key typo is silent. 6 raw `options["..."]` string reads vs 4 via consts | promote `takenByTurnId` to a column; make `whenIdle` an `as const` enum; keep editor keys in a typed `RequestOptions` zod schema |
| `SessionRequest.kind` mutated | `SessionQueue.ts:350`, `SessionQueueEdit.ts:115` | a steer turns into a message when its turn ended; a message into a steer on promote | kind is not an identity but a lifecycle | record the change as a transition (`reason`) or add `Promoted`/`Demoted` outcome |
| `SessionFile`: `ingestState`, `ingestClaimedBy`, `ingestClaimedUntil`, `ingestAttempts`, `ingestError`, `ingestedAt`, `unitCount`, `deletedAt` | `records/File.ts` | an ingest machine with a lease, orthogonal soft delete | lease set outside `extracting`; `ready` with `unitCount` 0 or `ingestError`; `failed` with `ingestError` null; `ingestedAt` set on `pending` | one `ingest: { state, lease?, attempts, error?, units }` value; `deleted` kept orthogonal but checked in 12 places (`deletedAt === null`/`: null`) by a `liveFiles` repository filter |
| `SessionMemory.supersededBy` + `clusterId` | `Memory.ts`, 16 `supersededBy !== null`, 10 `clusterId !== null` | `unresolved` (both null), `standing` (cluster set), `superseded` (by an edit **or** by cluster resolution: one field, two reasons) | `supersededBy` pointing at a removed fact (a `seen` set guards cycles, `SessionMemoryWrite.ts:81`); self-supersede | `status: "unresolved" \| "standing" \| "superseded"` with `supersededBy` + `supersededReason: "edit" \| "cluster"` |
| `SessionApprovalAsk.answeredAt`, `answer`, `answeredBy` | `ApprovalAsk.ts` | `answeredAt` means "left pending, whichever way", including `expired` and `canceled` | `pending` with `answeredAt`; `expired` with an `answer` | rename `answeredAt` to `closedAt`; validate `answer` only for `answered` |
| `SessionTurnTrace.endedAt` | `SessionRecovery.ts:239`, `SessionTrace.ts:60` | span open / ended | an ended span of a running turn | cheap: leave, but name it `spanOpen(span)` |
| `ApiToken.revokedAt`, `expiresAt`, `lastUsedAt` | `records/ApiToken.ts` | `active` / `expired` / `revoked`: there is no state column | `revokedAt` set and `expiresAt` in the future is "revoked", in the past "revoked" or "expired"? ambiguous | derived `tokenStatus(token, now)` returning a union (not in scope of the engine, noted) |

**Migration note.** `createSchema` adds tables, not columns (`EntitiesAsks.ts:47`, `EntitiesCore.ts:46`, `EntitiesRecords.ts:215`). A new state column on an existing table therefore needs: (1) the column nullable with a default in the entity; (2) an explicit `ALTER TABLE ... ADD COLUMN` step run by the store migration (there is none in `mikro/` today: `grep` finds no `addColumn`/`updateSchema`); (3) a backfill that derives the state from the old fields (`delivered_at is not null and delivery is null` -> `claimed`); (4) dual write for one release, as `errorCode`/`errorMessage` already do next to the cause (`Turn.ts`, "dual-written, then retired"); (5) read from the new column only after the backfill; (6) then a `CHECK (state in (...))`. For a new **table** (e.g. `session_job_deliveries`) none of this is needed: `createSchema` adds it, which is why the lease and the label registry were made tables.

---

## 3. String-typed or magic-valued states, ladders and swallowing defaults

### 3.1 Numbers

| Measure | Count |
|---|---|
| `switch` statements in `packages/sessions/src` | 14 |
| of which end in `assertNever` | 7 (`Commands.ts:88`, `:188`, `QueueDrain.ts:80`, `SessionCompaction.ts:71`, `SessionExport.ts:188`, `SessionQueueEdit.ts:162`, `:219`) |
| with a `default:` that is not `assertNever` | 5 (`SessionContext.ts:65`, `SessionExport.ts:79`, `SessionHistoryRead.ts:203`, `:429`, `SessionJournal.ts:274`) |
| with neither (exhaustive only through the return type) | 2 (`Access.ts:191`, `SessionMemorySearch.ts:235`) |
| `assertNever` definitions | 2 (`packages/core/src/Never.ts`, `apps/agent-harness-app/src/lib/Never.ts`) |
| State compared with an enum constant by `===` / `!==` | 62 (`SessionTurnState` 21, `FileIngestState` 18, `SessionState` 8, `SessionRequestState` 7, `SessionApprovalState` 6) |
| `.state === "literal"` | 2 (both non-lifecycle: `Slot.state` in `SessionEmbeddingModel.ts`) |
| State literal strings outside the enum definitions (sessions + storage) | 51 matches, of which lifecycle-relevant: `TurnEvents.ts:228` (`"running"`/`"pending"`), `Hooks.ts:69`, `QueueLeases.ts:21` (a second `Expired`) |
| `.includes()` on a hand-built state list | 5 |
| `else if` ladders on an enum or kind | 2 (`SessionFileIngest.ts:203-218` on the extract result kind; `QueueDrain.ts:94-105`) |
| `.kind === "literal"` | 38 (almost all content-part discriminators, not lifecycle) |
| `state = X` writes (turn, request, session, ask, job, file, fact) | 24 |
| Raw `options["..."]` JSON key reads | 6 (4 more go through constants) |

### 3.2 Specific defects

| Where | Issue | Fix |
|---|---|---|
| `Turn.ts:48` `sessionTurnStateTerminal` | `!==` chain of 5 states: a new non-terminal state is terminal until someone edits it; a new terminal one is handled correctly only by accident | `switch` with `assertNever`, or a `Record<SessionTurnState, "open" \| "held" \| "waiting" \| "ended">` classification table, from which `Terminal`, `Held`, `WAITING`, `OPEN_TURN_STATES` and `CANCELLABLE` are derived |
| `SessionCancel.ts:58`, `SessionFeed.ts:60`, `SessionResolution.ts:38`, `Turns.ts:36`, `SessionQueue.ts:315` | the same list `[awaiting_input, awaiting_tool]` five times; `Turns.ts:315` uses `[awaiting_approval, awaiting_input]` for "waiting on a person" | export one `sessionTurnStateWaiting(state)` from `records/Turn.ts`, and decide whether `awaiting_tool` is a person |
| `Turns.ts:38-44`, `SessionRecovery.ts:277` | `HELD`, `CANCELLABLE` and an inline `Running \|\| AwaitingApproval` repeat `sessionTurnStateHeld` | derive from the classification table |
| `SessionHistoryRead.ts:429` `ingestNotice` | `default:` for the `ready` state, so a new ingest state would say "has no text units" | `case Ready:` then `assertNever` |
| `SessionJournal.ts:274` `apply` | `default:` that treats any unknown event with a `call` field as a call, via `as` casts | list the kinds; `assertNever` (this is the journal's whole routing table) |
| `SessionFileResolver.ts:39-41`, `SessionFileBranch.ts:32` | `if (state === Ready) ... else if (Pending \|\| Extracting \|\| Skipped)` ladders | one `switch` in a `ingestStateKind(state)` helper |
| `SessionFileIngest.ts:203-218` | `if (result.kind === "ready") ... else if ... else` with a final `else` that counts `left`: a new result kind is silently `left` | `switch (result.kind)` + `assertNever` |
| `SessionQueue.ts:203` `whenIdle` | `string`, compared with `"refuse"`, stored in JSON as a magic value (`QueueDrain.ts:101`) | `WhenIdle = { NextTurn, Refuse } as const` |
| `SessionHistoryRead.ts:78`, `SessionHistorySearch.ts:75`, `SearchTools.ts:131,166`, `repositories/Search.ts:21`, `storage Search.ts:62` | `"active" \| "all"` typed 8 times as a literal union and tested with `=== "active"` | `TimelineScope = { Active, All } as const` |
| `Hooks.ts:69` | `reason: "closed" \| "deleted"`, `fromState: string` | use `SessionState` for `fromState` |
| `SessionResolution.ts` `isAnswer = !("kind" in resolution)` | a union discriminated by the absence of a property | add `kind: "answer"` to `AiAnswer`, or a tagged wrapper |
| `records/Turn.ts` header comment | "A turn is written once at `running` and closed once", but `newSessionTurn` defaults to `running` while drain writes `pending` (`TurnEvents.ts:228` re-derives it from a flag `options.inline`) | `initialState: "running" \| "pending"` on the constructor, and the event reads the turn's state, not a boolean |

Terminal states are not hand-listed in many *files* for turns (good: `sessionTurnStateTerminal` is used at 18 call sites across 13 files), but the **waiting** and **held** subsets are. `aiJobStateTerminal` (`Jobs.ts:25`), `aiToolCallStateTerminal` (`Call.ts:59`, a `Set`) and `sessionTurnStateTerminal` each use a different idiom (`!==`, `Set`, `!==` chain); pick the `Set`/table one.

---

## 4. Illegal transitions, races, idempotence

### 4.1 Guard style, counted

| Style | Operations | Count |
|---|---|---|
| Conditional `UPDATE ... WHERE state = X` (good) | turn `claim`, `resolve`, `cancelWaiting`, `cancelPending`, `markCancel`; job `finish`, `markLost`, `claimDelivery`; ask `close`; session `retitle`; memory `setSupersededBy`; file `claimIngest`; request none | 12 repository methods |
| Pessimistic lock then read-modify-write (acceptable) | every service that starts `loadSession(... lock: true)` | 24 call sites (`Support.ts:185`) |
| Unlocked read, then full-row `save` (bad) | `close`, `suspend`, `abandon`, `closed()`, `timeOutTurn`, `resolveTurn`, `expireWaitingTurns` session write, heartbeat `pulse` | 8 flows |
| In-process `Map` state that mirrors a DB state | `SessionApprovals.ts:43` `WAITING` map of waiters, `RUNNING` map in `SessionJobs.ts` | 2 |

### 4.2 Races and gaps

| # | Race | Where | Effect | Severity |
|---|---|---|---|---|
| R1 | Heartbeat full-row write over a concurrent close, cancel mark or resolve | `JournalHeartbeat.ts:123-155` (`liveness` read, then `turns.save(this.turn)`) | terminal turn rewritten as `running`, or a `markCancel` lost; the narrow window is the length of the beat's transaction | bug risk |
| R2 | `close` check-then-act | `TurnClose.ts:79-88` (`stateOf`, `holderOf`, then `save`) | a sweeper commit between the check and the save is overwritten by `final_answer` (a `failed` recovery turned into a success), and the session `suspended` write in `suspend` has the same shape | bug risk |
| R3 | Recovery loses its row locks after the first commit | `SessionRecovery.ts:246` inside the loop over `stale()` (`Turns.ts:292`, `for update skip locked`) | the 2nd..Nth turns are closed with no lock and no re-check that they are still stale: a worker that beat meanwhile is failed | bug risk |
| R4 | `timeOutTurn` | `SessionRecovery.ts:274-293` | `turns.get` without lock; the worker may `close` first; both write terminal states | bug risk |
| R5 | Lock order inversion | `close`: turn row (via `save`) then `sessions.get lock` (`afterTurnEnded`, `QueueDrain.ts:208`); `requestCancel`/`sendMessage`: session lock then turn row | possible deadlock on PostgreSQL (the DB aborts one); not reproduced | bug risk, to verify |
| R6 | Job delivery claim and record in two transactions | `SessionJobs.ts:216-221` | crash between them: `deliveredAt` set, `delivery` null, never retried | bug risk |
| R7 | Steer taken vs withdraw | heartbeat `request.options = {...}; save` (full row) vs `withdrawRequest` (`requests.locked` + `state = withdrawn`) | the heartbeat holds no request lock: its stale copy can write `state = queued` over `withdrawn` | bug risk (narrow) |
| R8 | `expireQueuedRequests` | `SessionQueue.ts:450` | takes `skip locked` on the request row but not the session lock, and does not re-check `state` before `save`; races the drain | maintainability to bug risk |
| R9 | `Session.save` is a full-row write | 13 sites, `Sessions.ts:123` | `resolveTurn` (`SessionResolution.ts:60`) loads the session with no lock then saves it: a concurrent title or label edit is overwritten | bug risk |
| R10 | One open turn per session is not a constraint | `current()` `limit 1`, `inFlight()`; no partial unique index | on SQLite (no row locks, `Unit.ts:59`) only the single writer protects it | maintainability |
| R11 | `pending` turn of a `closed` session | `claimNext` `OPEN_SESSIONS` | the turn is stranded; the stale sweep only takes `running` | maintainability |
| R12 | `edit` lease renew is read-modify-write | `SessionQueueEdit.ts:171-175` (`state.lease.expiresAt = ...; save`) | safe under the session lock; the unique `session_id` protects the insert | fine |

### 4.3 Idempotence

| Operation | Mechanism | Verdict |
|---|---|---|
| send / steer | `idempotencyKey` per session (`requests.byKey`), also per tenant for turns by `externalRef` (partial unique index `ux_session_turns_external_ref`) | good |
| commit queue edit | retry with the same lease finds `options.edit_lease` (`SessionQueueEdit.ts:~205`) | good |
| journal event | `SessionAppliedEvent (turnId, seq)` written in the same transaction | good |
| job delivery | `claimDelivery` once, plus message key `job:<id>` | good, except R6 |
| resolve | `resolve` conditional, `already()` accepts a deep-equal repeat | good |
| answer / ask close | `close` conditional, loser gets `not_pending` | good |
| memory import | `externalKey` unique per session | good |
| session create | `addOnce` + `idempotencyKey` | good |

---

## 5. Good examples to copy

| What | file:line | Why |
|---|---|---|
| Lease as a three-state union, derived from the clock, switched with `assertNever` | `services/QueueLeases.ts:19-43`, `QueueDrain.ts:80-90`, `SessionQueueEdit.ts:162-187`, `:219-240` | no flag, no impossible state; `beginQueueEdit`/`commitQueueEdit` read as the transition table |
| Tool-call transition rule `whyNot(source, target)` + `aiToolCallMoved` + `superRefine` invariants | `packages/agent/src/tools/Call.ts:55-115` | the template for a turn machine; the rule is 6 lines and testable as a table |
| `OF_OUTCOME` as `Record<AiTurnOutcome, SessionTurnState>` | `records/Turn.ts:33` | compile-time total mapping between two vocabularies |
| Conditional `UPDATE` as the guard, with the loser getting `false` | `Turns.ts:165` (claim), `Jobs.ts:68-90`, `ApprovalAsks.ts:70` | the race is decided in the database; `unit.race` maps SQLite busy to 0 (`Unit.ts:249`) |
| `setSupersededBy(id, new, expected)` version check | `repositories/Memories.ts:64` | optimistic concurrency on a pointer field |
| `retitle` with a conditional where for who may overwrite | `Sessions.ts:128-140` | state of "who named it" (`SessionTitleBy`) expressed in the WHERE |
| `requireState(session, [Active], "...")` | used in 8 services (`Support.ts`) | a transition precondition with a name and a message |
| Discriminated union with zod | `Separators.ts:28-50` | wire and type from one definition |
| Append-only settings with `expectedVersion` | `SessionSettings.ts:75-110` | no lost update, no state flag |
| Dual write then retire for a migration | `Turn.ts` (cause vs `errorCode`) | the migration shape section 2 recommends |

---

## 6. Prioritised refactor list

| Pri | Item | Severity | Effort | Shared helper / convention | Pinning test |
|---|---|---|---|---|---|
| 1 | Replace full-row `turns.save` in the heartbeat and recovery paths with narrow conditional updates (`touch(turnId, at)` where `state in held`; `closeStale(turnId, expectedLastEventAt)`; `endHeld(turnId, expected states, columns)`) | bug risk now | M | `unit.race` as in `claim` | a test that runs `markCancel`/`resolve`/sweeper between the heartbeat's read and write, and asserts the terminal state and the cancel mark survive |
| 2 | Re-lock or re-check inside `recoverStaleTurns`: per turn, one unit, `select ... for update` then re-test `state in held` and `lastEventAt < before`, then write | bug risk now | S | `turns.stale` plus a `getForUpdate(turnId)` | test: two sweepers, one live beat, assert the beating turn is untouched |
| 3 | One turn state classification table and derived predicates (`terminal`, `held`, `waiting`, `open`, `cancellable`) in `records/Turn.ts`; delete `WAITING` x3, `AWAITING_PERSON`, `HELD`, `CANCELLABLE`, inline ORs; decide `awaiting_tool` for `waiting()` | bug risk (new state) | S | `SessionTurnStateClass = { Open, Held, Waiting, Ended }`, `Record<SessionTurnState, ...>` | table test: each of the 10 states against each predicate; a type-level test that adding a state fails to compile |
| 4 | `sessionTurnMoved(turn, target)` / `whyNot` for turns, sessions and requests, modelled on `aiToolCallMoved`; all `state = X` go through it (24 sites) | bug risk + maintainability | M | `assertTransition(machine, from, to)` returning `null` or the reason | `it.each` over the full 10 x 10 turn matrix, 3 x 3 session matrix, 6 x 6 request matrix |
| 5 | Job delivery as one state: add `deliveryState` (new column; see migration note), a sweep for `claimed` older than a limit, and a record `superRefine` | bug risk now | M | `SessionJobDeliveryState` enum | test: crash between claim and record, sweep returns it to `undelivered` and redelivers once |
| 6 | Lock order: `afterTurnEnded` after the session lock is taken first in `close`, `abandon`, `closed()` (session lock, then turn) | bug risk (to verify) | M | one documented order in `Support.ts:185` | a PostgreSQL concurrency scenario (cancel vs close) |
| 7 | Typed `RequestOptions` and promote `takenByTurnId` to a column; `WhenIdle`, `TimelineScope` enums | maintainability | S to M | `as const` objects | test that an unknown options key is rejected on write |
| 8 | Move `Session.state = Suspended/Active` into one function `syncSessionState(session, turn)` called wherever a turn state is written | maintainability | S | pure function over `(session, currentTurn)` | table test: (turn state, session state) -> session state |
| 9 | `assertNever` in the 5 swallowing `default:`s; `ingestNotice`, `SessionJournal.apply`, `SessionFileIngest` ladder to `switch` | maintainability | S | `assertNever` from `@agent-harness/core` | exhaustiveness is the type check; add one runtime test for the journal's unknown-event path |
| 10 | Unify `assertNever`: delete `apps/agent-harness-app/src/lib/Never.ts`, re-export from `@agent-harness/core` (identical body; app imports from `lib/Never` today) | maintainability | S | one home: `packages/core/src/Never.ts` | `tests/guards` duplication guard (`dup:assertNever`) |
| 11 | `CHECK (state in (...))` for the 7 state columns and a partial unique index "one open turn per session" | maintainability | M | `Columns.ts` helper `stateCheck(name, enum)` | a storage test that inserting an unknown state fails; needs the ALTER step in section 2 (SQLite cannot add a CHECK in place) |
| 12 | Name the file ingest, memory fact and ApiToken derived states (`FileIngest`, `MemoryStatus`, `tokenStatus`) as unions | maintainability | M | discriminated unions | tables of field combinations to status |

Convention (already the repo's, extend it): enums as `export const X = {...} as const; export type X = (typeof X)[keyof typeof X];` (27 in `records/`); one `assertNever` from `@agent-harness/core`; a machine is `{ states, whyNot, moved }` in the record file, never in a service; services call `moved`, repositories do the conditional write, and the conditional `UPDATE` where is **built from the same table** (`fromStates(target)`), so the rule and the SQL cannot drift.

### 6.1 Opt-in guard idea and its estimated false-positive rate

Guard: a test in `tests/guards` that reads the record types and flags any record with at least 3 fields that are `boolean` or nullable `Date` (excluding `createdAt`, `updatedAt`), unless it is listed in `ratchet-exceptions.json` or carries a `// lifecycle: <enum>` marker naming its state enum. Counting script output (34 records):

| Rule | Flagged | True positive (a real hidden lifecycle) | False positive | FP rate |
|---|---|---|---|---|
| at least 4 | 1 (`SessionTurn`) | 1 | 0 | 0% |
| at least 3 | 3 (`SessionTurn`, `SessionFile`, `ApiToken`) | 2 (`SessionTurn`, `SessionFile`) plus `ApiToken` (revoked/expired with no status) = 3 arguable | 0 to 1 | 0 to 33% |
| at least 2 | 8 (adds `SessionApprovalAsk`, `SessionJob`, `SessionRequest`, `SecretRow`, `SessionTurnTrace`) | `SessionJob`, `SessionTurnTrace`, `ApiToken`, `SessionFile`, `SessionTurn` | `SessionApprovalAsk` (has a state, correct), `SessionRequest` (deadline plus outcome time), `SecretRow` (telemetry) | about 37% (3 of 8) |
| at least 2 lifecycle dates and **no** state field | 5 (`ApiToken`, `SecretRow`, `SessionTurnTrace`, `SecretKeyRow`, `SessionAppliedEvent`-like) | `ApiToken`, `SessionTurnTrace` | `SecretRow`, `SecretKeyRow`, applied-event | about 60% |

Recommendation: rule "at least 3" with an allow-list, which flags 3 records today (all three deserve a look), 0 to 1 false positives. The counting is regex over `export type X = {` blocks and `z.object({` schemas, so it cannot see fields inside `Pick`/intersection types; it misses `SessionJob` delivery when counted by lifecycle dates alone (2 only), which is why a name-based second rule (`delivered*`, `claimed*`, `*Until`) would be needed to catch it. A companion guard worth adding: flag any `switch` on a value whose type is a `*State` enum that has `default:` and no `assertNever` (today 5 sites, all listed in 3.1; false positives are content-part switches, so key it on the enum type name).

---

## 7. Honest limits

Read in full or in the relevant parts: `records/{Session,Turn,Request,Job,ApprovalAsk,QueueLease,Memory,MemoryLabel,File,FileUnit,Summary,Timeline,Embedding}.ts`; `services/{QueueDrain,QueueLeases,SessionQueue,SessionQueueEdit (lease half),TurnClose,TurnAbandon,SessionRecovery,SessionCancel,SessionResolution,SessionApprovals (sweep and close),SessionJobs (delivery and host start),TurnExecute (lines 95-230),Sessions.updateSession}.ts`; `JournalHeartbeat.ts`, `Separators.ts` (header), the storage repositories `Turns.ts`, `Jobs.ts`, `ApprovalAsks.ts`, `Requests.ts`, `Sessions.ts` (save, retitle), `Files.ts` (grep), `Unit.ts` (race, lock), the entity files (state columns and indexes), and `agent/tools/{Call,Jobs}.ts`.

Not read, or only by grep: `TurnRunner.ts`, `TurnStart.ts`, `TurnRequest.ts`, `SessionRegeneration.ts`, `SessionBranching.ts` (only the terminal check was seen), `SessionSubAgents.ts` and the escalation chain to parent sessions (`chainOf`), `SessionCompaction.ts` beyond the switch, `SessionMemoryResolution.ts` and `SessionMemoryForget.ts` (grep only), embedding drain and jobs, `Trace.ts`, `Usage.ts`, `SessionJournal.ts` beyond `apply`. The summary lifecycle (`SessionSummary`, `SessionTurnSummary`) has no state field and was only catalogued from the records. Other packages (`agent`, `harnesses`, apps) are other reviewers' areas, except `Never.ts`, `Call.ts` and `Jobs.ts` which were read for comparison.

Race findings R1 to R9 come from reading the code, **not from running a concurrent test**; R1, R2, R3, R5 and R7 are windows that depend on PostgreSQL read-committed behaviour and on whether `unit.update` writes unchanged columns (it does: `without(entity, "id")` is the whole record). R5 (deadlock) is a hypothesis. On SQLite there is a single writer, which hides most of them. No test was run; `bun install` was not needed (the counting script and `bun scripts/CheckDocs.ts` run without `node_modules`; `docs:check` reported "38 files, no problem" before and after this file).

Counting script: a Bun script kept outside the repository (scratchpad `count.ts`) with regexes over `export type X = {` blocks and `z.object` schemas, `switch (` bodies up to the closing brace at the same indent, and `rg` for comparisons; output logged to `/tmp/ah/rev-sessions-count.log`. Regexes can miss fields declared with intersections or `Pick`, and count some comments; the totals are reliable to within a few units, the per-file lists are exact. No command went stale.
