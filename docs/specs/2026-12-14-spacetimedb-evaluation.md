Status: Investigation (research only, nothing built). Recommendation: no SpacetimeDB as the system of record; first add the missing `issue.*` events and project-role session access; optionally spike a read-only realtime projection once the licence is cleared.

# SpacetimeDB evaluation for tasks and multi-user — 2026-12-14

Five research passes (SpacetimeDB capabilities, repository architecture, multi-user benefits, vector stores, migration and risk). SpacetimeDB facts below come from its documentation and GitHub as read on this date unless marked uncertain; the repository facts come from `docs/` (the multi-user pass did not read the code behind them).

## 1. What SpacetimeDB offers

- Server logic is a module (TypeScript, Rust, C#, C++) of reducers; each reducer is one transaction. Procedures can make outbound HTTP calls outside a transaction. Scheduled reducers exist.
- Clients subscribe to queries and receive row changes. Subscription SQL is narrow: `SELECT *`, no projection or aggregates, one table or one two-table indexed join, simple `WHERE`.
- Per-client visibility is done with public views keyed on the caller identity. Row-level security is experimental.
- Auth accepts OIDC JWTs (ES256 or RS256); the module must check `aud`; expiry is checked at connect only. Our API could be the issuer.
- Runs on Windows as a standalone server (`spacetime start`). The whole database is RAM-resident by default (opt-in tiered storage per table since 2.16.1; indexes stay in memory). No documented self-hosted replication or backup.
- Migrations add tables, indexes, reducers and trailing defaulted columns automatically; changing or removing columns and adding unique constraints later is blocked.
- No vector type or index, no full-text search (issue 5376 open).
- Licence BSL 1.1: production use free with at most one instance and no "Database Service"; converts to AGPLv3 on 11 Dec 2031. Whether one embedded instance per desktop install counts is unresolved.

## 2. What we have

One host serves one tenant; the API checks token and scope and calls one host method per protocol method. About 38 repositories over 48 tables; every repository write appends a bus event in the same transaction. Events carry ids only; the app invalidates and refetches (react-query). `StoredBus` gives cursors, gaps, durable consumers and a 1 s cross-process wake-up. Issues (tasks) have a transition table, an append-only log, compare-and-set conflict detection and person or agent assignees.

## 3. Findings

- The repository ports are too leaky to swap wholesale (interactive multi-repository transactions, locks). Only compare-and-set slices (`turns.move`, `approvalAsks.close`, `jobs.claimDelivery`, `issues.update`) can move one at a time.
- Most multi-user gaps are ours, not the database's: sessions are owner-only (project roles do not reach sessions), token scopes are carried but not enforced, tasks emit no `issue.*` events, approvals have no routing, presence is in memory.
- A shared database replicates rows, not files: a session steered by person B still runs on person A's machine with A's credentials. A shared engine, an `engine_id` and per-engine repo paths must be designed before any shared deployment.
- The 1 s cross-process poll can be removed with PostgreSQL `LISTEN/NOTIFY` (not built), far cheaper than a new database.
- A realtime database clearly helps offline-first edits to tasks, comments and the approval inbox. It does not help approvals' validation, compute, files or permissions.

## 4. Options

| Option | Verdict |
|---|---|
| A. Keep SQL plus bus; add `issue.*` events, session access by project role, `LISTEN/NOTIFY` | Do first |
| B. SQL stays truth; read-only SpacetimeDB projection fed by a durable bus consumer (issues, sessions list, approvals, notifications) | Spike, after the licence answer |
| C. SpacetimeDB as store with the API as only writer | Worse than PostgreSQL for this code base (port the repository layer, duplicate domain rules, lose joins and pgvector) |
| D. Direct client writes | No-go now: no TLS by default, identity-to-tenant mapping by hand, abuse cases |

Best candidates for B, by benefit and cost: approvals, notifications with presence, issues and the task board; the sessions list is a close fourth.

## 5. Vectors

Stay in the existing `IVectorIndex` (exact cosine in code today; pgvector on PostgreSQL; add `sqlite-vec` past about 20 to 50 thousand vectors per tenant; LanceDB is the embedded fallback; Chroma needs a server for its JS client and Qdrant is a server). The index is a rebuildable projection: events feed `embedding_jobs`, deletes call `remove`, and a periodic reconcile repairs drift. The same-transaction guarantee between a fact and its job is lost across two databases and replaced by at-least-once delivery plus reconcile.

## 6. If B goes ahead

Phases: (1) issues, labels and recent issue events through durable consumer `stdb:projector`; (2) sessions, turn metadata, notifications; (3) approvals, read-only, answers through the host API; (4) low-risk direct writes through a request and result inbox. Rollback at each phase: feature flag off and delete the realtime data directory; SQL is never restored from SpacetimeDB. Desktop: a new digest-pinned `realtime_store` supervisor role (protected Rust, needs approval), loopback ephemeral port, own data directory, scrubbed environment. A `Realtime` state (Off, Starting, Ready, Degraded, Rebuilding, Failed) drives the UI.

Spike gates (placeholders to tune): p95 commit-to-render under 250 ms; 500 events per second with lag under 1 s; projection identical to SQL after kill -9, duplicates and a gap rebuild; no cross-tenant visibility; rebuild of 100k issues and 20k sessions under 60 s; install at most 60 MB; idle memory at most 150 MB; UI usable within 5 s of SpacetimeDB dying; a written licence position.

## 7. Next steps (no SpacetimeDB needed)

1. `issue.created`, `issue.updated`, `issue.commented`, `issue.assigned` events on the bus, in the UI invalidation table and notification rules.
2. Session access by project role, with an actor recorded on turn cancel and steer; enforce token scopes.
3. Team approval inbox (eligible approvers, claim, per-user preferences).
4. Ephemeral presence channel with a 45 s TTL.
5. Design `engine_id`, per-engine repo paths and handoff before any shared deployment.
6. `LISTEN/NOTIFY` wake-up in `StoredBus` for PostgreSQL.

Raw reports: the five files in the session's research folder (capabilities, architecture, multi-user, vectors, migration and risk).
