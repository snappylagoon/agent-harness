# Event bus, notifications and webhooks

Status: E0 built (the `event-bus` package with the envelope, `EventType`, `matchTopic`, `Bus`, `MemoryBus` and the consumer contract: docs/EVENT_BUS.md); E1 built (the `events`, `event_consumers` and `event_dead_letters` tables, `StoredBus` with retention, head polling and lease-based durable consumers); E2 built (the repositories append the section 7 events in their own unit of work, the host owns the bus, and the five watches are views over it with seq cursors, `after` everywhere, a gap marker and no truncation; `announceStoreChange`, the 30 s timer and the poll mark are deleted: docs/EVENT_BUS.md, Publishing); E3 built (`events.subscribe` and `events.read` on the wire and in the SDK with resume after the last seq, `reconnected`, a gap that survives a resume, a bounded queue and no `""` cursor, proven over a real WebSocket by tests/api/WatchWs.test.ts: drops, gap, lag, silence, abort, two clients, a second process, a revoked token); E4 built (the desktop app on the bus: one `useBusInvalidation` with `after`, `gap` and `reconnected` refetch and one debounce, the approvals, sub-agents, delegates and queue polls removed, a failed `turns.follow` falls back to the stored turn, and the demo backend on a `MemoryBus` with fault injection: docs/EVENT_BUS.md, Desktop app); E5 core and E5 wire and app built (the `notifications` package with rules, channels, inbox, preferences, presence and the service, the `notifications` table, the `notifications.*` and `presence.set` methods, the app inbox, badge and the one-client OS notice, the approval polling notice removed: docs/EVENT_BUS.md, Notifications); E6 built (outbound webhooks: the `webhooks` package mounted by the host, `webhooks.*` served by the API with the scopes `webhooks:read` and `webhooks:write`, signing, SSRF guard, retry, the delivery log and the Settings tab; docs/WEBHOOKS.md; the auto-disable alert is `webhook.delivery_failed`, which the E5 rules turn into a notification); E7 built (inbound webhooks: `POST /api/v1/hooks/<name>` verified by signature with a 5 minute window, the `webhook_seen_ids` table with a 24 hour TTL, a 64 KB body cap and the event `external.<name>.received`, `webhooks.inbound_*` and `agha webhooks inbound`; docs/WEBHOOKS.md, docs/NOTIFICATIONS.md and docs/EVENT_BUS.md final; the proof tests in tests/event-bus-proof that name a test for every problem and done-when item, and the item 8 test tests/guards/NoNewDependency.test.ts). Written 2026-12-10 after the review of the event path between the engine, the API, the SDK and the desktop app (the three reports `server`, `sdk` and `app` of that review are summarised in section 1).

## 1. Why

Today there is no event bus. `sessions.watch`, `jobs.watch`, `approvals.watch` and `memory.watch` are a **diff of database state**: a unit of work calls `announceStoreChange()` (no payload, in the process only, `packages/sessions/src/StoreChanges.ts`), and the host's `ChangeSource` (`packages/host/src/methods/Changes.ts`) re-reads the tables and sends the differences. Turn-level events exist only in `turns.follow`. The review found, from reading the code:

| # | Problem | Layer |
|---|---|---|
| 1 | A dropped socket resumes with `after` only if an event was already delivered, and only `turns.follow` and `sessions.watch` take `after`; the approvals, jobs, ui, host and memory watches lose events silently, and the SDK gives no "reconnected" signal | SDK, server, app |
| 2 | `feed.gap` is dropped on resume (the SDK drops any notification at or below its last cursor) | SDK |
| 3 | Most `*.watch` events carry cursor `""`; the SDK stores it and resumes with `after=""`, which replays nothing | SDK, server |
| 4 | The app subscribes without `after`: a result committed between its first read and the socket going live is lost | app |
| 5 | The session poll mark can pass a late commit; an unfiltered `sessions.watch` never reports a delete it has not shown; `approvals.watch` never pushes turn-level approvals live; a second process is seen only by a 30 s timer | server |
| 6 | Silent loss: the server buffer drops its oldest of 1000 changes without a marker, polls cap at 200 sessions, the client queue is unbounded | server, SDK |
| 7 | If `turns.follow` fails, a finished turn keeps showing as running | app |
| 8 | Polls where an event now exists (approvals every 3 s, one timer per `useDelegates` instance), and every session event invalidates every query | app |
| 9 | No test covers WebSocket `*.watch` end to end, resume, an empty cursor, a second process, the lag path, or the demo backend dropping a connection | tests |

One mechanism fixes all of them: a **durable event log with a cursor**, one subscribe call that replays from a cursor and then goes live, and one reconnect rule in the SDK. Webhooks and notifications are consumers of that log.

## 2. Decision

- **Pattern: transactional outbox plus an offset log.** Publishing writes a row to an `events` table in the same transaction as the state change, so a commit cannot succeed without its event. The row's autoincrement `seq` is the offset and gives a total order.
- **Not a broker.** One app with one store does not need Kafka or RabbitMQ and their operations. **Not an in-memory emitter** (it loses events on reconnect, restart and across processes: today's problem). **Not event sourcing** (state stays in the tables; events describe changes and serve as an audit trail).
- **No new dependency.** Only web standards: WebSocket, `fetch`, `crypto.subtle`, `AbortSignal`, `TextEncoder`. The envelope follows the CloudEvents attribute names as a convention, with no library. Webhook signing follows the Standard Webhooks specification, implemented with Web Crypto.
- **Reuse the WebSocket** of the API for every subscription. SSE is not added.
- **Delivery: at least once**, with a unique event id so a consumer can de-duplicate. Order: `seq` order, which is the order within a session.
- **Keep it small.** Mapping of the ideas people know:

| Idea | Here |
|---|---|
| Kafka topic | the event `type`, dotted, for example `session.turn.ended` |
| RabbitMQ topic routing | a subscription filter with wildcards: `session.*`, `*.failed`, `session.turn.ended` |
| Kafka offset | `seq` |
| Kafka consumer group | a durable named consumer with a stored offset (`event_consumers`) |
| Retention | trim by age and count; a cursor older than the floor gets `feed.gap` and the client reads a snapshot |
| Partitions, exchanges, queues, bindings | none; the ordering key is `subject` (a session id) |

A later adapter (Postgres `LISTEN/NOTIFY`, NATS, Kafka) sits behind the `Bus` interface; no caller changes.

## 3. Design

### 3.1 The event envelope (package `event-bus`)

```ts
type BusEvent = {
  seq: number;          // assigned by the log; 0 before it is stored
  id: string;           // unique, for de-duplication (a ULID or UUID)
  type: string;         // dotted, lower snake_case words: "session.turn.ended"
  source: string;       // who published: "host", "plugin:<id>", "webhook:<subscription>"
  subject: string | null; // the ordering key: a session id, a job id, an approval id
  time: string;         // ISO 8601, UTC
  data: Record<string, unknown>;  // small; ids and states, never message text or file content
};
```

Naming follows AGENTS.md: wire and database fields are snake_case, TypeScript fields camelCase (`BusEvent` is the camelCase record; the wire object is snake_case). Event type strings live in one table (`packages/event-bus/src/Types.ts`, `EventType`) and are imported, never written as literals (the shared-constants guard).

Payload rules: `data` carries identifiers and small state (`session_id`, `turn_id`, `state`), never message text, tool output or secrets. A consumer that needs the content reads it by id through the normal methods (which check scopes). This keeps the log small, safe to replicate to a webhook, and free of private data.

### 3.2 The bus (package `event-bus`)

```ts
interface Bus {
  publish(event: NewEvent, within?: UnitOfWork): Promise<void>;   // inside a unit of work: appended in the same transaction
  subscribe(filter: TopicFilter, options: { after?: number; signal?: AbortSignal }): AsyncIterable<BusEvent | BusGap>;
  read(filter: TopicFilter, after: number, limit: number): Promise<{ events: BusEvent[]; floor: number; head: number }>;
  head(): Promise<number>;
}
```

- `TopicFilter` is a list of patterns, where `*` matches one dotted segment and `**` any tail. A pure function `matchTopic(pattern, type)` with a table test.
- **Implementations:** `MemoryBus` (tests and the demo backend; it keeps the log in an array, supports `after`, retention and fault injection), and `StoredBus` (the `events` table through the storage layer). Same contract tests run against both (a table of cases).
- **Wake-up:** after a commit that appended events the process wakes its own subscribers in memory (replacing `announceStoreChange`). Another process on the same store is noticed by reading `head()` on a short interval (default 1 s, one indexed query); a store that supports it may use `LISTEN/NOTIFY`. The 30 s `SAFETY_NET_SECONDS` timer goes away.
- **Gap:** `subscribe` with `after` below the retention floor yields `{ kind: "gap", floor, head }` first; the consumer must resync from a snapshot, then continue from `head`.
- **Slow subscriber:** each subscriber reads from the log at its own pace (no unbounded in-memory queue). A subscriber that falls behind the floor gets a gap; nothing is dropped silently.
- **Durable consumers:** `consumer(name, filter, handler)` keeps its offset in `event_consumers (name, last_seq, owner, lease_until, updated_at)`, advances it after the handler returns, retries a failing handler with backoff, and after N failures parks the event in `event_dead_letters` and moves on. Used by notifications and webhooks.
- **One runner per consumer (the lease).** Several processes can share one store (the sidecar, a CLI, a second server), and a consumer must run in **one** of them or a webhook is delivered twice. A process starts a consumer by taking its lease with one compare-and-set update (`owner = me, lease_until = now + 30 s` where the lease is free or expired); the holder renews it every 10 s and advances the offset with a compare on `owner`, so a process that lost its lease cannot move the offset. A process that crashes loses the lease after 30 s and another takes over from `last_seq`. Delivery stays **at least once** (the new holder may repeat the event the old one was handling), which is why a consumer is idempotent by event id and the webhook carries `webhook-id`. The clock used is the store's, not each process's.

### 3.3 Storage

Tables (snake_case, entities in `packages/storage/src/orm/mikro/Entities*.ts`, all dialects):

- `events (seq autoincrement pk, id unique, type, source, subject, time, data json)` with indexes on `(type, seq)` and `(subject, seq)`.
- `event_consumers (name pk, last_seq, owner, lease_until, updated_at)`.
- `event_dead_letters (id, consumer, seq, error, attempts, failed_at)`.

An existing store gets the new tables on open (the store makes missing tables; the add-missing-columns step from the database fix covers later columns). Retention: a trim job (default 7 days and 100 000 events, whichever is smaller) run at start and every hour; the floor is `min(seq)`.

### 3.4 Publishing (host)

- A unit of work **appends the events of what it wrote** in the same transaction: session created, updated, deleted; turn started, ended (with outcome), failed, cancelled, waiting for approval or question; job started, finished, failed; approval asked and settled; delegate started and finished; memory changed; a UI plugin installed, removed, disabled; a plugin enabled or disabled. The catalogue is one table with the event type, the subject, the payload fields and the producer (section 7 lists the first set).
- `ChangeSource` and the `*.watch` methods become **views over the bus**: `sessions.watch` is `subscribe(["session.**"])` mapped to the existing event shape, with the real cursor (`seq`) on every event, never `""`. They stay for one release as the compatibility layer, so the SDK and app move at their own pace. `turns.follow` keeps its in-memory live feed for model deltas (high volume, not stored) and its stored-trace fallback.
- Cross-process: a CLI or second server that writes the same store publishes into the same log, so every process sees it within the wake-up interval.

### 3.5 Wire and SDK

- New methods (snake_case, scope `events:read`; the protocol catalogue and generated schemas updated): `events.subscribe { types: string[], after?: number } -> stream`, and `events.read { types, after, limit }` for a plain request-response page (used by a webhook test and a CLI tail). `events.publish` is **not** exposed to clients in this plan (server side and scoped inbound webhooks only).
- Stream frames: `event` (the envelope, with its real `seq` as the cursor), `gap { floor, head }`, `lagged` is removed (replaced by `gap`), `reconnected { head }` is raised locally by the SDK.
- **SDK rules (apps/agent-harness-client-sdk):** one shared socket; every subscription remembers its last `seq` **only when it is a positive integer**; on reconnect it resubscribes with `after=lastSeq` (and, before any event, with the `head` the subscribe result gave); the SDK raises a `reconnected` callback and a `gap` item so the app can refetch; the client queue is bounded and a slow consumer gets a gap instead of unbounded memory; unsubscribe on `AbortSignal`; no cursor `""`.
- **Many clients on one API.** Every subscription has its own cursor and reads the shared log at its own pace: a slow, disconnected or hidden client never affects another, and all see the same order. The scopes of a connection are checked at subscribe **and again when its token is revoked or expires** (the stream closes with a close code the SDK treats as "re-authenticate"; today `turns.follow` checks once). Two clients acting on the same thing (both approving one approval) are settled by the first write; the second gets a clean "already settled" error and sees `approval.settled`.
- The in-process (local) transport uses `MemoryBus` or the host's `StoredBus` directly through the same interface.

### 3.6 Notifications (package `notifications`)

A durable consumer of the bus that turns events into things a person should notice.

- **Rules:** a table of rules (event type pattern, condition on the payload, notification kind). The first rules are the four kinds of the existing `Notification` hook (`approval_needed`, `question_waiting`, `turn_finished`, `turn_failed`, `packages/agent/src/hooks/Notifications.ts`), which stay as the source of kinds and titles. Titles are fixed and carry no content.
- **Channels:** an interface `Channel { id; deliver(notification): Promise<void> }`. First channels: **in-app inbox** (a `notifications` table: id, kind, session_id, created_at, seen_at, dismissed_at; read and dismiss methods; the app shows a badge and a list), **desktop OS** (the Tauri notification API through the app: the app subscribes to the bus and shows an OS notice when the window is hidden; it replaces `useApprovalNotifications` polling), and **webhook** (section 3.7). Email and chat channels are out of scope; the interface allows them.
- **Behaviour:** per kind and per channel preferences (stored settings), de-duplication by `(kind, subject)` while unseen, and coalescing of a burst (many `turn_finished` of delegates inside a window become one).
- **Presence (several windows or devices).** A client reports `presence.set { client_id, visible, focused_session_id | null }` when it changes and as a heartbeat every 15 s. Presence is **in memory on the server** (a client is gone after 45 s without a heartbeat or when its socket closes); it is not stored and not in the log. The inbox row is created once for everyone. The **OS channel is delivered by exactly one client**: none when some client has that session focused (the person is looking at it), otherwise the visible client with the latest activity, otherwise the latest one that reported; the server names it in the event (`notification.created` carries `os_client_id`, or `null`), and a client shows an OS notice only when the id is its own. With no client connected nothing is shown and the inbox keeps it. `notification.seen` (from any client) clears the badge in all of them. The webhook channel is a normal durable consumer (one runner by the lease).
- Methods: `notifications.list`, `notifications.mark_seen`, `notifications.dismiss`, `notifications.settings.get/set`; events `notification.created` and `notification.seen` go onto the bus so every window agrees.

### 3.7 Webhooks (package `webhooks`)

**Outbound** (the harness calls a URL):

- A subscription record: `id, url, event_types[], secret_ref (a reference into the secrets store, never the secret), enabled, created_at`. Methods `webhooks.create/list/update/delete/test/deliveries`.
- A durable consumer per subscription. Each delivery is a `POST` with the envelope as JSON, headers `webhook-id` (the event id, for idempotency), `webhook-timestamp` and `webhook-signature` (`v1,<base64 HMAC-SHA256 of "id.timestamp.body">`, the Standard Webhooks scheme), timeout 10 s, no redirects followed.
- Retry with exponential backoff and jitter (for example 5 s, 30 s, 5 min, 30 min, 2 h, 6 h), then `failed` and a dead-letter row; the delivery log (`webhook_deliveries`: subscription, event seq, attempt, status code, duration, error, next_attempt_at) is readable with `webhooks.deliveries`; a subscription that fails for a day is disabled and a notification is raised.
- **Safety:** the URL must be `https` (or `http` only to loopback when an option allows it); private, link-local and metadata addresses are refused after DNS resolution (SSRF), re-checked at connect time; the payload carries ids only (section 3.1); the signing secret is generated by the harness, shown once, stored as a secret.

**Inbound** (a service calls the harness):

- An endpoint `POST /api/v1/hooks/<name>` configured by a record `(name, secret_ref, event_type, enabled)`; it verifies the Standard Webhooks signature and the timestamp window (5 min), rejects a repeated `webhook-id` (a small seen-id table with a TTL), and publishes `external.<name>.received` onto the bus with the body in `data` under a size cap (64 KB). Nothing else is exposed; an agent or hook reacts through the normal hook/bus consumers.

### 3.8 Desktop app

- `useSessionWatch`, the approvals, jobs and delegates reads subscribe with `after` (the head read with the first snapshot) and refetch on `gap` and on `reconnected`.
- The polls that exist only because an event was missing (approvals 3 s, delegates 3 s and 10 s, children 3 s, the queue) are replaced by invalidation on the matching bus event, with a single debounce (about 200 ms) in one place instead of `refresh()` invalidating every query.
- A failed `turns.follow` clears the live view and falls back to the stored turn.
- The sidecar exit shows the failure screen as today; after an automatic restart the SDK's `reconnected` triggers a refetch (restarting the sidecar is a separate item).
- The demo backend implements the real contract (`MemoryBus`, `after`, `gap`) and has **fault injection** (drop the connection, delay, reorder within a subject, duplicate) so the app tests exercise reconnect and replay.

## 4. Phases (the swarm's steps)

| Step | Title | Depends on |
|---|---|---|
| E0 | `event-bus` package: envelope, `EventType` table, `TopicFilter` and `matchTopic`, `Bus` interface, `MemoryBus` with retention, gap and fault injection, contract tests | none |
| E1 | Storage: `events`, `event_consumers` (with the lease), `event_dead_letters` entities for the three dialects, `StoredBus`, retention trim, `head` polling wake-up, durable `consumer()` with the lease, retry and dead letters; the contract tests also run on `StoredBus` (SQLite and libSQL; PostgreSQL where the harness runs it) | E0 |
| E2 | Publishing: units of work append events in the same transaction; the catalogue of event types; `announceStoreChange` and the 30 s timer replaced; `sessions.watch`, `jobs.watch`, `approvals.watch`, `memory.watch`, `ui.watch`, `host.watch` re-implemented as views over the bus with real cursors; server-side fixes of problems 3, 5 and 6 as tests | E1 |
| E3 | Wire and SDK: `events.subscribe` and `events.read` (protocol, generated schemas, catalogue, bindings, scopes, CLI `agha events tail`), SDK subscribe with resume, `reconnected`, `gap`, bounded queue, no `""` cursor; tests for problems 1, 2, 3 and 6 with a fault-injecting transport | E2 |
| E4 | Desktop app: subscribe with `after`, gap and reconnect refetch, polls replaced by events with one debounce, the stuck live view fixed, demo backend on `MemoryBus` with fault injection; app tests for problems 4, 7 and 8 | E3 |
| E5 | `notifications` package: rules, channels (inbox, desktop OS, webhook hook-up point), preferences, de-duplication and coalescing, presence (`presence.set`, the one-client OS rule), methods, app inbox and badge, OS notice from the bus (replaces `useApprovalNotifications` polling) | E2, E3 |
| E6 | `webhooks` outbound: subscriptions, signing, delivery consumer, retry, dead letters, delivery log, SSRF guard, methods, a Settings page (list, add, test, deliveries) | E2, E3 |
| E7 | `webhooks` inbound endpoint and the seen-id table; docs (`docs/EVENT_BUS.md`, `docs/WEBHOOKS.md`, `docs/NOTIFICATIONS.md`, API and SDK pages, CHANGELOG), the specs index; WebSocket end-to-end tests of every watch | E5, E6 |

## 5. Done when

1. Every problem in section 1 has a test that fails on the old code and passes on the new.
2. A client that drops its connection at any moment (before or after its first event) and reconnects sees every event exactly once in order, or a `gap` that makes it refetch: proven with the fault-injecting transport for sessions, approvals, jobs and `turns.follow`.
3. A second process on the same store (a script that publishes through its own `StoredBus`) reaches a subscriber in the first process within two wake-up intervals.
4. The desktop app has no interval poll that exists only for a missing event, and one chat open with sub-agents makes no repeated list reads at rest (counted in a test).
5. A webhook subscription receives a signed delivery; a wrong secret, a stale timestamp and a repeated id are refused by the inbound endpoint; a failing endpoint is retried with backoff and ends in a dead letter; a private address is refused.
6. A notification for an approval reaches the inbox once and the OS channel through **one** client only: none when some client has that chat focused; with two clients connected exactly one shows it; `notification.seen` from one clears the badge in both.
7. Two `StoredBus` instances on one store (two processes) run one consumer: each event is delivered once to its handler in normal running; killing the holder lets the other take over within the lease time with no event lost (a repeat is allowed); a process that lost its lease cannot advance the offset. Two clients on one API read independently (one slow, one dropped and resumed) and see the same order; a token revoked mid-stream closes the stream; two clients approving one approval give one success and one "already settled".
8. No new entry in any `package.json` (checked by a test that compares dependencies with the previous commit's list).
9. `bun run test:guards` and `bun run docs:check` are clean; the new wire strings are in the shared tables.

## 6. Out of scope and open points

- Exposing `events.publish` to clients; message brokers; partitions and consumer rebalancing; email and chat channels; automatic sidecar restart; replacing `turns.follow` model deltas with stored events.
- Defaults to confirm in review: retention 7 days or 100 000 events; wake-up interval 1 s; webhook backoff schedule; whether the `*.watch` compatibility layer is removed after one release.

## 7. First event catalogue

| Type | Subject | Data | Producer |
|---|---|---|---|
| `session.created`, `session.updated`, `session.deleted` | session id | `session_id`, `title`?, `project_id`? | sessions unit of work |
| `turn.started`, `turn.ended`, `turn.failed`, `turn.cancelled` | session id | `session_id`, `turn_id`, `state`, `outcome`? | turn runner |
| `turn.waiting` | session id | `session_id`, `turn_id`, `reason` (`approval` or `question`), `ask_id` | turn runner |
| `job.started`, `job.finished`, `job.failed` | job id | `job_id`, `session_id`, `status` | jobs |
| `delegate.started`, `delegate.finished` | child session id | `session_id`, `parent_session_id`, `job_id`, `status` | delegate runner |
| `approval.asked`, `approval.settled` | approval id | `approval_id`, `session_id`, `tool`, `decision`? | approvals |
| `memory.changed` | memory id | `memory_id`, `change` | memory |
| `ui_plugin.installed`, `ui_plugin.removed`, `ui_plugin.changed` | plugin id | `plugin_id`, `version` | plugin-ui |
| `plugin.enabled`, `plugin.disabled` | plugin id | `plugin_id`, `origin` | host |
| `notification.created`, `notification.seen` | notification id | `notification_id`, `kind`, `session_id`?, `os_client_id`? | notifications |
| `webhook.delivery_failed` | subscription id | `subscription_id`, `seq`, `attempts` | webhooks |
| `external.<name>.received` | none | the body | inbound webhooks |
