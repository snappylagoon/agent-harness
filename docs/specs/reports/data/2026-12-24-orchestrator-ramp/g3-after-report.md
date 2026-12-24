Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g3-after

- Commit: 20abd730d
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g3-g3-round3
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 204.5 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 103 | 3.4 | 141.8 | 316.5 | 327.4 | 0 |
| jobs.list | 16 | 85.2 | 200.9 | 200.9 | 200.9 | 0 |
| sessions.create | 2 | 101.4 | 545.4 | 545.4 | 545.4 | 0 |
| turn_complete | 1 | 3168.7 | 3168.7 | 3168.7 | 3168.7 | 0 |
| turns.answer | 2 | 195.2 | 231.3 | 231.3 | 231.3 | 1 |
| turns.get | 1 | 240.3 | 240.3 | 240.3 | 240.3 | 0 |
| turns.start | 2 | 87.9 | 171.4 | 171.4 | 171.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 490 | 1000 | PASS |
| loop_lag_p99_ms | warn | 490 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (38.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 104 | 2.9 | 123.1 | 189.7 | 226.6 | 0 |
| jobs.list | 18 | 68.2 | 234.1 | 234.1 | 234.1 | 0 |
| sessions.create | 2 | 78.9 | 528.0 | 528.0 | 528.0 | 0 |
| turn_complete | 1 | 3790.0 | 3790.0 | 3790.0 | 3790.0 | 0 |
| turns.answer | 2 | 243.2 | 591.4 | 591.4 | 591.4 | 1 |
| turns.get | 1 | 107.1 | 107.1 | 107.1 | 107.1 | 0 |
| turns.start | 2 | 154.5 | 254.8 | 254.8 | 254.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 440 | 1000 | PASS |
| loop_lag_p99_ms | warn | 440 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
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

### N = 4 (38.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 86 | 3.8 | 132.0 | 356.9 | 356.9 | 0 |
| jobs.list | 31 | 67.5 | 183.3 | 381.8 | 381.8 | 0 |
| sessions.create | 2 | 78.4 | 782.6 | 782.6 | 782.6 | 0 |
| turn_complete | 1 | 4640.8 | 4640.8 | 4640.8 | 4640.8 | 0 |
| turns.answer | 3 | 113.4 | 887.4 | 887.4 | 887.4 | 1 |
| turns.get | 1 | 84.8 | 84.8 | 84.8 | 84.8 | 0 |
| turns.start | 2 | 158.7 | 326.1 | 326.1 | 326.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 617 | 1000 | PASS |
| loop_lag_p99_ms | warn | 617 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (43.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 46 | 98.5 | 666.4 | 878.1 | 878.1 | 0 |
| jobs.list | 36 | 111.4 | 591.5 | 663.1 | 663.1 | 0 |
| sessions.create | 2 | 81.9 | 599.6 | 599.6 | 599.6 | 0 |
| turn_complete | 1 | 7369.2 | 7369.2 | 7369.2 | 7369.2 | 0 |
| turns.answer | 3 | 336.3 | 1020.1 | 1020.1 | 1020.1 | 0 |
| turns.get | 1 | 183.5 | 183.5 | 183.5 | 183.5 | 0 |
| turns.start | 2 | 74.7 | 183.1 | 183.1 | 183.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 970 | 1000 | PASS |
| loop_lag_p99_ms | warn | 970 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 33.0 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 362 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.1 | 48 | PASS |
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

### N = 6 (42.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 62 | 43.9 | 554.8 | 989.7 | 989.7 | 0 |
| jobs.list | 38 | 87.7 | 596.1 | 847.7 | 847.7 | 0 |
| sessions.create | 2 | 83.1 | 559.4 | 559.4 | 559.4 | 0 |
| turn_complete | 1 | 6268.3 | 6268.3 | 6268.3 | 6268.3 | 0 |
| turns.answer | 3 | 55.7 | 275.5 | 275.5 | 275.5 | 1 |
| turns.get | 1 | 103.8 | 103.8 | 103.8 | 103.8 | 0 |
| turns.start | 2 | 107.9 | 178.6 | 178.6 | 178.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1108 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1108 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 20.0 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 259 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.7 | 48 | PASS |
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

Breaking point: breaks at N = 6: loop_lag_max_ms; largest passing N = 5

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7541 | 2/2 | 280 | 490 | 490 | - | - | - | 9.0 |
| 3 | PASS | - | 8301 | 3/3 | 243 | 440 | 440 | - | - | - | 8.8 |
| 4 | PASS | - | 11695 | 4/4 | 346 | 617 | 617 | - | - | - | 9.0 |
| 5 | PASS | - | 19731 | 5/5 | 298 | 970 | 970 | - | - | - | 9.0 |
| 6 | FAIL | loop_lag_max_ms | 17911 | 6/6 | 443 | 1108 | 1108 | - | - | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 6: loop_lag_max_ms; largest passing N = 5. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g3-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g3-after
```
