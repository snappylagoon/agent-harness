Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: final-3

- Commit: f3d9b938f
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-final
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 472.7 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 110 | 3.2 | 30.7 | 89.8 | 114.7 | 0 |
| jobs.list | 14 | 12.1 | 215.2 | 215.2 | 215.2 | 0 |
| sessions.create | 2 | 49.3 | 307.4 | 307.4 | 307.4 | 0 |
| turn_complete | 1 | 1861.4 | 1861.4 | 1861.4 | 1861.4 | 0 |
| turns.answer | 3 | 20.4 | 43.0 | 43.0 | 43.0 | 1 |
| turns.get | 1 | 38.2 | 38.2 | 38.2 | 38.2 | 0 |
| turns.start | 2 | 53.8 | 73.2 | 73.2 | 73.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 297 | 1000 | PASS |
| loop_lag_p99_ms | warn | 297 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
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

### N = 2 (40.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 107 | 2.8 | 50.0 | 104.6 | 138.3 | 0 |
| jobs.list | 16 | 32.6 | 414.2 | 414.2 | 414.2 | 0 |
| sessions.create | 2 | 49.2 | 349.4 | 349.4 | 349.4 | 0 |
| turn_complete | 1 | 2580.1 | 2580.1 | 2580.1 | 2580.1 | 0 |
| turns.answer | 3 | 86.5 | 139.0 | 139.0 | 139.0 | 1 |
| turns.get | 1 | 42.7 | 42.7 | 42.7 | 42.7 | 0 |
| turns.start | 2 | 73.8 | 99.0 | 99.0 | 99.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 366 | 1000 | PASS |
| loop_lag_p99_ms | warn | 366 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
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

### N = 3 (40.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 109 | 3.0 | 108.6 | 185.6 | 193.6 | 0 |
| jobs.list | 17 | 26.4 | 254.7 | 254.7 | 254.7 | 0 |
| sessions.create | 2 | 48.1 | 326.7 | 326.7 | 326.7 | 0 |
| turn_complete | 1 | 3330.7 | 3330.7 | 3330.7 | 3330.7 | 0 |
| turns.answer | 2 | 157.2 | 470.4 | 470.4 | 470.4 | 1 |
| turns.get | 1 | 96.5 | 96.5 | 96.5 | 96.5 | 0 |
| turns.start | 2 | 50.2 | 84.8 | 84.8 | 84.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 366 | 1000 | PASS |
| loop_lag_p99_ms | warn | 366 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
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

### N = 4 (37.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 100 | 2.9 | 105.5 | 174.6 | 186.3 | 0 |
| jobs.list | 26 | 33.2 | 149.1 | 236.3 | 236.3 | 0 |
| sessions.create | 2 | 37.3 | 319.3 | 319.3 | 319.3 | 0 |
| turn_complete | 1 | 3530.8 | 3530.8 | 3530.8 | 3530.8 | 0 |
| turns.answer | 3 | 280.9 | 527.5 | 527.5 | 527.5 | 1 |
| turns.get | 1 | 114.3 | 114.3 | 114.3 | 114.3 | 0 |
| turns.start | 2 | 46.4 | 88.5 | 88.5 | 88.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 502 | 1000 | PASS |
| loop_lag_p99_ms | warn | 502 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.9 | 18 | PASS |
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

### N = 5 (38.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 3.3 | 104.5 | 324.4 | 324.4 | 0 |
| jobs.list | 25 | 60.7 | 228.9 | 229.0 | 229.0 | 0 |
| sessions.create | 2 | 50.7 | 385.1 | 385.1 | 385.1 | 0 |
| turn_complete | 1 | 4455.4 | 4455.4 | 4455.4 | 4455.4 | 0 |
| turns.answer | 3 | 251.9 | 664.9 | 664.9 | 664.9 | 1 |
| turns.get | 1 | 109.7 | 109.7 | 109.7 | 109.7 | 0 |
| turns.start | 2 | 91.8 | 99.6 | 99.6 | 99.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 490 | 1000 | PASS |
| loop_lag_p99_ms | warn | 490 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.3 | 48 | PASS |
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

### N = 6 (39 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 90 | 3.0 | 165.7 | 657.4 | 657.4 | 0 |
| jobs.list | 29 | 41.2 | 201.3 | 304.7 | 304.7 | 0 |
| sessions.create | 2 | 49.3 | 555.9 | 555.9 | 555.9 | 0 |
| turn_complete | 1 | 5255.6 | 5255.6 | 5255.6 | 5255.6 | 0 |
| turns.answer | 3 | 73.8 | 543.1 | 543.1 | 543.1 | 1 |
| turns.get | 1 | 32.5 | 32.5 | 32.5 | 32.5 | 0 |
| turns.start | 2 | 93.1 | 140.0 | 140.0 | 140.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 646 | 1000 | PASS |
| loop_lag_p99_ms | warn | 646 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.3 | 18 | PASS |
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

### N = 7 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 92 | 3.1 | 237.0 | 486.0 | 486.0 | 0 |
| jobs.list | 29 | 47.0 | 253.2 | 263.8 | 263.8 | 0 |
| sessions.create | 2 | 40.4 | 320.2 | 320.2 | 320.2 | 0 |
| turn_complete | 1 | 4916.6 | 4916.6 | 4916.6 | 4916.6 | 0 |
| turns.answer | 3 | 135.9 | 151.1 | 151.1 | 151.1 | 1 |
| turns.get | 1 | 44.5 | 44.5 | 44.5 | 44.5 | 0 |
| turns.start | 2 | 80.8 | 80.9 | 80.9 | 80.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 602 | 1000 | PASS |
| loop_lag_p99_ms | warn | 602 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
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

### N = 8 (38.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 79 | 3.5 | 262.2 | 654.2 | 654.2 | 0 |
| jobs.list | 35 | 49.7 | 245.9 | 254.3 | 254.3 | 0 |
| sessions.create | 2 | 55.1 | 375.2 | 375.2 | 375.2 | 0 |
| turn_complete | 1 | 6017.0 | 6017.0 | 6017.0 | 6017.0 | 0 |
| turns.answer | 4 | 66.7 | 208.7 | 208.7 | 208.7 | 1 |
| turns.get | 1 | 32.4 | 32.4 | 32.4 | 32.4 | 0 |
| turns.start | 2 | 98.1 | 102.6 | 102.6 | 102.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 703 | 1000 | PASS |
| loop_lag_p99_ms | warn | 703 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 17.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 300 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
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

### N = 9 (40.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 75 | 6.5 | 240.9 | 598.9 | 598.9 | 0 |
| jobs.list | 36 | 56.9 | 366.8 | 532.7 | 532.7 | 0 |
| sessions.create | 2 | 43.4 | 311.1 | 311.1 | 311.1 | 0 |
| turn_complete | 1 | 6328.7 | 6328.7 | 6328.7 | 6328.7 | 0 |
| turns.answer | 4 | 68.0 | 233.9 | 233.9 | 233.9 | 1 |
| turns.get | 1 | 93.5 | 93.5 | 93.5 | 93.5 | 0 |
| turns.start | 2 | 76.9 | 82.2 | 82.2 | 82.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 671 | 1000 | PASS |
| loop_lag_p99_ms | warn | 671 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.9 | 48 | PASS |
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

### N = 10 (41.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 67 | 21.0 | 285.9 | 652.8 | 652.8 | 0 |
| jobs.list | 34 | 101.1 | 372.9 | 533.6 | 533.6 | 0 |
| sessions.create | 2 | 88.7 | 563.0 | 563.0 | 563.0 | 0 |
| turn_complete | 1 | 7340.8 | 7340.8 | 7340.8 | 7340.8 | 0 |
| turns.answer | 4 | 123.4 | 287.7 | 287.7 | 287.7 | 1 |
| turns.get | 1 | 33.7 | 33.7 | 33.7 | 33.7 | 0 |
| turns.start | 2 | 93.9 | 178.2 | 178.2 | 178.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 768 | 1000 | PASS |
| loop_lag_p99_ms | warn | 768 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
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

### N = 11 (38.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 61 | 41.2 | 343.0 | 700.7 | 700.7 | 0 |
| jobs.list | 38 | 94.0 | 437.1 | 447.7 | 447.7 | 0 |
| sessions.create | 2 | 78.4 | 567.4 | 567.4 | 567.4 | 0 |
| turn_complete | 1 | 8086.1 | 8086.1 | 8086.1 | 8086.1 | 0 |
| turns.answer | 4 | 220.2 | 476.1 | 476.1 | 476.1 | 1 |
| turns.get | 1 | 37.8 | 37.8 | 37.8 | 37.8 | 0 |
| turns.start | 2 | 106.6 | 180.9 | 180.9 | 180.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 819 | 1000 | PASS |
| loop_lag_p99_ms | warn | 819 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 21.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 12 (38.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 56 | 18.9 | 419.7 | 696.7 | 696.7 | 0 |
| jobs.list | 42 | 65.0 | 405.5 | 422.4 | 422.4 | 0 |
| sessions.create | 2 | 100.3 | 626.6 | 626.6 | 626.6 | 0 |
| turn_complete | 1 | 8485.2 | 8485.2 | 8485.2 | 8485.2 | 0 |
| turns.answer | 5 | 101.5 | 223.2 | 223.2 | 223.2 | 1 |
| turns.get | 1 | 33.0 | 33.0 | 33.0 | 33.0 | 0 |
| turns.start | 2 | 107.5 | 202.2 | 202.2 | 202.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 711 | 1000 | PASS |
| loop_lag_p99_ms | warn | 711 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 26.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 12

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PASS | - | 4482 | 1/1 | 297 | 297 | 297 | - | - | - | 8.8 |
| 2 | PASS | - | 6379 | 2/2 | 297 | 366 | 366 | - | - | - | 8.8 |
| 3 | PASS | - | 7057 | 3/3 | 284 | 366 | 366 | - | - | - | 8.8 |
| 4 | PASS | - | 8770 | 4/4 | 265 | 502 | 502 | - | - | - | 8.8 |
| 5 | PASS | - | 10370 | 5/5 | 253 | 490 | 490 | - | - | - | 8.8 |
| 6 | PASS | - | 11687 | 6/6 | 337 | 646 | 646 | - | - | - | 8.8 |
| 7 | PASS | - | 11432 | 7/7 | 267 | 602 | 602 | - | - | - | 8.8 |
| 8 | PASS | - | 14067 | 8/8 | 292 | 703 | 703 | - | - | - | 8.8 |
| 9 | PASS | - | 15458 | 9/9 | 289 | 671 | 671 | - | - | - | 8.8 |
| 10 | PASS | - | 16991 | 10/10 | 385 | 768 | 768 | - | - | - | 8.8 |
| 11 | PASS | - | 18746 | 11/11 | 319 | 819 | 819 | - | - | - | 8.9 |
| 12 | PASS | - | 19476 | 12/12 | 330 | 711 | 711 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 12. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 12 --seed 1 --step-duration 20 --name final-3 --report-dir C:/Users/U005345/AppData/Local/Temp/og/final/final3
```
