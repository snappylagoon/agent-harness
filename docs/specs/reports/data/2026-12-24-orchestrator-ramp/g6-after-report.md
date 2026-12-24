Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g6-after

- Commit: 71fbbe741
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g6-g6-round6
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 272.9 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 107 | 2.9 | 37.7 | 157.1 | 181.9 | 0 |
| jobs.list | 15 | 29.2 | 159.1 | 159.1 | 159.1 | 0 |
| sessions.create | 2 | 41.9 | 275.0 | 275.0 | 275.0 | 0 |
| turn_complete | 1 | 2339.8 | 2339.8 | 2339.8 | 2339.8 | 0 |
| turns.answer | 3 | 116.2 | 208.3 | 208.3 | 208.3 | 1 |
| turns.get | 1 | 63.0 | 63.0 | 63.0 | 63.0 | 0 |
| turns.start | 2 | 55.6 | 68.6 | 68.6 | 68.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 338 | 1000 | PASS |
| loop_lag_p99_ms | warn | 338 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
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

### N = 3 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 111 | 2.8 | 89.8 | 196.4 | 208.0 | 0 |
| jobs.list | 16 | 27.4 | 187.5 | 187.5 | 187.5 | 0 |
| sessions.create | 2 | 46.5 | 288.1 | 288.1 | 288.1 | 0 |
| turn_complete | 1 | 2944.0 | 2944.0 | 2944.0 | 2944.0 | 0 |
| turns.answer | 2 | 128.6 | 500.8 | 500.8 | 500.8 | 1 |
| turns.get | 1 | 101.8 | 101.8 | 101.8 | 101.8 | 0 |
| turns.start | 2 | 45.6 | 80.4 | 80.4 | 80.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 337 | 1000 | PASS |
| loop_lag_p99_ms | warn | 337 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1034 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 100 | 2.7 | 69.5 | 151.2 | 203.8 | 0 |
| jobs.list | 25 | 27.0 | 188.4 | 279.3 | 279.3 | 0 |
| sessions.create | 2 | 45.8 | 330.8 | 330.8 | 330.8 | 0 |
| turn_complete | 1 | 3428.0 | 3428.0 | 3428.0 | 3428.0 | 0 |
| turns.answer | 3 | 338.9 | 552.7 | 552.7 | 552.7 | 1 |
| turns.get | 1 | 83.5 | 83.5 | 83.5 | 83.5 | 0 |
| turns.start | 2 | 61.5 | 80.7 | 80.7 | 80.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 448 | 1000 | PASS |
| loop_lag_p99_ms | warn | 448 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 99 | 2.4 | 102.2 | 286.8 | 286.8 | 0 |
| jobs.list | 23 | 63.6 | 157.3 | 179.5 | 179.5 | 0 |
| sessions.create | 2 | 37.2 | 242.4 | 242.4 | 242.4 | 0 |
| turn_complete | 1 | 3948.4 | 3948.4 | 3948.4 | 3948.4 | 0 |
| turns.answer | 3 | 62.8 | 653.4 | 653.4 | 653.4 | 1 |
| turns.get | 1 | 74.9 | 74.9 | 74.9 | 74.9 | 0 |
| turns.start | 2 | 66.1 | 72.0 | 72.0 | 72.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 498 | 1000 | PASS |
| loop_lag_p99_ms | warn | 498 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

### N = 6 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 99 | 2.6 | 93.7 | 339.9 | 339.9 | 0 |
| jobs.list | 25 | 26.7 | 246.7 | 343.3 | 343.3 | 0 |
| sessions.create | 2 | 44.9 | 282.3 | 282.3 | 282.3 | 0 |
| turn_complete | 1 | 3951.1 | 3951.1 | 3951.1 | 3951.1 | 0 |
| turns.answer | 3 | 40.3 | 693.9 | 693.9 | 693.9 | 1 |
| turns.get | 1 | 97.6 | 97.6 | 97.6 | 97.6 | 0 |
| turns.start | 2 | 62.8 | 64.0 | 64.0 | 64.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 550 | 1000 | PASS |
| loop_lag_p99_ms | warn | 550 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 7 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 97 | 2.7 | 179.9 | 377.5 | 377.5 | 0 |
| jobs.list | 27 | 39.6 | 199.9 | 231.9 | 231.9 | 0 |
| sessions.create | 2 | 38.5 | 232.1 | 232.1 | 232.1 | 0 |
| turn_complete | 1 | 4477.9 | 4477.9 | 4477.9 | 4477.9 | 0 |
| turns.answer | 3 | 119.6 | 139.9 | 139.9 | 139.9 | 1 |
| turns.get | 1 | 33.8 | 33.8 | 33.8 | 33.8 | 0 |
| turns.start | 2 | 54.2 | 58.9 | 58.9 | 58.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 414 | 1000 | PASS |
| loop_lag_p99_ms | warn | 414 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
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

### N = 8 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 86 | 2.8 | 181.3 | 475.0 | 475.0 | 0 |
| jobs.list | 33 | 63.2 | 201.8 | 213.7 | 213.7 | 0 |
| sessions.create | 2 | 44.7 | 319.2 | 319.2 | 319.2 | 0 |
| turn_complete | 1 | 4849.9 | 4849.9 | 4849.9 | 4849.9 | 0 |
| turns.answer | 4 | 43.6 | 208.5 | 208.5 | 208.5 | 1 |
| turns.get | 1 | 40.0 | 40.0 | 40.0 | 40.0 | 0 |
| turns.start | 2 | 38.5 | 88.2 | 88.2 | 88.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 526 | 1000 | PASS |
| loop_lag_p99_ms | warn | 526 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 8

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 5489 | 2/2 | 294 | 338 | 338 | - | - | - | 9.0 |
| 3 | PASS | - | 6288 | 3/3 | 235 | 337 | 337 | - | - | 0 | 9.0 |
| 4 | PASS | - | 8547 | 4/4 | 238 | 448 | 448 | - | - | - | 8.8 |
| 5 | PASS | - | 9126 | 5/5 | 234 | 498 | 498 | - | - | - | 9.0 |
| 6 | PASS | - | 9270 | 6/6 | 280 | 550 | 550 | - | - | - | 8.8 |
| 7 | PASS | - | 10382 | 7/7 | 293 | 414 | 414 | - | - | - | 9.0 |
| 8 | PASS | - | 12410 | 8/8 | 324 | 526 | 526 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g6-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g6-after
```
