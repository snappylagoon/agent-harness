# Plugin data

Status: Partly built. Steps p0 to p3 exist: the pure module in `packages/core/src/plugin-data/` (manifest, name rules, lifecycle, JSON Schema check, filter), the ledger and document tier storage, and the in-process API `ctx.data` (`packages/plugin-data`). Change events (p3) are built. Reactions (p3b), the SSE stream (p3c), vectors, files, the table tier and the public API (p2b) are planned: see `specs/2026-12-17-plugin-data-plan.md`.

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
| `file` | `{ max_size, mime_types, multiple, private }`; needs a declared field of type `file` | none |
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

Not part of step p3: reactions that wake an agent (p3b) and the SSE stream (p3c).

The public REST, SSE and WebSocket API (step p2b) is still proposed.
