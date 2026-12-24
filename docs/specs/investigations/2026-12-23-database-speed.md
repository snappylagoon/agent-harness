# Database speed and write-lease contention in agent-harness

Date: 2026-12-23. Method: read-only. Code read in `C:/Users/U005345/orca/agent-harness` (branch `dev`, nothing edited).
Data: `host.log.1` + `host.log` (2026-12-17 to 2026-12-23, 53,648 lines) and a COPY of `agent.db` + `-wal` in a temp folder.
Benchmarks ran on the copy only (bun:sqlite, and the repo's own libSQL storage open on a second copy).

## 1. Short answer

1. SQLite is not slow. A write transaction costs 0.3 ms (measured). A 3-statement unit costs 2.5 ms through the ORM (measured).
   The logs show the same units at 400 to 1,900 ms. The gap is about 200x.
2. The gap comes from two causes that multiply:
   - **The lease is held across many event-loop turns.** One unit = N `await`s. Each `await` waits for the Bun event loop.
     The loop is late by 477 ms at the median (p90 2.7 s). So hold time is about N x loop latency, not N x SQL time.
   - **The driver is synchronous and in the main thread** (libSQL `statement.all/run`, see 3.1). SQL and ORM row mapping run ON the loop.
     Loading a 7,021-row transcript costs 56 ms in raw SQL and 490 to 650 ms through MikroORM (10x), all of it blocking the loop.
3. Too much work uses the write lease. `host.withEnv` is the write path and has 252 call sites. `host.withReadEnv` has 31.
   `host.withEnv` is 61% of all lease waits (3,989 of 6,569). Most UI reads (workspaces, branches, usage, models, projects.get, inspect) use it.
4. The agent journal commits ONE transaction PER agent event (about 10 statements each, 91,000 applied events in this DB).
   Eight busy sessions queue on the one lease with `turn.execute`. The event bus adds one more write transaction per published event.
5. Best plan: (a) move read-only requests off the write lease, (b) group-commit the journal and bus writes, (c) take SQL and row mapping off the main thread
   (DB worker thread), (d) profile what else stalls the loop (git spawns, JSON). Section 8 ranks the changes. Section 9 gives the architecture.

## 2. How the database is opened (facts)

- The desktop app uses **libSQL** (`libsql:<data>/agent.db`), through MikroORM (`@mikro-orm/libsql`) with a custom driver.
  Sources: `apps/agent-harness-api/src/DesktopProfile.ts:39`, `packages/storage-mikro-libsql/src/{Storage,Driver}.ts`.
  The libsql npm package is synchronous. It is NOT bun:sqlite. A `bun:sqlite` driver exists (`storage-mikro-sqlite`) and is also synchronous.
- Two connections in one process: one writer and one query-only reader (`readOnlyUnit`). Reader = `PRAGMA query_only=ON`.
- Pragmas, measured on the live-equivalent connections (my probe through the repo's `open()`):

| pragma | writer | reader | note |
|---|---|---|---|
| journal_mode | wal | wal | persistent |
| synchronous | 1 (NORMAL) | 2 (FULL, default) | fine; reader does not write |
| cache_size | -64000 (64 MB) | -64000 | fine |
| temp_store | 2 (MEMORY) | 2 | fine |
| busy_timeout | 0 | 0 | by design: a blocking wait would freeze the loop (docs/STORAGE.md:186) |
| wal_autocheckpoint | 1000 pages (4 MB) | 1000 (default) | no manual checkpoint anywhere (grep: none) |
| journal_size_limit | 64 MB | -1 | only trims after a full reset |
| mmap_size | 0 | 0 | not set; DB is 247 MB, mmap would help reads |
| page_size | 4096 | 4096 | fine |
| foreign_keys | ON | - | |

  Source of the list: `packages/storage/src/orm/mikro/Begin.ts:18-30`. `PRAGMA optimize` runs only at close (`orm/mikro/Storage.ts:195`). The app runs for days.
- `begin` becomes `begin immediate`. A busy begin retries with `Bun.sleep` up to 5 s (`Begin.ts:50-87`).
- One write lease: `ConnectionTransactions` (`orm/mikro/Unit.ts:58-139`), an `AsyncLock`, timeout 15 s. A unit takes it at its FIRST statement and
  releases it at commit or rollback. The reader has its own second lease object (`readTransactions`, `Storage.ts:34`), so readers also queue behind each other.
- File: `agent.db` 247,369,728 bytes (60,394 pages, 0 free pages). WAL 55,673,592 bytes = 13,513 frames = 22% of the DB.

## 3. The single write lease

### 3.1 Numbers from the log (2026-12-17 to 2026-12-23)

Waits that were granted (`lease_wait`, threshold 500 ms): 6,569 events, 14,089 s of total waiting. Percentiles in ms:

| waiter label | n | total s | p50 | p90 | p99 | max |
|---|---|---|---|---|---|---|
| host.withEnv | 3,989 | 8,299 | 1,025 | 4,481 | 14,994 | 15,509 |
| bus (event log) | 1,922 | 4,581 | 1,449 | 5,192 | 14,154 | 15,116 |
| turn.execute | 430 | 782 | 1,013 | 3,564 | 11,617 | 14,758 |
| host.withReadEnv (read lease) | 118 | 184 | 843 | 3,109 | 7,299 | 10,837 |
| council.member.outcome | 72 | 155 | 1,754 | 3,133 | 10,351 | 10,351 |
| host.stream | 31 | 66 | 1,782 | 4,372 | 8,093 | 8,093 |
| all | 6,569 | 14,089 | 1,121 | 4,531 | 14,758 | 15,509 |

By HOLDER (who made them wait):

| holder | n | total s | p50 | p90 | p99 | max |
|---|---|---|---|---|---|---|
| host.withEnv | 3,292 | 6,772 | 1,061 | 3,963 | 15,003 | 15,277 |
| host.facts | 307 | 2,555 | 7,844 | 14,130 | 14,758 | 15,509 |
| turn.execute | 1,264 | 1,505 | 921 | 1,917 | 5,219 | 10,903 |
| bus (event log) | 622 | 1,470 | 1,867 | 3,936 | 9,850 | 12,459 |
| none (queue only) | 713 | 1,277 | 1,144 | 3,623 | 9,816 | 11,933 |
| host.withReadEnv | 335 | 404 | 791 | 2,580 | 6,095 | 8,074 |

Timeouts (15 s, request fails): 37 in total. Holder `host.withEnv` 21, `host.facts` 16. Example: 2026-12-23 01:16:30, five waiters time out, holder `host.facts` held 16 s.

Slow transactions (`slow_transaction`, over 200 ms; time counted from BEGIN to commit, so it equals the hold time). ms:

| label | n | total s | p50 | p90 | p99 | max |
|---|---|---|---|---|---|---|
| host.withEnv | 1,805 | 1,567 | 504 | 1,373 | 6,686 | 15,246 |
| turn.execute | 896 | 912 | 1,033 | 1,556 | 3,330 | 7,531 |
| bus (event log) | 356 | 778 | 1,749 | 3,974 | 10,345 | 12,452 |
| host.withReadEnv | 961 | 541 | 395 | 1,060 | 2,291 | 9,422 |
| host.facts | 26 | 265 | 8,901 | 14,768 | 29,084 | 29,084 |
| unlabelled | 18 | 436 | 5,938 | 122,533 | 122,666 | 122,666 |

- The three 120 s "unlabelled" transactions (2026-12-21 13:32, 13:35, 2026-12-22 12:46) match 120 s `loop_lag` records with `inFlight: 0`.
  That is the whole process frozen (laptop sleep or suspend), not a slow query. Ignore them.
- `lease_held` (hold over 5 s): 195 records. Median release 6.4 s for host.withEnv, 11.6 s for host.facts, 7.0 s for the bus.
- `sql_busy` phase `begin`: 86 events, 29 to 45 retries, 0.9 to 1.5 s each (p50 1,148 ms). See 3.4.
- `slow_request`: 6,648. Top ops by total time: `projects.workspaces.list` 1,321 calls (p50 1.1 s, p90 15.5 s), `projects.workspaces.status` 247, `sessions.branches.list` 904,
  `projects.branches.list` 915, `sessions.turn_changes.list` 805, `usage.accounts` 238, `models.list` 123 (p50 4.1 s), `projects.get` 306.
  The p50 of a slow request (about 1.1 s) equals the p50 lease wait (1.1 s): the request time IS the queue time.
- `loop_lag` (over about 200 ms, 120 s sleeps removed): 9,594 records, p50 477 ms, p90 2.7 s, p99 6.9 s, 10,688 s summed.
  7,168 of 9,594 happened with no HTTP request in flight. So background work (turns, journal, git, JSON) stalls the loop, not only the UI requests.
- Lease utilisation is LOW: in the 13:56 to 16:45 window the write holds above 200 ms sum to 379 s of 10,140 s (3.7%). The queue is not caused by real work.
  It comes from bursts and from the inflated hold time.

### 3.2 Why a hold is long: hold time = statements x event-loop latency

`MikroUnit.use()` (`Unit.ts:208`) takes the lease for the first statement and keeps it until `commit()`. Between statements the unit runs JS and `await`s.
Each `await` resumes only when the loop is free. Measured: a 3-statement unit is 2.5 ms alone. The logs: 100 ms per statement (turn.execute, median)
and 700 ms per statement (bus, median). The loop latency (477 ms median) is the multiplier.

The units that hold the lease (all short in SQL terms, none waits for the model):
- `host.withEnv` (Host.ts:1794): the default for 252 call sites. Includes pure reads (`listPlan` of `projects.workspaces.list`, `Host.ts` via `methods/Projects.ts:181`).
- `turn.execute`: NOT one long transaction. The journal (`sessions/src/SessionJournal.ts:126-167`) runs, per agent event:
  `events.applied` (select) -> `apply` (count + insert message, edge check, tool-call upsert) -> `pulse` -> `events.mark` (insert `session_applied_events`) -> `uow.commit()`.
  About 10 statements and 1 commit per event. This DB has 90,999 applied events (38,390 message.appended, 9,680 tool.result, 9,564 tool.started, 6,6xx each model.requested/generated/context.built). That is about 230 events and 230 lease acquisitions per turn.
- `bus (event log)` (`StoredBus.ts:143-156`, `Unit.ts:259-318`): a publish WITHOUT a surrounding unit opens its own write transaction (acquire lease, begin, insert, commit).
  A publish from inside an open unit first waits for that unit to commit (settle), then does the same. Seen 1,922 granted waits and 356 slow transactions.
  The event log has only 5,528 rows in 7 days, so the volume is small. Each event just pays a full lease round trip.
- `host.facts` (`sessions/src/services/SessionFactsJob.ts`): the comment says no lease is held while the model runs, and the code agrees (3 short units).
  But the store step runs `journal.recordRun` per run with a commit each: 28 to 36 statements, 8.9 s median and 29 s max hold, 16 of the 37 timeouts. Under loop latency 36 statements x 300 to 800 ms = 11 to 29 s. It is the worst single holder per call.
- Nested/outside work: git is outside the lease (docs/HOST.md "Git and the lease"; correct in `hostListProjectWorkspaces`). I found no model or tool I/O awaited while holding the lease.
  A tool-call or model wait does not hold it. The hold is only SQL plus loop latency plus ORM mapping.

### 3.3 What a reader costs

Reads that go through `withEnv` take the exclusive write lease and a `begin immediate`. A read-only unit (`readOnlyUnit`, `withReadEnv`) uses the reader connection with a deferred snapshot.
Only 31 call sites use it (council code and a few host methods). Everything else (the whole UI) waits behind journal writes.

### 3.4 The `sql_busy` mystery (needs one more check)

`begin immediate` returned BUSY 29 to 45 times in a row, each wait 0.9 to 1.5 s, 86 times. The in-process lease already serialises our writers.
So something else held the SQLite write lock for about 1.2 s. Candidates, in order:
1. An orphaned writer connection: docs/STORAGE.md:190-196 says a connection that got SQLITE_BUSY is "wedged" and is replaced; the old one may keep a statement open until GC.
2. A second process writing `agent.db`. Only one engine process (`engine.js`, pid 45524) has the data dir in its command line; a second bun (`driver.js`) runs but I found no DB open in it.
3. A WAL checkpoint by another connection (a 55 MB WAL, synchronous file flush).
I did not prove which. A cheap proof: add the connection id and `PRAGMA wal_checkpoint` result to the `sql_busy` record.

### 3.4 follow-up (b8): instrument and probe

Status: investigated, the holder is not proven. Facts from `bun scripts/probe-sql-busy.ts` (isolated temp dir, real storage factories, libsql and sqlite, one run; output as printed):

- (a) A holds a write transaction, a second connection begins: it waited 419 ms (libsql, 18 retries, 18 recoveries) and 404 ms (sqlite, 20 retries, 0 recoveries), one `sql_busy` line each with outcome `begun`. The retry loop does what it should; a begin of about 1.2 s with 29 to 45 retries is the same shape with a holder that stayed longer.
- (b) A begin that gave up (`busyMs` 300) and replaced its libSQL connection left nothing behind: after A committed, the same storage began in 0 ms and a third connection in 17 ms (sqlite: 1 ms and 1 ms). Candidate 1 (an orphaned wedged connection keeping the lock) is excluded in process.
- (c) `PRAGMA wal_checkpoint(TRUNCATE)` on another connection over a WAL grown by 20,000 rows of 4 KB, ten rounds beside a begin: slowest begin 32 ms (libsql) and 25 ms (sqlite). Candidate 3 (a checkpoint stalls a begin) is excluded in process. The checkpoint is synchronous in both drivers, so it blocks our own event loop for its duration instead of racing a begin; a long one shows as `loop_stall`, not as `sql_busy`. Our new upkeep checkpoint runs under the writer lease, so it cannot overlap a begin of ours.
- Not excluded: candidate 2, a writer outside this process (a second `bun` process on `agent.db`, a tool that opens the file, a backup or sync tool that reads with a lock). The probe cannot see it.

What the new `sql_busy` fields show in a real `host.log` (STORAGE.md): `recovered` above 0 on libSQL is normal (a replacement per busy answer); `upkeepRunning: true` would show our checkpoint; `walBytes` large with a TRUNCATE-sized wait points at a checkpoint by another connection; `holder` is the waiting unit itself (its `holderHeldMs` says how long it already held the lease), so a begin that waits 1.2 s with a small `holderHeldMs`, `upkeepRunning: false` and no `loop_stall` line nearby means a holder outside the process. Final stage: grep `"kind":"sql_busy"` in the real `host.log`, read these fields, and look for a second process with the data dir open. No number from a real host is claimed here.

## 4. Event-bus transactional publish path

- Publish inside a unit (`publish(event, within)`) appends on the unit's own connection and wakes subscribers after commit. Cost: 1 insert in the already-open tx. Good.
- Publish without `within` (a notification, a UI invalidation): a full write transaction through `withEventLog`. Cost in this log: lease wait p50 1.4 s, p90 5.2 s, p99 14 s; hold p50 1.7 s.
- Subscribers: each `subscribe()` reads pages in a read "snapshot" unit (3 statements: head, floor, read) on every wake. SQLite has no push wake (`eventWake` exists only for Postgres), so the bus polls `head()` once per second while anyone listens (`StoredBus.ts:322`). That is cheap in SQL (0.3 ms) but each tick is another read-lease round trip.
- Volume: top event types in 7 days: `project.worktrees_changed` 1,507, `session.updated` 985, `turn_queue.changed` 464, `turn.started` 328. The first one is emitted by the worktree watcher (`ProjectWorktreeWatch.ts:29`) and is the single top type: check that it debounces.
- AGENTS.md requires "transactional bus path so subscribers cannot observe rolled-back state". So do NOT move the `events` table to another database file: that breaks the outbox atomicity. Batch inside the same database instead (change 3 below).

## 5. Biggest tables, indexes, expensive queries

Table sizes (from `dbstat`, copy of the DB):

| object | size | rows | note |
|---|---|---|---|
| session_messages | 92.5 MB | 38,793 | avg 2.2 KB JSON, max 114 KB |
| session_tool_calls | 72.5 MB | 9,687 | avg 7.0 KB, max 48 KB |
| session_message_context | 20.2 MB | 6,551 | |
| session_applied_events (+ 2 indexes) | 6.2 + 4.8 + 4.4 MB | 90,999 | 15.4 MB, 2 statements per event |
| session_usage_items | 2.6 MB | 22,743 | |
| events | 1.5 MB | 5,528 | tiny |
| everything else | under 3 MB each | | |

So the database is 70% transcript bodies. It is not large for SQLite. The size itself is not the problem.

Query checks (timed on the copy, 64 MB cache, warm):
- Raw SQL: all messages of the biggest session (7,021 rows, 11.2 MB) 56 ms; its tool calls 20 ms; event head 0.3 ms; event page 0.6 ms; session list 0.5 ms.
- Same load through the repo (`messages.ofTurns`, MikroORM): **488 to 648 ms** for messages and **174 to 241 ms** for tool calls. 10x raw. It is synchronous main-thread CPU.
- Per-statement ORM cost: 1.8 ms per `count` read, 2.5 ms per begin+count+commit.
- Index check: all probed lookups use an index (`session_messages(id)`, `applied_events(turn_id)`, `tool_calls(tool_use_id)`, `message_context(session_id)`, `usage_items(turn_id)`). The `HOT_INDEXES` list (`orm/mikro/Indexes.ts`) already covers sessions, turns and events.
  I found NO missing index that explains the latency. (I did not trace every query; the hot request paths I read are index-backed.)
- Redundant indexes (extra write cost on every insert, wasted space): `session_applied_events_turn_id_index` (4.4 MB; PK is (turn_id, seq)), `session_messages_turn_id_index` (1.9 MB; covered by `uq_session_messages_sequence`),
  `session_tool_calls_turn_id_index` (0.5 MB; covered by PK and `(turn_id, repair_of)`), `session_requests_session_id_index` and `session_jobs_session_id_index` (covered by composite indexes). About 7 MB and 5 fewer b-tree updates per event.
- `PRAGMA optimize` is never run while the app is up (only at close), so planner stats can go stale.

## 6. Session and message loading

Whole-session loads exist in `sessions/src/services`: `SessionContext.ts:203` (context.measure), `SessionInspect.ts:248`, `SessionReads.ts:116` (transcript), `SessionExport.ts:175`, `SessionOperationRuns.ts:220,280`, `SessionCheckpoints.ts:190`.
`ofTurns` hydrates every row through MikroORM, then JSON-decodes each message. The biggest sessions hold 11.2 MB (3 turns), 10.6 MB (10 turns), 3.7 MB, 3.4 MB, 3.2 MB.
Slow request evidence: `sessions.context.measure` p90 12.8 s, `sessions.transcript` p90 15 s, `turns.queue.list` p90 12.8 s, `sessions.inspect` 296 slow calls. Part of that is lease queue, part is main-thread CPU (about 0.5 s per big load).
`context.measure` already tries a cheap path (last recorded request) before the full load, which is the right shape; apply the same idea to `inspect` and `transcript` (page by turn, by `sequence` range, with a byte budget).

## 7. WAL growth

WAL is 55.7 MB (13,513 frames) with `wal_autocheckpoint` of 1,000 pages. A passive autocheckpoint cannot pass the oldest frame an open reader still needs, and the WAL file only restarts when a checkpoint completes while no reader is open.
This app opens short read snapshots all the time (961 slow read units, bus polls every second, many SSE subscribers), so the WAL stays large. `journal_size_limit` (64 MB) only caps the file after a reset.
Cost: a larger WAL makes each read look up pages in a bigger wal-index, and a final checkpoint at close stalls. It is secondary, not the main cause (a checkpoint on my copy of the 13,513-frame WAL: 1,349 frames reported, instant).
I could not read the live checkpoint state (the live file must not be opened).

## 8. Ranked changes

Gain: expected drop in lease wait / request latency. Effort: S under 1 day, M a few days, L over a week.

| # | Change | Expected gain | Risk | Effort |
|---|---|---|---|---|
| 1 | Profile the event loop on a busy run (Bun CPU profile or `--cpu-prof`; per-label timers around ORM mapping, JSON, git spawn) before and after each change below. Put `ms of loop blocked in libsql` in `loop_lag` records. | Tells which of A/B dominates loop lag. Needed to size #6. | None | S |
| 2 | Move read-only requests to `withReadEnv`: `listPlan` of workspaces.list, branches.list, turn_changes.list, usage.accounts, models.list, projects.get/list/repos, sessions.get/inspect/attention/transcript/context.measure/settings.get, turns.queue.list/list, approvals.waiting, workspace.folders.list, skills.list. Make the reader lease a small pool (N readers, or no lease because snapshots do not conflict). | The 3,989 `host.withEnv` waits are 61% of all waits. Most are reads. Expect write-lease waits to drop 50 to 70%, and UI p50 from 1.1 s to under 100 ms for these ops. | Low. A reader sees only committed data: a write in one request then a read in the next is fine. A unit that mixes read and write must stay on the writer. Read units must stay short (they pin the WAL). | M (many call sites, mostly mechanical; a guard test can list read-only ops) |
| 3 | Group commit for the journal and for bus appends: queue the events of a turn, flush every 25 to 50 ms or at N events, and at once on `turn.ended`, ask, approval, error. One transaction, one lease acquisition, one WAL commit for the batch. Bus publish without a unit: in-memory queue flushed by one writer task. | Lease acquisitions per turn: about 230 to about 10. Per-event SQL cost 0.31 ms to 0.08 ms (measured). Removes most of the `turn.execute` and `bus (event log)` waits (2,200 of 6,569). | Medium. A crash can lose up to the flush window of events. The journal already tracks `applied(turnId, seq)` so a replay is idempotent; confirm that every event after the flush window can be re-sent. Ask/approval and `final_answer` must flush at once. | M |
| 4 | Shrink the per-event statement count (about 10 to about 3): replace the `applied` select + `mark` insert with one `last_applied_seq` column on the turn (events of a turn arrive in order). Drop `session_applied_events` (15 MB, 91k rows) and the redundant indexes (7 MB). Cache `messages.count` and the first-edge check in memory per journal. | Fewer awaits per event, so hold time falls 3x under any loop latency; less write amplification. | Medium. Needs the ordering guarantee and a migration (the schema is versioned in `SchemaVersion.ts`). | M |
| 5 | Fix `host.facts`: store all runs in ONE unit with ONE commit (or 3 units, not 28 to 36 statements). Cap one lease hold at about 1 s. | Removes the worst holder: 2,555 s of waiting, 16 of 37 timeouts. | Low | S |
| 6 | DB worker thread (section 9). Run libSQL in a `Bun.Worker`; the main thread talks async. Real parallelism for readers; SQL stops blocking the loop; `busy_timeout` can be real. | Removes the main-thread SQL and (if the ORM runs in the worker, or hot reads use raw SQL) the mapping cost. Largest structural gain on loop lag. | High. The compiled app and `Worker` need care (`bundle-safety` skill: `new Worker`, `import.meta.url`). Every statement becomes a message (about 0.05 to 0.1 ms). The unit-of-work contract (`afterCommit`, identity map) must stay on one side. | L |
| 7 | Hot reads in raw SQL, paged: `messages.ofTurns`, `toolCalls.ofTurn(s)`, `transcript`, `inspect`. Page by turn or by `sequence`. Skip ORM hydration (10x). | 0.5 s to about 0.06 s per big session load, and the same CPU off the loop. | Low to medium (a thin row mapper; the `plain()` shape must stay) | M |
| 8 | Pragmas and upkeep: `mmap_size = 268435456` on the reader (and writer), run `PRAGMA optimize` at start and every few hours, `PRAGMA wal_checkpoint(PASSIVE)` after a burst and `TRUNCATE` when idle and no reader, set `journal_size_limit` on the reader too. Keep `synchronous=NORMAL`, `cache_size=-64000`, `temp_store=MEMORY`, `page_size=4096`, `busy_timeout=0` (until #6). | Small (reads of large blobs, smaller WAL, fresher plans). | Low. mmap on Windows can block file truncate; test the data-dir move/delete tools. | S |
| 9 | Find and fix the 1.2 s `sql_busy` holder (3.4). | Removes 86 stalls of about 1.2 s plus the retry loop CPU. | Low | S |
| 10 | Cut request volume: `projects.workspaces.list` was called 1,321 times (378 in the last 3 h) and drives git (git_call p50 2.1 s; git_queue wait p50 1.7 s). Cache the plan for a few seconds, debounce `project.worktrees_changed` (1,507 events), and de-duplicate UI polls. | Fewer lease takers, fewer git spawns (a CPU and loop cost on Windows). | Low | S to M |
| 11 | Raise lease observability: record the statement text count and the time spent in SQL versus waiting per unit (`sqlMs` and `awaitMs`), and the unlabelled units (18 slow ones). | Makes #1 and #3 measurable. | None | S |

Status of change #4: built 2026-12-24 (step b5): see the [b5 and b6 section of the baseline report](../reports/2026-12-23-host-scale-baseline.md#b5-and-b6-before-and-after). The in-memory cache of `messages.count` and the first-edge check is not part of it.
Status of change #7: built 2026-12-24 (step b6): see the [same section](../reports/2026-12-23-host-scale-baseline.md#b5-and-b6-before-and-after). The paging by turn or sequence is not built; the reads run in raw SQL in chunks of 500 turn ids.

Order I would do: 1+11, 5, 2, 3, 4, 7, 8, 9, 10, then 6 if loop lag is still high.
Changes 2, 3, 5 together should cut write-lease waiting by a large factor (most waiters disappear) without a new thread.

## 9. Proposed connection architecture

Target: one writer, N readers, SQL off the main thread, short transactions.

```
UI / HTTP / SSE          agent turns            bus publishers
      |                       |                      |
 read requests          journal events         events w/o unit
      |                       |                      |
      v                       v                      v
 reader pool (N=2-4)    write queue  (group commit: 25-50 ms or 100 events;
 deferred snapshots      one lease per batch)        flush at once on turn end/ask/approval)
      |                       |
      +--------- DB worker thread(s) -----------+
                 writer conn (BEGIN IMMEDIATE, sync=NORMAL, wal)
                 reader conns (query_only, mmap 256 MB, cache 64 MB)
                 maintenance: optimize, checkpoint, trim (off-peak)
```

Rules:
- Writer: ONE connection, ONE queue, transactions are batches of work items, never held across model or tool I/O (already true) and never across more than one loop turn once the work runs in the worker.
- Readers: a small pool in WAL; each read is one short snapshot; no lease (readers do not block the writer in WAL). `withEnv` stays for write paths only; `withReadEnv` becomes the default for any request that writes nothing.
- Worker thread: step 1 is the cheap variant. Keep MikroORM on the main thread but swap the driver for a proxy that sends SQL to the worker (statement = message). SQL moves off the loop; hot reads use raw SQL (#7) so mapping is small. Step 2 (optional): run whole repository calls in the worker.
- Split databases: not recommended for `events`, because the bus must commit with the change that caused it (AGENTS.md). Transcript bodies (`session_messages`, `session_tool_calls`, `session_message_context`: 185 MB, 75%) could go to a second file with its own writer, but the journal writes them together with `session_turns` and `events` today. A split needs a crash-consistency design (an outbox of seq numbers). Do it only if #2, #3, #6 are not enough. Traces are already files (`traces/`).
- Migration safe path: #2 and #3 first (no thread, no schema change), then #4 (schema change), then #6 behind a feature flag with the current driver as fallback.

## 10. Caveats

- All numbers come from this one machine, a debug build (`src-tauri/target/debug`), a 6-day log, and 7-8 concurrent sessions. The 120 s outliers are sleep and are excluded where noted.
- ORM and loop numbers were measured on a copy with no concurrent load; they are lower bounds for the live loop.
- I did not profile the live process. I read the source of the units that take the lease (Host.ts, Unit.ts, StoredBus.ts, SessionJournal.ts, SessionFactsJob.ts, SessionTurns.ts) but not every one of the 252 `withEnv` call sites. The split of reads and writes among them needs a pass (a guard that tags a call as read-only would do it).
- The `session_applied_events` replacement (#4) needs a check that `seq` per turn is strictly in order, including after a resume.
- Working copies and scripts are in a temp folder (`dbq`); the live `agent.db` was only copied, never opened.
