# The repository ports: what the backends showed is not yet specified

One implementation sits behind the ports, MikroORM, over three databases (libSQL, the default; SQLite; PostgreSQL), and the same
conformance scenarios run on each. (A drizzle implementation existed, over SQLite, libSQL and PostgreSQL, and was removed; there is no
compatibility goal between ORMs any more, the ports stay as the interface.) Building them exposed behaviours the port doc comments leave open, or state in a way
only some databases satisfy. Each item says who found it and what should be decided. None is a bug in one backend: each is a gap
in the contract.

## Atomic operations

1. **What the loser of a race gets.** `claim`, `claimDelivery` and `finish` say the loser gets `false`. On SQLite (bun:sqlite and
   libSQL), a unit whose read snapshot is stale gets a **write error** (`SQLITE_BUSY`, "cannot commit") instead, On
   PostgreSQL the loser gets `false`. *Found by the MikroORM and libSQL work.* **Done for MikroORM (the default):** the conditional updates that decide a race return `false` for the
loser on a busy error (`MikroUnit.race`), and the connection that got it is replaced (docs/STORAGE.md). **Decide:** the contract is "false, or a recognised
   busy error"; add `isBusy(error)` next to `lostConnection(error)` so a caller can treat both as "someone else won".
2. **"The loaded turn shows the claim."** The `claim` comment promises that a turn already loaded in the unit reflects the claim.
   "Loaded" is not defined. MikroORM reads without an identity map; the unit keeps its own small one (`remember` / `refresh`). *MikroORM.* **Decide:** the
   guarantee is for a record the same unit returned earlier and still holds, and say so.
3. **Records handed in are mutated.** `add` and `save` set `createdAt`, `updatedAt` and a filled cause on the record you pass.
   No port says so. *MikroORM.* **Decide:** document it, or return a copy.

## Writing

4. **`save` of a record that was never added** is unspecified: it writes nothing and does not fail. *MikroORM.* **Decide:** a
   clear error.
5. **A change made after `add` without `save` is not stored.** True here, implied, never stated. An ORM with change
   tracking would store it. **Decide:** state that only `save` writes.
6. **`sessions.delete` ("everything under it")** leaves the list of tables to the adapter. A scenario with a message or feedback
   under the session is needed before a full adapter can be trusted. *MikroORM.*

## Transactions and locks

7. **"Does not commit" services hold locks on a real server.** `answerTurn` and the other services documented as "does not
   commit" leave their row locks held until the caller commits. On SQLite locks are no-ops, so the gap is invisible. On PostgreSQL
   an uncommitted caller holds `FOR UPDATE` on the session row and the next caller hangs. *PostgreSQL.* Two tests were corrected
   (one commit added, one wait made stricter). **Decide:** every such service documents the commit it expects, and a scenario
   checks it on PostgreSQL.
8. **A shared unit on an async driver.** Flows that share one unit (`openUnit: null`) interleave at every round trip on an async
   driver. Statements must run, commit and roll back one after another, and records handed out earlier must survive a commit
   (weak references), or a stale copy saved later overwrites a claim. The SQLite unit keeps a one-slot design that is only safe
   because its driver is synchronous. *libSQL and PostgreSQL.* **Decide:** on a server database a host passes
   `openUnit: () => storage.unitOfWork()`, so each flow has its own connection.
9. **A failed statement aborts the whole PostgreSQL transaction**; SQLite lets it go on. Code that relies on continuing after a
   constraint error needs a savepoint. *PostgreSQL.* Today only `addOnce` does.
10. **`createSchema` must take no lock when nothing is missing.** On PostgreSQL `CREATE INDEX IF NOT EXISTS` takes a table lock
    even when the index exists, which deadlocked running writers. *PostgreSQL.* The backend now reads the catalogue first.

## Options

11. **`StorageOptions` is not meaningful to every database.** `immediate` and `busyMs` mean nothing to PostgreSQL, `schema` and `poolSize` nothing to a file, and MikroORM cannot
    express `BEGIN IMMEDIATE` (the libSQL and SQLite drivers do it with a hook on the raw connection: docs/STORAGE.md). **Decide:** the port
    says which options an adapter may refuse, and refuses loudly.

## Capabilities measured

| | rowLocks | skipLocked | concurrentUnits | multiProcess |
|---|---|---|---|---|
| MikroORM over libSQL, file (the default) | no | no | no | yes, with `immediate` + `busyMs` |
| MikroORM over SQLite | no | no | no | yes, with `immediate` + `busyMs` |
| MikroORM over a libSQL server | not supported | | | |
| MikroORM over PostgreSQL | yes | yes | yes | yes |

## Not covered

Latency: a journal commit is about 10 ms on PostgreSQL against under 1 ms on SQLite, so timing-sensitive tests need margins. Memory
`search` and `neighbours` still rank in code on every backend, over vectors read from `session_vectors` (pgvector is the upgrade). The four model-catalogue tables are not
ported to PostgreSQL. The live scenarios were not run against PostgreSQL.
