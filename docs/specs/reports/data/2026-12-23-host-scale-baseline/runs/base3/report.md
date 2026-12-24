Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: base3

- Commit: b07749683
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x10-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2184.6 s
- Verdict: FAIL

## What could not be run

- R2 part not built: F children per lead: the `fanout` script has a fixed child count
- R2 part not built: the `deep_nest` script
- R3 part not built: a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)
- R4 part not built: a delete with held children, a held question and an open approval in one session
- R10 part not built: a `tools_mix` script that runs git through the bash tool

## Scenarios

## r1_sessions: Concurrent sessions

### N = 1 (32.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 30.9 | 30.9 | 30.9 | 30.9 | 0 |
| turn_complete | 2 | 2039.3 | 2262.6 | 2262.6 | 2262.6 | 0 |
| turns.get | 2 | 84.6 | 119.7 | 119.7 | 119.7 | 0 |
| turns.start | 3 | 52.5 | 77.3 | 77.3 | 77.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 235 | 1000 | PASS |
| loop_lag_p99_ms | warn | 235 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.8 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 50.0 | 307.6 | 307.6 | 307.6 | 0 |
| turn_complete | 4 | 2542.3 | 3334.0 | 3334.0 | 3334.0 | 0 |
| turns.get | 4 | 66.7 | 90.4 | 90.4 | 90.4 | 0 |
| turns.start | 5 | 58.0 | 107.8 | 107.8 | 107.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 261 | 1000 | PASS |
| loop_lag_p99_ms | warn | 261 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 4 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 382.9 | 495.0 | 495.0 | 495.0 | 0 |
| turn_complete | 8 | 1541.8 | 5002.5 | 5002.5 | 5002.5 | 0 |
| turns.get | 8 | 53.2 | 105.5 | 105.5 | 105.5 | 0 |
| turns.start | 12 | 38.2 | 156.3 | 156.3 | 156.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 218 | 1000 | PASS |
| loop_lag_p99_ms | warn | 218 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2771 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 384.0 | 584.4 | 584.4 | 584.4 | 0 |
| turn_complete | 16 | 3455.8 | 7748.2 | 7748.2 | 7748.2 | 0 |
| turns.get | 16 | 60.4 | 206.2 | 206.2 | 206.2 | 0 |
| turns.start | 23 | 59.2 | 299.5 | 370.6 | 370.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 885 | 1000 | PASS |
| loop_lag_p99_ms | warn | 885 | 200 | WARN |
| loop_lag_lines_per_min | warn | 6.4 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1406 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 746.1 | 1237.2 | 1237.2 | 1237.2 | 0 |
| turn_complete | 19 | 3280.0 | 10785.3 | 10785.3 | 10785.3 | 0 |
| turns.get | 19 | 61.3 | 200.1 | 200.1 | 200.1 | 0 |
| turns.start | 34 | 52.0 | 957.3 | 958.8 | 958.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1693 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1693 | 200 | WARN |
| loop_lag_lines_per_min | warn | 12.1 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 12 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 465.2 | 745.0 | 745.0 | 745.0 | 0 |
| turn_complete | 21 | 2409.1 | 10836.1 | 11355.8 | 11355.8 | 0 |
| turns.get | 21 | 69.3 | 298.6 | 359.7 | 359.7 | 0 |
| turns.start | 32 | 72.8 | 795.4 | 797.0 | 797.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 778 | 1000 | PASS |
| loop_lag_p99_ms | warn | 778 | 200 | WARN |
| loop_lag_lines_per_min | warn | 13.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 14 (40.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 476.2 | 825.6 | 825.6 | 825.6 | 0 |
| turn_complete | 14 | 3389.1 | 8918.5 | 8918.5 | 8918.5 | 0 |
| turns.get | 14 | 58.2 | 140.4 | 140.4 | 140.4 | 0 |
| turns.start | 28 | 42.9 | 587.3 | 604.8 | 604.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1413 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1413 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2283 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 532.6 | 794.0 | 794.0 | 794.0 | 0 |
| turn_complete | 21 | 2954.0 | 10538.6 | 11098.7 | 11098.7 | 0 |
| turns.get | 21 | 68.7 | 116.2 | 130.3 | 130.3 | 0 |
| turns.start | 33 | 55.5 | 525.0 | 613.9 | 613.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1126 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1126 | 200 | WARN |
| loop_lag_lines_per_min | warn | 10.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1225 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 595.0 | 863.0 | 863.0 | 863.0 | 0 |
| turn_complete | 20 | 3385.8 | 10090.9 | 12543.2 | 12543.2 | 0 |
| turns.get | 20 | 60.1 | 159.7 | 202.4 | 202.4 | 0 |
| turns.start | 32 | 49.8 | 631.8 | 638.1 | 638.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1262 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1262 | 200 | WARN |
| loop_lag_lines_per_min | warn | 10.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2248 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 695.6 | 947.7 | 947.7 | 947.7 | 0 |
| turn_complete | 14 | 3099.5 | 9740.6 | 9740.6 | 9740.6 | 0 |
| turns.get | 14 | 57.1 | 153.1 | 153.1 | 153.1 | 0 |
| turns.start | 26 | 47.6 | 693.9 | 720.0 | 720.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1206 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1206 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.8 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1207 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 13: loop_lag_max_ms; largest passing N = 12

## r2_fanout: Sub-agent fan-out

### N = 1 (32.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 33 | 6.3 | 10.6 | 119.5 | 119.5 | 0 |
| sessions.create | 1 | 46.3 | 46.3 | 46.3 | 46.3 | 0 |
| turns.start | 1 | 72.6 | 72.6 | 72.6 | 72.6 | 0 |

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

### N = 4 (39.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 164 | 5.2 | 137.9 | 210.6 | 213.3 | 0 |
| sessions.create | 4 | 287.4 | 418.0 | 418.0 | 418.0 | 0 |
| turn_complete | 2 | 28.1 | 10422.3 | 10422.3 | 10422.3 | 0 |
| turns.get | 2 | 23.8 | 60.1 | 60.1 | 60.1 | 0 |
| turns.start | 6 | 42.9 | 242.0 | 242.0 | 242.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 250 | 1000 | PASS |
| loop_lag_p99_ms | warn | 250 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 518 | 38.4 | 359.2 | 2028.1 | 2286.9 | 0 |
| sessions.create | 16 | 671.2 | 1364.2 | 1364.2 | 1364.2 | 0 |
| turn_complete | 18 | 181.7 | 6294.0 | 6294.0 | 6294.0 | 0 |
| turns.get | 18 | 51.7 | 361.6 | 361.6 | 361.6 | 0 |
| turns.start | 31 | 40.9 | 314.4 | 2302.8 | 2302.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2089 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2089 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 16: loop_lag_max_ms; largest passing N = 4

## r3_spam: Message spam

### N = 1 (32.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 34.2 | 34.2 | 34.2 | 34.2 | 0 |
| turns.cancel | 1 | 15.5 | 15.5 | 15.5 | 15.5 | 0 |
| turns.queue.list | 65 | 9.4 | 12.8 | 116.9 | 116.9 | 0 |
| turns.queue.move | 1 | 8.8 | 8.8 | 8.8 | 8.8 | 0 |
| turns.queue.withdraw | 1 | 15.0 | 15.0 | 15.0 | 15.0 | 0 |
| turns.start | 8 | 26.8 | 157.3 | 157.3 | 157.3 | 0 |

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
| sessions.create | 4 | 512.9 | 652.3 | 652.3 | 652.3 | 0 |
| turns.cancel | 4 | 30.0 | 76.0 | 76.0 | 76.0 | 0 |
| turns.queue.list | 237 | 8.0 | 157.9 | 353.3 | 358.4 | 0 |
| turns.queue.move | 4 | 107.4 | 143.1 | 143.1 | 143.1 | 0 |
| turns.queue.withdraw | 4 | 86.1 | 209.3 | 209.3 | 209.3 | 0 |
| turns.start | 32 | 98.9 | 298.6 | 318.3 | 318.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 434 | 1000 | PASS |
| loop_lag_p99_ms | warn | 434 | 200 | WARN |
| loop_lag_lines_per_min | warn | 3.2 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 804.2 | 1540.2 | 1540.2 | 1540.2 | 0 |
| turns.cancel | 16 | 20.0 | 771.9 | 771.9 | 771.9 | 0 |
| turns.queue.list | 516 | 72.9 | 744.7 | 887.9 | 1177.5 | 0 |
| turns.queue.move | 16 | 342.2 | 590.4 | 590.4 | 590.4 | 0 |
| turns.queue.withdraw | 16 | 407.6 | 797.0 | 797.0 | 797.0 | 0 |
| turns.start | 128 | 46.6 | 2157.6 | 2299.1 | 2310.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2119 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2119 | 200 | WARN |
| loop_lag_lines_per_min | warn | 26.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 762 | 2000 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 767 | 1500 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 611.5 | 935.0 | 935.0 | 935.0 | 0 |
| turns.cancel | 10 | 22.7 | 309.3 | 309.3 | 309.3 | 0 |
| turns.queue.list | 438 | 21.2 | 353.4 | 603.6 | 824.4 | 0 |
| turns.queue.move | 10 | 209.4 | 362.1 | 362.1 | 362.1 | 0 |
| turns.queue.withdraw | 10 | 227.0 | 511.0 | 511.0 | 511.0 | 0 |
| turns.start | 80 | 57.3 | 1493.6 | 1595.3 | 1595.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1466 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1466 | 200 | WARN |
| loop_lag_lines_per_min | warn | 16.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 7 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 848.3 | 1284.9 | 1284.9 | 1284.9 | 0 |
| turns.cancel | 7 | 22.1 | 183.3 | 183.3 | 183.3 | 0 |
| turns.queue.list | 343 | 9.4 | 217.3 | 508.4 | 533.1 | 0 |
| turns.queue.move | 7 | 133.7 | 222.2 | 222.2 | 222.2 | 0 |
| turns.queue.withdraw | 7 | 174.1 | 398.1 | 398.1 | 398.1 | 0 |
| turns.start | 56 | 63.1 | 889.9 | 1011.1 | 1011.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 957 | 1000 | PASS |
| loop_lag_p99_ms | warn | 957 | 200 | WARN |
| loop_lag_lines_per_min | warn | 13.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 485.4 | 778.0 | 778.0 | 778.0 | 0 |
| turns.cancel | 8 | 22.3 | 226.0 | 226.0 | 226.0 | 0 |
| turns.queue.list | 406 | 9.1 | 209.4 | 353.1 | 594.3 | 0 |
| turns.queue.move | 8 | 170.3 | 286.0 | 286.0 | 286.0 | 0 |
| turns.queue.withdraw | 8 | 182.0 | 432.6 | 432.6 | 432.6 | 0 |
| turns.start | 64 | 39.9 | 953.3 | 1001.1 | 1001.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 928 | 1000 | PASS |
| loop_lag_p99_ms | warn | 928 | 200 | WARN |
| loop_lag_lines_per_min | warn | 10.5 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1636 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 542.0 | 904.3 | 904.3 | 904.3 | 0 |
| turns.cancel | 10 | 21.5 | 297.0 | 297.0 | 297.0 | 0 |
| turns.queue.list | 444 | 21.5 | 478.5 | 508.0 | 567.1 | 0 |
| turns.queue.move | 10 | 205.5 | 340.4 | 340.4 | 340.4 | 0 |
| turns.queue.withdraw | 10 | 237.7 | 515.1 | 515.1 | 515.1 | 0 |
| turns.start | 80 | 54.9 | 1428.5 | 1479.0 | 1479.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1377 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1377 | 200 | WARN |
| loop_lag_lines_per_min | warn | 15.9 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 698.2 | 1118.0 | 1118.0 | 1118.0 | 0 |
| turns.cancel | 10 | 22.3 | 296.0 | 296.0 | 296.0 | 0 |
| turns.queue.list | 435 | 32.6 | 310.3 | 440.0 | 483.3 | 0 |
| turns.queue.move | 10 | 202.3 | 341.2 | 341.2 | 341.2 | 0 |
| turns.queue.withdraw | 10 | 246.2 | 500.6 | 500.6 | 500.6 | 0 |
| turns.start | 80 | 56.4 | 1488.3 | 1653.9 | 1653.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1491 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1491 | 200 | WARN |
| loop_lag_lines_per_min | warn | 17.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 10: loop_lag_max_ms; largest passing N = 8

## r4_queue_delete: Queue and delete spam

### N = 1 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 18.7 | 298.8 | 298.8 | 298.8 | 0 |
| sessions.delete | 3 | 1229.5 | 10158.3 | 10158.3 | 10158.3 | 1 |
| turn_complete | 3 | 1470.2 | 1676.6 | 1676.6 | 1676.6 | 0 |
| turns.cancel | 1 | 12.3 | 12.3 | 12.3 | 12.3 | 0 |
| turns.get | 3 | 58.6 | 84.6 | 84.6 | 84.6 | 0 |
| turns.queue.list | 62 | 8.9 | 94.9 | 264.7 | 264.7 | 0 |
| turns.queue.move | 1 | 5.5 | 5.5 | 5.5 | 5.5 | 0 |
| turns.queue.withdraw | 1 | 14.1 | 14.1 | 14.1 | 14.1 | 0 |
| turns.start | 13 | 41.9 | 270.3 | 270.3 | 270.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 450 | 1000 | PASS |
| loop_lag_p99_ms | warn | 450 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 10143 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.1 | 0.5 | WARN |

### N = 2 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 44.6 | 363.8 | 363.8 | 363.8 | 0 |
| sessions.delete | 2 | 104.0 | 11919.0 | 11919.0 | 11919.0 | 1 |
| turn_complete | 6 | 2079.5 | 3885.3 | 3885.3 | 3885.3 | 0 |
| turns.cancel | 1 | 11.2 | 11.2 | 11.2 | 11.2 | 0 |
| turns.get | 6 | 64.7 | 243.6 | 243.6 | 243.6 | 0 |
| turns.queue.list | 59 | 9.7 | 202.1 | 385.1 | 385.1 | 0 |
| turns.queue.move | 1 | 6.1 | 6.1 | 6.1 | 6.1 | 0 |
| turns.queue.withdraw | 1 | 16.1 | 16.1 | 16.1 | 16.1 | 0 |
| turns.start | 17 | 47.6 | 247.1 | 247.1 | 247.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 494 | 1000 | PASS |
| loop_lag_p99_ms | warn | 494 | 200 | WARN |
| loop_lag_lines_per_min | warn | 4.8 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2081 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 11712 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 0.5 | WARN |

### N = 4 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 278.8 | 439.8 | 439.8 | 439.8 | 0 |
| turn_complete | 10 | 1792.2 | 5486.7 | 5486.7 | 5486.7 | 0 |
| turns.cancel | 1 | 22.2 | 22.2 | 22.2 | 22.2 | 0 |
| turns.get | 10 | 53.2 | 91.0 | 91.0 | 91.0 | 0 |
| turns.queue.list | 60 | 9.4 | 89.9 | 192.7 | 192.7 | 0 |
| turns.queue.move | 1 | 10.8 | 10.8 | 10.8 | 10.8 | 0 |
| turns.queue.withdraw | 1 | 22.7 | 22.7 | 22.7 | 22.7 | 0 |
| turns.start | 21 | 41.8 | 460.4 | 465.0 | 465.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 295 | 1000 | PASS |
| loop_lag_p99_ms | warn | 295 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.5 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3126 | 3000 | WARN |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 397.5 | 633.1 | 633.1 | 633.1 | 0 |
| turn_complete | 16 | 3753.3 | 8053.0 | 8053.0 | 8053.0 | 0 |
| turns.cancel | 1 | 22.6 | 22.6 | 22.6 | 22.6 | 0 |
| turns.get | 16 | 61.4 | 156.2 | 156.2 | 156.2 | 0 |
| turns.queue.list | 55 | 9.6 | 133.0 | 221.7 | 221.7 | 0 |
| turns.queue.move | 1 | 10.5 | 10.5 | 10.5 | 10.5 | 0 |
| turns.queue.withdraw | 1 | 38.0 | 38.0 | 38.0 | 38.0 | 0 |
| turns.start | 32 | 42.3 | 868.9 | 906.1 | 906.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 635 | 1000 | PASS |
| loop_lag_p99_ms | warn | 635 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.0 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3138 | 3000 | WARN |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 528.4 | 912.3 | 912.3 | 912.3 | 0 |
| turn_complete | 15 | 4620.1 | 13386.4 | 13386.4 | 13386.4 | 0 |
| turns.cancel | 1 | 19.0 | 19.0 | 19.0 | 19.0 | 0 |
| turns.get | 15 | 69.7 | 224.0 | 224.0 | 224.0 | 0 |
| turns.queue.list | 52 | 15.6 | 136.4 | 166.9 | 166.9 | 0 |
| turns.queue.move | 1 | 15.8 | 15.8 | 15.8 | 15.8 | 0 |
| turns.queue.withdraw | 1 | 21.5 | 21.5 | 21.5 | 21.5 | 0 |
| turns.start | 38 | 48.7 | 783.0 | 1270.0 | 1270.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1799 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1799 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2002 | 3000 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 12 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 489.3 | 792.2 | 792.2 | 792.2 | 0 |
| turn_complete | 17 | 3787.7 | 8792.4 | 8792.4 | 8792.4 | 0 |
| turns.cancel | 1 | 25.5 | 25.5 | 25.5 | 25.5 | 0 |
| turns.get | 17 | 54.9 | 222.9 | 222.9 | 222.9 | 0 |
| turns.queue.list | 53 | 14.2 | 236.5 | 306.7 | 306.7 | 0 |
| turns.queue.move | 1 | 10.9 | 10.9 | 10.9 | 10.9 | 0 |
| turns.queue.withdraw | 1 | 43.8 | 43.8 | 43.8 | 43.8 | 0 |
| turns.start | 36 | 69.2 | 1025.3 | 1049.4 | 1049.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 836 | 1000 | PASS |
| loop_lag_p99_ms | warn | 836 | 200 | WARN |
| loop_lag_lines_per_min | warn | 10.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 14 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 629.4 | 942.5 | 942.5 | 942.5 | 0 |
| turn_complete | 22 | 4100.1 | 15771.6 | 16074.4 | 16074.4 | 0 |
| turns.cancel | 1 | 23.2 | 23.2 | 23.2 | 23.2 | 0 |
| turns.get | 21 | 64.4 | 189.4 | 357.9 | 357.9 | 0 |
| turns.queue.list | 49 | 59.7 | 172.4 | 195.6 | 195.6 | 0 |
| turns.queue.move | 1 | 13.6 | 13.6 | 13.6 | 13.6 | 0 |
| turns.queue.withdraw | 1 | 25.1 | 25.1 | 25.1 | 25.1 | 0 |
| turns.start | 42 | 63.2 | 729.1 | 938.4 | 938.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1418 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1418 | 200 | WARN |
| loop_lag_lines_per_min | warn | 11.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (39.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 544.6 | 825.8 | 825.8 | 825.8 | 0 |
| turn_complete | 22 | 4238.2 | 9927.0 | 16563.5 | 16563.5 | 0 |
| turns.cancel | 1 | 23.8 | 23.8 | 23.8 | 23.8 | 0 |
| turns.get | 22 | 58.1 | 239.7 | 240.6 | 240.6 | 0 |
| turns.queue.list | 48 | 64.2 | 223.1 | 259.9 | 259.9 | 0 |
| turns.queue.move | 1 | 15.3 | 15.3 | 15.3 | 15.3 | 0 |
| turns.queue.withdraw | 1 | 22.3 | 22.3 | 22.3 | 22.3 | 0 |
| turns.start | 42 | 54.3 | 618.4 | 1142.4 | 1142.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1515 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1515 | 200 | WARN |
| loop_lag_lines_per_min | warn | 12.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1599 | 3000 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 540.6 | 816.5 | 816.5 | 816.5 | 0 |
| turn_complete | 21 | 3800.4 | 12215.5 | 12312.9 | 12312.9 | 0 |
| turns.cancel | 1 | 22.5 | 22.5 | 22.5 | 22.5 | 0 |
| turns.get | 21 | 59.4 | 203.1 | 302.8 | 302.8 | 0 |
| turns.queue.list | 48 | 23.8 | 371.8 | 420.2 | 420.2 | 0 |
| turns.queue.move | 1 | 16.1 | 16.1 | 16.1 | 16.1 | 0 |
| turns.queue.withdraw | 1 | 23.0 | 23.0 | 23.0 | 23.0 | 0 |
| turns.start | 43 | 56.1 | 605.7 | 1160.2 | 1160.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1466 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1466 | 200 | WARN |
| loop_lag_lines_per_min | warn | 15.2 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1368 | 3000 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 13 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 518.6 | 768.1 | 768.1 | 768.1 | 0 |
| turn_complete | 18 | 4482.8 | 10680.2 | 10680.2 | 10680.2 | 0 |
| turns.cancel | 1 | 24.6 | 24.6 | 24.6 | 24.6 | 0 |
| turns.get | 18 | 56.2 | 305.3 | 305.3 | 305.3 | 0 |
| turns.queue.list | 51 | 20.4 | 172.3 | 265.5 | 265.5 | 0 |
| turns.queue.move | 1 | 16.2 | 16.2 | 16.2 | 16.2 | 0 |
| turns.queue.withdraw | 1 | 26.9 | 26.9 | 26.9 | 26.9 | 0 |
| turns.start | 39 | 47.0 | 1082.0 | 1084.6 | 1084.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1050 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1050 | 200 | WARN |
| loop_lag_lines_per_min | warn | 9.6 | 5 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: breaks at N = 13: loop_lag_max_ms; largest passing N = 12

## r5_poll_storm: Poll storm

### N = 4 (65.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 4.1 | 30.4 | 36.1 | 36.1 | 0 |
| projects.create | 4 | 1612.3 | 2795.2 | 2795.2 | 2795.2 | 0 |
| projects.workspaces.create | 12 | 5898.4 | 6530.3 | 6530.3 | 6530.3 | 0 |
| sessions.list | 39 | 4.4 | 39.2 | 61.0 | 61.0 | 0 |
| sessions.transcript | 195 | 30.0 | 78.0 | 166.1 | 214.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 5120 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 2109 | 500 | WARN |
| slow_transaction_per_min | warn | 14.7 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 6501 | 1500 | WARN |
| read_p95_ms | warn | 39.2 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 8 (46.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.2 | 14.3 | 19.1 | 19.1 | 0 |
| projects.create | 8 | 2441.2 | 4846.5 | 4846.5 | 4846.5 | 0 |
| projects.workspaces.create | 8 | 9792.6 | 12004.1 | 12004.1 | 12004.1 | 0 |
| sessions.list | 39 | 4.4 | 24.5 | 45.4 | 45.4 | 0 |
| sessions.transcript | 200 | 26.4 | 45.1 | 65.8 | 126.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 6881 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 4217 | 500 | WARN |
| slow_transaction_per_min | warn | 23.2 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 11983 | 1500 | WARN |
| read_p95_ms | warn | 24.5 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 16 (42.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.5 | 28.1 | 29.8 | 29.8 | 0 |
| projects.create | 16 | 4656.3 | 9056.5 | 9056.5 | 9056.5 | 0 |
| sessions.list | 39 | 4.2 | 33.9 | 49.1 | 49.1 | 0 |
| sessions.transcript | 202 | 24.5 | 63.6 | 92.7 | 145.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 13275 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1169 | 500 | WARN |
| slow_transaction_per_min | warn | 36.8 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 9030 | 1500 | WARN |
| read_p95_ms | warn | 33.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 32 (52 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 3.7 | 27.6 | 47.3 | 47.3 | 0 |
| projects.create | 32 | 9066.9 | 15047.2 | 15590.2 | 15590.2 | 4 |
| projects.workspaces.create | 4 | 15030.8 | 15070.1 | 15070.1 | 15070.1 | 4 |
| sessions.list | 39 | 8.0 | 29.7 | 37.4 | 37.4 | 0 |
| sessions.transcript | 200 | 25.1 | 51.0 | 74.3 | 112.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 9 | 0 | FAIL |
| lease_wait_max_ms | warn | 15009 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1149 | 500 | WARN |
| slow_transaction_per_min | warn | 36.9 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15553 | 1500 | WARN |
| read_p95_ms | warn | 29.7 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 8 | 0 | FAIL |
| error_rate_pct | warn | 2.5 | 0.5 | WARN |

### N = 24 (43.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.1 | 14.8 | 21.6 | 21.6 | 0 |
| projects.create | 24 | 6969.5 | 12739.8 | 13244.4 | 13244.4 | 0 |
| projects.workspaces.create | 1 | 15022.3 | 15022.3 | 15022.3 | 15022.3 | 1 |
| sessions.list | 40 | 4.2 | 22.6 | 36.3 | 36.3 | 0 |
| sessions.transcript | 203 | 24.5 | 57.6 | 84.2 | 146.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1016 | 500 | WARN |
| slow_transaction_per_min | warn | 41.2 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15004 | 1500 | WARN |
| read_p95_ms | warn | 22.6 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 0.5 | PASS |

### N = 20 (41.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.1 | 22.0 | 28.4 | 28.4 | 0 |
| projects.create | 20 | 5840.9 | 10682.9 | 11126.8 | 11126.8 | 0 |
| sessions.list | 41 | 4.2 | 27.4 | 43.5 | 43.5 | 0 |
| sessions.transcript | 205 | 23.4 | 59.5 | 95.6 | 116.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 13838 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1114 | 500 | WARN |
| slow_transaction_per_min | warn | 40.4 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 11094 | 1500 | WARN |
| read_p95_ms | warn | 27.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 22 (42.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.3 | 27.5 | 56.1 | 56.1 | 0 |
| projects.create | 22 | 6139.6 | 11864.9 | 12333.2 | 12333.2 | 0 |
| sessions.list | 40 | 4.0 | 32.9 | 50.4 | 50.4 | 0 |
| sessions.transcript | 204 | 24.7 | 43.8 | 78.5 | 116.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14870 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1068 | 500 | WARN |
| slow_transaction_per_min | warn | 41.0 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 12297 | 1500 | WARN |
| read_p95_ms | warn | 32.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 24 (46.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 12.6 | 31.8 | 31.8 | 0 |
| projects.create | 24 | 6930.5 | 13083.7 | 13615.1 | 13615.1 | 0 |
| projects.workspaces.create | 2 | 15034.7 | 15035.1 | 15035.1 | 15035.1 | 2 |
| sessions.list | 41 | 4.5 | 42.4 | 115.7 | 115.7 | 0 |
| sessions.transcript | 205 | 24.8 | 49.3 | 75.2 | 116.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 2 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1145 | 500 | WARN |
| slow_transaction_per_min | warn | 37.4 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15006 | 1500 | WARN |
| read_p95_ms | warn | 42.4 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 2 | 0 | FAIL |
| error_rate_pct | warn | 0.6 | 0.5 | WARN |

### N = 24 (43.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.6 | 15.2 | 28.5 | 28.5 | 0 |
| projects.create | 24 | 6856.2 | 12815.8 | 13348.5 | 13348.5 | 0 |
| projects.workspaces.create | 2 | 15025.4 | 15027.3 | 15027.3 | 15027.3 | 2 |
| sessions.list | 40 | 3.9 | 27.8 | 40.9 | 40.9 | 0 |
| sessions.transcript | 200 | 25.7 | 56.8 | 84.9 | 118.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 2 | 0 | FAIL |
| lease_wait_max_ms | warn | 15012 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1296 | 500 | WARN |
| slow_transaction_per_min | warn | 41.0 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15015 | 1500 | WARN |
| read_p95_ms | warn | 27.8 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 2 | 0 | FAIL |
| error_rate_pct | warn | 0.7 | 0.5 | WARN |

Breaking point: breaks at N = 24: lease_wait_timeouts; largest passing N = 22

## r7_transcripts: Long transcripts

### N = 1000 (27 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 81 | 3.0 | 30.5 | 52.3 | 52.3 | 0 |
| sessions.list | 81 | 2.8 | 46.1 | 57.1 | 57.1 | 0 |
| sessions.transcript | 407 | 19.5 | 54.8 | 72.9 | 106.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 46.1 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 2000 (33.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 79 | 2.9 | 30.7 | 47.1 | 47.1 | 0 |
| sessions.list | 79 | 3.3 | 38.9 | 48.9 | 48.9 | 0 |
| sessions.transcript | 399 | 22.0 | 56.8 | 84.8 | 113.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 38.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 5000 (71.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 80 | 3.0 | 26.3 | 40.7 | 40.7 | 0 |
| sessions.list | 80 | 3.5 | 31.6 | 46.4 | 46.4 | 0 |
| sessions.transcript | 403 | 21.8 | 64.5 | 97.3 | 124.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 31.6 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 10000 (200.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.6 | 35.0 | 47.6 | 47.6 | 0 |
| sessions.list | 78 | 4.3 | 38.9 | 48.9 | 48.9 | 0 |
| sessions.transcript | 390 | 23.6 | 69.2 | 98.6 | 113.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 38.9 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (42.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1114.2 | 2117.5 | 2117.5 | 2117.5 | 0 |
| projects.workspaces.create | 12 | 5140.3 | 5628.1 | 5628.1 | 5628.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4168 | 2000 | WARN |
| slow_transaction_p99_ms | warn | 1841 | 500 | WARN |
| slow_transaction_per_min | warn | 24.1 | 20 | WARN |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 5580 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 0.5 | PASS |

### N = 20000 (203.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1266.3 | 2377.1 | 2377.1 | 2377.1 | 0 |
| projects.workspaces.create | 3 | 15054.1 | 15063.3 | 15063.3 | 15063.3 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 5 | PASS |
| lease_wait_timeouts | fail | 4 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 2000 | WARN |
| lease_held_max_ms | warn | 5001 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 577 | 500 | WARN |
| slow_transaction_per_min | warn | 1.2 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15005 | 1500 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 2048 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 0.5 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks at N = 13: loop_lag_max_ms; largest passing N = 12. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 16: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks at N = 10: loop_lag_max_ms; largest passing N = 8. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks at N = 13: loop_lag_max_ms; largest passing N = 12. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks at N = 24: lease_wait_timeouts; largest passing N = 22. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:/Users/user/AppData/Local/Temp/x10-reports --name base3
```
