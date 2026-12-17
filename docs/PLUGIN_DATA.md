# Plugin data

Status: Partly built. Steps p0 to p3 and p5 exist: the pure module in `packages/core/src/plugin-data/` (manifest, name rules, lifecycle, JSON Schema check, filter), the ledger and document tier storage, and the in-process API `ctx.data` (`packages/plugin-data`). Change events (p3) are built; step p5 adds the file scope (see "Files"). Reactions (p3b) are built as host methods; the SSE stream (p3c), vectors, the table tier and the public API (p2b) are planned: see `specs/2026-12-17-plugin-data-plan.md`.

A plugin can keep durable state in collections. This page says what a collection manifest holds and which rules the host checks. Plugins are full trust. The collection API is not a sandbox.

## Manifest

A manifest is plain data. Its keys use snake_case.

| Key | Meaning | Default |
|---|---|---|
| `name` | Collection name | required |
| `tier` | `document` or `table` | `document` |
| `scopes` | Non-empty list of `global`, `user`, `project`, `session` | `["user"]` |
| `schema_version` | Positive integer | required |
| `schema` | JSON Schema object for a record | required |
| `fields` | Map of field to `{ type, index?, unique?, secret? }`; required for the `table` tier | none |
| `vector` | `{ field, from, model, dimension, metric }`; `field` must be a declared field of type `vector` | none |
| `file` | `{ max_size, mime_types, multiple, private }`; needs a declared field of type `file`; see "Files" | none |
| `limits` | `{ max_rows, max_bytes }` | none |
| `api` | `none`, `read` or `read_write` | `none` |

Field types: `text`, `int`, `real`, `bool`, `json`, `time`, `vector`, `file`. Vector metrics: `cosine`, `dot`, `l2`.

`parsePluginCollection(raw, plugin)` returns `{ ok: true, manifest }` or `{ ok: false, errors: [{ path, message }] }`. It never throws.

## Name rules

- A plugin name and a collection name use lowercase words with single hyphens. They start with a letter.
- The table name is `plg_<plugin>__<collection>`. Hyphens become underscores.
- A valid name has no underscore. So `__` is only the separator, and two different pairs never give the same table name.
- The table name is at most 63 UTF-8 bytes. `checkTableName` returns a typed result.

## Lifecycle

One pure reducer, `transitionCollection(state, event)`, returns `{ state, applied }`. An illegal or stale event returns the same state and `applied: false`. An event for a schema version older than the state knows is stale.

| State | Event | Next state |
|---|---|---|
| `declared` | `migration_started` | `migrating` |
| `migrating` | `migration_succeeded` | `active` |
| `migrating` | `migration_failed` | `failed` (the previous version keeps serving) |
| `failed` | `migration_started` (retry) | `migrating` |
| `active` | `migration_started` (upgrade) | `migrating` |
| `active` | `disable` | `disabled` |
| `disabled` | `enable` | `active` |
| `declared`, `migrating`, `active`, `disabled`, `failed` | `remove_requested` | `removing` |
| `removing` | `remove_completed` | `removed` |
| `removed` | `declare` | `declared` |

The table is exported as data: `PLUGIN_DATA_TRANSITIONS`.

## Record check

`createSchemaValidator().validateRecord(plugin, manifest, data)` checks a record against the manifest schema with Ajv. It picks the draft from `$schema` (2020-12 when none). It caches the compiled check per plugin, collection and `schema_version`. Errors carry a dotted path.

## Storage (step p1)

Three tables hold the ledger and the document tier: `plugin_collections`, `plugin_migrations` and `plugin_records`. The repository is `IPluginDataRepository` (`pluginData` on the unit of work). A record is keyed by tenant, plugin, collection, `scope_kind`, `scope_id` and id. A create gives version 1. An update is compare-and-set on the version. A delete is soft, and a create revives the row. `recordMigration` is a no-op for the same checksum and raises `checksum_mismatch` for another. Details: docs/STORAGE.md, "Plugin data tables".

## Filter and query (step p2)

A filter is plain JSON, so it can also travel over the wire. A leaf is `{ "field": "n", "op": "gte", "value": 2 }`. `and`, `or` and `not` combine nodes: `{ "and": [node, ...] }`, `{ "or": [node, ...] }`, `{ "not": node }`. `parsePluginFilter(raw, manifest)` (in `@agent-harness/core`) never throws. It returns `{ ok: true, value }` or `{ ok: false, errors: [{ path, message }] }`.

| Op | Meaning | Value |
|---|---|---|
| `eq`, `ne` | equal, not equal (`ne` also matches a row without the field) | one value of the field type |
| `lt`, `lte`, `gt`, `gte` | range (not for `bool`) | one value |
| `in` | one of a list | 1 to 100 values |
| `prefix` | text starts with the value (case sensitive) | a string, on a `text` or `time` field |
| `exists` | the field is present and not null | none |

- **Declared fields only.** A leaf may name a field of `fields` with the type `text`, `int`, `real`, `bool` or `time`, or a built-in: `id`, `version`, `created_at`, `updated_at` (the two times are epoch milliseconds). Any other field, and a value of the wrong type, is an error. `json`, `vector` and `file` fields are not filterable.
- **Limits.** Depth 8, 64 nodes, 100 values in an `in` list, 4 order fields.
- **Order.** `parsePluginOrder` takes `[{ field, dir }]` with `dir` `asc` (default) or `desc` over the same fields. The id is always the last sort key. A row without the field sorts last.
- **Cursor.** A page returns `nextCursor`, an opaque string (`encodePluginCursor`: the last row's sort values and id). Pass it back as `after` with the same filter and order. A cursor that does not fit the order is `invalid_input`.
- **Cross-scope read.** `query` and `count` take a list of scopes of one collection, for example `[user, project]`. When an id is live in several scopes, the later scope wins and the earlier row is hidden (so a project record overrides a user record). The filter can never remove the tenant, plugin, collection, scope or soft-delete condition: the repository adds them itself.
- **Budgets.** `usage` returns the live rows and bytes of all scopes of a collection. A write over `limits.max_rows` or `limits.max_bytes` (or a rate limit) is refused with `plugin_data_quota`.
- **Upsert.** `upsert(key, id, data)` creates the row, or replaces its data with version plus 1 (it also revives a soft-deleted row).

## In-process API: ctx.data (step p2)

The `data` plugin (`packages/plugin-data`, row `data` after `storage`) provides `ctx.data`. A plugin declares a collection with plain data and gets a handle. Use `dataOf(ctx)` from `@agent-harness/plugin-data`.

```ts
const notes = await dataOf(ctx).collection("my-plugin", { name: "note", scopes: ["user", "project"], schema_version: 1, schema: { type: "object" }, fields: { title: { type: "text" } } });
```

- **Plugin name.** The caller passes its own name. The manifest never names the plugin, so a plugin cannot reach the data of another. The tenant is `ctx.tenant` (default `default`). Plugin and collection come from the handle.
- **Declaration.** `collection()` parses the manifest (a bad one raises `invalid_input` with the paths). It runs the migration ledger: declared, migrating, active. A schema that changed under the same `schema_version` raises `checksum_mismatch`, and the ledger state goes to `failed` (the previous version stays served). Only the document tier is served. A table-tier manifest is refused until step p6.
- **PluginCollection.** `get(id, scopes)`, `list({ scopes, filter, order, limit, after })` (limit up to 200, filter and order as in "Filter and query"), `count(scopes, filter)`, `create(data, { scope, id? })`, `update(id, data, { scope, expectedVersion?, merge? })`, `upsert`, `delete` (soft), `batch(ops)` (1 to 100 writes, one unit of work, all or none) and `transaction(fn)` (one unit of work, a handle bound to it). A stale `expectedVersion` raises `version_conflict`. Every write is checked against the JSON Schema (`invalid_input` with the dotted paths). Fields marked `secret` are stored as they are: events redact them (see "Change events").
- **Scopes.** A scope is `{ kind, id }` and its kind must be in the manifest `scopes`. A read takes an ordered scope list, for example `[user, project]`. On the same id the later scope wins. A write names exactly one scope.
- **Budgets.** Before an insert the service checks `limits.max_rows` and `limits.max_bytes` (live rows and JSON text length of the whole collection, all scopes). When the manifest sets none, the `data` row options `maxRows`, `maxBytes` and `ratePerMinute` (plain numbers) apply. Each plugin also has a sliding one-minute write window, read from the kernel clock. A refusal raises `plugin_data_quota` with `{ what, limit, used, retryAfterSeconds? }`.
- **Unmount and purge.** Unmounting keeps the data (`disable` sets the state `disabled`, the rows stay). `purge(plugin, collection)` is the one way to remove data: state `removing`, every row hard-deleted, state `removed`.
- **Not a sandbox.** Plugins are full trust. The budgets stop a mistake, not an attack. libSQL is the only driver in the packaged app. The code also runs on SQLite and PostgreSQL through the same layer.

## Change events (step p3)

Every write of a record leaves one change event. The event is a row of `plugin_events`, written in the same transaction as the record. A rolled-back write leaves no event.

**One write path.** `writeRecord` in `packages/storage/src/orm/mikro/repositories/PluginData.ts` is the only code that writes `plugin_records` and `plugin_events`. `create`, `update`, `delete` and `upsert` all call it. A write that lost its compare-and-set writes no event. `tests/guards/PluginWritePath.test.ts` fails when another source file writes either table.

**Envelope.** `PluginChangeEvent` (`packages/core/src/plugin-data/Events.ts`, snake_case):

| Field | Meaning |
|---|---|
| `id` | A UUID. The dedupe key of a consumer |
| `seq` | The order of the events. It is the replay cursor |
| `plugin`, `collection`, `record_id` | What changed |
| `op` | `create`, `update` or `delete` (`PluginChangeOp`) |
| `before`, `after` | The record data. `before` is null on create. `after` is null on delete. Both are null when the payload is over the size cap |
| `changed` | The names of the fields that differ. A create or delete lists all fields |
| `version`, `schema_version` | The record version after the write, and the collection schema version |
| `scope_kind`, `scope_id` | The scope of the record |
| `occurred_at`, `caused_by`, `correlation_id`, `depth` | When, what caused it, a correlation id, and how many reactions deep the write is (0 for a direct write) |

**Redaction.** A top-level field marked `secret` in the manifest is replaced by `"[redacted]"` (`PLUGIN_EVENT_REDACTED`) in `before` and `after`. Its name stays in `changed`. The value never leaves the write. The caller passes the names as `secretFields` in `PluginWriteMeta`.

**Size cap.** When `before` plus `after` are over 64 KiB of JSON (`maxPayloadBytes`), both are stored as null. The ids and `changed` stay. A consumer reads the record by id.

**seq.** `seq` is an autoincrement key of the whole table, so it orders the events of all tenants. On SQLite and libSQL one writer runs at a time, so insert order is commit order. On PostgreSQL the writer first runs `select pg_advisory_xact_lock(7300301)`. The lock lasts to the end of the transaction. A lower `seq` always commits before a higher one. Plugin writes of all tenants share this lock. See `specs/reports/2026-12-17-plugin-events-spike.md`.

**Wake.** After the commit the same unit publishes a bus event (the transactional path, `emitEvent`). Its type is `plugin.<plugin>.<collection>.<op>` (`pluginDataEventType` in `@agent-harness/event-bus`). Its subject is `<plugin>/<collection>`. Its `data` has ids only: `tenant`, `plugin`, `collection`, `seq`, `scope_kind`, `scope_id`. It never has record data. A consumer reads the event by `seq`.

**Replay.** `events(key, afterSeq, limit)` returns the events of one collection (all scopes) after `after_seq`, oldest first. `eventHead(key)` gives the highest `seq`, where a new reader starts. A reader that crashed asks again with its last `seq`. It dedupes by `id`.

**Retention.** `pruneEvents(now)` deletes events older than 7 days. It also deletes events beyond the newest 100000 rows of each tenant (`PLUGIN_EVENT_RETENTION`). A replay with `after_seq` above 0 and below the lowest kept `seq` minus 1 raises `cursor_expired` (`AiErrorCode.CursorExpired`). A collection whose events were all pruned replays as empty. `purge` removes the events with the rows.

**Who may receive.** The host event filter (`mayReceive`, `packages/host/src/methods/Events.ts`) delivers a wake only in its tenant, and only to a caller that may read the scope in `scope_kind` and `scope_id`. A wake never reaches every caller.

**UI invalidation.** The app subscribes to the `plugin.**` topic in `useBusInvalidation`. A family row matches every `plugin.<plugin>.<collection>.<op>` type, so a view that lists a collection refreshes on a change.

## Reactions (step p3b)

Context: a user binds a change of a collection to an action. The dispatcher turns each matching change event into one delivery and runs it. The binding types, the filter evaluator and the delivery state machine are in `packages/core/src/plugin-data/Reactions.ts`. The dispatcher is `ReactionDispatcher` in `packages/plugin-data/src/Reactions.ts`.

**Ports.** The dispatcher gets plain functions: the reaction repository, the event reads (`events`, `eventHead`), a clock, an optional `subscribe` for the wake, and one function per action kind (`automation`, `webhook`, `agent_wake`). The host supplies the real actions. The dispatcher never calls a plugin or an agent itself. It uses no global event emitter.

**Wake and sweep.** The host binds a bus consumer on the `plugin.**` topic to `subscribe`. A wake starts one pass. A timer also starts a pass every 30 seconds (`REACTION_SWEEP_INTERVAL_MS`). The timer is unref'd. A pass has a time limit: when it takes too long, the dispatcher logs `STALE: reaction sweep` and goes on. Two passes never run at the same time. A wake during a pass asks for one more pass.

**A pass.** For each enabled reaction, the dispatcher reads the events after `cursor_seq` in pages of 100. It skips an event that does not match the ops, the scope or the filter. It skips an event whose depth fails `canReact`, and logs it. It enqueues one delivery for each matching event. A delivery is unique on reaction and event. Then it moves the cursor. If `events` raises `cursor_expired`, the cursor moves to the head and the dispatcher logs one line. It does not crash. Then the dispatcher runs the due deliveries.

**Filter.** The filter uses the same leaf ops as the collection filter. The dispatcher evaluates it over `before`, `after` and `changed` of the event (`evaluateReactionFilter`). It does not use SQL.

**Delivery states** (one owner: `reduceDelivery`):

| State | attempt succeeded | attempt failed | retry requested |
|---|---|---|---|
| pending | delivered | pending with a backoff, or dead at `max_attempts` | no change |
| delivered | no change | no change | no change |
| dead | no change | no change | pending, attempts 0 |

An action may return `retryAfterMs`. The next attempt then waits at least that long. `retry(reactionId, eventId)` moves a dead delivery back to pending. `listFailures(reactionId)` lists the dead deliveries.

**At-least-once.** A crash between an action and the save of the delivery repeats the action. The dedupe key `reaction:event` is the same for every repeat. An action uses it to drop a repeat (an idempotency key, or the `idempotencyKey` of a turn).

**Loop guard.** Each action gets `depth` (the event depth plus 1) and a `correlationId` (the event's chain id, or the event id). `reactionWriteMeta(event, reactionId)` returns the `PluginWriteMeta` for a write made by a reaction: `depth`, `correlationId` and `causedBy { kind: "reaction", id }`. An event at `MAX_REACTION_DEPTH` wakes nothing.

### Reaction actions and host methods

Context: the host supplies the real actions (`packages/host/src/PluginReactionActions.ts`) and the host methods (`packages/host/src/methods/PluginReactions.ts`). The methods are HOST methods only: `createPluginReaction`, `listPluginReactions`, `getPluginReaction`, `updatePluginReaction` (enable, ops, filter, the template of a wake), `deletePluginReaction`, `retryPluginReactionDelivery`, `listPluginReactionDeliveries` and `sweepPluginReactions`. The public protocol rows (`plugin_data.reactions.*`, scope `plugin_data:admin`) and the REST routes wait for step p2b. Records go out in snake_case. A binding checks that the collection exists. It does not check a caller's read right yet: that comes with the scope in p2b.

**webhook.** The binding gives a `url`. The host makes a signing secret (`whsec_...`), stores it in the encrypted secret store, keeps only `secret_ref` in the record, and answers the value once. The URL passes the same guard as a webhook subscription (public addresses only, no redirects). The action sends one signed POST (`deliverOnce`) of the change event itself (the `PluginChangeEvent`, never a record read again). Headers: `webhook-id`, `webhook-timestamp`, `webhook-signature` (Standard Webhooks) and `idempotency-key`, all with the plugin event id. A 2xx is success. Any other status is a failure, and a `Retry-After` in seconds becomes `retryAfterMs`.

**automation.** The binding holds the `grant_id` of an automation grant that a person approved earlier. The action starts a run with that grant: `request_id` is the dedupe key and `inputs` is the change event. A grant that is not approved, or was revoked, fails the delivery, and it ends dead with that error.

**agent_wake.** The binding holds `session_id`, a `template`, the exact `tools` and the `access` level. The action starts a turn in that session. The message is the template plus a reference to the event (`collection`, `record_id`, `seq`, `op`): never record data, the agent reads it with its tools. `idempotencyKey` is the dedupe key, so a repeat wake is dropped. At most 10 wakes a minute start for one reaction (`REACTION_WAKES_PER_MINUTE`); more are failures with a delay.

**No permission prompts.** A woken agent never asks. The binding is the approval: the answer of `createPluginReaction` for an `agent_wake` has `approval` with the exact tools and access level that the binding fixed, and the user sees it once. Creating a binding is the approval-asking step: the host method does not open a second prompt. A client that binds over the protocol (p2b) asks the user to confirm `approval` before it calls. The tools and the access of a binding cannot be changed: a different set is a new binding. The turn runs with these settings: the mode is autonomous (nothing is asked, ask rules are ignored, deny rules hold), `tools.enabled` is the exact list (a tool outside it is not offered), `allow` is the same list and `approvals.autoApprove` is the access level. A client request may not make a run autonomous, so the host sets the settings through the request metadata key `trusted_wake` (`TRUSTED_WAKE_METADATA`). `turns.start` and `turns.steer` refuse that key from a client, and `withTrustedWake` (`packages/sessions/src/services/TrustedWake.ts`) lays the settings over the session's config for that turn only.

Limits: the exact tool list is what limits the turn. The access level is carried as `autoApprove`, but an autonomous run does not check a tool's access against it, so a tool in the list runs at its own access. A write made by a woken agent does not yet carry `depth + 1` and the correlation id: the turn has no channel for them. The loop guard holds for webhook and automation chains, and the rate limit bounds a wake loop.

Not part of step p3b in this page: the SSE stream (p3c).

The public REST, SSE and WebSocket API (step p2b) is still proposed.

## Files (step p5)

Context: a record can carry files. The bytes go to the `files` seam. The metadata goes to the table `plugin_files` (docs/STORAGE.md).

A file field is a field of type `file`. The collection key `file` sets its rules. `PluginCollection.files` has the calls:

- `put(recordId, field, scope, { data, name, mediaType, sha256? })` stores the bytes, then writes one metadata row. `data` is bytes or a stream. The record must be live in that scope.
- `get(recordId, field, scope, sha256?)` returns `{ meta, stream }` or null. Without `sha256` it takes the newest file of the field.
- `list(recordId, field, scope)`, `delete(recordId, field, scope, sha256?)` and `presign(recordId, field, scope, { expiresSeconds, sha256? })`.

Rules:

- **Field rules.** `max_size` is the most bytes of one file. `mime_types` lists exact types or `type/*`. A file outside the rules raises `invalid_input`. A field without `multiple: true` keeps one file: a new file replaces the old metadata row.
- **Seam.** The service reads `ctx.files.store` at each use. With no `files` row, a file call raises `invalid_input` ("no files seam mounted"). The desktop plugins file has a row `files` of kind `local` in `./files`, under the app data folder.
- **Store tenant.** A blob lives under the store tenant `<tenant>~<plugin>~<collection>`. A key names the plugin and the collection, so one plugin cannot read the key of another. The store hashes the bytes into a temporary file and then renames it, and it keeps identical bytes once (the second put says `existed`).
- **Quota.** The data row option `maxFileBytes` (a plain number) limits the distinct blobs of one collection (all scopes). The service reserves the file size (or the largest size allowed) in memory, stores the blob, writes the row in one unit of work, then releases the reservation. A refusal raises `plugin_data_quota` with `what: "bytes"` and writes nothing. `limits.max_bytes` of the manifest counts the JSON text of records, not files.
- **Delete and GC.** `delete`, a replace, a record delete and `purge` remove metadata rows only. The sweep is the only code that deletes a blob. `DataService.sweepFiles({ graceSeconds })` takes each dropped hash older than the grace period. It reads the referenced hashes in its own short unit of work (never inside a transaction), and it deletes the blob only if no row names the hash. A hash that is named again is kept. A timer runs the sweep: options `gcIntervalSeconds` (default 3600, 0 turns it off) and `graceSeconds` (default 86400).
- **Candidates are in memory.** The list of dropped hashes lives in memory. A blob dropped before a restart is not found again: a rescan of the store is not built (the port has no listing). The blob stays on disk until then. A put of the same bytes during the sweep, between its check and its delete, can lose the blob: the grace period makes this very unlikely.
- **Presign.** `presign` returns `{ url, token, expiresAt }`. `url` is the store's own URL when it has one (S3). For the local and memory stores it is null. `token` is a signed value (HMAC-SHA256 over tenant, plugin, collection, record, field, hash, scope and expiry; a random secret for each process). `DataService.verifyPresign(token)` returns the target, or null when the token is forged or expired. A token does not survive a restart. A non-private field returns the same shape.
- **No REST route yet.** The routes that serve a token wait for step p2b.
- **Capability notes.** The adapters are local, memory and S3. The S3 adapter has no tagging and no ACLs. The packaged app bundles only the libSQL driver, and the code also works on SQLite and PostgreSQL. There is no new agent tool.
