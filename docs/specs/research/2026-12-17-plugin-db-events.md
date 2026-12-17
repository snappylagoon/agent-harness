Status: Research

# Plugin database collections: change events, outbox and reactions

Date: 2026-12-17. Scope: how comparable systems emit and deliver row-change events, and what design fits our three dialects (SQLite, libSQL, PostgreSQL).

Evidence note. Claims below come from the cited pages, fetched on 2026-12-17. Where a page was silent, the text says "not documented" and the point is marked unverified. Several pages (Payload, Directus, Electric, Zapier details, n8n Google Sheets) could not be fully read; they are marked so.

## 1. Survey

### PocketBase (hooks + realtime)
Sources: https://pocketbase.io/docs/go-event-hooks/ , https://pocketbase.io/docs/api-realtime/
- Shape: hook event holds the record (Go). Realtime SSE gives `action` (create/update/delete) and `record`. No before-image, no sequence number, no version in the documented payload.
- Transactions: `OnRecordCreate/Update/Delete` and `*Execute` run before commit and may see work that rolls back. `OnRecordAfter*Success` is delayed until after commit inside a transaction and does not fire on rollback. This is the same rule we want.
- Delivery: not documented. No replay; a client that disconnects (server drops after 5 minutes of silence) re-subscribes and misses events.
- Subscribe: `POST /api/realtime` with `clientId` and topics `COLLECTION/*` or `COLLECTION/ID`. Each call replaces earlier subscriptions. Access uses the collection ListRule / ViewRule.
- Cost: one SQLite process; in-memory fan-out; no extra storage.

### Supabase Realtime, Postgres Changes
Source: https://supabase.com/docs/guides/realtime/postgres-changes
- Shape: `new` row on INSERT/UPDATE; `old` row on UPDATE/DELETE, but only the primary key unless `REPLICA IDENTITY FULL`. RLS is not applied to DELETE events.
- Delivery: guarantees not documented on that page. Built on logical replication. Changes are processed on one thread to keep order, so throughput does not scale with compute.
- Cost: every change is authorised per subscriber (100 subscribers = 100 checks). Above about 3,000 concurrent subscribers on the same changes, Supabase advises Broadcast instead.
- Subscribe: client channel with schema, table, filter.

### PostgreSQL LISTEN/NOTIFY
Source: https://www.postgresql.org/docs/current/sql-notify.html
- Shape: channel name plus string payload under 8000 bytes. For more data, store a row and send its key.
- Guarantees: delivered only after commit. Same-transaction order is kept. Across transactions, commit order. Identical channel+payload inside one transaction are collapsed to one. Queue is 8 GB; if full, NOTIFY fails at commit. A long transaction in a listening session blocks cleanup. A transaction that used NOTIFY cannot be prepared (2PC).
- Not documented on the page: loss while the listener is disconnected. It is well known that NOTIFY is not durable (no replay); treat as a wake-up hint only.
- Cost: cheap; no storage. Needs a dedicated long-lived connection per listener.

### PostgreSQL logical decoding
Source: https://www.postgresql.org/docs/current/logicaldecoding-explanation.html
- Slot = named change stream; one consumer at a time. Slots persist and retain WAL even when nobody is connected; in the extreme case this can exhaust disk or risk transaction ID wraparound.
- Position is persisted lazily, so after a crash changes can be re-sent: at-least-once; consumer records the last LSN. Order is commit order.
- `REPLICA IDENTITY` controls the old row. DDL is not streamed. Needs `wal_level=logical`, a privileged role, and a hosting plan that allows it.
- Cost: operational (slot monitoring, WAL retention). Not usable on SQLite or libSQL.

### Transactional outbox
Source: https://microservices.io/patterns/data/transactional-outbox.html
- Write the event row in the same transaction as the data. A relay (polling publisher or log tailing) publishes it. No 2PC. Ordering is kept. Relay can publish twice, so consumers must be idempotent (track processed ids).
- Cost: one extra insert per change plus a relay and a retention job. Developers can forget to write the event; the fix is to write it inside the one repository path (see design).

### Hasura event triggers
Source: https://hasura.io/docs/2.0/event-triggers/payload/
- Shape: HTTP POST with `id` (UUID), `created_at`, `table{schema,name}`, `trigger.name`, `event{op, data{old,new}, session_variables, trace_context}`, `delivery_info{current_retry,max_retries}`. `op` is INSERT, UPDATE, DELETE or MANUAL. UPDATE carries both old and new; INSERT has old=null; DELETE has new=null.
- Delivery: 2xx = success; other status is retried per trigger config; `Retry-After` honoured. The page does not state "at-least-once" or how events are stored. From Hasura's architecture (not confirmed on this page): Postgres triggers write to an event log table, and a worker reads it. That is an outbox with DB triggers.
- Subscribe: per-table trigger config with webhook URL, retry, headers; manual invoke.

### Directus (hooks and Flows)
Source: https://directus.com/docs/guides/extensions/api-extensions/hooks.html (page redirected; content not read in full, so unverified).
- From general knowledge, to be re-checked: filter hooks run before the write and can change or block the payload; action hooks run after and cannot block. Event names like `items.create`. Flows can use an "event hook" trigger (filter or action) and also webhook and schedule triggers. Delivery is in process; no replay.

### Strapi lifecycle hooks
Source: https://docs.strapi.io/cms/backend-customization/models
- Events: before/after Create, Update, Delete, plus `*Many` variants, plus Find and Count. Event object: `action`, `model`, `params` (data, where...), `result` (after hooks only), `state`.
- Hooks do not fire when code uses knex directly. The page does not say whether hooks run in the transaction. Bulk hooks are not triggered by the Document Service API. No delivery guarantees, no replay.
- Lesson: hooks attached to the ORM layer miss bulk and raw writes. Our design must make the single write path the only way to write.

### Payload CMS hooks
Source: https://payloadcms.com/docs/hooks/collections (the docs.payloadcms.com host failed; page not read; unverified).
- From general knowledge, to be re-checked: `afterChange` gets `doc`, `previousDoc`, `operation`, `req`; `afterDelete` gets `doc`. Payload passes a transaction through `req`; side effects in `afterChange` may run before commit and need `req` to join the transaction.

### Convex reactive queries
Source: https://docs.convex.dev/realtime
- Queries are tracked for dependencies; when data changes, subscribed clients get new results, all at the same snapshot. No change events or diffs are exposed (the page says nothing on that). Reaction to writes is done with mutations that schedule functions. Model is "re-run the query", not "stream the event".
- Lesson: for UI invalidation, a small "collection X changed to seq N" signal plus a refetch is enough; it does not need the full row.

### ElectricSQL and PowerSync
Sources: https://electric.ax/docs/api/http (redirect; not read; unverified), https://docs.powersync.com/architecture/consistency
- PowerSync: a checkpoint is a point in time that contains only committed transactions, like a Postgres LSN. The client applies a checkpoint only when it has all of its data. Client writes go through an upload queue; the client does not advance until the server acknowledges them. Causal+ consistency.
- Electric (from general knowledge, to be re-checked): clients pull a shape with an `offset` and `handle`, with long-poll `live` mode; messages carry key, value and operation header. Resume from an offset is the replay model.
- Lesson: "pull from an offset" is the simple, robust replay model. Both read Postgres through logical replication, so they do not help for SQLite.

### SQLite update_hook, libSQL and Turso CDC
Sources: https://www.sqlite.org/c3ref/update_hook.html , https://docs.turso.tech/tursodb/cdc
- `sqlite3_update_hook`: gives op, db, table, rowid only. No row values (that needs `preupdate_hook`). Not reported for WITHOUT ROWID tables, `ON CONFLICT REPLACE` deletes, or truncate-optimised `DELETE FROM t`. It can fire before the commit, and the page does not tie it to rollback; use commit/rollback hooks for outcome. The callback must not modify the connection. One hook per connection.
- Turso CDC (search results, secondary sources; verify before relying): changes are written to a `turso_cdc` table with change id, time, type, table, rowid, before, after, and modes before/after/full. It is enabled per connection, so writes from other connections are not captured. Pragma names and `change_type` codes differ across sources. This is for the Turso engine, not necessarily for libSQL server or the client we use. Treat as unavailable for planning.

### Home Assistant event bus
Source: https://www.home-assistant.io/docs/configuration/events/
- `state_changed`: `entity_id`, `old_state`, `new_state` (null on first set or removal), plus `event_type`, `origin`, `time_fired`, and `context{id,parent_id,user_id}`. Context ties related events to one cause.
- Automations: trigger, condition, action. "State changed" trigger sits on top of the event. Delivery guarantees are not documented there. Events live in memory; no replay (recorder keeps history separately).
- Lesson: old/new, a context id for causality, and a separate trigger layer on top of the raw event.

### Zapier and n8n
Sources: https://docs.zapier.com/platform/build/polling-trigger , https://docs.n8n.io/integrations/builtin/trigger-nodes/n8n-nodes-base.postgrestrigger
- Zapier polling trigger: the API must return items newest first; dedupe is by item id (detail on a linked page, not read). "New row" is polling plus dedupe. Instant triggers use webhooks (not read).
- n8n Postgres Trigger: two modes: create trigger rule on chosen events, or listen to a channel. It creates its own DB trigger and function, needing owner rights. Users report "must be owner" and silent no-fire problems; one workaround is schedule + query.
- Lesson: external tools expect either a webhook push with a stable id, or a pull endpoint ordered by a monotonic key. Give both.

## 2. Comparison

| System | Before/after | Seq or version | Durable | Replay | Dedupe key | Needs DB trigger or slot |
|---|---|---|---|---|---|---|
| PocketBase | record only | no | no | no | no | no |
| Supabase PG Changes | new, old (pk only by default) | LSN inside | via WAL | no (client) | no | logical slot |
| LISTEN/NOTIFY | payload you choose | no | no | no | collapse in tx | no (but triggers to emit) |
| Logical decoding | old/new by replica identity | LSN | slot | yes (slot) | LSN | slot, privileges |
| Outbox | you choose | you add | yes | yes | event id | no |
| Hasura | old and new | event id (UUID) | event log table | retries | id | triggers |
| Strapi/Payload/Directus | varies | no | no | no | no | no |
| Convex | none (re-query) | snapshot | n/a | n/a | n/a | n/a |
| PowerSync/Electric | ops | checkpoint/offset | yes | yes (offset) | offset | slot |
| SQLite update_hook | rowid only | no | no | no | no | no |
| Home Assistant | old/new state | no (time, context) | no | no | context | no |
| Zapier/n8n | row | poll key | n/a | by poll | item id | optional |

Recurring facts:
1. Only a durable table (outbox or log) gives replay.
2. Post-commit publish is a hard requirement; in-process hooks that fire before commit are a known trap (PocketBase, Payload).
3. ORM hooks miss writes that bypass the ORM (Strapi).
4. Every durable system is at-least-once with an id for dedupe.
5. Native change feeds differ per engine (slot, hook, CDC), so a dialect-neutral design should not use them.

## 3. Recommended design

### 3.1 Principle
One write path for plugin collections. The path writes the row and one event row in the same transaction. Nothing reads native change feeds, so no triggers, slots or hooks are needed on any dialect. Commit makes the event visible; rollback removes it with the data. A pull of the event table is the source of truth; push (bus, webhook) is only a wake-up.

### 3.2 State machine

Event row lifecycle, per subscription delivery:

| State | Event | Next state |
|---|---|---|
| pending | delivery ok (2xx or action done) | delivered |
| pending | delivery fails, attempts < max | pending (next_attempt_at set, backoff) |
| pending | delivery fails, attempts = max | dead |
| dead | user retry command | pending |
| delivered | replay command with new cursor | (new delivery row; the old row is unchanged) |

The event itself is immutable. Delivery state lives in a separate table so one event can feed many reactions.

### 3.3 One envelope (dialect-neutral)

```
PluginChangeEvent {
  id:          string   // ULID, unique, the dedupe key
  seq:         integer  // per-database monotonic, assigned in the transaction (see 3.5)
  pluginId:    string
  collection:  string
  recordId:    string
  op:          "create" | "update" | "delete"      // wire enum, snake_case values
  before:      object | null                       // null on create
  after:       object | null                       // null on delete
  changed:     string[]                            // field names that differ (update only)
  version:     integer  // record version after the change (0-based on create; last version on delete)
  schemaVersion: integer // collection schema version when written
  occurredAt:  string   // ISO 8601, from the writing process
  txId:        string   // groups events of one transaction
  causedBy:    { kind: "user" | "agent" | "automation" | "plugin" | "system", id: string }
  correlationId: string // cause chain, like Home Assistant context
  depth:       integer  // reaction chain depth, for loop guard
}
```

Notes:
- `before` and `after` are always full rows (we own the write path, so there is no replica identity problem). Add an opt-out per collection for large rows or secrets; then send `changed` and ids only.
- Store the envelope as JSON text. Same shape on all dialects; PostgreSQL may use `jsonb` for the column. The package type is the single source; the `op` strings live in one shared enum object (per AGENTS.md, no literals).
- Ship a size cap (for example 256 KB). Over the cap, store ids and `changed` only and set a `truncated` flag.

### 3.4 Table

```
plugin_change_events(
  seq        INTEGER PRIMARY KEY (SQLite/libSQL: AUTOINCREMENT; PG: bigserial or identity),
  id         TEXT UNIQUE NOT NULL,
  plugin_id, collection, record_id, op, version, schema_version,
  tx_id, caused_by_kind, caused_by_id, correlation_id, depth,
  payload    TEXT/JSONB NOT NULL,   -- before, after, changed
  occurred_at
)
INDEX (plugin_id, collection, seq)
INDEX (record_id, seq)
```

Naming follows the repo rule: snake_case columns, camelCase fields.

### 3.5 Sequence on all three dialects
- SQLite and libSQL: one writer at a time, so `INTEGER PRIMARY KEY AUTOINCREMENT` is monotonic and commit-ordered. `AUTOINCREMENT` never reuses numbers.
- PostgreSQL: sequences are assigned at insert, not at commit. Two transactions can commit out of order, so a reader that stores "last seq seen" can skip a row that commits late. Fix options, in order of simplicity:
  1. Take a transaction-scoped advisory lock (`pg_advisory_xact_lock`) on a fixed key before the event insert, so event inserts serialise and `seq` order equals commit order. Cost: write serialisation for plugin writes. Fine for an agent app.
  2. Or the relay reads only rows with `seq` below the oldest in-flight transaction (`pg_snapshot_xmin(pg_current_snapshot())` stored with each row as `xid`); more complex.
  Recommendation: option 1, since our write rate is low.
- A shared counter row (`UPDATE counters SET n = n+1 RETURNING n`) also works on all three, but it adds write contention and gives no benefit over the above.

### 3.6 Write path
Single function `writeRecord(tx, collection, op, input, cause)`:
1. Validate against collection schema.
2. Read the before row (for update and delete) inside the transaction.
3. Write the row; bump `version`.
4. Insert the event row.
5. Register an "after commit" callback on the transaction object.
No other code may write plugin collection tables. Enforce by: plugin API exposes only this path; the plugin tables sit in a schema the plugin cannot reach raw; a guard test in `tests/guards` fails on raw writes to those tables. This removes the "forgot to publish" drawback of the outbox pattern, and the "knex bypass" gap seen in Strapi.

Because the event is written by the same code that writes the row, a crash between commit and publish loses nothing: the row is in the table and the relay finds it.

### 3.7 Publishing (after commit)
- The after-commit callback publishes one lightweight bus event `plugin.collection.changed {pluginId, collection, seq}` on the existing `@agent-harness/event-bus` (new `EventType` constant). This follows the repo rule: use the transactional bus path, never publish before commit. The callback does not run on rollback.
- UI invalidation: the existing UI invalidation path gets `{collection, seq}` and refetches (Convex-style). No row data needed.
- The reaction dispatcher also listens for this wake-up and reads the table from its cursor. If the wake-up is lost (crash), a periodic sweep (for example every 30 s, with timeout and `STALE:` log) finds pending rows. This is the polling publisher, with a push hint for latency.
- PostgreSQL optional accelerator: `pg_notify('plugin_events', seq)` in the same transaction, for multi-process deployments. It is a hint only (8000 byte limit, no durability, per the docs). The design must work without it. Same for libSQL: no cross-process hint exists, so use the sweep.
- Do not use `sqlite3_update_hook`: it has no values, skips some deletes, and can fire before commit.

### 3.8 Replay by sequence
- Pull API: `GET events?plugin=&collection=&after_seq=N&limit=M` returns events ordered by `seq`, plus `next_seq`. Like Electric's offset and PowerSync's checkpoint.
- Each subscription (reaction) stores its own cursor (`last_seq`). Reset the cursor to replay.
- SSE/stream for UI and external clients: `Last-Event-ID` = `seq`. On reconnect the server sends events after that id.
- Retention: keep events N days or M rows (setting). A cursor older than the oldest kept `seq` gets a typed error `cursor_expired`; the client must resync by reading the collection. Delivered events past retention are deleted by a job.
- Gaps: with option 1 in 3.5, `seq` is gapless in commit order except for rolled-back numbers. Gaps are normal; clients must not assume `n+1`.

### 3.8a Dedupe
- Delivery is at-least-once. Every delivery carries `event.id` and `seq`. Consumers dedupe on `id`. Webhooks send header `Idempotency-Key: <id>`.
- The dispatcher commits the cursor and delivery row after the action succeeds. A crash between action and commit repeats the action: so actions must tolerate repeats. For agent wake, the wake request uses a dedupe key (`reaction_id:event_id`); a second wake with the same key is dropped.
- Optional coalescing: a reaction can set `coalesce: "per_record"` so rapid updates to one record yield one delivery with the last `after`. Off by default.

### 3.9 Binding a reaction to a collection event

One table:

```
plugin_reactions(
  id, plugin_id, collection, enabled,
  ops          -- subset of create|update|delete
  filter       -- optional predicate (see below)
  action_kind  -- "automation" | "webhook" | "agent_wake"
  action_config-- JSON, typed per kind
  cursor_seq, max_attempts, backoff, created_by, owner_scope
)
plugin_reaction_deliveries(reaction_id, event_seq, state, attempts, next_attempt_at, last_error)
```

Actions:
- `automation`: starts an existing automation with the envelope as its trigger input. The automation trigger type is "collection event"; its payload type is `PluginChangeEvent`.
- `webhook`: HTTPS POST of the envelope (Hasura-like), headers: `Idempotency-Key`, HMAC signature, `X-Seq`. 2xx = delivered; other status retries with backoff and `Retry-After`. After max attempts the row is `dead`, and the user sees it in a failures list with a retry button.
- `agent_wake`: wakes an agent session with a short message built from a template plus a reference to the event (`collection`, `recordId`, `seq`). The agent reads full data through the collection tool, so the prompt stays small and secrets stay out of the prompt. Rate limit per reaction.

Filter: a small, declarative predicate over `after`/`before`/`changed` (equals, in, changed-field-is, no code). Evaluated by the dispatcher, not in SQL, so it behaves the same on all dialects. Keep it out of plugin code.

How the user binds: a "When this collection changes" picker in the automation editor, and an API/tool `collection_reaction_create` (snake_case tool name, args `collection`, `ops`, `filter`, `action`). Plugins can declare default reactions in their manifest; the user enables them. A user may bind a reaction to any collection they can read.

Safety:
- Loop guard: `depth` copies the parent depth + 1 when a reaction's action writes to a collection; drop at depth > 5 and log. `correlationId` carries the cause chain.
- Reaction actors write with `causedBy.kind = "automation"`, so a reaction can choose to ignore its own changes.
- Per-reaction rate limit and a dead-letter state, so one bad webhook cannot flood.
- Webhook targets: allow-list or SSRF guard; secrets stored by reference.

### 3.10 What runs where

| Concern | SQLite | libSQL | PostgreSQL |
|---|---|---|---|
| Event insert in same tx | yes | yes | yes |
| `seq` | AUTOINCREMENT | AUTOINCREMENT | identity + advisory lock |
| Commit-visible only | tx | tx | tx |
| Wake-up | in-process bus + sweep | in-process bus + sweep | bus + sweep (+ optional pg_notify) |
| Triggers/slots | none | none | none |
| Replay | pull by seq | pull by seq | pull by seq |

Needs checking before build: libSQL over HTTP (Hrana) interactive transactions and batch semantics for "insert row + event atomically". Use a batch or interactive transaction; confirm the client we ship supports it with rollback. Multi-process writers to one libSQL/SQLite file also need confirmation that the after-commit callback runs in the writing process only; other processes rely on the sweep.

### 3.11 Costs and limits
- Writes: one extra insert per change (size of before+after). Large rows double the write volume. Mitigate with the size cap and per-collection `changed-only` mode.
- Storage: retention job; default 30 days or 100k rows per collection, whichever is smaller (tune).
- Latency: bus wake-up gives low latency; the sweep bounds worst case at its interval.
- PostgreSQL advisory lock serialises plugin writes. Acceptable now; revisit if plugin write rate gets high (switch to xmin-based reader).
- Schema change: `schemaVersion` in each event lets consumers handle old payloads. Do not rewrite stored events when the schema changes.

### 3.12 Rejected options
- Database triggers (Hasura, n8n): work, but differ by dialect, hide logic, need owner rights, and n8n users report failures from them.
- Logical decoding / slots (Supabase, Electric, PowerSync): PostgreSQL only; WAL retention risk; privileges.
- `sqlite3_update_hook` and Turso CDC: no values or per-connection or engine-specific; not portable.
- ORM lifecycle hooks only (Strapi, Payload): miss bypass writes; may fire before commit.
- Bare LISTEN/NOTIFY as the feed: not durable, size limit, PG only.

## 4. Tests to write first (short, table-driven)
1. Commit publishes: event row exists, bus wake-up fires once.
2. Rollback: no event row, no bus message.
3. Order: events from two commits carry increasing `seq` in commit order (run per dialect, PG with concurrent transactions).
4. Replay: `after_seq` returns exactly later events; expired cursor returns `cursor_expired`.
5. Delivery table: ok, fail-then-ok, fail-to-dead, manual retry.
6. Duplicate delivery after crash: same `event.id`; the wake dedupe key drops the second.
7. Loop guard: reaction that writes the same collection stops at depth limit.
8. Guard test: no raw writes to plugin collection tables outside the write path.

## 5. Open questions
- Per-collection before/after opt-out and redaction rules for secret fields.
- Who may bind reactions to a plugin's collection (owner only, or any reader).
- Retention defaults.
- Confirm libSQL client transaction semantics and multi-process behaviour (3.10).
- Re-read the pages marked unverified (Directus, Payload, Electric, Zapier dedupe) before citing them in a decision record.

## Sources
- https://pocketbase.io/docs/go-event-hooks/
- https://pocketbase.io/docs/api-realtime/
- https://supabase.com/docs/guides/realtime/postgres-changes
- https://www.postgresql.org/docs/current/sql-notify.html
- https://www.postgresql.org/docs/current/logicaldecoding-explanation.html
- https://microservices.io/patterns/data/transactional-outbox.html
- https://hasura.io/docs/2.0/event-triggers/payload/
- https://directus.com/docs/guides/extensions/api-extensions/hooks.html (not fully read)
- https://docs.strapi.io/cms/backend-customization/models
- https://payloadcms.com/docs/hooks/collections (not read)
- https://docs.convex.dev/realtime
- https://electric.ax/docs/api/http (not read)
- https://docs.powersync.com/architecture/consistency
- https://www.sqlite.org/c3ref/update_hook.html
- https://docs.turso.tech/tursodb/cdc
- https://www.home-assistant.io/docs/configuration/events/
- https://docs.zapier.com/platform/build/polling-trigger
- https://docs.n8n.io/integrations/builtin/trigger-nodes/n8n-nodes-base.postgrestrigger
