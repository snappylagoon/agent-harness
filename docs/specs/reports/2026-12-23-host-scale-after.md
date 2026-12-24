# Host scale after: the same stress run after the host fixes, compared with the baseline

Status: Built (step x11, measured 2026-12-24). Three ramps, two 30 minute soaks and one probe of R6, R8 and R12, on the code `2acf2d7d6` (`feature/host-scale` after the merge of step b9, which is a decision note only: the database worker thread is NOT built). Result in short: the write lease no longer wedges the host (soak1: 521 lease timeouts to 0), R4 and R3 carry more sessions, R2 and R1 move by less than the spread of the three runs, R5 and R10 still break on `lease_wait_timeouts`, and the leak is not proven fixed. Raw data: [data/2026-12-24-host-scale-after/](data/2026-12-24-host-scale-after/) (`commands.md`, `steps.csv`, `compare.json`, `runs/`). Every number below comes from that folder or from the baseline folder [data/2026-12-23-host-scale-baseline/](data/2026-12-23-host-scale-baseline/).

Baseline: [host scale baseline](2026-12-23-host-scale-baseline.md). Plan: [host scale and stress plan](../2026-12-23-host-scale-and-stress-plan.md). How to run: [docs/STRESS.md](../../STRESS.md).

## Machine, code and method

- Machine: the same as the baseline: Intel Core Ultra 7 165H, 22 logical cores, 31 GB RAM, Windows 11 (10.0.26300), Bun 1.4.5. Host and driver share the machine (host below-normal priority, driver normal). The desktop app of the owner ran on the same machine, as in the baseline.
- Code: `2acf2d7d6` for all runs. The baseline code was `057f7593c` to `b07749683`. Between the two: steps b1 to b8, c1 to c6, l2, s1, s3 to s6 and the harness fixes. The merge of b9 added a note, no code.
- Method: the same as the baseline: isolated data folder under the OS temp folder, own port, mock profile `stress-mock-wide`, seed 1, one run at a time (run lock), 20 s per step, three ramps (`after1` to `after3`), the R11 soak with `gitter` (`soak1`) and the no-`gitter` soak (`soak2`). Differences: none in the arguments. One extra run (`extra1`: R6, R8, R12) has no baseline. Commands: `data/2026-12-24-host-scale-after/commands.md`.

| run | duration | exit | steps | stale steps |
|---|---|---|---|---|
| after1 | 2237 s | 1 (a breaking point was found: expected) | 46 | 0 |
| after2 | 2296 s | 1 | 48 | 0 |
| after3 | 2230 s | 1 | 46 | 0 |
| soak1 (R11, with `gitter`) | 1857 s | 1 (FAIL rows) | 1 | 0 |
| soak2 (no `gitter`) | 1844 s | 1 (unexpected errors) | 1 | 0 |
| extra1 (R6, R8, R12) | 242 s | 1 | 5 | 0 |

No step went stale. As in the baseline, every step prints an informational `STALE: the sidecar ... did not exit after its stdin closed`.

Limits of the data (as in the baseline): one machine, one day, three runs, the driver and the host compete for the CPU. `loop_lag_max_ms` is one worst sample, so a break is a band. A difference smaller than the spread between the three runs of one side is NOT counted as proven below.

## Breaking points, before and after

Values are the three runs (1 / 2 / 3). Before = base1 to base3, after = after1 to after3.

| Scenario | Largest passing, before | Largest passing, after | First failing, before | First failing, after | First budget to break, after (value against limit) |
|---|---|---|---|---|---|
| R1 typists | 12 / 14 / 12 | 13 / 16 / 13 | 13 / 15 / 13 | 14 / 18 / 14 | `loop_lag_max_ms` 1027 / 1264 / 1063 against 1000 |
| R2 fan-out leads | 4 / 4 / 4 | 4 / 16 / 4 | 16 / 16 / 16 | 16 / 32 / 16 | `loop_lag_max_ms` 1533 / 2088 / 1745 |
| R3 spammers | 5 / 3 / 8 | 8 / 8 / 10 | 7 / 4 / 10 | 10 / 10 / 11 | `loop_lag_max_ms` 1326 / 1086 / 1387 |
| R4 typists + spammer + churner | 7 / 7 / 12 | 11 / 12 / 11 | 8 / 8 / 13 | 12 / 13 / 12 | `loop_lag_max_ms` 1081 / 1338 / 1477 |
| R5 pollers (+2 readers, 1000 file repo) | 20 / 15 / 22 | 18 / 18 / 18 | 22 / 16 / 24 | 20 / 20 / 20 | `lease_wait_timeouts` 1 / 1 / 1 against 0 |
| R7 transcripts | 10000, no break | 10000, no break | none | none | none |
| R10 git | 1000 | 1000 | 20000 | 20000 | `lease_wait_timeouts` 3 / 3 / 3 against 0 (before: 4 / 4 / 4) |

Reading, with the spread of the runs in mind:

- R4: all three after runs pass at 11 or more, where two of three baseline runs broke at 8. Median of the largest passing N: 7 to 11. The best baseline run (12) is as good as the best after run (12). Likely better, not proven beyond doubt.
- R3: median of the largest passing N: 5 to 8. The best baseline run (8) equals two after runs. Likely better, not proven.
- R1: median 12 to 13, and 16 in one run. The baseline band was 12 to 14, the after band is 13 to 16. Not proven: the ranges overlap.
- R2: M=16 still fails in two of three runs (lag 1533 and 1745 ms against 2007 to 2354 ms before); one run passed M=16 and failed at M=32 (2088 ms). The lag at 16 leads is lower in every after run, but the verdict changes in one run only. Not proven.
- R5: NOT improved. The break moved from 15 to 22 down to 18 to 20 (median 20 to 18). Within the spread, but there is no gain. The break is the same budget.
- R10: NOT improved. 20000 files still fails with `lease_wait_timeouts` (3 instead of 4 in each run) and an error rate of 42.9 percent in both series. The R10 step with the 20000 file repo takes about 190 to 205 s in the after runs (the baseline report gives 83 to 89 s for the `git add` that seeds the repo): the two numbers are not the same measure, so no change is claimed.
- R7: no break in either series. Read p95 at 10000 messages, median of three runs: 39.7 ms before, 22.2 ms after (1000 messages: 46.1 to 21.2; 2000: 37.9 to 21.4; 5000: 35.4 to 21.4). Faster in every rung; consistent with b6 (raw SQL reads) but b6 is not isolated from the other steps.
- R1 stopped at its first break and bisected, as in the baseline. after2 passed N=16 and failed N=32 (1537 ms), then bisected down: N=24 (1205 ms), N=20 (1038 ms) and N=18 (1264 ms) all failed. after1 and after3 failed at N=16 and bisected to 13 and 14. N=64 and 128 were not tried.

Steps: 131 steps in the baseline, 145 after (the ladders run further when a step passes). FAIL steps: 14 / 9 / 20 before, 17 / 21 / 17 after. The count is not a quality measure: it depends on how many steps ran.

## Budgets, before and after

Medians of the three runs for the rungs that exist on both sides (`compare.json` `rungs`). "-" means no host log line of that kind in the step. In the ramps the `loop_lag` p99 equals the max at every rung (one or few lines per 20 s step), so one column carries both.

| Budget (limit) | Rung | Before | After | Verdict |
|---|---|---|---|---|
| loop_lag p99 and max ms (1300 warn / 1000 fail) | R1 N=8 | 837 | 424 | lower, all three after runs pass |
| | R1 N=13 | 1040 | 858 | lower |
| | R1 N=16 | 1614 | 1086 | lower, still FAIL in 2 of 3 after runs |
| | R4 N=8 | 1031 | 961 | same band (first-step values 1031 / 1188 / 635 against 985 / 592 / 961) |
| | R4 N=16 | 1799 (one run) | 1122 | lower |
| | R2 N=16 | 2089 | 1533 | lower, still above the limit |
| | R3 N=10 | 1466 | 1086 | lower |
| lease_wait p99 ms (19000 warn) | R5 N=16 | 13275 | 14226 | not better |
| | R5 N=24 | 15001 | 15003 | same: at the 15 s lease timeout |
| | R10 N=1000 | 4494 | 4801 | same |
| | R10 N=20000 | 15001 | 15001 | same |
| lease_wait timeouts (0 fail) | R5 N=20 | 0 | 1 | worse by one timeout, inside the spread |
| | R5 N=24 | 1 | 2 | inside the spread |
| | R5 N=32 | 8 | 8 | same |
| | R10 N=20000 | 4 | 3 | one fewer, same break |
| git_queue p99 ms (4300 warn); max equals p99 per step | R1 N=8 | 3052 | 1225 | lower |
| | R4 N=8 | 3138 | 1908 | lower |
| | R3 N=8 | 1636 | 1564 | same |
| | R4 N=14 | - | 3297 | no baseline line |
| queue withdraw (delete) latency ms, max | R4 N=8 | 30.3 | 27.6 | same: one call per step |
| | R4 N=12 | 43.8 | 62.3 | one call; not a trend |
| | R4 N=16 | 21.5 | 33.1 | one call; not a trend |
| | R3 N=8 | 432.6 | 434.7 | same |
| | R3 N=16 | 797.0 | 840.9 | same |
| slow_transaction p99 ms (5000 warn) | R5 N=4 | 2228 | 1849 | lower |
| | R10 N=1000 | 2392 | 1948 | lower |
| | R1 to R4, all N | no line | 221 to 270 | new lines, see "Regressions" |
| read p95 ms (100 warn) | R5 N=16 | 33.9 | 23.9 | lower (all R5 rungs with data: 17.8 to 45.7 before, 20.6 to 30.0 after) |
| sql_busy lines | all ramps and soaks | 0 | 0 | not exercised in either series |

Queue delete (`turns.queue.withdraw`): R4 N=8 had one call per step in all runs. No change is provable. The stuck delete the plan named is `sessions.delete`: it still takes 3.6 to 11.9 s in the R4 N=1 and N=2 steps in the baseline (3558, 11709, 8732, 10158, 11919 ms) and 12142 ms (after1) and 5845 ms (after2) in the two after runs where the call appears in the R4 N=1 or N=2 steps, each with 1 error in 2 calls. NOT proven fixed. The median R4 error rate at N=1 and N=2 is 1.0 to 1.1 percent before and 0 percent after, but that is a median over three runs, and two of the three after runs still show the slow, failing delete.

Budgets with no data on either side or not measurable here:

| Budget | Before | After |
|---|---|---|
| UI long tasks (`long_tasks_per_minute`, `long_task_max`) | not run in the baseline | R12 K=1 (extra1): 0 long tasks, max 0 ms (limits 5 and 1000); frame p99 370.4 ms against 100 (WARN), p95 18.6 ms; 0 failure screens; 871 frames in 20 s. No "before": cannot compare |
| Idle write transactions per minute | not measured | not measured: no idle scenario exists and the host log has only `slow_transaction` lines, not every write transaction (`compare.json` says so) |
| WAL size (b7) | not measured | not measured: no `walBytes` field appears in any host log line of these runs (it is on `sql_busy` lines only, and there were none) |
| `sql_busy` fields (b8) | 0 lines | 0 lines: the new fields (`connection`, `recovered`, `walBytes`, `upkeepRunning`, holder) were never written, so the b8 open question (a writer outside the process) stays open |
| Breaking point, session count (R1) | 12 / 14 / 12 | 13 / 16 / 13 |

## Soaks (30 minutes)

| | soak1 before (with `gitter`) | soak1 after | soak2 before (no `gitter`) | soak2 after |
|---|---|---|---|---|
| turns completed / failed / stale | 17 / 0 / 8 | 63 / 0 / 17 | 217 / 0 / 18 | 356 / 15 / 37 |
| unexpected errors | 133 | 124 | 76 | 97 |
| loop_lag lines / p50 / p99 / max ms | 49 / 329 / 1064 / 1064 | 360 / 272 / 765 / 1113 | 1166 / 259 / 590 / 2391 | 451 / 247 / 795 / 940 |
| lease_wait lines / timeouts / p99 / max ms | 1965 / 521 / 15019 / 15043 | 4750 / 0 / 2377 / 2727 | 0 / 0 / - / - | 34 / 0 / 828 / 828 |
| lease_held lines / max ms | 178 / 17091 | 0 / - | 0 | 0 |
| slow_transaction lines / p50 / p99 ms | 194 / 2186 / 16951 | 1058 / 1330 / 2341 | 861 / 303 / 375 | 565 / 226 / 371 |
| git_queue lines / timed out / queued max / max wait ms | 34 / 5 / 21 / 30000 | 139 / 17 / 24 / 30000 | 162 / 52 / 32 / 30000 | 163 / 55 / 49 / 30000 |
| slow_request lines / p99 ms | 470 / 16898 | 1105 / 120002 | 22 / 120241 | 30 / 120865 |
| sql_busy, crash lines | 0, 0 | 0, 0 | 0, 0 | 0, 0 |
| heap slope MB/h (harness fit) | -119.6 | +79.2 | +136.6 | +86.6 |
| RSS last / max MB, heap used max MB | 420 / 461, 295 | 610 / 658, 301 | 716 / 820, 286 | 646 / 674, 249 |

Reading:

- Wedging: PROVEN fixed in this scenario. Before, soak1 wedged: 521 of 1965 lease waits timed out at 15 s and the personas finished 17 turns. After, 4750 lease waits, all granted, p99 2377 ms, no timeout, no `lease_held` line, 63 turns finished (3.7 times more). One run on each side.
- Soak1 still FAILS its budgets: `git_queue_timed_out` 17 (limit 0), `unexpected_errors` 124 (limit 0), `loop_lag_max_ms` 1113 (limit 1000). The 17 stale turns and the 30 s git queue wait remain.
- Loop lag in soak2: lines 1166 to 451 and max 2391 to 940 ms. Improved; p50 is the same (259 to 247 ms). One run on each side; the steady 250 ms lag floor is still there.
- Heap slope: NOT calibrated and NOT proven fixed. Before, the two soaks disagreed in sign (-119.6 and +136.6). After, both are positive and close (+79.2 and +86.6 MB/h) against a limit of 20 (WARN). The harness fit starts at the first sample; heap max did not grow (295 to 301 and 286 to 249 MB). The feed counters of soak1 (host `memory` lines, minutes 0 / 10 / 20 / 29): `feedChannels` 30 / 44 / 41 / 24 (before: 28 / 56 / 79 / 92: no longer grows), `feedBufferedLines` 2172 / 4842 / 5586 / 18748 (before: 1804 / 5575 / 7327 / 8346: the end value is higher, and 3.7 times more turns ran), `traceOpenWriters` 13 / 12 / 9 / 3, `busSubscribers` 7, `gitQueueDepth` 0 at the ends. The channel leak looks closed (l2); the buffered lines are not shown to be bounded. The slope needs a longer soak (hours) to settle.
- Lease acquisitions (counter from b4): 3011 at minute 0 and 60449 at minute 29 of soak1. The counter did not exist before b4, so no before number: not measured.

## Extra scenarios (R6, R8, R12), no baseline

Run `extra1`, one run, so only the first break is known. R6 (questions): A=5 and 10 pass (lag 728 and 694 ms), A=25 fails (`loop_lag_max_ms` 2130). R8 (sockets): T=50 fails (`loop_lag_max_ms` 5169); no passing rung. R12 (UI, K=1, with the 16 typists): fails on `loop_lag_max_ms` 1619; the UI probe itself ran (Edge and `playwright-core` were available): see the UI row above. R9 (faults) is still not built.

## What is PROVEN, what is NOT, what is not measured

PROVEN (a number before, a number after, a run name):

| Claim | Before | After | Run |
|---|---|---|---|
| The write lease convoy that wedged soak1 is gone | 521 lease timeouts, `lease_wait` p99 15019 ms, 17 turns | 0 timeouts, p99 2377 ms, 63 turns | soak1 (one run each side) |
| `lease_held` holds above 17 s are gone in soak1 | 178 lines, max 17091 ms | 0 lines | soak1 |
| Transcript read p95 at 1000 to 10000 messages is about half | 35 to 46 ms | 21 to 22 ms (median of three) | R7 after1 to after3 against base1 to base3; consistent with b6, not isolated |
| Loop lag without `gitter` in the soak | 1166 lines, max 2391 ms | 451 lines, max 940 ms | soak2 (one run each side) |
| The turn feed channels no longer grow in 29 minutes (l2, partly) | 28 to 92 | 30 to 24 | soak1 |

Likely better, within the spread of the baseline (NOT counted as proven): R4 largest passing N (median 7 to 11), R3 (5 to 8), R1 (12 to 13), R2 lag at 16 leads (2089 to 1533 ms), git_queue p99 at R1 N=8 and R4 N=8 (3052 to 1225 and 3138 to 1908 ms).

NOT improved: R5 breaking point and `lease_wait` p99 (13.3 to 14.2 s at 16 pollers), R10 at 20000 files (timeouts 4 to 3, same break, same 42.9 percent error rate), `sessions.delete` latency (3.6 to 11.9 s before, 5.8 to 12.1 s after), `git_queue` timeouts of 30 s in both soaks (5 to 17 and 52 to 55), the 250 ms loop lag floor, the heap slope (+79 to +87 MB/h).

Not measured, and why:

| Item | Reason |
|---|---|
| Idle write transactions per minute (c1) | No idle scenario; the host log does not record every write transaction. The deterministic test `tests/host/IdleChurn.test.ts` counts 0 at idle; no live number |
| WAL size (b7) | No log line carries it unless `sql_busy` fires (0 lines) |
| `sql_busy` stall holder (b8) | 0 `sql_busy` lines in every run |
| R9 faults | Not built: no persona option selects a fault mix |
| R6, R8, R12 before and after | Not run in the baseline: no "before" |
| UI long tasks before and after (s3, x7) | No baseline probe; after: 0 long tasks over 200 ms at K=1 |
| git spawns per minute (c2), `workspaces.list` and `worktrees_changed` counts (c4) | The harness does not count them. Only `git_queue` depth and waits exist; they are in the tables above |
| Loop lag during a marketplace install (c5) and a code graph build (c6) | No scenario installs a marketplace entry or builds a graph |
| s1 burst of starts | No burst scenario; R2 at M=16 is the nearest (lag 2089 to 1533 ms), not an isolated proof |
| s2 idle provider processes | The mock model has no provider process |
| s5 failure screen, s6 supervised restart | No fault scenario; no crash line in any run |
| R1 at N=64 and 128, R11 at a share of the breaking point | Search stops at the first break; `stress:soak` accepts only N=16 |
| Live desktop run (x8) | Not part of this run |
| Which step gave which gain | All steps were merged before the run; this is a before and after of the whole of phases B to F, not a per-step measurement |

## Regressions and open questions

- `slow_transaction` lines: 682 in the baseline ramps, 1976 after; in R1 to R4 steps a line now appears at 221 to 270 ms (p99) where the baseline had none. The soak2 count fell (861 to 565, p50 303 to 226 ms). The cause is not analysed (a step in b4 to b7 may add a transaction that crosses the threshold, or the label set changed). Not a latency regression of a request: read p95 is lower. Not proven either way.
- `slow_request` in soak1: 470 lines to 1105 and p99 16898 to 120002 ms. The 120 s lines are status 408 (closed streams, as in the baseline soak2); the soak ran 3.7 times more turns. Not analysed.
- `git_queue_timed_out` in soak1: 5 to 17 (soak2: 52 to 55). The host no longer wedges, so the `gitter` persona did more work (139 queue lines against 34); the 30 s timeout is the same. Not improved; c3 is not shown to help at this load.
- soak2 turns failed: 0 to 15, stale 18 to 37, unexpected errors 76 to 97, with 356 turns finished (before 217). Not analysed.
- R5 at N=20: 1 `lease_wait` timeout in the median after against 0 before. Inside the spread (the baseline runs had 8, 1 and 1 timeouts at their first failing N).
- The long `projects.workspaces.create` wait of R5 and R10 is still a lease wait on `host.withEnv`: the proposed step b10 (no lease held across a git await in `projects.create` and `projects.workspaces.create`) is not built, and the data still points at it.

## b9: the decision

See the table in the [baseline report](2026-12-23-host-scale-baseline.md#b9-database-worker-thread-decision). The data fire the rule as written for `loop_lag_max_ms` at 16 sessions (R1 median 1086 ms, 2 of 3 runs FAIL; R4 1355 / 1097 / 1122 ms, 3 of 3 FAIL) and not for the lease budgets (0 timeouts, lease_wait p99 at most 1070 ms at R1 and R4 rungs). But the data does not point at SQL: `sql_busy` is 0 in every run, the lease no longer wedges, `slow_transaction` p99 is a flat 221 to 270 ms, and the lag lines still carry no labelled cause. b9 stays not built in this change; building it is an owner decision after the A/B run (driver at another priority, host CPU profile) that the baseline report already asked for.
