# Agent sessions: a guide for someone new to the repo

A map of how a conversation is kept: the session and its turns, background jobs, sub-agent sessions and their approvals, the
storage ports under all of it, the trace, summaries and memory. It points at the detailed docs rather than repeating them:
[JOBS_AND_SUBAGENT_SESSIONS.md](JOBS_AND_SUBAGENT_SESSIONS.md), [STORAGE.md](STORAGE.md),
[STORAGE_PORT_CONTRACT.md](specs/STORAGE_PORT_CONTRACT.md), [COMPACTION.md](COMPACTION.md), [MEMORY.md](MEMORY.md),
[SELF_EDITING_AND_TRACES.md](specs/SELF_EDITING_AND_TRACES.md). Every claim below was read in those docs or in the code linked at
the end.

## TLDR

1. A **session** (`packages/sessions`) is one conversation: it has an owner, a tenant, a type, and an ordered set of **turns** on **timelines** (branches).
2. A **turn** is written before the loop runs and is closed once; the **journal** commits the loop events in batches (one transaction per batch, flushed at least every 200 ms and at every risky point), so a dead process leaves rows that say how far it got.
3. A tool can run as a background **job**, and a subagent runs as a **child session**; a child's approvals travel up to the origin (root) session as stored asks.
4. `sessions` talks to storage only through ports (`ISessionUnitOfWork` plus 19 repositories); `storage` implements them with MikroORM over libSQL (default), SQLite or PostgreSQL, one driver package each.
5. Access is a port (`IAccessPolicy`, owner-only by default); the trace is a JSONL event log outside the database; summaries and memory facts are projections that are never the source of truth.

## 1. A session

`Session` is in [records/Session.ts](../packages/sessions/src/records/Session.ts). `state` is one of `active`, `suspended`
and `closed`. What the code does with them:

- `suspend` (in `TurnClose.ts`) moves the session to `suspended` when a turn waits for a person; resolving, expiring or
  canceling that wait puts it back to `active`.
- A person closes or reopens a session with `updateSession`; only `active` and `closed` are settable, and a suspended session
  must end its wait first.
- Running, branching and switching branch require `active`.

```mermaid
stateDiagram-v2
    [*] --> active: createSession
    active --> suspended: a turn suspends on a person (`suspend` in `TurnClose.ts`)
    suspended --> active: answer resolved, wait expired, or waiting turn canceled
    active --> closed: updateSession(state closed)
    closed --> active: updateSession(state active)
```

Other facts worth knowing:

- Every session has a root **timeline** made with it; `session.activeTimelineId` points at the current branch. A regenerate or edit (both `answerAgain`) makes a new timeline that copies *membership* of the turns before the target, never the turns (`SessionTimelineTurn`); `BranchReason` is `root`, `regenerate` or `edit`. The cost of `startAnswerAgain` does not grow with the history: the target and its predecessor are point reads (`onTimelinePage`), the membership is copied by one `INSERT ... SELECT` (`copyMembership`), and `createTurn` takes the branch's head and spec (`branched`) instead of loading and checking every message of the timeline (about 18 storage operations at 10, 100 and 400 turns; it was `N + 27` statements). The client may name the new branch (`newTimelineId`; a taken id is `timeline_exists`) and the new turn (`externalRef`): the same `externalRef` again returns the first branch (`replayed`, nothing written, nothing run twice; another session's turn with it is `external_ref_taken`). The output adds `userMessage` and `sharedTurns`. Test: `tests/sessions/RegenerateBranch.test.ts`. **Branch from message** (`branchFromMessage(env, { caller, sessionId, messageId, timelineId?, title? })`) makes a new session owned by the caller, whose root timeline holds copies of the turns through the turn of an assistant message (only the final answer of a finished turn; refusals `message_not_found`, `not_an_assistant_message`, `not_a_final_answer`, `turn_not_terminal`, `nothing_to_fork`). The source is untouched; the new session is bound to the source's project and task folder (none when the source has none, or the caller may not view the project), has `forkedFromSessionId`/`forkedFromTurnId` and survives the source's deletion. The files the copied messages reference are copied as rows of the new session (a new id, the same blob) and the references rewritten, so the branch still reads them after the source is gone ([FILES.md](FILES.md)).
- **A session's own settings** (`sessions.settings.*`, `getSessionSettings` / `updateSessionSettings`, table `session_settings`) are a layer over its type's: the same sparse `SessionConfig`, append-only (a change is a new version, `expectedVersion` guards a stale write), without the type's `runtime`. A turn runs with the type's latest layer with the session's laid over it and records both versions (`type_settings_version`, `session_settings_version` in its snapshot). A key that makes the session more permissive than its type is refused unless the caller is an operator (docs/CONFIGURATION.md); a branch into a new session copies the layer, deleting the session deletes it.
- `parentSessionId / parentTurnId / parentCallId` are lineage (a sub-agent's session), indexed but **not** foreign keys.
- `idempotencyKey` makes one session per `(tenant, trigger, source, key)`; a retry returns the existing one (`createSession`, `alreadyMade`).
- `sessionId` (wire `session_id`) makes the new session take an id the client made, so a client can show the chat before the host answers: a repeat returns the existing session (`created: false`), another caller's id is refused as `idempotency_key_taken`, an id that is not 8 to 64 letters, digits, `-` or `_` is `invalid_input`.
- Deleting a session (`deleteSession`) deletes the sessions it started (its sub-agents', at any depth) with it, and refuses while it, or any of them, is `suspended` or has a turn in flight; a fork of it keeps its own copy and only loses the pointer back. Its memory facts go too (see section 8).

## 2. A turn

`SessionTurn` is in [records/Turn.ts](../packages/sessions/src/records/Turn.ts). "A turn is written once at `running` and
closed once from the run's return value; its messages are only ever appended." The flow in `TurnStart.ts`, `TurnExecute.ts` and `TurnClose.ts` (`TurnRunner.ts` is the shim):
start (ensure, check history, write the turn as `pending` or already-claimed `running`), then execute (claim, prepare context,
build agent, run loop, close). The turn row and its timeline slot are **committed before the loop starts**, so `inFlight`
guards the session.

**Open calls in history.** `hydrateTurns` (`packages/sessions/src/Hydrate.ts`) closes, per ended turn and when the history is read, every tool call that has no result with an error result saying `the turn's process stopped before this call finished` (`TURN_ENDED_OPEN_CALL_REASON`, also the text `closeOpenCalls` writes). So the next turn after a failed or canceled turn that stopped mid-batch is never refused with `context_has_open_calls`. The repair is virtual: nothing is rewritten in storage.

```mermaid
stateDiagram-v2
    [*] --> pending: createTurn, claimFor null
    [*] --> running: createTurn, claimed inline
    pending --> running: claim or claimNext, one atomic update
    pending --> canceled: cancelPending
    running --> awaiting_approval: journal sees tool.approval_requested
    awaiting_approval --> running: every held ask decided
    running --> awaiting_input: loop suspends (suspend writes suspension)
    awaiting_input --> pending: resolve stores resolutions
    awaiting_input --> canceled: cancelWaiting
    running --> final_answer: close
    running --> exhausted: close
    running --> failed: close or stale sweep
    running --> canceled: close or cancel
    running --> timed_out: close or timeOutTurn
    final_answer --> [*]
    exhausted --> [*]
    failed --> [*]
    canceled --> [*]
    timed_out --> [*]
```

Notes, each from code:

- `awaiting_tool` exists in the enum and is treated as "waiting" by cancel/resolve/feed and by the "waiting" report, but I found no writer for it.
- **The state is never assigned by hand.** Three pure tables decide what may happen (`records/Turn.ts`, `Session.ts`, `Request.ts`): `turnStep(state, event)` over the events `claim`, `hold_approval`, `release_approval`, `suspend`, `resolve`, `end`, `cancel_pending`, `cancel_waiting`; `sessionStep(state, move)` over `suspend`, `resume`, `close`, `reopen`; `requestStep(state, event)` over `apply`, `coalesce`, `expire`, `drop`, `withdraw` (a request leaves `queued` once). A service names the event and the repository writes it as **one conditional `UPDATE ... WHERE state IN (sources of the event)`** (`turns.move`, `sessions.move`, `requests.move`; the sources are read off the table by `turnSources`, `sessionSources`, `requestSources`, so the rule and the SQL cannot drift); the writer that lost the race gets `false`, never overwrites. A plain `save` of a turn, session or request writes everything **except** the columns another writer owns (`state`; for a turn also `cancelRequestedAt` and `cancelReason`), and the heartbeat writes the liveness column only (`turns.touch`, held states only). The sweep (`recoverStaleTurns`) decides each turn by its own conditional update that also says "its last sign of life is still the one I read as stale" (the `FOR UPDATE SKIP LOCKED` of `stale()` does not outlive the first commit of the loop).
- **One home for the classes of a state** (`TurnStateClass`, a `Record<SessionTurnState, TurnStateClass>`: adding a state does not compile until it is classified): `TERMINAL_TURN_STATES`, `OPEN_TURN_STATES`, `HELD_TURN_STATES` (`running`, `awaiting_approval`: a process beats), `SUSPENDED_TURN_STATES` (`awaiting_input`, `awaiting_tool`: resolve and cancel apply), `WAITING_TURN_STATES` (those two and `awaiting_approval`: the waiting report), `CANCELLABLE_TURN_STATES`, with the reason of each in `TURN_STATE_WHY`. A turn "taken up again after it waited" is `sessionTurnResuming(turn)`; a steer "taken by the running turn" is `requestTakenBy` / `requestTakenOptions`.
- `awaiting_approval` is **held**, not suspended: the process is still alive, waiting on a person (`sessionTurnStateHeld`); the journal flips it in the same transaction as the event.
- `awaiting_input` is a real suspension: the full `suspension` is stored on the row, the session goes `suspended`, and a resumed run becomes a second trace span (`attempt` 2).
- **Turn actions: who did it.** `turn_actions` (append-only: `start`, `steer`, `cancel`, `answer`) records the actor of each action on a turn. The **host decides the actor** from the authenticated caller (`actorOfCaller`: a signed-in person is `person`, a service `agent`); no method takes it as a param, and `turns.get` does not show it. The service writes the row in the same unit as the change and before the write that emits the event, so `turn.started`, `turn.cancel_requested`, `turn.cancelled` and `turn.steered` carry `actor_id` and `actor_kind`. A system action (a sweep, a sub-agent's end: `by: "system"`) writes no row and its events carry null. The cancel cause detail also stores `actor_id`.

  | State | Event | Next | Recorded |
  |---|---|---|---|
  | `pending` | cancel | `canceled` | `cancel` action, `turn.cancelled` with the actor |
  | `awaiting_input`, `awaiting_tool` | cancel | `canceled` | same |
  | `running`, `awaiting_approval` | cancel | mark, then `canceled` at the worker | `turn.cancel_requested` now, `turn.cancelled` later with the same actor |
  | terminal | cancel | unchanged (`changed: false`) | nothing |

  A cancel on a turn that ended is a stale no-op, and a second cancel of a marked turn finds the `cancel` row and writes none.
- A cancel of a running turn is `markCancel` (a mark the turn's own process notices at its next check or heartbeat poll); a pending or waiting turn is closed directly.
- **Continue after a restart.** When the host starts with `previousWorker`, a `running` turn that worker held is closed `failed` and a new turn continues it (`trigger: restart_continuation`, `continuesTurnId` set; `packages/sessions/src/services/RestartContinuation.ts`). Its message says the last turn was cut short and that state-changing work must be checked before it is repeated. The CLI's own session id (`session_turns.runtime_session_id`, from the harness's runtime events) is carried in the trusted request metadata (`resume_session_id`, `resume_harness`) and passed to the harness as `resume`; Claude Code runs with session persistence, Codex uses `thread/resume`. If the CLI no longer has the session file, `resume` is dropped and the harness starts from our own history. Never continued: a turn with a stop requested, one waiting for approval, a sub-agent's or a closed session's. At most 3 in a chain, each started within 5 minutes of the next. The start sweep also continues a turn whose worker was on this host (`<host>-<pid>`) and whose process is gone, so a plain quit or kill followed by a start continues too; a turn quiet for over 1 hour (`CONTINUE_MAX_AGE_SECONDS`), one from another host, one claimed by a live process (a reused pid counts as live) and the periodic idle sweep never continue. A second engine on the same store cannot continue it twice: the turn is closed once and the continuation has the idempotency key `restart-continue:<turn id>`.
- A stale `running` turn (no beat for `idleForSeconds`, default 300) is closed `failed` with cause `WorkerLost` (or `TurnLost` for a coding turn) by `recoverStaleTurns`, which also marks lost jobs and expires approvals.
- When a turn fails or is canceled in its own process (`abandon` in `services/TurnAbandon.ts`), the tool calls it left open are closed in the same unit as the end of the turn: `closeOpenCalls` (`services/TurnCalls.ts`) marks each open call row `failed`, appends one tool message with an error result for every open tool-use id (the text is the cause message, or the cancel text), and a step record. A turn with no open call gets no extra message. A turn that failed with a lease timeout (`LeaseTimeoutError`) ends with the retryable runtime cause `database_busy`; `connection_lost` is only for a connection that went away. The stale sweep and a cancel use the same function. A later turn so sees a history with no unanswered tool use.
- A turn never "re-opens": a job result that arrives later makes a **new** turn (section 3).
- A turn row carries its spend (tokens, `costUsd` as a decimal string, every priced ledger row of the turn, null while one of its own calls is unpriced (docs/PRICING.md, "A turn's total"); a message is priced only by its model's offering pricing, so a budget by cost needs priced offerings: docs/PRICING.md), cause columns for non-completed ends, and a `snapshot` of what it ran with (graph, settings, definition).

## 3. Jobs

A tool declared `background: true` returns a handle at once; the job runs **in the process that started it**
([JOBS_AND_SUBAGENT_SESSIONS.md](JOBS_AND_SUBAGENT_SESSIONS.md) section 1). `SessionJobHost` (in
[SessionJobs.ts](../packages/sessions/src/services/SessionJobs.ts)) writes a `running` row and commits it before returning;
`AiJobState` is `running | succeeded | failed | canceled | lost`.

```mermaid
stateDiagram-v2
    [*] --> running: start (row committed first)
    running --> succeeded: work returned
    running --> failed: work threw
    running --> canceled: cancel by id, or time limit
    running --> lost: worker gone (recoverLostJobs)
    succeeded --> delivered: claimDelivery wins once
    failed --> delivered: claimDelivery wins once
    canceled --> delivered: claimDelivery wins once
    lost --> delivered: claimDelivery wins once
    delivered --> [*]
    note right of delivered
        delivery is steered, continuation,
        new_turn or none
    end note
```

`delivered` is not a state value: it is derived by one function, `sessionJobDeliveryState(job, now)` (`undelivered`, `claimed`, `delivered`), over `deliveredAt`, `delivery` and a **lease**. `claimDelivery` is one conditional update, so two deliverers get one winner; the claim lives `DELIVERY_LEASE_SECONDS` (300), and a claim that was never followed by a recorded delivery (the deliverer died between the claim and the record) is `undelivered` again once the lease lapsed: `undelivered({ at })` lists it and the `recoverLostJobs` sweep delivers it (the delivery and its record are one transaction, and the idempotency key makes a repeat harmless). `deliverJob` then chooses:

| origin turn | delivery | how |
|---|---|---|
| not terminal | `steered` | `steerMessage` with `inject`, applied before the next model call |
| terminal and last on its timeline | `continuation` | `sendMessage`; the new turn gets `continuesTurnId` = origin |
| terminal and later turns exist (or the steer arrived too late) | `new_turn` | `sendMessage`, no link |
| session gone or not open | `none` | recorded, never thrown into the job |

The idempotency key is `job:<id>`. Cancelling the turn does **not** cancel its jobs. Every job starts with unlimited time by default (`DEFAULT_JOB_SECONDS` is `null`; an explicit positive `timeoutSeconds` cancels the job when it expires). A sub-agent job has no job deadline: see [the sub-agent time limit](JOBS_AND_SUBAGENT_SESSIONS.md#sub-agent-time-limit). No job survives a process restart: it is marked `lost` and delivered as such.

A catalog assignment is such a background tool: a call returns the job handle and the child session id at once, the chat is not blocked, and the result is delivered by the table above. The number running per chat is capped by `limits.maxRunningSubagents` (defaults to the live tree limit, normally 128, unless the process overrides it); an over-cap call waits as a `pending` child turn, the host Turns loop never claims a subagent launch turn (its metadata holds `assigned_by_call`, with legacy alias `delegated_by_call`): the runner that made the child runs it itself, and only a call past 20 waiting fails with `delegate_cap_reached` and tells the lead to queue the issue. One task tree (the root session and all below it) holds at most 128 live sub-agents: the call after that fails at once with `delegate_tree_full` and makes no child (docs/AGENTS.md, docs/JOBS_AND_SUBAGENT_SESSIONS.md).

In a project chat the subagent tool takes an optional `task_folder` (a name). With it the host makes the workspace first, through the same create path as `projects.workspaces.create` (keyed lock, rollback, the `task_folder.created` event). It writes a lineage row (origin `orchestrator`, parent the lead session) and binds the child session to the folder. Without it the child inherits the lead's folder. If the create fails, the call is a tool failure with the create error's code, and no child session, issue start or job exists. A chat with no project, or a host with no `SessionEnv.taskFolders` seam, refuses the argument too. The tool description text is unchanged: only the input schema has the argument. The call passes no setup commands, so none run on this unattended path.

## 4. Sub-agent sessions and approval escalation

The subagent list reads only the first user message of each launch turn for its task preview. When events arrive during a list refresh, the app shares that request and rechecks once after it completes. Approval decisions use their own requests.

A subagent run through a session host is a real child session (`sessionType: "subagent"`, owner = the lead's caller) linked by
`parentSessionId / parentTurnId / parentCallId`. `SessionAssignmentRunner`
([SessionSubAgents.ts](../packages/sessions/src/services/SessionSubAgents.ts)) creates it, starts and executes its turn, and
cancels the child's turn if the lead is stopped. Reading a child requires the right to view its parent (`mayView` in `Support.ts`
walks up the parent chain, but only for sessions of type `subagent`).

`listSubAgents` (the host's `listSubAgentSessions`, protocol `sessions.children`) lists the children with how their work stands, so a graph of them needs no call per child: each item is the session plus `turn_state` (the latest turn on its active timeline; null before it has one), `started_at` and `ended_at` (that turn's), `turn_count`, `total_tokens` and `cost_usd` (the whole session's; `cost_usd` is null when no turn was priced), `child_count` (sessions it started itself, so a client knows whether to expand it) and `pending_approvals` (asks it holds that wait for a person). `listSubAgentSessions` still returns plain sessions.

The Subagents pane calls `sessions.subagents` through the host method `listSubagentSessions`. For REST, call `GET /api/v1/harness/subagents` with exactly one of `session_id` or `project_id`. Each `SubagentSession` includes `task` (the first line of the assignment) and `parent_title` (the title of the originating chat). The legacy `sessions.delegates` method and `GET /api/v1/harness/delegates` route return the same rows. `sessions.list` takes `top_level=true` for only the sessions with no parent, so a chat list leaves the subagents out. `no_project=true` keeps only the sessions bound to no project (refused with `project_id`), so the Chats scope of the sidebar is one request: `{ no_project: true, top_level: true }`.

### Agent states and the seen marker

Each subagent of `sessions.subagents` also carries `agent_state`, `agent_state_cause` and `viewed_at`, from one pure function, `delegateState` (`packages/protocol/src/DelegateState.ts`, used by the server and the app alike):

| `agent_state` | When |
|---|---|
| `working` | newest turn `pending`, `running` or `awaiting_tool` |
| `blocked` | turn `awaiting_approval` or `awaiting_input`, or the session holds a pending approval (it wins over `working`) |
| `done` | turn `final_answer`, ended after the caller last viewed the session (or never viewed) |
| `idle` | turn `final_answer`, viewed at or after it ended |
| `unknown` | no turn; or `failed`, `exhausted`, `timed_out`, `canceled`; or a `running` or `awaiting_tool` turn with no event for more than `STALE_LIMIT_SECONDS` (600) |

`agent_state_cause` says why a state is `unknown` (`no_turn`, `failed`, `exhausted`, `timed_out`, `canceled`, `stale`) and is null otherwise: a failed or canceled subagent is never shown as idle. "Viewed" is the table `session_views` (`tenant`, `session_id`, `viewer_id`, `viewed_at`; docs/STORAGE.md): `markSeen` (protocol `sessions.mark_seen`) stamps it with the server's clock for the caller and needs the right to view the session, so `done` turns `idle` for that person only. The viewer rows of every listed delegate are read in one query, so the listing stays a fixed number of queries.

#### Activity

`sessions.activity` says which sessions have work going on now (`readSessionActivity`, values `SessionActivity`). It returns only sessions that have activity and that the caller may view: `{ session_id, project_id, activity }`. There is no quiet-time rule: a turn that runs for hours is still `turn`.

| `activity` | When |
|---|---|
| `turn` | the latest turn of the active timeline is `pending`, `running` or `awaiting_tool` and the agent is still working |
| `background` | the turn is finishing, or only jobs, processes or descendant sessions are active |

The turn journal records background activity on entry to `exit_guard` or `afterwards`, or when the agent emits `turn.ended`. Returning to `generate` restores active work. The snapshot change and `turn.activity_changed` commit together. Once the turn closes, only remaining background work keeps the spinner visible.

A turn that awaits approval or input is not `turn`. `project_id` is the session's own binding, else that of its nearest bound ancestor, else null. A process is one of the process or candidate tools (`process.started`, `process.exited`); it dies with the host. A command detached from a shell is not recorded.

#### Attention tiers

The session list can display a status label per session from the pure function `attentionTier` (`packages/protocol/src/AttentionTier.ts`). The host serves it as `sessions.attention`. The sidebar displays these tiers independently of session order.

| `tier` | When |
|---|---|
| `needs_input` | a pending approval, or turn `awaiting_approval` or `awaiting_input` |
| `recently_done` | turn `final_answer`, not viewed since it ended, and it ended less than 30 minutes ago |
| `working` | turn `pending`, `running` or `awaiting_tool` |
| `stale` | a `running` or `awaiting_tool` turn with no activity for `STALE_LIMIT_SECONDS` (600); or a restored row quiet for `ATTENTION_DECAY_SECONDS` (1800) |
| `idle` | everything else: no turn, a seen or old final answer, `failed`, `exhausted`, `timed_out`, `canceled` |

A row is `restored` when the host read it from storage after a start and no live event has confirmed it yet. A restored row decays to `stale` once it has been quiet for 30 minutes (exactly 30:00 is stale, 29:59 is not). This also holds for a restored row that waits for input: the host cannot know the wait is still open. The first live event for the session clears `restored`.

Each row has a stamp (`stamped_at`). `stampNext` keeps the old stamp when the tier is the same and the stamp is younger than 10 seconds (`ATTENTION_STAMP_MIN_SECONDS`). A changed tier is always stamped.

Who answers a child's approval, in order:

1. The **nearest explicit approver** (a live function the host gave a run) is lent down to subagents and grandchildren. No stored ask is made.
2. If none, the child's turn is given an **`EscalatingApprover`**: each ask is stored as a `SessionApprovalAsk` at the **root** session and the child's turn waits for it.
3. A person calls `listPendingApprovals(session)` and `answerApproval(session, askId, ...)` at the root or any session on the path.

```mermaid
stateDiagram-v2
    [*] --> pending: EscalatingApprover.respond writes ask, commits in its own unit
    pending --> answered: answerApproval, conditional close wins
    pending --> expired: past expiresAt (waiter poll or expireApprovals sweep)
    pending --> canceled: child turn ended or lead stopped (cancelApprovalsOf, sweep)
    answered --> [*]
    expired --> [*]
    canceled --> [*]
    note right of pending
        stored at the root session
        path is root first, ending at the raising child
        any session on the path may list and answer
    end note
```

The sequence across sessions:

```mermaid
sequenceDiagram
    participant Child as Child turn (sub-agent session)
    participant Store as session_approval_asks
    participant Person as Person at origin or ancestor
    Child->>Store: add ask pending, commit (own unit)
    Note over Child: waits: in-process push by record id, or polls every cancelPollSeconds
    Person->>Store: listPendingApprovals(root)
    Store-->>Person: asks whose path includes root
    Person->>Store: answerApproval(root, askId, approved)
    Note over Store: one conditional close, a racing second answerer gets not_pending
    Store-->>Person: committed
    Person-->>Child: waiter woken (same process) or found on next poll
    Note over Child: a refusal or an expired ask ends the child turn canceled and the lead's assignment call fails denied
```

Details verified in `SessionApprovals.ts`:

- The record's own `id` keys the in-process waiter, because agent ask ids repeat across sessions. `answerApproval` takes an optional `raisedSessionId` and throws `ambiguous_ask` if two pending asks match.
- `answerApproval` needs `run` on the session you name (not on the child), and it commits **before** waking the waiter, because the waiting run also reads the store.
- Expired asks raise `AiAskUnanswered` so the run treats an unanswered approval as rejected (the model proceeds in a different way) and an unanswered question as expired (the model proceeds with its own recommendation); canceled asks give a refusal ("the run that asked ended first"). The default timeout is the child agent's approvals timeout (90 s per the doc; null waits until the turn ends).
- `chainOf` follows parent links up to `MAX_DEPTH` 64.

## 5. Main records

Tables are named in [EntitiesCore.ts](../packages/storage/src/orm/mikro/EntitiesCore.ts),
[EntitiesRecords.ts](../packages/storage/src/orm/mikro/EntitiesRecords.ts),
[EntitiesAsks.ts](../packages/storage/src/orm/mikro/EntitiesAsks.ts) and
[EntitiesMemory.ts](../packages/storage/src/orm/mikro/EntitiesMemory.ts). Dotted lines are "lineage, no foreign key" in the schema.

```mermaid
erDiagram
    SESSION_TYPES ||--o{ SESSIONS : "session_type"
    SESSIONS ||--o{ SESSION_TIMELINES : has
    SESSIONS ||--o{ SESSION_TURNS : has
    SESSION_TIMELINES ||--o{ SESSION_TIMELINE_TURNS : orders
    SESSION_TURNS ||--o{ SESSION_TIMELINE_TURNS : "member of"
    SESSION_TURNS ||--o{ SESSION_MESSAGES : appends
    SESSION_TURNS ||--o{ SESSION_TOOL_CALLS : "calls"
    SESSION_TURNS ||--o{ SESSION_TURN_TRACES : "span manifest"
    SESSION_TURNS ||--o{ SESSION_TURN_SUMMARIES : "per timeline"
    SESSIONS ||--o{ SESSION_SUMMARIES : "rollup per timeline"
    SESSIONS ||--o{ SESSION_MEMORIES : learned
    SESSION_TURNS ||--o{ SESSION_MEMORIES : "source_turn_id"
    SESSIONS ||--o{ SESSION_REQUESTS : queue
    SESSIONS ||--o{ SESSION_JOBS : "session_id"
    SESSIONS ||--o{ SESSION_APPROVAL_ASKS : "root and raised"
    SESSIONS }o..o| SESSIONS : "parent_session_id lineage"

    SESSIONS {
        text id PK
        text tenant
        text owner_id
        text team_ref
        text agent_ref "legacy: the effective agent is the active session_agents row, else this"
        text state
        text active_timeline_id
        text parent_session_id
    }
    SESSION_TURNS {
        text id PK
        text session_id FK
        text state
        text continues_turn_id
        text trigger
        text job_id
        text claimed_by
        text cost_usd
    }
    SESSION_JOBS {
        text id PK
        text turn_id
        text call_id
        text state
        text delivery
        text child_session_id
    }
    SESSION_APPROVAL_ASKS {
        text id PK
        text ask_id
        text root_session_id FK
        text raised_session_id FK
        json path
        text state
    }
```

Notes: `session_jobs.turn_id` and `child_session_id` are plain text (no FK); `session_approval_asks.raised_turn_id` is plain text
too. A message is keyed `(turn_id, id)` and a tool call `(turn_id, call_id)`; a repair is a self reference
`(turn_id, repair_of)`. `session_tool_calls` is the one table that mutates (it holds the loop's `AiToolCall` while in flight).
The whole schema is 25 tables per [STORAGE.md](STORAGE.md).

### Commands in a message

(`$skill` mentions are expanded in the same step: [COMMANDS.md](COMMANDS.md), "Skill mentions".)

`sendMessage` and `steerMessage` take `expandCommands` (the wire's `expand_commands`, default false). With it a message that starts with `/name` is looked up by the host's resolver (`SessionEnv.commands`, the `ICommandGate` port of `packages/sessions/src/Commands.ts`) before the message is stored: a prompt command is stored as the typed line (`command_line`, never sent to the model) and its expansion (`command`, what the model reads; the `user_prompt_submit` gate sees the expansion), an unknown name leaves the message as typed, and a command that is off, forbidden, wrongly called, in need of confirmation or not a prompt refuses the send with a `command_*` code. The expansion is recorded with `user_prompt_expansion` (`kind: command`). `commands.run` for a prompt command sends through the same path (`SendMessageInput.expansion` and `commandLine`). docs/COMMANDS.md.

### Editing a queued message

A request that waits can be changed before it runs (`services/SessionQueueEdit.ts`; the methods are `turns.queue.promote`, `turns.queue.move` and `turns.queue.edit.begin|commit|cancel`):

- **Steering a running harness.** The built-in loop applies messages at graph boundaries. Codex sends corrections through `turn/steer` with the active thread and expected turn ID. Antigravity and Grok use ACP. A user correction requests cancellation of the current prompt, waits for it to stop and continues in the same session. Background updates wait for the prompt to finish. Both inject and redirect use the adapter's continuation mechanism. Claude Code and other single-prompt adapters queue messages for the next turn or refuse a steer when requested. Undelivered messages follow the same queue policy at turn end.
- **Promote** makes a queued `message` a `steer` (`inject`) of the turn in flight, in one step. The row is reused: `kind` and `disposition` change and `options.promoted_at` says so; its id, author, text, idempotency key and place stay, and nothing is deleted or created, so a retry finds the same request already promoted. If the turn ends before taking it, the drain makes it the next turn's message again. Refused: `request_not_queued`, `queue_locked` (it is being edited), `nothing_to_steer` (no turn runs: it is simply the next turn), `not_steerable` (`takesSteers`).
- **The edit lease** (`session_queue_leases`, one per session). `edit.begin` takes it on a queued message, or renews it for the holder that shows its lease id (`queue_locked` for anyone else, `queue_lease_expired` or `queue_lease_lost` for a renewal that came too late). While a lease is live the **drain is held**: no turn starts from the queue, so the message cannot become a turn under the editor, and a session that went idle waits; the release (commit, cancel, or the sweep after expiry) drains it. A lease lasts `queue.editLeaseSeconds` (120) by the clock seam; an expired lease holds nothing, is removed by whoever meets it (the drain, a begin, the recovery sweep), and its commit is refused (`queue_lease_expired`: nothing changes, the text is the caller's to keep).
- **Commit** replaces the text in place (id, place and key kept; `options.edited_at`; a retry with the same lease finds it done), checks it as a send does (not empty; the `user_prompt_submit` gate), and releases the lease. Only a queued `message` is edited (`not_editable` for a steer); its files are not changed. **Cancel** releases (idempotent). A message being edited is not withdrawn (`queue_locked`).
- **Move** (`moveQueued`) puts one queued `message` before another queued message, or last. The queued messages keep their `seq` values and trade places (the unique `seq` of a session holds, through temporary negative values in one unit; no schema change), so the drain (one message per turn; `queue.coalesce: true` merges consecutive messages of one author) follows the new order. Steers keep their place. Refused: `queue_locked` (an edit lease is live), `request_not_queued` (the message or the target left the queue). Moving is for the request's author, or whoever may administer the session. It publishes `turn_queue.changed` with `change: moved`.
- **Host-authored updates.** Assignment results, assignment questions and generic background results carry a typed server-owned `options.trusted_origin` (`assignment_result`, `assignment_question` or `background_result`, with outcome, job, session and tool) that the API exposes as `QueueItem.origin`; the storage option is stripped from `options`. Clients cannot set it: `turns.start` and `turns.steer` refuse the reserved metadata keys (`trusted_origin`, `trigger`, `job_id`, `origin_turn_id`, `origin_call_id`, `continues_turn_id`) and any `origin` field with `invalid_input`, and a user's XML text has no origin. These requests are independent of delivery mode (steer, next turn, continuation) and keep their idempotency keys and ordering. Withdraw, promote, move, edit begin/commit/cancel and delivery resolution refuse them with `not_user_request`; moving a person's message keeps internal requests in their place; coalescing never merges them with a person's message. `depth` counts only person requests (not `origin` ones), so queue-full limits, `waitingOn.queueDepth` and the app badge exclude them; `turns.queue.list` still returns them in sequence order. The person queue-full refusal applies only when `origin` is null: a host update is admitted even while the person depth is at `queue.maxDepth`, while another person's message is still refused. The session list's `lastUserRequestAt` also excludes them. Tests: `tests/sessions/QueueOrigin.test.ts`, `tests/host/TurnOriginTrust.test.ts`, `tests/api/QueueOriginProjection.test.ts`.
- Who may: the request's author, or whoever may administer the session. Each change moves the session's `updatedAt` (so `sessions.watch` tells other clients to look again) and is announced to the host as `request.edit_started`, `request.edit_ended` (`committed`, `cancelled` or `expired`), `request.promoted` and `request.updated` (no `turnId` or `seq`: not part of a turn's trace). `turns.queue.list` shows each request's `position`, `edited_at`, `promoted_at` and its live `lease` (`holder`, `holder_is_me`, `expires_at`).

### Agent bindings

A session may run as an agent of the catalog (docs/AGENTS.md). The association is the table `session_agents` (record `SessionAgent`, port `uow.sessionAgents`), not a column of the session: at most one active `primary` row per session, the replaced rows kept as history. `loadRunSettings` and `sessionConfigOf` read the active row and lay the agent's settings between the type's and the session's (`effectiveSessionConfig(type, session, agentLayer)`); the turn passes the binding to the agent source (`AgentForOptions.binding`), whose overlay supplies the instructions, the skill and server selection, and the revision the turn records. `bindSessionAgent` refuses while a turn is in flight. A session with no row runs as before.

A session may also work in a project (docs/PROJECTS.md; plan: docs/specs/PROJECTS_AND_FORGES_PLAN.md). Four tables of their own, no foreign keys: `projects` (unique `(tenant, slug)`, `owner_id`, `kind`, `root_path`, `updated_at` as the compare-and-set token), `project_repos` (unique `(project_id, name)`, `detected` json), `session_projects` (one row per session, `workspace` nullable; `SessionRepository.delete` removes it) and `project_people` (not `project_members`; no `team_ref`). See docs/STORAGE.md.

**A session in a project.** A turn (`turns.start`, `turns.steer`) on a session bound to a workspace that is gone is refused with `task_folder_missing` and never falls back to the project root (docs/PROJECTS.md, "Missing folder"). `sessions.create` with `project` (and an optional `workspace`, a plain workspace name) stores the `session_projects` row in the same unit. `bash` and the file tools resolve their folder synchronously, so the host keeps the bindings it has read in memory (`packages/host/src/ProjectBinding.ts`, `ProjectBindings`): it reads the session's binding on every turn (the agent source), when the session is made and when `sessions.workspace.get` is asked, and a session with no binding has no entry. The hooks it gives the built-in tools row (`sessionFolder`, `sessionFolders`) read that map, so a bound session works in the project's folder (the root, or `<root>/workspaces/<workspace>`, made on the first tool call like any working folder) instead of `<workspaces base>/<session id>`, can reach each repo of the project by absolute path (access `ask`: a write there asks first; the project has no access setting yet) and still refuses a path that climbs out of those folders. `sessions.workspace.get` returns the bound folder, and a CLI harness runs with it as its `cwd`. The model is told in two places: the stable system piece `workspace` names the project folder, and the one turn note, `<note name="system_reminder">`, carries the facts of the session as YAML.

**The system reminder.** The host composes it from an ordered list of sources (`packages/host/src/Notes.ts`, `NOTE_SOURCES`), each giving top-level keys: `session_id`, `time` and `running_subagents` (always); `folders` and `folders_rule`; `project` and `repos`; `environment`; `git_snapshot` and the git facts of `repos`; `user`; `meter`. A repo told by both the project and git is one entry, matched by path. The first message tells every key. A later message tells `time`, `running_subagents`, `meter` (when enabled) and each other key whose value changed, whole (`aiMessageWithTurnNotes`, `packages/agent/src/TurnNote.ts`). A key covered by a compaction or summary is told again. `notes.enabled` (docs/CONFIGURATION.md) gates `environment`, `git`, `user` and `meter`. The git facts are a snapshot, rebuilt when a repo's branch or HEAD changes, never for a file edit: status is at most 20 lines without secret-named paths, commits at most 5 with subjects cut at 100 characters. Each source has a 2 s timeout; one that fails is left out and reported as `note_skipped`. Every value and the final text pass the secrets redactor. A CLI harness replaying history gets one reminder with the latest value of every key.

A client hides every leading note, not only the first: `aiIsNotePart` (`packages/core/src/Messages.ts`) and the app's `textOf` treat the whole leading run of `<note name="...">...</note>` text parts as notes (a message of only such texts keeps its last as the person's words), so `aiMessageText` leaves them out of titles, summaries and recall. `AiAgentDefaults.note` (and `Request.note`) takes one note or a list; the host passes the one reminder.

**Reference folders.** The layer 4 setting `references.paths` (absolute paths) gives a session read-only reach, for the file tools and the `bash` `workdir`, to folders outside its project; a child session gets them copied into its own layer when it is made. They are in addition to the global "Folders you add" list (docs/PROJECTS.md "Binding to sessions"). `sessions.create` with a `project` and no `agent` binds the shipped `orchestrator`.

**History of settings.** A session's own settings and its type's settings are versioned and can be restored: `sessions.settings.versions|diff|restore` and `session_types.settings.versions|diff|restore`. A restore appends a new version through the update path, so the widening guard, `session_graph_fixed`, the schema and a stale `expected_version` (`settings_version_conflict`) are checked again (docs/CONFIGURATION.md, docs/PROTOCOL.md "Version history").

## 6. Storage layering

[PACKAGES.md](PACKAGES.md) gives the import rules: a package imports only packages to its left; `sessions` knows storage only
through its ports; drivers are leaves.

```mermaid
flowchart LR
    core["core<br/>messages, ids, model client"]
    agent["agent<br/>loop, tools, records"]
    sessions["sessions<br/>services, records, ports<br/>ISessionUnitOfWork + 19 repositories"]
    storage["storage<br/>IStorage, openStorage, capabilities<br/>orm/mikro: entities, repositories, Unit"]
    libsql["storage-mikro-libsql<br/>default, file mode"]
    sqlite["storage-mikro-sqlite"]
    pg["storage-mikro-postgres"]
    agent --> core
    sessions --> core
    sessions --> agent
    storage --> sessions
    storage --> agent
    storage --> core
    libsql --> storage
    sqlite --> storage
    pg --> storage
    storage -. "openStorage imports by name (PACKAGES), only when the URL's database is chosen" .-> libsql
    storage -.-> sqlite
    storage -.-> pg
```

Solid arrows read "imports". The dotted ones are a dynamic import by package name, so a deployment that never asks for
PostgreSQL never loads a PostgreSQL client. `storage` lists no database driver in its `package.json`.

What you get from `storage` (`packages/storage/src/Storage.ts`): `openStorage(url?)` returns an `IStorage` with `createSchema()`,
`unitOfWork()`, `capabilities` and `close()`. The default URL is `libsql:./data/agent.db`; `AGENT_HARNESS_STORAGE_URL` overrides it.
A libSQL **server** (`http(s):`, `ws(s):`) is refused: the `libsql` package is synchronous, fine for a file and wrong for a server.

| | rowLocks | skipLocked | concurrentUnits | multiProcess |
|---|---|---|---|---|
| libSQL file (default) | no | no | no | yes |
| SQLite | no | no | no | yes |
| PostgreSQL | yes | yes | yes | yes |

With `concurrentUnits: false` every caller **shares one unit** (one connection); with PostgreSQL `unitOfWork()` returns a unit
that leases a pool connection for each transaction. MikroORM is used plainly: no identity map, no change tracking, no `flush`;
reads are `em.find` copied to plain objects, writes are `insert` and `nativeUpdate`, and a race is decided by one conditional
`UPDATE ... WHERE` whose row count says who won (`MikroUnit.race` turns a busy error into 0).

The unit-of-work contract ([UnitOfWork.ts](../packages/sessions/src/repositories/UnitOfWork.ts)): the caller owns it; services
use repositories and **never commit** (the controller does); `await using` rolls back if the block ended without a commit; only
`generate` (through the journal) commits as it goes. [STORAGE_PORT_CONTRACT.md](specs/STORAGE_PORT_CONTRACT.md) lists what is still
unspecified (loser of a race, "does not commit" services holding row locks on PostgreSQL, option meaning per database).

## 7. A turn persisting through the unit of work

This is the file-database path (libSQL or SQLite), which is the default. Names are from `TurnExecute.ts`, `TurnClose.ts`, `SessionJournal.ts`,
`orm/mikro/Begin.ts` and `orm/mikro/Unit.ts`.

```mermaid
sequenceDiagram
    participant R as Turn runner
    participant J as SessionJournal
    participant U as MikroUnit (ISessionUnitOfWork)
    participant D as Begin hook on the connection
    participant DB as Database file
    participant T as TraceWriter and trace store

    R->>U: createTurn: turns.add, timelines.append, sessions.save
    U->>D: first statement runs manager.begin
    D->>DB: rewrites begin to begin immediate
    alt write lock taken by another connection
        D->>D: async sleep and retry until busyMs (5000)
        Note over D: never SQLite busy_timeout, which stays 0 and would block the thread
    end
    R->>U: commit (turn row is durable and guards the session)
    R->>U: turns.claim, a conditional update (loser gets false)
    R->>U: traces.add span, turns.save, commit
    loop each commit event of the loop
        R->>J: journal.commit(event), awaited by the loop
        J->>J: AsyncLock, buffer the event (JournalBatch.ts)
        opt flush point: 200 ms timer, 256 events, risky event, flush(), reading, record, heartbeat
            loop each buffered event, in seq order
                J->>U: events.applied(turnId, seq)? skip if seq <= session_turns.last_applied_seq or repeated in the batch
                J->>U: apply rows, pulse heartbeat, events.mark(turnId, seq): last_applied_seq = seq
            end
            J->>U: commit (one batch, one transaction)
            U->>DB: COMMIT
        end
        Note over J,U: on failure: rollback of the whole batch, journal refuses later calls with the same error
    end
    R-->>T: observe sink buffers JSONL lines, flushed off the loop path
    R->>U: close: stateOf, takenOver check, turns.save, sessions.save, afterTurnEnded
    R->>T: events.flush, finishTrace (best effort)
    R->>U: commit
```

Durability points:

- **Before the loop**: the turn row, its timeline slot, and the run's own span row are committed, so a process that dies still leaves a `running` turn that the stale sweep can close.
- **During the loop**: the journal does a **group commit**. `commit(event)` buffers the event; a flush writes every buffered event in one unit (applied check, apply, pulse, marker, then one commit), so a loop of about 230 events takes a handful of write-lease acquisitions instead of 230. A redelivered event, or a repeat inside one batch, is a no-op, and a failed flush rolls the whole batch back, so no half-written row exists. Flush points (`JournalBatch.ts`): 200 ms after the first buffered event (an unref'd timer), the 256th buffered event, at once for an event that asks a person or records the answer (`ask.requested`, `tool_approval.requested`, `permission.requested` and their decided kinds) and for `turn.suspended`, `tool.calls_requested` and `tool.started` (a pending or running call is committed before anything else reads it, for example a subagent on a second connection; their `commit()` resolves after the commit), and an explicit `journal.flush()` that `TurnExecute` and `failed` call before the turn is closed (`turn.ended` is an observe event, not a commit event). `reading`, `record`, `recordRuns`, `cost` and the heartbeat flush the buffer first, under the same lock. A batch that hits a lease timeout (`LeaseTimeoutError`: the database is busy) is not failed at once: the journal rolls the unit back, keeps the same events, waits (250 ms, doubling to 5 s; `JournalRetry.ts`) and writes them again (the applied check makes the retry safe), for at most 2 minutes (`JOURNAL_BUSY_WAIT_MS`) per batch. Each try writes the host-log line `journal_retry`. The wait ends at once when the turn is cancelled (the run signal) or abandoned. Only when the 2 minutes are spent does the journal fail with the lease timeout, and the turn closes with the cause `database_busy`. Any other error fails the journal at once. A tool call that gets a lease timeout does not end the turn: the tool executor (`packages/agent/src/tools/Execution.ts`) turns it into the retryable tool error `database_busy` (kind `timeout`), the model reads it and the turn goes on (`tests/agent/ToolLeaseTimeout.test.ts`). Retry timings: first wait 250 ms (`JOURNAL_BUSY_BACKOFF_MS`), doubling, capped at 5 s (`JOURNAL_BUSY_BACKOFF_CAP_MS`); each `journal_retry` line has `turnId`, `attempt`, `waitedMs`, `nextDelayMs`, `holder`. A flush that fails on the timer is kept and thrown by the next `commit`, `flush` or `reading`. A heartbeat note (`lastEventAt`) rides in a batch at most once a second, plus a separate timer-based beat.
- **Crash semantics**: events are durable after a flush point. Events buffered between flush points (at most 200 ms, or 255 events) can be lost on a hard crash; the turn then stays `running` with rows that say how far it got, and the stale sweep closes it as before. A clean stop, failure, cancel or abandon flushes first and loses nothing.
- **Closing**: `close` first checks the held state and the claim holder; if a sweeper closed the turn or another worker took it over, its word stands and this run does not overwrite it.
- **Trace is not a commit sink**: it cannot fail or slow a turn. A killed process loses at most the last `flushSeconds` of trace events.
- **On SQLite family files** `begin immediate` takes the write lock at the start, so a transaction that read first never finds a stale snapshot. A connection that got `SQLITE_BUSY` in libSQL is replaced (the `libsql` package leaves the failed statement in progress). `StorageOptions.immediate` (default true) and `busyMs` change this; both mean nothing to PostgreSQL.
- **On PostgreSQL** a unit holds a pool connection; `get(id, { lock: true })` is `SELECT ... FOR UPDATE`; claims use `SKIP LOCKED`; services documented as "does not commit" keep their locks until the caller commits (item 7 in the port contract).

## 8. The trace tree, summaries and memory

### Trace

Two different things:

- **The event log**: every event a turn emitted, as JSONL parts in an `ITraceStore` outside the database (`sessions/<sessionId>/<turnId>/<attempt>/...`). The database keeps only a manifest row per span (`session_turn_traces`). `getTurnTrace` / `streamTurnTrace` read it; with no store configured there is no trace.
- **The trace tree**: `buildSessionTrace(source, sessionId)` in `plugins/trace/src/Builder.ts` builds, on demand from stored rows and events, `{ nodes, sessions, problems }`. It is not itself stored.

```mermaid
flowchart TD
    S["session (root, or hangs from the call that started a sub-agent)"]
    T["turn (or hangs from the job whose end started it)"]
    MQ[model_request]
    MR[model_response]
    TC[tool_call]
    AP["approval or escalated_approval"]
    TR[tool_result]
    J[job]
    SU[summary]
    MRC[memory_recalled]
    MEX[memory_extracted]
    SP[separator]
    S --> T
    T --> MQ
    MQ --> MR
    MR --> TC
    TC --> AP
    TC --> TR
    TC --> J
    TC --> CS["child session (sub-agent)"]
    J --> T2["turn that delivered the result"]
    T --> SU
    T --> MRC
    T --> MEX
    T --> SP
```

The node kinds are in `TraceKind`; the parent rules for the first nine kinds are in the table in
[SELF_EDITING_AND_TRACES.md](specs/SELF_EDITING_AND_TRACES.md) section 6. The `summary`, `memory_recalled` and `memory_extracted`
kinds are also in `TraceKind`, and so is `separator` (under its turn: a model or reasoning change, a day gap, a branch; see Separators below) and `skill` (the session event `skill.loaded`: the skills the message loaded with their size, the typed ones nothing resolved, the tools they added; docs/COMMANDS.md, "Skill mentions"); [COMPACTION.md](COMPACTION.md) says the summary step sits "under its turn", and I drew the two
memory steps there as well without checking `Builder.ts` for their parent. A
child session's tree is nested by the `session` node hanging from the call that started it. `traceProblems` flags a missing
parent, a tool call with no result, more than one root, and counts higher than the events held (lost events). Ids that repeat
across turns are prefixed by the turn.

### Separators (what changed between two turns)

A turn that follows another on the same timeline can carry **separators** (one per change; a turn with several folders can carry several), decided once when it starts, from stored facts only (`packages/sessions/src/Separators.ts`):

| Separator | When | Carries |
|---|---|---|
| `settings_changed` | the turn's model (`turn.model`), harness (`turn.harness`) or reasoning effort (`generation.text.reasoning` of the settings snapshot) differs from the previous turn's that ran; one separator holds all of them | `model`, `harness` and `reasoning`, each `{ from, to }` or null |
| `day_gap` | the turn's message arrived (`request.queuedAt`) on another calendar day than the previous turn's | `fromDay`, `toDay`, `days` |
| `branched` | the first turn a session runs itself after `branchFromMessage` | the source `sessionId`, `timelineId` and `messageId` |
| `folder_added` | a git folder the session reaches now that the previous turn's record (`snapshot.workspace`) does not have | `path`, `branch` (null: detached head) |
| `branch_changed` | the same folder is on another branch than the previous turn's record | `path`, `from`, `to` (null: detached head) |
| `compacted` | a session summary (`summaries.session`; its thresholds are the options of `compaction.context`) was projected into `session_summaries` for the turn (automatic compaction or manual `/compact`) | `summaryId`, `revision`, `turnsCovered`, `trigger` (`tokens` or `manual`), `placement` (`before` or `after`) |

The two folder separators are decided from `snapshot.workspace` (`[{ path, branch }]`, written on every turn) against the host's workspace probe (`SessionEnv.workspaceProbe`, `IWorkspaceProbe`; the host releases the database connection before reading each checkout's `HEAD`). A change made while the app is idle is told at the next turn start. The first turn, a previous turn with no record, a probe that fails, a folder that went away and a folder with unreadable HEAD tell nothing. See docs/BRANCHES.md.

A **calendar day is a day of the local calendar**: the date, as `YYYY-MM-DD`, of the instant in the zone of the clock (`IClock.timeZone`, an IANA name; left out, the machine's own zone, so it is a person's midnight, DST changes included). The clock seam makes it injectable: `ManualClock(start, timeZone)` (default `UTC`, so a test does not depend on its machine) and the `clock-manual` plugin's `timeZone` option. `days` counts the midnights between the two days, so 23:30 and 00:30 local on consecutive days are one day apart ("next day") even a minute apart, and 21:00 and 16:00 local that straddle UTC midnight are the same day (no separator). Tests: `tests/sessions/Separators.test.ts` (Tokyo and New York, month and year ends, both DST changes). A separator is never a message: it is not in the context handed to a model and counts no tokens. It is stored on the turn's snapshot (`snapshot.separators`; a turn taken up again keeps them and tells nothing twice), told in the trace as the session event `turn.separator` (before `turn.prepared`), built as a `separator` trace node under its turn, and read back as `separators` on each turn of `getTranscript` and `getTurn` (`sessions.transcript`, `turns.get`). `branchFromMessage` writes the source on the last copied turn (`snapshot.branched_from`); a branch that has not run a turn of its own shows no branch separator yet. Regenerate and edit make timelines of the same session: those are versions, not separators.

### Summaries (compaction)

- Compaction changes **what the model is sent**, never the transcript: a `Summarize` node appends a summary message plus an `AiSummarized` record naming the messages it covers.
- `SessionSummary` rows (a rolling rollup per timeline, `revision` increasing) and `SessionTurnSummary` (one row per turn) are **projections**, "safe to regenerate, never the source of truth". The journal writes `SessionSummary` only for graph kinds that project `summary` (`chat`).
- Summaries are not copied by a branch from a message, and a branch shares only the earlier turns, so a summary made on another branch never reaches it.
- Read with `getSessionSummary` / `listSessionSummaries` (they need `view` access).

#### Operations by hand

`runSessionOperation` (`sessions.operations.run`; `packages/sessions/src/services/SessionOperationRuns.ts`) starts an operation as a person asked, trigger `manual`, and answers `{ run, result }`: the run it kept, with its attempts, and the typed result. Two operations can be started: `title.generate` and `summaries.session`; any other id is `operation_not_runnable` (it runs inside a turn) or `unknown_operation`. The commands `/rename` and `/compact` call it. The session's agent is built as for a turn, and the conversation is rebuilt as a context that carries the session's settings (the model and `operations` of the type's layer under the session's: `packages/sessions/src/services/SessionOperations.ts`), so the operation runs with the prompt, model and knobs the automatic path would give it.

- **`summaries.session`** (`/compact`) needs `run` access and an idle session (`session_busy` while a turn runs or waits). It summarises everything the model is shown (the node keeps the last `keepRecentTurns` turns; this keeps none, and the operation itself keeps the latest user message word for word beside the summary); `input.guidance` is the operation's `keep` rule (`Make sure to keep: ...`). The cut rules are the node's (an earlier summary is carried forward as the previous summary; a summary of nothing but summaries is not made: `nothing_to_run`). A model that fails is `operation_failed` and nothing changes. The summary message and its `AiSummarized` record are appended to the **last turn of the timeline** through the journal, and a run of `summaries.session` is kept for it (`decided_by: person`, no attempt, trigger `manual`, `supersedes_run_id` the last summary's run): the journal projects that run into a `SessionSummary` revision with `trigger: manual` (`summaries.list` shows it). The next turn's history is every stored message, as always, and the context built from it hides what the record covers and shows the summary where the first covered message was. The result carries `text`, `covers`, `address`, `usage`, `tokens_before`, `tokens_after` and `replaced_messages` (the rough count, `core/Tokens`, of the messages the model is shown; the system prompt and the tool definitions are not in it). The summary's own call is on the result (`usage`); the run has no attempt, so the ledger holds no row for it. A second call with no new turn is `nothing_to_run`; after a new turn it summarises again (revision 2, carrying revision 1 forward).
- **`title.generate`** with `input.title` is a person's own rename (`updateSession`, `admin`): a run with `decided_by: person` and no attempt that supersedes the run that set the title before and is the session's `title_run_id`. No model is called.
- **`title.generate`** with no title (`/rename` with no argument) runs the operation through `runOperation` over the first two turns of the active timeline, with the operation's settings and `operations.title.options.guidance` (and `input.guidance` after it), even when the aspect is switched off, and sets the result **even when a person named the session**: asking for it is the person's decision. It needs `admin` access. The run (trigger `manual`, one attempt per executor tried, `supersedes_run_id` the run that set the title before) is the session's `title_run_id`. When automatic naming is enabled, each new request can retry a missing or provisional title. The saved title and its run determine when retries stop. A failed attempt leaves the provisional title in place, and a manual title also stops retries. `nothing_to_run` before the first turn; a model that fails (`operation_failed`) leaves the old title. The title is stored through the host's screen like any derived text.

`listOperationRuns` and `getOperationRun` (`sessions.operations.list`, `sessions.operations.get`) read the run record with `view` access: newest first, narrowed by aspect, operation, status and turn, each run with its attempts, the usage and the cost they add up to (null while an attempt is unpriced). `operationCatalogue` (`operations.catalogue`) is the table itself, built by the host.

### The run record: what an operation leaves behind

One run of an operation is one `operation.completed`, `operation.failed` or `operation.skipped` event carrying the run and its attempts (a commit event: the journal keeps it). `SessionJournal` hands it to one persister (`packages/sessions/src/OperationRuns.ts`), in the transaction of the event:

- **The run and its attempts** are stored (`session_operation_runs`, `session_operation_attempts`): a run id seen before writes nothing, so an event delivered twice is a no-op. The journal says the tenant, the session row, the branch and the turn: a node does not know them.
- **Attempt features, calibration and retention.** An attempt keeps `features` (json, nullable: the redacted input kept for replay, bounded by `redactFeatures` at `FEATURES_MAX_CHARS` per string and `FEATURES_MAX_ITEMS` per list; for a decision the question kind, labels and a bounded redacted text, for rerank the query and candidate names; `answer` is the executor's answer) and `calibration` (the calibration id or version its confidence was read under). The status `stale_calibration` marks an attempt whose confidence came from an out-of-date calibration: it never decides. `features` lives `operationRetention` days (default 30; 0 stores none): `purgeOperationFeatures(uow, now, days)` (`sessions/OperationRuns.ts`) sets it to null on older attempts and keeps the rows. The sessions package has no periodic cleanup, so the host calls it at start-up or on a schedule.
- **Shadow queries** on `ISessionOperationRunRepository`: `agreement({operation, shadowModel?, since?})` (agree, disagree, abstain and the rate, over runs with a shadow attempt and an ok non-shadow attempt; the shadow's answer is `features.answer`, the decided one the run's `result`; values agree by a key-order-stable JSON comparison), `calibration({operation, model, bins = 10, since?})` (per bin: lower, upper, n, mean confidence, agreement rate; attempts with no confidence are left out) and `latencyAndCost({operation, model})` (p50, p95, summed `usage.cost`). The aggregation is pure (`core/operations/Calibration.ts`).
- **The projection** the run makes is written first, and the ids it made come back as the run's `refs` (`JournalProjection.ts` has the table): `title.generate` the session's `title` and `title_run_id`, `memory.extract` the `session_memories` rows and the turn's `extracted` mark in `session_turn_summaries`, `summaries.session` a `session_summaries` revision. A `summaries.turn` run projects nothing: its result is stored by `recordTurnSummary` (docs/MEMORY.md, "When the extraction runs"), which writes the summary and the memories. Turn summaries run only at compaction; the operation is on by default. The step records the graph appends (`AiTitled`, `AiFactsExtracted`, `AiSummarized` ...) stay in the transcript for the context and project into nothing. The run of every other operation (recall, resolve, decide, classify, the permission check, the catalogue pick) is the record: its `result` and `refs` are read through the run repository.
- **The usage ledger**: every attempt writes one `session_message_usage` row, whatever its endpoint and how it ended, with `purpose` the operation's id (`title.generate`); the turn's own calls keep `turn`, and the spend a harness reported only at the end is one `turn` row (`turn-rest`). There is no `unattributed` purpose and no ad-hoc one. A run outside a turn keys its rows by the run's id. `memory_embedding` (the embedder's call to the host's search model) is the one other purpose: embedding is infrastructure of the search index, not an operation (no aspect, no settings, no run). `usage.report` with `group_by: aspect` or `operation` groups the ledger's operation rows (a row's `turns` counts calls, one per attempt), and `turns.calls` lists the operations' attempts with the turn's own calls.
- **A person's action is a run too**: a rename (`updateSession`, or `sessions.operations.run` with a title), a manual compaction and an added or edited fact are runs with `decided_by: person`, status `ok`, no attempt (nothing is charged) and `supersedes_run_id` the run they replace, so the history of an aspect is one query.
- **Side calls the session starts itself** (`services/SessionSideCalls.ts`) are `runOperation`s on the agent's client: the title and facts a harness with no graph has made after its turn (trigger `afterwards`), the on-demand title, and the embedder's `memory.resolve` judge (trigger `background`, the tenant's run on `NO_SESSION`). The history a run reads is the session's recent runs of the same operation (`operationHistoryOf`), bounded by `runOperation`.


### Memory

Facts are rows (`session_memories`) of the session that learned them, carrying a copy of the session's scope (`tenant`,
`agentRef`, `sessionType`, `ownerId`, `teamRef`). `agentRef` is legacy: a new fact copies the session's effective ref (the bound agent's id, else `agentRef`), and facts already stored keep the ref they were written with (docs/AGENTS.md, "agentRef as a legacy label"). Pipeline per [MEMORY.md](MEMORY.md): extraction after a turn (journal, same unit
as the turn) -> a host-scheduled `drainMemoryEmbedding` (nothing in a turn calls an embedding model) -> resolution into clusters
-> recall before the next turn's first model call, plus the `memory` (op `search`) tool.

- Reach is decided **in the store query**: `session` (own session only), `owner` (same `ownerId`), `tenant` (any in the tenant); `tenant` is a `WHERE` term of every search and never comes from the query.
- `MemoryLookup.ts` is the session side of `memory` (op `search`): the session's tenant, its owner as the audience (never privileged), the model's scope only narrows what the agent's `memoryAccess` allows.
- `MemoryQuery.ts` defines the search; ranking is Reciprocal Rank Fusion (`RRF_K` 60) over a lexical and an optional semantic channel, done in code over a scan of at most 5000 newest facts (no vector index on any database).
- A fact's vector is a row of `session_vectors` (model and size recorded on it; one per fact, its statement's) and its tries are its `embedding_jobs` row.
- Deleting a session deletes its facts; facts of other sessions that these had superseded become active again (`deleteWithFacts`).

### Approval inbox and claims

[SessionApprovalClaims.ts](../packages/sessions/src/services/SessionApprovalClaims.ts). A pending ask is for the people who may run its origin session. `eligibleApprovers(env, ask)` derives them from `sessionAccess(env, caller, session, SessionAction.Run)` over the candidates (the session owner and, for a bound session, the project's owner and people), so the rule is the one `approvals.answer` already enforces and no second list exists.

A claim says "I am on it" to the other approvers. It is stored in the `approval_claims` table (one row per ask, `approval_id` the key, `claimed_by`, `claimed_at`, `expires_at`), is deleted when the ask settles, and a row past `expires_at` (five minutes) counts as no claim.

| State | Event | Next |
|---|---|---|
| unclaimed | claim by p | claimed by p, `approval.claimed` |
| claimed by p | claim by p | claimed by p, `expires_at` moves |
| claimed by p | claim by q before `expires_at` | refused, `approval_claimed` |
| claimed by p | release by p | unclaimed, `approval.released` |
| claimed by p | expiry | unclaimed |
| any | the ask settles | row deleted, `approval.settled` |

Claims are advisory (decision Q7): an answer by someone else still settles the ask, and the single-answer arbiter (`close()`) stays the only authority. The app shows a small "Claimed by <name>" label and keeps the answer buttons enabled (`features/approvals/Approvals.ts`, `claimState`: `unclaimed`, `claimed_by_me`, `claimed_by_other`).

Methods: `approvals.inbox` (the asks the caller may run, oldest first, with `claimed_by` and `claim_expires_at`; scope `approvals:read`), `approvals.claim` and `approvals.release` (scope `turns:run`). The four `approval.*` events invalidate the app's `approvals` queries; no poll.

## 9. Access control and tenancy

[Access.ts](../packages/sessions/src/Access.ts). The decision is a port, `IAccessPolicy` (`SessionEnv.access`), asked two ways that
must agree:

- **One session**: `canView`, `canRun`, `canAdmin` (and `canSearchMemory`, `canSearchHistory` and `canReadFull` for the caller: `SessionAction.SearchMemory`, `SessionAction.SearchHistory`, `SessionAction.ReadFull`; the shipped owner-only policy allows all three). Every operation loads a session with `loadSession(env, id, caller, { action })`. A caller who may not **view** gets `session_not_found` (existence is not leaked); one who may view but not run/admin gets `session_forbidden`.
- **Many sessions**: `visibility(caller)` returns data (`everything`, `ownerIds`, `labels`, `tenant`) that a listing puts **in its query**, so a page is never filtered after being read. `listAllSessions` uses it; `listSessions` lists only `ownerId = caller.id`.
- **By project role.** With `access.project_roles` on (docs/AUTH.md, "Session access by project role"; the action x role table is in docs/PROJECTS.md), a session bound to a project is also the project's: a viewer views it, an editor also runs it, the project owner administers it. `Visibility` has a fourth axis, `projects` (project id to the caller's role), which a listing puts in its query (`visibilityClause`) next to `ownerIds`, `labels` and `tenant`; `sessions.list`, `listAllSessions` and the search tools return the project's sessions for a member, so a page is still never filtered after being read. Every other door asks the same resolver, `sessionAccess`, and the host's `canViewSession`: a watch (`sessions.watch`), a stream and an event-log read are re-evaluated for each event against the caller's role now, so a person removed from the project stops receiving at once. The `session.deleted` tombstone carries `project_id` of a bound session (the session row is gone, so it names the project) and `owner_id`; it reaches the owner and the members of that project. Anyone who may not view a session gets `session_not_found`.

### Searching session history

A session summary (`session_summaries`) is an immutable checkpoint of one timeline: a row is added, never changed. Besides `content`, `throughTurnId`, `revision`, `trigger` (`tokens`, `manual` or `cadence`) and the token counts, it has `covered_turn_ids` (JSON array of the turn ids it covers; `throughTurnId` is the newest), `kept` (JSON `{ messages }`: how many of the newest messages of the covered turns stay verbatim) and `skills` (JSON array of skill names). `through_message_id` is the last covered message of a turn that was still running (null otherwise). These columns are nullable, so a database made by an older build gets them by the additive schema update (no `SCHEMA_VERSION` bump), and an old row reads back with empty defaults. `summaries.coveringTurns(sessionId, timelineId, turnIds)` gives the checkpoints whose covered turns all lie in `turnIds`, newest revision first, and `summaries.coveringTurnsOfSession(sessionId, turnIds)` does the same over every timeline of the session. `branchFromMessage` copies the turn summary rows to the copied turns, and it copies the checkpoints of the source timeline whose covered turns and through turn were all copied: new id, ids mapped to the copied turns, revisions renumbered from 1 in order, `createdAt` kept; the others are not copied. `branchIn` shares the turns, so its checkpoints need no copy.

Derived text is stored whole: a turn summary (`session_turn_summaries.content`) and a session summary (`session_summaries.content`) are unbounded `text` columns on libSQL, SQLite and PostgreSQL, and nothing cuts them. The journal passes a turn summary through `redactedText` (TurnCause.ts): with no host screen it is kept unchanged, with one it is redacted in full, and only a screen that throws leaves it unstored (with a warning). Failure details alone are bounded (`boundedDetail`, 500 characters per string).

`searchSessionHistory(env, input)` (`services/SessionHistorySearch.ts`) searches the first and last message of each turn (`turn_edges`; the text is read in process from the message the edge points at, text parts only) the turns' summaries (`turn_summaries`) and the text units of attached files (`file_units`, docs/FILES.md), all three by default, in the modes of docs/MEMORY.md (the tool `session` with `op` `search`, the default; arguments `mode`, `query`, `pattern`, `glob`, `sources`, `edge`, `session_types`, `labels`, `since`, `until`, `timeline`, `limit`). Filters: `edge`, session types, labels, a time range (when the turn started), and `timeline` (`active` by default, or `all`). A hit has `kind` (`edge`, `turn_summary` or `file_unit`), `session_id`, `turn_id`, `position`, `edge` (null for a file unit), for a file unit `file_id`, `unit_index`, `file_name` and `unit_label`, `path`, `snippet`, `relevance` and `semantic` (wire names, `historyHitWire`); the result has `mode`, `semantic`, `truncated` and `bound`. The tenant is the host's (`input.tenant`), never a field of the request. The caller is asked `SessionAction.SearchHistory` (`history_search_forbidden` when refused), and every scan (`uow.search`, `uow.vectors.scan`) joins the session and applies the caller's `Visibility` in the SQL: what the caller may not view is not read, and a guessed id finds nothing. A policy's `visibility` must agree with its `canView` for this query as for a listing; `tests/bdd/plugins/SearchQuery/Isolation.feature` checks it for the shipped policy and a team policy.

**Tool results are YAML.** The tools `session` (search and read), `attachment_list`, `attachment_read`, the issue tools, the worktree tools and `memory` (search and read) answer with one lead sentence ("as data"), a blank line, and the result as YAML, written by `yamlText` (`packages/core/src/Yaml.ts`). Multi-line text is a block (`|-`), so a message or a file page is not one escaped line. A text that a block cannot carry without change (control characters, a leading space) stays a quoted string, so the data is the same as the JSON it replaced. The size measure is in `docs/specs/reports/2026-12-22-tool-result-yaml-benchmark.md`: about 12% fewer estimated tokens on `session` reads. `statementsIn` reads the `memory` text with a YAML parser, which also reads the older JSON text. Tests read a result with `toolData` (`tests/support/ToolData.ts`).

The default is `OwnerOnly`: a session is its owner's for view, run and admin, and `visibility` is `{ ownerIds: [caller.id] }`.
A session's `ownerId` is the creating caller's id (`createSession`), so a service that triggers a run owns it by its id.

Who may administer, beyond one session (all refused with a coded `SessionForbidden`, computed from the access port, never from a caller's claim):

- **Tenant memory** (`memoryEmbeddingStatus`, `tagSessionMemories`, `listMemoryTombstones`, `exportMemories`, and lifting a tombstone that is not your own): `canAdminTenant`, that is `visibility.everything` bound to the tenant or to none (`memory_admin_forbidden`; `tombstone_lift_forbidden` for a lift). `OwnerOnly` sees only its own sessions, so it is not a tenant admin.
- **A session's own settings** (`updateSessionSettings`, `session_settings_forbidden`): the right of `updateSession` (`SessionAction.Admin`), except for a key that would make the session more permissive than its type (permissions, approvals, tools, routing mode, limits, memory visibility and recall sources), which needs `canConfigureTypes` as below. Narrowing and the rest (budget, model, titles) are free for whoever may change the session.
- **Session type settings** (`updateSessionTypeSettings`, `type_settings_forbidden`): a type is shared by every tenant, so this is an operator rule, above tenant admin. The policy's optional `canConfigureTypes(caller)` decides; a policy that leaves it out lets the caller who sees every session of every tenant do it. `OwnerOnly` answers yes (one process, one owner), so a multi-tenant server must give a policy that answers for its operators only. The host's own seeding (`seedSessionTypes`) does not go through the check.
- **A trace of a session** (`buildSessionTrace`): the caller must be able to view the root session (`session_not_found` otherwise).

Tenancy:

- `Session.tenant` defaults to `"default"` (`DEFAULT_TENANT`) for a one-client deployment; a multi-client service passes each client's tenant. `Visibility.tenant`, when set, bounds every other clause.
- Idempotency keys and `externalRef` are unique **per tenant**, and memory search takes the tenant from the host, not from a query.
- `teamRef` is an opaque client name for a team, set at creation, kept by a fork or branch, copied onto every fact, and settable later only by the `assignSessionTeams` backfill and only where null. The default `OwnerOnly` policy does not read it; a platform policy may (labels and team are data the package "never reads").
- Sub-agent sessions are readable by whoever can view their parent, and `answerApproval` needs `run` on the session you name only.

## 10. Where to look in code

| Topic | File |
|---|---|
| Session and type records | [records/Session.ts](../packages/sessions/src/records/Session.ts) |
| Turn states, row | [records/Turn.ts](../packages/sessions/src/records/Turn.ts) |
| Jobs, approval asks | [records/Job.ts](../packages/sessions/src/records/Job.ts), [records/ApprovalAsk.ts](../packages/sessions/src/records/ApprovalAsk.ts) |
| Create, list, update, delete sessions | [services/Sessions.ts](../packages/sessions/src/services/Sessions.ts) |
| Turn lifecycle (start, claim, run, close, suspend) | [services/TurnRunner.ts](../packages/sessions/src/services/TurnRunner.ts) (a shim; the code is in `TurnStart.ts`, `TurnExecute.ts`, `TurnClose.ts`, `TurnAbandon.ts`), [services/SessionTurns.ts](../packages/sessions/src/services/SessionTurns.ts) |
| Queue of messages and steers | [services/SessionQueue.ts](../packages/sessions/src/services/SessionQueue.ts), [services/QueueDrain.ts](../packages/sessions/src/services/QueueDrain.ts) |
| Commit sink, group commit of events (one transaction per batch) | [Journal.ts](../packages/sessions/src/Journal.ts) (a shim), [SessionJournal.ts](../packages/sessions/src/SessionJournal.ts), [JournalBatch.ts](../packages/sessions/src/JournalBatch.ts) |
| Cancel, answer, resolve | [services/SessionCancel.ts](../packages/sessions/src/services/SessionCancel.ts), [services/SessionAnswers.ts](../packages/sessions/src/services/SessionAnswers.ts), [services/SessionResolution.ts](../packages/sessions/src/services/SessionResolution.ts) |
| Stale turns, lost jobs, expiring asks | [services/SessionRecovery.ts](../packages/sessions/src/services/SessionRecovery.ts) |
| Close the open tool calls of an ended turn | [services/TurnCalls.ts](../packages/sessions/src/services/TurnCalls.ts) |
| Jobs and delivery | [services/SessionJobs.ts](../packages/sessions/src/services/SessionJobs.ts) |
| Sub-agent sessions | [services/SessionSubAgents.ts](../packages/sessions/src/services/SessionSubAgents.ts) |
| Approval escalation | [services/SessionApprovals.ts](../packages/sessions/src/services/SessionApprovals.ts) |
| Access policy | [Access.ts](../packages/sessions/src/Access.ts), `loadSession` in [services/Support.ts](../packages/sessions/src/services/Support.ts) |
| Memory search and lookup | [MemoryQuery.ts](../packages/sessions/src/MemoryQuery.ts), [MemoryLookup.ts](../packages/sessions/src/MemoryLookup.ts), [services/SessionMemorySearch.ts](../packages/sessions/src/services/SessionMemorySearch.ts), `SessionMemoryWrite/Remove/List/Import.ts` (`SessionMemory.ts` is the shim) |
| Summaries | [services/SessionSummaries.ts](../packages/sessions/src/services/SessionSummaries.ts), [records/Summary.ts](../packages/sessions/src/records/Summary.ts) |
| Trace event log and store | [Trace.ts](../packages/sessions/src/Trace.ts), [services/SessionTrace.ts](../packages/sessions/src/services/SessionTrace.ts) |
| Trace tree builder and renderer | [plugin-trace/src/Builder.ts](../plugins/trace/src/Builder.ts), [Render.ts](../plugins/trace/src/Render.ts) |
| Ports | [repositories/UnitOfWork.ts](../packages/sessions/src/repositories/UnitOfWork.ts) and the files beside it |
| `openStorage`, capabilities, `PACKAGES` | [storage/src/Storage.ts](../packages/storage/src/Storage.ts) |
| MikroORM implementation | [storage/src/orm/mikro/](../packages/storage/src/orm/mikro): [UnitOfWork.ts](../packages/storage/src/orm/mikro/UnitOfWork.ts), [Unit.ts](../packages/storage/src/orm/mikro/Unit.ts), [Begin.ts](../packages/storage/src/orm/mikro/Begin.ts), `Entities*.ts`, `repositories/` |
| Drivers | [storage-mikro-libsql](../packages/storage-mikro-libsql/src), [storage-mikro-sqlite](../packages/storage-mikro-sqlite/src), [storage-mikro-postgres](../packages/storage-mikro-postgres/src) |
| Conformance proof | `tests/bdd/features/fake/storage_backends.feature` (named in STORAGE.md; not opened for this guide) |

### Reading session history

`readSessionHistory(env, { tenant, caller, sessionId, turns, scopes, timeline, limit, maxChars, cursor })` (`services/SessionHistoryRead.ts`; the tool `session` with `op` `read`) reads turns of one session. `scopes` is a list that can mix:

- `turn_edges`: the turn's edge messages, each read through its `message_id` pointer: a turn with one message has one edge; every content part comes back, text inline and a file described (type, name, size or place; an attachment by its `file_id`), never its bytes.
- `turn_summaries`: the turn's summary on the active timeline (`summary`; with `timeline: "all"`, `summaries` on every timeline); the field is left out when there is none. A summary on another timeline is not read by default.
- `file_units`: the text units of one attached file of the session, on its own (not mixed with the turn scopes): `file_id`, `from_unit`/`to_unit` (inclusive), `limit` units a page and the same `max_chars` cap, cut marker (`truncated`) and `cursor`; the result has `file` (name, type, `ingest_state`, `unit_count`) and `units`, and a `notice` when the file has no units to read (waiting, failed, unsupported, skipped). A file of another session is `file_not_found`.
- `turn_full`: every message of the turn, in order. It is its own action (`SessionAction.ReadFull`, `canReadFull`): a policy that refuses it still lets edges and summaries be read (`read_full_forbidden`).

Each turn holds only the dimensions asked for. `turns` is a range of positions (`from_position`, `to_position` on the wire) or a list of turn ids (`turn_ids`); a turn id that is not one of the session's is `turn_not_found`. A page holds at most `limit` turns (20 by default, 100) and `maxChars` characters of text (20,000 by default; the tool allows 40,000): a text cut to fit says so (`truncated`), a turn that does not fit the room left waits for the next page, a first turn is cut so a page always moves on (`messages_omitted` counts the messages left out), and `nextCursor` continues. The session must be viewable by the caller (`loadSession`) and in the host's tenant; a missing, hidden or other tenant's session is `session_not_found`. Other errors: `invalid_input`, `invalid_cursor`. Checked on libSQL, SQLite and PostgreSQL (`storage_session_read.feature`) and through the tools (`tests/bdd/plugins/SearchTools`).
