# Plugin data

Status: Partly built. Steps p0 to p5 exist: the pure module in `packages/core/src/plugin-data/`, the ledger and document tier storage, the in-process API `ctx.data` (`packages/plugin-data`), change events (p3), reactions (p3b, as host methods, and as REST routes: see "Reaction actions and host methods"), the SSE stream (p3c), the file scope (p5) and vectors (p4: see "Vectors"). The table tier, the manifest `data` declaration and the consent rule are built (step p6: see "Table tier", "Permissions", "Packaging" and "Example: notes-data"). Left open: see `specs/2026-12-17-plugin-data-plan.md`.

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
- **Declaration.** `collection()` parses the manifest (a bad one raises `invalid_input` with the paths). It runs the migration ledger: declared, migrating, active. A schema that changed under the same `schema_version` raises `checksum_mismatch`, and the ledger state goes to `failed` (the previous version stays served). Both tiers are served ("Table tier").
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

Context: the host supplies the real actions (`packages/host/src/PluginReactionActions.ts`) and the host methods (`packages/host/src/methods/PluginReactions.ts`). The methods are host methods: `createPluginReaction`, `listPluginReactions`, `getPluginReaction`, `updatePluginReaction` (enable, ops, filter, the template of a wake), `deletePluginReaction`, `retryPluginReactionDelivery`, `listPluginReactionDeliveries` and `sweepPluginReactions`. Four of them are also protocol methods with REST routes, scope `plugin_data:admin`: `plugin_data.reactions.create` (`POST .../{plugin}/{collection}/reactions`, 201), `plugin_data.reactions.list` (`GET .../reactions`, optional `enabled`), `plugin_data.reactions.get` and `plugin_data.reactions.delete` (`.../reactions/{id}`). The body of a create is the binding: `ops`, `filter`, `scope_kind`, `scope_id`, `enabled`, `max_attempts`, `backoff_seconds` and an `action` (`automation { grant_id }`, `webhook { url }` or `agent_wake { session_id, template, tools, access }`); the action keeps its snake_case names. A reaction of another collection than the one in the path is `reaction_not_found`; a bad binding is `reaction_invalid` (422); the update, retry and delivery methods stay host methods. Records go out in snake_case. A binding checks that the collection exists. It does not check a caller's read right yet.

**webhook.** The binding gives a `url`. The host makes a signing secret (`whsec_...`), stores it in the encrypted secret store, keeps only `secret_ref` in the record, and answers the value once. The URL passes the same guard as a webhook subscription (public addresses only, no redirects). The action sends one signed POST (`deliverOnce`) of the change event itself (the `PluginChangeEvent`, never a record read again). Headers: `webhook-id`, `webhook-timestamp`, `webhook-signature` (Standard Webhooks) and `idempotency-key`, all with the plugin event id. A 2xx is success. Any other status is a failure, and a `Retry-After` in seconds becomes `retryAfterMs`.

**automation.** The binding holds the `grant_id` of an automation grant that a person approved earlier. The action starts a run with that grant: `request_id` is the dedupe key and `inputs` is the change event. A grant that is not approved, or was revoked, fails the delivery, and it ends dead with that error.

**agent_wake.** The binding holds `session_id`, a `template`, the exact `tools` and the `access` level. The action starts a turn in that session. The message is the template plus a reference to the event (`collection`, `record_id`, `seq`, `op`): never record data, the agent reads it with its tools. `idempotencyKey` is the dedupe key, so a repeat wake is dropped. At most 10 wakes a minute start for one reaction (`REACTION_WAKES_PER_MINUTE`); more are failures with a delay.

**No permission prompts.** A woken agent never asks. The binding is the approval: the answer of `createPluginReaction` for an `agent_wake` has `approval` with the exact tools and access level that the binding fixed, and the user sees it once. Creating a binding is the approval-asking step: the host method does not open a second prompt. A client that binds over REST (`plugin_data.reactions.create`) gets the same `approval` in the 201 answer and asks the user to confirm the tool set and the access level before it calls. The woken turn never asks, because the binding fixed the tool set and the access level and a tool outside it is not offered. The tools and the access of a binding cannot be changed: a different set is a new binding. The turn runs with these settings: the mode is autonomous (nothing is asked, ask rules are ignored, deny rules hold), `tools.enabled` is the exact list (a tool outside it is not offered), `allow` is the same list and `approvals.autoApprove` is the access level. A client request may not make a run autonomous, so the host sets the settings through the request metadata key `trusted_wake` (`TRUSTED_WAKE_METADATA`). `turns.start` and `turns.steer` refuse that key from a client, and `withTrustedWake` (`packages/sessions/src/services/TrustedWake.ts`) lays the settings over the session's config for that turn only.

Limits: the exact tool list is what limits the turn. The access level is carried as `autoApprove`, but an autonomous run does not check a tool's access against it, so a tool in the list runs at its own access. A write made by a woken agent does not yet carry `depth + 1` and the correlation id: the turn has no channel for them. The loop guard holds for webhook and automation chains, and the rate limit bounds a wake loop.

## Files (step p5)

Context: a record can carry files. The bytes go to the `files` seam. The metadata goes to the table `plugin_files` (docs/STORAGE.md).

A file field is a field of type `file`. The collection key `file` sets its rules. `PluginCollection.files` has the calls:

- `put(recordId, field, scope, { data, name, mediaType, sha256? })` stores the bytes, then writes one metadata row. `data` is bytes or a stream. The record must be live in that scope.
- `get(recordId, field, scope, sha256?)` returns `{ meta, stream }` or null. Without `sha256` it takes the newest file of the field.
- `list(recordId, field, scope)`, `delete(recordId, field, scope, sha256?)` and `presign(recordId, field, scope, { expiresSeconds, sha256? })`.

Rules:

- **Field rules.** `max_size` is the most bytes of one file. `mime_types` lists exact types or `type/*`. A file of a type outside `mime_types` raises `file_unsupported`; one over `max_size` raises `file_too_large`. A field without `multiple: true` keeps one file: a new file replaces the old metadata row.
- **Seam.** The service reads `ctx.files.store` at each use. With no `files` row, a file call raises `invalid_input` ("no files seam mounted"). The desktop plugins file has a row `files` of kind `local` in `./files`, under the app data folder.
- **Store tenant.** A blob lives under the store tenant `<tenant>~<plugin>~<collection>`. A key names the plugin and the collection, so one plugin cannot read the key of another. The store hashes the bytes into a temporary file and then renames it, and it keeps identical bytes once (the second put says `existed`).
- **Quota.** The data row option `maxFileBytes` (a plain number) limits the distinct blobs of one collection (all scopes). The service reserves the file size (or the largest size allowed) in memory, stores the blob, writes the row in one unit of work, then releases the reservation. A refusal raises `plugin_data_quota` with `what: "bytes"` and writes nothing. `limits.max_bytes` of the manifest counts the JSON text of records, not files.
- **Delete and GC.** `delete`, a replace, a record delete and `purge` remove metadata rows only. The sweep is the only code that deletes a blob. `DataService.sweepFiles({ graceSeconds })` takes each dropped hash older than the grace period. It reads the referenced hashes in its own short unit of work (never inside a transaction), and it deletes the blob only if no row names the hash. A hash that is named again is kept. A timer runs the sweep: options `gcIntervalSeconds` (default 3600, 0 turns it off) and `graceSeconds` (default 86400).
- **Candidates are in memory.** The list of dropped hashes lives in memory. A blob dropped before a restart is not found again: a rescan of the store is not built (the port has no listing). The blob stays on disk until then. A put of the same bytes during the sweep, between its check and its delete, can lose the blob: the grace period makes this very unlikely.
- **Presign.** `presign` returns `{ url, token, expiresAt }`. `url` is the store's own URL when it has one (S3). For the local and memory stores it is null. `token` is a signed value (HMAC-SHA256 over tenant, plugin, collection, record, field, hash, scope and expiry; a random secret for each process). `DataService.verifyPresign(token)` returns the target, or null when the token is forged or expired. A token does not survive a restart. A non-private field returns the same shape.
- **Reaction routes.** The REST routes of the reactions are built (see "Reaction actions and host methods").
- **Capability notes.** The adapters are local, memory and S3. The S3 adapter has no tagging and no ACLs. The packaged app bundles only the libSQL driver, and the code also works on SQLite and PostgreSQL. There is no new agent tool.
## Public API: plugin_data.* (step p2b)

Plugin collections have a public API: fourteen fixed methods over REST and WebSocket (`packages/protocol/src/methods/PluginData.ts`, bound in `apps/agent-harness-api/src/Bindings.ts`, host calls in `packages/host/src/methods/PluginData.ts`). The collection is a path segment, so a hot-loaded plugin needs no new route. Every method calls the same `PluginCollection` service as plugin code: the API adds no rule of its own.

| Method | REST | Scope |
|---|---|---|
| `plugin_data.collections` | `GET /api/v1/harness/plugin-data` and `.../plugin-data/{plugin}` | `plugin_data:read` |
| `plugin_data.schema` | `GET .../plugin-data/{plugin}/{collection}/schema` | `plugin_data:read` |
| `plugin_data.list` | `GET .../{plugin}/{collection}/records` (`scope_kind`, `scope_id`, `filter` and `order` as JSON text, `after`, `limit` 1 to 200, default 50) | `plugin_data:read` |
| `plugin_data.query` | `POST .../records/query` (the filter in the body; a safe `POST`) | `plugin_data:read` |
| `plugin_data.get` | `GET .../records/{id}` | `plugin_data:read` |
| `plugin_data.create` | `POST .../records` (201) | `plugin_data:write` |
| `plugin_data.update` | `PATCH .../records/{id}` (`version` = the version read; stale: `version_conflict`, 409) | `plugin_data:write` |
| `plugin_data.delete` | `DELETE .../records/{id}` | `plugin_data:write` |
| `plugin_data.batch` | `POST .../records/batch` (1 to 100 ops, one transaction) | `plugin_data:write` |
| `plugin_data.files.put` | `PUT .../records/{id}/files/{field}?name=` (REST only; the raw bytes are the body, `Content-Type` is the media type, 201; `name` left out: the field name) | `plugin_data:write` |
| `plugin_data.files.get` | `GET .../records/{id}/files/{field}` (the bytes; 200, or 206 for a `Range` request) | `plugin_data:read` |
| `plugin_data.files.delete` | `DELETE .../records/{id}/files/{field}` (`{ deleted }`) | `plugin_data:write` |
| `plugin_data.vector_search` | `POST .../records/search` (a safe `POST`; `mode` `vector`, `text` or `hybrid` (default), `text`, `vector`, `limit` 1 to 200, default 10) | `plugin_data:read` |
| `plugin_data.subscribe` | WebSocket, and SSE: `GET .../{plugin}/{collection}/events` (`/api/v1/harness/plugin-data/{plugin}/{collection}/events`) | `plugin_data:read` |
| `plugin_data.openapi` | `GET .../plugin-data/openapi.json` (REST only; see "Per-collection OpenAPI") | `plugin_data:read` |

- **Files over REST.** The scope of a file is the scope of its record (one scope; the rules of "Scopes of a call"). `put` needs `read_write`; the size and media-type rules are those of the field and answer `file_too_large` (413) and `file_unsupported` (415); the quota answers `plugin_data_quota`. A private file is served only to a caller with `plugin_data:read`: the bytes always stream through the API, and `get` answers 200, or 206 with `Content-Range` for a `Range` request. The short-lived presign URL of a store (S3) and its token are for in-process callers (`PluginFiles.presign`) only: no route returns them. `delete` removes the metadata rows of the field; the blob goes with the sweep.
- **Vector search.** `plugin_data.vector_search` answers `{ items: [{ id, score, record }] }`, the closest first. Mode `text` needs `text` (words, no embedding), `vector` needs `vector` (or `text`, embedded), `hybrid` needs one of them and fuses the lists; a call without what its mode needs, and a collection with no `vector` block, answer `invalid_input`. A text in mode `vector` or `hybrid` needs the embedding seam.
- **Record envelope.** `{ id, version, data, created_at, updated_at, scope_kind, scope_id }`. `data` is the plugin's own JSON. The case mapping never touches it (an open `z.record` is skipped in both directions), so a plugin may use any key spelling.
- **Closed by default.** A collection is served only when its manifest says `api: "read"` or `"read_write"` (default `none`) AND the user allowed it: the `data` row option `apiAllow` is a list of `"<plugin>/<collection>"` entries, or `"*"` (plain data; default empty). A write needs `read_write` (a read-only collection answers `forbidden_scope`). A closed or unknown collection, and a missing record, answer `plugin_data_not_found` (404): a closed collection is not revealed. Unmounting a plugin removes its collections from the list at once.
- **Scopes of a call.** `scope_kind` and `scope_id` name where the record lives. `user` is the caller (another id: `forbidden_scope`), `global` is `global`, `project` and `session` go through the access policy (a project needs view for a read and admin for a write; a session `canView` and `canRun`). A read with no `scope_kind` takes every scope of the collection that needs no id, the later one winning on an id; a write takes the first scope of the manifest.
- **Errors.** `invalid_input` (422: schema, filter, scope), `version_conflict` (409), `plugin_data_quota` (429), `plugin_data_not_found` (404), `forbidden_scope` (403). `plugin_data_not_found` is new. The `Retry-After` header on a 429 is not sent yet: `details.retryAfterSeconds` carries it.
- **Tokens.** `plugin_data:read`, `plugin_data:write` and `plugin_data:admin` (the reactions: `plugin_data.reactions.create`, `list`, `get`, `delete`). Narrowing a token to one collection (`plugin_data:read:<plugin>/<collection>`) is open: the dispatcher checks only whole scopes today.
- **Version checks and retries.** `version` is the read version in the params; over REST the `If-Match` header is the same: `If-Match: "3"` on a `PATCH` is `version: 3`, and a body `version` that differs from it is `invalid_params`. A `GET`, `create` and `update` of a record answer `ETag: "<version>"` (strong, quoted). CORS allows the `If-Match` request header and exposes `ETag`. A stale version is `version_conflict` (409). `Idempotency-Key` is read only where a method has an `idempotency_key` param; create and batch have none yet, so a retry of a create with a fixed `id` answers `version_conflict`.
- **Runtime OpenAPI.** The generated OpenAPI document lists the eighteen generic methods. A per-collection document at `.../plugin-data/openapi.json` (the JSON Schema of each opened collection) is not built.
- **Change stream (step p3c).** `plugin_data.subscribe` params: `plugin`, `collection`, `scope_kind`, `scope_id`, `ops` (a list of `create`, `update`, `delete`; default all), `include` (`ids`, the default, or `full`), `filter` (the grammar of `plugin_data.list`) and `after`. The event is a `PluginChangeEvent`; with `include: "ids"` its `before` and `after` are null and the client reads the record by id. The cursor is the `seq` as a string. With `after` the stream replays the matching events from that `seq` (`PluginCollection.events`), then goes live through the bus wake. An `after` older than the log keeps (`cursor_expired`) becomes one gap event `{ kind: "gap", floor, head }`; the client reads the list again and continues after `head`. Without `after` the stream is live only. Each subscriber is checked per event with `mayReceive`. A closed collection, an `apiAllow` refusal and a scope refusal are errors of the request, before the first event. The SSE form (docs/API_SERVER.md, "Server-Sent Events") needs a stream ticket in a browser.
- **Full trust.** Plugins are not sandboxed, and the API is not a second wall: it serves only what the manifest opened and the user allowed.

### SDK: collection<T>()

`sdk.pluginData.*` is generated from the catalogue like every other group (`sdk.pluginData.list({ plugin, collection, ... })`). `sdk.pluginData.collection<T>(plugin, name)` (`apps/agent-harness-client-sdk/src/PluginData.ts`) is a typed helper over those functions, with no transport of its own. It also has `putFile(id, field, bytes, { name, mediaType })`, `getFile(id, field, { range })` (a `FileDownload`), `deleteFile(id, field)` and `search({ mode, text, vector, limit })`. The CLI has `agha plugin-data file put|get|rm` and `agha plugin-data search`. `T` types `data`, which keeps its own key spelling.

| Call | Does |
|---|---|
| `schema()` | `plugin_data.schema` |
| `get(id, scope?)` | `plugin_data.get` |
| `list({ filter, order, limit, after })` | `plugin_data.list` (filter and order sent as JSON text) |
| `query({ ... })` | `plugin_data.query` (the filter in the body) |
| `all({ ... })` | an async iterator over every record: it follows `nextCursor` through `query` |
| `create(data, { id, scopeKind, scopeId, idempotencyKey })` | `plugin_data.create` |
| `update(id, patch, { version, merge })` | `plugin_data.update` |
| `delete(id)` | `plugin_data.delete` |
| `batch(ops)` | `plugin_data.batch` |

### CLI

The group `plugin-data` (`apps/agent-harness-cli/src/commands/PluginData.ts`, docs/CLI.md): `collections [plugin]`, `schema <plugin> <collection>`, `list` (`--filter` and `--order` as JSON, `--limit`, `--after`), `get <plugin> <collection> <id>`, `create` (JSON from `--data` or standard input), `update` (`--version`, `--merge`), `delete` and `batch <plugin> <collection> <file|->`. `--scope-kind` and `--scope-id` pick the scope. `--json` prints the envelope.

### Not built yet

Idempotency-Key on create and batch, and a token narrowed to one collection.


## Per-collection OpenAPI

`GET /api/v1/harness/plugin-data/openapi.json` (method `plugin_data.openapi`, scope `plugin_data:read`) answers the OpenAPI 3.1 document of the fixed `plugin_data.*` routes plus one entry per served collection. The binding reads the live registry through the host (`pluginDataCollections`, `pluginDataSchema`) and calls the pure function `pluginDataOpenApi(base, collections)` (`packages/protocol/src/generate/PluginData.ts`), so a collection a plugin adds appears at once. For each served collection the document has:

- `components.schemas["<plugin>.<collection>"]`: the record envelope, with `data` set to the collection's JSON Schema.
- Concrete paths (`/plugin-data/<plugin>/<collection>/records`, ...) with an `x-collection` and an `x-record-schema` extension on each operation.
- Only the read operations when the collection's served level is `read`. A collection that is not served (`api` is `none`, or the user did not allow it) is left out.
The public REST, SSE and WebSocket API (step p2b) is still proposed.

## Vectors

A collection with a `vector` block gets a vector index over the text of one field. The `vector.field` is a declared field of type `vector`; its value is not stored in the document. `vector.from` names the field the text comes from. Code: `packages/plugin-data/src/VectorPort.ts`, `VectorDrain.ts`, `Hybrid.ts`; storage: `plugin_vectors` and `plugin_vector_states`.

**Generations.** A generation is one build of the vectors with one model and one dimension. A change of the model or the dimension makes generation + 1. The old generation keeps serving searches while the new one is built. The reducer is `packages/core/src/plugin-data/VectorLifecycle.ts`.

| State | Meaning | Event to move on |
|---|---|---|
| `empty` | No state yet | `backfill_started` |
| `backfilling` | First build, nothing serves | `backfill_completed` (ready), `failed` |
| `ready` | One generation serves | `model_changed` (migrating) |
| `migrating` | Old serves, new is built | `swap_done` (ready), `failed` |
| `failed` | Reason kept, old generation (if any) still serves | `retry` |

**Swap.** When no live record is left in the queue, ONE unit sets the active generation and the state. The vectors of the old generation are deleted in a later unit, never inside the swap.

**Dimension.** A vector whose length is not the declared dimension is refused (`vector_dimension_mismatch`). Nothing is cut or padded. A model that answers a wrong size moves the build to `failed`.

**Drain.** `VectorDrain.run()` embeds one batch of the collection: claim (read the queue), embed (no unit open while the model is called), write (one short unit). The queue is the rows whose hidden `embedded_hash`, `embedded_model` (stored as `model@dimension`) or `embedded_at` say the vector is missing or old. A row whose source text is unchanged is only marked. A row the model failed on stays queued; its tries are counted in the drain (`maxAttempts` of the seam), and the build moves to `failed` when every queued row is given up on. The host schedules the drain: `collection.backfill()`. DataService starts no timer.

**Model.** The model of a collection is `vector.model`. The `embedding` seam gives its setting with `embeddingFor(model, dimensions)`: the global setting when the model is absent or equal to the global one, else the same batch and attempts with that model. With no `embedding` seam mounted, nothing is embedded and a text query raises `invalid_input`.

**Search.** `collection.search({ scopes, mode, text?, vector?, k? })`, modes `vector`, `text`, `hybrid`. It follows the scope rule of `list` (a later scope wins on the same id). The answer has `rows`, `hits` and `{ truncated, scanned, generation, state }`. `hybrid` fuses the vector list and the text list with reciprocal rank fusion (k = 60).

**Capability.** `port.capability()` says what the adapter does: `exact`, `approximate`, `scanBounded`, `maxDimension`, `nativeIndex`. The brute-force adapter (all drivers) is exact and bounded: it ranks the newest 5000 vectors and says `truncated: true` when it cut. The pgvector adapter has a native index. sqlite-vec and libSQL native vectors are NOT built in this run.

**Text path.** The text half of `text` and `hybrid` is minimal: it reads the live rows of each scope (at most 2000) and ranks them by how many query words the `from` field holds. FTS5 and tsvector are not wired yet.

**Delete and purge.** `delete` removes the vectors of the record in the same unit. `purge` removes every generation and resets the state. A write to a record needs no vector call: its `updated_at` puts it back in the queue.

## Table tier

Context: a collection with `tier: table` has its own SQL table. The manifest `fields` give the columns. The code is the pure `packages/core/src/plugin-data/Ddl.ts` (statements per dialect) and the repository `PluginTableData.ts` in `packages/storage/src/orm/mikro/repositories/`.

- **Table.** The name is `plg_<plugin>__<collection>`. The 63-byte check of `checkTableName` runs before any statement. A bad name refuses the manifest.
- **Columns.** Fixed: `tenant`, `scope_kind`, `scope_id`, `id`, `version`, `created_at`, `updated_at`, `deleted_at`. The primary key is `(tenant, scope_kind, scope_id, id)`: scope is data, not a second table. One column per field. A `vector` or `file` field has no column: it lives in `plugin_vectors` or `plugin_files`. A field may not use a fixed or hidden column name.
- **Dialects.** The statements exist for SQLite (libSQL is SQLite) and PostgreSQL. The column types map per dialect. The code uses the shared MikroORM layer. Only the libSQL driver is bundled ("Packaging").
- **Add-only by default.** A new field is `ADD COLUMN`. A removed or renamed field is refused unless the manifest names an explicit migration step. `migrations` is a list of `{ version, up: [ops] }`. An op is `add_field`, `drop_field`, `rename_field` or `add_index`. The steps run in order, for the versions above the stored one up to the new `schema_version`. A released step is never edited.
- **One transaction.** The DDL, the ledger row and the state change commit together. On PostgreSQL the migration first takes `pg_advisory_xact_lock(hashtext(<table>))`, so two processes do not migrate one table at once. On SQLite the guard is `schema_version`: the DDL runs only when the ledger does not hold this version yet.
- **From document to table.** A collection that was `document` and is declared as `table` keeps its rows: the same unit creates the table and moves the rows (`adopt`). The way back is refused (`invalid_input`).
- **Purge.** `purge` hard-deletes the rows of the table, as for the document tier.

## Permissions

- **Manifest `data` block.** `definePlugin` takes an optional plain-data field `data: { collections, files?, vectors? }`. It says what the plugin will use of `ctx.data`.
- **Plugins manager.** The rows of `plugins.list` have an optional `data` field: the collections the plugin declared (`name`, `tier`, `scopes`, `api`) and the flags `files` and `vectors`. It never holds the options. The row has no `data` when the plugin declared nothing. The detail of a plugin in the Extensions tab of the app can show them.
- **Ask once.** The rule is `needsAsk` in `packages/plugin-data/src/Consent.ts`. A person-initiated `create_collection`, `create_reaction` or `purge` asks the person once, through a `ConsentAsk` that the host gives to the data service (the ask machinery is `packages/core/src/ask`). An approval wider than `once` is remembered for that plugin and action.
- **Unattended never asks.** An agent woken by a reaction, or run unattended, never asks. The reaction binding fixes the tool set and the access level. A tool outside it is not offered.

## Packaging

- The module `@agent-harness/plugin-data/Data` is in `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts`). So is the example module.
- Options are plain data (docs/BUNDLE_CONTRACT.md). The `data` row sets `maxRows`, `maxBytes`, `maxFileBytes`, `ratePerMinute` and `apiAllow`.
- Each plugin has a row in `config/plugins.desktop.yaml`.
- Only the libSQL driver is bundled in the packaged app. The PostgreSQL and SQLite drivers are not.
- sqlite-vec is not part of this release. The brute-force and pgvector adapters exist, and a capability flag says what a driver has (see "Vectors").

## Example: notes-data

The package `packages/plugin-notes-data` declares one collection `notes` through `ctx.data`. The manifest is the pure function `notesManifest(options)` in `Manifest.ts`:

- `tier: document`, `scopes: ["user", "project"]`, `schema_version: 1`.
- Fields: `title` (text, indexed), `body` (text), `attachment` (file), `body_vector` (vector).
- `vector`: from `body`, cosine, model `openai/text-embedding-3-small`, dimension 1536 (both are options).
- `file`: at most 5 MiB, `png`, `jpeg`, `pdf` and `txt`, one file, private.
- `api: read_write`. The `data` row lists `notes-data/notes` in `apiAllow`.

The plugin has `inject: ["data"]`. Its `apply` calls `dataOf(ctx).collection("notes-data", notesManifest(options))`. To call the collection, use the public API (`plugin_data.*`, the SDK `sdk.pluginData.collection<T>()` or `agha plugin-data`) with the key `notes-data/notes`.

The plugin `capability-sample` (`packages/plugin-capability-sample`) is a second example: its collection `sample-notes` holds session-scope notes and one user-scope counter record, and an unmount sets the ledger state to `disabled` (docs/PLUGIN_CAPABILITIES.md, "Proof: the capability sample").

## Live proof

Status: written (step p7), not run yet. The orchestrator runs it after the merge.

`scripts/PluginDataLive.ts`, `bun run test:plugin-data-live [--fake] [--shots <dir>] [--model <provider:offering>] [--ui-path <route>]`. It is opt-in: no golden tier, no default gate ([GOLDEN.md](GOLDEN.md)). Every fact is read from the REST, SSE or WebSocket wire or from the database (the temp file, opened read only with `bun:sqlite`), never from the words of an agent. It prints START and END with seconds for each step, and `STALE: <step>` for a step over its limit. It stops only what it started and removes its temp folder.

| Step | Proves |
|---|---|
| 1 | `notes-data/notes` is in the served collections (`api: read_write`) |
| 2 | REST create, GET, PATCH at the version read, PATCH at a stale version is 409 `version_conflict` |
| 3 | SSE through the generic adaptor (`POST <route>/ticket`, then `GET <route>?ticket=`) and WebSocket `plugin_data.subscribe` see the create and the update; an SSE reconnect with `Last-Event-ID` replays the update and not the create |
| 4 | a file on a note over REST (`plugin_files` row, GET, Range 206, DELETE) and a text and a vector search that find the note first (the vector part only where an embedding seam exists) |
| 5 | an `agent_wake` reaction on notes create: the woken agent writes only a derived note, no `session_approval_asks` row exists for its session, and the create event of the derived note arrives on the stream |
| 6 (live) | in Edge, a browser `EventSource` (with a ticket, over CORS) sees a change made through REST; with `--ui-path` the text of the note must appear in that page |

**`--fake`.** No AWS, no browser, no cost. A real server on a free port, the scripted fake provider, a temp libSQL file. Embeddings: the model `fake:hash` of the fake provider (a deterministic hash of the words, 1024 dimensions, no network); the script prints which model it uses. The woken agent calls a tool `note_add` that the script registers (no agent tool for notes exists, and none is added). Exit 0 when every fact held.

**Live.** It checks `aws sts get-caller-identity --profile apex-dev` first. When that fails it exits 2 and tells you to run `aws sso login --profile apex-dev` yourself (the script never does, and never uses another profile). Then it builds the host (`bun scripts/BuildSidecar.ts apps/agent-harness-api/src/Sidecar.ts <tmp>/host.exe --minify --worker packages/plugin-extractors/src/Worker.ts`, [DICTATION.md](DICTATION.md#live-proof)), starts it on a temp data folder with a free port and a launch token (`config/plugins.desktop.yaml`, model files of `config/profiles/pc-aws-sso`, `AGENT_HARNESS_AGENT_MODEL`), starts the dev server of the app on a free port, and drives a new Edge (`channel: msedge`, `playwright-core`), never the desktop app. Model: `bedrock-eu:eu.anthropic.claude-haiku-5-5` by default (`--model` to change). The woken agent makes one or two turns. Screenshots: one per step in `--shots` (default `work/plugin-data-live/shots`).

**In the real app.** `tests/e2e/PluginData.webview2.ts` drives the managed desktop app through Windows UI Automation (`scripts/browser-live/Drive.ps1`, as `scripts/BrowserLive.ts` does) and reads its facts from the app's SQLite file, opened read only. Run it with `bun run app:desktop:local:build`, then (the person, never the spec) `aws sso login --profile apex-dev`, then `bun scripts/RunWebview2.ts PluginData`. Off Windows, without the managed build or without a valid login it prints `PENDING` and exits 0. The shell refuses the CDP attach (the `WEBVIEW2_*` overrides) in every normal build, so no browser route into the app exists. The managed app also keeps its engine address and token private, and the shell of the agent has an environment without secrets, so neither the spec nor the agent can call the REST routes of the app. The spec therefore asserts only what the database shows: the catalogue serves the routes of plugin data, one real Haiku turn ran through the window, `notes-data/notes` is in `plugin_collections`, and the plugin data tables exist. The checks that need a route (a note over REST, `plugin_data.files.*`, `plugin_data.vector_search`, an `agent_wake` reaction with no `session_approval_asks` row) print `SKIP` with this reason. Steps 2 to 5 above prove them on a host of its own.

**Gaps at the tip it was written on.** The routes come from the protocol catalogue at run time, never from a guess. Where the tree has no route, the step prints `SKIP` with the reason (a skip is not a failure):

- `ETag` and `If-Match` are built. Step 2 reads the `ETag` of the GET and sends it as `If-Match`; the `version` of the body still works.
- Files and vector search use the REST routes (`plugin_data.files.*`, `plugin_data.vector_search`) in both modes: a raw PUT, a GET, a Range GET (206), a DELETE and a text search. The vector part needs an embedding seam: `--fake` has one (`fake:hash`, no network); the live host has none, so there it is a `SKIP` that says so.
- `--fake` calls `createPluginReaction` in process. Live mode creates the reaction through the REST route `plugin_data.reactions.create`, with the binding as body (step 5). The live agent has no note tool: the binding gives it `bash`, and the template tells it one `bun -e` fetch that creates the derived note over REST with the launch token.
- The app has no page that lists notes: step 6 proves the browser path and prints the gap unless `--ui-path` names a page.
- Finding, fixed: a wake laid `approvals.autoApprove = <binding access>` over the session config, but a turn request may not raise the level of the agent (`auto_approve_not_allowed`, `packages/agent/src/Turn.ts`), so a default agent (level none) refused every wake. The agent source now folds the wake's access into the agent's own defaults for a woken turn, so the request equals the defaults and the default agent works. `--fake` no longer sets the agent default.
