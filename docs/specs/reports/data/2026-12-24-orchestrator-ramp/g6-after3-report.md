Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g6-after3

- Commit: 71fbbe741
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g6-g6-round6
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 271.8 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 108 | 2.9 | 58.3 | 103.7 | 113.1 | 0 |
| jobs.list | 14 | 19.1 | 232.0 | 232.0 | 232.0 | 0 |
| sessions.create | 2 | 51.8 | 309.2 | 309.2 | 309.2 | 0 |
| turn_complete | 1 | 2282.0 | 2282.0 | 2282.0 | 2282.0 | 0 |
| turns.answer | 3 | 21.8 | 225.7 | 225.7 | 225.7 | 1 |
| turns.get | 1 | 43.1 | 43.1 | 43.1 | 43.1 | 0 |
| turns.start | 2 | 73.6 | 74.4 | 74.4 | 74.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 273 | 1000 | PASS |
| loop_lag_p99_ms | warn | 273 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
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

### N = 3 (38.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 107 | 3.2 | 99.6 | 167.8 | 266.4 | 0 |
| jobs.list | 15 | 55.1 | 268.4 | 268.4 | 268.4 | 0 |
| sessions.create | 2 | 41.5 | 395.4 | 395.4 | 395.4 | 0 |
| turn_complete | 1 | 3570.9 | 3570.9 | 3570.9 | 3570.9 | 0 |
| turns.answer | 2 | 146.5 | 611.0 | 611.0 | 611.0 | 1 |
| turns.get | 1 | 93.4 | 93.4 | 93.4 | 93.4 | 0 |
| turns.start | 2 | 87.4 | 90.5 | 90.5 | 90.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 474 | 1000 | PASS |
| loop_lag_p99_ms | warn | 474 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.7 | 48 | PASS |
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

### N = 4 (38.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 98 | 2.9 | 95.9 | 217.1 | 217.1 | 0 |
| jobs.list | 26 | 26.2 | 186.8 | 285.5 | 285.5 | 0 |
| sessions.create | 2 | 57.3 | 382.6 | 382.6 | 382.6 | 0 |
| turn_complete | 1 | 3987.1 | 3987.1 | 3987.1 | 3987.1 | 0 |
| turns.answer | 3 | 369.6 | 589.1 | 589.1 | 589.1 | 1 |
| turns.get | 1 | 89.8 | 89.8 | 89.8 | 89.8 | 0 |
| turns.start | 2 | 84.8 | 99.5 | 99.5 | 99.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 556 | 1000 | PASS |
| loop_lag_p99_ms | warn | 556 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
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

### N = 5 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 95 | 3.2 | 155.2 | 299.5 | 299.5 | 0 |
| jobs.list | 26 | 39.2 | 120.4 | 191.5 | 191.5 | 0 |
| sessions.create | 2 | 60.1 | 466.1 | 466.1 | 466.1 | 0 |
| turn_complete | 1 | 4515.5 | 4515.5 | 4515.5 | 4515.5 | 0 |
| turns.answer | 3 | 69.9 | 818.5 | 818.5 | 818.5 | 1 |
| turns.get | 1 | 38.7 | 38.7 | 38.7 | 38.7 | 0 |
| turns.start | 2 | 94.3 | 149.2 | 149.2 | 149.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 566 | 1000 | PASS |
| loop_lag_p99_ms | warn | 566 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.9 | 18 | PASS |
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

### N = 6 (38.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 3.0 | 80.7 | 411.7 | 411.7 | 0 |
| jobs.list | 25 | 91.4 | 309.2 | 319.3 | 319.3 | 0 |
| sessions.create | 2 | 53.5 | 438.3 | 438.3 | 438.3 | 0 |
| turn_complete | 1 | 4798.5 | 4798.5 | 4798.5 | 4798.5 | 0 |
| turns.answer | 4 | 77.8 | 657.6 | 657.6 | 657.6 | 2 |
| turns.get | 1 | 91.6 | 91.6 | 91.6 | 91.6 | 0 |
| turns.start | 2 | 78.8 | 91.4 | 91.4 | 91.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 534 | 1000 | PASS |
| loop_lag_p99_ms | warn | 534 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.7 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 7 (38.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 4.3 | 195.5 | 446.6 | 446.6 | 0 |
| jobs.list | 28 | 78.5 | 274.1 | 274.2 | 274.2 | 0 |
| sessions.create | 2 | 79.8 | 613.9 | 613.9 | 613.9 | 0 |
| turn_complete | 1 | 5438.6 | 5438.6 | 5438.6 | 5438.6 | 0 |
| turns.answer | 3 | 169.1 | 171.2 | 171.2 | 171.2 | 1 |
| turns.get | 1 | 32.6 | 32.6 | 32.6 | 32.6 | 0 |
| turns.start | 2 | 98.1 | 187.9 | 187.9 | 187.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 461 | 1000 | PASS |
| loop_lag_p99_ms | warn | 461 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 15.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 256 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1136 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 8 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 79 | 3.7 | 243.5 | 460.5 | 460.5 | 0 |
| jobs.list | 35 | 42.6 | 265.9 | 334.3 | 334.3 | 0 |
| sessions.create | 2 | 74.3 | 540.7 | 540.7 | 540.7 | 0 |
| turn_complete | 1 | 5668.9 | 5668.9 | 5668.9 | 5668.9 | 0 |
| turns.answer | 4 | 46.4 | 220.5 | 220.5 | 220.5 | 1 |
| turns.get | 1 | 37.0 | 37.0 | 37.0 | 37.0 | 0 |
| turns.start | 2 | 96.2 | 120.1 | 120.1 | 120.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 515 | 1000 | PASS |
| loop_lag_p99_ms | warn | 515 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 272 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 4079 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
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
| 2 | PASS | - | 5181 | 2/2 | 266 | 273 | 273 | - | - | - | 9.0 |
| 3 | PASS | - | 7046 | 3/3 | 230 | 474 | 474 | - | - | - | 9.0 |
| 4 | PASS | - | 9342 | 4/4 | 267 | 556 | 556 | - | - | - | 9.0 |
| 5 | PASS | - | 9862 | 5/5 | 306 | 566 | 566 | - | - | - | 9.0 |
| 6 | PASS | - | 11468 | 6/6 | 248 | 534 | 534 | - | - | - | 9.0 |
| 7 | PASS | - | 12605 | 7/7 | 260 | 461 | 461 | - | - | 0 | 9.0 |
| 8 | PASS | - | 13635 | 8/8 | 310 | 515 | 515 | - | - | 0 | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g6-after3 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g6-after3
```
