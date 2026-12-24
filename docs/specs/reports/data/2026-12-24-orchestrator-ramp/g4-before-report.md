Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g4-before

- Commit: b54be1d08
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g4
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 291.7 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.2 | 96.8 | 166.8 | 201.2 | 0 |
| jobs.list | 19 | 56.2 | 201.6 | 201.6 | 201.6 | 0 |
| sessions.create | 2 | 79.4 | 524.3 | 524.3 | 524.3 | 0 |
| turn_complete | 1 | 2800.8 | 2800.8 | 2800.8 | 2800.8 | 0 |
| turns.answer | 3 | 95.8 | 125.0 | 125.0 | 125.0 | 1 |
| turns.get | 1 | 69.1 | 69.1 | 69.1 | 69.1 | 0 |
| turns.start | 2 | 172.1 | 234.4 | 234.4 | 234.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 443 | 1000 | PASS |
| loop_lag_p99_ms | warn | 443 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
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

### N = 3 (41.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.8 | 120.2 | 216.2 | 223.5 | 0 |
| jobs.list | 20 | 78.1 | 211.7 | 251.5 | 251.5 | 0 |
| sessions.create | 2 | 78.6 | 577.6 | 577.6 | 577.6 | 0 |
| turn_complete | 1 | 3969.0 | 3969.0 | 3969.0 | 3969.0 | 0 |
| turns.answer | 2 | 27.8 | 719.6 | 719.6 | 719.6 | 1 |
| turns.get | 1 | 94.6 | 94.6 | 94.6 | 94.6 | 0 |
| turns.start | 2 | 93.7 | 212.7 | 212.7 | 212.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 625 | 1000 | PASS |
| loop_lag_p99_ms | warn | 625 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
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

### N = 4 (41.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 88 | 4.1 | 193.2 | 345.6 | 345.6 | 0 |
| jobs.list | 32 | 60.6 | 219.4 | 367.3 | 367.3 | 0 |
| sessions.create | 2 | 77.2 | 533.9 | 533.9 | 533.9 | 0 |
| turn_complete | 1 | 4549.1 | 4549.1 | 4549.1 | 4549.1 | 0 |
| turns.answer | 3 | 47.0 | 666.8 | 666.8 | 666.8 | 1 |
| turns.get | 1 | 122.8 | 122.8 | 122.8 | 122.8 | 0 |
| turns.start | 2 | 93.6 | 170.7 | 170.7 | 170.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 618 | 1000 | PASS |
| loop_lag_p99_ms | warn | 618 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.9 | 48 | PASS |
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

### N = 5 (42.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 3.8 | 184.3 | 534.9 | 534.9 | 0 |
| jobs.list | 32 | 48.5 | 197.0 | 263.9 | 263.9 | 0 |
| sessions.create | 2 | 80.6 | 512.5 | 512.5 | 512.5 | 0 |
| turn_complete | 1 | 5018.4 | 5018.4 | 5018.4 | 5018.4 | 0 |
| turns.answer | 3 | 286.4 | 515.5 | 515.5 | 515.5 | 1 |
| turns.get | 1 | 28.7 | 28.7 | 28.7 | 28.7 | 0 |
| turns.start | 2 | 81.8 | 180.1 | 180.1 | 180.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 677 | 1000 | PASS |
| loop_lag_p99_ms | warn | 677 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 15.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.8 | 48 | PASS |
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

### N = 6 (42.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 74 | 4.6 | 418.2 | 586.2 | 586.2 | 0 |
| jobs.list | 32 | 90.5 | 363.6 | 547.9 | 547.9 | 0 |
| sessions.create | 2 | 88.3 | 611.2 | 611.2 | 611.2 | 0 |
| turn_complete | 1 | 5521.6 | 5521.6 | 5521.6 | 5521.6 | 0 |
| turns.answer | 3 | 284.8 | 366.4 | 366.4 | 366.4 | 1 |
| turns.get | 1 | 92.9 | 92.9 | 92.9 | 92.9 | 0 |
| turns.start | 2 | 88.5 | 184.0 | 184.0 | 184.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 811 | 1000 | PASS |
| loop_lag_p99_ms | warn | 811 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 20.0 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 267 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.3 | 48 | PASS |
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

### N = 7 (41.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 73 | 7.0 | 383.6 | 584.5 | 584.5 | 0 |
| jobs.list | 30 | 137.5 | 420.4 | 496.8 | 496.8 | 0 |
| sessions.create | 2 | 75.9 | 731.4 | 731.4 | 731.4 | 0 |
| turn_complete | 1 | 5810.4 | 5810.4 | 5810.4 | 5810.4 | 0 |
| turns.answer | 3 | 244.8 | 340.5 | 340.5 | 340.5 | 1 |
| turns.get | 1 | 39.3 | 39.3 | 39.3 | 39.3 | 0 |
| turns.start | 2 | 119.7 | 157.3 | 157.3 | 157.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 916 | 1000 | PASS |
| loop_lag_p99_ms | warn | 916 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 21.5 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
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

### N = 8 (41.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 61 | 24.8 | 425.0 | 697.4 | 697.4 | 0 |
| jobs.list | 36 | 96.8 | 426.1 | 497.3 | 497.3 | 0 |
| sessions.create | 2 | 96.0 | 1008.7 | 1008.7 | 1008.7 | 0 |
| turn_complete | 1 | 6858.9 | 6858.9 | 6858.9 | 6858.9 | 0 |
| turns.answer | 4 | 97.8 | 299.5 | 299.5 | 299.5 | 1 |
| turns.get | 1 | 80.4 | 80.4 | 80.4 | 80.4 | 0 |
| turns.start | 2 | 140.0 | 201.1 | 201.1 | 201.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 974 | 1000 | PASS |
| loop_lag_p99_ms | warn | 974 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 18.8 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 8

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7327 | 2/2 | 287 | 443 | 443 | - | - | - | 8.8 |
| 3 | PASS | - | 9128 | 3/3 | 403 | 625 | 625 | - | - | - | 8.8 |
| 4 | PASS | - | 12397 | 4/4 | 322 | 618 | 618 | - | - | - | 9.0 |
| 5 | PASS | - | 12510 | 5/5 | 363 | 677 | 677 | - | - | - | 8.8 |
| 6 | PASS | - | 14294 | 6/6 | 282 | 811 | 811 | - | - | - | 8.8 |
| 7 | PASS | - | 15009 | 7/7 | 316 | 916 | 916 | - | - | - | 9.0 |
| 8 | PASS | - | 17355 | 8/8 | 420 | 974 | 974 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g4-before --report-dir C:/Users/U005345/AppData/Local/Temp/og/g4-before
```
