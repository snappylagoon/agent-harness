Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: final-2

- Commit: f3d9b938f
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-final
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 281 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 117 | 2.9 | 53.2 | 106.8 | 169.3 | 0 |
| jobs.list | 13 | 28.2 | 161.1 | 161.1 | 161.1 | 0 |
| sessions.create | 2 | 34.8 | 318.2 | 318.2 | 318.2 | 0 |
| turn_complete | 1 | 1496.9 | 1496.9 | 1496.9 | 1496.9 | 0 |
| turns.answer | 2 | 29.6 | 49.5 | 49.5 | 49.5 | 1 |
| turns.get | 1 | 36.8 | 36.8 | 36.8 | 36.8 | 0 |
| turns.start | 2 | 63.3 | 101.3 | 101.3 | 101.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 228 | 1000 | PASS |
| loop_lag_p99_ms | warn | 228 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 2 (40.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 114 | 3.0 | 50.6 | 204.9 | 293.1 | 0 |
| jobs.list | 15 | 28.3 | 257.7 | 257.7 | 257.7 | 0 |
| sessions.create | 2 | 54.6 | 511.9 | 511.9 | 511.9 | 0 |
| turn_complete | 1 | 2581.9 | 2581.9 | 2581.9 | 2581.9 | 0 |
| turns.answer | 2 | 22.3 | 22.9 | 22.9 | 22.9 | 1 |
| turns.get | 1 | 93.9 | 93.9 | 93.9 | 93.9 | 0 |
| turns.start | 2 | 100.4 | 143.6 | 143.6 | 143.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 337 | 1000 | PASS |
| loop_lag_p99_ms | warn | 337 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

### N = 3 (38.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 111 | 2.7 | 94.6 | 152.7 | 174.1 | 0 |
| jobs.list | 16 | 41.5 | 186.5 | 186.5 | 186.5 | 0 |
| sessions.create | 2 | 37.6 | 301.6 | 301.6 | 301.6 | 0 |
| turn_complete | 1 | 3166.7 | 3166.7 | 3166.7 | 3166.7 | 0 |
| turns.answer | 2 | 114.4 | 411.0 | 411.0 | 411.0 | 1 |
| turns.get | 1 | 103.7 | 103.7 | 103.7 | 103.7 | 0 |
| turns.start | 2 | 53.3 | 83.3 | 83.3 | 83.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 336 | 1000 | PASS |
| loop_lag_p99_ms | warn | 336 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (38 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 95 | 3.0 | 105.7 | 259.5 | 259.5 | 0 |
| jobs.list | 27 | 56.2 | 184.3 | 253.5 | 253.5 | 0 |
| sessions.create | 2 | 49.7 | 377.8 | 377.8 | 377.8 | 0 |
| turn_complete | 1 | 3916.9 | 3916.9 | 3916.9 | 3916.9 | 0 |
| turns.answer | 3 | 330.3 | 604.0 | 604.0 | 604.0 | 1 |
| turns.get | 1 | 99.2 | 99.2 | 99.2 | 99.2 | 0 |
| turns.start | 2 | 51.5 | 100.5 | 100.5 | 100.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 539 | 1000 | PASS |
| loop_lag_p99_ms | warn | 539 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1908 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 3.0 | 176.3 | 362.3 | 362.3 | 0 |
| jobs.list | 28 | 48.4 | 219.1 | 237.4 | 237.4 | 0 |
| sessions.create | 2 | 38.7 | 282.2 | 282.2 | 282.2 | 0 |
| turn_complete | 1 | 3892.1 | 3892.1 | 3892.1 | 3892.1 | 0 |
| turns.answer | 3 | 211.2 | 815.9 | 815.9 | 815.9 | 1 |
| turns.get | 1 | 78.1 | 78.1 | 78.1 | 78.1 | 0 |
| turns.start | 2 | 57.7 | 87.6 | 87.6 | 87.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 432 | 1000 | PASS |
| loop_lag_p99_ms | warn | 432 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 240 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1247 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 6 (38.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 91 | 3.9 | 146.5 | 271.9 | 271.9 | 0 |
| jobs.list | 26 | 50.1 | 247.0 | 295.2 | 295.2 | 0 |
| sessions.create | 2 | 67.4 | 452.3 | 452.3 | 452.3 | 0 |
| turn_complete | 1 | 4605.2 | 4605.2 | 4605.2 | 4605.2 | 0 |
| turns.answer | 3 | 225.5 | 817.6 | 817.6 | 817.6 | 1 |
| turns.get | 1 | 102.5 | 102.5 | 102.5 | 102.5 | 0 |
| turns.start | 2 | 77.1 | 137.8 | 137.8 | 137.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 528 | 1000 | PASS |
| loop_lag_p99_ms | warn | 528 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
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

### N = 7 (50.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 50 | 123.8 | 509.2 | 764.2 | 764.2 | 0 |
| jobs.list | 37 | 219.7 | 630.4 | 831.6 | 831.6 | 0 |
| sessions.create | 2 | 152.7 | 998.0 | 998.0 | 998.0 | 0 |
| turn_complete | 1 | 10148.7 | 10148.7 | 10148.7 | 10148.7 | 0 |
| turns.answer | 4 | 118.6 | 2503.0 | 2503.0 | 2503.0 | 1 |
| turns.get | 1 | 157.4 | 157.4 | 157.4 | 157.4 | 0 |
| turns.start | 2 | 255.3 | 329.3 | 329.3 | 329.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1421 | 1000 | FAIL |
| loop_lag_p99_ms | fail | 1421 | 1300 | FAIL |
| loop_lag_lines_per_min | warn | 33.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 517 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 7: loop_lag_max_ms; largest passing N = 6

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PASS | - | 4122 | 1/1 | 228 | 228 | 228 | - | - | - | 8.8 |
| 2 | PASS | - | 5772 | 2/2 | 331 | 337 | 337 | - | - | - | 8.8 |
| 3 | PASS | - | 6803 | 3/3 | 230 | 336 | 336 | - | - | - | 8.9 |
| 4 | PASS | - | 9944 | 4/4 | 304 | 539 | 539 | - | - | 0 | 8.8 |
| 5 | PASS | - | 10313 | 5/5 | 314 | 432 | 432 | - | - | 0 | 8.8 |
| 6 | PASS | - | 10958 | 6/6 | 289 | 528 | 528 | - | - | - | 9.0 |
| 7 | FAIL | loop_lag_max_ms | 24071 | 7/7 | 364 | 1421 | 1421 | - | - | - | 8.8 |

## Breaking point

- r13_orch: breaks at N = 7: loop_lag_max_ms; largest passing N = 6. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 12 --seed 1 --step-duration 20 --name final-2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/final/final2
```
