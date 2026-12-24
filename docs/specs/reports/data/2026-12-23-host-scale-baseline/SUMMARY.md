# Host scale baseline: summary of the raw data

Status: evidence for the baseline report (step x10). Measured 2026-12-24 with the harness of step x6 to x9, before any host fix beyond m0. The final report is written from this folder. Read `commands.md` first (commands, machine, code, runs not made).

A step is one run of one rung of a ladder (20 s of personas).

## Headline

1. The host breaks at about 13 concurrent sessions (R1) on the first budget, `loop_lag_max_ms` (a lag line above 1000 ms). The break is a band, not a point: the three runs gave a largest passing N of 12, 14 and 12.
2. Workspace and project work breaks much earlier in a different way: with 16 to 24 pollers/creators (R5) and with one 20000 file repo (R10), `projects.create` and `projects.workspaces.create` wait 15 s for the database lease `host.withEnv` and time out (`lease_wait_timeouts` > 0). The holder of the lease is `host.withEnv` itself; the one `lease_held` line shows 5001 ms held with sqlMs=10 and awaitMs=4991: the lease is held while the holder waits for something that is not SQL (git work), not while it runs SQL.
3. In the 30 minute soak with a `gitter` persona (`soak1`) this lease convoy wedged the whole host for the entire run: 1965 `lease_wait` lines (521 timeouts), 178 `lease_held` lines (max 17091 ms), 133 unexpected persona errors, only 17 turns completed for the personas (59 `turn_finished` and 28 `turn_failed` lines in the host log). Reads and turns, not only workspace calls, waited on the same lease.
4. Without the `gitter` persona (`soak2`) the host stays alive for 30 minutes but has a constant loop lag (1166 `loop_lag` lines, p50 259 ms, max 2391 ms) with 861 `slow_transaction` lines (p50 303 ms), 52 `git_queue` timeouts (the snapshot lane waits up to 30 s) and a heap that grows (+136.6 MB/h by the harness fit, RSS 716 to 820 MB).
5. R7 (long transcripts, 1000 to 10000 messages) never broke: `sessions.transcript` p95 about 70 ms at 10000 messages, no host log line of any kind in the three runs.
6. `sql_busy` never appeared (0 lines in all runs): SQLite is not busy; the writers wait on the application lease, not on the file lock.
7. No crash line in any run. No step was stale.

## Break points

Each row is the result of the breaking-point search (the first failing step, then up to 3 bisections and 2 repeats of the boundary step). "Largest passing" is a step with no FAIL budget (a WARN passes). Values are from `runs/base1`, `base2`, `base3`.

| Scenario | Ladder tried | Largest passing N (run 1 / 2 / 3) | First failing N (1 / 2 / 3) | First budget to break (value against limit, run 1 / 2 / 3) |
|---|---|---|---|---|
| R1 typists | 1, 2, 4, 8, 16, then 12, 14, 13 (15) | 12 / 14 / 12 | 13 / 15 / 13 | `loop_lag_max_ms` 1040 / 1459 / 1126 against 1000 |
| R2 fan-out leads | 1, 4, 16 | 4 / 4 / 4 | 16 / 16 / 16 | `loop_lag_max_ms` 2007 / 2354 / 2089 |
| R3 spammers | 1, 4, 16, then 7, 10, 5 (2, 3) | 5 / 3 / 8 | 7 / 4 / 10 | `loop_lag_max_ms` 1082 / 1166 / 1466 |
| R4 typists with spammer and churner | 1, 2, 4, 8, (16), 6, 7 (12, 14, 13) | 7 / 7 / 12 | 8 / 8 / 13 | `loop_lag_max_ms` 1031 / 1188 / 1515 |
| R5 gitter pollers (with 2 readers) | 4, 8, 16, 32, then 24, 20, 22 (12, 14, 15) | 20 / 15 / 22 | 22 / 16 / 24 | `lease_wait_timeouts` 8 / 1 / 1 against 0 |
| R7 transcripts | 1000, 2000, 5000, 10000 messages | 10000 (no break) | none | none |
| R10 git | 1000, 20000 files | 1000 | 20000 | `lease_wait_timeouts` 4 / 4 / 4 |

R3 and R4 are wide bands (3 to 10 spammers, 7 to 13 typists): their boundary is noisy, and `loop_lag_max_ms` is a single worst sample. The run to run spread of the breaking point is a reason to keep the budgets at `warn` level except for the design `fail` rows (see Calibration in `docs/STRESS.md`). R1 stopped at the first break; N=32, 64 and 128 were not tried, because the search stops after the first failing step.

## Ladders and verdicts per scenario (condensed)

Order is the order of the runs of a step. Full tables: `ladders.md`; one row per step with the main numbers: `steps.csv`.

### R1

- base1 (10 runs of a step): N=1 WARN, N=2 WARN, N=4 PASS, N=8 WARN, N=16 FAIL, N=12 WARN, N=14 FAIL, N=13 FAIL, N=13 WARN, N=13 FAIL
  - verdict: largest passing N=12, first failing N=13 (flaky band N=12..13); first budget to break: loop_lag_max_ms (1040 against 1000); search stopped by breaking_point
- base2 (10 runs of a step): N=1 WARN, N=2 WARN, N=4 PASS, N=8 WARN, N=16 FAIL, N=12 WARN, N=14 WARN, N=15 FAIL, N=15 FAIL, N=15 FAIL
  - verdict: largest passing N=14, first failing N=15; first budget to break: loop_lag_max_ms (1459 against 1000); search stopped by breaking_point
- base3 (10 runs of a step): N=1 WARN, N=2 WARN, N=4 WARN, N=8 WARN, N=16 FAIL, N=12 WARN, N=14 FAIL, N=13 FAIL, N=13 FAIL, N=13 FAIL
  - verdict: largest passing N=12, first failing N=13; first budget to break: loop_lag_max_ms (1126 against 1000); search stopped by breaking_point

### R2

- base1 (3 runs of a step): N=1 PASS, N=4 PASS, N=16 FAIL
  - verdict: largest passing N=4, first failing N=16; first budget to break: loop_lag_max_ms (2007 against 1000); search stopped by breaking_point
- base2 (3 runs of a step): N=1 PASS, N=4 WARN, N=16 FAIL
  - verdict: largest passing N=4, first failing N=16; first budget to break: loop_lag_max_ms (2354 against 1000); search stopped by breaking_point
- base3 (3 runs of a step): N=1 PASS, N=4 WARN, N=16 FAIL
  - verdict: largest passing N=4, first failing N=16; first budget to break: loop_lag_max_ms (2089 against 1000); search stopped by breaking_point

### R3

- base1 (8 runs of a step): N=1 PASS, N=4 WARN, N=16 FAIL, N=10 FAIL, N=7 FAIL, N=5 WARN, N=7 WARN, N=7 WARN
  - verdict: largest passing N=5, first failing N=7 (flaky band N=5..7); first budget to break: loop_lag_max_ms (1082 against 1000); search stopped by breaking_point
- base2 (6 runs of a step): N=1 PASS, N=4 FAIL, N=2 WARN, N=3 WARN, N=4 WARN, N=4 WARN
  - verdict: largest passing N=3, first failing N=4 (flaky band N=3..4); first budget to break: loop_lag_max_ms (1166 against 1000); search stopped by breaking_point
- base3 (8 runs of a step): N=1 PASS, N=4 WARN, N=16 FAIL, N=10 FAIL, N=7 WARN, N=8 WARN, N=10 FAIL, N=10 FAIL
  - verdict: largest passing N=8, first failing N=10; first budget to break: loop_lag_max_ms (1466 against 1000); search stopped by breaking_point

### R4

- base1 (8 runs of a step): N=1 WARN, N=2 WARN, N=4 WARN, N=8 FAIL, N=6 WARN, N=7 WARN, N=8 WARN, N=8 WARN
  - verdict: largest passing N=7, first failing N=8 (flaky band N=7..8); first budget to break: loop_lag_max_ms (1031 against 1000); search stopped by breaking_point
- base2 (8 runs of a step): N=1 WARN, N=2 WARN, N=4 WARN, N=8 FAIL, N=6 WARN, N=7 WARN, N=8 WARN, N=8 WARN
  - verdict: largest passing N=7, first failing N=8 (flaky band N=7..8); first budget to break: loop_lag_max_ms (1188 against 1000); search stopped by breaking_point
- base3 (10 runs of a step): N=1 WARN, N=2 WARN, N=4 WARN, N=8 WARN, N=16 FAIL, N=12 WARN, N=14 FAIL, N=13 FAIL, N=13 FAIL, N=13 FAIL
  - verdict: largest passing N=12, first failing N=13; first budget to break: loop_lag_max_ms (1515 against 1000); search stopped by breaking_point

### R5

- base1 (9 runs of a step): N=4 WARN, N=8 WARN, N=16 WARN, N=32 FAIL, N=24 FAIL, N=20 WARN, N=22 FAIL, N=22 FAIL, N=22 WARN
  - verdict: largest passing N=20, first failing N=22 (flaky band N=20..22); first budget to break: lease_wait_timeouts (8 against 0); search stopped by breaking_point
- base2 (8 runs of a step): N=4 WARN, N=8 WARN, N=16 FAIL, N=12 WARN, N=14 WARN, N=15 WARN, N=16 WARN, N=16 WARN
  - verdict: largest passing N=15, first failing N=16 (flaky band N=15..16); first budget to break: lease_wait_timeouts (1 against 0); search stopped by breaking_point
- base3 (9 runs of a step): N=4 WARN, N=8 WARN, N=16 WARN, N=32 FAIL, N=24 FAIL, N=20 WARN, N=22 WARN, N=24 FAIL, N=24 FAIL
  - verdict: largest passing N=22, first failing N=24; first budget to break: lease_wait_timeouts (1 against 0); search stopped by breaking_point

### R7

- base1 (4 runs of a step): N=1000 PASS, N=2000 PASS, N=5000 PASS, N=10000 PASS
  - verdict: no break up to the end of the ladder; first budget to break: none; search stopped by ladder_end
- base2 (4 runs of a step): N=1000 PASS, N=2000 PASS, N=5000 PASS, N=10000 PASS
  - verdict: no break up to the end of the ladder; first budget to break: none; search stopped by ladder_end
- base3 (4 runs of a step): N=1000 PASS, N=2000 PASS, N=5000 PASS, N=10000 PASS
  - verdict: no break up to the end of the ladder; first budget to break: none; search stopped by ladder_end

### R10

- base1 (2 runs of a step): N=1000 WARN, N=20000 FAIL
  - verdict: largest passing N=1000, first failing N=20000; first budget to break: lease_wait_timeouts (4 against 0); search stopped by breaking_point
- base2 (2 runs of a step): N=1000 WARN, N=20000 FAIL
  - verdict: largest passing N=1000, first failing N=20000; first budget to break: lease_wait_timeouts (4 against 0); search stopped by breaking_point
- base3 (2 runs of a step): N=1000 WARN, N=20000 FAIL
  - verdict: largest passing N=1000, first failing N=20000; first budget to break: lease_wait_timeouts (4 against 0); search stopped by breaking_point

## Evidence

The grouped lines below are from `runs/base3` (the host log lines of the 86 step files). `base1` and `base2` have the digest only (counts and percentiles in each `steps/*.json`, see `steps.csv`). `soak1` has the lines of the soak in `runs/soak1/steps/R11-N16-0.host.jsonl`.

#### loop_lag (base3, host log lines)

174 lines in total; 0 carry syncRunning or syncRecent; 144 have inFlight = 0.

| step | lines | max driftMs | p50 driftMs | lines with syncRunning/syncRecent | max inFlight |
| --- | --- | --- | --- | --- | --- |
| R1 N=1 (#0) | 1 | 235 | 235 | 0 | 0 |
| R1 N=2 (#1) | 1 | 261 | 261 | 0 | 0 |
| R1 N=4 (#2) | 1 | 218 | 218 | 0 | 0 |
| R1 N=8 (#3) | 4 | 885 | 276.5 | 0 | 0 |
| R1 N=16 (#4) | 8 | 1693 | 290.5 | 0 | 0 |
| R1 N=12 (#5) | 9 | 778 | 230 | 0 | 0 |
| R1 N=14 (#6) | 3 | 1413 | 510 | 0 | 0 |
| R1 N=13 (#7) | 7 | 1126 | 283 | 0 | 0 |
| R1 N=13 (#8) | 7 | 1262 | 283 | 0 | 0 |
| R1 N=13 (#9) | 3 | 1206 | 579 | 0 | 0 |
| R2 N=4 (#1) | 1 | 250 | 250 | 0 | 0 |
| R2 N=16 (#2) | 7 | 2089 | 263 | 0 | 14 |
| R3 N=4 (#1) | 2 | 434 | 317.5 | 0 | 0 |
| R3 N=16 (#2) | 17 | 2119 | 438 | 0 | 16 |
| R3 N=10 (#3) | 11 | 1466 | 407 | 0 | 10 |
| R3 N=7 (#4) | 9 | 957 | 306 | 0 | 7 |
| R3 N=8 (#5) | 7 | 928 | 348 | 0 | 1 |
| R3 N=10 (#6) | 10 | 1377 | 402.5 | 0 | 10 |
| R3 N=10 (#7) | 11 | 1491 | 399 | 0 | 10 |
| R4 N=1 (#0) | 1 | 450 | 450 | 0 | 0 |
| R4 N=2 (#1) | 3 | 494 | 326 | 0 | 1 |
| R4 N=4 (#2) | 1 | 295 | 295 | 0 | 0 |
| R4 N=8 (#3) | 6 | 635 | 322 | 0 | 1 |
| R4 N=16 (#4) | 6 | 1799 | 254.5 | 0 | 1 |
| R4 N=12 (#5) | 7 | 836 | 345 | 0 | 1 |
| R4 N=14 (#6) | 7 | 1418 | 231 | 0 | 1 |
| R4 N=13 (#7) | 8 | 1515 | 275.5 | 0 | 1 |
| R4 N=13 (#8) | 10 | 1466 | 325 | 0 | 1 |
| R4 N=13 (#9) | 6 | 1050 | 450 | 0 | 1 |

Top 5 lines by drift:

- R3 N=16: driftMs=2119 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R2 N=16: driftMs=2089 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R4 N=16: driftMs=1799 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R1 N=16: driftMs=1693 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R4 N=13: driftMs=1515 inFlight=0 ops=[] syncRunning=null syncRecent=null

#### lease_wait grouped by holder (base3)

| holder | waiter label (most common) | lines | p50 waitedMs | p95 waitedMs | max waitedMs | max holderHeldMs | outcomes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| host.withEnv | host.withEnv | 342 | 5659.5 | 14998.5 | 15012 | 15077 | {"granted":324,"timeout":18} |
| turn.execute | host.withEnv | 35 | 727 | 758.6 | 762 | 849 | {"granted":35} |
| bus (event log) | turn.execute | 1 | 536 | 536 | 536 | 536 | {"granted":1} |

lease_wait per scenario:

| scenario | lines | max waitedMs | p95 waitedMs |
| --- | --- | --- | --- |
| R3 | 37 | 762 | 758.4 |
| R5 | 293 | 15012 | 14943.4 |
| R10 | 48 | 15001 | 15000.6 |

#### lease_held (sqlMs vs awaitMs: where the holder spent its time)

- R10 N=20000: label=host.withEnv phase=still_held heldMs=5001 sqlMs=10 awaitMs=4991 waiters=4

#### slow_request by op (base3)

| op | lines | p50 ms | max ms | sqlMs max | awaitMs max |
| --- | --- | --- | --- | --- | --- |
| projects.create | 182 | 6159.5 | 15553 | - | - |
| projects.workspaces.create | 44 | 6067 | 15015 | - | - |
| turns.queue.list | 16 | 746.5 | 767 | - | - |
| sessions.delete | 3 | 10143 | 11712 | - | - |

#### slow_transaction by label (base3)

| label | lines | p50 ms | max ms | max statements |
| --- | --- | --- | --- | --- |
| host.withEnv | 259 | 586 | 4217 | 8 |

#### git_queue (base3)

| step scenario | lane | lines | p50 waitMs | max waitMs | max queued | timedOut |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | snapshot | 11 | 1332 | 2771 | 1 | 0 |
| R3 | snapshot | 3 | 1601 | 1636 | 0 | 0 |
| R4 | snapshot | 11 | 2002 | 3138 | 2 | 0 |

#### sql_busy (base3)

0 lines in all steps (SQLite never reported a busy retry).


#### What the loop_lag lines say about the cause

None of the 174 `loop_lag` lines of `base3` has `syncRunning` or `syncRecent`: no labelled synchronous call was running when the loop was late, and 144 of the 174 lines have `inFlight = 0` and `ops = []` (no request was in flight). So the lag at 13 or more sessions is not explained by a known blocking call or a request; candidates are garbage collection, unlabelled synchronous work, and CPU starvation (the host runs at below-normal priority on the same 22 core machine as the 16 or more persona tasks of the driver, at normal priority). `loop_stall` lines: none in `base3`; 2 in `base1` (R3 N=16) and 2 in `soak2`. The next step (an A/B with the driver in another process priority or a host-side CPU profile) should settle it before a fix is written for `loop_lag_max_ms`.

#### Heap, RSS and counters (soak)

The sampled host RSS of the harness (`host rss mb` in the logs) is wrong on Windows: it reads a launcher stub (8.7 MB, constant). The numbers below come from the host `memory` lines (every 30 s, 59 samples per soak).

| soak | persona table | RSS first / last / max MB | heapUsed first / last / max MB | harness heap slope MB/h | notes |
|---|---|---|---|---|---|
| soak1 (R11, with gitter, wedged) | 8 typists and one of each other | 441 / 420 / 461 | 246 / 107 / 295 | -119.6 | the first sample (startup, 246 MB) drives the negative fit; the heap shows a sawtooth between 101 and 295 MB |
| soak2 (no gitter) | same, without gitter | - / 716 / 820 | - / 249 / 286 | +136.6 | digest only (`runs/soak2/result.json`); RSS grows to 820 MB |

The two slopes disagree in sign (-120 and +137 MB/h): the fit is not a stable estimate with 59 samples of a sawtooth heap. Treat the heap slope budget as not calibrated. Counters of `soak1` (host `memory` lines, minute 0 / 10 / 20 / 29): `feedChannels` 28 / 56 / 79 / 92 and `feedBufferedLines` 1804 / 5575 / 7327 / 8346 grow all the time and never fall back; `busSubscribers` 20 / 7 / 7 / 7, `traceOpenWriters` 13 / 0 / 1 / 1, `gitQueueDepth` 0, `extraMemorySize` 158 / 40 / 60 / 37 MB. The growing feed counters are the first leak candidate for the memory step of the plan.

| minute | RSS MB | heapUsed MB | objectCount | feedChannels | feedBufferedLines | busSubscribers |
|---|---|---|---|---|---|---|
| 0 | 441 | 246 | 1494242 | 28 | 1804 | 20 |
| 5 | 424 | 123 | 1034381 | 50 | 5199 | 7 |
| 10 | 412 | 105 | 1017433 | 56 | 5575 | 7 |
| 15 | 416 | 114 | 1087475 | 66 | 6278 | 5 |
| 20 | 424 | 133 | 1118385 | 79 | 7327 | 7 |
| 25 | 458 | 188 | 1300629 | 88 | 8220 | 7 |
| 29 | 420 | 107 | 1135347 | 92 | 8346 | 7 |

#### Soak digests

| | soak1 (with gitter) | soak2 (no gitter) |
|---|---|---|
| turns finished / stale / unexpected errors | 17 completed by the personas, 8 stale, 133 unexpected | 217 completed, 18 stale, 76 unexpected |
| loop_lag lines / p50 / max ms | 49 / 329 / 1064 | 1166 / 259 / 2391 |
| lease_wait lines / timeouts / max ms | 1965 / 521 / 15043 | 0 / 0 / - |
| lease_held lines / max ms | 178 / 17091 | 0 |
| slow_transaction lines / p50 ms | 194 / - (p99 16951) | 861 / 303 (max 493) |
| git_queue lines / timed out / max wait ms | 34 / 5 / 30000 | 162 / 52 / 30000 |
| slow_request lines | 470 | 22 (all status 408 after 120 s: closed streams) |
| error codes (soak2) | - | queue_full 50, turn_running 34, session_not_found 23, stale 18, too_many_subscriptions 1 |
| sql_busy lines | 0 | 0 |
| crash lines | 0 | 0 |

The unexpected errors of `soak2` are persona failures (a queue at its limit of 20 messages, turns that did not end in 60 s); they say the personas outrun a slow host, not that a persona is wrong. `soak2` has no report file because it ran through `bun run stress`, not `stress:soak`.

## Per scenario, in short

- **R1 (sessions).** Pass up to 12 to 14 sessions; the budget that breaks is `loop_lag_max_ms`. WARN rows from N=1: `loop_lag_p99_ms` (the max and the p99 are the same line when there are few lines); `loop_lag_lines_per_min` from N=8; `git_queue_wait_p99_ms` at N=8 in run 1. The `git_queue` lines are the `snapshot` lane (wait 1.3 to 3.1 s, queue depth at most 2).
- **R2 (fan-out).** M=16 leads give a 2.0 to 2.4 s lag with 14 requests in flight; M=4 passes.
- **R3, R4 (spam, delete).** Same budget (`loop_lag_max_ms`), wide bands, with the lag lines carrying `inFlight` equal to the spammer count. The queue and delete paths show no error code.
- **R5 (poll storm).** `lease_wait` on `host.withEnv` reaches 15 s at 16 or more pollers; 293 lease_wait lines in `base3` for R5, (with R10: 342 lines on holder `host.withEnv`). `projects.create` p50 7.0 s and p95 12.7 s at P=24. 18 timeouts (outcome `timeout`) in the `base3` steps. `slow_transaction` is 259 lines, all label `host.withEnv` (p50 586 ms, max 4217 ms, at most 8 statements).
- **R7 (transcripts).** `sessions.transcript` p50 about 25 ms and p95 about 70 ms at 10000 messages in all three runs; the host logged nothing (0 lines).
- **R10 (git).** 1000 files: WARN only. 20000 files: `projects.workspaces.create` waits 15 s and fails with `lease_timeout` (3 of 3 calls), `projects.create` p50 1.3 s.

## Calibration

See `calibration.json` (per budget: values pooled from the passing steps, p95, p95 times 1.3, the limit chosen and why) and the Calibration paragraph in `docs/STRESS.md`. The limits are now guards against a regression of this baseline; the design limits remain the targets.

## Harness changes made for this run (commits on `step/x10-run`)

- `bbd5ef8b8`: the ramp saves the full result of each step; the host RSS budget also reads the RSS from the host `memory` lines (the sampled pid is a launcher stub of 8.7 MB on Windows).
- `b07749683`: the ramp saves the host log lines that explain a break next to the raw report.
- The heap slope parser needed no fix: the host `memory` lines are parsed (59 samples per 30 minute soak, slope computed). A ramp step of 20 s has no memory line (the host logs one every 30 s), so the heap rows have data only in a soak.

## Known limits of this data

- One machine, one day, three runs: the calibration is a regression guard for this machine, not a promise for another one.
- The driver and the host share the machine; the host runs at below-normal priority. Contention from the driver is not separated from host cost.
- Warn rows without data: `lease_held_max_ms` (one line), `sql_busy_retries_max` (none), `ui_failure_screens` (R12 not run: no Edge/`playwright-core` run was attempted).
