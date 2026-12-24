# Host scale baseline: first stress run, calibrated budgets and ranking of the plan

Status: Built (step x10, measured 2026-12-24). Three baseline ramps and two 30 minute soaks on one machine, before any host fix beyond m0. The cause of the loop lag at 13 sessions is open (no labelled blocking call): see "Top causes". The raw data is in [data/2026-12-23-host-scale-baseline/](data/2026-12-23-host-scale-baseline/) (`SUMMARY.md`, `commands.md`, `ladders.md`, `steps.csv`, `evidence-base3.md`, `calibration.json`, `runs/`). Every number below comes from that folder.

Plan: [host scale and stress plan](../2026-12-23-host-scale-and-stress-plan.md). Design: [stress test design](../investigations/2026-12-23-stress-test-design.md). How to run: [docs/STRESS.md](../../STRESS.md).

## Machine, code and method

- Machine: Intel Core Ultra 7 165H, 22 logical cores, 31 GB RAM, Windows 11 (10.0.26300), Bun 1.4.5. Host and driver share the machine: the host runs at below-normal priority, the driver (the personas) at normal priority.
- Code: `057f7593c` (base1), `bbd5ef8b8` (base2), `b07749683` (base3 and the soaks). The commits after `057f7593c` change only the harness (the ramp saves the full result and the host log lines of each step; the host RSS budget also reads the host `memory` lines). No host code changed.
- Setup of each run: isolated data folder under the OS temp folder, own port, mock model profile `stress-mock-wide`, seed 1, one run at a time (run lock), step duration 20 s of personas.

Commands (from `data/.../commands.md`):

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/x10-reports --name base1   (also base2, base3)
bun run stress:soak --hours 0.5 --seed 1 --report-dir <temp>/x10-reports --name soak1
bun run stress --sessions 8 --personas spammer=1,fanout=1,answerer=1,reader=1,tabber=1,churner=1 --duration 1800 --seed 1     (soak2, no gitter)
```

| run | duration | exit | steps |
|---|---|---|---|
| base1 | 2120.6 s | 1 (a breaking point was found: expected) | 44 |
| base2 | 2002.5 s | 1 | 41 |
| base3 | 2184.6 s | 1 | 46 |
| soak1 (R11, with `gitter`) | 1854.8 s | 1 | 1 |
| soak2 (same personas, no `gitter`) | 1854.1 s | 1 | 1 |

No step was stale in any run. Every step prints `STALE: the sidecar ... did not exit after its stdin closed`: the host does not stop by itself within the grace time, the harness kills only that pid tree; informational (about 10 s per step).

## Breaking points

A step passes when no FAIL budget breaks (a WARN passes). The search stops at the first failing step, bisects, and repeats the boundary step. Values are the three runs (1 / 2 / 3).

| Scenario | Ladder | Largest passing N | First failing N | First budget to break (value against limit) |
|---|---|---|---|---|
| R1 typists | 1, 2, 4, 8, 16, then 12, 14, 13 (15) | 12 / 14 / 12 | 13 / 15 / 13 | `loop_lag_max_ms` 1040 / 1459 / 1126 against 1000 |
| R2 fan-out leads | 1, 4, 16 | 4 / 4 / 4 | 16 / 16 / 16 | `loop_lag_max_ms` 2007 / 2354 / 2089 |
| R3 spammers | 1, 4, 16, then 7, 10, 5 (2, 3) | 5 / 3 / 8 | 7 / 4 / 10 | `loop_lag_max_ms` 1082 / 1166 / 1466 |
| R4 typists + spammer + churner | 1, 2, 4, 8, (16), 6, 7 (12, 14, 13) | 7 / 7 / 12 | 8 / 8 / 13 | `loop_lag_max_ms` 1031 / 1188 / 1515 |
| R5 pollers (+2 readers, 1000 file repo) | 4, 8, 16, 32, then 24, 20, 22 (12, 14, 15) | 20 / 15 / 22 | 22 / 16 / 24 | `lease_wait_timeouts` 8 / 1 / 1 against 0 |
| R7 transcripts | 1000, 2000, 5000, 10000 messages | 10000: no break | none | none |
| R10 git | 1000, 20000 files | 1000 | 20000 | `lease_wait_timeouts` 4 / 4 / 4 against 0 |

The break is a band, not a point (R1 12 to 14, R3 3 to 8, R4 7 to 12), because `loop_lag_max_ms` is one worst sample. R1 stopped at the first failing step: N=32, 64 and 128 were not tried because the host already fails at 13.

## Budgets per scenario

The calibrated limits are in `scripts/stress/budgets.json` (table in [docs/STRESS.md](../../STRESS.md#budgets)). Calibration: the pool of the 88 steps without a FAIL verdict in the three ramps; limit = p95 x 1.3 rounded up, a floor on read p95, `fail` rows keep the design limit, rows with no data or a spread of more than 3 between runs keep the design limit (`calibration.json`). Every calibrated row stays at level `warn`. The measured values below are from `steps.csv` (run base3: a passing step and a failing step of each scenario; "-" means no line of that kind in the step).

| Scenario, step | Verdict | loop_lag max ms (limit 1000, fail) | lease_wait max ms / timeouts (limit 19000 warn / 0 fail) | git_queue p99 ms (limit 4300) | slow_transaction p99 ms (limit 5000) | read p95 ms (limit 100) |
|---|---|---|---|---|---|---|
| R1 N=12 | WARN | 778 | - | - | - | - |
| R1 N=13 | FAIL | 1126 | - | 1225 | - | - |
| R2 N=4 | WARN | 250 | - | - | - | - |
| R2 N=16 | FAIL | 2089 | - | - | - | - |
| R3 N=8 | WARN | 928 | - | 1636 | - | - |
| R3 N=10 | FAIL | 1466 | - | - | - | - |
| R4 N=12 | WARN | 836 | - | - | - | - |
| R4 N=13 | FAIL | 1515 | - | 1599 | - | - |
| R5 N=22 | WARN | no loop_lag lines | 14870 / 0 | - | 1068 | 32.9 |
| R5 N=24 | FAIL | no loop_lag lines | 15001 / 2 | - | 1145 | 42.4 |
| R7 N=10000 | PASS | no lines | no lines | - | - | 38.9 |
| R10 N=1000 | WARN | no loop_lag lines | 4168 / 0 | - | 1841 | - |
| R10 N=20000 | FAIL | no loop_lag lines | 15001 / 4 | - | 577 | - |

Per scenario in short:

- R1: WARN rows from N=1 are `loop_lag_p99_ms` (the max and the p99 are the same line when there are few lines); `loop_lag_lines_per_min` from N=8; `git_queue_wait_p99_ms` at N=8 in two runs.
- R2: M=4 passes (lag 250 ms). M=16 gives 2007 to 2354 ms of lag with 14 requests in flight.
- R3, R4: same budget, wide bands. The lag lines carry `inFlight` equal to the spammer count in R3 (10 at N=10, 16 at N=16). R4 N=1 and N=2 show `sessions.delete` slow (10143 ms and 11712 ms, error rate 1.1 and 1.0 percent).
- R5: `lease_wait` on `host.withEnv` reaches 12 to 15 s from P=16. `projects.create` p50 6.2 s, max 15.5 s over the base3 `slow_request` lines (182 lines); `projects.workspaces.create` p50 6.1 s (44 lines). Reads stay fast: `read_p95_ms` 22 to 42 ms.
- R7: `sessions.transcript` p50 about 25 ms and p95 about 70 ms at 10000 messages in all three runs; the host logged no line of any kind.
- R10: 1000 files WARN only. 20000 files: `projects.workspaces.create` waits 15 s and fails with `lease_timeout` (3 of 3 calls), error rate 42.9 percent; the seeding of the repo (`git add`) took 83 to 89 s.

## Soak (30 minutes, 8 typists and one of each other persona)

| | soak1 (with `gitter`) | soak2 (no `gitter`) |
|---|---|---|
| turns finished / stale / unexpected errors | 17 by the personas, 8 stale, 133 unexpected | 217, 18 stale, 76 unexpected |
| loop_lag lines / p50 / max ms | 49 / 329 / 1064 | 1166 / 259 / 2391 |
| lease_wait lines / timeouts / max ms | 1965 / 521 / 15043 | 0 / 0 / - |
| lease_held lines / max ms | 178 / 17091 | 0 |
| slow_transaction lines | 194 (p99 16951 ms) | 861 (p50 303 ms) |
| git_queue lines / timed out / max wait ms | 34 / 5 / 30000 | 162 / 52 / 30000 |
| sql_busy, crash lines | 0, 0 | 0, 0 |

Heap slope: not calibrated. The harness fit gave -119.6 MB/h on soak1 (the first sample, 246 MB at startup, drives the fit; the heap is a sawtooth between 101 and 295 MB) and +136.6 MB/h on soak2 (RSS 716 to 820 MB). The two slopes disagree in sign, so `heap_slope_mb_per_hour` keeps its design limit of 20. The sampled host RSS of the ramps is a launcher stub (8.7 MB) on Windows; the soak numbers come from the host `memory` lines.

Counters of soak1 (host `memory` lines, minute 0 / 10 / 20 / 29): `feedChannels` 28 / 56 / 79 / 92 and `feedBufferedLines` 1804 / 5575 / 7327 / 8346 grow all the time and never fall back. `busSubscribers` 20 / 7 / 7 / 7, `traceOpenWriters` 13 / 0 / 1 / 1, `gitQueueDepth` 0.

## Top causes, by evidence

1. **One write lease, held while it waits for git (not for SQL).** R5, R10 and soak1. `lease_wait` with holder `host.withEnv`: 342 lines in base3, p50 5659 ms, p95 14998 ms, max 15012 ms, 18 timeouts. The one `lease_held` line (R10 N=20000, still_held) shows heldMs=5001 with sqlMs=10 and awaitMs=4991: the holder spent 99.8 percent of its time awaiting something that is not SQL. In soak1 the lease convoy wedged the whole host: 1965 `lease_wait` lines (521 timeouts), 178 `lease_held` lines (max 17091 ms), reads and turns waited on the same lease; the personas finished 17 turns. Effect: `projects.create` p50 6.2 s, `projects.workspaces.create` p50 6.1 s, then the 15 s lease timeout.
2. **Loop lag from 13 sessions with no labelled cause.** None of the 174 `loop_lag` lines of base3 has `syncRunning` or `syncRecent`, and 144 have `inFlight` 0 with `ops` empty: no known blocking call and no request was in flight. Candidates, not proven: garbage collection, unlabelled synchronous work, CPU starvation by the driver on the same machine (the host runs below normal priority). `loop_stall` lines: none in base3, 2 in base1 (R3 N=16), 2 in soak2. This needs a profile before a fix (see ranking).
3. **Git snapshot lane waits.** `git_queue` lane `snapshot`: p50 wait 1332 ms (R1), 2002 ms (R4), max 3138 ms in base3; soak2: 162 lines, 52 timed out, max wait 30000 ms; soak1: 34 lines, 5 timed out. The `git_queue_wait_p99_ms` WARN appears from R1 N=8.
4. **Unbounded feed state (leak candidate).** soak1: `feedChannels` 28 to 92 and `feedBufferedLines` 1804 to 8346 in 29 minutes, never released; soak2 RSS 716 to 820 MB and a +136.6 MB/h fit. The leak is not proven; the counters point at the turn feed.
5. **Constant lag and slow transactions without the `gitter`.** soak2: 1166 `loop_lag` lines (p50 259 ms, max 2391 ms), 861 `slow_transaction` lines (p50 303 ms), and 22 `slow_request` lines that are status 408 after 120 s (closed streams). base3 `slow_transaction`: 259 lines, all label `host.withEnv`, p50 586 ms, max 4217 ms, at most 8 statements: a few statements take long because the lease holder awaits, not because SQL is slow.

Not a cause here: `sql_busy` never appeared (0 lines in all runs), so the writers wait on the application lease, not on the SQLite file lock. Long transcripts (R7) never broke. No crash line in any run.

## What could not be run

| Item | Why |
|---|---|
| R9 faults | Not built (`available: false`): no persona option selects a fault mix |
| R12 UI | Not attempted: needs Edge and `playwright-core`; `ui_failure_screens` has no data |
| R6, R8 | Not asked in this run |
| R1 at N=32, 64, 128 | The search stops at the first failing step (N=16) and bisects down; the host fails at 13 |
| R11 at a share of the breaking point | `stress:soak` accepts only N=16; `--of-breaking-point 12` was refused and ran nothing |
| `lease_held_max_ms`, `sql_busy_retries_max` | No or one data line: design limit kept |
| `heap_slope_mb_per_hour` | Two soaks disagree in sign: not calibrated |
| `soak2` report file | It ran through `bun run stress` (no budgets, no report): `runs/soak2/result.json` only |
| Live desktop run (x8) | Not part of this run |

Limits of the data: one machine and one day; the driver and the host compete for the CPU, so driver contention is not separated from host cost; three runs only. The calibrated limits guard against a regression of this baseline; the design limits stay the targets.

## Ranked improvements: plan phases B to E

Each row names a plan step and says keep, raise, lower or defer, with the evidence.

| Rank | Plan step | Decision | Evidence |
|---|---|---|---|
| 1 | b2 (`host.facts` as one unit) and b3 (read-only methods to `withReadEnv`) | Raise: first | Cause 1: the lease is held across git waits (sqlMs=10, awaitMs=4991); reads and turns wait on it in soak1. b3 takes reads off the lease; b2 shortens the long holder |
| 2 | New step, proposed (call it b10): do not hold the lease across a git or other non-SQL await in `projects.create` and `projects.workspaces.create` (the holder label is `host.withEnv`) | Add | The break of R5 (P=16 to 24) and R10 (20000 files) is `lease_wait_timeouts` with holder `host.withEnv`; b2 and b3 do not remove a git await inside a write env |
| 3 | c3 (git admission scheduler), c2 (one shared watcher status), c4 (fewer `workspaces.list` calls) | Raise | Causes 1 and 3: `git_queue` snapshot waits 1.3 to 3.1 s, 52 timeouts of up to 30 s in soak2; R5 pollers drive the lease convoy |
| 4 | l2 (fix the retainers l1 names; cap each buffer) | Raise | Cause 4: `feedChannels` 28 to 92, `feedBufferedLines` 1804 to 8346 in 29 minutes. First target: the turn feed. Re-measure the heap slope after the fix (the budget is not calibrated) |
| 5 | s1 (cap sub-agents per tree, launch semaphore) | Keep | R2: 16 fan-out leads give 2007 to 2354 ms of lag with 14 in flight; 4 pass |
| 6 | s5 (navigation failure screen says "host is busy", retries) | Keep | Lease timeouts at 15 s and soak1 wedging (521 timeouts) are exactly what produces the 15 s lookup failure; cheap |
| 7 | s3 (bounded per-client stream buffer, coalesce) | Keep | Soak2 shows 22 closed-stream requests (408 after 120 s) and spammer lag lines with `inFlight` equal to the spammer count; no direct number for the buffer |
| 8 | c1 (idle write churn) | Keep, measure first | soak2: 1166 `loop_lag` lines without the `gitter`; the share of idle churn is not measured in this data. c1 built 2026-12-24; the number (write transactions per minute at idle, before and after) was NOT measured in step x11: no idle scenario, and the host log does not record every write transaction |
| 9 | b4 (group commit), b5 (`session_applied_events`), b7 (pragmas) | Lower | `slow_transaction` p50 586 ms with at most 8 statements and sqlMs=10 of 5001 ms held: SQL is not the cost. `lease_wait` holder `turn.execute`: 35 lines, p50 727 ms, max 762 ms (R3 only) |
| 10 | b6 (page hot transcript reads) | Defer | R7: `sessions.transcript` p95 about 70 ms at 10000 messages; no host log line |
| 11 | b8 (holder of the `sql_busy` stalls) | Defer | `sql_busy` 0 lines in every run |
| 12 | b9 (SQL in a worker thread) | Defer | Not a SQL cost (sqlMs=10); `sql_busy` 0. Revisit only if lag stays after rank 1 to 3 |
| 13 | s2 (idle provider processes) | Defer | Not measured: the mock model has no provider process |
| 14 | s6 (supervised restart) | Defer | No crash line in any run; the host wedges but stays alive (soak1) |
| 15 | c5 (marketplace async), c6 (code graph off the main thread) | Defer | Not exercised by any scenario |
| - | s4 (stall watchdog; built on m0), l1 (heap counters; built) | Keep | Both gave data here: `loop_stall` lines (2 in base1, 2 in soak2) and the feed counters |

Open before any `loop_lag_max_ms` fix: the cause of cause 2. Next measurement: run R1 N=13 with the driver at another priority (or on another machine) and take a host CPU profile. If the lag disappears, the 13 session limit is a measurement artefact of a shared machine and rank 1 to 4 stay the work; if it stays, add the profile finding as a new step ahead of rank 3.

After each fix, re-run its scenario (R5 and R10 for ranks 1 and 2, R1 and R2 for lag, R11 for rank 4) with the same seed and compare with the tables above.

## Appendix b3: queue delete latency with 8 sessions

Measured 2026-12-24 on the commit `8e2042a9f` (step b3: the `host.facts` store unit and the read-only methods are off the write lease). Same machine, mock model profile `stress-mock-wide`, seed 1, host at below-normal priority, isolated temp data folder and port, one run, run lock held.

The ramp CLI cannot restrict a scenario to one N, so the R4 persona table at N=8 was run as a single stress run (20 s of personas, 10 personas):

```
bun run stress --sessions 8 --personas typist=8,spammer=1,churner=1 --duration 20 --seed 1 --profile stress-mock-wide --ui 0
```

Exit 0: 16 turns completed, 0 stale, 0 unexpected errors.

| Op (R4, N=8) | Before: base1 / base2 / base3 (first N=8 step) | After (b3) |
|---|---|---|
| `turns.queue.withdraw` calls | 1 / 1 / 1 | 1 |
| `turns.queue.withdraw` p50 = p95 = max, ms | 22.7 / 30.3 / 38.0 | 84.8 |
| `turns.queue.withdraw` error rate | 0 / 0 / 0 | 0 |
| `sessions.delete` | no call in these steps | no call |
| `turns.queue.list` p50 / p95 ms | not read | 93.3 / 327.7 (30 calls) |
| `lease_wait` lines | 0 (no timeouts) | 0 |
| `lease_held` lines | not read | 0 |
| `loop_lag` max ms | 1031 / 1188 / 635 | 2124 (20 lines) |

What this does and does not show:

- Each run had one `withdraw` call, so p50, p95 and max are one sample. The 84.8 ms "after" is not slower or faster than the 22.7 to 38.0 ms "before" in any provable way: the sample is one call, and the run was a single 20 s step (the baseline steps came inside a ramp).
- No `sessions.delete` call happened at N=8 in either series, so the delete latency (baseline 10143 and 11712 ms at N=1 and N=2) is NOT measured here.
- There was no lease wait at all in the "after" run (`lease_wait` n=0), as in the baseline N=8 steps. The stuck delete of the plan needs a long `host.facts` store unit to be holding the lease; this short run did not reach that state, so the effect of the change on lease waits is NOT proven by this run. The proof of the change is the scoped tests of the subtasks.
- `loop_lag` max 2124 ms is a single run on a loaded machine and is above the baseline band; it was not analysed.
- `lease_held_max_ms` has no data in this report format (no `lease_held` lines).

## Appendix b4: group commit for the journal and the bus append

Step b4 groups the writes of one turn. Code: `packages/sessions/src/SessionJournal.ts` and `JournalBatch.ts` (journal), `packages/storage/src/StoredBus.ts` (bus), counter `leaseAcquisitions` (`CounterName.LeaseAcquisitions`, read from the host `memory` line). How it works: [AGENT_SESSIONS.md](../../AGENT_SESSIONS.md) and [HOST.md](../../HOST.md).

### Design

- The journal buffers committed-kind events and writes them in one unit (one lease, one commit). A batch is flushed 200 ms after its first event, at the 256th buffered event, and at once on an event that asks a person or records the answer (ask, tool approval, permission, suspend). `flush()` runs at turn end, stop and abandon, and before a read of the journal (`reading`), a `record`, a cost lookup or a heartbeat, so a reader sees every event committed so far.
- The bus appends a publish without a unit into a write-behind buffer: one unit per batch, flushed at 200 ms or 256 events, at once for the urgent types (turn ended, failed, cancelled, waiting, question, approval), on `flush()`, `close()` and before a committed read. A publish inside a caller's unit is unchanged (same transaction, wake after commit).

### Crash semantics

- A crash or kill loses at most the events of the open batch: 200 ms of events, never an answered ask or an approval (those flush before the caller goes on). The events already in a committed batch stay. After a restart the journal resumes by `session_applied_events`: an event already marked is skipped, so a replay writes no duplicate.
- A failed write rolls the whole batch back. The journal keeps the error and every later `commit`, `flush` or `reading` rethrows it (as before: the turn fails). The bus keeps the batch in memory and retries once by timer; the next publish or flush rethrows.
- A turn closed as abandoned discards its buffer.

### Counter test (before and after)

Test: `tests/host/LeaseGroupCommit.test.ts`. One scripted turn on real SQLite in a temp folder (no model, no network): 40 journal events and 6 bus publishes. It reads the lease acquisition counter before and after the turn. "Before" is the same body with batch size 1 and bus `flushMs` 0, which is one unit per event, the way the journal and the bus worked before b4.

```
bun test tests/host/LeaseGroupCommit.test.ts
```

| Lease acquisitions of the turn (40 events, 6 publishes) | Count seen |
|---|---|
| One unit per event (before b4) | 46 |
| Group commit (after b4) | 2 |

1 test passed, 0 failed. The test asserts at least 40 before and at most 12 after. A real turn has about 230 events, so the real before number is about 230 plus the publishes (investigation: [database speed](../investigations/2026-12-23-database-speed.md)); the real after number is measured in the stress ramp below.

### Stress ramp: `lease_wait` p99 before and after

Measured in step x11 (2026-12-24, code `2acf2d7d6`): see [the after report](2026-12-23-host-scale-after.md). The ramp steps of R1 to R4 had no `lease_wait` line in the baseline at most rungs, so there is no like-for-like ramp p99; the like-for-like number is the soak.

| Row | Before (base3, `lease_wait` holder `turn.execute`) | After (b4) |
|---|---|---|
| `lease_wait` p99 ms, soak1 (with `gitter`) | 15019 (521 of 1965 waits timed out) | 2377 (4750 waits, none timed out) |
| `lease_wait` p99 ms, R5 N=16 / R10 N=1000 (median of 3 runs) | 13275 / 4494 | 14226 / 4801 (not better) |
| `leaseAcquisitions` (host `memory` line, soak1) | not counted before b4 | 3011 at minute 0, 60449 at minute 29; per turn: not measured |

The gain of b4 is not separated from b2, b3 and the other steps: they were all merged before the run.

Command (same machine, profile `stress-mock-wide`, seed 1, below-normal priority, isolated temp data folder and port, one run at a time under the run lock `agent-harness-stress.lock` in the OS temp folder, see [docs/STRESS.md](../../STRESS.md#the-run-lock)):

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/b4-reports --name b4
```

## b5 and b6: before and after

Dated 2026-12-24. Steps b5 (applied-event column, schema version 2, four redundant indexes dropped) and b6 (raw SQL transcript reads) on branch `step/b5`. Caveat: every number below comes from a scratch fixture on a temporary database, not from the user's data. The live stress number is in [the after report](2026-12-23-host-scale-after.md).

### Applied-event bookkeeping

| Item | Before | After | Source |
|---|---|---|---|
| Table `session_applied_events` | 91,000 rows, 15 MB (database report) | dropped; fence is `session_turns.last_applied_seq` | `tests/db/AppliedSeqMigration.test.ts` |
| Statements per event for the fence | select (`applied`) plus insert (`mark`) and its 3 b-tree writes | select of one column plus one `update` of the turn row | code, `repositories/Events.ts` |
| Statements per event, counted | not measured (no counter was run) | not measured | no measurement in the commit messages |
| ms per 5,000 events | not measured | not measured | no timing was run in light mode |
| `SCHEMA_VERSION` | 1 | 2 | `SchemaVersion.ts` |

### Dropped indexes

| Dropped index | Size (database report) | Covering index | Proof |
|---|---|---|---|
| `session_applied_events_turn_id_index` | 4.4 MB | goes away with the table | `tests/db/AppliedSeqMigration.test.ts` (table absent) |
| `session_messages_turn_id_index` | 1.9 MB | `uq_session_messages_sequence` | same file, explain query plan |
| `session_tool_calls_turn_id_index` | 0.5 MB | primary key (`turn_id`, `call_id`) and (`turn_id`, `repair_of`) index | same file, explain query plan |
| `session_requests_session_id_index` | not measured (the report gives 7 MB for all five) | `ix_session_requests_queue` | same file, explain query plan |
| `session_jobs_session_id_index` | not measured (same) | `ix_session_jobs_session_id` | same file, explain query plan |

### Hot transcript reads: raw SQL against the ORM

Fixture: 7,000 messages of 1.5 KB in 3 turns, 1,000 tool calls, libSQL in memory, below-normal priority, 3 runs, ms. Parity test: `tests/db/RawReadParity.test.ts`.

| Read | ORM (before) | Raw (after) |
|---|---|---|
| `messages.ofTurns` | 189, 251, 347 | 64, 131, 120 |
| `toolCalls.ofTurns` | 33, 41, 40 | 7, 16, 17 |
| `toolCalls.ofTurn` | 6, 16, 16 | 3, 7, 6 |

The database report measured 7,021 real messages at 56 ms raw and 488 to 648 ms through the ORM, and tool calls at 20 ms raw and 174 to 241 ms through the ORM. The fixture above is smaller, so compare the ratio (about 2 to 5 times), not the absolute values. The stress number: R7 read p95 at 10000 messages is 39.7 ms (median of base1 to base3) before and 22.2 ms (after1 to after3) after, consistent with b6 but not isolated from the other steps (step x11). The ms per 5,000 events of b5 was not measured.

## b9: database worker thread, decision

Status: conditional step, NOT built. Decided on the after data of step x11 ([the after report](2026-12-23-host-scale-after.md)): the rule below fires on one budget, but the data does not point at SQL, so the build is left to the owner. The merge of "step/b9" into the integration branch carried a note, not code.

### Why there is no code

- The baseline shows that SQL is not the cost: the lease was held about 5001 ms with sqlMs=10, the break at 13 sessions has no labelled cause, and the log has no sql_busy gave_up line. See the sections "Top causes" and "Ranked improvements".
- The after data say the same: `sql_busy` is 0 lines in all three ramps and both soaks; `slow_transaction` p99 is a flat 221 to 270 ms in R1 to R4; the lease no longer wedges (soak1 521 timeouts to 0).
- b9 is size L. Building it without a measured need would add risk for no proven gain.

### Decision rule (as written before the run)

Run the ramp on the integration branch, in the background, with a log and a timeout, in an isolated temp data dir, on its own port, with the mock model, at below-normal priority, one run at a time under the run lock. Compare at 8 and 16 sessions, with the budgets in `scripts/stress/budgets.json`: loop_lag p99 (`loop_lag_p99_ms` 1300, warn), loop_lag max (`loop_lag_max_ms` 1000, fail), lease_wait max (`lease_wait_max_ms` 19000, warn) and lease_wait timeouts (0, fail).

- If the lag and lease budgets all pass: "b9 not needed".
- If one fails: build b9 as a follow-up step. SQL runs in a worker thread, with one writer and a pool of readers in WAL, behind a driver proxy. The ORM stays on the main thread. Events stay in the same database. The code is bundle-safe (see the bundle-safety skill). A setting turns it on, and it defaults ON only after the stress run proves it better.

The run was the full x11 ramp (R1 to R5, R7, R10, three times), not the narrower `--scenario R1,R4` command; R1 and R4 are in it. Values: R1, first step of that N in each of the three runs, median (range). The ramp reports one lag line per step in most steps, so p99 equals max; it is one column. Before = base1 to base3.

| Metric | Budget | 8 sessions (R1) | 16 sessions (R1) |
|---|---|---|---|
| loop_lag p99 ms | 1300 (warn) | before 837 (729 to 885), after 424 (408 to 598): pass | before 1614 (1473 to 1693): above 1300 in 3 of 3; after 1086 (889 to 1129): below 1300 in 3 of 3 (pass) |
| loop_lag max ms | 1000 (fail) | before 837, after 424: pass (3 of 3) | before 1614 (3 of 3 fail), after 1086: FAIL in 2 of 3 runs (1129 and 1086 ms; 889 ms passes) |
| lease_wait max ms | 19000 (warn) | no line in 2 of 3 runs; 832 in one | no line in 2 of 3 runs; 640 in one |
| lease_wait timeouts | 0 (fail) | 0 in all runs | 0 in all runs |

R4 (typists, a spammer and a churner) at 16 sessions: loop_lag max 1355 / 1097 / 1122 ms, FAIL in 3 of 3 runs (before: 1799, one run); at 8 sessions 985 / 592 / 961 ms, pass (before 1031 / 1188 / 635).

### Result

- Lease budgets: pass at 8 and 16 sessions. Lag budget: `loop_lag_max_ms` fails at 16 sessions in R1 (2 of 3 runs) and R4 (3 of 3), as in the baseline.
- By the rule as written, one budget fails, so b9 would be built as a follow-up. This report does NOT build it: nothing in the data ties the lag to SQL (no `sql_busy`, no labelled blocking call, `slow_transaction` flat), and the baseline already named the missing evidence: an A/B run with the driver at another priority and a host CPU profile. A worker thread for SQL would be built on a guess until that run exists.
- The rule stays as the owner's call: build b9 only after the A/B run shows host CPU in SQL, or accept the 13 to 16 session limit.
