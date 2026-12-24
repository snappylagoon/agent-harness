Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: final-1

- Commit: f3d9b938f
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-final
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 476.2 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (41.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 107 | 2.5 | 47.2 | 103.6 | 104.5 | 0 |
| jobs.list | 14 | 11.8 | 192.6 | 192.6 | 192.6 | 0 |
| sessions.create | 2 | 88.6 | 539.3 | 539.3 | 539.3 | 0 |
| turn_complete | 1 | 1885.9 | 1885.9 | 1885.9 | 1885.9 | 0 |
| turns.answer | 3 | 24.0 | 72.8 | 72.8 | 72.8 | 1 |
| turns.get | 1 | 145.8 | 145.8 | 145.8 | 145.8 | 0 |
| turns.start | 2 | 101.2 | 165.3 | 165.3 | 165.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 399 | 1000 | PASS |
| loop_lag_p99_ms | warn | 399 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 2.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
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

### N = 2 (40.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 107 | 2.7 | 51.5 | 127.2 | 146.3 | 0 |
| jobs.list | 15 | 40.1 | 173.6 | 173.6 | 173.6 | 0 |
| sessions.create | 2 | 35.1 | 257.2 | 257.2 | 257.2 | 0 |
| turn_complete | 1 | 2193.0 | 2193.0 | 2193.0 | 2193.0 | 0 |
| turns.answer | 3 | 56.9 | 361.2 | 361.2 | 361.2 | 1 |
| turns.get | 1 | 103.9 | 103.9 | 103.9 | 103.9 | 0 |
| turns.start | 2 | 54.1 | 62.2 | 62.2 | 62.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 282 | 1000 | PASS |
| loop_lag_p99_ms | warn | 282 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

### N = 3 (40.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 108 | 3.0 | 99.7 | 202.3 | 298.6 | 0 |
| jobs.list | 17 | 45.7 | 257.0 | 257.0 | 257.0 | 0 |
| sessions.create | 2 | 61.3 | 451.0 | 451.0 | 451.0 | 0 |
| turn_complete | 1 | 3404.0 | 3404.0 | 3404.0 | 3404.0 | 0 |
| turns.answer | 2 | 154.6 | 423.5 | 423.5 | 423.5 | 1 |
| turns.get | 1 | 118.8 | 118.8 | 118.8 | 118.8 | 0 |
| turns.start | 2 | 92.7 | 115.4 | 115.4 | 115.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 324 | 1000 | PASS |
| loop_lag_p99_ms | warn | 324 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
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

### N = 4 (37.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 98 | 2.9 | 93.8 | 247.4 | 247.4 | 0 |
| jobs.list | 27 | 45.9 | 225.1 | 245.6 | 245.6 | 0 |
| sessions.create | 2 | 46.2 | 322.2 | 322.2 | 322.2 | 0 |
| turn_complete | 1 | 3699.6 | 3699.6 | 3699.6 | 3699.6 | 0 |
| turns.answer | 3 | 366.4 | 573.3 | 573.3 | 573.3 | 1 |
| turns.get | 1 | 96.8 | 96.8 | 96.8 | 96.8 | 0 |
| turns.start | 2 | 64.6 | 88.4 | 88.4 | 88.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 571 | 1000 | PASS |
| loop_lag_p99_ms | warn | 571 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 244 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.7 | 48 | PASS |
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

### N = 5 (40.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 3.0 | 130.1 | 309.1 | 309.1 | 0 |
| jobs.list | 25 | 44.0 | 265.1 | 312.8 | 312.8 | 0 |
| sessions.create | 2 | 49.4 | 386.6 | 386.6 | 386.6 | 0 |
| turn_complete | 1 | 4515.7 | 4515.7 | 4515.7 | 4515.7 | 0 |
| turns.answer | 3 | 99.4 | 1012.4 | 1012.4 | 1012.4 | 1 |
| turns.get | 1 | 85.6 | 85.6 | 85.6 | 85.6 | 0 |
| turns.start | 2 | 100.3 | 101.2 | 101.2 | 101.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 554 | 1000 | PASS |
| loop_lag_p99_ms | warn | 554 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.9 | 18 | PASS |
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

### N = 6 (40.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 3.1 | 129.4 | 400.5 | 400.5 | 0 |
| jobs.list | 26 | 66.7 | 249.8 | 305.6 | 305.6 | 0 |
| sessions.create | 2 | 46.6 | 285.9 | 285.9 | 285.9 | 0 |
| turn_complete | 1 | 4384.2 | 4384.2 | 4384.2 | 4384.2 | 0 |
| turns.answer | 4 | 186.2 | 955.3 | 955.3 | 955.3 | 2 |
| turns.get | 1 | 105.9 | 105.9 | 105.9 | 105.9 | 0 |
| turns.start | 2 | 60.9 | 74.8 | 74.8 | 74.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 585 | 1000 | PASS |
| loop_lag_p99_ms | warn | 585 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1469 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.7 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 7 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 3.0 | 193.1 | 507.5 | 507.5 | 0 |
| jobs.list | 28 | 54.5 | 186.7 | 193.3 | 193.3 | 0 |
| sessions.create | 2 | 57.1 | 327.9 | 327.9 | 327.9 | 0 |
| turn_complete | 1 | 4934.2 | 4934.2 | 4934.2 | 4934.2 | 0 |
| turns.answer | 3 | 55.6 | 139.7 | 139.7 | 139.7 | 1 |
| turns.get | 1 | 31.1 | 31.1 | 31.1 | 31.1 | 0 |
| turns.start | 2 | 52.6 | 95.7 | 95.7 | 95.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 552 | 1000 | PASS |
| loop_lag_p99_ms | warn | 552 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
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

### N = 8 (37.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 3.1 | 218.3 | 560.1 | 560.1 | 0 |
| jobs.list | 34 | 28.8 | 261.9 | 397.6 | 397.6 | 0 |
| sessions.create | 2 | 61.1 | 324.9 | 324.9 | 324.9 | 0 |
| turn_complete | 1 | 5323.8 | 5323.8 | 5323.8 | 5323.8 | 0 |
| turns.answer | 4 | 48.4 | 142.4 | 142.4 | 142.4 | 1 |
| turns.get | 1 | 37.1 | 37.1 | 37.1 | 37.1 | 0 |
| turns.start | 2 | 56.3 | 84.8 | 84.8 | 84.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 641 | 1000 | PASS |
| loop_lag_p99_ms | warn | 641 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1513 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 9 (40.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 83 | 3.7 | 191.8 | 585.4 | 585.4 | 0 |
| jobs.list | 34 | 49.0 | 229.8 | 341.6 | 341.6 | 0 |
| sessions.create | 2 | 45.7 | 338.8 | 338.8 | 338.8 | 0 |
| turn_complete | 1 | 6289.9 | 6289.9 | 6289.9 | 6289.9 | 0 |
| turns.answer | 4 | 65.9 | 144.3 | 144.3 | 144.3 | 1 |
| turns.get | 1 | 100.6 | 100.6 | 100.6 | 100.6 | 0 |
| turns.start | 2 | 55.5 | 88.8 | 88.8 | 88.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 731 | 1000 | PASS |
| loop_lag_p99_ms | warn | 731 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.9 | 18 | PASS |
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

### N = 10 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 69 | 36.4 | 287.7 | 521.4 | 521.4 | 0 |
| jobs.list | 35 | 84.3 | 336.2 | 490.2 | 490.2 | 0 |
| sessions.create | 2 | 47.3 | 806.5 | 806.5 | 806.5 | 0 |
| turn_complete | 1 | 7279.5 | 7279.5 | 7279.5 | 7279.5 | 0 |
| turns.answer | 4 | 70.5 | 145.5 | 145.5 | 145.5 | 1 |
| turns.get | 1 | 114.4 | 114.4 | 114.4 | 114.4 | 0 |
| turns.start | 2 | 76.4 | 93.9 | 93.9 | 93.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 661 | 1000 | PASS |
| loop_lag_p99_ms | warn | 661 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 282 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

### N = 11 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 71 | 14.0 | 212.7 | 599.5 | 599.5 | 0 |
| jobs.list | 36 | 83.4 | 311.1 | 477.4 | 477.4 | 0 |
| sessions.create | 2 | 64.7 | 417.9 | 417.9 | 417.9 | 0 |
| turn_complete | 1 | 7174.1 | 7174.1 | 7174.1 | 7174.1 | 0 |
| turns.answer | 4 | 118.6 | 461.4 | 461.4 | 461.4 | 1 |
| turns.get | 1 | 32.7 | 32.7 | 32.7 | 32.7 | 0 |
| turns.start | 2 | 63.3 | 130.6 | 130.6 | 130.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 690 | 1000 | PASS |
| loop_lag_p99_ms | warn | 690 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 18.2 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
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

### N = 12 (38.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 61 | 28.1 | 272.4 | 718.5 | 718.5 | 0 |
| jobs.list | 41 | 56.1 | 249.2 | 317.1 | 317.1 | 0 |
| sessions.create | 2 | 76.2 | 540.3 | 540.3 | 540.3 | 0 |
| turn_complete | 1 | 8412.0 | 8412.0 | 8412.0 | 8412.0 | 0 |
| turns.answer | 5 | 46.8 | 231.0 | 231.0 | 231.0 | 1 |
| turns.get | 1 | 36.9 | 36.9 | 36.9 | 36.9 | 0 |
| turns.start | 2 | 104.3 | 173.9 | 173.9 | 173.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 834 | 1000 | PASS |
| loop_lag_p99_ms | warn | 834 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 18.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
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
| 1 | PASS | - | 4714 | 1/1 | 372 | 399 | 399 | - | - | - | 8.8 |
| 2 | PASS | - | 5384 | 2/2 | 213 | 282 | 282 | - | - | - | 8.8 |
| 3 | PASS | - | 7234 | 3/3 | 250 | 324 | 324 | - | - | - | 9.0 |
| 4 | PASS | - | 9514 | 4/4 | 266 | 571 | 571 | - | - | - | 8.8 |
| 5 | PASS | - | 10168 | 5/5 | 245 | 554 | 554 | - | - | - | 8.8 |
| 6 | PASS | - | 10977 | 6/6 | 302 | 585 | 585 | - | - | 0 | 8.8 |
| 7 | PASS | - | 11165 | 7/7 | 240 | 552 | 552 | - | - | - | 8.8 |
| 8 | PASS | - | 12973 | 8/8 | 238 | 641 | 641 | - | - | 0 | 8.8 |
| 9 | PASS | - | 14056 | 9/9 | 332 | 731 | 731 | - | - | - | 8.8 |
| 10 | PASS | - | 16432 | 10/10 | 310 | 661 | 661 | - | - | - | 8.8 |
| 11 | PASS | - | 16360 | 11/11 | 272 | 690 | 690 | - | - | - | 8.8 |
| 12 | PASS | - | 18450 | 12/12 | 368 | 834 | 834 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 12. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 12 --seed 1 --step-duration 20 --name final-1 --report-dir C:/Users/U005345/AppData/Local/Temp/og/final/final1
```
