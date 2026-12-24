Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g8-after

- Commit: 2236e2061
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-round
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 286.7 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 103 | 3.0 | 131.6 | 248.0 | 316.1 | 0 |
| jobs.list | 16 | 43.0 | 316.5 | 316.5 | 316.5 | 0 |
| sessions.create | 2 | 71.1 | 570.1 | 570.1 | 570.1 | 0 |
| turn_complete | 1 | 3403.1 | 3403.1 | 3403.1 | 3403.1 | 0 |
| turns.answer | 2 | 230.6 | 261.4 | 261.4 | 261.4 | 1 |
| turns.get | 1 | 168.6 | 168.6 | 168.6 | 168.6 | 0 |
| turns.start | 2 | 109.6 | 205.5 | 205.5 | 205.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 483 | 1000 | PASS |
| loop_lag_p99_ms | warn | 483 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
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

### N = 3 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 111 | 2.4 | 107.6 | 206.2 | 285.7 | 0 |
| jobs.list | 14 | 58.4 | 286.0 | 286.0 | 286.0 | 0 |
| sessions.create | 2 | 43.5 | 282.6 | 282.6 | 282.6 | 0 |
| turn_complete | 1 | 2922.1 | 2922.1 | 2922.1 | 2922.1 | 0 |
| turns.answer | 2 | 94.3 | 436.5 | 436.5 | 436.5 | 1 |
| turns.get | 1 | 103.7 | 103.7 | 103.7 | 103.7 | 0 |
| turns.start | 2 | 52.1 | 72.8 | 72.8 | 72.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 329 | 1000 | PASS |
| loop_lag_p99_ms | warn | 329 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 4 (38.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 99 | 2.9 | 100.8 | 175.2 | 175.2 | 0 |
| jobs.list | 26 | 17.1 | 258.8 | 259.9 | 259.9 | 0 |
| sessions.create | 2 | 48.6 | 345.2 | 345.2 | 345.2 | 0 |
| turn_complete | 1 | 3750.0 | 3750.0 | 3750.0 | 3750.0 | 0 |
| turns.answer | 3 | 294.8 | 485.1 | 485.1 | 485.1 | 1 |
| turns.get | 1 | 82.3 | 82.3 | 82.3 | 82.3 | 0 |
| turns.start | 2 | 52.0 | 87.7 | 87.7 | 87.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 475 | 1000 | PASS |
| loop_lag_p99_ms | warn | 475 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 237 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 99 | 2.9 | 73.5 | 271.1 | 271.1 | 0 |
| jobs.list | 24 | 22.1 | 272.7 | 314.9 | 314.9 | 0 |
| sessions.create | 2 | 41.6 | 391.4 | 391.4 | 391.4 | 0 |
| turn_complete | 1 | 4101.0 | 4101.0 | 4101.0 | 4101.0 | 0 |
| turns.answer | 3 | 40.4 | 900.4 | 900.4 | 900.4 | 1 |
| turns.get | 1 | 69.7 | 69.7 | 69.7 | 69.7 | 0 |
| turns.start | 2 | 55.0 | 82.9 | 82.9 | 82.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 489 | 1000 | PASS |
| loop_lag_p99_ms | warn | 489 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 3 | 48 | PASS |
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

### N = 6 (42.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 96 | 2.5 | 91.6 | 220.3 | 220.3 | 0 |
| jobs.list | 26 | 57.1 | 199.9 | 237.3 | 237.3 | 0 |
| sessions.create | 2 | 40.3 | 245.7 | 245.7 | 245.7 | 0 |
| turn_complete | 1 | 4163.2 | 4163.2 | 4163.2 | 4163.2 | 0 |
| turns.answer | 3 | 244.5 | 1173.1 | 1173.1 | 1173.1 | 1 |
| turns.get | 1 | 76.1 | 76.1 | 76.1 | 76.1 | 0 |
| turns.start | 2 | 42.6 | 58.3 | 58.3 | 58.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 639 | 1000 | PASS |
| loop_lag_p99_ms | warn | 639 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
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

### N = 7 (43.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 65 | 62.3 | 350.8 | 961.6 | 961.6 | 0 |
| jobs.list | 39 | 110.8 | 313.0 | 540.2 | 540.2 | 0 |
| sessions.create | 2 | 91.7 | 696.1 | 696.1 | 696.1 | 0 |
| turn_complete | 1 | 7950.0 | 7950.0 | 7950.0 | 7950.0 | 0 |
| turns.answer | 3 | 92.0 | 105.1 | 105.1 | 105.1 | 1 |
| turns.get | 1 | 86.2 | 86.2 | 86.2 | 86.2 | 0 |
| turns.start | 2 | 209.5 | 211.0 | 211.0 | 211.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 977 | 1000 | PASS |
| loop_lag_p99_ms | warn | 977 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 23.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 265 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.8 | 48 | PASS |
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

### N = 8 (44.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 80 | 3.1 | 164.2 | 603.6 | 603.6 | 0 |
| jobs.list | 32 | 38.4 | 310.7 | 335.1 | 335.1 | 0 |
| sessions.create | 2 | 97.7 | 557.9 | 557.9 | 557.9 | 0 |
| turn_complete | 1 | 5997.1 | 5997.1 | 5997.1 | 5997.1 | 0 |
| turns.answer | 4 | 234.2 | 284.8 | 284.8 | 284.8 | 1 |
| turns.get | 1 | 74.6 | 74.6 | 74.6 | 74.6 | 0 |
| turns.start | 2 | 86.4 | 191.8 | 191.8 | 191.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 624 | 1000 | PASS |
| loop_lag_p99_ms | warn | 624 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.7 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 8

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7532 | 2/2 | 254 | 483 | 483 | - | - | - | 9.0 |
| 3 | PASS | - | 6270 | 3/3 | 325 | 329 | 329 | - | - | - | 9.0 |
| 4 | PASS | - | 9456 | 4/4 | 208 | 475 | 475 | - | - | - | 9.0 |
| 5 | PASS | - | 9100 | 5/5 | 256 | 489 | 489 | - | - | - | 9.0 |
| 6 | PASS | - | 9925 | 6/6 | 312 | 639 | 639 | - | - | - | 8.8 |
| 7 | PASS | - | 18840 | 7/7 | 277 | 977 | 977 | - | - | - | 9.0 |
| 8 | PASS | - | 13670 | 8/8 | 372 | 624 | 624 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --seed 1 --step-duration 20 --from 2 --to 8 --name g8-after
```
