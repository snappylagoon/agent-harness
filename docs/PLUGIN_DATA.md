# Plugin data

Status: Partly built. Only step p0 exists: the manifest, the name rules, the lifecycle reducer and the JSON Schema check. They are a pure module in `packages/core/src/plugin-data/`. Storage, CRUD, events, vectors, files and the public API are planned: see `specs/2026-12-17-plugin-data-plan.md`.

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
