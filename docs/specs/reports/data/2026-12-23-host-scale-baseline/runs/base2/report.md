Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: base2

- Commit: b07749683
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x10-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2002.5 s
- Verdict: FAIL

## What could not be run

- R2 part not built: F children per lead: the `fanout` script has a fixed child count
- R2 part not built: the `deep_nest` script
- R3 part not built: a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)
- R4 part not built: a delete with held children, a held question and an open approval in one session
- R10 part not built: a `tools_mix` script that runs git through the bash tool

## Scenarios

## r1_sessions: Concurrent sessions

### N = 1 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 53.4 | 53.4 | 53.4 | 53.4 | 0 |
| turn_complete | 4 | 2648.8 | 3172.9 | 3172.9 | 3172.9 | 0 |
| turns.get | 4 | 92.3 | 130.8 | 130.8 | 130.8 | 0 |
| turns.start | 4 | 64.5 | 92.4 | 92.4 | 92.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 285 | 1000 | PASS |
| loop_lag_p99_ms | warn | 285 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2606 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2 (40.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 37.5 | 328.7 | 328.7 | 328.7 | 0 |
| turn_complete | 6 | 2252.5 | 5339.4 | 5339.4 | 5339.4 | 0 |
| turns.get | 6 | 76.0 | 120.3 | 120.3 | 120.3 | 0 |
| turns.start | 8 | 47.3 | 286.1 | 286.1 | 286.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 219 | 1000 | PASS |
| loop_lag_p99_ms | warn | 219 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2048 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 409.3 | 545.7 | 545.7 | 545.7 | 0 |
| turn_complete | 6 | 2700.5 | 16797.4 | 16797.4 | 16797.4 | 0 |
| turns.get | 6 | 65.6 | 140.0 | 140.0 | 140.0 | 0 |
| turns.start | 10 | 47.6 | 193.3 | 193.3 | 193.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2600 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 410.7 | 578.1 | 578.1 | 578.1 | 0 |
| turn_complete | 20 | 2909.2 | 7965.0 | 9838.8 | 9838.8 | 0 |
| turns.get | 20 | 67.2 | 164.3 | 181.5 | 181.5 | 0 |
| turns.start | 26 | 47.7 | 257.2 | 344.1 | 344.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 729 | 1000 | PASS |
| loop_lag_p99_ms | warn | 729 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.4 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3052 | 3000 | WARN |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 736.0 | 1098.3 | 1098.3 | 1098.3 | 0 |
| turn_complete | 19 | 3597.7 | 12081.3 | 12081.3 | 12081.3 | 0 |
| turns.get | 19 | 55.9 | 197.1 | 197.1 | 197.1 | 0 |
| turns.start | 35 | 61.6 | 810.7 | 824.2 | 824.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1614 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1614 | 200 | WARN |
| loop_lag_lines_per_min | warn | 7.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3214 | 3000 | WARN |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 12 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 504.7 | 805.7 | 805.7 | 805.7 | 0 |
| turn_complete | 23 | 3014.3 | 9959.0 | 10018.6 | 10018.6 | 0 |
| turns.get | 23 | 61.0 | 303.1 | 355.5 | 355.5 | 0 |
| turns.start | 34 | 86.9 | 993.6 | 1005.1 | 1005.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 956 | 1000 | PASS |
| loop_lag_p99_ms | warn | 956 | 200 | WARN |
| loop_lag_lines_per_min | warn | 15 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1237 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 14 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 511.4 | 845.4 | 845.4 | 845.4 | 0 |
| turn_complete | 20 | 3414.2 | 12236.8 | 12602.9 | 12602.9 | 0 |
| turns.get | 20 | 55.9 | 119.3 | 132.4 | 132.4 | 0 |
| turns.start | 32 | 55.5 | 883.2 | 884.0 | 884.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 756 | 1000 | PASS |
| loop_lag_p99_ms | warn | 756 | 200 | WARN |
| loop_lag_lines_per_min | warn | 12.8 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 15 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 701.0 | 987.8 | 987.8 | 987.8 | 0 |
| turn_complete | 17 | 3174.4 | 8918.8 | 8918.8 | 8918.8 | 0 |
| turns.get | 17 | 66.8 | 164.2 | 164.2 | 164.2 | 0 |
| turns.start | 29 | 51.0 | 810.1 | 830.2 | 830.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1459 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1459 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2352 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 15 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 680.3 | 957.5 | 957.5 | 957.5 | 0 |
| turn_complete | 8 | 2864.2 | 9893.2 | 9893.2 | 9893.2 | 0 |
| turns.get | 8 | 60.8 | 159.1 | 159.1 | 159.1 | 0 |
| turns.start | 23 | 46.5 | 759.0 | 779.5 | 779.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1401 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1401 | 200 | WARN |
| loop_lag_lines_per_min | warn | 3.2 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 15 (39.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 746.3 | 1043.8 | 1043.8 | 1043.8 | 0 |
| turn_complete | 21 | 3949.4 | 9188.5 | 9201.9 | 9201.9 | 0 |
| turns.get | 21 | 54.7 | 165.3 | 168.6 | 168.6 | 0 |
| turns.start | 35 | 47.1 | 808.9 | 840.9 | 840.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1417 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1417 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1118 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 15: loop_lag_max_ms; largest passing N = 14

## r2_fanout: Sub-agent fan-out

### N = 1 (34.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 32 | 7.0 | 11.3 | 160.9 | 160.9 | 0 |
| sessions.create | 1 | 38.4 | 38.4 | 38.4 | 38.4 | 0 |
| turns.start | 1 | 68.5 | 68.5 | 68.5 | 68.5 | 0 |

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

### N = 4 (38.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 153 | 6.1 | 159.6 | 515.2 | 583.9 | 0 |
| sessions.create | 4 | 287.4 | 403.8 | 403.8 | 403.8 | 0 |
| turn_complete | 2 | 9.4 | 14.7 | 14.7 | 14.7 | 0 |
| turns.get | 2 | 11.4 | 32.3 | 32.3 | 32.3 | 0 |
| turns.start | 6 | 36.9 | 546.4 | 546.4 | 546.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 431 | 1000 | PASS |
| loop_lag_p99_ms | warn | 431 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1097 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 449 | 50.2 | 314.1 | 2705.9 | 3318.4 | 0 |
| sessions.create | 16 | 1623.7 | 2800.9 | 2800.9 | 2800.9 | 0 |
| turn_complete | 17 | 1639.3 | 9051.9 | 9051.9 | 9051.9 | 0 |
| turns.get | 17 | 55.0 | 198.8 | 198.8 | 198.8 | 0 |
| turns.start | 27 | 58.0 | 174.1 | 3358.1 | 3358.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2354 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2354 | 200 | WARN |
| loop_lag_lines_per_min | warn | 13.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 16: loop_lag_max_ms; largest passing N = 4

## r3_spam: Message spam

### N = 1 (32.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 42.9 | 42.9 | 42.9 | 42.9 | 0 |
| turns.cancel | 1 | 34.7 | 34.7 | 34.7 | 34.7 | 0 |
| turns.queue.list | 63 | 10.1 | 22.5 | 177.5 | 177.5 | 0 |
| turns.queue.move | 1 | 15.8 | 15.8 | 15.8 | 15.8 | 0 |
| turns.queue.withdraw | 1 | 28.3 | 28.3 | 28.3 | 28.3 | 0 |
| turns.start | 8 | 49.2 | 190.6 | 190.6 | 190.6 | 0 |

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

### N = 4 (54.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 802.0 | 1232.2 | 1232.2 | 1232.2 | 0 |
| turns.cancel | 4 | 29.5 | 100.7 | 100.7 | 100.7 | 0 |
| turns.queue.list | 214 | 8.4 | 124.9 | 279.6 | 425.1 | 0 |
| turns.queue.move | 4 | 96.5 | 153.3 | 153.3 | 153.3 | 0 |
| turns.queue.withdraw | 4 | 118.7 | 232.6 | 232.6 | 232.6 | 0 |
| turns.start | 32 | 90.9 | 1229.7 | 1304.1 | 1304.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1166 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1166 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.4 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1463 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2 (38.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 44.8 | 706.1 | 706.1 | 706.1 | 0 |
| turns.cancel | 2 | 29.1 | 53.6 | 53.6 | 53.6 | 0 |
| turns.queue.list | 122 | 7.8 | 43.5 | 117.8 | 160.2 | 0 |
| turns.queue.move | 2 | 31.2 | 90.2 | 90.2 | 90.2 | 0 |
| turns.queue.withdraw | 2 | 36.0 | 102.7 | 102.7 | 102.7 | 0 |
| turns.start | 16 | 82.9 | 265.3 | 265.3 | 265.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 246 | 1000 | PASS |
| loop_lag_p99_ms | warn | 246 | 200 | WARN |
| loop_lag_lines_per_min | warn | 3.1 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 3 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 3 | 470.9 | 581.8 | 581.8 | 581.8 | 0 |
| turns.cancel | 3 | 28.9 | 57.6 | 57.6 | 57.6 | 0 |
| turns.queue.list | 180 | 7.6 | 105.7 | 171.9 | 175.3 | 0 |
| turns.queue.move | 3 | 76.0 | 87.9 | 87.9 | 87.9 | 0 |
| turns.queue.withdraw | 3 | 63.9 | 188.2 | 188.2 | 188.2 | 0 |
| turns.start | 24 | 73.8 | 197.4 | 225.1 | 225.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 220 | 1000 | PASS |
| loop_lag_p99_ms | warn | 220 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 557.8 | 759.8 | 759.8 | 759.8 | 0 |
| turns.cancel | 4 | 34.4 | 81.8 | 81.8 | 81.8 | 0 |
| turns.queue.list | 229 | 8.5 | 154.2 | 192.2 | 255.7 | 0 |
| turns.queue.move | 4 | 105.6 | 141.2 | 141.2 | 141.2 | 0 |
| turns.queue.withdraw | 4 | 79.0 | 254.3 | 254.3 | 254.3 | 0 |
| turns.start | 32 | 42.8 | 579.2 | 599.5 | 599.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 480 | 1000 | PASS |
| loop_lag_p99_ms | warn | 480 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (38 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 368.1 | 527.7 | 527.7 | 527.7 | 0 |
| turns.cancel | 4 | 29.3 | 86.9 | 86.9 | 86.9 | 0 |
| turns.queue.list | 221 | 8.4 | 131.4 | 285.4 | 295.3 | 0 |
| turns.queue.move | 5 | 97.2 | 133.0 | 133.0 | 133.0 | 0 |
| turns.queue.withdraw | 5 | 97.9 | 237.2 | 237.2 | 237.2 | 0 |
| turns.start | 40 | 32.4 | 877.1 | 894.4 | 894.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 844 | 1000 | PASS |
| loop_lag_p99_ms | warn | 844 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.3 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1193 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 3 and N = 4 (flaky boundary): loop_lag_max_ms; largest passing N = 3

## r4_queue_delete: Queue and delete spam

### N = 1 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 5 | 43.4 | 422.2 | 422.2 | 422.2 | 0 |
| sessions.delete | 2 | 92.8 | 8731.6 | 8731.6 | 8731.6 | 1 |
| turn_complete | 5 | 1430.2 | 3209.4 | 3209.4 | 3209.4 | 0 |
| turns.cancel | 1 | 28.2 | 28.2 | 28.2 | 28.2 | 0 |
| turns.get | 5 | 57.8 | 110.0 | 110.0 | 110.0 | 0 |
| turns.queue.list | 61 | 9.1 | 94.0 | 263.9 | 263.9 | 0 |
| turns.queue.move | 1 | 12.6 | 12.6 | 12.6 | 12.6 | 0 |
| turns.queue.withdraw | 1 | 62.4 | 62.4 | 62.4 | 62.4 | 0 |
| turns.start | 15 | 45.0 | 153.0 | 153.0 | 153.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 269 | 1000 | PASS |
| loop_lag_p99_ms | warn | 269 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 8715 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 0.5 | WARN |

### N = 2 (39.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 466.7 | 600.3 | 600.3 | 600.3 | 0 |
| turn_complete | 6 | 3239.9 | 5177.0 | 5177.0 | 5177.0 | 0 |
| turns.cancel | 1 | 33.5 | 33.5 | 33.5 | 33.5 | 0 |
| turns.get | 6 | 57.2 | 235.4 | 235.4 | 235.4 | 0 |
| turns.queue.list | 59 | 8.6 | 137.2 | 199.3 | 199.3 | 0 |
| turns.queue.move | 1 | 14.9 | 14.9 | 14.9 | 14.9 | 0 |
| turns.queue.withdraw | 1 | 44.4 | 44.4 | 44.4 | 44.4 | 0 |
| turns.start | 16 | 40.4 | 377.7 | 377.7 | 377.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 386 | 1000 | PASS |
| loop_lag_p99_ms | warn | 386 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2104 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 320.9 | 498.7 | 498.7 | 498.7 | 0 |
| turn_complete | 11 | 3560.3 | 6535.1 | 6535.1 | 6535.1 | 0 |
| turns.cancel | 1 | 25.2 | 25.2 | 25.2 | 25.2 | 0 |
| turns.get | 11 | 59.8 | 144.2 | 144.2 | 144.2 | 0 |
| turns.queue.list | 59 | 9.0 | 96.9 | 118.2 | 118.2 | 0 |
| turns.queue.move | 1 | 10.8 | 10.8 | 10.8 | 10.8 | 0 |
| turns.queue.withdraw | 1 | 25.7 | 25.7 | 25.7 | 25.7 | 0 |
| turns.start | 22 | 41.5 | 524.9 | 550.6 | 550.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 425 | 1000 | PASS |
| loop_lag_p99_ms | warn | 425 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2271 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 439.0 | 742.0 | 742.0 | 742.0 | 0 |
| turn_complete | 12 | 4012.2 | 8818.5 | 8818.5 | 8818.5 | 0 |
| turns.cancel | 1 | 31.1 | 31.1 | 31.1 | 31.1 | 0 |
| turns.get | 12 | 81.7 | 217.8 | 217.8 | 217.8 | 0 |
| turns.queue.list | 51 | 18.2 | 183.2 | 208.5 | 208.5 | 0 |
| turns.queue.move | 1 | 16.3 | 16.3 | 16.3 | 16.3 | 0 |
| turns.queue.withdraw | 1 | 30.3 | 30.3 | 30.3 | 30.3 | 0 |
| turns.start | 27 | 44.6 | 1242.5 | 1303.2 | 1303.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1188 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1188 | 200 | WARN |
| loop_lag_lines_per_min | warn | 8.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2033 | 3000 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 6 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 464.7 | 709.9 | 709.9 | 709.9 | 0 |
| turn_complete | 11 | 2567.2 | 5932.9 | 5932.9 | 5932.9 | 0 |
| turns.cancel | 1 | 28.9 | 28.9 | 28.9 | 28.9 | 0 |
| turns.get | 11 | 62.9 | 125.5 | 125.5 | 125.5 | 0 |
| turns.queue.list | 55 | 10.5 | 159.9 | 213.2 | 213.2 | 0 |
| turns.queue.move | 1 | 14.6 | 14.6 | 14.6 | 14.6 | 0 |
| turns.queue.withdraw | 1 | 24.9 | 24.9 | 24.9 | 24.9 | 0 |
| turns.start | 26 | 46.2 | 1112.3 | 1113.5 | 1113.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 969 | 1000 | PASS |
| loop_lag_p99_ms | warn | 969 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2429 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 9 | 440.6 | 632.8 | 632.8 | 632.8 | 0 |
| turn_complete | 10 | 2837.2 | 6187.4 | 6187.4 | 6187.4 | 0 |
| turns.cancel | 1 | 24.8 | 24.8 | 24.8 | 24.8 | 0 |
| turns.get | 10 | 62.3 | 96.0 | 96.0 | 96.0 | 0 |
| turns.queue.list | 59 | 9.6 | 76.9 | 80.3 | 80.3 | 0 |
| turns.queue.move | 1 | 12.4 | 12.4 | 12.4 | 12.4 | 0 |
| turns.queue.withdraw | 1 | 28.6 | 28.6 | 28.6 | 28.6 | 0 |
| turns.start | 24 | 37.6 | 435.1 | 866.4 | 866.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 895 | 1000 | PASS |
| loop_lag_p99_ms | warn | 895 | 200 | WARN |
| loop_lag_lines_per_min | warn | 3.0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1795 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 416.7 | 710.8 | 710.8 | 710.8 | 0 |
| turn_complete | 17 | 3614.1 | 10349.4 | 10349.4 | 10349.4 | 0 |
| turns.cancel | 1 | 30.9 | 30.9 | 30.9 | 30.9 | 0 |
| turns.get | 16 | 73.0 | 210.2 | 210.2 | 210.2 | 0 |
| turns.queue.list | 51 | 35.8 | 156.0 | 270.7 | 270.7 | 0 |
| turns.queue.move | 1 | 13.4 | 13.4 | 13.4 | 13.4 | 0 |
| turns.queue.withdraw | 1 | 59.6 | 59.6 | 59.6 | 59.6 | 0 |
| turns.start | 31 | 45.4 | 1182.3 | 1203.1 | 1203.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 923 | 1000 | PASS |
| loop_lag_p99_ms | warn | 923 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1571 | 3000 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 446.3 | 750.4 | 750.4 | 750.4 | 0 |
| turn_complete | 14 | 2859.0 | 9393.4 | 9393.4 | 9393.4 | 0 |
| turns.cancel | 1 | 28.3 | 28.3 | 28.3 | 28.3 | 0 |
| turns.get | 14 | 62.2 | 214.1 | 214.1 | 214.1 | 0 |
| turns.queue.list | 53 | 32.4 | 114.1 | 170.9 | 170.9 | 0 |
| turns.queue.move | 1 | 12.4 | 12.4 | 12.4 | 12.4 | 0 |
| turns.queue.withdraw | 1 | 38.0 | 38.0 | 38.0 | 38.0 | 0 |
| turns.start | 30 | 45.4 | 1157.2 | 1170.1 | 1170.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 951 | 1000 | PASS |
| loop_lag_p99_ms | warn | 951 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.4 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 7 and N = 8 (flaky boundary): loop_lag_max_ms; largest passing N = 7

## r5_poll_storm: Poll storm

### N = 4 (46.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 38 | 4.4 | 34.1 | 35.7 | 35.7 | 0 |
| projects.create | 4 | 1459.7 | 2688.5 | 2688.5 | 2688.5 | 0 |
| projects.workspaces.create | 8 | 7109.1 | 8074.6 | 8074.6 | 8074.6 | 0 |
| sessions.list | 38 | 7.8 | 55.1 | 98.2 | 98.2 | 0 |
| sessions.transcript | 190 | 31.2 | 71.8 | 117.1 | 145.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 7040 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 3618 | 500 | WARN |
| slow_transaction_per_min | warn | 16.7 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 8007 | 1500 | WARN |
| read_p95_ms | warn | 55.1 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (46.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.9 | 35.2 | 40.1 | 40.1 | 0 |
| projects.create | 8 | 2967.1 | 5541.2 | 5541.2 | 5541.2 | 0 |
| projects.workspaces.create | 8 | 11041.3 | 13704.7 | 13704.7 | 13704.7 | 0 |
| sessions.list | 39 | 7.9 | 24.4 | 50.9 | 50.9 | 0 |
| sessions.transcript | 195 | 28.7 | 76.3 | 146.1 | 165.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 7975 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 3763 | 500 | WARN |
| slow_transaction_per_min | warn | 22.0 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 13654 | 1500 | WARN |
| read_p95_ms | warn | 24.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (48.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 38 | 4.2 | 31.1 | 34.6 | 34.6 | 0 |
| projects.create | 16 | 6634.6 | 13545.7 | 13545.7 | 13545.7 | 0 |
| projects.workspaces.create | 1 | 15068.2 | 15068.2 | 15068.2 | 15068.2 | 1 |
| sessions.list | 38 | 4.4 | 35.9 | 36.3 | 36.3 | 0 |
| sessions.transcript | 194 | 30.5 | 83.6 | 157.1 | 286.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 206 | 1000 | PASS |
| loop_lag_p99_ms | warn | 206 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.2 | 5 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15002 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1627 | 500 | WARN |
| slow_transaction_per_min | warn | 26.1 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15006 | 1500 | WARN |
| read_p95_ms | warn | 35.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 0.5 | PASS |

### N = 12 (53.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.7 | 24.8 | 26.0 | 26.0 | 0 |
| projects.create | 12 | 3922.9 | 7619.5 | 7619.5 | 7619.5 | 0 |
| sessions.list | 39 | 4.9 | 45.7 | 68.0 | 68.0 | 0 |
| sessions.transcript | 195 | 26.9 | 72.2 | 155.0 | 194.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 11945 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1235 | 500 | WARN |
| slow_transaction_per_min | warn | 25.7 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 7586 | 1500 | WARN |
| read_p95_ms | warn | 45.7 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 14 (38.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.4 | 12.6 | 53.0 | 53.0 | 0 |
| projects.create | 14 | 4709.4 | 9034.4 | 9034.4 | 9034.4 | 0 |
| sessions.list | 40 | 4.0 | 17.8 | 25.0 | 25.0 | 0 |
| sessions.transcript | 201 | 24.6 | 53.5 | 87.7 | 126.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 12189 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1153 | 500 | WARN |
| slow_transaction_per_min | warn | 37.2 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 8998 | 1500 | WARN |
| read_p95_ms | warn | 17.8 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 15 (41.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.6 | 23.4 | 39.7 | 39.7 | 0 |
| projects.create | 15 | 4674.7 | 8820.4 | 8820.4 | 8820.4 | 0 |
| sessions.list | 39 | 3.8 | 32.1 | 48.2 | 48.2 | 0 |
| sessions.transcript | 200 | 25.5 | 54.6 | 97.5 | 123.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 12978 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1332 | 500 | WARN |
| slow_transaction_per_min | warn | 34.7 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 8790 | 1500 | WARN |
| read_p95_ms | warn | 32.1 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.7 | 24.0 | 34.1 | 34.1 | 0 |
| projects.create | 16 | 4818.6 | 10101.2 | 10101.2 | 10101.2 | 0 |
| sessions.list | 39 | 4.6 | 46.3 | 54.5 | 54.5 | 0 |
| sessions.transcript | 196 | 26.3 | 50.6 | 95.4 | 117.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 13697 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1236 | 500 | WARN |
| slow_transaction_per_min | warn | 36 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 10076 | 1500 | WARN |
| read_p95_ms | warn | 46.3 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (45.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.8 | 27.2 | 56.3 | 56.3 | 0 |
| projects.create | 16 | 5389.6 | 10537.1 | 10537.1 | 10537.1 | 0 |
| sessions.list | 39 | 5.0 | 38.2 | 41.4 | 41.4 | 0 |
| sessions.transcript | 195 | 29.3 | 66.9 | 103.5 | 129.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 12901 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1114 | 500 | WARN |
| slow_transaction_per_min | warn | 32.9 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 10503 | 1500 | WARN |
| read_p95_ms | warn | 38.2 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks between N = 15 and N = 16 (flaky boundary): lease_wait_timeouts; largest passing N = 15

## r7_transcripts: Long transcripts

### N = 1000 (44.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 76 | 3.8 | 48.8 | 86.6 | 86.6 | 0 |
| sessions.list | 76 | 4.4 | 66.5 | 96.3 | 96.3 | 0 |
| sessions.transcript | 383 | 25.8 | 92.4 | 194.4 | 350.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 66.5 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2000 (35.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.4 | 48.6 | 69.4 | 69.4 | 0 |
| sessions.list | 78 | 4.3 | 37.9 | 52.4 | 52.4 | 0 |
| sessions.transcript | 390 | 25.0 | 77.1 | 118.0 | 145.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 37.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 5000 (75 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 80 | 3.2 | 28.2 | 54.8 | 54.8 | 0 |
| sessions.list | 80 | 3.8 | 35.4 | 51.1 | 51.1 | 0 |
| sessions.transcript | 404 | 23.9 | 51.9 | 82.9 | 112.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 35.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10000 (201.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.5 | 43.5 | 46.7 | 46.7 | 0 |
| sessions.list | 78 | 4.9 | 39.7 | 67.5 | 67.5 | 0 |
| sessions.transcript | 390 | 26.3 | 72.6 | 105.1 | 129.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 39.7 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (42 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1139.6 | 2274.1 | 2274.1 | 2274.1 | 0 |
| projects.workspaces.create | 12 | 4754.7 | 5908.7 | 5908.7 | 5908.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4494 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 2392 | 500 | WARN |
| slow_transaction_per_min | warn | 24.3 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 5880 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 20000 (190.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1115.3 | 2218.6 | 2218.6 | 2218.6 | 0 |
| projects.workspaces.create | 3 | 15039.1 | 15043.5 | 15043.5 | 15043.5 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 4 | 0 | FAIL |
| lease_wait_max_ms | warn | 15002 | 2000 | WARN |
| lease_held_max_ms | warn | 5001 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 551 | 500 | WARN |
| slow_transaction_per_min | warn | 1.3 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15005 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 0.5 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks at N = 15: loop_lag_max_ms; largest passing N = 14. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 16: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks between N = 3 and N = 4 (flaky boundary): loop_lag_max_ms; largest passing N = 3. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks between N = 7 and N = 8 (flaky boundary): loop_lag_max_ms; largest passing N = 7. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks between N = 15 and N = 16 (flaky boundary): lease_wait_timeouts; largest passing N = 15. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:/Users/user/AppData/Local/Temp/x10-reports --name base2
```
