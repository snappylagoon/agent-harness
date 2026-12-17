# Plugin data

Status: Partly built. Steps p0 to p2 and p4 exist: the pure module in `packages/core/src/plugin-data/` (manifest, name rules, lifecycle, JSON Schema check, filter), the ledger and document tier storage, and the in-process API `ctx.data` (`packages/plugin-data`). Events, files, the table tier and the public API (p2b) are planned: see `specs/2026-12-17-plugin-data-plan.md`.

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
- **PluginCollection.** `get(id, scopes)`, `list({ scopes, filter, order, limit, after })` (limit up to 200, filter and order as in "Filter and query"), `count(scopes, filter)`, `create(data, { scope, id? })`, `update(id, data, { scope, expectedVersion?, merge? })`, `upsert`, `delete` (soft), `batch(ops)` (1 to 100 writes, one unit of work, all or none) and `transaction(fn)` (one unit of work, a handle bound to it). A stale `expectedVersion` raises `version_conflict`. Every write is checked against the JSON Schema (`invalid_input` with the dotted paths). Fields marked `secret` are stored as they are: events redact them (step p3).
- **Scopes.** A scope is `{ kind, id }` and its kind must be in the manifest `scopes`. A read takes an ordered scope list, for example `[user, project]`. On the same id the later scope wins. A write names exactly one scope.
- **Budgets.** Before an insert the service checks `limits.max_rows` and `limits.max_bytes` (live rows and JSON text length of the whole collection, all scopes). When the manifest sets none, the `data` row options `maxRows`, `maxBytes` and `ratePerMinute` (plain numbers) apply. Each plugin also has a sliding one-minute write window, read from the kernel clock. A refusal raises `plugin_data_quota` with `{ what, limit, used, retryAfterSeconds? }`.
- **Unmount and purge.** Unmounting keeps the data (`disable` sets the state `disabled`, the rows stay). `purge(plugin, collection)` is the one way to remove data: state `removing`, every row hard-deleted, state `removed`.
- **Not a sandbox.** Plugins are full trust. The budgets stop a mistake, not an attack. libSQL is the only driver in the packaged app. The code also runs on SQLite and PostgreSQL through the same layer.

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
