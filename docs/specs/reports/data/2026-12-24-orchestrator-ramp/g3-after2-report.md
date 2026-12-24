Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g3-after2

- Commit: 20abd730d
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g3-g3-round3
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 200.5 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 97 | 4.7 | 220.0 | 293.7 | 293.7 | 0 |
| jobs.list | 17 | 128.0 | 284.8 | 284.8 | 284.8 | 0 |
| sessions.create | 2 | 95.5 | 588.6 | 588.6 | 588.6 | 0 |
| turn_complete | 1 | 3498.1 | 3498.1 | 3498.1 | 3498.1 | 0 |
| turns.answer | 2 | 82.2 | 262.9 | 262.9 | 262.9 | 0 |
| turns.get | 1 | 64.3 | 64.3 | 64.3 | 64.3 | 0 |
| turns.start | 2 | 104.9 | 180.6 | 180.6 | 180.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 632 | 1000 | PASS |
| loop_lag_p99_ms | warn | 632 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 239 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (41.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 81 | 4.0 | 141.6 | 327.2 | 327.2 | 0 |
| jobs.list | 23 | 94.3 | 323.0 | 330.5 | 330.5 | 0 |
| sessions.create | 2 | 85.3 | 921.4 | 921.4 | 921.4 | 0 |
| turn_complete | 1 | 4766.3 | 4766.3 | 4766.3 | 4766.3 | 0 |
| turns.answer | 3 | 260.8 | 1444.4 | 1444.4 | 1444.4 | 1 |
| turns.get | 1 | 119.2 | 119.2 | 119.2 | 119.2 | 0 |
| turns.start | 2 | 159.2 | 181.9 | 181.9 | 181.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 843 | 1000 | PASS |
| loop_lag_p99_ms | warn | 843 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 232 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (54 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 75 | 7.9 | 207.8 | 616.1 | 616.1 | 0 |
| jobs.list | 35 | 66.2 | 314.5 | 594.1 | 594.1 | 0 |
| sessions.create | 2 | 470.2 | 1076.5 | 1076.5 | 1076.5 | 0 |
| turn_complete | 1 | 5107.2 | 5107.2 | 5107.2 | 5107.2 | 0 |
| turns.answer | 3 | 555.0 | 812.5 | 812.5 | 812.5 | 1 |
| turns.get | 1 | 100.4 | 100.4 | 100.4 | 100.4 | 0 |
| turns.start | 2 | 189.3 | 309.5 | 309.5 | 309.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 740 | 1000 | PASS |
| loop_lag_p99_ms | warn | 740 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 364 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (63.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 75 | 4.8 | 268.4 | 652.3 | 652.3 | 0 |
| jobs.list | 31 | 77.1 | 357.7 | 445.0 | 445.0 | 0 |
| sessions.create | 2 | 92.2 | 927.1 | 927.1 | 927.1 | 0 |
| turn_complete | 1 | 5507.1 | 5507.1 | 5507.1 | 5507.1 | 0 |
| turns.answer | 3 | 467.4 | 1009.7 | 1009.7 | 1009.7 | 1 |
| turns.get | 1 | 39.0 | 39.0 | 39.0 | 39.0 | 0 |
| turns.start | 2 | 152.3 | 192.1 | 192.1 | 192.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1074 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1074 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 0.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 5: loop_lag_max_ms; largest passing N = 4

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 8564 | 2/2 | 294 | 632 | 632 | - | - | - | 9.0 |
| 3 | PASS | - | 11192 | 3/3 | 295 | 843 | 843 | - | - | - | 9.0 |
| 4 | PASS | - | 13980 | 4/4 | 396 | 740 | 740 | - | - | - | 8.8 |
| 5 | FAIL | loop_lag_max_ms | 14188 | 5/5 | 317 | 1074 | 1074 | - | - | - | 8.8 |

## Breaking point

- r13_orch: breaks at N = 5: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g3-after2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g3-after2
```
