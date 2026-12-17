# Plugin data

Status: Partly built. Steps p0 to p2 exist: the pure module in `packages/core/src/plugin-data/` (manifest, name rules, lifecycle, JSON Schema check, filter), the ledger and document tier storage, and the in-process API `ctx.data` (`packages/plugin-data`). Events, vectors, files, the table tier and the public API (p2b) are planned: see `specs/2026-12-17-plugin-data-plan.md`.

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

## Public API: plugin_data.* (step p2b)

Plugin collections have a public API: ten fixed methods over REST and WebSocket (`packages/protocol/src/methods/PluginData.ts`, bound in `apps/agent-harness-api/src/Bindings.ts`, host calls in `packages/host/src/methods/PluginData.ts`). The collection is a path segment, so a hot-loaded plugin needs no new route. Every method calls the same `PluginCollection` service as plugin code: the API adds no rule of its own.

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
| `plugin_data.openapi` | `GET .../plugin-data/openapi.json` (REST only; see "Per-collection OpenAPI") | `plugin_data:read` |

- **Record envelope.** `{ id, version, data, created_at, updated_at, scope_kind, scope_id }`. `data` is the plugin's own JSON. The case mapping never touches it (an open `z.record` is skipped in both directions), so a plugin may use any key spelling.
- **Closed by default.** A collection is served only when its manifest says `api: "read"` or `"read_write"` (default `none`) AND the user allowed it: the `data` row option `apiAllow` is a list of `"<plugin>/<collection>"` entries, or `"*"` (plain data; default empty). A write needs `read_write` (a read-only collection answers `forbidden_scope`). A closed or unknown collection, and a missing record, answer `plugin_data_not_found` (404): a closed collection is not revealed. Unmounting a plugin removes its collections from the list at once.
- **Scopes of a call.** `scope_kind` and `scope_id` name where the record lives. `user` is the caller (another id: `forbidden_scope`), `global` is `global`, `project` and `session` go through the access policy (a project needs view for a read and admin for a write; a session `canView` and `canRun`). A read with no `scope_kind` takes every scope of the collection that needs no id, the later one winning on an id; a write takes the first scope of the manifest.
- **Errors.** `invalid_input` (422: schema, filter, scope), `version_conflict` (409), `plugin_data_quota` (429), `plugin_data_not_found` (404), `forbidden_scope` (403). `plugin_data_not_found` is new. The `Retry-After` header on a 429 is not sent yet: `details.retryAfterSeconds` carries it.
- **Tokens.** `plugin_data:read`, `plugin_data:write` and `plugin_data:admin` (reserved, no method yet). Narrowing a token to one collection (`plugin_data:read:<plugin>/<collection>`) is open: the dispatcher checks only whole scopes today.
- **Version checks and retries.** `version` is the read version in the params; the REST layer reads no `If-Match` header and sends no `ETag` yet (the envelope's `version` is the same number). `Idempotency-Key` is read only where a method has an `idempotency_key` param; create and batch have none yet, so a retry of a create with a fixed `id` answers `version_conflict`.
- **Runtime OpenAPI.** The generated OpenAPI document lists the nine generic methods. A per-collection document at `.../plugin-data/openapi.json` (the JSON Schema of each opened collection) is not built.
- **Full trust.** Plugins are not sandboxed, and the API is not a second wall: it serves only what the manifest opened and the user allowed.

### SDK: collection<T>()

`sdk.pluginData.*` is generated from the catalogue like every other group (`sdk.pluginData.list({ plugin, collection, ... })`). `sdk.pluginData.collection<T>(plugin, name)` (`apps/agent-harness-client-sdk/src/PluginData.ts`) is a typed helper over those functions, with no transport of its own. `T` types `data`, which keeps its own key spelling.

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

`plugin_data.subscribe` and SSE (step p3c), `plugin_data.vector_search` (p4), files (p5), reactions (p3b), `ETag` and `If-Match`, `Idempotency-Key` on create and batch, and a token narrowed to one collection.

SSE (`plugin_data.subscribe`) and the generic stream adaptor are still proposed.

## Per-collection OpenAPI

`GET /api/v1/harness/plugin-data/openapi.json` (method `plugin_data.openapi`, scope `plugin_data:read`) answers the OpenAPI 3.1 document of the fixed `plugin_data.*` routes plus one entry per served collection. The binding reads the live registry through the host (`pluginDataCollections`, `pluginDataSchema`) and calls the pure function `pluginDataOpenApi(base, collections)` (`packages/protocol/src/generate/PluginData.ts`), so a collection a plugin adds appears at once. For each served collection the document has:

- `components.schemas["<plugin>.<collection>"]`: the record envelope, with `data` set to the collection's JSON Schema.
- Concrete paths (`/plugin-data/<plugin>/<collection>/records`, ...) with an `x-collection` and an `x-record-schema` extension on each operation.
- Only the read operations when the collection's served level is `read`. A collection that is not served (`api` is `none`, or the user did not allow it) is left out.
