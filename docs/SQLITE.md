# SQLite and libSQL files: how connections may be used

SQLite has one writer, and the drivers of the SQLite family here (`libsql`, `better-sqlite3`, `bun:sqlite`) are **synchronous**. Both facts
decide what is safe. This holds for the default storage (MikroORM over a libSQL file) and for MikroORM over a SQLite file.

## The default, and why (measured)

**A file store begins every transaction with `BEGIN IMMEDIATE` and waits for another connection's write lock with async sleeps, by default**
(`immediate: true`, `busyMs: 5000`, `PRAGMA busy_timeout = 0`). `openStorage("libsql:./a.db")` and `openStorage("sqlite:./a.db")` need no
options for several processes, and none for several connections in one process. The rule: *a `begin` that finds the write lock taken
sleeps (1 to 25 ms, `await`) and tries again until `busyMs` has passed, then fails with `SQLITE_BUSY`; no statement ever waits inside SQLite.*
It is in one place, `packages/storage/src/orm/mikro/Begin.ts`, used by both drivers. Because every write transaction starts with
`begin immediate`, that is the only place a writer can find the lock taken (WAL: readers never wait), so nothing else needs a wait.

Why not SQLite's own `busy_timeout`: the drivers are synchronous, so a connection that waits in SQLite blocks the thread that another
connection of the same process needs to commit. Measured before (immediate plus `busy_timeout` 300 ms, two connections, one process): the waiter
held the event loop for the whole timeout and then failed with `SQLITE_BUSY`; in the test suite eighteen tests waited out the timeout. The
async wait gives the thread back at every sleep, so the holder commits and the waiter gets the lock.

Measured now (`tests/db/ContentionBench.ts`: tasks that read, wait up to 4 ms, write, commit, 10 rounds each, 5 tasks per connection, one file; Windows,
Bun 1.4.5). "off" is `{ busyMs: 0, immediate: false }` (`DEFERRED`), "default" is no options:

| Connections in one process | | libSQL, off | libSQL, default | SQLite, off | SQLite, default |
|---|---|---|---|---|---|
| 1 (the harness case: units are shared) | committed of 50 | 50 | 50 | 50 | 50 |
| | total, p99 per transaction | 255 to 355 ms, 63 ms | 236 to 347 ms, 54 ms | 66 to 112 ms, 37 ms | 77 to 124 ms, 39 ms |
| 2 | committed of 100 | 54 (46 `SQLITE_BUSY_SNAPSHOT`) | **100** | 63 (37 failed) | **100** |
| | total, p99, longest event-loop stall | 1288 ms, 173 ms, 148 ms | 1167 ms, 612 ms, 119 ms | 186 ms, 51 ms, 20 ms | 251 ms, 182 ms, 32 ms |
| 3 | committed of 150 | 58 (92 failed) | **150** | 71 (79 failed) | **150** |
| | total, p99 | 1466 ms, 190 ms | 2298 ms, 1788 ms | 157 ms, 37 ms | 270 ms, 205 ms |

One connection, the default of a process: no difference (the cost of `begin immediate` is below the noise). Several connections: the default
turns every failure into a wait (p99 rises to the length of the queue; it is a queue for one writer) and the event loop is never held for longer than it
is without contention. Two OS processes, 150 read-wait-write transactions each (`tests/db/ProcessBench.ts`): deferred, libSQL 24 of 300 failed
(`SQLITE_BUSY`, `SQLITE_BUSY_SNAPSHOT`), SQLite 83 of 300; default, **0 failed, 300 of 300 stored**, on both (libSQL 7.2 s, SQLite 2.0 s in all).

| Setup | What happens |
|---|---|
| Two processes (or two connections), deferred `BEGIN` (`DEFERRED`) | A transaction that reads, waits, then writes finds its snapshot stale when the other connection committed in between: `SQLITE_BUSY_SNAPSHOT` (or `SQLITE_BUSY`). Seen on the first run, on libSQL and SQLite. |
| Two connections in **one** process, `BEGIN IMMEDIATE` plus SQLite's blocking `busy_timeout` | Blocks the event loop for the whole timeout, then fails. Not offered any more. |
| `libsql` after a busy failure | The `libsql` package leaves the failed statement in progress: the connection then reads an old snapshot, refuses every `COMMIT` ("cannot commit transaction - SQL statements in progress") and can hang. The libSQL driver (`packages/storage-mikro-libsql/src/Driver.ts`) replaces the connection: after a busy failure at `begin` at once, under the transaction's own handle (so the retry runs on a clean connection), and after a busy failure of any other statement before the next one. Retrying a failed `begin immediate` on the same libSQL connection hung the process; replacing it does not. |
| libSQL statement execution | Scalar parameters bind to a prepared SQL template. Each handle reuses up to 256 statements and clears the cache when closed or replaced. The driver uses libSQL's native reader flag and affected-row count. |

## The rules

1. **Do nothing.** `openStorage(url)` is right for one process, for several processes on one file (two hosts during a blue/green swap, a worker
   beside an API, a host and the person's tool) and for several connections in one process. `MULTI_PROCESS` (`{ busyMs: 5000, immediate: true }`) is
   the same as the default, kept as a name for code that wants to say so.
2. **A unit still holds the write lock from its first write to its commit.** Do not `await` slow work (a model call, a network call) between a
   write and the commit: every other connection waits for it, up to `busyMs`, and then fails with `SQLITE_BUSY`. Within one storage the units
   lease one connection in turn, so another logical unit also waits until settlement.
3. **`busyMs`** (default 5000) is how long a `begin` waits; `busyMs: 0` fails at once. **`immediate: false`** (`DEFERRED`) is the old behaviour:
   the loser of a race gets the port's `false` from the conditional updates that decide it (`claim`, `finish`, `close` ...) and an error from any other write
   that finds the file changed under it. Only a test that wants to see those failures should choose it.
4. File stores open a query-only reader beside the writer. Host session and transcript reads, search, notification reads and the stored bus can read committed WAL data during a write. Multi-statement reads hold a deferred snapshot on the reader. A known single statement can use autocommit. The handles each serialize their own work.
5. **Statements outside a transaction** (the `createSchema` writes) do not wait: `busy_timeout` is 0. Two processes creating the tables at once are fine
   (the loser finds them there).

## WAL settings

A file store sets these on its writer after `journal_mode = WAL` (`WAL_PRAGMAS` in `storage/orm/mikro/Begin.ts`; both drivers):

| Pragma | Value | Why |
|---|---|---|
| `synchronous` | `NORMAL` | In WAL mode this is safe: a power loss can lose the last commits but never corrupts the file. It removes the fsync of each commit (the default, `FULL`, is slow on Windows). A crash of the process alone loses nothing. |
| `journal_size_limit` | 64 MB | After a checkpoint, the `-wal` file is cut back to this size, so a burst does not leave a large file. |
| `wal_autocheckpoint` | 1000 pages | Written out so the value does not depend on the build. |
| `cache_size` | -64000 | Each file handle can cache up to about 64 MB of pages. |
| `temp_store` | `MEMORY` | Temporary sorts and groups can use RAM. |

The reader shares the cache and temporary-store settings. Closing an idle writer runs `PRAGMA optimize` to maintain planner statistics. File mapping stays at the engine default. On Windows, the libSQL handle could still hold the database file after the mapping probe closed, and native statement cleanup depends on garbage collection.

Run `bun tests/db/LocalStorageBench.ts libsql 1000` (or `sqlite`) for primary-key reads through each handle, lists, message loads, writes, and mixed activity. The benchmark prints mean and p95 latency on a temporary WAL file.

## The connection lease: waits, holds and logs

Write units lease the writer. Read snapshots lease the separate reader. The lease is in `ConnectionTransactions` (`storage/orm/mikro/Unit.ts`) and it is watched:

- **Labels.** `storage.unitOfWork("host.withEnv")` names the unit. The label shows in every log line below. Set it where a unit is opened (the host sets `host.kept`, `host.withEnv`, `host.stream`; the bus sets `bus`). An unlabelled unit is `unlabelled`.
- **Wait timeout.** A unit that waits for the lease more than 15 s (`DEFAULT_LEASE_TIMEOUT_MS`) fails with `LeaseTimeoutError`. The message names the unit that holds the lease and for how long. A waiter that failed never takes the lease later. A turn that dies of it ends with the retryable cause `database_busy`, not `connection_lost`: `lostConnection` is false for a `LeaseTimeoutError`. The wait of a committed event-log read for a writer to settle (`withSettledEventLog`) has the same limit.
- **Nested lease.** A unit that opens inside the flow of the lease holder would wait for itself. `ConnectionTransactions.assertNotHeld(waiter)` fails at once with `NestedLeaseError` (fields `holder` and `waiter`) instead of a 15 s wait. `MikroUnit.leaseHolder()` shows the holder without taking the lease. Every unit has a label, and `lease_wait` and `lease_held` lines carry it. The turn unit has the label `turn.execute`.
- **Watchdog.** A lease held longer than `HostLogThresholdMs.LeaseHeld` (5 s) is logged while it is held (`lease_held`, `phase: still_held`) and again when it ends (`phase: released`). The watchdog only logs. It does not roll back: the holder may be in the middle of a statement, so a rollback from outside is not safe.
- **Host log lines** (`packages/core/src/HostLog.ts`): `lease_wait` (a wait above `LeaseWait`, or a timeout), `lease_held`, `slow_transaction` (a transaction above `SlowTransaction`, with its statement count) and `sql_busy` (a `begin` that retried, with the retry count and the time waited; a statement that got `SQLITE_BUSY`).
- **Event-log retention** (`StoredBus.trim`) deletes in batches of 500 rows, each batch a short unit of its own with the event loop free in between.

## Where the default file lives

`openStorage()` with no URL opens `libsql:./data/agent.db`, relative to the working directory (`DEFAULT_URL`; the folder is made, `/data/` is
git-ignored). `AGENT_HARNESS_STORAGE_URL` names another. `examples/LiveSession.ts` and `examples/LiveEscalation.ts` use the same storage; the defaults serve their two processes on one file.
