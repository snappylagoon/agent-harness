Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: base1

- Commit: 057f7593c
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x10-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2120.6 s
- Verdict: FAIL

## What could not be run

- R2 part not built: F children per lead: the `fanout` script has a fixed child count
- R2 part not built: the `deep_nest` script
- R3 part not built: a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)
- R4 part not built: a delete with held children, a held question and an open approval in one session
- R10 part not built: a `tools_mix` script that runs git through the bash tool

## Scenarios

## r1_sessions: Concurrent sessions

### N = 1 (33.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 50.5 | 50.5 | 50.5 | 50.5 | 0 |
| turns.start | 1 | 66.8 | 66.8 | 66.8 | 66.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 240 | 1000 | PASS |
| loop_lag_p99_ms | warn | 240 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.8 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 49.0 | 466.5 | 466.5 | 466.5 | 0 |
| turn_complete | 4 | 1593.3 | 16118.8 | 16118.8 | 16118.8 | 0 |
| turns.get | 4 | 85.5 | 96.8 | 96.8 | 96.8 | 0 |
| turns.start | 6 | 46.1 | 79.6 | 79.6 | 79.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 213 | 1000 | PASS |
| loop_lag_p99_ms | warn | 213 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1854 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (40.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 248.2 | 359.5 | 359.5 | 359.5 | 0 |
| turn_complete | 13 | 2545.8 | 4811.6 | 4811.6 | 4811.6 | 0 |
| turns.get | 13 | 61.9 | 100.7 | 100.7 | 100.7 | 0 |
| turns.start | 15 | 39.5 | 295.1 | 295.1 | 295.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2111 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 538.5 | 813.9 | 813.9 | 813.9 | 0 |
| turn_complete | 18 | 2749.2 | 7270.6 | 7270.6 | 7270.6 | 0 |
| turns.get | 18 | 64.8 | 171.8 | 171.8 | 171.8 | 0 |
| turns.start | 24 | 57.8 | 433.9 | 448.9 | 448.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 837 | 1000 | PASS |
| loop_lag_p99_ms | warn | 837 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3307 | 3000 | WARN |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (54.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 1332.5 | 2058.8 | 2058.8 | 2058.8 | 0 |
| turn_complete | 18 | 3001.2 | 14587.3 | 14587.3 | 14587.3 | 0 |
| turns.get | 18 | 58.0 | 243.0 | 243.0 | 243.0 | 0 |
| turns.start | 31 | 85.5 | 1356.7 | 1496.7 | 1496.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1473 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1473 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8.7 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1469 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 12 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 443.7 | 708.2 | 708.2 | 708.2 | 0 |
| turn_complete | 13 | 4026.5 | 10569.7 | 10569.7 | 10569.7 | 0 |
| turns.get | 13 | 78.4 | 332.2 | 332.2 | 332.2 | 0 |
| turns.start | 24 | 76.1 | 829.5 | 831.0 | 831.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 646 | 1000 | PASS |
| loop_lag_p99_ms | warn | 646 | 200 | WARN |
| loop_lag_lines_per_min | warn | 14.4 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2148 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 14 (37.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 953.2 | 1646.5 | 1646.5 | 1646.5 | 0 |
| turn_complete | 15 | 4548.8 | 8349.6 | 8349.6 | 8349.6 | 0 |
| turns.get | 15 | 56.5 | 147.3 | 147.3 | 147.3 | 0 |
| turns.start | 27 | 58.2 | 1251.7 | 1301.9 | 1301.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1451 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1451 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 440.6 | 708.6 | 708.6 | 708.6 | 0 |
| turn_complete | 17 | 3391.3 | 8997.9 | 8997.9 | 8997.9 | 0 |
| turns.get | 17 | 58.5 | 171.4 | 171.4 | 171.4 | 0 |
| turns.start | 29 | 51.5 | 488.7 | 545.7 | 545.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1040 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1040 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1881 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (39.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 497.5 | 754.8 | 754.8 | 754.8 | 0 |
| turn_complete | 21 | 3723.5 | 10862.5 | 11257.1 | 11257.1 | 0 |
| turns.get | 21 | 64.2 | 145.8 | 203.8 | 203.8 | 0 |
| turns.start | 32 | 75.3 | 1291.7 | 1292.8 | 1292.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 999 | 1000 | PASS |
| loop_lag_p99_ms | warn | 999 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 505.4 | 737.1 | 737.1 | 737.1 | 0 |
| turn_complete | 24 | 3164.1 | 14196.6 | 14216.1 | 14216.1 | 0 |
| turns.get | 24 | 76.5 | 203.0 | 209.6 | 209.6 | 0 |
| turns.start | 35 | 88.8 | 486.6 | 559.2 | 559.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1094 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1094 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 12 and N = 13 (flaky boundary): loop_lag_max_ms; largest passing N = 12

## r2_fanout: Sub-agent fan-out

### N = 1 (30 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 33 | 5.3 | 12.3 | 132.1 | 132.1 | 0 |
| sessions.create | 1 | 31.8 | 31.8 | 31.8 | 31.8 | 0 |
| turns.start | 1 | 69.0 | 69.0 | 69.0 | 69.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 174 | 4.5 | 53.3 | 161.3 | 235.3 | 0 |
| sessions.create | 4 | 254.4 | 360.0 | 360.0 | 360.0 | 0 |
| turn_complete | 2 | 14.7 | 9420.8 | 9420.8 | 9420.8 | 0 |
| turns.get | 2 | 24.6 | 67.9 | 67.9 | 67.9 | 0 |
| turns.start | 6 | 32.6 | 185.3 | 185.3 | 185.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 545 | 24.9 | 151.2 | 1911.6 | 2175.5 | 0 |
| sessions.create | 16 | 701.9 | 1390.6 | 1390.6 | 1390.6 | 0 |
| turn_complete | 12 | 23.8 | 5084.2 | 5084.2 | 5084.2 | 0 |
| turns.get | 12 | 14.1 | 114.3 | 114.3 | 114.3 | 0 |
| turns.start | 27 | 38.9 | 142.5 | 2170.8 | 2170.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2007 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2007 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2975 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 16: loop_lag_max_ms; largest passing N = 4

## r3_spam: Message spam

### N = 1 (32.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 32.0 | 32.0 | 32.0 | 32.0 | 0 |
| turns.cancel | 1 | 12.8 | 12.8 | 12.8 | 12.8 | 0 |
| turns.queue.list | 65 | 8.8 | 15.7 | 93.3 | 93.3 | 0 |
| turns.queue.move | 1 | 9.5 | 9.5 | 9.5 | 9.5 | 0 |
| turns.queue.withdraw | 1 | 13.2 | 13.2 | 13.2 | 13.2 | 0 |
| turns.start | 8 | 19.9 | 130.9 | 130.9 | 130.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 325.0 | 454.5 | 454.5 | 454.5 | 0 |
| turns.cancel | 4 | 30.2 | 101.2 | 101.2 | 101.2 | 0 |
| turns.queue.list | 234 | 7.6 | 158.8 | 377.2 | 402.2 | 0 |
| turns.queue.move | 5 | 85.0 | 146.1 | 146.1 | 146.1 | 0 |
| turns.queue.withdraw | 5 | 79.6 | 88.7 | 88.7 | 88.7 | 0 |
| turns.start | 40 | 27.7 | 417.4 | 461.4 | 461.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 487 | 1000 | PASS |
| loop_lag_p99_ms | warn | 487 | 200 | WARN |
| loop_lag_lines_per_min | warn | 3 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1044 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 1271.1 | 2325.8 | 2325.8 | 2325.8 | 0 |
| turns.cancel | 16 | 20.0 | 824.1 | 824.1 | 824.1 | 0 |
| turns.queue.list | 412 | 106.3 | 988.6 | 1012.0 | 1244.2 | 0 |
| turns.queue.move | 16 | 340.2 | 608.1 | 608.1 | 608.1 | 0 |
| turns.queue.withdraw | 16 | 379.4 | 951.8 | 951.8 | 951.8 | 0 |
| turns.start | 128 | 64.2 | 2819.3 | 3243.4 | 3259.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 3056 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 3056 | 200 | WARN |
| loop_lag_lines_per_min | warn | 22.8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 855 | 2000 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 857 | 1500 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10 (40.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 1577.8 | 2329.8 | 2329.8 | 2329.8 | 0 |
| turns.cancel | 10 | 24.3 | 540.3 | 540.3 | 540.3 | 0 |
| turns.queue.list | 388 | 66.9 | 311.2 | 534.8 | 578.6 | 0 |
| turns.queue.move | 10 | 201.4 | 390.0 | 390.0 | 390.0 | 0 |
| turns.queue.withdraw | 10 | 235.3 | 493.0 | 493.0 | 493.0 | 0 |
| turns.start | 80 | 130.7 | 1153.1 | 1662.8 | 1662.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1592 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1592 | 200 | WARN |
| loop_lag_lines_per_min | warn | 20.8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 495.3 | 689.6 | 689.6 | 689.6 | 0 |
| turns.cancel | 7 | 21.2 | 352.1 | 352.1 | 352.1 | 0 |
| turns.queue.list | 368 | 8.0 | 283.6 | 419.5 | 704.5 | 0 |
| turns.queue.move | 7 | 113.5 | 211.2 | 211.2 | 211.2 | 0 |
| turns.queue.withdraw | 7 | 163.6 | 359.1 | 359.1 | 359.1 | 0 |
| turns.start | 56 | 31.0 | 787.7 | 812.5 | 812.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1082 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1082 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1458 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 5 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 5 | 486.1 | 650.1 | 650.1 | 650.1 | 0 |
| turns.cancel | 5 | 26.2 | 124.1 | 124.1 | 124.1 | 0 |
| turns.queue.list | 281 | 8.3 | 122.3 | 348.8 | 356.0 | 0 |
| turns.queue.move | 5 | 115.8 | 157.7 | 157.7 | 157.7 | 0 |
| turns.queue.withdraw | 5 | 131.2 | 240.2 | 240.2 | 240.2 | 0 |
| turns.start | 40 | 40.2 | 726.5 | 743.4 | 743.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 670 | 1000 | PASS |
| loop_lag_p99_ms | warn | 670 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 528.0 | 716.6 | 716.6 | 716.6 | 0 |
| turns.cancel | 7 | 18.3 | 155.9 | 155.9 | 155.9 | 0 |
| turns.queue.list | 344 | 17.7 | 158.7 | 444.5 | 468.8 | 0 |
| turns.queue.move | 7 | 142.8 | 238.9 | 238.9 | 238.9 | 0 |
| turns.queue.withdraw | 7 | 181.1 | 417.1 | 417.1 | 417.1 | 0 |
| turns.start | 56 | 40.5 | 949.8 | 980.1 | 980.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 826 | 1000 | PASS |
| loop_lag_p99_ms | warn | 826 | 200 | WARN |
| loop_lag_lines_per_min | warn | 12.8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 539.9 | 740.2 | 740.2 | 740.2 | 0 |
| turns.cancel | 7 | 23.6 | 302.9 | 302.9 | 302.9 | 0 |
| turns.queue.list | 365 | 8.9 | 171.4 | 529.9 | 535.7 | 0 |
| turns.queue.move | 7 | 138.4 | 251.6 | 251.6 | 251.6 | 0 |
| turns.queue.withdraw | 7 | 199.4 | 365.5 | 365.5 | 365.5 | 0 |
| turns.start | 56 | 48.3 | 1036.2 | 1058.6 | 1058.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 927 | 1000 | PASS |
| loop_lag_p99_ms | warn | 927 | 200 | WARN |
| loop_lag_lines_per_min | warn | 10.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3316 | 3000 | WARN |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 5 and N = 7 (flaky boundary): loop_lag_max_ms; largest passing N = 5

## r4_queue_delete: Queue and delete spam

### N = 1 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 5 | 67.0 | 383.2 | 383.2 | 383.2 | 0 |
| sessions.delete | 2 | 101.3 | 3558.1 | 3558.1 | 3558.1 | 1 |
| turn_complete | 2 | 2190.3 | 17433.6 | 17433.6 | 17433.6 | 0 |
| turns.cancel | 1 | 35.6 | 35.6 | 35.6 | 35.6 | 0 |
| turns.get | 2 | 57.8 | 91.3 | 91.3 | 91.3 | 0 |
| turns.queue.list | 61 | 9.0 | 95.5 | 162.3 | 162.3 | 0 |
| turns.queue.move | 1 | 11.8 | 11.8 | 11.8 | 11.8 | 0 |
| turns.queue.withdraw | 1 | 29.7 | 29.7 | 29.7 | 29.7 | 0 |
| turns.start | 12 | 53.6 | 294.4 | 294.4 | 294.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 271 | 1000 | PASS |
| loop_lag_p99_ms | warn | 271 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 3468 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.1 | 0.5 | WARN |

### N = 2 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 39.1 | 384.1 | 384.1 | 384.1 | 0 |
| sessions.delete | 2 | 86.0 | 11708.8 | 11708.8 | 11708.8 | 1 |
| turn_complete | 5 | 2353.9 | 3922.0 | 3922.0 | 3922.0 | 0 |
| turns.cancel | 1 | 24.8 | 24.8 | 24.8 | 24.8 | 0 |
| turns.get | 5 | 67.5 | 185.9 | 185.9 | 185.9 | 0 |
| turns.queue.list | 60 | 9.1 | 82.6 | 390.4 | 390.4 | 0 |
| turns.queue.move | 1 | 13.7 | 13.7 | 13.7 | 13.7 | 0 |
| turns.queue.withdraw | 1 | 43.8 | 43.8 | 43.8 | 43.8 | 0 |
| turns.start | 16 | 42.3 | 272.9 | 272.9 | 272.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 466 | 1000 | PASS |
| loop_lag_p99_ms | warn | 466 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2071 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 11517 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 0.5 | WARN |

### N = 4 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 296.1 | 473.1 | 473.1 | 473.1 | 0 |
| turn_complete | 6 | 4502.9 | 18002.5 | 18002.5 | 18002.5 | 0 |
| turns.cancel | 1 | 17.6 | 17.6 | 17.6 | 17.6 | 0 |
| turns.get | 6 | 54.7 | 166.8 | 166.8 | 166.8 | 0 |
| turns.queue.list | 60 | 8.8 | 82.8 | 205.1 | 205.1 | 0 |
| turns.queue.move | 1 | 10.4 | 10.4 | 10.4 | 10.4 | 0 |
| turns.queue.withdraw | 1 | 22.2 | 22.2 | 22.2 | 22.2 | 0 |
| turns.start | 17 | 38.7 | 575.1 | 575.1 | 575.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 557 | 1000 | PASS |
| loop_lag_p99_ms | warn | 557 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1478 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 401.4 | 640.3 | 640.3 | 640.3 | 0 |
| turn_complete | 16 | 4120.5 | 7090.1 | 7090.1 | 7090.1 | 0 |
| turns.cancel | 1 | 24.1 | 24.1 | 24.1 | 24.1 | 0 |
| turns.get | 16 | 56.6 | 268.6 | 268.6 | 268.6 | 0 |
| turns.queue.list | 54 | 13.1 | 143.8 | 227.1 | 227.1 | 0 |
| turns.queue.move | 1 | 15.8 | 15.8 | 15.8 | 15.8 | 0 |
| turns.queue.withdraw | 1 | 22.7 | 22.7 | 22.7 | 22.7 | 0 |
| turns.start | 31 | 57.0 | 555.1 | 755.1 | 755.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1031 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1031 | 200 | WARN |
| loop_lag_lines_per_min | warn | 7.9 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3275 | 3000 | WARN |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 6 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 370.5 | 570.6 | 570.6 | 570.6 | 0 |
| turn_complete | 17 | 2536.5 | 6739.4 | 6739.4 | 6739.4 | 0 |
| turns.cancel | 1 | 21.4 | 21.4 | 21.4 | 21.4 | 0 |
| turns.get | 17 | 69.9 | 311.4 | 311.4 | 311.4 | 0 |
| turns.queue.list | 55 | 16.6 | 146.3 | 165.1 | 165.1 | 0 |
| turns.queue.move | 1 | 16.6 | 16.6 | 16.6 | 16.6 | 0 |
| turns.queue.withdraw | 1 | 26.2 | 26.2 | 26.2 | 26.2 | 0 |
| turns.start | 32 | 37.9 | 407.3 | 672.1 | 672.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 700 | 1000 | PASS |
| loop_lag_p99_ms | warn | 700 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2764 | 3000 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 9 | 506.3 | 713.5 | 713.5 | 713.5 | 0 |
| turn_complete | 16 | 3733.1 | 7042.7 | 7042.7 | 7042.7 | 0 |
| turns.cancel | 1 | 25.2 | 25.2 | 25.2 | 25.2 | 0 |
| turns.get | 16 | 60.3 | 203.4 | 203.4 | 203.4 | 0 |
| turns.queue.list | 55 | 16.3 | 104.4 | 167.0 | 167.0 | 0 |
| turns.queue.move | 1 | 13.1 | 13.1 | 13.1 | 13.1 | 0 |
| turns.queue.withdraw | 1 | 40.2 | 40.2 | 40.2 | 40.2 | 0 |
| turns.start | 30 | 46.3 | 1043.7 | 1082.8 | 1082.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 897 | 1000 | PASS |
| loop_lag_p99_ms | warn | 897 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1759 | 3000 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (52.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 967.6 | 1527.3 | 1527.3 | 1527.3 | 0 |
| turn_complete | 12 | 3172.0 | 7649.8 | 7649.8 | 7649.8 | 0 |
| turns.cancel | 1 | 23.0 | 23.0 | 23.0 | 23.0 | 0 |
| turns.get | 12 | 51.6 | 194.3 | 194.3 | 194.3 | 0 |
| turns.queue.list | 54 | 9.6 | 118.3 | 250.6 | 250.6 | 0 |
| turns.queue.move | 1 | 14.5 | 14.5 | 14.5 | 14.5 | 0 |
| turns.queue.withdraw | 1 | 32.5 | 32.5 | 32.5 | 32.5 | 0 |
| turns.start | 28 | 58.2 | 976.7 | 1105.2 | 1105.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 980 | 1000 | PASS |
| loop_lag_p99_ms | warn | 980 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 442.7 | 715.0 | 715.0 | 715.0 | 0 |
| turn_complete | 20 | 2728.4 | 6282.1 | 9222.0 | 9222.0 | 0 |
| turns.cancel | 1 | 30.4 | 30.4 | 30.4 | 30.4 | 0 |
| turns.get | 20 | 62.5 | 146.1 | 146.9 | 146.9 | 0 |
| turns.queue.list | 52 | 34.7 | 174.9 | 269.8 | 269.8 | 0 |
| turns.queue.move | 1 | 22.1 | 22.1 | 22.1 | 22.1 | 0 |
| turns.queue.withdraw | 1 | 23.1 | 23.1 | 23.1 | 23.1 | 0 |
| turns.start | 35 | 69.1 | 535.4 | 882.6 | 882.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 932 | 1000 | PASS |
| loop_lag_p99_ms | warn | 932 | 200 | WARN |
| loop_lag_lines_per_min | warn | 14.4 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 7 and N = 8 (flaky boundary): loop_lag_max_ms; largest passing N = 7

## r5_poll_storm: Poll storm

### N = 4 (46.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.9 | 12.4 | 17.1 | 17.1 | 0 |
| projects.create | 4 | 1260.4 | 2425.4 | 2425.4 | 2425.4 | 0 |
| projects.workspaces.create | 8 | 6536.9 | 7948.4 | 7948.4 | 7948.4 | 0 |
| sessions.list | 39 | 4.3 | 30.8 | 31.5 | 31.5 | 0 |
| sessions.transcript | 195 | 28.9 | 53.1 | 100.2 | 105.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 6917 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 2228 | 500 | WARN |
| slow_transaction_per_min | warn | 15.6 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2772 | 3000 | PASS |
| git_queue_queued_max | warn | 21 | 50 | PASS |
| slow_request_p99_ms | warn | 7930 | 1500 | WARN |
| read_p95_ms | warn | 30.8 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (44.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.9 | 25.3 | 25.9 | 25.9 | 0 |
| projects.create | 8 | 2398.9 | 4735.0 | 4735.0 | 4735.0 | 0 |
| projects.workspaces.create | 8 | 10424.6 | 12581.4 | 12581.4 | 12581.4 | 0 |
| sessions.list | 39 | 4.4 | 47.5 | 51.0 | 51.0 | 0 |
| sessions.transcript | 195 | 26.7 | 54.8 | 101.1 | 108.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 7586 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 3802 | 500 | WARN |
| slow_transaction_per_min | warn | 22.9 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 12561 | 1500 | WARN |
| read_p95_ms | warn | 47.5 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.4 | 19.4 | 40.1 | 40.1 | 0 |
| projects.create | 16 | 4860.3 | 9496.7 | 9496.7 | 9496.7 | 0 |
| sessions.list | 40 | 4.1 | 24.4 | 47.2 | 47.2 | 0 |
| sessions.transcript | 202 | 24.7 | 48.5 | 84.8 | 133.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 13192 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1245 | 500 | WARN |
| slow_transaction_per_min | warn | 36.6 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 9461 | 1500 | WARN |
| read_p95_ms | warn | 24.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 32 (53.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.2 | 24.4 | 37.0 | 37.0 | 0 |
| projects.create | 32 | 9763.0 | 15062.5 | 15228.8 | 15228.8 | 6 |
| projects.workspaces.create | 2 | 15018.5 | 15056.1 | 15056.1 | 15056.1 | 2 |
| sessions.list | 40 | 7.1 | 40.0 | 43.7 | 43.7 | 0 |
| sessions.transcript | 203 | 25.1 | 56.2 | 87.6 | 161.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 8 | 0 | FAIL |
| lease_wait_max_ms | warn | 15005 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1103 | 500 | WARN |
| slow_transaction_per_min | warn | 33.8 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15178 | 1500 | WARN |
| read_p95_ms | warn | 40.0 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 8 | 0 | FAIL |
| error_rate_pct | warn | 2.5 | 0.5 | WARN |

### N = 24 (46.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 22.0 | 42.1 | 42.1 | 0 |
| projects.create | 24 | 6942.3 | 13532.2 | 14072.2 | 14072.2 | 0 |
| projects.workspaces.create | 2 | 15029.9 | 15055.9 | 15055.9 | 15055.9 | 2 |
| sessions.list | 41 | 6.9 | 44.6 | 83.1 | 83.1 | 0 |
| sessions.transcript | 205 | 22.8 | 55.7 | 69.6 | 119.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 2 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1105 | 500 | WARN |
| slow_transaction_per_min | warn | 37.3 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15005 | 1500 | WARN |
| read_p95_ms | warn | 44.6 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 2 | 0 | FAIL |
| error_rate_pct | warn | 0.6 | 0.5 | WARN |

### N = 20 (45.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.4 | 35.5 | 41.6 | 41.6 | 0 |
| projects.create | 20 | 6379.9 | 11618.4 | 12113.8 | 12113.8 | 0 |
| sessions.list | 39 | 4.4 | 58.4 | 59.2 | 59.2 | 0 |
| sessions.transcript | 196 | 25.3 | 64.3 | 109.1 | 146.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14024 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1162 | 500 | WARN |
| slow_transaction_per_min | warn | 35.4 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 12084 | 1500 | WARN |
| read_p95_ms | warn | 58.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 22 (49 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 38 | 3.4 | 28.7 | 32.6 | 32.6 | 0 |
| projects.create | 22 | 11903.4 | 15052.5 | 15694.4 | 15694.4 | 7 |
| projects.workspaces.create | 1 | 15100.5 | 15100.5 | 15100.5 | 15100.5 | 1 |
| sessions.list | 38 | 5.9 | 53.0 | 172.9 | 172.9 | 0 |
| sessions.transcript | 190 | 26.6 | 97.9 | 206.4 | 211.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 202 | 1000 | PASS |
| loop_lag_p99_ms | warn | 202 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.2 | 5 | PASS |
| lease_wait_timeouts | fail | 8 | 0 | FAIL |
| lease_wait_max_ms | warn | 15003 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1471 | 500 | WARN |
| slow_transaction_per_min | warn | 20.8 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15652 | 1500 | WARN |
| read_p95_ms | warn | 53.0 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 8 | 0 | FAIL |
| error_rate_pct | warn | 2.8 | 0.5 | WARN |

### N = 22 (43.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.3 | 34.6 | 36.1 | 36.1 | 0 |
| projects.create | 22 | 6824.3 | 12829.9 | 13389.3 | 13389.3 | 0 |
| projects.workspaces.create | 1 | 15092.4 | 15092.4 | 15092.4 | 15092.4 | 1 |
| sessions.list | 39 | 3.8 | 30.4 | 54.6 | 54.6 | 0 |
| sessions.transcript | 198 | 25.6 | 55.1 | 110.5 | 127.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15002 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1256 | 500 | WARN |
| slow_transaction_per_min | warn | 36.9 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15006 | 1500 | WARN |
| read_p95_ms | warn | 30.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 0.5 | PASS |

### N = 22 (43.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.4 | 22.3 | 32.0 | 32.0 | 0 |
| projects.create | 22 | 6893.2 | 12560.5 | 13134.1 | 13134.1 | 0 |
| sessions.list | 41 | 4.3 | 23.9 | 48.4 | 48.4 | 0 |
| sessions.transcript | 205 | 24.5 | 51.8 | 75.6 | 118.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14534 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1065 | 500 | WARN |
| slow_transaction_per_min | warn | 38.4 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 13096 | 1500 | WARN |
| read_p95_ms | warn | 23.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 20 and N = 22 (flaky boundary): lease_wait_timeouts; largest passing N = 20

## r7_transcripts: Long transcripts

### N = 1000 (27.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.2 | 41.8 | 58.0 | 58.0 | 0 |
| sessions.list | 78 | 4.8 | 37.5 | 46.4 | 46.4 | 0 |
| sessions.transcript | 390 | 24.1 | 63.6 | 95.8 | 128.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 37.5 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2000 (34.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 81 | 2.6 | 25.6 | 43.6 | 43.6 | 0 |
| sessions.list | 81 | 3.5 | 24.3 | 33.6 | 33.6 | 0 |
| sessions.transcript | 405 | 22.3 | 51.1 | 71.7 | 118.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 24.3 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 5000 (74.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 79 | 3.0 | 27.5 | 51.5 | 51.5 | 0 |
| sessions.list | 79 | 3.7 | 40.2 | 47.4 | 47.4 | 0 |
| sessions.transcript | 395 | 23.7 | 67.4 | 102.8 | 133.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 40.2 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10000 (204.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.3 | 32.3 | 43.0 | 43.0 | 0 |
| sessions.list | 78 | 3.9 | 48.6 | 82.4 | 82.4 | 0 |
| sessions.transcript | 390 | 25.1 | 72.1 | 104.5 | 140.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 48.6 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (42.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1142.7 | 2351.8 | 2351.8 | 2351.8 | 0 |
| projects.workspaces.create | 12 | 4838.1 | 8146.1 | 8146.1 | 8146.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 7156 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 2938 | 500 | WARN |
| slow_transaction_per_min | warn | 22.4 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 8058 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 20000 (193.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1157.2 | 2345.3 | 2345.3 | 2345.3 | 0 |
| projects.workspaces.create | 3 | 15044.7 | 15058.2 | 15058.2 | 15058.2 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 4 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 2000 | WARN |
| lease_held_max_ms | warn | 5001 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 589 | 500 | WARN |
| slow_transaction_per_min | warn | 1.2 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15004 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 0.5 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks between N = 12 and N = 13 (flaky boundary): loop_lag_max_ms; largest passing N = 12. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 16: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks between N = 5 and N = 7 (flaky boundary): loop_lag_max_ms; largest passing N = 5. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks between N = 7 and N = 8 (flaky boundary): loop_lag_max_ms; largest passing N = 7. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks between N = 20 and N = 22 (flaky boundary): lease_wait_timeouts; largest passing N = 20. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:/Users/user/AppData/Local/Temp/x10-reports --name base1
```
