# Plugin change events: spike p3a (atomic row and event, ordering)

Status: done for one process on libSQL; cross-process libSQL and PostgreSQL are NOT proven (below).

Question: does one unit write a plugin record and its `plugin_events` row atomically, and does `seq` order follow commit order?

## What was run

`bun test tests/storage/PluginEvents.test.ts tests/guards/PluginWritePath.test.ts` on the default store (MikroORM over libSQL, one temporary file per test): 12 pass, 0 fail.

- Create, update, delete and upsert each commit a record row, a `plugin_events` row and a bus row (`plugin.<plugin>.<collection>.<op>`) in one unit; the three were read back after the commit.
- A unit that wrote a record and then rolled back left no `plugin_events` row, no bus row and no wake (`eventHead` 0, bus log empty, no `onEventsCommitted` call).
- A lost compare-and-set (wrong version) wrote no event.
- `seq` is an autoincrement key; the events of one collection came back in increasing `seq`.

## Design that follows

- One writer, `writeRecord` in `repositories/PluginData.ts`; a guard test fails when another source file writes `plugin_records` or `plugin_events`.
- SQLite and libSQL: one writer transaction at a time, so insert order equals commit order. No extra lock.
- PostgreSQL: `select pg_advisory_xact_lock(7300301)` before the event insert. The lock lives to the end of the transaction, so a lower `seq` always commits before a higher one and a reader that saw `seq` N never misses N-1. Cost: plugin writes of all tenants serialise on this lock; accepted at the expected write rate.

## Not proven

- Cross-process libSQL: two processes writing one database file. The single-writer lock of SQLite should serialise them, but no test here opens two processes on one file for `plugin_events`.
- PostgreSQL: the lock statement is written but this run did not start a PostgreSQL server (light mode); `STORAGE_URL=postgres://... bun test tests/storage/PluginEvents.test.ts` is the check to run in the final stage.
- Replay expiry (`cursor_expired`) compares the cursor with the lowest retained `seq` of the collection; a collection whose events were all pruned replays as empty, not as expired.
