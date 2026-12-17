Status: Built and measured (2026-12-15): I0 to I11 are built (decisions Q1 to Q9 of the owner applied: bounded 3 s hole wait, advisory claims, no `cancelled_by` on `turns.get`, webhooks unchanged, libSQL stays the desktop store, no schema column additions); I12 is a design record only, [2026-12-15-shared-engine-handoff-design.md](2026-12-15-shared-engine-handoff-design.md); I13 measured, report [reports/2026-12-15-events-bus-measurement.md](reports/2026-12-15-events-bus-measurement.md) (run with `bun run bus:measure`). The how-it-works text now lives in [EVENT_BUS.md](../EVENT_BUS.md), [NOTIFICATIONS.md](../NOTIFICATIONS.md), [ISSUES.md](../ISSUES.md), [PROJECTS.md](../PROJECTS.md), [PROTOCOL.md](../PROTOCOL.md), [AUTH.md](../AUTH.md) and [AGENT_SESSIONS.md](../AGENT_SESSIONS.md); what follows is the plan as written, kept as the record. Plan text: Fixes our own gaps in events and pub/sub on the existing SQL-plus-bus design before any SpacetimeDB work, as concluded in section 7 of the [SpacetimeDB evaluation](2026-12-14-spacetimedb-evaluation.md). Every claim below was checked against the code of branch `plan/events-pubsub` (from `dev`) on 2026-12-14; anything not verified is marked **UNVERIFIED**.

# Events and pub/sub gaps: coverage matrix and implementation plan

## 0. Summary

- The evaluation's six next steps are real, but four need correcting (section 2): token scopes **are** enforced per method; presence **exists** (client level, in memory, 45 s TTL) and lacks person identity, session scope and typing; the claim "every repository write appends a bus event" is false (26 of the 41 repository files that write emit nothing); and a `LISTEN/NOTIFY` wake-up buys latency and idle load, not correctness.
- The most important finding is not in the evaluation: on PostgreSQL the log's `seq` is a sequence assigned at insert, concurrent units are allowed, and nothing serialises appends, so a reader that has seen seq 11 can miss seq 10 committed later (G1, **UNVERIFIED by a test**, proof first).
- Work is 13 items in 4 waves with non-overlapping file ownership (section 6). Sizes: S small (under a day), M (1 to 3 days), L (3 to 6 days).
- Deliberately not done: SpacetimeDB, direct client writes, payload-carrying events (section 9). Reconsideration criteria for the read-only projection spike are in section 10.

## 1. How events work today (verified)

| Piece | Fact | Evidence |
|---|---|---|
| Envelope | `{ seq, id, type, source, subject, time, data }`; no actor, tenant or project field at top level: provenance lives in `data` | `packages/event-bus/src/Envelope.ts:5-22` |
| Type constants | one `EventType` object, 42 members; `issue.*`, `project.people_*`, `turn.steered`, `approval.claimed`, `presence.*` do not exist | `packages/event-bus/src/Types.ts:6-54` |
| Publish path of repositories | `emitEvent(unit, type, subject, data)` appends to `events` in the unit's own transaction and calls `unit.afterCommit(eventsCommitted)`; it adds `tenant` and `owner_id` only when `data.session_id` is present (one extra session read per event) | `packages/storage/src/orm/mikro/repositories/Emit.ts:17-33` |
| Other publish paths | `publishHostEvent` (own transaction, errors swallowed), `NotificationService` (publishes after the inbox write, separate transaction), `answerSelfEditFor` (inside the unit) | `packages/host/src/methods/Changes.ts:122-128`, `packages/notifications/src/Service.ts:332-343`, `packages/host/src/methods/Notifications.ts:79` |
| Log | `events` table: autoincrement/sequence `seq`, unique `id`, indexes `(type, seq)` and `(subject, seq)`; retention 7 days and 100 000 rows, applied at start and hourly | `EntitiesEvents.ts:15-30`, `StoredBus.ts:67-69, 214-224` |
| Wake-up | in-process `eventsCommitted()` listeners; across processes one shared `head()` poll every `pollMs` = 1000 while at least one subscriber exists | `EventWake.ts`, `StoredBus.ts:71, 277-315` |
| Reader | cursor-only; `readPage` reads head, floor, then rows; a cursor under `floor - 1` yields `{kind:"gap", floor, head}` and continues at head | `StoredBus.ts:156-180, 317-350` |
| Durable consumers | offset and lease in `event_consumers`; dead letters; `onGap` option exists | `StoredBus.ts:359-405`, `event-bus/src/Bus.ts:76` |
| Host view | `host.changes` turns events (topics `session.**, turn.**, turn_changes.**, job.**, approval.**, memory.**, ui_plugin.**, plugin.**`) into `DomainChange` by reading the row the event names | `Changes.ts:24-119` |
| Watches | `sessions.watch`, `approvals.watch`, `jobs.watch`, `memory.watch`, `ui.watch` over `changes`, per-subscriber `canSee`; `terminals.watch` separate; `events.subscribe` and `events.read` for every other type | `apps/agent-harness-api/src/Watches.ts`, `Streams.ts:118-154`, `EventsStream.ts` |
| Authorisation of events | `mayReceive`: host tenant first, then session `canView`, else project `View` through `withProjectPeople`, else **everyone** | `packages/host/src/methods/Events.ts:25-53` (line 51) |
| Token scopes | method-level scope checked in `admit()` (`forbidden_scope`); WS revalidates the token every 60 s and ends streams on authority change | `apps/agent-harness-api/src/Dispatcher.ts:76-90`, `Auth.ts:31-33`, `Ws.ts:259-273` |
| Backpressure | WS high-water 1 MiB then `closed: lagged`; SDK queue bounded (`maxQueue`) turning the backlog into one gap item | `Ws.ts:29-44, 157-185`, `client-sdk/src/Socket.ts:15` |
| App | one `useBusInvalidation` mapping type to query keys, debounced 200 ms, `EVERYTHING` on first look, gap and reconnect | `apps/agent-harness-app/src/features/events/useBusInvalidation.ts:33-63, 99-152` |
| Notifications | one durable consumer `notifications`; rules table of 6 rules; one host-wide inbox table; preferences in one JSON file for the whole host; presence in memory keyed by `client_id` only | `packages/notifications/src/Rules.ts:35-42`, `Service.ts:263-266`, `host/src/Host.ts:1434, 2562, 2618`, `host/src/methods/Notifications.ts:104-` |
| Webhooks | one durable consumer per subscription over its `event_types`; no per-event tenant or access check | `packages/webhooks/src/Service.ts:195-208, 243-` |
| `turns.follow` | in-process `MemoryTurnFeed` in the process running the turn; another process reads the stored trace, polled (`pollSeconds`) | `packages/sessions/src/Feed.ts:1-30`, `services/SessionFeed.ts:1-15` |

## 2. Verification of the six evaluation items

| # | Evaluation claim | Verdict | Correction and evidence |
|---|---|---|---|
| 1 | tasks emit no `issue.*` events | **True** | `MikroIssueRepository` has 8 writes and no `emitEvent` (`repositories/Issues.ts`); `IssueService` writes `issue_events` rows through `appendEvent` (`sessions/src/services/Issues.ts:298-302`). The board therefore polls every 10 s (`apps/agent-harness-app/src/features/board/useBoard.ts:15, 43`). **Correction on "notification rules":** a rule now would notify everybody, because the inbox has no recipient (item 3). Rules for issues come with recipients (I10). |
| 2a | session access by project role | **True** | `OwnerOnly` is the policy (`plugin-seams/src/Access.ts:28`); `canView` needs `session.ownerId === caller.id` (`sessions/src/Access.ts:161-164`); `withProjectPeople` only affects `canProject` (`Access.ts:263-284`). `session_projects` binds a session to a project, `project_people` holds roles, but no session decision reads them. About 23 call sites decide session access (`grep access.canView/canRun/canAdmin`). |
| 2b | actor recorded on turn cancel and steer | **True** | `cancelTurn` passes `by: "user"` (`host/src/methods/Turns.ts:137-140`), the cause detail stores `{reason, by}` (`sessions/src/services/SessionCancel.ts:84-117`), never the person. `turn.*` events carry `session_id, turn_id, state` only (`Turns.ts:127-129` of the repository). A steer is a `session_requests` row with `authorId`/`authorKind` (`records/Request.ts:149-152`) but the queue repository emits nothing. |
| 2c | enforce token scopes | **Partly wrong** | Enforced per method already (table above, tested in `tests/api/Dispatcher.test.ts`). The real gap is **per event type**: `events.subscribe`/`events.read` need only `events:read`, whatever types are asked (`protocol/src/methods/Events.ts:33-60`). A token with `events:read` and without `issues:read` or `projects:read` would receive `issue.*` and `project.*` events of projects its person may view. **UNVERIFIED by test.** |
| 3 | team approval inbox | **True, larger than stated** | Approvers are whoever passes `canRun` on the root session: the owner only. `approval.settled` has no actor; `answeredBy` is on the ask row only (`records/ApprovalAsk.ts:45`, `SessionApprovals.ts:374`). Notifications have **no recipient** (`NotificationRecord` and the table have no person), seen/dismissed are host-wide, and preferences are one file for the host (`Host.ts:1434`). A second person marking "seen" clears it for the first. |
| 4 | ephemeral presence with 45 s TTL | **Half built** | `Presence` already exists: in memory, `PRESENCE_TTL_MS = 45_000`, heartbeat 15 s, not in the log (`notifications/src/Presence.ts:119-180`), used to choose the one OS-notice client. It has no person id, no session-level "who is here" view, no typing, and `presence.set` binds `client_id` from the params, so a caller can overwrite another client's entry (`Bindings.ts:526-528`). |
| 5 | engine_id, per-engine repo paths, handoff | **True, design only** | One host is one tenant and runs sessions on its own machine; no engine identity exists. UNVERIFIED beyond that: no code searched for hidden engine concepts. |
| 6 | `LISTEN/NOTIFY` replaces the 1 s poll | **True, smaller than it sounds** | The poll is one `head()` query per bus per second, only while a subscriber exists, not per subscriber (`StoredBus.ts:277-300`). Gain: latency (1 s to milliseconds) and idle queries. Also: the only cross-process delivery test is **skipped on PostgreSQL** (`tests/event-bus/StoredBusProcess.test.ts:18`, `describe.skipIf(ON_SERVER)`), so the PostgreSQL path has no cross-process proof today. |

## 3. Further gaps found

| Id | Gap | Evidence | Severity |
|---|---|---|---|
| G1 | **PostgreSQL commit-order hole.** `seq` is a sequence assigned at insert; units run concurrently on PostgreSQL (`concurrentUnits: true`); `append` is a plain insert with no lock; a reader advances its cursor to the highest seq read. Unit A (seq 10, uncommitted) and unit B (seq 11, committed first): a reader that reads 11 never gets 10; a durable consumer's offset jumps past it. SQLite is safe (`BEGIN IMMEDIATE` serialises writers). No `advisory` lock touches events (`grep advisory` in `packages`). **UNVERIFIED by test.** | `repositories/EventLog.ts:12-17`, `storage-mikro-postgres/src/Storage.ts:20-25`, `StoredBus.ts:156-180` | High |
| G2 | The claim "every repository write appends an event" is false. 26 of the 41 repository files write without emitting (matrix, section 4). Consequences that matter: project repos and people (`projects.people.add/remove` do not even emit `project.updated`), the turn queue (`session_requests`), issues, files, API tokens, secrets, webhook subscriptions, feedback, session settings and views, session agents. | `grep unit.insert/update/delete` vs `emitEvent` per file | High |
| G3 | `mayReceive` returns true for an event with neither `session_id` nor `project_id`, so `notification.created` with `session_id: null`, `webhook.delivery_failed`, `self_edit.*`, `host.restarting` reach every authenticated caller of the tenant. Fine for one owner, a leak for a team. | `Events.ts:51` | Medium (grows with multi-user) |
| G4 | No actor anywhere on the wire. `data` has `tenant`/`owner_id` for sessions and projects only. Different publish paths attach different provenance (`emitEvent`, `publishHostEvent`, notification service, webhook service). | `Emit.ts:21-23`, `Changes.ts:124`, `Service.ts:342`, `Webhooks Service.ts:235-240` | Medium |
| G5 | Two non-transactional publishes: `publishHostEvent` swallows failures (`Changes.ts:125-128`), and the notification service writes the inbox row then publishes `notification.created` in another transaction (`Service.ts:333-343`): a crash between them leaves a row with no event; the app only learns on a gap or reconnect. | as cited | Low-Medium |
| G6 | Gaps are invisible to durable consumers. `onGap` is implemented in the consumer runner but wired by nobody (`grep onGap` outside `event-bus/src`). A notification or webhook consumer that was away longer than retention loses events silently (the handle's `gaps` array is never read). | `Consumer.ts:212-213`, `Service.ts:264`, `webhooks/Service.ts:201` | Medium |
| G7 | The app has two bus subscriptions per window: `useBusInvalidation` and the notifications feature's own `notification.*` stream, contrary to the "one invalidation path" rule; `client/Query.ts:83` says every `notification.*` event invalidates the inbox, but `INVALIDATES` has no such entry (the second subscriber does it). | `features/notifications/Notifications.ts:19, 107`, `useBusInvalidation.ts:33-60` | Low |
| G8 | Residual polls where events are missing: board 10 s, UI contributions 30 s (`slots/Sync.tsx:168`), MCP connecting state, child sessions. | cited | Low |
| G9 | Every watch subscriber re-reads the row for every event (`changeOf`), so cost is subscribers x events, plus an extra session read per emitted event (`Emit.ts:21`). Not a problem for one user; a measured item for a team (section 10). | `Changes.ts:56-105` | Low now |
| G10 | `turns.follow` across processes depends on a trace flush and a poll; not on the bus. Correct but slower; moot when one engine runs all turns (item 5). Leave; measure. | `SessionFeed.ts:1-15` | Info |
| G11 | Webhooks deliver any matching event of the store without a tenant or view check. One host is one tenant, so this holds today; a team host with per-person visibility must decide whether a webhook is an operator-level subscriber. | `webhooks/Service.ts:243-` | Low, decision needed |
| G12 | New wire types have no capability negotiation: `meta.info.features` has no list of event types (`protocol/src/wire/Views.ts:914-922`), so a new app against an old host cannot tell a missing stream from a quiet one, and if the board poll is removed it never refreshes. | cited | Medium for rollout |

Cross-checked and fine: replay by `after`, gap marker passthrough in the SDK, bounded queues, lag close, durable lease, dead letters, tenant check on every event (`eventInHostTenant`), UI payloads ids-only.

## 4. Coverage matrix

Legend: **E** writes emit events (yes, partial, none); **Types** wire names; **Payload** fields in `data` (all snake_case, ids only); **UI** mapped in `INVALIDATES`; **Watch** has a `*.watch` method (otherwise `events.subscribe` only); **Notif** a rule in `NOTIFICATION_RULES`; **X-proc** a test proves delivery from a second process (L = libSQL/SQLite file only, never PostgreSQL).

| Domain (repository) | E | Types | Payload | UI | Watch | Notif | X-proc |
|---|---|---|---|---|---|---|---|
| Sessions (`Sessions.ts`) | yes (create, save, move, setTitle, delete) | `session.created/updated/deleted` | `session_id, title?, tenant, owner_id` | yes | `sessions.watch` | no | L (`WatchSecondProcess`) |
| Session settings, views, agents (`SessionSettings/Views/Agents.ts`) | none | none | n/a | n/a | none | no | no |
| Turns (`Turns.ts`) | yes (start, waiting, end, cancel, fail) | `turn.started/ended/failed/cancelled/waiting` | `session_id, turn_id, state, outcome?, reason?, ask_id?, tenant, owner_id`; **no actor** | yes | via `sessions.watch`/`approvals.watch` | ended, failed, cancelled, waiting | L |
| Turn queue (`Requests.ts`: queue, steer, withdraw, promote, edit lease) | **none** | none | n/a | invalidated only by turn events | none | no | no |
| Turn changes (host method) | partial, via `publishHostEvent` | `turn_changes.recorded/undone` | `session_id, turn_id, files, tenant` | via sessions | `sessions.watch` | no | no |
| Jobs and delegates (`Jobs.ts`) | yes | `job.*`, `delegate.*` | `job_id, session_id, status` | yes | `jobs.watch` | no | no |
| Approvals (`ApprovalAsks.ts`) | yes (ask, close) | `approval.asked/settled` | `approval_id, session_id, tool, decision`; **no actor, no claim** | yes | `approvals.watch` | via `turn.waiting` | L |
| Memory (`Memories.ts`) | partial (changes only) | `memory.changed` | `memory_id, change, change_id, session_id` | yes | `memory.watch` | no | no |
| Projects (`Projects.ts`) | partial: project, binding yes; **repos and people none** | `project.created/updated/deleted`, `session.project_changed` | `project_id, tenant, owner_id` | yes | none | no | no |
| **Issues** (`Issues.ts`) | **none** | none | n/a | poll 10 s | none | no | no |
| Notifications (`Notifications.ts` via service) | yes, non-transactional | `notification.created/seen` | `notification_id, kind, session_id, os_client_id?, tenant` | own subscriber (G7) | none | n/a | no |
| Webhooks (`Webhooks.ts`) | none for subscriptions; failure alert yes | `webhook.delivery_failed`, `external.<name>.received` | `subscription_id, seq, attempts, tenant` | no | none | no (rules claim it in docs; **UNVERIFIED**, no rule in `Rules.ts`) | no |
| Automation, browser (`AutomationRuns/Scripts`, `BrowserAutomation`) | yes | `automation.*`, `browser.*` | `session_id, *_id, revision, state` | yes | none | no | no |
| Self-edit (`SelfEditJobs.ts`) | yes | `self_edit.*` | `job_id, approval_id, ...` | no | none | `self_edit.approval_requested` | no |
| UI plugins, plugins | yes (host) | `ui_plugin.*`, `plugin.*` | revision | via `ui.watch` | `ui.watch` | no | no |
| API tokens, secrets, files, feedback, usage, queue leases, operation runs, search, embeddings, summaries, timelines, traces, tool calls, messages, session types, document versions, memory labels | none | none | n/a | n/a | none | no | no |

Of these, only sessions, turns, approvals and issues matter for a team product (messages and traces are reached through turn events). The matrix is the baseline of the guard in I3.

## 5. Conventions this plan follows

- Wire names are snake_case through `EventType` (`packages/event-bus/src/Types.ts`); no literal outside it. New members get a row in `docs/EVENT_BUS.md`.
- Payloads carry ids and small state only (no text, no secrets). New provenance keys in `data`: `tenant` (always), `actor_id` and `actor_kind` (`person|agent|system`, values of `IssueActorKind`-like constant `EventActorKind` in `event-bus`), plus the existing `owner_id`.
- New persistence is **new tables only** (the repository convention of `docs/ISSUES.md`: "no new columns on an old table, so `createSchema` adds them to an existing store"). `SCHEMA_VERSION` stays 1 unless a column the previous build needs is added (`SchemaVersion.ts:12-15`).
- A repository write emits in its own unit (`emitEvent`) so a rollback publishes nothing; host-level publishes pass `within` (the unit) where the work is transactional.
- State machines as `as const` enums with one transition table, as `ISSUE_TRANSITIONS` and `turnStep`; `tests/guards/StateMachineGuards.test.ts` applies.
- Tests: one behaviour each, tables for cases of one rule, existing worlds; remove tests with a removed feature. `bun run test:guards` for ratchets (`tests/guards/ratchet-exceptions.json` only shrinks).
- Fixed user-visible texts that the evidence gate guards (system prompt, tool descriptions, notes, meter line) are **not** touched by any item; notification titles are not in `tests/guards/evidence-gate.json` (checked), so new titles need no benchmark report. **Open question Q4.**
- Long commands run in the background with a log (AGENTS.md); one full `bun test` at a time.

## 6. Work items

Waves run in parallel inside a wave; an item starts when its listed dependencies are merged. File ownership is exclusive per wave (section 7).

| Id | Item | Size | Wave | Depends on |
|---|---|---|---|---|
| I0 | Constants and provenance helper (all new `EventType`, `EventActorKind`, `emitEvent` options, `INVALIDATES` split by domain) | S | 1 (first, merged alone) | none |
| I1 | PostgreSQL commit-order proof and fix | M | 1 | I0 not needed |
| I2 | `LISTEN/NOTIFY` wake-up and PostgreSQL cross-process tests | M | 1 | I1 (same files, sequential in one track) |
| I3 | Event coverage guard and the missing emits (project repos and people, turn queue) | M | 1 | I0 |
| I4 | `issue.*` events, app invalidation, poll removal | M | 1 | I0 |
| I5 | Consumer gaps made visible, `mayReceive` fail-closed list, per-type token scope for events | M | 2 | I0 |
| I6 | Session access by project role | L | 2 | I3 (`project.people_changed`) |
| I7 | Actor on turn actions (`turn_actions` table, cancel and steer) | M | 2 | I0, I3 (queue events) |
| I8 | Presence v2: person, session viewers, typing | M | 2 | I0 (I6 improves it, not required) |
| I9 | Approval inbox: eligible approvers, claim | L | 3 | I6, I7 |
| I10 | Notification recipients and per-person preferences; issue notification rules | L | 3 | I4, I6, I9 (eligible approvers) |
| I11 | Capability negotiation of event types (`features.event_types`) and app fallback | S | 3 | I4 |
| I12 | Shared engine, `engine_id`, repo paths and handoff: design record only | M (design) | 4 | I6, I7 |
| I13 | Bus measurement report for the spike criteria (section 10) and docs consolidation | M | 4 | all |

### I0. Constants and provenance helper (S, wave 1, first)

**Problem.** Every item adds event types and provenance; four publish paths attach different provenance (G4); `useBusInvalidation.ts` is a single file every item edits.

**Design.**
- `EventType` gains, in snake_case: `issue.created`, `issue.updated`, `issue.commented`, `issue.assigned`; `project.people_changed`; `turn.cancel_requested`, `turn.steered`; `turn_queue.changed`; `approval.claimed`, `approval.released`; `handoff.*` is reserved for I12 and **not** added now.
- `EventActorKind = { Person: "person", Agent: "agent", System: "system" }` in `packages/event-bus/src/Types.ts` (base package, no engine import; a drift test against `IssueActorKind`/`AiCallerKind` in `tests/event-bus/Types.test.ts`, extending the existing pattern at lines 9-22).
- `emitEvent(unit, type, subject, data, options?: { tenant?: string; actor?: { id: string; kind: EventActorKind } })`: when `options.tenant` is given it is used instead of the session lookup (saves the extra read for project and issue events); `actor` becomes `actor_id`/`actor_kind` in `data`. Existing call sites unchanged.
- `apps/agent-harness-app/src/features/events/useBusInvalidation.ts`: split the `INVALIDATES` table into `features/events/invalidation/<domain>.ts` files (sessions, projects, issues, approvals, automation, browser) combined by one `INVALIDATES` export; behaviour identical; one test that every `EventType` member is either mapped or in an explicit "no UI effect" list (replaces silent omission).

**Slice.** core/event-bus constants -> storage `Emit.ts` -> app invalidation split -> `tests/event-bus/Types.test.ts`, `tests/app/BusRefresh.test.ts` -> `docs/EVENT_BUS.md` type table.

**Compatibility.** Additive. `ProjectFact` parser ignores unknown keys (`ProjectFacts.ts:20-37`).

**Acceptance tests.**
- `emitEvent honours an explicit tenant and skips the session read` (table: with/without `session_id`, with/without options).
- `emitEvent writes actor_id and actor_kind only when an actor is given`.
- `every EventType member is mapped in INVALIDATES or listed as no-UI` (table-free, iterates the object).

**Risks.** Merge conflicts on `Types.ts`: land I0 alone before others branch.

### I1. PostgreSQL commit-order proof and fix (M, wave 1)

**Problem.** G1. The reader and durable consumers treat `seq` order as commit order.

**Proof first.** `tests/event-bus/StoredBusOrder.test.ts` (PostgreSQL only, `describe.skipIf(!ON_SERVER)`): open unit A, append (gets seq n), hold; unit B appends (n+1) and commits; a subscriber reads; A commits; assert the subscriber receives n **eventually** and a durable consumer handles both. Expected to fail today. If it passes, record the finding in the spec and downgrade G1 to "mitigated by X" before spending the fix.

**Target design (recommended: bounded gap wait, no schema change).**
- In `StoredBus.readPage`/`iterate` and `runConsumer`'s reader: when a page has a seq hole (`rows[i].seq > rows[i-1].seq + 1`, or `rows[0].seq > cursor + 1` and the floor is not above it) and the newest event of the page is younger than `HOLE_WAIT_MS` (default 3000, above the longest normal transaction; option `holeWaitMs`), deliver only up to the hole, keep the cursor before it, and re-read on the next wake or after 100 ms. Once the newer neighbour is older than the wait, the hole is a rolled-back sequence number and the cursor passes it. SQLite stays a no-op (no holes without rollbacks; rollback holes also pass after the wait, a 3 s delay only after a rollback with later committed events).
- Rejected: a global `pg_advisory_xact_lock` in `append` (serialises all emitting units and risks deadlock against the documented advisory/row lock order in `SessionEmbeddingDrain.ts:39-50`); an `xid` column on `events` (new column on an old table, `SCHEMA_VERSION` question). Reconsider the column if the wait proves too slow in the I13 measurement.

**Slice.** `packages/storage/src/StoredBus.ts` (+ `event-bus/src/Consumer.ts` reader if the hole logic lives there) -> tests -> `docs/EVENT_BUS.md` ("Ordering and delivery guarantees" section: at-least-once, in `seq` order per reader, holes tolerated for 3 s).

**Compatibility.** No wire or schema change.

**Acceptance tests.**
- `a later-committed lower seq is delivered (PostgreSQL)`.
- `a rolled-back seq does not stall readers beyond holeWaitMs` (table: SQLite and PostgreSQL, injectable clock via `StoredBusOptions.now`).
- `a durable consumer does not skip a late lower seq`.

**Risks.** Latency added only when holes exist. A hole at the end of the log cannot be seen (nothing newer): that case is harmless because the later commit is read normally.

### I2. `LISTEN/NOTIFY` wake-up (M, wave 1, after I1 in the same track)

**Problem.** Item 6; the PostgreSQL cross-process path has no test.

**Design.**
- Writer: `MikroEventLog.append` on dialect `postgres` follows the insert with `select pg_notify($channel, $seq::text)` in the **same transaction** (delivered at commit, never on rollback). Channel name `ah_events` or `ah_events_<schema>` for a schema store (max 63 bytes, hashed when longer). Payload is the seq only.
- Listener: an optional port `IStorage.eventWake?: (onWake: () => void) => Promise<() => void>` implemented in `packages/storage-mikro-postgres/src/Storage.ts` with one dedicated `pg.Client` (outside the pool, reconnect with backoff, `LISTEN` re-issued, one wake after every reconnect for catch-up). `createStoredBus(storage)` passes it to `StoredBus.open` as `options.wake`. The 1 s poll stays as a safety net, slowed to `max(pollMs, 15_000)` while the listener is healthy; SQLite and libSQL keep the 1 s poll unchanged.
- UNVERIFIED: how to obtain the connection string and schema inside `open()` (it has `url` and `options.schema`; the ORM config is not needed).

**Slice.** storage-mikro-postgres + `StoredBus.ts` (`wake` option) + `EventLog.ts` repository -> tests -> `docs/EVENT_BUS.md`, `docs/STORAGE.md`.

**Compatibility.** Additive; a PostgreSQL store without listener support (a pooler in transaction mode such as PgBouncer cannot `LISTEN`) logs once and falls back to polling; document it.

**Acceptance tests (PostgreSQL, embedded server, one new child script `tests/event-bus/ProcessPublisherPg.ts` that takes the url and schema).**
- `another process's event reaches a subscriber within 250 ms with pollMs 60 s`.
- `a killed listener connection is replaced and one wake catches up` (terminate the backend with `pg_terminate_backend`).
- `a rolled-back unit sends no wake` (assert no extra read).
- Re-enable the existing process test for PostgreSQL by passing the schema to the child.

**Risks.** Embedded PostgreSQL test startup time (run in background with a log; each step prints elapsed seconds per AGENTS.md). Size M because of the listener lifecycle.

### I3. Event coverage guard and missing emits (M, wave 1)

**Problem.** G2.

**Design.**
- `tests/guards/EventCoverage.test.ts`: scans `packages/storage/src/orm/mikro/repositories/*.ts`, finds files with `unit.insert|update|delete|race`, requires `emitEvent` or a name in `tests/guards/event-coverage.json` (`{ file, reason }`, the allowlist of the matrix rows with "none" that are deliberately silent: embeddings, usage, traces, messages, summaries, timelines, tool calls, search, queue leases, operation runs, document versions, memory labels, secrets, API tokens). The list may only shrink (ratchet, as `ratchet-exceptions.json`).
- Emits to add, same unit, via `emitEvent` with explicit `tenant`:
  - `MikroProjectPersonRepository.add/remove` -> `project.people_changed` `{ project_id, tenant, person_id, role|null, change: "added"|"changed"|"removed" }` (subject project id). Fixes the access invalidation for I6; also invalidates `keys.projects` in the app.
  - `MikroProjectRepository.addRepo/updateRepo/removeRepo` -> `project.updated` (existing type, `project_id, tenant, owner_id`) so repo changes reach other windows.
  - `MikroSessionRequestRepository.add/move/saveWhileQueued` -> `turn_queue.changed` `{ session_id, request_id, change: "queued"|"withdrawn"|"promoted"|"edited"|"dropped"|"taken", tenant, owner_id }` (the helper adds tenant and owner from the session). The app maps it to `keys.sessions.queue`.
- Hosts' `changes` view stays unchanged (these are `events.subscribe` types); `mayReceive` treats `turn_queue.changed` by `session_id` and `project.people_changed` by `project_id` (existing paths).

**Slice.** storage repositories -> host (no change) -> app invalidation rows -> guard -> `docs/EVENT_BUS.md` table, `docs/PROJECTS.md`.

**Compatibility.** Additive. Old apps ignore unknown types.

**Acceptance tests.**
- `every repository with writes emits or is allowlisted` (the guard).
- `adding a person emits project.people_changed in the same transaction and a rollback emits nothing` (table: add, change role, remove, rollback).
- `a queued steer emits turn_queue.changed with the session's tenant`.
- `a project repo change emits project.updated`.

### I4. `issue.*` events (M, wave 1)

**Problem.** Item 1; `IssueService` appends an `issue_events` row per change (`services/Issues.ts:269-271, 276-280`) but publishes nothing; the board polls.

**Design.**
- Publisher: `MikroIssueRepository.appendEvent` (the single place every issue log row passes) calls `emitEvent` after the insert, in the caller's unit, with `tenant` from the issue row (`IssueEntity`, one read, no session lookup).
- Mapping table (constant in the repository file, `satisfies Record<IssueEventKind, EventTypeName>`):

| `issue_events.kind` | Bus type |
|---|---|
| `created` | `issue.created` |
| `commented` | `issue.commented` |
| `assigned` | `issue.assigned` |
| `state_changed`, `reopened`, `updated`, `labeled`, `unlabeled` | `issue.updated` |

- Payload (ids only, never text): `{ issue_id, project_id, tenant, number, issue_event_seq, kind, actor_id, actor_kind }`; `issue.assigned` adds `assignee_kind`, `assignee_ref` (`null` for an unassign; a person id or an agent name). `issue.updated` adds `change` = the log kind. Subject: the issue id. No `session_id` (so `mayReceive` takes the project path: project `View`, which already uses `withProjectPeople`; a chat-board issue is visible to project viewers, not only session viewers, matching `IssueService.find`).
- Several log rows in one `update` produce several bus events; the app debounce joins them. Coalescing is deliberately not built.
- No `issues.watch`: `events.subscribe` with `types: ["issue.*"]` is the stream (YAGNI; reconsider if SDK users ask).
- App: `INVALIDATES[issue.*] = [keys.issues.all]` (list, get and log keys live under it, `client/Query.ts:172-178`); `removeByProject` is already covered by `project.deleted`. Remove `refetchInterval` from `useIssues` after I11 lands (capability fallback keeps a 60 s poll against an old host).
- Notification rules for issues: **not here** (needs recipients: I10).

**Slice.** `event-bus` constants (I0) -> `repositories/Issues.ts` -> host (no change) -> API (no change: `mayReceive` covers it) -> SDK (none) -> app invalidation, `useBoard.ts` -> tests -> `docs/ISSUES.md`, `docs/EVENT_BUS.md`.

**Compatibility.** Additive type names; old clients never ask for them.

**Acceptance tests.**
- `each issue log kind publishes its bus type once, in the writer's transaction` (table over the 8 kinds, plus rollback).
- `issue events carry ids only` (no `title`, `body`, `text` key).
- `a project viewer receives issue events; a non-member does not; a project with a deleted membership stops receiving` (table over roles).
- App: `an issue.updated invalidates the board and the board no longer polls while the stream is up` (`tests/app/BusRefresh.test.ts` pattern).
- Cross-process: `a second process creating an issue reaches events.subscribe` (extends `WatchWriter.ts` pattern, libSQL; PostgreSQL after I2).

**Risks.** The per-issue `number` is `max + 1` under no lock (`Issues.ts:11-15`): two concurrent creates on PostgreSQL can duplicate; outside this plan, noted for the owner (UNVERIFIED: a unique index `(tenant, project_id, number)` may exist, not checked).

### I5. Consumer gaps visible, fail-closed events, per-type scope (M, wave 2)

**Problem.** G3, G6, 2c.

**Design.**
- Gaps: `NotificationService.start` and `WebhookService.startOne` pass `onGap` that (a) logs, (b) publishes one `host`-sourced `notification.created` of a new kind `events_lost` for the operator (rule: none for turn kinds; the inbox shows "N events were lost while the host was off") and (c) increments a metric. Webhooks record the lost range in their delivery log. No replay is possible (events are gone); the point is that loss is stated.
- `mayReceive`: replace the final `return true` by an allowlist `DEPLOYMENT_WIDE = { host.restarting, ... }`; all other events without `session_id`/`project_id` are visible only when `data.owner_id === caller.id` or the caller passes `canConfigureTypes` (operator). `notification.created`/`seen` with `session_id: null` carry `owner_id` of the recipient after I10; until then they use the operator rule. Table-driven test over every `EventType`.
- Scope by type: `events.subscribe`/`events.read` check the requested `types` against `EVENT_TYPE_SCOPES` (a constant next to `Scope`): `issue.*` needs `issues:read`, `project.*` and `session.project_changed` need `projects:read`, `session.*`/`turn.*`/`turn_queue.*`/`approval.*`/`job.*`/`delegate.*`/`turn_changes.*` need `sessions:read` (approvals `approvals:read`, jobs `jobs:read`), `memory.*` `memory:read`, `notification.*` `notifications:read`, `webhook.*` `webhooks:read`, `automation.*` `automation:read`, `browser.*` `browser:read`, `self_edit.*`, `host.*` operator. A token missing a scope gets `forbidden_scope` naming the type pattern. Scope `*` and `events:read` alone keep today's behaviour only for the deployment-wide allowlist.

**Slice.** event-bus/protocol constants -> host `Events.ts` -> API `EventsStream.ts`, `Dispatcher` (stream scopes) -> SDK error mapping (none) -> tests -> `docs/PROTOCOL.md` scopes table, `docs/AUTH.md`.

**Compatibility.** Behaviour change for tokens with only `events:read`: they lose project and issue events they should never have had. Called out in the changelog line of the spec; the app's own token is `*`.

**Acceptance tests.** `a token without issues:read cannot subscribe to issue.*` (table over type pattern x scope); `an event with no session or project is not delivered to a non-owner non-operator` (table over every `EventType`); `a consumer that fell below the floor reports the lost range` (NotificationService and WebhookService with `trimTo`).

### I6. Session access by project role (L, wave 2)

**Problem.** Item 2a. Policy is owner-only (`Access.ts:161-164`); 23 call sites decide session access; listing uses `Visibility` as query data (`Sessions.ts:290`, `Access.ts:57-62`).

**Design.**
- Roles: existing `ProjectRole` (viewer, editor; owner is `project.ownerId`). Session action mapping when the session is bound to a project (`session_projects`): project viewer -> `View`; project editor -> `View` and `Run` (steer, cancel, answer); `Admin` of a session (delete, settings) stays with the session owner and the project owner. Sessions with no binding stay owner-only. Sub-agent sessions follow their root.
- Port change (additive): `IAccessPolicy.canViewIn?/canRunIn?(caller, session, membership: SessionMembership | null)` where `SessionMembership = { projectId, role | null }`; and `Visibility` gains `projects: ReadonlyMap<string, ProjectRole>` (a fourth axis next to `everything`, `ownerIds`, `labels`). `createVisibility`, `visibilityAllows`, `visibilityNothing` handle it; the listing SQL joins `session_projects` on `project_id in (...)`. `OwnerOnly` stays the default; a new `ProjectTeam` policy (in `packages/sessions/src/Access.ts`, mounted by the host when a deployment opts in with the setting `access.project_roles = true`) implements it.
- One resolver: `sessionAccess(env, caller, session, action)` in `services/Support.ts` loads the binding and people once per call (cached in the unit) and is the only place that calls the policy; the 23 sites move to it. The three non-service sites (`Watches.ts`, `Streams.ts canSee`, `Events.ts mayReceive`, `host/methods/Notifications.ts visibleTo`) call a host function `canViewSession(env, caller, session)` that uses the same resolver, so watches and events cannot disagree with reads.
- Invalidation of access: `project.people_changed` (I3) and `session.project_changed` already exist; the app maps both to sessions and tree. A watch subscriber's admission is re-evaluated per event (it already is, per subscriber), so a removed person stops receiving at the next event; no stream restart needed. Tombstone `session.deleted` keeps `owner_id`; add `project_id` when bound so project members are told of deletions (**decision Q3**).

**State machine.** None new (membership is data). Table of action x role is the one decision table (`roleAllows` extension) with a table-driven test.

**Slice.** `sessions/Access.ts`, `services/Support.ts` and the call sites -> `storage` `Sessions.ts` list join -> host `Events.ts`, `Notifications.ts` -> API `Watches.ts`, `Streams.ts` -> app (no change except the session list now holds others' sessions: owner label in the row) -> tests -> `docs/PROJECTS.md`, `docs/AUTH.md`, `docs/AGENT_SESSIONS.md`.

**Compatibility.** Off by default; `OwnerOnly` behaviour unchanged, so no wire change. SDK users see more rows only when the deployment turns it on. No schema change.

**Acceptance tests.** `access decision table: role x action x bound/unbound` (one table test); `the listing never returns what canView refuses` (existing self-check pattern extended to `projects`); `a viewer receives session events of a bound session and a non-member does not` (events and watches, table); `removing a person stops delivery at the next event`; `a sub-agent session follows its root`.

**Risks.** Largest item; every call site must move or the mismatch bug the `Access.ts` header warns about appears. A guard test (`tests/guards`) forbids new direct `access.canView(` calls outside the resolver (ratchet with today's count as the cap).

### I7. Actor on turn actions (M, wave 2)

**Problem.** Item 2b.

**Design.**
- New table `turn_actions(id, tenant, session_id, turn_id, request_id|null, kind, actor_id, actor_kind, reason|null, at)`; append-only; kinds `start`, `steer`, `cancel`, `answer`. No new columns on `session_turns` or `session_requests` (they keep their own `authorId`).
- Server decides the actor: host passes `{ id: caller.id, kind }` (the existing `by: "user"` becomes the cause kind; the cause detail also stores `actor_id`, which is a JSON field, no schema change). Params never carry it.
- Events (same unit as the action row): `turn.cancel_requested` `{ session_id, turn_id, actor_id, actor_kind, reason_code }` when a cancel is accepted for a running turn (`markCancel`), `turn.steered` `{ session_id, turn_id, request_id, actor_id, actor_kind }`; `turn.cancelled` and `turn.started` gain `actor_id`/`actor_kind` read from the action row (`cancel`/`start`), `null` for a system cancel.
- Lifecycle table of a cancel (documents the existing machine, the new part is the recorded actor):

| State | Event | Next | Recorded |
|---|---|---|---|
| `pending` | cancel | `canceled` | `cancel` action, `turn.cancelled` with actor |
| `awaiting_input`, `awaiting_tool` | cancel | `canceled` | same |
| `running`, `awaiting_approval` | cancel | `cancel_requested` mark, then `canceled` at the worker | `turn.cancel_requested` now; `turn.cancelled` with the same actor later |
| terminal | cancel | unchanged (`changed: false`) | nothing |

- Stale event: a cancel on a turn that ended is a no-op and writes no action row (as `requestCancel` returns `changed: false`, `SessionCancel.ts:77-79`).

**Slice.** `core`/`event-bus` constants -> `sessions` `SessionCancel.ts`, `SessionQueue.ts`/steer service, repository port `ITurnActionRepository` -> storage table `EntitiesRecords.ts`-style entity and repository -> host `methods/Turns.ts` -> API (none; `turns.get` view optionally gets `cancelled_by`, **decision Q5**) -> app invalidation rows -> tests -> `docs/AGENT_SESSIONS.md`, `docs/EVENT_BUS.md`.

**Compatibility.** New table is created by `createSchema` in an existing store; older builds ignore it. Event additions are additive.

**Acceptance tests.** `a cancel in each state records one action with the caller` (table over the 4 rows above); `a second cancel records nothing`; `a steer records the author and emits turn.steered`; `turn.cancelled carries the actor of the cancel and null for a system cancel`.

### I8. Presence v2: person, session viewers, typing (M, wave 2)

**Problem.** Item 4 (corrected: presence exists).

**Design.**
- Keep `Presence` in memory (never stored, never in the event log). Entry becomes `{ client_id, person_id, visible, focused_session_id, typing_session_id, at, typing_until }`. `person_id` is the authenticated caller, **never a param**; `client_id` is bound to the caller on first report (a second caller reporting the same `client_id` is refused, closing the overwrite found in `Bindings.ts:526-528`).
- Lifecycles (one reducer in `packages/notifications/src/Presence.ts`, events are the reports):

| State | Event | Next |
|---|---|---|
| Absent | report | Present |
| Present | report | Present (refresh `at`) |
| Present | 45 s without report | Absent |
| Present | socket closed | Absent |
| Idle | report with `typing: true` | Typing (`typing_until = now + 5 s`) |
| Typing | report with `typing: true` | Typing (refresh) |
| Typing | report `typing: false` or 5 s without refresh | Idle |

- Delivery: a new stream `presence.watch { session_id }` (WS, scope `sessions:read`) that yields `{ kind: "snapshot", viewers: [{ person_id, client_id, focused, typing }] }` then `{ kind: "changed", ... }` deltas from an in-process hub in `Presence` (pub/sub by session). Per-subscriber `canView` check as the other watches. It has no cursor and no replay: a reconnect gets a new snapshot. Not routed through the bus (no `seq`, not durable); consequently **single process only**: viewers on another process are not seen. Accepted until the shared-engine decision (I12); if a multi-process deployment needs it, the PostgreSQL `NOTIFY` of I2 can carry presence (small payload) without storing it.
- `presence.set` params gain `typing: boolean` (optional, default false) and `focused_session_id` semantics unchanged; scope `notifications:write` kept (**decision Q6**: a new `presence:write` scope is cleaner).
- Notification routing (`osClientFor`) unchanged for single-person hosts; with I10 it filters by recipient `person_id`.
- App: composer reports `typing: true` at most every 3 s while typing; the chat header shows viewers and "X is typing". Reported text is never sent.

**Slice.** `notifications/Presence.ts` -> host `setPresence`, `watchPresence` -> protocol `Notifications.ts` + `Subscriptions.ts`, `Scopes.ts` row -> API `Bindings.ts`, `Watches.ts`, `Ws.ts` cleanup -> SDK stream -> app hook and header -> tests -> `docs/NOTIFICATIONS.md`, `docs/PROTOCOL.md`.

**Compatibility.** Additive optional field and a new method; old apps unaffected.

**Acceptance tests.** The state table above as one table test with an injected clock; `a client id bound to another person is refused`; `presence.watch yields a snapshot then deltas and hides sessions the caller cannot view`; `typing expires after 5 s without a refresh`.

### I9. Team approval inbox: eligible approvers and claim (L, wave 3)

**Problem.** Item 3a.

**Design.**
- Eligible approvers are **derived, not stored**: `eligibleApprovers(env, ask)` = people for whom `sessionAccess(..., Run)` is true on the root session (owner, project editors after I6). Listed by a new method `approvals.inbox` (scope `approvals:read`): the pending asks the caller is eligible for across sessions, with `claimed_by`, oldest first (a view over the existing `listWaiting`, which already scans visible sessions).
- Claim: new table `approval_claims(approval_id primary key, claimed_by, claimed_at, expires_at)`, one row per ask, compare-and-set. States and transitions:

| State | Event | Next | Rule |
|---|---|---|---|
| `unclaimed` | claim by eligible person | `claimed(p)` | insert wins once |
| `claimed(p)` | claim by `p` | `claimed(p)` | refresh `expires_at` |
| `claimed(p)` | claim by `q != p` | refused `approval_claimed` | until `expires_at` (default 5 min) |
| `claimed(p)` | release by `p`, or expiry | `unclaimed` | |
| `claimed` or `unclaimed` | ask settled | terminal | row deleted by the settle in the same unit |

- A claim is **advisory**: any eligible person may still answer (the existing single-answer compare-and-set `approvalAsks.close` stays the arbiter, `ApprovalAsks.ts:72-98`); an answer by a non-claimant while the claim is live is allowed and releases it (**decision Q7**: or refuse).
- Events: `approval.claimed`, `approval.released` `{ approval_id, session_id, tenant, actor_id }`; `approval.settled` gains `actor_id` (the answerer, from `answeredBy`) and `actor_kind`. App maps them to `keys.approvals`.
- Methods `approvals.claim`, `approvals.release` (scope `turns:run`: the answer scope).

**Slice.** `sessions` approvals service + port -> storage table + repository -> host `methods/Approvals.ts` -> protocol/API/SDK -> app approvals feature (`features/approvals/Approvals.ts`) -> tests -> `docs/AGENT_SESSIONS.md`, `docs/NOTIFICATIONS.md`.

**Compatibility.** New table, new methods, additive event fields.

**Acceptance tests.** The claim table as one table test; `two people claiming one ask give one winner` (race, PostgreSQL and libSQL); `an expired claim can be taken`; `a settle deletes the claim and carries the answerer`; `the inbox lists only asks the caller may run` (role table).

### I10. Notification recipients and per-person preferences (L, wave 3)

**Problem.** Item 3b and 3c; notifications are host-wide (`NotificationRecord` has no person; `markSeen`/`dismiss` mutate the shared row; preferences one file).

**Design.**
- New tables (no column on `notifications`): `notification_recipients(notification_id, person_id, seen_at, dismissed_at)` primary key both ids, index `(person_id, seen_at)`; `notification_preferences(person_id, kind, channel, enabled)` primary key the first three. The `notifications` row stays the event fact; per-person state moves to `notification_recipients`. Rows made before are read as "every person, state from the old row" (a read-side fallback: no backfill).
- Recipients come from the rule: `NotificationRule` gains `recipients: (event, ctx) => Promise<readonly string[]>` with these resolvers: `owner` (session owner, today's behaviour), `eligible_approvers` (I9), `issue_assignee` and `issue_participants` (assignee and creator, minus the actor). Rule table additions (kinds are new `NotificationKind` members with fixed titles): `issue_assigned` (`issue.assigned` to the new assignee when a person, not the actor), `issue_commented` (`issue.commented` to assignee and creator, not the actor), `approval_needed` to every eligible approver. De-duplication key becomes `(kind, subject, person_id)`; the coalescing window per person.
- `notification.created` carries `recipient_ids` is **not** put on the wire (ids of other people); instead one event per recipient: `{ notification_id, kind, session_id, recipient_id, os_client_id, tenant }`; `mayReceive` delivers it only when `recipient_id === caller.id` (fixes G3 for notifications).
- Presence routing (`osClientFor`) restricted to clients of the recipient.
- Preferences methods take the caller: `notifications.settings.get/set` read the caller's rows; the legacy JSON file is the default for a person with no rows.
- Events lost to a gap (I5) are stated per recipient only to the operator.

**Slice.** `notifications` package (rules, service, inbox, preferences) -> storage entities + repository -> host `methods/Notifications.ts` -> protocol (no shape change for `notifications.list`; `settings.*` semantic change) -> app inbox (unchanged calls) -> tests -> `docs/NOTIFICATIONS.md`.

**Compatibility.** The single-person host behaves as before (one recipient: the owner). Old client against new host: unchanged calls. New client against old host: preferences are shared (documented).

**Acceptance tests.** `recipient resolution table: rule x event -> people` (one table); `marking seen clears only the caller's row`; `a person's preferences do not change another's delivery`; `issue.assigned notifies the assignee and not the actor`; `a replay creates no second row per person`.

### I11. Event-type capability and app fallback (S, wave 3)

**Problem.** G12.

**Design.** `features` of `meta.info` gains `event_types: string[]` (the host's published `EventType` values). The app's `startBusInvalidation` subscribes to the intersection of its table and the host's list; for a type group the host does not publish (issues on an old host) it keeps the slow poll (`useIssues` 60 s). A host without the field is treated as "unknown": poll stays.

**Slice.** protocol `Views.ts` `Features` + `Meta.ts` -> host `Meta` -> SDK type -> app `useBusInvalidation.ts`, `useBoard.ts` -> tests -> `docs/PROTOCOL.md`.

**Acceptance tests.** `an old host without event_types keeps the board poll`; `a host that lists issue.* turns the poll off`.

### I12. Shared engine, `engine_id`, repo paths and handoff: design record (M, wave 4)

**Problem.** Item 5. A shared database replicates rows, not files: a session steered by person B still runs where its folder and credentials are.

**Deliverable (no production code).** `docs/specs/<date>-shared-engine-handoff-design.md` with: engine identity (`engines(engine_id, tenant, name, last_seen_at)`), `engine_repo_paths(engine_id, project_repo_id, path)`, session placement as a new table `session_engines(session_id, engine_id)` (no column on `sessions`), the handoff lifecycle `session_handoffs(id, session_id, from_engine, to_engine, requested_by, state, created_at, expires_at)`:

| State | Event | Next |
|---|---|---|
| `requested` | accept by target engine | `accepted` |
| `requested` | reject, cancel by requester, expiry | `rejected`, `cancelled`, `expired` |
| `accepted` | folder synced and first turn claimed | `completed` |
| `accepted` | failure or timeout | `failed` (placement unchanged) |

events `session.handoff_requested/accepted/completed/failed` (ids only), credentials rule (a turn always runs with the credentials of the engine that runs it, never the steering person's), and how `turns.follow` and presence behave with several engines (G10). Depends on I6 and I7 for who may steer.

### I13. Measurement and consolidation (M, wave 4)

Builds the benchmark of section 10 on the improved bus (a script under `scripts/` that prints a line per step with elapsed seconds and a `STALE:` timeout, per AGENTS.md), writes `docs/specs/reports/<date>-events-bus-measurement.md`, and moves the how-it-works text of items I0 to I11 into `docs/EVENT_BUS.md`, `docs/NOTIFICATIONS.md`, `docs/ISSUES.md`, `docs/PROJECTS.md`, `docs/PROTOCOL.md`; this spec's status then says what was built. `bun run docs:check` must pass.

## 7. Waves and file ownership

| Wave | Tracks (parallel) | Exclusive files |
|---|---|---|
| 1 | **T-const** I0 first, merged alone, then released | `packages/event-bus/src/Types.ts`, `repositories/Emit.ts`, `features/events/useBusInvalidation.ts` and `features/events/invalidation/*`, `tests/event-bus/Types.test.ts` |
| 1 | **T-pg** I1 then I2 | `packages/storage/src/StoredBus.ts`, `EventWake.ts`, `repositories/EventLog.ts`, `packages/storage-mikro-postgres/*`, `packages/event-bus/src/Consumer.ts` (reader part), `tests/event-bus/StoredBus*`, new PostgreSQL tests |
| 1 | **T-cov** I3 | `repositories/Projects.ts`, `repositories/Requests.ts`, `tests/guards/EventCoverage*`, `tests/guards/event-coverage.json`, `tests/storage/*` for those repositories |
| 1 | **T-issue** I4 | `repositories/Issues.ts`, `features/board/*`, `docs/ISSUES.md`, `tests/sessions/Issues*`, `tests/app/Board*` |
| 2 | **T-gate** I5 | `packages/host/src/methods/Events.ts`, `apps/agent-harness-api/src/EventsStream.ts`, `packages/protocol/src/Scopes.ts` (event scope table), `packages/notifications/src/Service.ts` (onGap only), `packages/webhooks/src/Service.ts` (onGap only) |
| 2 | **T-access** I6 | `packages/sessions/src/Access.ts`, `services/Support.ts` and the other session services' access calls, `repositories/Sessions.ts`, `apps/agent-harness-api/src/Watches.ts`, `Streams.ts` (`canSee`), `host/methods/Notifications.ts` (`visibleTo` only). T-gate must not edit `Watches.ts`/`Streams.ts`. |
| 2 | **T-actor** I7 | `services/SessionCancel.ts`, queue/steer services, new `turn_actions` entity and repository, `host/methods/Turns.ts`, `repositories/Turns.ts` (announce only) |
| 2 | **T-presence** I8 | `packages/notifications/src/Presence.ts`, `Ws.ts` presence cleanup, `Bindings.ts` presence rows, new `presence.*` protocol file, app presence hook |
| 3 | **T-approve** I9 | sessions approvals service, `repositories/ApprovalAsks.ts`, new `approval_claims`, `host/methods/Approvals.ts`, `features/approvals/*` |
| 3 | **T-notify** I10 | `packages/notifications/src/{Rules,Service,Inbox,Preferences}.ts`, `repositories/Notifications.ts`, new tables, `host/methods/Notifications.ts` (except `visibleTo`), `features/notifications/*`. Starts after T-approve exports `eligibleApprovers`. |
| 3 | **T-cap** I11 | protocol `Views.ts` `Features`, host Meta, `useBusInvalidation.ts` (the subscribe part) |
| 4 | **T-design** I12, **T-measure** I13 | new spec file; `scripts/`, `docs/*` consolidation |

Within wave 3, T-notify's recipient table and T-approve's claim table are separate entities; the shared seam is the exported `eligibleApprovers` function and the `approval_needed` rule resolver.

## 8. Risks

| Risk | Mitigation |
|---|---|
| G1 is real and fix adds latency | proof test first; hole wait only when a hole exists; column alternative held back (I1) |
| I6 touches 23 call sites | one resolver, a ratchet guard on direct policy calls, off by default |
| Event volume grows with new types (queue, issues) | ids-only payloads; I13 measures events per second and refetch amplification; debounce already joins bursts |
| `LISTEN` unavailable behind a pooler | polling fallback is kept; documented |
| Per-recipient `notification.created` multiplies events | one event per recipient only for rules with several recipients; measured in I13 |
| Merge conflicts on `Types.ts`, `useBusInvalidation.ts` | I0 lands first and splits the table; file ownership above |
| Embedded PostgreSQL tests are slow or hang | run in background with a log, per-step elapsed lines, a `STALE:` timeout (AGENTS.md); one `bun test` at a time |
| Typing and presence mistaken for durable | explicit "not stored, not in the log, single process" statement in docs and tests |

## 9. Deliberately not done

- **No SpacetimeDB** as system of record or as a projection in this plan. The evaluation's options C (store) and D (direct client writes) stay rejected; B (read-only projection) waits for the criteria below.
- **No direct client writes.** Every change goes API -> host -> repository; the actor is always the authenticated caller, never a parameter.
- **No payload-carrying events.** Events stay ids-only; clients refetch. No client-side patching from events.
- **No generic event framework or second emitter**: everything uses `@agent-harness/event-bus` and `emitEvent`.
- **No coalescing of several log rows into one issue event**, no `issues.watch`, no new `watch` per domain: `events.subscribe` is the one stream.
- **No presence in the log** and no cross-process presence until a multi-process deployment needs it.
- **No change to `turns.follow` transport** (G10), no broker.
- **No hard claim lock** on approvals; no escalation or delegation chains.
- **No schema column additions** on existing tables; no `SCHEMA_VERSION` bump.
- **No guarded text changes** (prompts, tool descriptions, notes, meter line): the evidence gate is untouched.

## 10. When to reconsider the SpacetimeDB read-only projection spike

Reconsider only after I1 to I10 are built and I13 has measured the improved bus, and only when at least one **measured** gap below holds with the licence position cleared (the spike gates of the evaluation, section 6, then apply). Values are starting points to tune.

| Measured on the improved bus | Reconsider when |
|---|---|
| Commit-to-render latency of an issue or approval change seen by a second user, PostgreSQL with `NOTIFY` | p95 over 250 ms at the team size we target (say 20 concurrent users) and the cause is the refetch round trip, not the database |
| Refetch amplification: bytes and queries per event per subscriber (`changeOf` re-reads, app invalidations) | database CPU or p95 API latency degrades measurably with 20 users and 5 events/s per user, after debounce tuning |
| Event throughput of one log | sustained over 500 events/s with consumer lag over 1 s, or `events` write contention visible in `pg_stat` |
| Offline-first edits (tasks, comments, approval answers) | a product requirement exists for edits while disconnected with conflict merge; the bus plus compare-and-set cannot meet it |
| Client count | more than a few hundred concurrent subscriptions per host where per-subscriber `canSee` reads dominate |

Not reasons: "it would be nicer", missing LISTEN/NOTIFY (built here), missing presence or roles (built here).

## 11. Open questions for the user

- **Q1** Is a team (more than one person) deployment a goal for the next release? If not, waves 3 and 4 can wait; waves 1 and 2 are valuable for one person with several windows.
- **Q2** G1: accept the bounded gap wait (3 s) or prefer the stricter `xid` column on `events` (new column on an old table, a `SCHEMA_VERSION` bump)?
- **Q3** Should `session.deleted` tombstones reach project members (adds `project_id`), or only the owner as today?
- **Q4** Are new notification titles outside the evidence gate (checked: not listed in `tests/guards/evidence-gate.json`), or do you want a benchmark report for them?
- **Q5** Should `turns.get` expose `cancelled_by` and `started_by` on the wire (needs a view field)?
- **Q6** New scope `presence:write` instead of reusing `notifications:write`?
- **Q7** Claim on an approval: advisory (any eligible person may still answer) or exclusive until expiry?
- **Q8** Is a webhook an operator-level subscriber (sees every event of the tenant) in a team host (G11)?
- **Q9** Keep libSQL/SQLite as the desktop store and PostgreSQL only for the team host, so the PostgreSQL-only items (I1, I2) never apply on desktop?

## 12. Not verified

- G1 and the 2c per-type scope leak are reasoned from the code, not run.
- Whether a unique index on `(tenant, project_id, number)` exists for issues.
- How the PostgreSQL adapter can hand `url` and `schema` to a dedicated listener (I2).
- Whether the demo backend (`apps/agent-harness-app/src/demo`) needs the same new types (it publishes a `MemoryBus`; `tests/app` use it) and `docs:check` impact of new docs.
- Whether a rule for `webhook.delivery_failed` exists in notifications (the EVENT_BUS_PLAN says so; `Rules.ts` has none).
- Engine-level concepts for I12 were not searched.
