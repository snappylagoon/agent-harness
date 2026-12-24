Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: orch-base2

- Commit: 30f02b245
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g0-orch-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 160 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (40.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 31 | 9.0 | 136.7 | 432.7 | 432.7 | 0 |
| jobs.list | 14 | 81.7 | 270.0 | 270.0 | 270.0 | 0 |
| sessions.create | 2 | 51.6 | 352.6 | 352.6 | 352.6 | 0 |
| turn_complete | 4 | 1585.0 | 2171.0 | 2171.0 | 2171.0 | 0 |
| turns.answer | 3 | 14.0 | 148.6 | 148.6 | 148.6 | 0 |
| turns.get | 4 | 71.9 | 151.5 | 151.5 | 151.5 | 0 |
| turns.start | 5 | 55.1 | 98.2 | 98.2 | 98.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 484 | 1000 | PASS |
| loop_lag_p99_ms | warn | 484 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2570 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 2 (40.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 30 | 6.7 | 239.2 | 627.7 | 627.7 | 0 |
| jobs.list | 23 | 65.3 | 197.6 | 197.9 | 197.9 | 0 |
| sessions.create | 2 | 54.8 | 501.6 | 501.6 | 501.6 | 0 |
| turn_complete | 4 | 1678.6 | 2671.6 | 2671.6 | 2671.6 | 0 |
| turns.answer | 3 | 15.0 | 109.6 | 109.6 | 109.6 | 0 |
| turns.get | 4 | 77.9 | 147.1 | 147.1 | 147.1 | 0 |
| turns.start | 5 | 87.5 | 139.2 | 139.2 | 139.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 780 | 1000 | PASS |
| loop_lag_p99_ms | warn | 780 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3446 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 33 | 34.0 | 296.0 | 338.5 | 338.5 | 0 |
| jobs.list | 21 | 67.4 | 240.3 | 251.9 | 251.9 | 0 |
| sessions.create | 2 | 56.0 | 484.3 | 484.3 | 484.3 | 0 |
| turn_complete | 4 | 1034.6 | 3533.2 | 3533.2 | 3533.2 | 0 |
| turns.answer | 3 | 15.7 | 447.4 | 447.4 | 447.4 | 0 |
| turns.get | 4 | 74.5 | 103.2 | 103.2 | 103.2 | 0 |
| turns.start | 5 | 85.1 | 132.8 | 132.8 | 132.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 900 | 1000 | PASS |
| loop_lag_p99_ms | warn | 900 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2014 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (38.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 9 | 34.1 | 144.9 | 144.9 | 144.9 | 0 |
| jobs.list | 21 | 47.1 | 318.2 | 330.3 | 330.3 | 0 |
| sessions.create | 2 | 88.2 | 739.3 | 739.3 | 739.3 | 0 |
| turn_complete | 2 | 717.9 | 4566.5 | 4566.5 | 4566.5 | 0 |
| turns.answer | 2 | 24.5 | 1074.9 | 1074.9 | 1074.9 | 0 |
| turns.get | 2 | 95.2 | 100.1 | 100.1 | 100.1 | 0 |
| turns.start | 3 | 171.9 | 190.9 | 190.9 | 190.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1388 | 1000 | FAIL |
| loop_lag_p99_ms | fail | 1388 | 1300 | FAIL |
| loop_lag_lines_per_min | warn | 12.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 1 | 0 | FAIL |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 4: loop_lag_max_ms; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PASS | - | 5831 | 1/1 | 397 | 484 | 484 | - | - | 0 | 8.9 |
| 2 | PASS | - | 7908 | 2/2 | 251 | 780 | 780 | - | - | 0 | 8.7 |
| 3 | PASS | - | 8730 | 3/3 | 307 | 900 | 900 | - | - | 0 | 8.7 |
| 4 | FAIL | loop_lag_max_ms | 9752 | 3/4 | 273 | 1388 | 1388 | - | - | - | 8.7 |

## Breaking point

- r13_orch: breaks at N = 4: loop_lag_max_ms; largest passing N = 3. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/base2
```
