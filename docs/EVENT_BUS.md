# Event bus

`@agent-harness/event-bus` (`packages/event-bus`) is the host's one stream of "something changed" events: a typed envelope, a topic matcher, the `Bus` interface, an in-memory bus (`MemoryBus`) and a durable consumer runner. The design and the phases are in [specs/EVENT_BUS_PLAN.md](specs/EVENT_BUS_PLAN.md).

Built so far: phases E0 (the package: no dependency, web standards only), E1 (`StoredBus` in `@agent-harness/storage`, the only package that imports it) and E2 (the host publishes; the watches are views over the bus). Since then the gaps of the [events and pub/sub plan](specs/2026-12-14-events-pubsub-gaps-plan.md) (I0 to I11) are built and described below: type constants and provenance, PostgreSQL commit order and wake-up, event coverage, access by type, person and project, turn actions, presence, approval claims, per-person notifications and capability negotiation. The measured behaviour is in [the measurement report](specs/reports/2026-12-15-events-bus-measurement.md); the design of a shared engine (not built) is in [specs/2026-12-15-shared-engine-handoff-design.md](specs/2026-12-15-shared-engine-handoff-design.md).

## The envelope

`BusEvent` is the camelCase TypeScript record, `BusEventWire` the snake_case wire object ([AGENTS.md](../AGENTS.md) naming rule). Every field is one word today, so both have the same keys; `toWire` and `fromWire` keep the mapping explicit.

| Field | Meaning |
|---|---|
| `seq` | assigned by the log, starting at 1; 0 before the event is stored |
| `id` | unique, for de-duplication by consumers (a UUID by default) |
| `type` | dotted lower snake_case words: `turn.ended` |
| `source` | who published: `host`, `plugin:<id>`, `webhook:<subscription>` |
| `subject` | the ordering key (a session id, a job id, an approval id) or `null` |
| `time` | ISO 8601, UTC (the bus clock when omitted) |
| `data` | ids and small state only |

A publisher passes a `NewEvent` (no `seq`; `id` and `time` optional); `completeEvent` fills the defaults. A cursor that is older than the retention floor is a `BusGap` (`{ kind: "gap", floor, head }`, wire form `BusGapWire`, `isBusGap`, `gapToWire`, `gapFromWire`).

### Event types and payload rules

`EventType` (`src/Types.ts`) is the one home of the type strings; import it, never retype a literal. `externalEventType(name)` builds `external.<name>.received`, the type of an inbound webhook delivery (source `webhook:<name>`, `data` the body: [WEBHOOKS.md](WEBHOOKS.md)).

| Group | Types |
|---|---|
| browser | `browser.action_changed`, `browser.grant_changed`, `browser.login_wall_detected` (a page shows a login wall and waits for the person: `session_id`, `page_id`, `origin`, `epoch` = the page record revision; published by the browser automation repository when a page enters `awaiting_person`), `browser.person_resumed` (the person handed that page back, same `data`; a page closed or cancelled while waiting is not a resume). Ids and small state only, never page text. [BROWSER.md](BROWSER.md) |
| sessions | `session.created`, `session.updated`, `session.deleted`, `session.question_asked`, `session.approval_asked`, `session.hook_observed` |
| session summaries | `session.summary_stored` (a checkpoint summary row was stored: `session_id`, `timeline_id`, `summary_id`, `revision`, `tenant`, `owner_id`; subject the session id; published by the session summary repository in the transaction that adds the row; a `sessions:read` event) |
| session branch | `session.branch_switched` (a repo folder of a session was switched to another git branch; `session_id`, `repo`, `from`, `to`; null on a detached head) |
| git working tree | `git.working_tree_changed` (a stage, unstage, discard, commit or sync of a repo folder; `repo`, and `session_id` or `project_id` (with `workspace` or null) as the target of the call; scope `projects:read`) |
| forge pull request | `forge.pr_changed` (the host forge watcher read a watched pull request and its checks or threads changed; `repo`, `provider`, `number`, `revision` that only grows per watch; the first read sets the baseline and publishes nothing; scope `projects:read`) |
| forge issues | `forge.issues_changed` (the issue list of a repo changed; `repo`, `provider`, `revision`; scope `projects:read`; the type and the app invalidation exist, no host code publishes it yet; see docs/FORGES.md, "Events") |
| turns | `turn.started`, `turn.ended`, `turn.failed`, `turn.cancelled`, `turn.waiting`, `turn.activity_changed`, `turn.usage_changed` |
| turn changes | `turn_changes.recorded` (the end-of-turn snapshot is taken; `session_id`, `turn_id`, `files`), `turn_changes.undone` (the audit record of an undo; `session_id`, `turn_id`, `after`, `files`, `caller`) |
| jobs and assignments | `job.started`, `job.finished`, `job.failed`, `assignment.started`, `assignment.finished` |
| processes | `process.started`, `process.exited` (a process of the process or candidate tools of a session started or ended: `session_id`, `process_id`, `tenant`; subject the session id; published by the host, no storage unit) |
| timers | `timer.created`, `timer.updated` (a state or progress change, so a firing too: `fire_count` goes up) |
| approvals | `approval.asked`, `approval.settled` |
| approval claims | `approval.claimed`, `approval.released` |
| issues | `issue.created`, `issue.updated`, `issue.commented`, `issue.assigned` |
| project people | `project.people_changed` (`project_id`, `person_id`, `role` or null when removed, `change`: `added`, `changed` or `removed`, `tenant`; subject the project id; published by the project person repository, `remove` only when a row was deleted). Project repo changes (`addRepo`, `updateRepo`, `removeRepo`) publish `project.updated` |
| turn queue and steer | `turn.cancel_requested`, `turn.steered`, `turn_queue.changed` (`session_id`, `request_id`, `change`: `queued`, `withdrawn`, `promoted`, `edited`, `moved` (a queued message changed place), `dropped` or `taken` (applied into a running turn), `tenant`, `owner_id`; subject the session id; published by the request repository on add, a won move, a won edit while queued and a reorder) |
| subscription harnesses | `harness.availability_changed` (a harness changed availability state: `harness_id`, `state`, `previous_state` or null, `probe_id`, `tenant`; subject the harness id; host-wide, published by the host after a `harnesses.status` probe or the re-probe after a `harnesses.sign_in` terminal ended; needs `events:read` only) |
| memory | `memory.changed` |
| script tools | `script_tools.changed` (a script tool or a skill linked to one changed; `name`, `scope`, `op`; host-wide, no session or tenant filter beyond the host tenant) |
| tool groups | `tool_groups.changed` (a custom group was written or removed; `group_id`; host-wide, so no session or tenant, and delivered to every caller like the plugin events) |
| browser profiles | `browser_profiles.changed` (a browser access profile was written with changed content or removed; `profile_id`; host-wide, so no session or tenant, and delivered to every caller like the tool group events) |
| computer profiles | `computer_profiles.changed` (a computer profile was written with changed content or removed; `profile_id`; host-wide, so no session or tenant) |
| plugins | `ui_plugin.installed`, `ui_plugin.removed`, `ui_plugin.changed`, `plugin.enabled`, `plugin.disabled`, `plugin.audit` |
| embedding | `embedding.changed` (host-wide; data `model`, `dimensions`, `state`; published when a change of the embedding model ends) |
| system prompt | `system_prompt.changed` (host-wide; data `tenant` only; published when `system_prompt.set` or `system_prompt.reset` wrote a file) |
| plugin events | `plugin.<id>.<name...>` (at least one segment after the id), source `plugin:<id>`. Published by a plugin through `ctx.pluginEvents` (see "Plugin events service"). `data` is stamped with the host `tenant`: ids and small state only. Delivered host-wide in the tenant to callers (like `tool_groups.changed`). A four-segment type ending in `create`, `update` or `delete` is refused (it would forge a plugin data wake) |
| plugin data | `plugin.<plugin>.<collection>.<op>`, op `create`, `update` or `delete` (`pluginDataEventType`; four segments, so it never clashes with `plugin.enabled`). A wake for one change event: `data` is `tenant`, `plugin`, `collection`, `seq`, `scope_kind`, `scope_id`, ids only. Published after the commit of the write. Not host-wide: the host filter delivers it only in its tenant, and only to a caller that may read the scope. The record is read by `seq`: docs/PLUGIN_DATA.md, "Change events" |
| notifications | `notification.created`, `notification.seen`, `notification.hook_script_changed`, `webhook.delivery_failed` |
| host | `host.restarting` (`data`: `{ reason, pending_swap? }`; published by `host.drain` with `restart`, before the host stops: [SELF_EDIT.md](SELF_EDIT.md)). The swap supervisor's drain call publishes it; delivery is at-least-once and the cursor continues across the swap: the new engine's `events.subscribe` with `after` = the last seq seen returns the next events, no gap. A rolled-back swap is told to the user by the supervisor's notification (reason and outcome) |

The queue and steer types are published by the turn services and the request repository (table in Publishing). The issue types are published by the issue repository (see [ISSUES.md](ISSUES.md#events)). `emitEvent(unit, type, subject, data, options?)` takes `options.tenant` (the provenance tenant; the session is then not read) and `options.actor` (`{ id, kind }`, written as `actor_id` and `actor_kind` in `data`, never otherwise); `EventActorKind` is `person`, `agent` or `system`.

The coverage guard `tests/guards/EventCoverage.test.ts` requires every repository that writes to call `emitEvent` or be listed with a reason in `tests/guards/event-coverage.json`; the list may only shrink.

`data` carries ids and small state only: never message text, tool output or a secret. A subscriber that needs the content reads it by id.

## Topics

A `TopicFilter` is a list of patterns; an event matches when any pattern matches, and an empty filter matches nothing (`matchesAny`). `matchTopic(pattern, type)` compares dotted segments:

| Pattern | Matches | Does not match |
|---|---|---|
| `turn.ended` | `turn.ended` | `turn.started` |
| `turn.*` | `turn.ended`, `turn.failed` | `turn`, `session.turn.ended` |
| `session.**` | `session.created`, `session.turn.ended` | `session` |
| `**` | every type | |

`*` is exactly one segment. `**` is meaningful only as the last segment and matches one or more segments.

## The `Bus` interface

| Method | Behaviour |
|---|---|
| `publish(event, within?)` | appends the event. With a unit of work (`UnitOfWork`, an opaque object the package defines so it does not depend on storage) the append is tied to the commit: `MemoryBus` uses the unit's `afterCommit(fn)` when it has one (`afterCommitOf`), so a rolled-back unit publishes nothing |
| `subscribe(filter, { after?, signal? })` | an async iterable. With `after` it replays events with `seq > after`, then goes live; without it, live only from the call. When `after` is older than the floor it yields a `BusGap` first, then continues from the head. Aborting `signal` ends the iterator cleanly |
| `read(filter, after, limit)` | a page `{ events, floor, head }` of matching events with `seq > after`, at most `limit`, in order. It never fails on a gap: it starts at the floor |
| `head()` | the highest seq stored (0 when nothing was published) |

`floor` is the lowest seq a reader can still get. A cursor `after < floor - 1` has lost events.

## `MemoryBus`

The in-memory bus for tests and the demo backend. Options (`MemoryBusOptions`):

- `retention` (`Retention`): `maxEvents` and `maxAgeMs` (by event time). Applied on every publish and by `trim()`; dropping events raises the floor. `trimTo(floor)` forces a gap in a test.
- `now`, `sleep`: injectable clock and sleep.
- `consumerStore`: shared across "restarts" of the consumers of the bus (a `MemoryConsumerStore` by default).
- `faults` (`Faults`, also assignable at runtime): `drop`, `delay` (ms) and `duplicate`, each a predicate or function of the event. They act on delivery to subscribers only, never on the log, so `read()` always sees the truth. A dropped event leaves a hole the client detects through its cursor (the next seq is not cursor + 1) and repairs by reading from the cursor.

A subscriber holds a cursor, not a queue: it is woken on publish and reads at its own pace, so a slow one costs nothing and, if it falls behind the floor, gets a gap instead of the lost events. `consumer(name, filter, handler, options)` runs a durable consumer on this bus.

## Durable consumers

`runConsumer(bus, store, name, filter, handler, options)` (also `MemoryBus.consumer`) returns a `ConsumerHandle` (`name`, `gaps`, `settled()`, `stop()`).

- Offset: the last handled seq is kept in a `ConsumerStore` (`loadOffset`, `saveOffset`, `appendDeadLetter`, `listDeadLetters`; `MemoryConsumerStore` is the in-memory one). A consumer with no stored offset starts at the head (`startAt: "head"`, default) or at the start of the log (`"start"`). The returned promise resolves once the starting offset is known, so nothing published after it is missed.
- Order and delivery: one event at a time in seq order; the offset is saved after the handler returns, so delivery is at least once (a crash between the two repeats that event). Consumers de-duplicate by `id`: the notification consumer by the row `ntf_<event id>` (plus a set of the last 1000 ids for an event that leaves no row, [NOTIFICATIONS.md](NOTIFICATIONS.md)), the webhook consumer by a `delivered` row of the same event id in the delivery log ([WEBHOOKS.md](WEBHOOKS.md)), so a redelivery after a handover or a lease takeover has no second effect.
- Retry: a failing handler is retried with backoff `retryDelaysMs` (default 50, 250, 1000, 5000 ms; the last entry repeats) up to `maxAttempts` (default 5).
- Dead letters: after the last attempt the event is stored as a `DeadLetter` (`id`, `consumer`, `seq`, `error`, `attempts`, `failedAt`) and the consumer moves on.
- Gaps: an offset older than the floor continues from the floor; the lost range is added to `gaps` and passed to `onGap`.
- Other options: `pageSize` (default 100), `sleep`, `now`.

## `StoredBus`

`createStoredBus(storage, options)` (`packages/storage/src/StoredBus.ts`, also exported from `@agent-harness/storage`) is the bus over the store: the same `Bus` interface and `consumer()`, on SQLite, libSQL and PostgreSQL. It depends only on the `IEventLog` port and a way to open a unit, so it is dialect neutral.

- Tables (snake_case): `events` (`seq` autoincrement, `id`, `type`, `source`, `subject`, `time`, `data`), `event_consumers` (`name`, `last_seq`, `owner`, `lease_until`, `updated_at`) and `event_dead_letters`.
- Publish: `publish(event, within)` with a `MikroSessionUnitOfWork` appends in that transaction and never commits it; the in-process wake-up runs after the commit, and a rolled back unit publishes nothing and wakes nobody. Without `within` the event goes into a write-behind buffer (arrival order kept, no seq until the flush) and the publish returns at once. One flush appends the whole buffer in one write unit (one lease, one commit) and then wakes the readers. A flush runs after `flushMs` (default 200, `0` = one flush per publish), at `flushEvents` buffered events (default 256), at once for an urgent type (`URGENT_BUS_EVENTS`: `turn.ended`, `turn.failed`, `turn.cancelled`, `turn.waiting`, `session.question_asked`, `session.approval_asked`, `approval.asked`, `approval.settled`; that publish resolves after the commit), on `flush()`, and in `close()`. `read`, `head`, `subscribe`, `trim` and consumers flush first, so a reader sees the own writes. A failed flush keeps its batch (it was rolled back, so a retry appends it once), logs a `notice` line and retries once on a timer; the next publish or flush rethrows if that fails too. A crash loses at most the unflushed buffer (about 200 ms); the in-unit path is not buffered. `busBuffered` is the buffered count on the `memory` line.
- Reading: `read` pages the log (head first, then the floor, then rows) and never fails on a gap. A subscriber holds a cursor and reads at its own pace: it is woken by in-process publishes and by one shared `head()` poll per bus (`pollMs`, default 1000), started by the first subscriber and stopped by the last or by `close()`. That poll is how a second process publishing to the same store reaches a subscriber: within about one poll interval.
- Retention: `maxAgeMs` (default 7 days) and `maxEvents` (default 100000), applied when the bus opens and every `trimEveryMs` (default one hour). The floor is the lowest seq held (`head + 1` when empty); `head` never goes backwards, even when every row was trimmed.
- Consumers: `bus.consumer(name, filter, handler, options)` keeps the offset in `event_consumers` and runs under a lease. A process takes the lease with a compare-and-set on the store clock (`leaseMs`, default 30 s), renews it every `renewMs` (default 10 s), advances the offset only while it is still the owner, and stops delivering when a renew or an advance reports the lease lost. A process that does not hold the lease retries every `renewMs`, so it takes over after the holder dies and resumes from `last_seq` (the event the old holder was handling may repeat). `stop()` and `close()` release the lease. Retry with backoff and dead letters (rows of `event_dead_letters`) are those of `runConsumer`; a `ConsumerStore` that offers `acquire`, `renew` and `release` (and a `saveOffset` that resolves false when the lease is lost) gets the same behaviour.
- A shared unit (SQLite and libSQL have one connection per process) is committed after a bus read only when no other work of it is pending.

Tests: `tests/event-bus/StoredBus.test.ts` runs `busContract` on it (libSQL by default, `STORAGE_URL=sqlite:` or a PostgreSQL URL for the others) and `StoredBusProcess.test.ts` publishes from a second process (`ProcessPublisher.ts`, also on PostgreSQL through the schema argument).

### Wake-up of other processes: LISTEN/NOTIFY (PostgreSQL)

On PostgreSQL `createStoredBus` passes the storage's `eventWake` to `StoredBusOptions.wake`. Every `append` runs `pg_notify('ah_events' or 'ah_events_<schema>', seq)` in its own transaction, so the notification is delivered at commit and never when the unit rolls back. One dedicated connection per bus listens on that channel and each notification wakes the readers, which re-read the log (the payload is not used and the hole wait above is untouched). A subscriber of another process is therefore woken in milliseconds. While the listener is healthy the head poll is only a safety net every `max(pollMs, 15 s)`. If the connection dies it is replaced with a growing delay, LISTEN is issued again and one wake follows to catch up; meanwhile the poll returns to `pollMs`. If the listener cannot start, a warning is logged once and the bus polls every `pollMs`. A pooler in transaction mode (PgBouncer) cannot keep a LISTEN and silently drops the notifications: point the store at the database directly or in session mode, otherwise delivery falls back to the safety poll. SQLite and libSQL have no listener and keep the `pollMs` poll (default 1 s). Tests: `tests/event-bus/StoredBusListen.test.ts`.

### Ordering and delivery guarantees

- Delivery is at least once: a subscriber or durable consumer may see an event again after a reconnect, a crash between the handler and the offset save, or a lease takeover. Handlers de-duplicate by event `id`.
- Each reader sees events in `seq` order. `seq` is the order of the numbers given, which on PostgreSQL is not always the commit order: a transaction that appended `seq` n can commit after one that appended n + 1.
- Holes are tolerated for 3 s. When a page has a gap in the seq numbers and the event after the gap is younger than `holeWaitMs` (option of `StoredBusOptions`, default `HOLE_WAIT_MS` = 3000), the reader delivers only the events before the gap, keeps its cursor before it (`read` returns a `head` that stops there) and reads again on the next wake or after 100 ms. If the late transaction commits, its event is delivered in order; once the event after the gap is older than the wait, the gap is a rolled-back seq and the cursor passes it. A rollback with later committed events therefore delays readers by up to `holeWaitMs`; a gap at the end of the log cannot be seen, and the late commit is then read normally. No column or lock is added (tests: `tests/event-bus/StoredBusOrder.test.ts`).

## Publishing

The host is the publisher (source `host`). Each repository write appends its event **in the same unit of work** (`MikroUnit`, through `unit.eventLog`), so the event exists exactly when the commit does: a rolled-back unit publishes nothing, and local readers are woken after the commit. Event data is snake_case, ids and small state only; the row itself is read by id by whoever needs it.

| Write (repository) | Event | `data` |
|---|---|---|
| session `add`, `save`, `move`, `setTitle`; `delete` | `session.created`, `session.updated`, `session.deleted` | `session_id`, `title?`, `project_id?` |
| turn `add`, `save`, `move`, `resolve`, cancel | `turn.started`, `turn.ended`, `turn.failed`, `turn.cancelled` | `session_id`, `turn_id`, `state`, `outcome?`; `turn.started` and `turn.cancelled` also `actor_id`, `actor_kind` (null for no actor) |
| a cancel accepted for a running turn (`markCancel`) | `turn.cancel_requested` | `session_id`, `turn_id`, `reason_code`, `actor_id`, `actor_kind` |
| a steer accepted for a running or waiting turn | `turn.steered` | `session_id`, `turn_id`, `request_id`, `actor_id`, `actor_kind` |
| a turn entering or leaving finalization | `turn.activity_changed` | `session_id`, `turn_id`, `state` (refresh `sessions.activity`) |
| a call added to an ended turn | `turn.usage_changed` | `session_id`, `turn_id`, `state` (refresh the usage reads) |
| a turn that starts waiting | `turn.waiting` | `session_id`, `turn_id`, `reason` (`approval`, `question`), `ask_id` |
| the journal commits a request for a person | `session.question_asked`, `session.approval_asked` | `session_id`, `turn_id`, `state`, `ask_id` |
| timer `add`, `move` | `timer.created`, `timer.updated` | `timer_id`, `session_id`, `status` (the state), `fire_count` |
| job `add`, `finish`, `markLost` | `job.started`, `job.finished`, `job.failed` | `job_id`, `session_id`, `status` |
| the same, for a job that started a sub-agent | `assignment.started`, `assignment.finished` | `session_id` (the child), `parent_session_id`, `job_id`, `status` |
| a process of a session starts or exits (host, no storage unit: `publishHostEvent`) | `process.started`, `process.exited` | `session_id`, `process_id` |
| approval ask `add`, `close` | `approval.asked`, `approval.settled` | `approval_id`, `session_id` (the root), `tool`, `decision?`; `approval.settled` also `actor_id`, `actor_kind` |
| a claim taken or refreshed, a claim released | `approval.claimed`, `approval.released` | `approval_id`, `session_id` (the root), `actor_id`, `actor_kind` (who claimed or released) |
| a probe whose state kind differs from the last one announced (host, no storage unit: `publishHostEvent`) | `harness.availability_changed` | `harness_id`, `state`, `previous_state`, `probe_id` |
| a memory change recorded | `memory.changed` | `memory_id`, `change`, `change_id`, `session_id` |
| a script tool change, or a skills registry change | `script_tools.changed` | `name`, `scope`, `op` |
| tool group `put`, `delete` (only when a row was removed) | `tool_groups.changed` | `group_id` |
| browser profile `put` (only when the content changed), `delete` (only when a row was removed) | `browser_profiles.changed` | `profile_id` |
| computer profile `put` (only when the content changed), `delete` (only when a row was removed) | `computer_profiles.changed` | `profile_id` |
| the host: UI plugins, plugin switches | `ui_plugin.installed`, `removed`, `changed`; `plugin.enabled`, `disabled` | `plugin_id`, `version` or `origin` |

Never message text, tool output or a secret: a subscriber that needs content reads it by id, and checks who may see it (an event names a session and says nothing of who may view it).

### Plugin events service

A plugin has no handle on the bus. It publishes and subscribes through `ctx.pluginEvents` (kernel gate in `packages/core/kernel/src/PluginEvents.ts`, host service in `packages/host/src/PluginEvents.ts`). The host calls `Bus.publish` only, so a plugin event takes the same path as any other: it needs no repository and no row in `tests/guards/event-coverage.json`. `tests/guards/PluginEventsOnlyService.test.ts` keeps plugin sources off the bus and keeps the plugin source and prefix spelling in their homes.

**Publish rules** (capability `events_publish`, unscoped; refusal is `capability_denied`):

| Rule | Refused when |
|---|---|
| own prefix | the type does not start with `plugin.<own id>.`, or has no segment after it, or has an empty segment |
| no wildcard | the type holds `*` |
| reserved id | the plugin id is `enabled` or `disabled` (it would forge `plugin.enabled`) |
| no forged wake | the type has four segments and the last is `create`, `update` or `delete` (`checkPluginEventType`) |
| host stamps | `data` holds `tenant`, `source`, `actor_id` or `actor_kind`; the host sets `source = plugin:<id>` and `data.tenant` |
| small JSON | `data` is not plain JSON, or is over 8192 bytes (`MAX_PLUGIN_EVENT_BYTES`) |

With a unit of work (`within`) the event is published after its commit: a rolled-back unit leaves nothing. Without one it is published at once.

**Subscribe rules** (capability `events_subscribe:<topic>`, one grant per topic). A requested topic must be equal to or narrower than a granted topic: a grant of `turn.*` covers `turn.started`, never `turn.**`. A topic never widens a grant. The grant is read for each event, so a revoke takes effect at once, and a plugin that unmounts is ended (swept every 2 s).

**`mayPluginReceive`** (`packages/host/src/PluginEventAccess.ts`) is the one table of what a plugin is told. An event is delivered only if all hold:

| Class | Rule |
|---|---|
| tenant | the event is in the host tenant (a foreign tenant is never delivered) |
| external | `external.*` (an untrusted webhook body) fails the tenant check and is never delivered |
| topic | the type matches a granted `events_subscribe` topic |
| per person | `notification.created`, `notification.seen`, `approval.*` and the self-edit approval pair (`PER_PERSON_TYPES`), and any event with a `recipient_id`, are never delivered |
| another plugin | `plugin.<other>.**` is delivered only when a granted topic names `plugin.<other>.` as literal segments; the plugin's own events need no naming |

Delivery is read-only: the handler gets a frozen copy (`seq`, `id`, `type`, `source`, `subject`, `time`, `data`), never the bus. A handler is not awaited: a throw or a rejected promise is counted (`handlerErrors`) and dropped. A gap (the cursor is older than the bus keeps) is skipped and counted (`gaps`); the plugin view has no gap shape. A bus that ends by itself is reopened up to 5 times from the last seen `seq`.

The plugin `capability-sample` is an example: it publishes `plugin.capability-sample.changed` and `plugin.capability-sample.note_added` and subscribes to `plugin.capability-sample.*` with exactly `events_publish` and `events_subscribe:plugin.capability-sample.*` (docs/PLUGIN_CAPABILITIES.md, "Proof: the capability sample").

### The watches are views over the bus

`sessions.watch`, `approvals.watch`, `jobs.watch`, `memory.watch` and `ui.watch` read `host.changes({ after?, signal? })`, a view that turns each event into the change a client knows (reading the row by id; a row that is gone is skipped, a `deleted` session is sent only in its recorded tenant, with its recorded owner retained for the subscriber check). The old mechanism is gone: no in-process announce, no 30 s timer, no poll mark, no outbox.

- **Cursor.** The cursor of every notification is the `seq` of its event (a positive integer, sent as a string), strictly increasing. `host.events` carries the bus head and is not replayable.
- **`after` on every watch.** A client resumes with the last cursor it saw and gets the later events once, in order. The former `<updated_at>|<id>` session cursor is refused as `invalid_params`.
- **Gap marker.** A cursor older than the retention floor gets one `{ kind: "gap", floor, head }` item (`WatchGap`), then the events from the floor. A client resyncs from a list. Nothing is dropped silently and nothing is truncated (no 200 item cap, no 1000 item buffer): a slow subscriber holds a cursor and reads at its own pace.
- **Late commits.** Delivery follows the log order, not `updated_at`, so a row committed late with an older time is still delivered.
- **Another process.** A second process writing to the same store through the repositories is heard within the bus wake-up interval (`pollMs`, default 1 s; see `StoredBus`), each event once, in order. Tests: `tests/host/ChangesView.test.ts` (the view), `tests/api/WatchBus.test.ts` (the watches), `tests/host/WatchSecondProcess.test.ts` with `WatchWriter.ts` (a second process creates, saves and deletes sessions and raises an ask while the host watches).

## Wire: `events.subscribe` and `events.read`

The log itself is on the wire (scope `events:read`; protocol `packages/protocol/src/methods/Events.ts`, host `IHost.events` and `readEvents`, API `EventsStream.ts`, CLI `agha events tail`):

- **`events.subscribe { types, after? }`** (websocket). `types` is a list of topic patterns (1 to 32; `*` one word, `**` the rest, as in Topics above). Each notification is the envelope `{ seq, id, type, source, subject, time, data }` (snake_case, ids and small state only) or `{ kind: "gap", floor, head }`, and its cursor is the event's `seq` as a string (the head for a gap), never empty. With `after` the matching events after that seq are replayed once, in order, then live (`after` is a positive integer as a string, and "0", the start of the log, which is the head of an empty one); without it the stream is live only and the subscribe result's cursor is the bus head, so a client that has seen no event can still resume. An `after` older than the floor gives one gap item, then the events from the floor. A bad `after` or `types` is `invalid_params`.
- **`events.read { types, after = 0, limit = 100 }`** (REST `GET /api/v1/harness/events` with repeated `types`, and websocket): a page `{ events, floor, head }` of at most `limit` (1 to 500) events with seq above `after`, in order. It never fails on a gap: it starts at `floor`. Continue with `after` set to the last seq.
- **Who sees what.** The internal bus remains shared; `events.read`, `events.subscribe` and the domain change view require producer-recorded `data.tenant` to match the resource Host. Repository facts capture the session tenant and `owner_id` through the existing transactional append; deletion captures them before removing the row and emits no tombstone for an unknown id. Session facts additionally require a current row in that Host tenant and the caller's `canView`; a `session.deleted` tombstone goes to its recorded owner and, when the session was bound to a project (the tombstone carries `project_id`), to the members of that project under a policy with project roles (`isProjectMember`); an unbound session's tombstone stays with its owner. Project facts require current project access; a `project.deleted` tombstone goes to its recorded owner only. A notification event (`notification.created`, `notification.seen`) that names a `recipient_id` goes to that person only, an operator included, and is checked before the session view. Host announcements record the Host tenant. Notification producers resolve tenant from their session; unknown or sessionless notification authority stays private. `events.read` scans past hidden facts to fill a page.
- **Unknown provenance.** Old sensitive facts without recorded tenant, arbitrary sessionless facts without tenant, and raw `external.*` hook payloads are withheld from these client views. An inbound body cannot assert authority by containing a `tenant` key; it remains available to internal hook consumers unchanged. Explicit deployment-global metadata is limited to `ui_plugin.installed|removed|changed` and `plugin.enabled|disabled` without tenant; a stamped foreign tenant is still refused. Scoped sessionless Host facts with matching tenant are visible to admitted callers with `events:read`. The internal bus and its trusted publishers are not an authentication boundary. No table or envelope migration is needed: provenance uses existing event JSON. Cursors, floor, head and gap markers remain global log positions and can reveal aggregate activity; they do not expose hidden payloads.
- **Scope by type.** `events:read` alone is not enough: for each type a pattern can match, the caller's token also needs the scope of that type (`EVENT_TYPE_SCOPES` in `packages/protocol/src/Scopes.ts`: `issue.*` needs `issues:read`, `project.*` and `session.project_changed` `projects:read`, `session.*`, `turn.*`, `turn_queue.*`, `turn_changes.*` and `assignment.*` `sessions:read`, `approval.*` `approvals:read`, and so on; `host.restarting` and the plugin metadata need `events:read` only).
- **Fail closed.** An event with no session and no project is told only if it is one of the deployment-wide types (`DEPLOYMENT_WIDE`: the plugin metadata and `host.restarting`), to the `owner_id` it names and to an operator; an event whose provenance is unknown is withheld.
- **Consumer gaps.** When a durable consumer's offset is older than the floor it continues from the floor and its `onGap` hook runs. The notification consumer turns a gap into one `events_lost` notification for the operator (id derived from consumer and first lost seq, so a restart does not repeat it); the webhook consumer writes a dead delivery `gap:<from>..<to>` in the subscription's delivery log.
- **Slow or revoked clients.** Every subscription reads the log at its own pace, so a slow client never delays another. The API checks the token again every `revalidateSeconds` (default 60, `docs/API_SERVER.md`): a token that was revoked, expired, changed authority, or no longer matches the Host tenant ends every subscription of its socket, `events.subscribe` included, with `closed: access_lost` and the close code 4401 (re-authenticate). `turns.follow` and the watches get the same check.
- **Tests.** `tests/api/Events.test.ts` (paging, patterns, per-caller filtering, replay, head cursor, gap, scope, a token revoked mid-stream), `tests/cli/EventsTail.test.ts`.

## Contract suites for another implementation

`tests/event-bus/BusContract.ts` exports `busContract(name, makeBus)`: the cases every `Bus` must pass (seq and head, filters, replay, gap, bounded reading, abort). `makeBus` returns a `BusHarness` (`bus`, optional `trimTo` to force the floor, optional `close`). `tests/event-bus/Consumer.test.ts` exports `consumerContract(name, makeWorld)` for a bus plus `ConsumerStore` (a `ConsumerWorld`: `bus`, `store`, optional `trimTo`). A new implementation calls both from its own test file, as `tests/event-bus/MemoryBus.test.ts` does for `MemoryBus`:

```ts
import { busContract } from "./BusContract";
import { consumerContract } from "./Consumer.test";

busContract("MyBus", async () => ({ bus: new MyBus() }));
consumerContract("MyBus", async () => ({ bus, store }));
```

## Desktop app

The app reads the host through one bus subscription and polls nothing for an event the catalogue has (`apps/agent-harness-app/src/features/events/useBusInvalidation.ts`, mounted once in the shell).

- **One table, split by domain.** `INVALIDATES` (`features/events/invalidation/index.ts`) joins the fragments of `sessions.ts`, `projects.ts`, `issues.ts`, `approvals.ts`, `automation.ts` and `browser.ts`; each maps an event type to the query keys it makes stale (sessions with the queue and the transcript, projects, issues, approvals and claims, usage, the sub-agent tree, the subagents, memory). Every `EventType` member is in the table or in `NO_UI_EFFECT` (`tests/app/BusRefresh.test.ts`). The subscribe asks for the types of the table; the types of a domain whose members are all mapped collapse to `<domain>.*` (the wire allows 32 patterns).
- **Capability negotiation.** `meta.info` `features.event_types` lists what the host publishes. The app subscribes to the intersection of its table and that list and reads the list with `useHostPublishes(domain)`: against a host that publishes `issue.*` the board does not poll; against an older host (no field, or a failed call: unknown) it keeps the slow poll (`ISSUES_FALLBACK_POLL_MS`, 60 s). See [PROTOCOL.md](PROTOCOL.md).
- **One debounce.** The keys of a burst are joined and invalidated once, after `busTiming.debounceMs` (200 ms) of quiet. `project.worktrees_changed` and `task_folder.changed` that carry a `project_id` use a longer window (`busTiming.worktreeDebounceMs`, 500 ms) and name only the workspaces, workspace status and branches of that project (`task_folder.created` and `task_folder.removed` do the same, plus the project summaries, and the sessions for a removal); without a `project_id` they keep the broad `projects` key. While the window is hidden the keys are only marked stale (`refetchType: none`) and the active queries refetch once when it is visible again (`VisibleInvalidate.ts`). No screen invalidates by itself on an event; `ChatScreen` refreshes only what its own action needs (the stored turns, the queue and the session list).
- **`after`.** The first open reads the head with `events.read`, subscribes `after` it, and looks once at everything (what was fetched before the head was read), so a commit between the first read and going live is replayed, not lost. A reopen after a failure resumes after the last seq the stream delivered, with a growing pause (`busTiming.firstPauseMs` to `longestPauseMs`).
- **`gap` and `reconnected`.** A `gap` item (older than the retention, or a full queue) and the SDK's `onReconnected` invalidate everything the hook covers.
- **`host.restarting`.** The host publishes it just before it is replaced by an updated one (`EventType.HostRestarting`). The app subscribes to it with the other types and marks the handover pending; when the stream then ends it waits for the new endpoint, resumes after the last seq it saw and looks at everything (docs/SELF_EDIT.md, "Client rebinding").
- **No polls.** `approvals.waiting`, `sessions.children`, `sessions.subagents` and `turns.queue.list` are read once and again only on an event or an action: an open chat at rest asks the host nothing. The MCP connecting state and the slots keep their own refresh: the catalogue has no event for them. The board polls only against a host that does not publish `issue.*` (above).
- **A failed `turns.follow`** clears the live view (the stored turn is shown) and keeps the message for a toast.
- **Tests.** The demo backend has the real contract and fault injection (`demo.faults`): `tests/app/BusRefresh.test.ts` (table, burst, `after`, gap, dropped connection), `tests/app/Follow.test.ts`, and `tests/app/BusRestUi.tsx` (no repeated reads at rest, a failed feed).

## Notifications

The `notifications` package turns `turn.waiting`, `turn.ended`, `turn.failed`, `turn.cancelled` and the issue events `issue.assigned` and `issue.commented` into one `notification.created` per recipient (`notification_id`, `kind`, `session_id`, `recipient_id`, `os_client_id`; delivered only to `recipient_id`) and a mark-seen or dismiss into `notification.seen` (also with `recipient_id`), with presence deciding which one window shows the OS notice. Rules, channels, preferences, de-duplication, presence, the methods and the app inbox are in [NOTIFICATIONS.md](NOTIFICATIONS.md).

## Presence

Presence (which window shows the OS notice, who views or types in a chat) is **never stored and never on the bus or in the event log**: it is in the memory of one server process, expires on silence and is read through `presence.set` and `presence.watch` ([NOTIFICATIONS.md](NOTIFICATIONS.md)). The events that depend on it carry only the result (`os_client_id` of `notification.created`).

## Self-edit approval

A promotion the policy cannot approve on its own (docs/SELF_EDIT.md, "Approval") publishes `self_edit.approval_requested` (`approval_id`, `sha`, `gates`, `cost_usd`, `protected_touched`, `diff_stat`, `reasons`; ids and small state only, no subject). The notification rule table turns it into a `self_edit_approval` notification, and the app shows the proof summary as a card. The card answers with the wire method `notifications.answer_self_edit` (`approval_id`, `decision`: `approve` or `reject`; scope `notifications:write`), which publishes `self_edit.approval_answered` (`approval_id`, `decision`); the waiting script reads that event. The type strings are `EventType.SelfEditApprovalRequested` and `SelfEditApprovalAnswered`.

## Webhooks

Outbound webhooks are durable consumers `webhook:<subscription id>` of this bus; inbound ones publish `external.<name>.received` (source `webhook:<name>`) on it. See [WEBHOOKS.md](WEBHOOKS.md). A `webhook.delivery_failed` event (`subscription_id`, `seq`, `attempts`; source `plugin:webhooks`) tells of a parked delivery or a switched-off subscription.

## Review problems and the tests that prove them

The plan (docs/specs/EVENT_BUS_PLAN.md) lists nine problems in the old event path (section 1) and nine done-when items (section 5). `tests/event-bus-proof/Problems.ts` holds the test of each (`PROBLEM_TESTS`, `DONE_WHEN_TESTS`); `tests/event-bus-proof/Problems.test.ts` checks that every file holds its exact title.

| Problem | Test file | Test name |
|---|---|---|
| 1 | `tests/api/WatchWs.test.ts` | a socket dropped %s resumes: every event once, in order, one reconnected |
| 1 | `tests/client-sdk/Resume.test.ts` | is called once per re-subscribe, never for the first, with the head the subscribe answered |
| 1 | `tests/api/WatchBus.test.ts` | memory.watch: resuming after a cursor replays only the later change |
| 2 | `tests/client-sdk/Resume.test.ts` | a gap is delivered even at a cursor already seen, and the next resume is after its head |
| 2 | `tests/api/WatchWs.test.ts` | a cursor below the retention floor is one gap, it survives a resume, and the stream goes on after the head |
| 3 | `tests/client-sdk/Resume.test.ts` | an empty cursor does not move the resume point; a gap moves it to its head and never back |
| 3 | `tests/api/WatchWs.test.ts` | live: every event once, in order, with a positive cursor |
| 4 | `tests/app/BusRefresh.test.ts` | the first subscribe passes `after` the head, and a commit between the read and the subscribe is seen |
| 5 | `tests/api/WatchBus.test.ts` | sessions.watch: a deleted session reaches a subscriber that never saw it, and `after` replays the missed events once, in order |
| 5 | `tests/api/WatchBus.test.ts` | a turn that starts waiting is pushed live on approvals.watch as a `turn` raised event |
| 5 | `tests/api/WatchWs.test.ts` | its writes reach an events.subscribe of this API in order |
| 6 | `tests/api/WatchBus.test.ts` | more than 200 sessions are all reported |
| 6 | `tests/client-sdk/Resume.test.ts` | a slow consumer gets one gap instead of an unbounded backlog, and the stream goes on |
| 6 | `tests/api/WatchWs.test.ts` | a bounded queue becomes a gap and the newest event is not lost |
| 7 | `tests/app/BusRestUi.tsx` | the finished turn is shown as finished, not as running |
| 8 | `tests/app/BusRestUi.tsx` | a chat with sub-agents, at rest for many debounce periods, repeats no read the polls used to make |
| 8 | `tests/app/BusRefresh.test.ts` | a burst is one invalidation with the union of the keys |
| 9 | `tests/api/WatchWs.test.ts` | a server that closes the subscription as lagged is resumed after the cursor it names: nothing lost |
| 9 | `tests/event-bus/StoredBusProcess.test.ts` | events another process publishes reach a subscriber in order within two poll intervals |
| 9 | `tests/app/DemoBus.test.ts` | the stream ends with a transport error and a new subscribe with after=last loses nothing |

| Done-when item | Test file | Test name |
|---|---|---|
| 2 | `tests/api/WatchWs.test.ts` | a socket dropped %s resumes: every event once, in order, one reconnected |
| 2 | `tests/api/WatchWs.test.ts` | a socket cut after the first event resumes to the same feed, once, with a positive cursor |
| 3 | `tests/event-bus/StoredBusProcess.test.ts` | events another process publishes reach a subscriber in order within two poll intervals |
| 4 | `tests/app/BusRestUi.tsx` | a chat with sub-agents, at rest for many debounce periods, repeats no read the polls used to make |
| 5 | `tests/webhooks/Service.test.ts` | sends a signed delivery with the Standard Webhooks headers |
| 5 | `tests/webhooks/Service.test.ts` | retries a failing endpoint on the schedule, then dead-letters and publishes delivery_failed |
| 5 | `tests/webhooks/Service.test.ts` | refuses a private URL on create |
| 5 | `tests/event-bus-proof/Item5InboundRefusals.test.ts` | item 5: $name is verified as $ok |
| 6 | `tests/api/Notifications.test.ts` | a waiting approval is one inbox row and one notification.created naming the one visible client |
| 6 | `tests/api/Notifications.test.ts` | a client with the chat focused: no row and no notice |
| 6 | `tests/app/NotificationsUi.tsx` | the badge shows the unseen count and clears on a notification.seen of another client |
| 7 | `tests/event-bus/StoredBus.test.ts` | two buses on one store run one consumer; the other takes over when the holder closes |
| 7 | `tests/event-bus/StoredBus.test.ts` | a consumer that lost its lease cannot advance the offset |
| 7 | `tests/api/WatchWs.test.ts` | a slow client and a dropped one see the same events in the same order |
| 7 | `tests/api/WatchWs.test.ts` | the stream ends with access_lost and the socket closes with 4401 |
| 7 | `tests/event-bus-proof/Item7TwoApprovers.test.ts` | item 7: two clients answering one approval differently give one success and one already settled |
| 8 | `tests/guards/NoNewDependency.test.ts` | every third-party dependency of every package.json is in the list recorded before the event bus work |

Item 8 (no new dependency) is `tests/guards/NoNewDependency.test.ts`, against `tests/guards/dependencies-recorded.json`. Item 1 is the first table. Item 9 is not a test of its own: `bun run test:guards` and `bun run docs:check` are the check.

## Project facts and local navigation

Project repositories publish EventType.ProjectCreated, ProjectUpdated and ProjectDeleted with `{ project_id, tenant, owner_id }`. Project rename facts may also carry `updated_at`; they omit actor identity and client operation IDs, which stay in the private receipt. A single projection in `packages/host/src/methods/Events.ts` strips `actor_id`, `actor_kind` and `operation_id` from host-sourced ProjectUpdated facts after current authorization, covering previously stored rename events in public reads, live subscriptions and replay. It leaves the stored log, event IDs, sequence/cursor data, other payload fields and unrelated sources/types unchanged. Session membership changes publish EventType.SessionProjectChanged with `{ session_id, project_id, previous_project_id, workspace }`; a null resulting project and workspace means unbound. These facts commit in the same transaction as their rows. `parseProjectFact(type, data)` validates unknown payloads. Project deletion publishes one unbind fact per removed membership and one project-deleted fact.

Workspace facts are `EventType.TaskFolderCreated` (`task_folder.created`), `TaskFolderRemoved` and `TaskFolderChanged`. Created and Changed carry `{ project_id, name, repos, branches, phase }`, where `branches` maps each repo name to its branch (null for a folder repo). Removed carries `{ project_id, name }` and an optional `phase`. `parseTaskFolderFact(type, data)` narrows unknown data and returns null when it is malformed. There is no database transaction for a workspace, so the service publishes after the filesystem and git work settles: never before, never on rollback, and Removed only after success. A publish failure does not fail the operation. `EventType.ProjectWorktreesChanged` (`project.worktrees_changed`, data `{ project_id }`) says the git worktrees of a project changed outside the app; the host publishes it from a watcher on the git admin folders, never from its own create or remove. The host adds `tenant`; `events.read` and `events.subscribe` then check project access by `project_id`, like the project facts.

StoredBus log operations use a short transaction serialized by the storage unit. While a shared caller transaction is pending, readers wait for commit or rollback outside the writer queue. They cannot see staged rows or commit unrelated caller work. Abort/close removes settlement waits; failed commit does not release readers as though it succeeded.

EventType.UiWorkspaceNavigationRequested is an app-local MemoryBus command, rejected by StoredBus. The app installs its live-only subscriber before producers, validates command payloads, deduplicates request IDs and cleans up on teardown. Local layout transitions stay with the navigation owner. Host replay invalidates current query snapshots; it never repeats user navigation. The central app invalidator includes projects and issues in initial/gap/reconnect refresh, and refreshes projects, sessions/root, tree and issues for project deletion or membership changes.
