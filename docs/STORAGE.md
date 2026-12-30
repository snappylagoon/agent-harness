# Storage: MikroORM over libSQL, SQLite or PostgreSQL

One ORM, **MikroORM**, behind the repository ports, over a database the URL names. The default is libSQL. (Earlier the harness also had a
drizzle adapter, and a choice between ORMs; it was removed, and the repository ports stayed: MikroORM is now their only implementation.)

```ts
await openStorage();                                                  // libSQL file, ./data/agent.db (the default)
await openStorage("libsql:./other.db");                               // the same, another file
await openStorage("sqlite:./agent.sqlite");                           // SQLite (package storage-mikro-sqlite)
await openStorage("postgres://user:pw@host/db", { poolSize: 10, schema: "tenant_a" });  // PostgreSQL (package storage-mikro-postgres)
```

- **The default URL** is `libsql:./data/agent.db` (`DEFAULT_URL` in `packages/storage/src/Storage.ts`): a libSQL file under `./data`, relative to the
  working directory, made on first use (`/data/` is git-ignored). `AGENT_HARNESS_STORAGE_URL` changes it for a deployment.
- The database comes from the URL's scheme: `libsql:` a libSQL file, `sqlite:` and `file:` SQLite, `postgres:` and `postgresql:`
  PostgreSQL. (`http(s):` and `ws(s):` are not schemes of ours: they name a libSQL server, which is not supported, and `openStorage` fails at once saying so: see Drivers.)

## Layout: `storage` holds the contracts, one package per database

```
packages/storage/src/                      the contracts and what every driver reuses. Dependencies: @mikro-orm/core, @mikro-orm/sql (types only), no driver
  Storage.ts                 IStorage, IStorageAdapter, the registry (openStorage, loadAdapter, PACKAGES, DEFAULT_URL), MULTI_PROCESS
  Json.ts                    the JSON codec the columns use (a Date and bytes survive)
  orm/mikro/                 the schema (Entities*.ts, Columns.ts, Types.ts), the repositories, Unit.ts, UnitOfWork.ts,
                             Storage.ts (MikroStorage, MikroHooks)
packages/                    one of the Bun workspace roots (root package.json "workspaces": packages/*, apps/*, sdks/*, plugins/*, tooling/*); each package has its own package.json and dependencies
  storage-mikro-libsql/      libSQL (@mikro-orm/libsql), the default. Storage.ts (open), Driver.ts (BEGIN IMMEDIATE hook, busy-replacement driver)
  storage-mikro-sqlite/      SQLite (@mikro-orm/sqlite, better-sqlite3). Only the driver (its BEGIN IMMEDIATE hook): the repositories are storage's
  storage-mikro-postgres/    PostgreSQL (@mikro-orm/postgresql, pg). The driver; dev: embedded-postgres (the test server)
```

**`PACKAGES`** (in `packages/storage/src/Storage.ts`) maps a database to the package that provides it:
`libsql` (`storage-mikro-libsql`, the default), `sqlite` (`storage-mikro-sqlite`), `postgres` (`storage-mikro-postgres`). `openStorage` imports the package **by
name, only when that database is chosen** (a scenario proves it), so a deployment that never asks for PostgreSQL never loads, and
need not install, a PostgreSQL client. A package that is not installed is an error that says what to do ("the storage driver for postgres
could not be loaded ... It is the package 'storage-mikro-postgres' (packages/storage-mikro-postgres): run `bun install` at the repository root, or add it with
`bun add storage-mikro-postgres`").

**Nothing else needs a driver.** Nothing in `packages/core`, `agent`, `harnesses`, `sessions` or `storage` imports a database driver (`libsql`, `pg`, `better-sqlite3`, `embedded-postgres`): the `package.json` of `storage` lists none.
`bun run typecheck:core` type-checks `packages/core` alone against its own `package.json`. The root lists `storage-mikro-libsql` as a dependency (it is the default store, so `openStorage()` works with no choice made) and the other two as `devDependencies` (`workspace:*`) only so the conformance suite can open every database in a
checkout; a deployment adds the packages it uses. A driver package imports the storage contracts by package name (`@agent-harness/storage/Storage`); see `docs/PACKAGES.md`.

Install with `bun install` (each package declares its own dependencies; see `docs/PACKAGES.md`).
`bun run typecheck` checks the root and each package. `bunfig.toml` keeps `[test] root = "tests"`, so `bun test` never runs the
packages' folders, `references/` or `spikes/`.

## What is pluggable, and where the line is

The session layer reaches storage only through the **repository ports**: `ISessionUnitOfWork` and the repositories on it
(`packages/sessions/src/repositories/`). Nothing above `packages/storage/src/` knows an ORM exists. The ports stay as an interface (the session layer and the
tests are written against them), but there is **no compatibility goal between ORMs any more**: `packages/storage/src/orm/mikro` is the one implementation.

- **A driver** exports `adapter: IStorageAdapter` from its entry point: it opens the MikroORM instance over its database, says what the
  database can do (`StorageCapabilities`) and hands both to `MikroStorage`, which is the rest (schema, units, close).
- **A new database** MikroORM supports is a new package like `storage-mikro-postgres` (one short file of code) plus a row in `PACKAGES`,
  and a row in every conformance outline.

## Proof: the conformance scenarios

`tests/bdd/features/fake/storage_backends.feature` is the contract. Each scenario is an outline with a row per `orm | database`
(`mikro | libsql`, `mikro | sqlite`, `mikro | postgres`), and the same steps run against every row: a write read back intact (times,
unicode, JSON), a commit durable and a rollback gone, a turn claimed once under a race, a job's delivery claimed once, a session's
children, a delete that cascades, a rating the database refuses. A database is **plugged in** when all its rows pass. A server is
provisioned by `tests/bdd/storage/<database>.ts` (a fresh, empty store, and how to stop it); PostgreSQL by `postgres.ts` (below).

## Capabilities

A database says what it can do (`IStorage.capabilities`), so code asks and does not assume:

| | rowLocks | skipLocked | concurrentUnits | multiProcess |
|---|---|---|---|---|
| **libSQL file (the default)** | no | no | no | yes, by default (docs/SQLITE.md) |
| SQLite | no | no | no | yes, by default |
| PostgreSQL | yes | yes | yes | yes |

`concurrentUnits: false` means write units share one physical writer. Every `unitOfWork()` returns a distinct logical owner that leases the writer at its first statement and releases it on settlement. File stores also expose `readOnlyUnit()` on a separate, query-only handle. It uses a deferred snapshot by default and supports autocommit for a single statement. The host routes pure reads through `withReadEnv()`. In-memory stores and PostgreSQL use the regular unit for these reads.

| State | Event | Result |
|---|---|---|
| Idle | First statement | Wait for the connection lease, begin, become active |
| Waiting | Event-log reader canceled | Reject; skip the queued acquisition without beginning later |
| Active | Commit succeeds | Publish committed hooks, release lease, become idle |
| Active | Work or commit fails | Owner rolls back; discard hooks and release lease |
| Active | Rollback cannot establish a clean shared connection | Refuse queued and future owners until storage is reopened |
| Idle | Next statement after settlement | Acquire a new lease; no previous transaction is reused |

**One lease per flow.** One unit holds the lease. A callback, option or hook that runs inside it gets that unit as a parameter and never opens its own: a second unit that waits for the lease of its own flow cannot get it, and ends with `LeaseTimeoutError` after the wait limit. Example: `reviewRequired` of the issue service takes the service's own unit. In the host, `withCurrentEnv` (for hook lookups, the meter reader and the grant store) runs on the unit the flow already holds, and opens its own only when the flow holds none (`tests/host/WithCurrentEnv.test.ts`). To open a unit after `commit` is fine: the lease is free then. The planned detector (`NestedLeaseError`, host-log kind `nested_lease`) is described in [the plan](specs/2026-12-24-nested-lease-guard-plan.md). The audit of the sites is in the same plan, section "Audit result". The same rule holds for external work: a unit never awaits git, a shell or the network while it holds the lease (see "External work under the lease" below).

Every lease grant is counted (`ConnectionTransactions.acquisitions`, `acquisitionsByLabel()`, at most 64 labels); the `memory` host-log line carries the sum of the write and read leases as `leaseAcquisitions`. A bus publish outside a unit is grouped: one lease and one commit per batch, not per event (docs/EVENT_BUS.md, `StoredBus`).

**Nested lease detector.** A unit that asks for the lease while its own flow already holds it through another unit waits for itself. `Unit.ts` keeps a token `{ label, held, released }` in an `AsyncLocalStorage`: `MikroUnit.use()` sets it in the synchronous part of the call (before its first await, so the caller keeps it), and `settled()` marks it released, so a unit opened after the flow's own commit or rollback passes. A request in another async context waits as usual. `ConnectionTransactions.acquire(signal, label, outer)` takes the token of the flow that asks; the token names its lease, so a flow that holds the write lease may open a read-only unit (its own lease) without error. In strict mode (`setStrictNestedLease(true)` or the option `strict`; off by default, but the shared test preload `tests/setup/NestedLeaseStrict.ts` turns it on for every test file) it throws `NestedLeaseError` at once, with both labels in the message and the stack of the waiter. In normal mode it writes the host-log line `nested_lease` ([LOGGING.md](LOGGING.md)) at once, waits a grace of 2 s (`NESTED_LEASE_GRACE_MS`, option `nestedGraceMs`) for the lease, then throws the same error. Work that a unit starts and that may wait for the unit to end (a detached task, a bus handler, a timer) inherits the token: start it inside `runDetached(fn)`, which clears the lease context. `NestedLeaseError` is handled like `LeaseTimeoutError`: not a lost connection, and the turn closes with the cause `database_busy`. Test: `tests/storage/ConnectionLease.test.ts`.

**External work under the lease.** A unit never awaits git, a shell or the network while it holds the lease: every other caller waits for it, and they end with `LeaseTimeoutError` (the turn closes with the cause `database_busy`). Four parts keep the rule.

- `MikroUnit.outside(fn)` commits the unit if it is active (this frees the lease and the flow token), then runs `fn` detached, with no lease. The unit begins again at its next statement, with a new flow token. Use it only when the writes made so far may be committed.
- `leaseSafe(unit, fn)` (`packages/storage/src/orm/mikro/LeaseSafe.ts`, exported from the storage index) wraps `fn` so each call runs through `unit.outside`. The sessions package has `outsideOf(uow, fn)` and `outsideSafe(uow, fn)` (`services/OutsideUnit.ts`) for `ISessionUnitOfWork`; a borrowed unit that has no `outside` runs `fn` as it is.
- `assertLeaseFree(what)` (`packages/core/src/LeaseGuard.ts`) asks the storage layer, through a probe that `Unit.ts` registers on the flow token, whether the current flow holds the lease. In strict mode it throws `LeaseHeldAcrossExternalError` (fields `holder`, `what`; code `lease_across_external`). In normal mode it writes the host-log line `lease_across_external` ([LOGGING.md](LOGGING.md)) and goes on.
- `setStrictExternalLease(bool)` turns strict mode on; it is off by default. The test preload `tests/setup/NestedLeaseStrict.ts` turns it on for every test file; a test that needs normal mode calls `setStrictExternalLease(false)`.

The guard is wired into the sync and the async git runners only (`runGit` in `Git.ts`, `runGitAsync` in `GitAsync.ts`, both in `packages/project-git`). The tool shell (`Bun.spawn`), model calls and `fetch` do not call it. `tests/guards/NoGitInUnit.test.ts` scans the sources for a function that opens a unit and calls `runGit` or `runGitAsync` without `leaseSafe` or `outside`; its exception list `gitInUnit` is empty. Tests: `tests/storage/LeaseOutside.test.ts` (outside, leaseSafe, the guard in both modes).

Generation keeps its logical unit while the journal settles each event and heartbeat separately. Model waits hold no lease.
Trusted tools receive `AgentForOptions.services`, a per-generation `TurnServices` callback port: provide its exact session and
turn IDs and the tool's abort signal, then await all short service work inside `run(scope, work)`. The journal serializes it
with events and heartbeat and commits or rolls it back. Borrowed repository views cannot commit, roll back, open another unit,
or operate after the callback. The environment and its storage views have null prototypes; storage views are frozen facades
of declared repository methods, with only `lostConnection` additionally exposed on the unit. Implementation fields, inherited
object methods and raw prototypes are not forwarded. Property descriptors contain only the borrowed views or revocable
callables. A method returning a known raw repository/unit or a transaction-capable owner is rejected. Adding a repository
or repository member must update the type-checked runtime contract in [TurnServiceUnit.ts](../packages/sessions/src/TurnServiceUnit.ts); this is an explicit integration
decision, including additive automation ports. Live environment getters remain live without inheriting the original raw unit.
A canceled or closed generation rejects later callbacks; a failed callback may be retried explicitly.
Service input authorization remains the feature service's responsibility. Do not call `Host.withEnv` from this callback or
wait for a model, native operation or approval inside it. Generation preparation reads its project binding through the existing
journal reading guard, avoiding a nested request waiting on its own connection lease. `SessionEnv.openUnit` remains null for
single-connection storage; separate concurrent subagent units are not enabled by this change.

## How MikroORM is used (`packages/storage/src/orm/mikro/`)

All the repositories over 48 tables (`grep -h "= table(" Entities*.ts | wc -l`): `Entities*.ts` (the schema, **the only one**), `repositories/` (the ports),
`Unit.ts` and `UnitOfWork.ts` (the explicit transaction), `Storage.ts` (`MikroStorage`: schema, units, close).

It is plain: `EntitySchema` (no decorators, no entity classes), and records stay plain objects. It does **not** use MikroORM's identity
map, change tracking or `flush`: reads are `em.find` with `disableIdentityMap`, copied to plain objects; writes are `em.insert` and
`em.nativeUpdate` (one `UPDATE ... WHERE` whose count says who won a race); the explicit unit of work is `MikroUnit` (a transaction begun
at the first statement and ended by `commit` / `rollback`; statements, commits and rollbacks of a unit run one at a time, because flows
share it). Anything beyond CRUD (joins, a JSON key, the keyset cursor of `list`, `NOT EXISTS`, sums) is raw SQL through the entity
manager, selecting ids and reading the rows back through the entity. The few dialect differences are in one place: `MikroUnit.dialect`
(`jsonKey` is `json_extract(...)` on SQLite and `(col::json ->> 'key')` on PostgreSQL; booleans are `true` / `false`; `nulls first`
spelled out) and `MikroUnit.lockClause` / `ReadOptions.lock` for the row locks, which are no-ops on SQLite. **The part of MikroORM that is
its reason to exist is unused**: that is what the ports ask for.

**Schema.** Entity and column names are the records' fields. Time is epoch milliseconds in a `bigint` column (it does not fit
PostgreSQL's 32-bit `integer`; `pg` returns a bigint as a string and `EpochMs` converts), JSON is text holding `Json.ts`'s form (a
`Date` and bytes survive), money is text (a decimal string, never a float), a flag is a boolean, ids are text. The partial unique
indexes (an idempotency key, an external reference) are declared whole (`partialUnique` in `Columns.ts`), naming the schema when there is
one. A `CHECK` makes the database refuse a rating other than 1, 2 or 3 (scenario "the database itself refuses a rating"). 
**Composite foreign keys.** Message feedback to its message (`session_message_feedback (turn_id, message_id)` onto
`session_messages (turn_id, id)`) is declared and the database enforces it (scenario "the database itself refuses feedback on a message
that is not there", on every database). It is a relation property that shares the two scalar columns (`constraint` in `Columns.ts`,
named `fk_message`): it adds no column, only the `FOREIGN KEY` clause, and MikroORM's own schema generator emits it, so no second,
DDL-only entity set was needed. It must not leak: `plain` (`Unit.ts`) drops every `fk_` property from a row read, nothing writes it
(inserts and updates carry the record's own fields), and the "record fields = entity properties" check ignores them. The tool call's `repairOf` self reference is declared the same way (`fk_repaired`:
`(turn_id, repair_of)` onto `(turn_id, call_id)`, scenario "the database itself refuses a repair of a call that is not there", on every
database). It is safe because the journal writes a repair only after the failed call it names (`tool.calls_requested` precedes
`tool.repaired`, both in the same turn), and `repair_of` is nullable.

**A session's own settings.** `session_settings (session_id, version, config, created_at, created_by)` is the session layer of the settings ladder (docs/CONFIGURATION.md), append-only like `session_type_settings` and with the same `layer()` columns, but with no `runtime` and no foreign key (deleting a session deletes its rows). It is a table of its own rather than a column of `sessions` because `createSchema` adds missing tables to an existing store and never columns, so a store made before it keeps working and gets the table on start. Port: `ISessionSettingsRepository` (`latest`, `versions`, `add`), the same on every database.

**Native harness sessions.** `harness_sessions (tenant, session_id, timeline_id, harness_id, native_session_id, cwd, covered_through_message_id, created_at, updated_at)` maps each Agent Harness session/timeline/harness to the target harness's native thread. The composite key isolates tenants, timelines and harnesses; the `(session_id)` and `(timeline_id)` indexes support cleanup and branch deletion. The repository has `find`, identity-aware `upsert` (a new native id or cwd resets coverage) and compare-and-set `updateCoverage`, so a stale turn cannot advance a replaced session's marker. Session deletion removes its rows; deleting a timeline cascades its association. The target CLI's own state files are not stored here: they stay under `<app-data>/harness-sessions/<session>/<timeline>/<harness>` and are removed when the host deletes the session. Each timeline gets its own vendor home, so native files cannot bleed context across branches. This is a new table, so `createSchema` adds it to existing stores. Port: `IHarnessSessionRepository` on `harnessSessions` in the unit of work; focused conformance tests run on libSQL and SQLite. PostgreSQL was not exercised for this addition.

**The queue's edit lease.** `session_queue_leases (id, session_id, request_id, holder, expires_at, created_at)` holds the lock a person takes to edit a queued message (docs/AGENT_SESSIONS.md, "Editing a queued message"): one row per session (`uq_session_queue_leases_session`), `id` is the lease id the holder shows, `expires_at` bounds it. It is a table of its own, so `createSchema` adds it to an existing store; nothing else changed (a request's `edited_at`, `edit_lease` and `promoted_at` are keys of its `options`).

**The event log.** `events (seq, id, type, source, subject, time, data)` is the bus's log (docs/specs/EVENT_BUS_PLAN.md): `seq` is an autoincrement key (AUTOINCREMENT on SQLite, a sequence on PostgreSQL, so a seq is never reused and `head` does not go backwards after a trim), `id` is unique, `time` ISO 8601 UTC text, indexes `(type, seq)` and `(subject, seq)`. `event_consumers (name, last_seq, owner, lease_until, updated_at)` keeps a durable consumer's offset and its lease: the lease is taken with one compare-and-set update on the store clock and the offset moves only with `where owner = :owner`. `event_dead_letters (id, consumer, seq, error, attempts, failed_at)` parks an event a consumer gave up on. Tables of their own, so `createSchema` adds them to an existing store. Port: `IEventLog` (`packages/storage/src/EventLog.ts`), reached as `eventLog` on the unit of work or `MikroStorage.eventLog()`; a unit offers `afterCommit(fn)` (run after a successful commit, dropped on rollback). Writing to `events` does not announce a store change.

**The notification inbox.** `notifications (id, kind, session_id, subject, created_at, seen_at, dismissed_at)` holds what the notification service created (docs/specs/EVENT_BUS_PLAN.md, 3.6): `kind` is a `NotificationKind` wire value, `subject` the de-duplication key (the ask id for a waiting kind, the session id for a turn kind), times are epoch milliseconds, `seen_at` and `dismissed_at` are null until set; indexes `(kind, subject)` and `created_at`. A row carries ids only, never content. A table of its own, so `createSchema` adds it to an existing store. Port: `INotificationRepository` (`packages/storage/src/Notifications.ts`: `add` (false when the id exists), `get`, `findUnseen`, `list`, `unseenCount`, `markSeen`, `dismiss`), reached as `notifications` on the unit of work or `MikroStorage.notifications()`. The same on every database.
`meta.info` `features.event_types` lists the `EventType` values the host publishes. A client subscribes to the intersection of its own table and that list (a `<domain>.*` pattern stays when the host lists a type of the domain), keeps a slow poll for a group the host does not publish, and treats a missing field (an older host) as unknown: it subscribes to everything and the poll stays.
 **Per person.** `notification_recipients (notification_id, person_id, seen_at, dismissed_at)` (primary key the first two, index `(person_id, seen_at)`) holds who a notification is for and each person's own seen and dismissed state; `notification_preferences (person_id, kind, channel, enabled)` (primary key the first three) holds one person's choice per kind and channel, a missing row meaning the default. Both are tables of their own, with no foreign keys and no backfill. A notification with no recipient rows (written before they existed) is visible to everyone with the old row's `seen_at` and `dismissed_at`; the first person to act on it creates their own recipient row, preceded by one row with `person_id` `*` that keeps the old state for everyone else. Port methods: `addRecipients` (idempotent), `listForPerson`, `unseenCountFor`, `markSeenFor`, `dismissFor`, `findUnseenFor` (the de-duplication key is `(kind, subject, person)`), `getPreferences`, `setPreferences`.
**Outbound webhooks.** `webhook_subscriptions (id, tenant, url, event_types, secret_ref, enabled, disabled_reason, first_failure_at, created_at)` holds a subscription (`event_types` JSON array; the signing secret lives in the secret store, only its reference is here; `first_failure_at` starts the current unbroken failure run for the one-day auto-disable). `webhook_deliveries (id, subscription_id, event_seq, event_id, attempt, status, status_code, duration_ms, error, next_attempt_at, created_at)` is the delivery log (`status`: `pending`, `delivered`, `failed`, `dead`), index `(subscription_id, created_at)`. Times are ISO 8601 UTC text. Port: `IWebhookStore` (`packages/storage/src/Webhooks.ts`), reached as `webhooks` on the unit of work or `MikroStorage.webhooks()`; deleting a subscription deletes its deliveries, and `trimDeliveries` keeps the newest N. Tables of their own, so `createSchema` adds them to an existing store.

**The memory label registry.** `memory_labels (id, tenant, name, purpose, system, description, origin, created_by, created_at)` holds the labels a fact may carry as its kind or as a tag (docs/MEMORY.md, "Labels"): unique on `(tenant, name)`, names kept lower case, `purpose` `category` or `tag`, `origin` `seed`, `user` or `model`, `system` true for the four seeded kinds. A table of its own, so `createSchema` adds it to an existing store. Port: `ISessionMemoryLabelRepository` (`list`, `get`, `getById`, `add`, `ensure` (insert unless the name exists: seeding and a model's labels), `save`, `delete`); `ISessionMemoryRepository` gains `setKind`, `carrying` and `labelCounts` for renames, removals and usage. The same on every database.

**The custom tool groups.** `tool_groups (id, name, description, members, created_at, updated_at)` holds a person's groups of tools (docs/TOOL_GROUPS.md): `members` is a JSON array of strings (tool names or fnmatch patterns), unique on `name`, host-wide (no tenant). The derived groups are not rows. A table of its own, so `createSchema` adds it to an existing store. Port: `IToolGroupRepository` (`list`, `get`, `getByName`, `put` (insert or replace by id, keeping `created_at`), `delete`). The same on every database.

**The workspace lineage.** `task_lineage (id, tenant, project_id, parent_kind, parent_id, child_kind, child_id, origin, created_by, created_at, checkouts)` holds workspace creation records (docs/PROJECTS.md): `parent_kind` can also be `project`, with the project ID. The checkout snapshot is nullable JSON for compatibility with older rows. Each checkout stores the repo, path, branch and whether the branch was created by the operation. For other sources the ID is `<project id>/<name>` for a folder and the session ID for a session. `origin` is `orchestrator`, `cli` or `manual`, `created_by` the caller id. There is no foreign key: the parent need not exist, and a row stays when the parent or the folder is removed. Indexes `(tenant, project_id)`, `(tenant, child_kind, child_id)` and `(tenant, parent_kind, parent_id)`. A table of its own, so `createSchema` adds it to an existing store. Port: `ILineageRepository` (`put` (insert only), `listByProject`, `listByChild`, `listByParent`, each oldest first). The same on every database.

**The browser access profiles.** `browser_profiles (id, name, description, mode, patterns, created_at, updated_at)` holds a person's named domain lists for the browser tools (docs/BROWSER_PROFILES.md): `mode` is `allow_list` or `deny_list`, `patterns` a JSON array of strings (a lowercase host or `*.` plus a host), unique on `name`, host-wide (no tenant). A table of its own, so `createSchema` adds it to an existing store. Port: `IBrowserProfileRepository` (`list`, `get`, `getByName`, `put` (insert or replace by id, keeping `created_at`; a put of identical content writes and emits nothing), `delete`). The same on every database.

**The computer profiles.** `computer_profiles (id, name, description, mode, patterns, created_at, updated_at)` holds a person's named application lists for computer use (docs/COMPUTER.md): `mode` is `allow_list` or `deny_list`, `patterns` a JSON array of strings (`process:<file name>` or `title:<glob>`, lowercase), unique on `name`, host-wide (no tenant). Port: `IComputerProfileRepository` (`list`, `get`, `getByName`, `put`, `delete`), the same shape as the browser one.

**The run record.** `session_operation_runs (id, tenant, session_id, timeline_id, turn_id, aspect, operation, trigger, status, skip_reason, result, refs, supersedes_run_id, settings_digest, input_digest, decided_by, started_at, finished_at)` keeps one row per run of an operation (or per action of a person on what one makes), and `session_operation_attempts (run_id, n, endpoint, model, provider, status, confidence, error_type, usage, latency_ms, generation_id, shadow, features, calibration)` one row per executor the run tried, usage in OpenRouter's object. Both are written in the transaction of the `operation.*` event that carries the run; a run id seen before writes nothing. `sessions.title_run_id` names the run that set the title (a model's, or a person's rename recorded as a run); there is no `title_by` column. Port: `ISessionOperationRunRepository`, the same on every database (docs/AGENT_SESSIONS.md, "The run record"). `features` (json, nullable) is the redacted input kept for replay and `calibration` (text, nullable) the calibration version the confidence was read under; `features` is set to null after `operationRetention` days (default 30, 0 keeps none) and the row stays.

**The usage ledger.** `session_message_usage` and `session_usage_items` record what each generated message used and cost (no foreign keys: what was spent stays spent when a session goes). Its `purpose` is the operation's id (`title.generate`, `memory.extract`, ...) for an attempt of a run, `turn`, `repair` or `route` for the turn's own calls, and `embedding_message`, `embedding_summary`, `embedding_memory`, `embedding_query` or `memory_embedding` (no turn) for the embedder; each attempt writes a row. Beside them `session_message_context (turn_id, message_id)` records what that call's request was made of: `purpose`, `step`, `model`, `reported`, `input_tokens` (the request's size: the provider's count, else the estimate), `estimated_tokens`, `output_tokens`, `input_cost_usd`, `output_cost_usd` and `components` (a JSON list of `{ kind, name, tokens, estimatedTokens, costUsd }` that adds up to `input_tokens`). It is a table of its own rather than columns of the ledger, because `createSchema` adds missing tables to an existing store but never columns, so a store made before it keeps working and gets the table on start; a session made before it has no row and is measured from its messages. `session_message_context.prompt_digest` (text, nullable; null for a step recorded before it) names the prompt snapshot of that call: `session_prompt_snapshots (tenant, digest, system_parts, tools, created_at)`, key `(tenant, digest)`, a new table that holds the system parts and tool definitions once per distinct content. Deleting a session deletes its context rows and then the snapshots no context row of the tenant names. Port: `ISessionUsageRepository` (`recordContext`, `contextsOfTurns`, `callsOfTurns`, `recordPromptSnapshot`, `promptSnapshot`), the same on every database. The inspector reads (`inspectSession`) take the usage, context and message rows of the whole timeline in three batch reads, with no read per turn. See [PROMPT_SNAPSHOTS.md](PROMPT_SNAPSHOTS.md).

The session recency and owner indexes, message ID, event time, turn state, edge tenant and fork/origin reference indexes are included in schema creation. Opening an existing store also adds missing indexes. This upgrades query plans without rewriting rows.

**Constraints (what the schema enforces, and what it does not).** After the tables, `createSchema` runs an idempotent `ensure` step (`orm/mikro/Indexes.ts`) on every store, new or old: `create unique index if not exists ux_session_turns_one_open on session_turns (session_id) where state in (<the non-terminal states>)`, so the database refuses a second open turn of one session (a partial index: SQLite, libSQL and PostgreSQL). It is not in the entity metadata, because `schema.update` would then try to build it on a store whose rows break it. A store that already holds two open turns of one session is **told** (`StorageOptions.warn`, default `console.warn`, naming the sessions), the index is skipped and the store opens as before; close the extra turns and restart. There is **no `CHECK` on the `state` columns**: SQLite cannot add one to an existing table, one entity metadata serves new and old databases, and PostgreSQL would refuse over rows of an older vocabulary; the vocabulary is held by the `as const` enums, the `turnStep`, `sessionStep`, `requestStep` and `ingestStep` tables and the conditional updates. Tests run on libSQL and SQLite; the PostgreSQL branch of the step (schema-qualified, `pg_indexes`) was not run.

`createSchema` reads the catalogue first and writes nothing when every table is there (no lock taken, so several processes can start on
one file or database); otherwise on SQLite-family files it makes them all on an empty store (`schema.create`) or adds the missing ones
(`schema.update`, `safe`: it never drops or narrows anything), and on PostgreSQL it does the same inside **one transaction under an
advisory lock** (DDL is transactional there, and `schema.create` alone is a statement at a time, which another process would see half
made). It is for local use and tests: a deployed database owns its migrations.

### Drivers

| driver | result |
|---|---|
| `@mikro-orm/libsql` 7.2.13 (the `libsql` package, a prebuilt native binary) | **default.** The package `storage-mikro-libsql`. Works on Bun on Windows; file mode only (below) |
| `@mikro-orm/sqlite` 7.2.13 (better-sqlite3, prebuilt `win32-x64.node`) | works; the package `storage-mikro-sqlite` |
| `@mikro-orm/postgresql` 7.2.13 (`pg` through Kysely) | works on Bun 1.4.5 on Windows (no native module); the package `storage-mikro-postgres` |

**A libSQL server is not supported** (`openStorage("http://...")` says so). The `libsql` package is synchronous: right for a file,
wrong for a server (the thread would block on every round trip). Use PostgreSQL for a server.

### Several processes on one file (SQLite family; `capabilities.multiProcess`)

Two problems, both solved in `packages/storage-mikro-libsql/src/Driver.ts` and proven by `invariants.feature` (two real OS processes, 150 read-wait-write
transactions each, on every file database):

1. **`BEGIN IMMEDIATE`, waited for without blocking, on by default.** MikroORM begins its own transaction and has no option to say how. A MikroORM
   `onCreateConnection` hook (`orm/mikro/Begin.ts`, shared by both drivers) wraps the raw connection, rewrites the one statement `begin` to
   `begin immediate`, and retries a `begin` that finds the write lock taken with async sleeps for `busyMs` (5000 by default), never with SQLite's blocking
   `busy_timeout` (kept at 0). `StorageOptions.immediate` (default true) and `busyMs` can change it; `DEFERRED` is the old choice; `MULTI_PROCESS` is the default
   under a name. With no options no transaction fails and none is lost, with two processes and with two connections in one process, on `libsql` and
   `sqlite` (numbers: docs/SQLITE.md).
2. **A connection that got `SQLITE_BUSY` is replaced.** The `libsql` package never finalizes a prepared statement. When a write fails with
   `SQLITE_BUSY` or `SQLITE_BUSY_SNAPSHOT`, the failed statement stays in progress and the connection is wedged: it answers reads from the
   old snapshot, refuses every `COMMIT` ("cannot commit transaction - SQL statements in progress") and, with two processes in
   contention, can block for good. `@libsql/client` avoids it by closing its connection at the end of every transaction. The driver does
   it after a busy failure: a failed `begin immediate` replaces the connection at once under the transaction's own handle (retrying on it hangs); any other busy failure flags it, the unit rolls back (it had written nothing: a statement that could not take
   the write lock means the transaction held no lock), and the next statement finds a new connection, set up again (`foreign_keys`, WAL,
   `busy_timeout`). Nothing but a busy failure pays. (This is the libSQL driver fix that stays.)

   A `begin` that found the lock taken and waited writes one host-log line of kind `sql_busy` (`phase: "begin"`, `outcome`: `begun` as a warning or `gave_up` as an error) with `retries`, `waitedMs` and these fields, taken to find who held the lock (b8): `connection` (a small integer per wrapped connection; libSQL makes a new one after each busy answer), `recovered` (how many times the libSQL driver replaced the connection during the wait), and, read once at the first busy answer: `walBytes` (size of the `-wal` file, `null` when there is none), `upkeepRunning` (the upkeep scheduler is running an action) and `holder`, `holderHeldMs`, `holderSqlMs`, `holderAwaitMs` (the writer-lease holder: a begin runs inside its own unit's lease, so this is the waiting unit and how long it has held the lease; a `null` holder means a begin outside any unit). The writer connection gets this context from `BusyContext` (`orm/mikro/Begin.ts`), which `MikroStorage` fills in. A wait with `holder` set but no sign of `upkeepRunning` or a large `walBytes` points at a writer outside this process or connection (see the investigation 3.4 follow-up). Probe: `bun scripts/probe-sql-busy.ts`. Test: `tests/storage/SqlBusyRecord.test.ts`.

   The loser of a race then gets what the ports promise (`false`): the conditional updates that decide a race (`claim`,
   `resolve`, `finish`, `claimDelivery`, `close`, `markCancel`) are `MikroUnit.race`, which turns a busy error into a count of
   0 (docs/specs/STORAGE_PORT_CONTRACT.md, item 1). Any other write raises it.

Two connections in **one** process no longer stall each other: the wait is asynchronous, so the holder commits while the waiter sleeps.
`tests/bdd/features/fake/storage_file_defaults.feature` proves it on libSQL and SQLite (the waiter fails after `busyMs` with `SQLITE_BUSY` without
holding the event loop; it gets the lock when the holder commits; ten concurrent tasks on two connections lose nothing and fail nothing), and `storage_libsql.feature` that a reader
is not held up (WAL) and a rollback after several statements leaves nothing.

Other notes: `libsql` keeps a database file open until its statements are collected, whatever `close()` says: on Windows a temporary
folder with a libSQL file in it cannot be deleted at once (the test `World` tolerates `EBUSY`). Memories: `search` ranks in code on every database. Rows with the same `createdAt` come back in the database's order.
Opening takes about 20 ms after the first (metadata discovery, about 300 ms once), `createSchema` 10 to 25 ms.

## Upkeep and pragmas

Both connections of a file SQLite database (writer and reader) set `cache_size`, `temp_store`, `mmap_size` (`SQLITE_MMAP_SIZE_BYTES`, 256 MB) and `journal_size_limit` (64 MB); the writer adds `synchronous = NORMAL` and `wal_autocheckpoint`. The lists are in `orm/mikro/Begin.ts`. `busy_timeout` stays 0.

`UpkeepScheduler` (`orm/mikro/Upkeep.ts`) keeps the WAL small. It exists only for file SQLite (the store has a reader) and starts after `createSchema`. A timer (unref, every 5 s) asks the pure function `decideUpkeep` for one action: `optimize` (at the start and every 4 hours), `checkpoint_passive` (200 or more lease grants since the last checkpoint and the writer quiet for 2 s), `checkpoint_truncate` (the writer quiet for 60 s and no reader snapshot open). It does nothing while a unit holds the writer lease or waits for it. To act, it takes the writer lease itself with the label `upkeep` (a normal short hold, visible in `lease_held`), decides again, and skips if a waiter arrived. A busy answer is swallowed. `close()` stops it first; the close-time `PRAGMA optimize` stays. Each action writes one host-log line of kind `upkeep` ([LOGGING.md](LOGGING.md)): `action`, `ms`, `outcome` (`done`, `busy`, `failed`) and, for a checkpoint, `busy`, `log`, `checkpointed`. Test: `tests/storage/Upkeep.test.ts`.

## Search tables: turn edges, vectors, the embedding queue

Three tables (`EntitiesSearch.ts`, repositories `Embeddings.ts`; ports `ISessionTurnEdgeRepository` `edges`, `ISessionVectorRepository` `vectors`,
`IEmbeddingJobRepository` `embeddingJobs` on the unit of work), the same mapping on every database. Plan: docs/specs/MEMORY_AND_SESSION_SEARCH_PLAN.md.

| table | key | holds |
|---|---|---|
| `session_turn_edges` | `(turn_id, edge)` | `edge` is `first` or `last`; `session_id`, `tenant`, `role` and `message_id`, a pointer (composite foreign key onto `session_messages (turn_id, id)`) and no copy of the text. A turn of one message has one row. |
| `session_vectors` | `(owner_kind, owner_id, model, part_index, chunk_index)` | one vector (Float32 blob, `VectorBlob`) of an owner (`edge`, `turn_summary`, `memory_fact` or `file_unit`; an edge's owner id is `<turn_id>:<edge>`), with its `modality`, `model`, `dimensions`, `tenant`, `session_id` (a foreign key) and `embedded_at`. A scan reads one tenant's, one kind's, one model's and one size's vectors, newest first, bounded. Visibility, supersession and the boundary are the owner's and the session's and are joined by the query, never copied here. |
| `embedding_jobs` | `(owner_kind, owner_id)` | the queue: `model`, `attempts`, `last_error`, `state` (`pending`, `done`, `given_up`), `enqueued_at`. `claim` is `FOR UPDATE SKIP LOCKED` on PostgreSQL, a plain read on the SQLite family; `recordAttempt` gives up at the host's limit, never above 5; `requeue(model)` queues again the jobs of another model and the given-up ones. |

`session_turns.trigger` and `job_id` (nullable text, no index) record what started a turn that was not a person's message (`job_result`) and the job whose result did; the schema step adds them to an existing store.

**Applied-event fence (schema version 2).** The journal ignores an event seq it has already applied. The turn row keeps that fence in one column, `session_turns.last_applied_seq` (integer, not null, default 0): `events.applied(turnId, seq)` is `seq <= last_applied_seq`, `events.mark` is `update session_turns set last_applied_seq = ? where id = ? and last_applied_seq < ?` (it never lowers the fence), and `events.last` reads the column. The journal writes the events of one turn in strictly increasing seq order, so a watermark is enough. The table `session_applied_events` (one row and three b-tree writes per event) is gone. `createSchema` on a SQLite-family store runs `migrateAppliedSeq` (`orm/mikro/Migrations.ts`) after the add-missing-columns step: it copies the per-turn `max(seq)` of the old table into `last_applied_seq`, drops the table, and drops four foreign-key indexes that another index already covers (`session_messages_turn_id_index` by `uq_session_messages_sequence`, `session_tool_calls_turn_id_index` by the primary key, `session_requests_session_id_index` by `ix_session_requests_queue`, `session_jobs_session_id_index` by `ix_session_jobs_session_id`); the entities no longer ask for them (`index: false`). It is idempotent. That change made `SCHEMA_VERSION` 2; an older build refuses a newer database (`SchemaTooNewError`). The `--check` preflight reports added columns and tables and dropped columns; a dropped table or index is not in its output. A PostgreSQL store is created from the entities and needs no migration. Tests: `tests/db/AppliedSeqMigration.test.ts`.

**Transcript reads in raw SQL.** The hot reads (`messages.ofTurns`, `toolCalls.ofTurn` and `ofTurns`) skip MikroORM hydration (about 10 times its CPU on a big session). They run raw SQL, in chunks of 500 turn ids, and `RawRows.ts` builds a row mapper from the entity metadata (property, column, type converter), so the result keeps the old `plain()` shape (camelCase fields, decoded JSON columns). `tests/db/RawReadParity.test.ts` keeps the ORM read as the reference.

Search scans (`ISessionSearchRepository`, `uow.search`, `repositories/Search.ts`): `edges` and `summaries` join `sessions` and `session_turns` and put the caller's `Visibility` (tenant, owner ids, labels) and the filters (type, labels, started-at range, active timeline, edge) in one statement, newest turn first, bounded; an edge's message document is then read by the ids returned. Conformance: `storage_search_scan.feature` on libSQL, SQLite and PostgreSQL.

**Turn summaries (schema version 3).** `session_turn_summaries` has one row per turn (unique `turn_id`, `uq_session_turn_summaries_turn`), for both the summary and the memory extraction of that turn.

| column | holds |
|---|---|
| `content` | the summary; empty when there is none (only memories were extracted) |
| `through_message_id` | null: the summary covers the whole turn; else the turn was running and it covers up to this message |
| `extracted` | how far memories were extracted (JSON): null for none, `{"kind":"message","messageId":...}` or `{"kind":"turn"}` |
| `memory_ids` | the memories the turn produced (JSON array) |
| `timeline_id` | where the row was made. Readers select rows by turn, not by this column |

`summaries.turnSummariesFor(turnIds)` reads them in one query. `summaries.putTurnSummary(write)` is the one write: it inserts the row if it is missing, locks it, and applies the summary part and the extraction part independently. A cursor only moves forward (messages are ordered by `session_messages.sequence`), so a whole-turn summary is never replaced. When a partial summary is replaced, its vectors and its embedding job are removed; the caller queues the new one. Search and embeddings take the rows of the turns a timeline holds and skip empty `content`. A fork (`branchFromMessage`) copies the rows to the new turn ids with the same memory ids.

The change to version 3 runs before the tables are updated: it keeps the newest row of each turn (and removes the vectors and jobs of the others), then replaces the old unique index on `(turn_id, timeline_id)`. SQLite and libSQL: `migrateTurnSummaries`. PostgreSQL, which stores no schema version: `migrateTurnSummariesPostgres`, under the schema lock; it also adds the new columns, and it runs while the new unique index is missing. `session_memories` has the index `ix_session_memories_source_turn (session_id, source_turn_id)`.

`session_summaries` (the compaction blocks) has `through_message_id` (null unless the newest covered turn was running). `summaries.coveringTurns` gives the blocks of one timeline, `summaries.coveringTurnsOfSession(sessionId, turnIds)` those of any timeline whose covered turns all lie in `turnIds`. Tests: `tests/storage/TurnSummaries.test.ts`.
A vector and a job point at their owner by `(owner_kind, owner_id)`, with no foreign key (the owners are in three tables), so whatever removes an
owner removes them: `memories.remove`, `edges.removeOfTurn`, `summaries.removeTurnSummaries` and `sessions.delete`. **Memory facts keep their vector (one, its statement's) in `session_vectors` and their tries in `embedding_jobs`**; there are no
embedding columns on `session_memories`. `claimUnembedded` locks the fact rows (`FOR UPDATE OF m SKIP LOCKED`), a fact with no job has been tried never.
Scenarios: `tests/bdd/features/fake/storage_search.feature`, on every database.

## Attachments: `session_files`

One table (`packages/storage/src/orm/mikro/EntitiesFiles.ts`, repository `repositories/Files.ts`; port `ISessionFiles`, `sessionFiles` on the unit of work): the metadata of the attachments of a session, one row per attachment, the same mapping on every database. The bytes are not here; they are in the file store, under `store_key`. Plan: docs/specs/FILES_AND_INGESTION_PLAN.md.

| column | holds |
|---|---|
| `id` | primary key (`newId`) |
| `tenant`, `session_id` | whose it is; `session_id` is a foreign key onto `sessions` |
| `message_id` | null until a message references the file (`setMessage`); no foreign key: a message is addressed within its turn |
| `name`, `media_type`, `bytes`, `sha256`, `store_key` | the file as stored; two rows of a tenant may share a blob (same `sha256`) |
| `created_by`, `created_at`, `deleted_at` | the caller's id and the times; `deleted_at` is set by `markDeleted` and the row stays |
| `ingest_state`, `ingest_attempts`, `ingest_error`, `ingested_at` | the file's extraction into text units (docs/FILES.md, "Ingestion"): `pending`, `extracting`, `ready`, `failed`, `unsupported`, `skipped`; the tries; a stable code for `failed` and `unsupported`; when the units were stored |
| `extractor`, `extractor_version`, `unit_count` | who made the units and how many there are |
| `ingest_claimed_by`, `ingest_claimed_until` | the extraction job's lease on the file (a dead worker lets go by the clock) |

Indexes: `ix_session_files_session (session_id)`, `ix_session_files_hash (tenant, sha256)`, `ix_session_files_key (tenant, store_key)`, `ix_session_files_ingest (ingest_state, created_at)` (the extraction job's claim).

The ingestion columns are on the file rather than in a table of jobs: the state is one-to-one with the file and read with it, and the queue is an index. The port adds `claimIngest` (the oldest waiting live files, claimed for a lease, `SKIP LOCKED` on PostgreSQL; a lease that ran out counts one try; a file tried the limit is `failed` first), `lockIngest`, `setIngest`, `recordIngestFailure`, `releaseIngest` and `ingestCounts`; conformance in `storage_file_units.feature`. A deployed database owns its migrations (the columns and the table are not added to a store made before this).

## The encrypted secret store: `secrets` and `secret_keys`

Two tables (`EntitiesSecrets.ts`, repositories `repositories/Secrets.ts`; ports `ISecrets` and `ISecretKeys`, `secrets` and `secretKeys` on the unit of work). Binary columns are base64 text, the same on every database. No foreign keys: a tenant is a label. How they are used: [SECRETS_STORE.md](SECRETS_STORE.md).

| table | columns |
|---|---|
| `secrets` | `id` (primary key), `tenant`, `scope` (`tenant` or `user`), `owner_id` (the tenant id, or the caller's id), `name`, `ciphertext`, `nonce`, `key_version`, `created_by`, `created_at`, `rotated_at`, `last_used_at` |
| `secret_keys` | `tenant`, `key_version` (primary key together), `wrapped_key`, `nonce`, `created_at`, `retired_at` |

Unique index `ux_secrets_owner_name (tenant, scope, owner_id, name)`. Every method of `ISecrets` is bounded by the tenant, and **only `getForUse` returns the ciphertext and nonce**: `find`, `list` and `listByTenant` return metadata. `ISecretKeys.ensure` inserts a version once (`ON CONFLICT DO NOTHING`) and returns the stored row; `current` is the newest version not retired; `listAll`, `rewrap` and `retire` serve the rotations. Conformance: `storage_secrets.feature` on libSQL, SQLite and PostgreSQL. Not migrated: a deployed database owns its migrations.

## Text units: `session_file_units`

`MikroSessionFileUnits` (`repositories/FileUnits.ts`; port `ISessionFileUnits`, `sessionFileUnits` on the unit of work): one row per page, slide, sheet or section of an extracted file. Columns `id`, `tenant`, `session_id` (foreign key onto `sessions`), `file_id` (foreign key onto `session_files`), `unit_index`, `kind`, `label`, `text`, `chars`, `extractor`, `extractor_version`, `created_at`. Indexes: unique `(file_id, unit_index)`, `(session_id)`, `(tenant, session_id)`. The methods are `replaceForFile`, `listByFile` (a range of unit indexes), `get`, `countByFile`, `deleteForFile` and `deleteForSession`. A unit's id is the owner id of its `file_unit` vectors and jobs, which every removal takes with it (`dropOwners`); `sessionFiles.deleteForSession` and `purgeByBlob` remove the units first, and `sessions.delete` removes any left. `search.fileUnits` is the scan a search reads (units joined to their live file and the session under the caller's visibility), and the vector candidate set of a `file_unit` joins the unit and its live file (`historyCandidates`). Conformance: `storage_file_units.feature` on libSQL, SQLite and PostgreSQL.

A row with `deleted_at` set is not live: `countBySession` and `countRefs(tenant, sha256)` count live rows only, and `listBySession` hides them unless `includeDeleted` is given. `deleteForSession` removes every row of a session and returns the blob handles (`tenant`, `sha256`, `storeKey`) that no live row of the tenant references any more; `unreferenced(limit)` returns the handles that no live row references, for a garbage collector; `purgeByBlob(tenant, storeKey)` removes the rows of a blob once it is gone from the store (nothing while a live row still references it) and returns how many it removed. `sessions.delete` removes the file rows with the session (leaf rows: no lock beyond the session's), and `deleteSession` returns the handles as `fileBlobs` for the caller to delete from the store after the commit; with no file attached it returns none, so it works with no file store.

What it does not do: it never reads or writes a blob, never checks that the caller may see the session (the service does, first), and never removes a row once the blob is gone (a collector that deletes a blob it was offered needs the soft-deleted rows to stop being offered; that is the collector's job). Scenarios: `tests/bdd/features/fake/storage_files.feature`, on libSQL, SQLite and PostgreSQL.

## API tokens: `api_tokens`

`MikroApiTokens` (`repositories/ApiTokens.ts`; port `IApiTokens`, `apiTokens` on the unit of work; docs/AUTH.md): one row per token of the `auth` seam, in the session tables although a token is not a session concept (a separate access store can come later). Columns `id` (primary key: the public id inside the token, not a `newId`), `tenant`, `caller_id`, `caller_kind`, `caller_name`, `name`, `secret_hash` (the HMAC-SHA-256 of the secret under the server pepper, hex), `pepper_version`, `scopes` (a JSON list in a text column), `created_by`, `created_at`, `last_used_at`, `expires_at`, `revoked_at`. Index `ix_api_tokens_caller (tenant, caller_id)`. No foreign key: nothing points at it. The methods are `create`, `getForAuth(id)` (the one that returns the hash: for the authenticator only), `list(tenant, { callerId? })` (metadata, never the hash; oldest first), `touch(id, at)` and `revoke(id, at)` (true when a live token was revoked now; the first revocation stands). Conformance: `storage_api_tokens.feature` on libSQL, SQLite and PostgreSQL. A deployed database owns its migrations (the table is not added to a store made before this).

## Projects: state tables and `project_rename_receipts`

The projects base is described in `docs/PROJECTS.md`.

`MikroProjectRepository`, `MikroSessionProjectRepository` and `MikroProjectPersonRepository` (`repositories/Projects.ts`; ports `IProjectRepository`, `ISessionProjectRepository`, `IProjectPersonRepository`; `projects`, `sessionProjects` and `projectPeople` on the unit of work; docs/specs/PROJECTS_AND_FORGES_PLAN.md): four new tables in `packages/storage/src/orm/mikro/EntitiesProjects.ts` (`PROJECTS_ENTITIES`, `PROJECTS_ENTITY_OF_RECORD`), so `createSchema` adds them to an existing store (it adds tables, never columns). No foreign keys; `remove(tenant, id)` deletes a project's repos, bindings and people, and `SessionRepository.delete` removes the session's `session_projects` row.

- `projects`: `id`, `tenant`, `owner_id` (nullable), `name`, `slug`, `kind` (`folder` or `coding`), `root_path`, `created_at`, `updated_at`. Unique `ux_projects_tenant_slug (tenant, slug)`. `update(project, expectedUpdatedAt)` is a compare-and-set on `updated_at` and returns false on a stale write.
- `project_repos`: `id`, `project_id`, `name`, `path`, `source` (`linked` or `cloned`), `kind` (`git` or `folder`), `position`, `detected` (JSON in a text column, nullable), `created_at`. Unique `ux_project_repos_project_name (project_id, name)`.
- `session_projects`: `session_id` (primary key, so a session works in one project; `bind` replaces), `project_id`, `workspace` (nullable). Index `ix_session_projects_project`.
- `project_people`: `project_id`, `person`, `role`, primary key `(project_id, person)`. The table is `project_people`, not `project_members`, and there is no team column: access goes through the `IAccessPolicy` port. `role` is `owner`, `editor` or `viewer` (`ProjectRole`; a viewer may view, an editor and an owner may also change). The project's `owner_id` is the owner implicitly: it is not required to have a row and is never removed or demoted by the service.

- `project_rename_receipts`: composite primary key `(tenant, project_id, actor_id, actor_kind, operation_id)`, plus `fingerprint`, `name`, `updated_at`, `created_at`, `event_id`. The additive table is registered with `PROJECTS_ENTITIES` and created by the existing missing-table schema path. The project repository deletes its receipts and expired-key tombstones atomically with the project. Bus events are retained independently under the existing replay policy. Expired keys stay recorded while the project exists; successful rename activity lazily clears expired names/fingerprints without allowing key reuse. Inactive projects retain their stored receipt payloads until such activity or project deletion; there is no timed payload purge in this slice. See [PROJECTS.md](PROJECTS.md#transactional-rename-receipts-wave-11a) for the service, seven-day retry window and pending transport/provider verification.

A duplicate slug or repo name raises the database's unique error, which the service maps. Conformance: `storage_projects.feature` on libSQL, SQLite and PostgreSQL (read back, slug unique per tenant, repo name unique per project, stale compare-and-set, binding and person round trip).

## Issues: `issues`, `issue_labels`, `issue_links`, `issue_events`

The issues base is described in `docs/ISSUES.md`. `MikroIssueRepository` (`repositories/Issues.ts`; port `IIssueRepository`; `issues` on the unit of work): four new tables in `packages/storage/src/orm/mikro/EntitiesIssues.ts` (it adds tables, never columns). No foreign keys.

- `issues`: `id`, `tenant`, `project_id`, `session_id` (nullable), `parent_id` (nullable), `number` (per project), `title`, `body`, `state`, `close_reason`, `assignee_kind`, `assignee_ref`, `created_by_kind`, `created_by_ref`, `external_ref`, `position`, `created_at`, `updated_at`, `closed_at`. Unique `ux_issues_tenant_project_number (tenant, project_id, number)`; indexes `ix_issues_project`, `ix_issues_session`. An update is a compare-and-set on `updated_at`.
- `issue_labels`: `issue_id`, `label`, primary key `(issue_id, label)`; index `ix_issue_labels_label`.
- `issue_links`: `id`, `issue_id`, `role` (`origin`, `worker` or `reviewer`), `session_id`, `turn_id`, `job_id` (nullable), `agent_ref` (nullable), `created_at`. Unique `ux_issue_links_issue_role_session_turn (issue_id, role, session_id, turn_id)`, so a duplicate delivery writes nothing (`addLink` returns false); index `ix_issue_links_issue`. A link is written by `IssueService.link`, which also appends a `linked` log row (one `issue.updated`, `change` = `linked`, no session id on the bus). An issue made before links has none. `removeByProject` removes them.
- `issue_milestones` stores project-scoped milestones with a title, open or closed state, and timestamps. The nullable `issues.milestone_id` links an issue to a milestone. The repository removes milestones with their project.
- `issue_events`: `id`, `issue_id`, `seq`, `kind`, `actor_kind`, `actor_ref`, `data` (JSON, nullable), `created_at`. Unique `ux_issue_events_issue_seq (issue_id, seq)`; append-only.

## Agent bindings: `session_agents`

`MikroSessionAgentRepository` (`repositories/SessionAgents.ts`; port `ISessionAgentRepository`, `sessionAgents` on the unit of work; docs/AGENTS.md): one row per binding of a session to an agent, in `packages/storage/src/orm/mikro/EntitiesAgents.ts`. Columns `id`, `tenant`, `session_id`, `agent_id`, `agent_revision`, `role`, `definition_snapshot` (JSON in a text column), `bound_at`, `bound_by`, `ended_at`. A new table, so `createSchema` adds it to an existing store. No foreign key (the catalog is files); `SessionRepository.delete` removes a session's rows. Indexes: `ix_session_agents_session (tenant, session_id)` and the partial unique `ux_session_agents_active_primary` on `session_id` where `role = 'primary' and ended_at is null` (`partialUnique`, the one form the three databases read), so a session has at most one active primary row. The methods are `active(sessionId, role)`, `history(sessionId)` (newest first), `add` and `end(id, at)`. Conformance: `storage_session_agents.feature` on libSQL, SQLite and PostgreSQL (a second active primary is refused, a subagent row and another session's primary are accepted; the list filter by agent and the usage group by agent read the active primary row, else `sessions.agent_ref`). `sessions.agent_ref` and its index `ix_sessions_tenant_agent` stay but `agent_ref` is a legacy label: the readers use a correlated sub-select over this table (`effectiveAgent()` in `repositories/Support.ts`), and `agent_ref` is the fallback of a session with no active primary row.

## Opening a session: what the reads cost

What the chat reads when a session opens is bounded by what it shows, not by how long the session is. `scripts/bench/SessionLoad.ts` builds a session (default 300 turns, 3 tool calls and 2 KB of output each) on a temporary file and counts storage operations (`MikroUnit.use`) and time; `tests/sessions/TranscriptQueries.test.ts` fails if a page costs more than 7 operations or `context.measure` more than 5.

- `sessions.transcript` (`getTranscript`): the page is cut in the database (`ISessionTurnRepository.onTimelinePage`: the ids of one page from `session_timeline_turns` by `(timeline_id, depth)`, then the turn rows), then one read of the messages (`messages.ofTurns`) and one of the calls (`toolCalls.ofTurns`) for the whole page. It was the whole timeline's turn rows and one `toolCalls.ofTurn` per turn: 25 operations for 20 turns, 205 for 200.
- `sessions.transcript` newest first (`getTranscript` with `newestFirst`, wire `order: desc`): `ISessionTurnRepository.onTimelineBefore` cuts the newest `limit` turns below a depth in the database, for the same few reads. The app opens a session with one page of 30 instead of every page: on 300 turns of 3 calls, opening went from 61 ms and 5.3 MB to 8 ms and 0.5 MB (`scripts/bench/SessionLoad.ts`). A session of few, very long turns gains from `lean` instead: it leaves out each tool call's result that its tool message repeats, and it also clips each tool result to 1024 characters, and the app reads the whole results of one work drawer with `turns.tool_results` when it opens (`ISessionToolCallRepository.byToolUseIds`: call rows only, no messages). One measured 6-hour turn (6,838 messages, 1,135 tool calls) went from 17.6 MB to 3.3 MB. The host still takes about 0.4 s to read it, since every message is validated on read.
- `sessions.context.measure` (`measureSessionContext`): reads the context rows of the last 8 turns (`turns.tailOfTimeline`) for the last request, and the whole timeline only when those have none. A context row holds the components of a whole request, so reading every turn's was quadratic in the length of the session.

No index was missing: `session_timeline_turns` is unique on `(timeline_id, depth)` and the turn tables are keyed by `turn_id`. The new reads use plain SQL and `IN` lists that MikroORM already issues, so they run on SQLite, libSQL and PostgreSQL alike.

**Part of a turn** (`sessions.transcript` with `tail`, and `turns.messages.list`; `services/TranscriptWindows.ts`). The newest messages are read per turn by `sequence desc` with a limit (`messages.newestOfTurns`, one `union all` clause per turn over the unique index `(turn_id, sequence)`), and the tool calls only for the tool use ids those messages name (`toolCalls.byToolUseIdsOfTurns`). Separators need facts of the whole turn: `messages.mentioning` picks the step records by their stored text (the database scans the turn's rows; only the matches are parsed), then the summary messages and the first shown message after each compaction are read by id and sequence. The number of reads does not grow with the length of a turn (`tests/sessions/TurnMessagePages.test.ts`, at most 13); a round is added only when step records crowd a page or follow a compaction. No index was added. Model context, export, CLI and ACP still read every message, oldest first.

## Plugin data tables: `plugin_collections`, `plugin_migrations`, `plugin_records`, `plugin_events`, `plugin_files`

`MikroPluginDataRepository` (`repositories/PluginData.ts`; port `IPluginDataRepository`, `pluginData` on the unit of work; docs/PLUGIN_DATA.md): the ledger of the collections a plugin declares and the document tier. The entities are in `EntitiesPluginData.ts`. They are new tables, so `createSchema` makes them on libSQL, SQLite and PostgreSQL with no other DDL.

**Table tier.** A collection with `tier: table` has its own table `plg_<plugin>__<collection>` (at most 63 bytes), made from its manifest by the pure `core/src/plugin-data/Ddl.ts` and run by `PluginTableData.ts` (`pluginTable` on the unit of work). Fixed columns: `tenant`, `scope_kind`, `scope_id`, `id`, `version`, `created_at`, `updated_at`, `deleted_at`; primary key `(tenant, scope_kind, scope_id, id)`. One column per field. These tables are made by DDL at declaration, not by `createSchema`. The ledger tables stay the same. A collection moved from the document tier takes its rows from `plugin_records`. `writeRecord` remains the one writer of `plugin_records` and `plugin_events`; the table tier has its own repository. docs/PLUGIN_DATA.md, "Table tier".

| Table | Primary key | Other columns |
|---|---|---|
| `plugin_collections` | `(tenant, plugin, name)` | `tier`, `schema_version`, `state`, `checksum`, `created_at`, `updated_at` |
| `plugin_migrations` | `(tenant, plugin, collection, version)` | `checksum`, `applied_at` |
| `plugin_records` | `(tenant, plugin, collection, scope_kind, scope_id, id)` | `version`, `data`, `created_at`, `updated_at`, `deleted_at` |
| `plugin_files` | `(tenant, plugin, collection, scope_kind, scope_id, record_id, field, sha256)` | `bytes`, `media_type`, `name`, `created_at` |

`plugin_files` holds the metadata of the files attached to document fields, one row per field of a record and hash. Its index `ix_plugin_files_sha (tenant, plugin, collection, sha256)` serves the quota (`fileUsage`, each hash counted once) and the sweep (`referencedHashes`). The bytes are not in the table: they live in the files seam (`IFileStore`), keyed by the hash. `purge` removes the collection's file rows too.

- **Scope is data.** `scope_kind` and `scope_id` are free text columns in the key, so a new kind of scope needs no migration. `get`, `list` and the writes take the whole key. Only `query` and `count` read across the scopes of one collection (never across a plugin or a tenant).
- **JSON as text.** `data` is the `json()` column (text) on all three dialects.
- **Compare-and-set on `version`.** A create gives version 1. `update(key, id, data, expectedVersion)` changes the row only where the version still matches (`unit.race`) and returns null when it lost. Every update and delete adds 1.
- **Query, count, usage, upsert.** `query(keys, { filter, order, limit, after })` returns a page and a `nextCursor`; `count(keys, filter)` counts the same rows; `usage(collectionKey)` returns `{ rows, bytes }` over the live rows of all scopes (the sum of the length of the JSON text of `data`). The filter is the parsed AST of `core/src/plugin-data/Filter.ts`; `PluginDataFilter.ts` compiles it to a bound `where` (SQLite and libSQL: `json_extract(data, ?)`; PostgreSQL: `data::json ->> ?` with a cast). The repository always adds the key, the scopes and `deleted_at is null` itself. `upsert` is an insert with `on conflict do nothing`, then a compare-and-set on the version.
- **Soft delete.** A delete sets `deleted_at`. `get` and `list` omit the row. A create with the same id revives it with its version plus 1.
- **Checksum ledger.** `recordMigration` inserts one row per applied version. The same version with the same checksum is a no-op. Another checksum raises `AiErrorCode.ChecksumMismatch`.
- **Indexed declared fields.** The document tier has one index, `ix_plugin_records_list`, for the listing order. A query on a declared field scans the rows of the scope for now. An expression index or a generated column belongs to the table tier (step p6). Capability note: no dialect-specific index is made in this tier.

`plugin_events` holds the change events (docs/PLUGIN_DATA.md, "Change events"). Primary key `seq` (autoincrement: AUTOINCREMENT on SQLite and libSQL, an identity sequence on PostgreSQL). Other columns: `id` (unique, `uq_plugin_events_id`), `tenant`, `plugin`, `collection`, `record_id`, `op`, `before`, `after`, `changed` (JSON, nullable), `version`, `schema_version`, `scope_kind`, `scope_id`, `occurred_at`, `caused_by` (JSON), `correlation_id`, `depth`. Index `ix_plugin_events_replay (tenant, plugin, collection, seq)`. `writeRecord` is the one writer: the record row, the event row and the bus row commit or roll back together. On PostgreSQL it takes `pg_advisory_xact_lock(7300301)` before the event insert. `events`, `eventHead` and `pruneEvents` (7 days, newest 100000 per tenant) are on the repository; `purge` also deletes the events.

Test: `tests/storage/PluginData.test.ts` and `tests/storage/PluginEvents.test.ts`, on the store `STORAGE_URL` selects.

### Vector tables: `plugin_vectors`, `plugin_vector_states`

`MikroPluginVectorRepository` (`repositories/PluginVectors.ts`; port `IPluginVectorRepository`, `pluginVectors` on the unit of work). The sessions' own vectors (`session_vectors`) are not touched.

| Table | Primary key | Other columns |
|---|---|---|
| `plugin_vectors` | `(tenant, plugin, collection, scope_kind, scope_id, record_id, model, generation, chunk_index)` | `dimensions`, `vector` (Float32 blob, `VectorBlob`), `embedded_at`; index `ix_plugin_vectors_generation` on `(tenant, plugin, collection, generation, embedded_at)` |
| `plugin_vector_states` | `(tenant, plugin, collection)` | `state` (`PluginDataVectorState`), `active_generation`, `building_generation`, `model`, `dimension`, `metric`, `reason`, `updated_at` |

- **Generations.** A generation is one build of a collection's vectors. A change of model or dimension makes generation + 1: the old one keeps serving (`nearest` names the generation) until the swap, and `deleteGeneration` removes the old rows after it. The lifecycle is the pure reducer `transitionVector` (`packages/core/src/plugin-data/VectorLifecycle.ts`).
- **No truncation.** `put` refuses a vector whose length is not its `dimensions` (`AiErrorCode.VectorDimensionMismatch`). A search vector of another size matches nothing.
- **Live records only.** `nearest` joins `plugin_records` and skips a soft-deleted record. The scope is in the key because an id repeats across scopes; `scopes` limits a search.
- **Brute force (default).** Reads the newest `scanLimit + 1` rows of the generation, ranks in code (cosine, dot, negated l2: a higher score is nearer; one hit per record), and says `truncated` when the bound cut. Capabilities (`capabilities()`): exact, scan bounded, no native index.
- **pgvector (opt-in, `vectorIndex: "pgvector"`).** `MikroPluginVectorsPgvector` keeps an `embedding vector` column on the same row and ranks in the database; `installPluginVectorsPgvector` adds the column and a partial HNSW index per dimension (cosine, at most 2000). `truncated` is always false. Dot and l2 are exact scans.
- **Work queue.** `plugin_records` has three hidden nullable columns, `embedded_at`, `embedded_model` and `embedded_hash`, set only by `markEmbedded`. `listUnembedded` returns live records never embedded, embedded with another model, or changed after `embedded_at`; the caller compares the hash of the source text to skip a record whose text did not change.

Test: `tests/storage/PluginVectors.test.ts` (brute force, and pgvector when Docker or `PGVECTOR_URL` is reachable), `tests/core/PluginDataVectorLifecycle.test.ts`.

## Plugin reaction tables: `plugin_reactions`, `plugin_reaction_deliveries`

`MikroPluginReactionRepository` (`repositories/PluginReactions.ts`; port `IPluginReactionRepository`, `pluginReactions` on the unit of work; docs/PLUGIN_DATA.md, "Reactions"): the reaction bindings and one delivery per event and binding. The entities are in `EntitiesPluginData.ts`. They are new tables, so `createSchema` makes them on libSQL, SQLite and PostgreSQL with no other DDL. The repository never writes `plugin_events` (the dispatcher reads them with `pluginData.events`).

| Table | Primary key | Other columns |
|---|---|---|
| `plugin_reactions` | `id` | `tenant`, `plugin`, `collection`, `scope_kind`, `scope_id` (both null: every scope), `ops`, `filter`, `action`, `backoff_seconds` (JSON), `enabled`, `max_attempts`, `created_by`, `created_at`, `cursor_seq` |
| `plugin_reaction_deliveries` | `(reaction_id, event_id)` | `event_seq`, `state` (`pending`, `delivered`, `dead`), `attempts`, `next_attempt_at`, `last_error`, `created_at`, `updated_at` |

The primary key of a delivery is the dedupe key `reaction:event`: `enqueueDelivery` of a second row with the same key is a no-op. Indexes: `ix_plugin_reactions_collection (tenant, plugin, collection)` and `ix_plugin_reaction_deliveries_due (state, next_attempt_at)`. `advanceCursor` only moves `cursor_seq` forward. `deleteReaction` also deletes the deliveries (no foreign key). The delivery states change only in `reduceDelivery` (`packages/core/src/plugin-data/Reactions.ts`).

Test: `tests/storage/PluginReactions.test.ts` and `tests/core/PluginReactions.test.ts`.

## Seen marker: `session_views`

`MikroSessionViewRepository` (`repositories/SessionViews.ts`; port `ISessionViewRepository`, `sessionViews` on the unit of work; docs/AGENT_SESSIONS.md, "Agent states and the seen marker"): when a viewer last opened a session, in `packages/storage/src/orm/mikro/EntitiesViews.ts`. Columns `tenant`, `session_id`, `viewer_id`, `viewed_at`; primary key `(tenant, session_id, viewer_id)`. A new table (the schema only adds tables, so it is not a column of `sessions`), so `createSchema` adds it to an existing store. No foreign key; `SessionRepository.delete` removes a session's rows. Index `ix_session_views_session (session_id)`. The methods are `upsert(view)` (update, else insert) and `ofSessions(tenant, viewerId, sessionIds)` (one query for a whole listing).

## Version history: `document_versions` and `document_blobs`

The port `IDocumentVersionRepository` (`documentVersions` on the unit of work; service `packages/sessions/src/services/DocumentVersions.ts`; docs/AGENTS.md for the first user): the append-only history of the file-backed documents (agents, prompts, skills, MCP servers). The files stay the source of truth. The entities are in `EntitiesVersions.ts`; they are new tables, so `createSchema` adds them to an existing store on libSQL, SQLite and PostgreSQL. **Host-wide: no tenant column** (the files and plugins are host-wide; who may read the history is the controller's: `config:admin`).

`document_versions`: `id`, `kind` (`agent`, `prompt`, `skill`, `mcp_server`, `ui_plugin`, `browser_profile`, `computer_profile`: the snapshot of a profile is `{name, description, mode, patterns}`, its key the profile id), `key` (`<scope>:<slug>` for an agent, `op_<operation>` for a prompt, a skill name, a server id), `version` (1.. per kind and key), `content` (JSON; null is a tombstone, or a purged version), `content_hash` (sha256 of the canonical JSON of the fully inlined content), `parent_version`, `restored_from`, `renamed_from` (outside the hashed content), `redacted`, `purged`, `author`, `source` (`app`, `cli`, `api`, `import`, `restore`, `file`, `tool`, `system`), `note` (500 characters), `created_at`. Indexes: the unique `ux_document_versions_key (kind, key, version)` (`uniqueIndex`) and `ix_document_versions_latest (kind, key, created_at)`. List and key queries select columns explicitly, never `content`.

`document_blobs`: `hash` (primary key), `text`, `created_at`. Every text of 4 KiB or more inside a version (an agent's YAML and instructions file, a skill's `SKILL.md` and files, a prompt's text) is stored once by hash and the version holds `{ "$blob": hash }`, so an unchanged file costs nothing and a skill edit costs only the changed files. `putBlob` is idempotent and `prune` removes the blobs no version references.

- **Append and dedupe.** `append` reads the latest and inserts in one transaction: the next version is the latest plus one, and nothing is written when the latest has the same `content_hash` (so A, B, A appends three rows and a repeat of the latest none). A unique violation on `(kind, key, version)` (another process won the number) is retried, a bounded number of times.
- **Caps.** 256 KiB for a version's content (1 MiB for a skill's files together). Over the cap the version is not stored and the live save still succeeds (`version: null`, `history: "skipped_too_large"`).
- **Retention.** After each append, per key: the newest 100 versions and anything younger than 90 days stay (the config keys `versions.keep` and `versions.max_age_days` name the two numbers); the latest and any version a surviving one `restored_from` are never pruned; a key whose latest is a tombstone older than the maximum age is dropped whole. Pruning is not a version. Turn snapshots and `session_agents.definition_snapshot` hold their own full copy, so a pruned version only loses its number. Session type settings and session settings keep their own tables and are not pruned.
- **Secrets.** A snapshot never holds a secret value: text kinds go through the literal-secret detector of `@agent-harness/core` (`scrubText`: name/value pairs with a secret-looking name, `Bearer` tokens and long high-entropy tokens become `<redacted>`; `secret:<scheme>:<name>` references stay) and the row is flagged `redacted` (view and diff only; a restore is refused); MCP specs keep only references and a short allow-list of header values. `versions.purge` hard-deletes the content of one version afterwards.
- **Access.** The `versions.*` reads return stored content (instructions, skill bodies), so every one is `config:admin`.

Conformance: `tests/bdd/features/fake/storage_document_versions.feature` on libSQL, SQLite and PostgreSQL; the service in `tests/sessions/DocumentVersions.test.ts`; the host in `tests/host/Versions.test.ts`.

## PostgreSQL (`packages/storage-mikro-postgres`)

`await openStorage("postgres://user:pw@host/db", { poolSize: 10, schema: "tenant_a" })`. All four capabilities are true and the
repositories use them: a unit is a fork of the entity manager that leases a pool connection for its transaction (begun at its first
statement, returned at `commit` or `rollback`), so several units run at once in one process; `get(id, { lock: true })` is
`SELECT ... FOR UPDATE`; `claimNext` (a join, `FOR UPDATE OF session_turns SKIP LOCKED`, oldest first with `NULLS FIRST`),
`awaitingDue`, `stale`, `steers`, `answers`, `claimUnembedded`, `lockEach` and the request `expired` scan use `SKIP LOCKED`
(`holdKeys`: `FOR KEY SHARE SKIP LOCKED`); `lockBoundary` is `pg_advisory_xact_lock`; `claim`, `claimDelivery`, `close`, `finish` and
the other atomic operations are one conditional statement whose row count says who won.

**Driver.** `@mikro-orm/postgresql` uses `pg` (node-postgres) through Kysely. It runs on Bun without a native module: the whole
conformance suite and the session tests pass on it. `poolSize` is the pool's `max` (default 10), idle connections close after 30 s.
`schema` puts the tables in a PostgreSQL schema (made if missing; MikroORM qualifies its own statements, and every transaction runs
`SET LOCAL search_path` for the raw ones, so nothing leaks into the pool).

**What PostgreSQL needed** (it did not work as is): column types (epoch ms is `bigint`, not `integer`); partial unique indexes and
their schema qualification; raw SQL spelled for SQLite (`json_extract`, `where 1`, camelCase aliases unquoted, NULLs first, the
unqualified table names, backtick quoting); row locks and `SKIP LOCKED` (new: `lock` on reads, `lockClause` on raw selects);
schema creation as one locked transaction; a unit per connection instead of one shared; a rollback on a connection the server ended
(the entity manager keeps its dead transaction, so the unit continues on a new one); and `lostConnection` (false for a `LeaseTimeoutError` or a `NestedLeaseError`, even when its text looks like a lost connection) recognising `pg`'s "Client has
encountered a connection error and is not queryable" and "terminating connection".

**Shared units.** A `SessionEnv` with `openUnit: null` shares one unit between concurrent flows (a heartbeat beside a turn, a subagent
in its lead's unit); a unit runs its statements, commits and rollbacks one after another (`MikroUnit.exclusive`) and remembers the
records it handed out to refresh them after an atomic statement (`remember` / `refresh`). A host that wants real concurrency passes
`openUnit: () => storage.unitOfWork()`.

**Event wake-up (LISTEN/NOTIFY).** `MikroEventLog.append` follows its insert with `select pg_notify(channel, seq)` in the same transaction: the notification is delivered at commit and never on rollback. The channel is `eventChannel(schema)` (`packages/storage/src/EventWake.ts`): `ah_events`, or `ah_events_<schema>`, hashed (`ah_events_` + SHA-1) when over PostgreSQL's 63 bytes. `IStorage.eventWake(onWake, onState?)` (optional port, PostgreSQL only; `packages/storage-mikro-postgres/src/Listen.ts`) keeps one dedicated `pg` client outside the pool (`application_name` `ah_events_listener`) on LISTEN, replaces it with a growing delay when it dies and wakes once after each reconnect. `createStoredBus` uses it; see [EVENT_BUS.md](EVENT_BUS.md). SQLite and libSQL have no such port and keep the 1 s head poll.

**Caveats.** A failed statement aborts the PostgreSQL transaction (SQLite lets it go on): what may fail and be survived runs in a
`savepoint` (`addOnce`). A unit that stays open holds its row locks: end read transactions with `commit`.

### Running its tests

`bun test` runs them: `storage_backends.feature` has a `mikro | postgres` row in every outline, `invariants.feature` two processes on one
PostgreSQL database, and `storage_postgres.feature` (steps in `tests/bdd/StoragePostgresSteps.ts`) the PostgreSQL-only scenarios: a
locking read holds the row until commit, `claimNext` under `SKIP LOCKED`, many units writing at once, a terminated backend and the way
back, two schemas.

`tests/bdd/storage/postgres.ts` provisions the server, in this order: `STORAGE_PG_URL=postgres://user:pw@host:port/postgres` (a
server that is running, a local PostgreSQL or `docker run postgres:16`; the account must be allowed `CREATE DATABASE`), else the
`embedded-postgres` devDependency of `packages/storage-mikro-postgres` (a real PostgreSQL 17 binary, no global install): one server per
test process on a free port in a temporary directory (`initdb` takes about 10 s once), a database of its own per scenario, dropped at
its end, the server stopped when the process exits. `STORAGE_PG_LOG=1` shows the server log.

The session layer's own tests run on any database, assertions unchanged, through `STORAGE_URL` (`tests/db/support.ts`):

    bun test tests/sessions                                              # libSQL files (the default)
    STORAGE_URL=sqlite: bun test tests/sessions                          # SQLite files
    bun examples/WithPostgres.ts bun test tests/sessions                  # a PostgreSQL for this command only (the script sets STORAGE_URL)
    STORAGE_URL=postgres://user:pw@host/db bun test tests/sessions       # a server you run (use a throwaway database: each test leaves a schema)

`approval_escalation_process.feature` (two OS processes, the host in `examples/LiveEscalation.ts`) follows `STORAGE_URL` too.
