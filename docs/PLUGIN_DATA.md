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
