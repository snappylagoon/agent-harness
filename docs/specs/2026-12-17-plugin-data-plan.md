# Plugin data: durable state, change events, vectors and files for plugins

<<<<<<< HEAD
Status: Proposed, 2026-12-17 (written against `dev` at `7d368e35`). Step p0 is built (manifest types, name rules, lifecycle reducer and JSON Schema validation in `packages/core/src/plugin-data/`; page `docs/PLUGIN_DATA.md`). Step p1 is built (ledger tables, document tier repository, checksum ledger in `packages/storage/src/orm/mikro/`); step p2 is built in-process (`packages/plugin-data`: `ctx.data`, `PluginCollection`, budgets; p2b, the public API, is built in part: the nine `plugin_data.*` methods on REST and WebSocket, scopes, the closed-by-default `api` switch and `apiAllow`, the case guard for `data` and the registry in `DataService`; the SDK helper `sdk.pluginData.collection<T>()` and the CLI group `plugin-data` are built; `ETag` and `If-Match`, `Idempotency-Key` on create and batch, per-collection OpenAPI and resource-narrowed tokens are left open (docs/PLUGIN_DATA.md, "Public API")). Step p3 is built: `plugin_events`, the one write path `writeRecord`, `seq` with the PostgreSQL advisory lock, the bus wake `plugin.<plugin>.<collection>.<op>`, replay by `after_seq`, retention and `cursor_expired`, `mayReceive` scope rules and UI invalidation (docs/PLUGIN_DATA.md, "Change events"); reactions (p3b) and the SSE stream (p3c) are NOT part of it. Spike p3a: row, event and wake are atomic in one unit on libSQL; the PostgreSQL lock and cross-process libSQL are not yet proven ([reports/2026-12-17-plugin-events-spike.md](reports/2026-12-17-plugin-events-spike.md)). The rest is still proposed. Research: `research/2026-12-17-plugin-db-models.md`, `research/2026-12-17-plugin-db-events.md`, `research/2026-12-17-plugin-db-vectors-and-blobs.md`. Step p5 is built (file scope in `packages/plugin-data`, `plugin_files` table, quota, GC, presign; REST routes wait for p2b). Step p4 is built (vector port, generations, per-collection drain, hybrid search with a minimal text path, `embeddingFor` on the embedding seam); left from p4: sqlite-vec, libSQL native vectors, FTS5/tsvector wiring.
=======
Status: Proposed, 2026-12-17 (written against `dev` at `7d368e35`). Step p0 is built (manifest types, name rules, lifecycle reducer and JSON Schema validation in `packages/core/src/plugin-data/`; page `docs/PLUGIN_DATA.md`). Step p1 is built (ledger tables, document tier repository, checksum ledger in `packages/storage/src/orm/mikro/`); step p2 is built in-process (`packages/plugin-data`: `ctx.data`, `PluginCollection`, budgets; p2b, the public API, is built in part: the nine `plugin_data.*` methods on REST and WebSocket, scopes, the closed-by-default `api` switch and `apiAllow`, the case guard for `data` and the registry in `DataService`; the SDK helper `sdk.pluginData.collection<T>()` and the CLI group `plugin-data` are built; `ETag` and `If-Match`, `Idempotency-Key` on create and batch, per-collection OpenAPI and resource-narrowed tokens are left open (docs/PLUGIN_DATA.md, "Public API")). Step p3 is built: `plugin_events`, the one write path `writeRecord`, `seq` with the PostgreSQL advisory lock, the bus wake `plugin.<plugin>.<collection>.<op>`, replay by `after_seq`, retention and `cursor_expired`, `mayReceive` scope rules and UI invalidation (docs/PLUGIN_DATA.md, "Change events"); reactions (p3b) are NOT part of it. Step p3c is built: one generic SSE adaptor for every stream method (`StreamBinding.sse`, `sseRoutes()`, `SseStream.ts`), the single-use 60 second stream ticket, and `plugin_data.subscribe` on WebSocket and SSE; a browser `EventSource` needs a ticket (it cannot send a header), and no `access_token` query param exists. Spike p3a: row, event and wake are atomic in one unit on libSQL; the PostgreSQL lock and cross-process libSQL are not yet proven ([reports/2026-12-17-plugin-events-spike.md](reports/2026-12-17-plugin-events-spike.md)). The rest is still proposed. Research: `research/2026-12-17-plugin-db-models.md`, `research/2026-12-17-plugin-db-events.md`, `research/2026-12-17-plugin-db-vectors-and-blobs.md`. Step p5 is built (file scope in `packages/plugin-data`, `plugin_files` table, quota, GC, presign; REST routes wait for p2b).
>>>>>>> step/p3c

## Goal

A plugin can keep **durable state** in the database without writing SQL and without touching core tables. It works the same on libSQL, SQLite and PostgreSQL. The plugin declares **collections**. The host owns the schema, the migrations, the CRUD, the **change events**, the **vectors** and the **files**. A user can react to a collection change (automation, webhook, agent wake), as they will for issues.

## Decisions to confirm (open for the owner)

1. **Two tiers, one API.** `document` tier (default): one shared table, JSON data, JSON Schema per collection. `table` tier (opt-in): the host generates typed tables from a neutral manifest. Recommended; both use the same `PluginCollection` API so a plugin can move up a tier.
2. **No raw SQL for plugins.** The host gives a scoped collection API only. A plugin never gets `mikro` or the connection.
3. **Own DDL path, not `ENTITIES`.** `createSchema` is static and has no migrations today (`packages/storage/src/orm/mikro/Storage.ts:62-124`). Plugin tables use a separate, versioned migration ledger.
4. **Scope of data (decided): one collection, scope as data.** Every record carries `scope_kind` and `scope_id` (`global`, `user`, `project`, `session`; the set is an open enum owned by one const, so a new kind needs no migration). The manifest lists the `scopes` a collection allows. A collection has one schema, one migration history, one event stream, one vector index and one file scope, whatever the scope. A read may span scopes (for example `user` + `project`, project wins on the same key). Two collections per plugin would copy the schema and the migrations and could not query across scopes. Default scope `user`.
5. **Agents never ask for tool permissions (decided).** An agent woken by a reaction (and any unattended agent run) never stops for an approval. The binding of the reaction is the approval: made once, by the user, shown with the exact tool set and access level, and fixed at that point. A tool outside that set is not offered, not asked. See "Reactions".
6. **SSE is generic (decided).** One SSE adaptor serves every stream method (`events.subscribe`, `turns.follow`, `plugin_data.subscribe`, and the rest), not only plugin data. See "Public API".
7. **Events:** one write path, event row in the same transaction, replay by sequence. No triggers, no ORM hooks, no logical decoding.
8. **Vectors and files** are ports (`VectorPort`, `BlobPort`) that collections reference by field type. The file port reuses `IFileStore`.
9. **Trust:** plugins stay full-trust in-process code (`docs/PLUGINS.md`). The collection API gives isolation by API boundary and by quota. It is not a security sandbox. The doc says so.

## What exists today (read before you build)

- **Storage:** contracts in `packages/storage/src/Storage.ts`; one shared MikroORM layer for all three dialects (libSQL counts as sqlite). Entities are static `EntitySchema` rows in `ENTITIES`. libSQL is file mode only. Only the libSQL driver is in `BUNDLED_MODULES`.
- **Migrations:** none. SQLite family: create tables, add missing columns only, `schema_version` table (`SCHEMA_VERSION = 1`). PostgreSQL: create missing tables under `pg_advisory_xact_lock` (`packages/storage-mikro-postgres/src/Storage.ts:34-59`). Both pieces are reusable.
- **Events:** `emitEvent(unit, type, subject, data)` inserts into `events` in the unit and wakes readers after commit (`repositories/Emit.ts`, `StoredBus.ts`). `EventType` is a closed const; the app invalidates only listed families (`useBusInvalidation.ts`). Retention: 7 days or 100,000 rows. Known gaps G1 (Postgres `seq` not in commit order), G3 (`mayReceive` lets events with no `session_id` or `project_id` through), G6 (consumer gaps), no per-type scope (`docs/specs/2026-12-14-events-pubsub-gaps-plan.md`).
- **Issues are the pattern for entity, repository, service, API, scopes and tools. They do not publish events yet** (`repositories/Issues.ts` never calls `emitEvent`; the UI polls). The events gaps plan (I4) adds them. Plugin events must not wait on I4, but must reuse its design (ids-only payload, project-role path in `mayReceive`).
- **Plugins:** `definePlugin`, `ctx.*` registries and seams (`packages/kernel`). A plugin can get `ctx.root.storage.unitOfWork()` (fixed repositories only). No plugin-owned storage or KV exists. Plugin state today is files under a state folder.
- **Vectors:** `session_vectors` (blob, Float32 LE, brute force by default, optional pgvector). It is tied to sessions by a foreign key and by `within` kinds. sqlite-vec is not used. The `embedding` seam is global: one model.
- **Files:** `IFileStore` (`packages/sessions/src/files/FileStore.ts`): content-addressed per tenant, local, S3 and memory adapters, `presign`. No owner scope, no quota, no GC. The desktop yaml has no `files` row. `session_files` is session-bound.
- **Rules:** `AGENTS.md` (naming, state machines, shared constants, evidence gate for tool descriptions), `docs/BUNDLE_CONTRACT.md`, `bundle-safety` skill.

## Design

### Collection manifest (step p0)

A plugin passes plain data (loader-safe) to `ctx.data.collection(...)`:

```
{ name, tier: "document" | "table", scopes: ["user", "project", "session", "global"],
  schema_version, schema: <JSON Schema object>,
  fields?: { <field>: { type: "text|int|real|bool|json|time|vector|file", index?, unique?, ... } },
  vector?: { field, from, model, dimension, metric },
  file?: { maxSize, mimeTypes, multiple, private },
  limits?: { max_rows, max_bytes } }
```

- Names: lowercase words with single hyphens. Table names `plg_<plugin>__<collection>` (63-byte limit checked at declare time).
- `migrations`: an ordered list `[{ version, up }]`, with `up` a neutral op list (`add_field`, `add_index`, `rename_field`, `backfill` as a named function). A shipped migration is never edited (checksum in the ledger; a mismatch refuses the mount).
- Document tier: a migrate function per `schema_version`, applied lazily on read and in a batch on upgrade.

### Storage model (step p1)

- Ledger tables (real entities, in `ENTITIES`): `plugin_collections` (plugin, name, tier, schema_version, state, checksum), `plugin_migrations` (plugin, collection, version, checksum, applied_at), `plugin_records` (document tier: `tenant, plugin, collection, scope, scope_id, id, version, data, created_at, updated_at, deleted_at`, unique on `(tenant, plugin, collection, scope, scope_id, id)`).
- Table tier: DDL generated per dialect from the manifest, run in one transaction (advisory lock on PostgreSQL, `schema_version`-style guard on SQLite). Add-only by default; drop and rename need an explicit migration op.
- JSON: `jsonb` on PostgreSQL, text with JSON functions on SQLite and libSQL. Indexed fields in the document tier use generated columns (SQLite) or expression indexes (PostgreSQL), declared with `index: true`.
- **Collection lifecycle (one reducer, transition table):** `declared → migrating → active → disabled → removing → removed`; `migrating → failed` (checksum or `up` error; the previous version keeps serving); a stale event for an older `schema_version` is ignored. Uninstall keeps data by default; `purge` is explicit and asks.

### CRUD API (step p2)

`PluginCollection`: `get`, `list` (filter, order, cursor), `create`, `update` (compare-and-set on `version`, reuse `unit.race`), `upsert`, `delete` (soft by default), `count`, `transaction`. Validation by JSON Schema at the boundary. The filter language is small and compiled per dialect: `eq|ne|lt|lte|gt|gte|in|prefix|exists`, `and|or|not`, over declared fields only. Every query carries `tenant`, `plugin`, `collection`, `scope`; the plugin cannot override them. Budgets: row count, bytes, and rate per plugin; over the limit returns `AiErrorCode` (new code in `core/src/ErrorCodes.ts`).

Host surface: the same service serves plugin code, the CLI, the UI and the public API (REST, SSE, WebSocket; see "Public API" below). A fixed agent tool pair `plugin_data_read` and `plugin_data_write` is optional and goes through the tool-description evidence gate (decide at p6).

### Public API: REST, SSE and WebSocket on the same collections (steps p2b and p3c)

What exists: the protocol is a **static catalogue** of `defineMethod` rows (`packages/protocol/src/Method.ts`); the REST routes, the WebSocket methods, the OpenAPI document, the SDK and the CLI are all derived from it, and the dispatcher checks scope, params and result per method (`docs/API_SERVER.md`, `docs/PROTOCOL.md`). Subscriptions were **WebSocket only** before step p3c (`events.subscribe`, `turns.follow`, cursor plus `after` replay, `closed.reason` lagged/access_lost). SSE existed only in the `/api/v1/ai` router (`v1/Router.ts`), not for the harness methods; step p3c added it. The `Scope` table is a closed const. Collections are dynamic, so one method per collection cannot be in the catalogue.

Design: **a fixed generic method set; the collection is a parameter.** The catalogue rule "no route exists that the catalogue does not describe" stays true.

| Method | REST | WS | Scope |
|---|---|---|---|
| `plugin_data.collections` | `GET .../plugin-data` and `GET .../plugin-data/{plugin}` | yes | `plugin_data:read` |
| `plugin_data.schema` | `GET .../plugin-data/{plugin}/{collection}/schema` | yes | `plugin_data:read` |
| `plugin_data.list` | `GET .../{plugin}/{collection}/records` (query: `filter`, `order`, `limit`, `after`) | yes | `plugin_data:read` |
| `plugin_data.query` | `POST .../records/query` (`safe`; structured filter body) | yes | `plugin_data:read` |
| `plugin_data.get` | `GET .../records/{id}` (`ETag` = `version`) | yes | `plugin_data:read` |
| `plugin_data.create` | `POST .../records` (201, `Idempotency-Key`) | yes | `plugin_data:write` |
| `plugin_data.update` | `PATCH .../records/{id}` (`If-Match: version`, else `version_conflict` 409) | yes | `plugin_data:write` |
| `plugin_data.delete` | `DELETE .../records/{id}` | yes | `plugin_data:write` |
| `plugin_data.batch` | `POST .../records/batch` (one transaction, capped) | yes | `plugin_data:write` |
| `plugin_data.subscribe` | `GET .../events` as **SSE**; and the WS subscription | yes | `plugin_data:read` |
| `plugin_data.vector_search` | `POST .../records/search` (text or vector, `mode: vector|text|hybrid`) | yes | `plugin_data:read` |
| `plugin_data.files.put/get/delete` | `PUT/GET/DELETE .../records/{id}/files/{field}` (raw body, `Range`, short-lived signed URL for private) | `put` no | `plugin_data:write` / `read` |
| `plugin_data.reactions.*` | CRUD under `.../reactions` | yes | `plugin_data:admin` |

- **Params and results.** The catalogue types the envelope (`record`: `id, version, data, created_at, updated_at`). The `data` member is checked at runtime against the collection's JSON Schema, not by zod. The dispatcher's result check treats `data` as open JSON for these methods only. Wire spelling stays snake_case; the plugin's own field names are **not** case-mapped (a guard in the encoder must skip `data`; today the encoder maps keys, `Encode.ts`).
- **Scopes.** Add `plugin_data:read`, `plugin_data:write`, `plugin_data:admin` to `Scope`. A token may be narrowed per plugin or per collection with a `resource` list (`plugin_data:read:<plugin>/<collection>`); the access policy still intersects. The manifest can mark a collection `api: "none" | "read" | "read_write"` (default `none`): **a collection is not on the public API until its plugin says so and the user allows it** (settings row, default closed).
- **Per-collection OpenAPI.** `generate/OpenApi.ts` emits the fixed routes. A runtime step adds one `components.schemas.<plugin>.<collection>` entry from the JSON Schema and `x-collection` links, served at `GET .../plugin-data/openapi.json`. Reads from the live registry, so a hot-loaded plugin shows at once. The SDK gets a typed `collection<T>(plugin, name)` helper, and the CLI gets `plugin-data` verbs.
- **REST details.** Cursor pagination (`after` + `limit`, max 200), `ETag` and `If-Match`, `Idempotency-Key` on create and batch, `Retry-After` on a budget refusal (`plugin_data_quota`, 429), `ndjson` export (`response: "ndjson"` exists in the binding type).
- **SSE (generic adaptor, decided).** One `Content-Type: text/event-stream` adaptor over `dispatch.subscribe` for every stream method of the catalogue: one binding, one cursor rule, one test table (`events.subscribe` and `turns.follow` are the first two to move onto it, `plugin_data.subscribe` the third). The generic form needs a catalogue field on `StreamBinding` for the SSE route. `id:` = `seq` (browsers resend `Last-Event-ID`; the server also takes `?after=`), `event:` = op, `data:` = the `PluginChangeEvent` (the same JSON as the WebSocket notification), a `: ping` comment every 15 s, `retry: 3000`, a `gap` event when the cursor expired (`cursor_expired`), `closed` event before the server ends it (`lagged`, `access_lost`). Bearer token in the `Authorization` header; because the browser `EventSource` cannot set headers, also accept a short-lived **stream ticket** (`POST .../events/ticket` → single-use, 60 s, bound to the filter and the scopes). Never a long-lived token in a URL.
- **WebSocket.** No new endpoint. `plugin_data.subscribe` is one more subscription on `/api/v1/harness/ws` (cursor, `after` replay, `unsubscribe`, `lagged` close, Origin check already in `Origin.ts`). All other methods in the table also work as WS requests. A subscription carries `filter` (declarative, the same filter language as reactions), `ops`, and `include: "ids"|"full"` (default `ids` for large records, the client then refetches).
- **One service, four doors.** REST, SSE, WebSocket and in-process plugin code all call the same `PluginCollection` service. The API adds no behaviour: scope, access policy, quota, validation, and events are in the service. Tests: one table of operations run through the dispatcher on REST and on WebSocket with identical results; one SSE test for `Last-Event-ID` replay, `cursor_expired`, heartbeat and `access_lost`.
- **Plugin-defined custom endpoints (not in v1).** A plugin that needs a custom route (for example a webhook receiver) uses the existing inbound webhooks (`InboundHook`) and writes to its collection. A general `ctx.api.route` is out of scope until asked for.
- **Public hosting caveats.** The server binds to loopback by default and sends no CORS header unless `corsOrigins` is set. Remote use needs a tunnel or reverse proxy that the user sets up; the doc says that rate limits and TLS are the proxy's job. Per-token rate limits per collection use the existing auth seam's failure counting as the model.

### Change events (step p3)

From `research/...-events.md`.

- **One write path:** `writeRecord(unit, ...)` writes the row and a `plugin_events` row in the same unit. A guard test fails if a plugin collection table is written any other way.
- **Envelope** `PluginChangeEvent` (shared enum kinds, typed payload): `id` (ULID, dedupe key), `seq`, `plugin`, `collection`, `record_id`, `op` (`create|update|delete`), `before`, `after`, `changed`, `version`, `schema_version`, `occurred_at`, `caused_by`, `correlation_id`, `depth`. A size cap falls back to ids plus `changed`. Fields marked `secret` are redacted.
- **Sequence:** autoincrement on SQLite and libSQL. PostgreSQL takes `pg_advisory_xact_lock` before the event insert so sequence order equals commit order (closes G1 for this table; serialises plugin writes, accepted at our write rate).
- **Publish:** after commit, a small `{plugin, collection, seq}` wake on the existing bus under `plugin.<plugin>.<collection>.<op>`. A periodic sweep covers lost wakes. The UI uses the existing invalidation path; `INVALIDATES` gets one wildcard row for the `plugin` family. `mayReceive` gets an explicit rule for plugin events (G3), with the collection scope and project role, and a per-type scope check.
- **Replay:** `after_seq` pull and SSE with `Last-Event-ID`; bounded retention; an expired cursor returns `cursor_expired`.
- **Reactions (user binds):** tables `plugin_reactions` (collection, ops, declarative filter, action) and `plugin_reaction_deliveries` (cursor, state `pending|delivered|dead`, attempts). Actions: `automation`, `webhook` (HMAC, `Idempotency-Key = event id`), `agent_wake` (template + event reference; runs with no tool permission prompts: the binding fixes the tool set and access level, see decision 5). Delivery is at least once; agent wakes dedupe on `reaction:event`. A depth counter and correlation id stop loops. Transition table and eight table-driven tests as in the research report.
- Unproven: libSQL atomic row+event insert across processes. Spike first (p3a).

### Vectors (step p4)

- `VectorPort`: `ensure`, `upsert`, `delete`, `query` (ids and scores), `migrate`, plus a capability object. Adapters: pgvector (PostgreSQL), libSQL native vectors, brute force over a blob column (default on SQLite and libSQL, as `session_vectors` does today). sqlite-vec is optional and only after the packaged-app spike (p4a: Windows, macOS, Linux; Bun's built-in SQLite cannot load extensions on macOS).
- A new owner-generic vector table `plugin_vectors` (no session foreign key; keys `(plugin, collection, record_id, model, generation, chunk_index)`). Do not widen `session_vectors`.
- Field `{type:"vector", from, model, dimension, metric}`: the host adds hidden `embedded_at`, `embedded_model`, `embedded_hash` and feeds the existing embedding drain (a per-collection model spec on the `embedding` seam, falling back to the global model).
- **Vector lifecycle enum:** `empty → backfilling → ready → migrating → failed`. A model or dimension change creates a new generation, backfills in batches while the old one serves, then one swap activates it. No silent truncation, no mixed models in one index.
- Hybrid search: FTS5 or `tsvector` plus vectors, fused with RRF in application code.

### Files (step p5)

- Reuse `IFileStore` (content-addressed `<scope>/<sha256>`). Add: a plugin/collection scope in the key, a streaming hash-then-promote put, a quota (reserve then commit), and a mark-and-sweep GC with a grace period. The GC is the only deleter; never inside a plugin transaction.
- Metadata table `plugin_files` (owner-generic: plugin, collection, record_id, field, sha256, bytes, media_type). Field `{type:"file", maxSize, mimeTypes, multiple, private}`; multiple files use `plugin_files` rows, so the sweep can count references.
- Mount a `files` row in `config/plugins.desktop.yaml` (none today). Private files are served through a short-lived `presign`.
- S3 adapter stays optional; check its subset limits (no tagging, ACLs).

### Permissions, scoping and packaging (step p6)

- Plugin manifest declares `data: { collections, files, vectors }`; the install view shows it (the UI plugins manager already lists plugin capabilities).
- Approval: a plugin tool that writes collections declares `access: "write"`. Creating a collection, a reaction or a purge asks.
- Module in `BUNDLED_MODULES`, plain options only, row in `config/plugins.desktop.yaml`. Postgres and sqlite drivers are not bundled today; state this in the docs.
- Docs: `docs/PLUGIN_DATA.md` (indexed in `docs/README.md`), `docs/PLUGINS.md`, `docs/STORAGE.md`, `docs/EVENTS` page where it lives, `CHANGELOG.md`, spec status update, an internal skill `agha-add-plugin-data`.

## Steps

| Step | Slice (observable behaviour) | Depends on |
|---|---|---|
| p0 | Manifest types, name rules, lifecycle reducer, JSON Schema validation, tests as tables | none |
| p1 | Ledger tables, document tier create and read on all three dialects, migration ledger with checksum | p0 |
| p2 | Full CRUD, filter compiler, compare-and-set, budgets, in-process service | p1 |
| p2b | Public API: the `plugin_data.*` catalogue methods, scopes, REST routes, WebSocket, `ETag` and `If-Match`, per-collection OpenAPI, SDK helper and CLI, `api` opt-in switch | p2 |
| p3a | Spike: libSQL atomic row and event insert; PostgreSQL advisory-lock ordering | p1 |
| p3 | `plugin_events`, wake, replay, `mayReceive` and scope rules, UI invalidation | p2, p3a |
| p3b | Reactions: automation, webhook, agent wake, retry, loop guard | p3 |
| p3c | Generic SSE adaptor for all stream methods (a route per `StreamBinding`), stream ticket, `plugin_data.subscribe` on SSE and WebSocket, replay, heartbeat and `access_lost` tests run as one table over every stream method | p2b, p3 |
| p4a | Spike: sqlite-vec in the packaged app on three systems; libSQL vector index build time | p1 |
| p4 | `VectorPort`, `plugin_vectors`, per-collection embedding, generations | p2, p4a |
| p5 | Plugin file scope, quota, GC, `plugin_files`, desktop `files` row | p2 |
| p6 | Table tier DDL generation per dialect, plugin manifest permissions, docs, one example plugin | p2 |
| p7 | Live proof (opt-in, like the script-tools proof): a sample plugin keeps notes with a vector field and a file field; a webhook reaction fires on create | all |

## Risks the build must keep visible

- A plugin is full-trust code. The API boundary and quotas prevent mistakes, not attacks.
- Serialised PostgreSQL event inserts limit plugin write throughput.
- Document-tier queries are scans for fields that are not indexed; the doc says which fields to index.
- Brute-force vectors lose recall as rows grow (`investigations/06-vector-scale.md`: recall@10 0.095 at 50k rows when neighbours are spread in time). The default stays bounded by `scanLimit` and says so.
- Entity changes touch the shared constants guards (`tests/guards`): new `Scope`, `AiErrorCode`, event kinds and wire strings go into their one home.
- Several sources in the research were unreadable and are marked unverified.
- A public API exposes plugin data to anything that holds a token. Collections are closed to the API by default; the encoder must not case-map the plugin's own `data` keys; a stream ticket, not a token in a URL, serves browser `EventSource`.
- The harness REST had no SSE before step p3c (WebSocket only), so the SSE adaptor is new code on the server's hot path.

## Out of scope

OS or process sandboxing of plugins; cross-plugin joins or foreign keys; a plugin marketplace; a libSQL server URL; replacing `session_vectors`; changing existing tool descriptions or the system prompt (evidence gate).

## Open questions

1. Is the document tier alone enough for the first release (table tier in p6 only)?
2. Retention defaults for `plugin_events` (suggest 7 days or 100,000 rows, as the core bus).
3. Do plugin collections join the core unit of work (one transaction with core entities) or use their own? The plan assumes the same unit, so a plugin write and its event commit together.
4. Per-collection token narrowing (`plugin_data:read:<plugin>/<collection>`): is a `resource` list in the token enough, or do we need a new token kind?
5. Is remote access (beyond loopback) in scope, or does the user bring their own tunnel?
