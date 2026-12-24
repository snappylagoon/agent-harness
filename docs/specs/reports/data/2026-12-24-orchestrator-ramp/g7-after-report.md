Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g7-after

- Commit: 5746a9f9c
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g7-g7-round7
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 271.4 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 106 | 2.5 | 64.8 | 151.8 | 177.7 | 0 |
| jobs.list | 16 | 28.7 | 228.5 | 228.5 | 228.5 | 0 |
| sessions.create | 2 | 51.9 | 290.2 | 290.2 | 290.2 | 0 |
| turn_complete | 1 | 2420.8 | 2420.8 | 2420.8 | 2420.8 | 0 |
| turns.answer | 3 | 70.2 | 204.0 | 204.0 | 204.0 | 1 |
| turns.get | 1 | 157.5 | 157.5 | 157.5 | 157.5 | 0 |
| turns.start | 2 | 63.9 | 78.0 | 78.0 | 78.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 345 | 1000 | PASS |
| loop_lag_p99_ms | warn | 345 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.0 | 18 | PASS |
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

### N = 3 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 112 | 2.9 | 58.7 | 200.4 | 205.4 | 0 |
| jobs.list | 16 | 40.0 | 231.7 | 231.7 | 231.7 | 0 |
| sessions.create | 2 | 41.5 | 302.0 | 302.0 | 302.0 | 0 |
| turn_complete | 1 | 3063.2 | 3063.2 | 3063.2 | 3063.2 | 0 |
| turns.answer | 2 | 158.4 | 402.5 | 402.5 | 402.5 | 1 |
| turns.get | 1 | 119.0 | 119.0 | 119.0 | 119.0 | 0 |
| turns.start | 2 | 50.3 | 77.5 | 77.5 | 77.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 370 | 1000 | PASS |
| loop_lag_p99_ms | warn | 370 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

### N = 4 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 104 | 2.6 | 49.1 | 110.4 | 178.6 | 0 |
| jobs.list | 25 | 26.7 | 173.6 | 176.1 | 176.1 | 0 |
| sessions.create | 2 | 37.2 | 266.8 | 266.8 | 266.8 | 0 |
| turn_complete | 1 | 3082.5 | 3082.5 | 3082.5 | 3082.5 | 0 |
| turns.answer | 3 | 194.3 | 453.0 | 453.0 | 453.0 | 1 |
| turns.get | 1 | 80.0 | 80.0 | 80.0 | 80.0 | 0 |
| turns.start | 2 | 44.1 | 70.8 | 70.8 | 70.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 400 | 1000 | PASS |
| loop_lag_p99_ms | warn | 400 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.2 | 48 | PASS |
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

### N = 5 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 2.7 | 69.6 | 200.0 | 240.6 | 0 |
| jobs.list | 25 | 28.5 | 136.6 | 214.7 | 214.7 | 0 |
| sessions.create | 2 | 43.8 | 320.7 | 320.7 | 320.7 | 0 |
| turn_complete | 1 | 3659.1 | 3659.1 | 3659.1 | 3659.1 | 0 |
| turns.answer | 3 | 51.0 | 548.9 | 548.9 | 548.9 | 1 |
| turns.get | 1 | 88.0 | 88.0 | 88.0 | 88.0 | 0 |
| turns.start | 2 | 53.7 | 93.5 | 93.5 | 93.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 415 | 1000 | PASS |
| loop_lag_p99_ms | warn | 415 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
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

### N = 6 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 98 | 2.6 | 151.6 | 301.8 | 301.8 | 0 |
| jobs.list | 27 | 28.5 | 220.8 | 250.3 | 250.3 | 0 |
| sessions.create | 2 | 39.1 | 265.1 | 265.1 | 265.1 | 0 |
| turn_complete | 1 | 3972.7 | 3972.7 | 3972.7 | 3972.7 | 0 |
| turns.answer | 3 | 159.0 | 731.6 | 731.6 | 731.6 | 1 |
| turns.get | 1 | 94.2 | 94.2 | 94.2 | 94.2 | 0 |
| turns.start | 2 | 52.8 | 72.9 | 72.9 | 72.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 557 | 1000 | PASS |
| loop_lag_p99_ms | warn | 557 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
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

### N = 7 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 95 | 2.7 | 156.1 | 352.6 | 352.6 | 0 |
| jobs.list | 28 | 47.9 | 228.7 | 238.6 | 238.6 | 0 |
| sessions.create | 2 | 39.2 | 259.0 | 259.0 | 259.0 | 0 |
| turn_complete | 1 | 4328.3 | 4328.3 | 4328.3 | 4328.3 | 0 |
| turns.answer | 3 | 208.2 | 517.2 | 517.2 | 517.2 | 1 |
| turns.get | 1 | 32.8 | 32.8 | 32.8 | 32.8 | 0 |
| turns.start | 2 | 47.0 | 74.6 | 74.6 | 74.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 449 | 1000 | PASS |
| loop_lag_p99_ms | warn | 449 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1189 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 8 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 2.8 | 152.5 | 604.5 | 604.5 | 0 |
| jobs.list | 30 | 85.2 | 257.6 | 302.6 | 302.6 | 0 |
| sessions.create | 2 | 49.0 | 332.3 | 332.3 | 332.3 | 0 |
| turn_complete | 1 | 5114.3 | 5114.3 | 5114.3 | 5114.3 | 0 |
| turns.answer | 4 | 81.1 | 203.1 | 203.1 | 203.1 | 1 |
| turns.get | 1 | 67.3 | 67.3 | 67.3 | 67.3 | 0 |
| turns.start | 2 | 49.1 | 91.5 | 91.5 | 91.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 546 | 1000 | PASS |
| loop_lag_p99_ms | warn | 546 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.8 | 48 | PASS |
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
| 2 | PASS | - | 6020 | 2/2 | 260 | 345 | 345 | - | - | - | 8.8 |
| 3 | PASS | - | 6604 | 3/3 | 246 | 370 | 370 | - | - | - | 9.0 |
| 4 | PASS | - | 8257 | 4/4 | 296 | 400 | 400 | - | - | - | 8.8 |
| 5 | PASS | - | 8797 | 5/5 | 288 | 415 | 415 | - | - | - | 8.8 |
| 6 | PASS | - | 9575 | 6/6 | 256 | 557 | 557 | - | - | - | 8.8 |
| 7 | PASS | - | 10738 | 7/7 | 281 | 449 | 449 | - | - | 0 | 8.8 |
| 8 | PASS | - | 12520 | 8/8 | 337 | 546 | 546 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g7-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g7-after
```
