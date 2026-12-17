Status: Research

# Plugin-owned durable state: how other systems do it

Date: 2026-12-17. Scope: a mechanism for agent-app plugins to own durable database state on SQLite, libSQL and PostgreSQL.

Evidence tags: **[doc]** read in the cited primary doc in this session. **[bg]** background knowledge, not re-fetched in this session; verify before you rely on it. Several fetched pages did not state limits or internals; those gaps are marked "not stated".

## 1. Systems studied (the 10 most instructive)

### 1.1 Backstage: one logical database (or schema) per plugin, plugin-owned knex migrations

- Model: typed tables. Plugin owns its tables entirely.
- Declaration: plugin asks for `coreServices.database`, gets a knex client scoped to that plugin. No schema DSL; the plugin ships SQL migrations. [doc] https://backstage.io/docs/plugins/backend-plugin/ and https://backstage.io/docs/backend-system/core-services/database/
- Migrations: "The framework does not manage schema migrations." Built-in plugins use knex; a plugin may use any approach. [doc] Plugin runs `client.migrate.latest({ directory })` itself and can skip it with `database.migrations.skip`. [doc]
- Isolation: the service is scoped per plugin so table names do not collide. [doc] Default mode is one database per plugin. `pluginDivisionMode: schema` (PostgreSQL only) gives one schema per plugin inside one database, with optional `schemaPrefix`; the combined name must stay under 63 bytes. Schema mode needs CREATE SCHEMA, not CREATEDB. [search result, Backstage tutorial "configuring plugin databases": https://backstage.io/docs/tutorials/configuring-plugin-databases]. With no config, each plugin gets its own in-memory SQLite. [doc]
- API sketch [doc]:
  ```ts
  env.registerInit({ deps: { database: coreServices.database }, async init({ database }) {
    const knex = await database.getClient();
    await knex.migrate.latest({ directory: resolvePackagePath('@x/plugin', 'migrations') });
  }});
  ```
- Limits: per-plugin pool (example `pool.max: 5`), override at `backend.database.plugin.<id>.knexConfig`. [doc]
- Criticism: no framework migration tracking, so every plugin reinvents it. Isolation is by convention of the handed-out client: nothing stops a plugin with raw credentials from reading others (credentials are shared in schema mode). [inference]. Tables need dialect-portable knex code; plugins drift to PostgreSQL-only SQL. [bg]

### 1.2 Convex components: isolated tables behind a typed API boundary

- Model: typed tables with validators, per component. [doc] https://docs.convex.dev/components/understanding
- Declaration: each component has its own schema definition with validators. Validators check arguments and return values at the component boundary. [doc]
- Isolation: a component cannot read the app's tables, files, env vars or scheduled functions unless passed in. The app cannot mutate component data directly; it calls the component's functions. [doc] https://docs.convex.dev/components
- Transactions: each component mutation call is a sub-transaction. A throw rolls back only that sub-transaction, so the caller can catch it. [doc]
- Migrations: not stated on the fetched pages. [bg] Convex schemas are push-based and validated; data migrations are done by the author with a migrations component.
- Limits/criticism: no numeric limits stated. Cost of the model: all access goes through function calls, so ad-hoc cross-component queries and joins are impossible by design. [inference]
- Lesson: the strongest isolation here comes from the API boundary, not from naming.

### 1.3 Mattermost plugin KV store: namespaced bytes, no schema

- Model: key-value, `[]byte` values, "unique per plugin". [doc] https://raw.githubusercontent.com/mattermost/mattermost/master/server/public/plugin/api.go
- API [doc]:
  ```go
  KVSet(key string, value []byte) *model.AppError
  KVSetWithExpiry(key string, value []byte, expireInSeconds int64) *model.AppError
  KVCompareAndSet(key string, oldValue, newValue []byte) (bool, *model.AppError)
  KVGet(key string) ([]byte, *model.AppError)
  KVList(page, perPage int) ([]string, *model.AppError)   // sorted by key
  KVDeleteAll() *model.AppError
  ```
  Also `KVSetWithOptions`, `KVListWithOptions` (prefix), `KVCompareAndDelete`. Names confirmed in the Go package index. [doc] https://pkg.go.dev/github.com/mattermost/mattermost/server/public/plugin#API
- Namespacing: the host binds the plugin id; plugins cannot name another plugin's keys. Prefix `mmi_` is reserved for helpers. [doc]
- Versioning and migrations: none by the platform. Plugins store a schema-version key themselves. [bg]
- Limits: key length not stated in the fetched source. [bg] Key is limited to about 150 chars in the `PluginKeyValueStore` table.
- Criticism: no query beyond prefix list; plugins that need relations or filters end up with their own tables or an external store. [bg, inference] Compare-and-set is the only concurrency tool.

### 1.4 Discourse PluginStore: shared JSON table, and the maintainers say "use your own tables"

- Model: one shared table `plugin_store_rows` (plugin_name, key, type_name, value). [bg] Maintainer guidance: use PluginStore only for "tiny amounts of data" and "create your own tables via migrations if the PluginStoreRow can't be queried the way you want." [search result] https://meta.discourse.org/t/adding-a-method-get-like-to-pluginstore-class/125026/4 , https://meta.discourse.org/t/what-are-appropriate-uses-of-pluginstore/154346
- Collision problem: because the table is shared by plugins and core, plugins put a namespace inside `key`; id and plugin_name cannot identify rows safely. [search result, same thread]
- Own tables: plugins ship Rails migrations in `db/migrate`. No official table-prefix rule found; the polls and policy plugins are cited as examples. Reversible migrations are suggested for uninstall. [search result]
- Lesson: a shared KV table is a good starter and a trap at scale; the community converged on real tables.

### 1.5 WordPress custom tables: shared database, prefix convention, version option

- Model: typed tables in the one site database, plus the `wp_options` key-value table. [doc] https://developer.wordpress.org/plugins/creating-tables-with-plugins/
- Declaration: raw `CREATE TABLE` string passed to `dbDelta()`, which diffs against the live table and alters it. Name is built from `$wpdb->prefix` (site owner can change it). [doc]
- Versioning: plugin stores its own version option and compares on `plugins_loaded`, because the activation hook does not fire on updates (since WP 3.1). [doc]
- Isolation: none. Any plugin runs any SQL on any table. Prefix is a naming convention only. [doc, inference]
- Criticism: `dbDelta` is famously strict (two spaces before PRIMARY KEY, `KEY` not `INDEX`, one field per line, lowercase types). [doc] Uninstall cleanup is not covered by the guide. [doc] Diff-based migrations cannot express renames or data fixes. [bg]

### 1.6 Nextcloud apps: ordered, versioned migration classes over a shared database

- Model: typed tables in the shared database; apps get tables via migrations. [doc] https://docs.nextcloud.com/server/latest/developer_manual/basics/storage/migrations.html
- Declaration: PHP classes `Version<appver>Date<timestamp>` in `lib/Migration/`, three phases: preSchemaChange, changeSchema (receives an `ISchemaWrapper` built on Doctrine DBAL, so it is dialect-neutral), postSchemaChange (data copy). Since Nextcloud 30, PHP attributes such as `CreateTable`, `AddColumn`, `ModifyColumn` record metadata admins can view. [doc]
- Rules: never edit a shipped migration; the system records which ones ran. Large-table index adds go through an event listener, not the upgrade step. [doc]
- Isolation: none beyond convention (prefix applied by the query builder). [bg]
- Lesson: a neutral schema-builder API plus an ordered ledger works across SQLite, MySQL and PostgreSQL. [inference, supported by doc] The cost is long-lived dialect lowest-common-denominator types. [bg]

### 1.7 PocketBase: collections as the unit, JS migrations as the ledger

- Model: typed collections (tables with a rule system) created by the admin UI, API or code. [doc] https://pocketbase.io/docs/js-migrations/
- Declaration:
  ```js
  migrate((app) => {
    const c = new Collection({ type: "base", name: "notes",
      fields: [{ name: "title", type: "text", required: true }],
      listRule: "@request.auth.id != ''" });
    app.save(c);
  }, (app) => app.delete(app.findCollectionByNameOrId("notes")));
  ```
  [doc, abbreviated]
- Migrations: files in `pb_migrations`, run in a transaction, applied names tracked in `_migrations`. Dashboard changes auto-generate migration files. `migrate collections` writes a full snapshot; import is additive by default, destructive only if asked. [doc]
- Gotchas: auto-migrations clutter history (squash then `history-sync`); restart `serve` after manual migrate so cached collection state refreshes; down function optional. [doc]
- Isolation: none; one flat collection namespace. Access rules per collection are the permission model. [doc, bg]
- Lesson: schema as data (collection definitions) plus per-collection rules gives a good validation and permission story.

### 1.8 Strapi and Payload: plugins contribute content types / collections

- Strapi: schema in `schema.json` (`kind`, `collectionName`, `attributes`, `options`). Plugin-provided names use the `plugin::name.type` UID pattern, app types `api::x.y`. Lifecycle hooks (`beforeCreate`, `afterUpdate`...) are per content type. [doc] https://docs.strapi.io/cms/backend-customization/models . The fetched page did not explain how schema changes are applied. [bg] Strapi syncs tables from schemas at boot (auto-diff), which can drop or rename data.
- Strapi gaps [doc]: hooks do not fire for raw knex queries nor for bulk Document Service calls; `unique` is not enforced on drafts.
- Payload: plugin = function from config to config. [doc] https://payloadcms.com/docs/plugins/overview . A plugin can append to `collections`. The fetched page says nothing on slug namespacing or migrations. [bg] Payload has generated migrations per DB adapter (Drizzle for SQLite and PostgreSQL), and collection slugs are global, so plugins collide unless they prefix.
- Lesson: declarative schema merged into the host config is convenient, but without a namespace in the id and a reviewed migration step, auto-sync is dangerous.

### 1.9 Cloudflare Durable Objects SQLite: private database per object, plain SQL

- Model: each object has its own embedded SQLite database; plugin runs SQL. [doc] https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- API [doc]:
  ```ts
  const sql = this.ctx.storage.sql;
  this.ctx.storage.transactionSync(() => {
    sql.exec("UPDATE items SET qty = qty - 1 WHERE id = ?", id);
  });
  ```
  `exec` cannot run BEGIN/SAVEPOINT; cursors must be consumed before the next `await`; `databaseSize` is exposed.
- Migrations: not covered on the API page; examples run `CREATE TABLE IF NOT EXISTS` in the constructor. [doc] Class-level migrations only enable the backend. [doc] [bg] Many users hand-roll a `_migrations` table.
- Billing: every row written and every index update is billed. [doc] Lesson: a per-plugin write budget and size meter is feasible when the database is physically separate.
- Isolation: strongest (physical). Cost: no cross-object queries.

### 1.10 Supabase / PostgreSQL schemas and RLS: the permission layer

- Model: typed tables in schemas; row-level policies decide access. [doc] https://supabase.com/docs/guides/database/postgres/row-level-security
- Points that matter for us [doc]: grants are checked first, then policies; policies act as an added WHERE; enable RLS on every table in an exposed schema; revoke default grants; index every column used in policies; views bypass RLS unless `security_invoker = true` (PG 15+); service role bypasses RLS; a `security definer` function needs `set search_path = ''`; mutually recursive policies fail (`42P17`).
- Hasura (not fetched) [bg]: permission rules per role per table, evaluated as SQL filters; schema is the database schema, migrations are CLI-driven files. Same model, one more engine.
- Lesson: PostgreSQL gives real namespace and permission primitives (schema, role, grant, RLS). SQLite and libSQL give none of them in-process. Any design that relies on them is PostgreSQL-only.

### 1.11 Briefly: others

- Deno KV: hierarchical array keys, arbitrary values, `atomic().check({key, versionstamp}).set().commit()` for optimistic concurrency; SQLite locally, FoundationDB in production; still flagged unstable. [doc] https://docs.deno.com/deploy/kv/manual/ . Good model for the KV surface.
- Home Assistant `Store` helper [bg; page redirected and not read]: versioned JSON file per key under `.storage/` with `version`, `minor_version` and an `async_migrate_func`, delayed writes. Good model for a plugin schema-version plus migrate-function contract on document data. The recorder uses a SQLAlchemy database with core-owned schema; integrations do not own tables. [bg]
- VS Code / Obsidian [bg]: `globalState`/`workspaceState` (small key-value, JSON), `storageUri` (a private folder), `SecretStorage`. Obsidian `loadData`/`saveData` is one JSON file per plugin. No schema, no migrations; the plugin handles versions. Works for settings, fails for volume or queries.
- Directus [bg]: collections are real tables, introspected from the database and described in `directus_collections`/`directus_fields`; extensions ship migrations via knex. Not read in this session.

## 2. Comparison

| System | Model | Schema declared by | Migrations | Isolation | Permissions | Query power | Main criticism |
|---|---|---|---|---|---|---|---|
| Backstage | typed tables | plugin SQL/knex | plugin-run knex, no ledger by host | database or PG schema per plugin | none (shared credentials) | full SQL | every plugin reinvents migrations |
| Convex components | typed tables | validators per component | author-run | strict, API boundary | by API surface | via component functions only | no cross-component queries |
| Mattermost KV | KV bytes | none | plugin keeps version key | key scope bound to plugin id | host-enforced scope | prefix list | no filters, tiny values |
| Discourse | shared JSON KV, then own tables | none / Rails migrations | Rails | `plugin_name` + key convention | none | none on KV | KV traps; moved to tables |
| WordPress | typed tables + options | raw SQL via dbDelta | version option + diff | prefix convention only | none | full SQL | strict parser; no isolation |
| Nextcloud | typed tables | schema-wrapper PHP | ordered classes + ledger | prefix convention | none | full SQL | never edit shipped migrations |
| PocketBase | typed collections | collection objects | JS files + `_migrations` | flat namespace | per-collection rules | filter API | auto-migration clutter |
| Strapi/Payload | typed content types | JSON/TS config | auto-sync / generated | UID namespace (`plugin::`) | role plugin | ORM | hooks skipped on bulk/raw |
| Durable Objects | typed tables | plain SQL | by hand | physical DB per object | none | full SQL | no cross-object query |
| Supabase | typed tables + RLS | SQL | SQL migration files | schemas, roles | grants + RLS | full SQL | PG-only; policy performance |

## 3. Options for us

Context to hold fixed: three dialects (SQLite, libSQL, PostgreSQL). Existing code uses MikroORM-style entities with snake_case columns (see `AGENTS.md`).

### 3.1 Option A: table prefix per plugin (`plg_<id>__<table>`)

- Works on all three dialects with identical DDL. [inference]
- PostgreSQL identifier limit is 63 bytes. SQLite has no practical limit. Prefix plus table must be validated against 63. [doc: Backstage notes the 63-byte schema name limit]
- Isolation is naming only. A plugin that gets raw SQL can touch anything (the WordPress outcome). Isolation holds only if the host owns the query path (a query builder that rewrites table names, or no raw SQL).
- Uninstall: drop tables by prefix; easy to enumerate if the host keeps a registry.
- Migrations: one ledger table `plugin_migrations(plugin_id, id, applied_at, checksum)`.
- Weakness: foreign keys to core tables are possible and create coupling; must be forbidden or whitelisted.

### 3.2 Option B: schema (namespace) per plugin

- PostgreSQL: native `CREATE SCHEMA`, per-schema roles, `search_path`, `GRANT`. Strong, and permissions can be enforced by the database. [doc: Backstage schema mode, Supabase grants]
- SQLite: no schemas. `ATTACH DATABASE` can give one file per plugin with a schema name. [bg] Cross-database foreign keys and transactional atomicity across files are weak (WAL mode atomicity across attached files is not guaranteed). Hosted libSQL/Turso may not allow ATTACH [bg, verify]. So B is a different physical layout on SQLite than on PostgreSQL. That doubles the test matrix.
- Result: best on PostgreSQL, awkward elsewhere. Do not make it the only path.

### 3.3 Option C: one shared JSONB table with a JSON Schema per collection

Shape: `plugin_documents(plugin_id, collection, id, data JSON, version, created_at, updated_at)` plus `plugin_collections(plugin_id, collection, json_schema, schema_version)`.

- All dialects: PostgreSQL `jsonb` (GIN index, `@>`, jsonpath); SQLite/libSQL store JSON as TEXT and use `json_extract`, with generated columns plus indexes for hot fields [bg]. Query features differ; define a small portable filter language (equality, range, `in`, order, limit) and compile it per dialect.
- Isolation is exact and cheap: the host adds `plugin_id = ?` to every statement and the plugin never sees SQL. The Mattermost and Convex pattern.
- Validation: host validates with JSON Schema on write (Ajv or similar), like Convex validators at the boundary. [doc] Schema changes are data migrations written as functions on documents (Home Assistant `async_migrate_func` pattern [bg]).
- Weakness: no database-enforced foreign keys or uniqueness (unless via generated unique index), weak large-scan performance, no joins with core tables. Discourse's experience: fine for tiny data, then people want tables. [search result]
- Limits to enforce: max document bytes, max documents per plugin, max collections.

### 3.4 Option D: hybrid (recommended)

Two tiers behind one host-owned API:

1. **Document tier (default).** Option C. Covers most plugins (settings, caches, small records, per-session state). Zero DDL, so safe on all three dialects, and trivially uninstallable (`DELETE WHERE plugin_id`).
2. **Table tier (opt-in, declared).** The plugin declares entities in a neutral manifest; the host generates DDL for the active dialect with prefix `plg_<id>__` (Option A) and runs migrations from a ledger. On PostgreSQL the host may place them in a `plg_<id>` schema instead with a limited role (Option B) behind the same API. The plugin never writes raw SQL; it calls `plugin.db.collection('x')`. This is the Convex boundary applied to a prefixed or schema-scoped table.

Rationale: tier 1 gives isolation by construction; tier 2 is only for data that needs indexes, uniqueness or volume. Both go through the same CRUD and validation surface, so a collection can graduate from document to table without plugin API changes (a host-run data migration).

## 4. Recommended patterns to replicate

1. **Host-owned data API, no raw SQL for plugins** (Convex boundary, Mattermost scope binding). Plugin id is bound by the host from the plugin's identity, never passed as an argument.
2. **Single migration ledger owned by the host** (Nextcloud, PocketBase `_migrations`): ordered ids, checksum, never edit a shipped migration, each migration in a transaction, optional `down`. Avoid Backstage's "each plugin reinvents it".
3. **Neutral schema description** (Nextcloud `ISchemaWrapper`, PocketBase collections): column types limited to a portable set (text, integer, real, boolean, timestamp, json, blob). Generate DDL per dialect. Avoid dbDelta-style diffing and Strapi-style boot auto-sync; diff may suggest a migration but a human-reviewed file applies it.
4. **Namespacing in the identifier** (`plugin::name.type` from Strapi; prefix from WordPress): validate `plugin_id` charset and length so prefix+name fits 63 bytes.
5. **Validation at the boundary** with JSON Schema per collection (Convex validators), applied on write, and on read for migrated data. Store `schema_version` per row for lazy migration.
6. **Version contract with migrate function** for documents (Home Assistant Store).
7. **Optimistic concurrency** (Deno KV versionstamp, Mattermost CompareAndSet): a `version` column and `update ... where version = ?`.
8. **Permissions as a manifest declaration** (own collections only by default; cross-plugin read needs an explicit grant by the user, recorded in a table). On PostgreSQL, add RLS or per-plugin roles as defence in depth (Supabase), but never as the only layer, because SQLite and libSQL lack it.
9. **Budgets** (Durable Objects billing, Backstage pool caps): max bytes, rows, collections per plugin; report through the existing meter if one exists.
10. **Lifecycle** (Strapi hooks, Discourse reversible migrations): `onInstall`, `onUpgrade`, `onUninstall`; uninstall drops or archives data by registry, never by guessing.
11. **Events** for change notification go through the existing event bus (per `AGENTS.md`), published in the same transaction path. Strapi shows the failure mode: hooks skipped on bulk or raw writes; keep one write path.

## 5. Pitfalls to avoid

- Shared KV table with namespace inside the key (Discourse): collisions and a ceiling on use.
- Prefix as the only isolation when raw SQL is allowed (WordPress).
- Auto-sync schema at boot (Strapi/Payload-style) for third-party code: destructive and hard to review.
- Relying on PostgreSQL schemas or RLS for the only isolation: SQLite and libSQL cannot match it.
- Cross-database `ATTACH` as the SQLite answer if the app needs transactions that span core and plugin data.
- Letting plugin tables hold foreign keys to core tables: blocks core migrations.
- Hooks that skip bulk or raw operations.

## 6. Open questions

- Does the app allow native-code plugins (raw connections)? If yes, only OS-level or process-level isolation is real; the above is cooperative.
- Is libSQL used embedded or remote? ATTACH and extension support differ; verify.
- Which filter language is the minimum for plugins? Needs a short spike against `json_extract` and `jsonb` for the same test cases.
- Should core entities (MikroORM) and plugin tables share one connection and transaction? Option D tier 2 assumes yes.

## 7. Sources

- https://backstage.io/docs/plugins/backend-plugin/
- https://backstage.io/docs/backend-system/core-services/database/
- https://backstage.io/docs/tutorials/configuring-plugin-databases
- https://docs.convex.dev/components
- https://docs.convex.dev/components/understanding
- https://raw.githubusercontent.com/mattermost/mattermost/master/server/public/plugin/api.go
- https://pkg.go.dev/github.com/mattermost/mattermost/server/public/plugin#API
- https://meta.discourse.org/t/adding-a-method-get-like-to-pluginstore-class/125026/4
- https://meta.discourse.org/t/what-are-appropriate-uses-of-pluginstore/154346
- https://developer.wordpress.org/plugins/creating-tables-with-plugins/
- https://docs.nextcloud.com/server/latest/developer_manual/basics/storage/migrations.html
- https://pocketbase.io/docs/js-migrations/
- https://docs.strapi.io/cms/backend-customization/models
- https://payloadcms.com/docs/plugins/overview
- https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://docs.deno.com/deploy/kv/manual/
