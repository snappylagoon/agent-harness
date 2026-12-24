Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: after3

- Commit: 2acf2d7d6
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x11-x11-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2227.9 s
- Verdict: FAIL

## What could not be run

- R2 part not built: F children per lead: the `fanout` script has a fixed child count
- R2 part not built: the `deep_nest` script
- R3 part not built: a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)
- R4 part not built: a delete with held children, a held question and an open approval in one session
- R10 part not built: a `tools_mix` script that runs git through the bash tool

## Scenarios

## r1_sessions: Concurrent sessions

### N = 1 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 44.9 | 44.9 | 44.9 | 44.9 | 0 |
| turn_complete | 5 | 1559.5 | 3944.2 | 3944.2 | 3944.2 | 0 |
| turns.get | 5 | 84.7 | 118.7 | 118.7 | 118.7 | 0 |
| turns.start | 5 | 55.6 | 76.7 | 76.7 | 76.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 40.2 | 240.9 | 240.9 | 240.9 | 0 |
| turn_complete | 10 | 1793.9 | 5668.0 | 5668.0 | 5668.0 | 0 |
| turns.get | 10 | 64.6 | 105.8 | 105.8 | 105.8 | 0 |
| turns.start | 11 | 47.1 | 233.8 | 233.8 | 233.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 242 | 1000 | PASS |
| loop_lag_p99_ms | warn | 242 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 11.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 4228 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 258.0 | 368.1 | 368.1 | 368.1 | 0 |
| turn_complete | 15 | 2222.0 | 6308.6 | 6308.6 | 6308.6 | 0 |
| turns.get | 15 | 69.9 | 120.1 | 120.1 | 120.1 | 0 |
| turns.start | 17 | 53.5 | 366.9 | 366.9 | 366.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 308 | 1000 | PASS |
| loop_lag_p99_ms | warn | 308 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 230 | 5000 | PASS |
| slow_transaction_per_min | warn | 20.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2115 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 407.8 | 596.1 | 596.1 | 596.1 | 0 |
| turn_complete | 9 | 2072.0 | 18256.1 | 18256.1 | 18256.1 | 0 |
| turns.get | 9 | 60.9 | 80.1 | 80.1 | 80.1 | 0 |
| turns.start | 16 | 42.8 | 352.2 | 352.2 | 352.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 408 | 1000 | PASS |
| loop_lag_p99_ms | warn | 408 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 12.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (39.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 586.2 | 945.8 | 945.8 | 945.8 | 0 |
| turn_complete | 25 | 3996.1 | 11260.1 | 13429.7 | 13429.7 | 0 |
| turns.get | 25 | 86.4 | 189.6 | 196.8 | 196.8 | 0 |
| turns.start | 38 | 102.2 | 1380.5 | 1384.4 | 1384.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1086 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1086 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 24.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2131 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 429.6 | 694.4 | 694.4 | 694.4 | 0 |
| turn_complete | 15 | 2741.2 | 9315.1 | 9315.1 | 9315.1 | 0 |
| turns.get | 15 | 60.5 | 132.0 | 132.0 | 132.0 | 0 |
| turns.start | 27 | 69.9 | 500.8 | 504.8 | 504.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 678 | 1000 | PASS |
| loop_lag_p99_ms | warn | 678 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 235 | 5000 | PASS |
| slow_transaction_per_min | warn | 24.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1359 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 620.3 | 954.8 | 954.8 | 954.8 | 0 |
| turn_complete | 19 | 3027.5 | 12097.1 | 12097.1 | 12097.1 | 0 |
| turns.get | 19 | 54.3 | 87.3 | 87.3 | 87.3 | 0 |
| turns.start | 30 | 84.1 | 679.6 | 687.3 | 687.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1063 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1063 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 233 | 5000 | PASS |
| slow_transaction_per_min | warn | 24 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2938 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 477.9 | 776.6 | 776.6 | 776.6 | 0 |
| turn_complete | 20 | 2606.4 | 9659.3 | 10146.9 | 10146.9 | 0 |
| turns.get | 20 | 62.6 | 264.4 | 336.2 | 336.2 | 0 |
| turns.start | 32 | 79.2 | 933.4 | 936.4 | 936.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 858 | 1000 | PASS |
| loop_lag_p99_ms | warn | 858 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 254 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 544.3 | 1116.5 | 1116.5 | 1116.5 | 0 |
| turn_complete | 20 | 3681.5 | 15167.0 | 15605.4 | 15605.4 | 0 |
| turns.get | 20 | 66.8 | 207.0 | 328.0 | 328.0 | 0 |
| turns.start | 33 | 87.8 | 933.9 | 948.8 | 948.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1260 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1260 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 236 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 478.1 | 821.2 | 821.2 | 821.2 | 0 |
| turn_complete | 14 | 3470.1 | 6422.3 | 6422.3 | 6422.3 | 0 |
| turns.get | 14 | 58.5 | 210.6 | 210.6 | 210.6 | 0 |
| turns.start | 26 | 85.6 | 985.9 | 996.7 | 996.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 991 | 1000 | PASS |
| loop_lag_p99_ms | warn | 991 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 236 | 5000 | PASS |
| slow_transaction_per_min | warn | 18.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1950 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks between N = 13 and N = 14 (flaky boundary): loop_lag_max_ms; largest passing N = 13

## r2_fanout: Sub-agent fan-out

### N = 1 (30 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 32 | 7.9 | 17.7 | 122.2 | 122.2 | 0 |
| sessions.create | 1 | 33.7 | 33.7 | 33.7 | 33.7 | 0 |
| turns.start | 1 | 78.1 | 78.1 | 78.1 | 78.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 168 | 6.1 | 137.5 | 201.4 | 224.6 | 0 |
| sessions.create | 4 | 387.2 | 522.6 | 522.6 | 522.6 | 0 |
| turn_complete | 3 | 11.9 | 10328.9 | 10328.9 | 10328.9 | 0 |
| turns.get | 3 | 20.2 | 63.5 | 63.5 | 63.5 | 0 |
| turns.start | 7 | 42.3 | 264.3 | 264.3 | 264.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 249 | 1000 | PASS |
| loop_lag_p99_ms | warn | 249 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1304 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 443 | 44.8 | 380.6 | 1768.1 | 1988.6 | 0 |
| sessions.create | 16 | 687.7 | 1254.1 | 1254.1 | 1254.1 | 0 |
| turn_complete | 13 | 280.6 | 7488.1 | 7488.1 | 7488.1 | 0 |
| turns.get | 13 | 48.2 | 100.6 | 100.6 | 100.6 | 0 |
| turns.start | 28 | 45.6 | 305.5 | 1986.6 | 1986.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1745 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1745 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 216 | 5000 | PASS |
| slow_transaction_per_min | warn | 14.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 16: loop_lag_max_ms; largest passing N = 4

## r3_spam: Message spam

### N = 1 (32.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 56.4 | 56.4 | 56.4 | 56.4 | 0 |
| turns.cancel | 1 | 18.0 | 18.0 | 18.0 | 18.0 | 0 |
| turns.queue.list | 65 | 9.3 | 13.0 | 75.7 | 75.7 | 0 |
| turns.queue.move | 1 | 10.7 | 10.7 | 10.7 | 10.7 | 0 |
| turns.queue.withdraw | 1 | 21.7 | 21.7 | 21.7 | 21.7 | 0 |
| turns.start | 8 | 31.0 | 142.7 | 142.7 | 142.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 366.5 | 503.2 | 503.2 | 503.2 | 0 |
| turns.cancel | 4 | 26.7 | 70.1 | 70.1 | 70.1 | 0 |
| turns.queue.list | 225 | 9.3 | 145.5 | 178.8 | 233.5 | 0 |
| turns.queue.move | 6 | 30.5 | 127.4 | 127.4 | 127.4 | 0 |
| turns.queue.withdraw | 6 | 79.7 | 220.8 | 220.8 | 220.8 | 0 |
| turns.start | 48 | 32.2 | 347.8 | 408.3 | 408.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 427 | 1000 | PASS |
| loop_lag_p99_ms | warn | 427 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 649 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 243 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1592 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (39.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 863.9 | 1607.9 | 1607.9 | 1607.9 | 0 |
| turns.cancel | 16 | 22.5 | 963.2 | 963.2 | 963.2 | 0 |
| turns.queue.list | 528 | 66.6 | 457.2 | 654.6 | 792.5 | 0 |
| turns.queue.move | 16 | 328.7 | 619.3 | 619.3 | 619.3 | 0 |
| turns.queue.withdraw | 16 | 429.6 | 840.9 | 840.9 | 840.9 | 0 |
| turns.start | 128 | 67.1 | 2135.8 | 2298.2 | 2298.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2143 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2143 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 30.7 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1965 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 281 | 5000 | PASS |
| slow_transaction_per_min | warn | 36.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 550.5 | 860.9 | 860.9 | 860.9 | 0 |
| turns.cancel | 10 | 24.6 | 566.5 | 566.5 | 566.5 | 0 |
| turns.queue.list | 467 | 25.5 | 210.6 | 406.1 | 500.8 | 0 |
| turns.queue.move | 10 | 232.1 | 388.5 | 388.5 | 388.5 | 0 |
| turns.queue.withdraw | 10 | 266.3 | 542.8 | 542.8 | 542.8 | 0 |
| turns.start | 80 | 32.9 | 1019.7 | 1079.8 | 1079.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 943 | 1000 | PASS |
| loop_lag_p99_ms | warn | 943 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 17.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1986 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 290 | 5000 | PASS |
| slow_transaction_per_min | warn | 35.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 1067.8 | 1748.8 | 1748.8 | 1748.8 | 0 |
| turns.cancel | 13 | 23.1 | 791.4 | 791.4 | 791.4 | 0 |
| turns.queue.list | 512 | 42.5 | 402.1 | 518.5 | 674.8 | 0 |
| turns.queue.move | 13 | 306.9 | 508.4 | 508.4 | 508.4 | 0 |
| turns.queue.withdraw | 13 | 365.7 | 745.4 | 745.4 | 745.4 | 0 |
| turns.start | 104 | 115.4 | 1249.4 | 1317.5 | 1323.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1203 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1203 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 28.8 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 2032 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 249 | 5000 | PASS |
| slow_transaction_per_min | warn | 38.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 11 (39.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 11 | 688.0 | 1053.5 | 1053.5 | 1053.5 | 0 |
| turns.cancel | 11 | 23.3 | 587.9 | 587.9 | 587.9 | 0 |
| turns.queue.list | 462 | 47.2 | 265.0 | 628.4 | 632.7 | 0 |
| turns.queue.move | 11 | 256.0 | 397.0 | 397.0 | 397.0 | 0 |
| turns.queue.withdraw | 11 | 266.3 | 578.1 | 578.1 | 578.1 | 0 |
| turns.start | 88 | 57.0 | 1459.6 | 1535.8 | 1535.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1387 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1387 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 26.1 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1906 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 32.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 11 (39.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 11 | 792.9 | 1359.0 | 1359.0 | 1359.0 | 0 |
| turns.cancel | 11 | 24.3 | 665.4 | 665.4 | 665.4 | 0 |
| turns.queue.list | 479 | 39.0 | 210.9 | 446.1 | 570.5 | 0 |
| turns.queue.move | 11 | 257.0 | 428.3 | 428.3 | 428.3 | 0 |
| turns.queue.withdraw | 11 | 236.9 | 584.8 | 584.8 | 584.8 | 0 |
| turns.start | 88 | 66.8 | 1090.0 | 1099.3 | 1099.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1009 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1009 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.9 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1716 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 273 | 5000 | PASS |
| slow_transaction_per_min | warn | 39.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 11 (39.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 11 | 707.9 | 1043.6 | 1043.6 | 1043.6 | 0 |
| turns.cancel | 11 | 20.7 | 357.3 | 357.3 | 357.3 | 0 |
| turns.queue.list | 504 | 16.2 | 205.9 | 462.5 | 610.8 | 0 |
| turns.queue.move | 11 | 242.3 | 376.5 | 376.5 | 376.5 | 0 |
| turns.queue.withdraw | 11 | 292.2 | 675.0 | 675.0 | 675.0 | 0 |
| turns.start | 88 | 39.2 | 1111.0 | 1145.5 | 1145.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1056 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1056 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.8 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1911 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 239 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 11: loop_lag_max_ms; largest passing N = 10

## r4_queue_delete: Queue and delete spam

### N = 1 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 3 | 278.5 | 321.8 | 321.8 | 321.8 | 0 |
| turn_complete | 3 | 2620.6 | 16779.7 | 16779.7 | 16779.7 | 0 |
| turns.cancel | 1 | 20.5 | 20.5 | 20.5 | 20.5 | 0 |
| turns.get | 3 | 75.2 | 109.9 | 109.9 | 109.9 | 0 |
| turns.queue.list | 62 | 9.0 | 76.2 | 178.2 | 178.2 | 0 |
| turns.queue.move | 1 | 12.4 | 12.4 | 12.4 | 12.4 | 0 |
| turns.queue.withdraw | 1 | 24.0 | 24.0 | 24.0 | 24.0 | 0 |
| turns.start | 12 | 37.8 | 271.7 | 271.7 | 271.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1325 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 282.6 | 400.1 | 400.1 | 400.1 | 0 |
| turn_complete | 3 | 1467.7 | 3142.0 | 3142.0 | 3142.0 | 0 |
| turns.cancel | 1 | 17.0 | 17.0 | 17.0 | 17.0 | 0 |
| turns.get | 3 | 63.6 | 82.2 | 82.2 | 82.2 | 0 |
| turns.queue.list | 62 | 8.8 | 66.7 | 150.6 | 150.6 | 0 |
| turns.queue.move | 1 | 29.9 | 29.9 | 29.9 | 29.9 | 0 |
| turns.queue.withdraw | 1 | 22.3 | 22.3 | 22.3 | 22.3 | 0 |
| turns.start | 14 | 48.2 | 380.9 | 380.9 | 380.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 258 | 1000 | PASS |
| loop_lag_p99_ms | warn | 258 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1319 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 274.4 | 462.8 | 462.8 | 462.8 | 0 |
| turn_complete | 11 | 2040.4 | 5033.0 | 5033.0 | 5033.0 | 0 |
| turns.cancel | 1 | 23.5 | 23.5 | 23.5 | 23.5 | 0 |
| turns.get | 11 | 60.5 | 193.9 | 193.9 | 193.9 | 0 |
| turns.queue.list | 60 | 8.8 | 97.5 | 271.6 | 271.6 | 0 |
| turns.queue.move | 1 | 11.2 | 11.2 | 11.2 | 11.2 | 0 |
| turns.queue.withdraw | 1 | 25.8 | 25.8 | 25.8 | 25.8 | 0 |
| turns.start | 23 | 43.1 | 285.9 | 319.1 | 319.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 310 | 1000 | PASS |
| loop_lag_p99_ms | warn | 310 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
| slow_transaction_per_min | warn | 17.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1338 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 512.1 | 777.2 | 777.2 | 777.2 | 0 |
| turn_complete | 15 | 1919.1 | 5555.2 | 5555.2 | 5555.2 | 0 |
| turns.cancel | 1 | 26.7 | 26.7 | 26.7 | 26.7 | 0 |
| turns.get | 15 | 62.3 | 163.0 | 163.0 | 163.0 | 0 |
| turns.queue.list | 53 | 20.1 | 143.1 | 170.7 | 170.7 | 0 |
| turns.queue.move | 1 | 17.0 | 17.0 | 17.0 | 17.0 | 0 |
| turns.queue.withdraw | 1 | 27.6 | 27.6 | 27.6 | 27.6 | 0 |
| turns.start | 31 | 51.0 | 497.0 | 852.0 | 852.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 961 | 1000 | PASS |
| loop_lag_p99_ms | warn | 961 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 19.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2655 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 662.1 | 1079.9 | 1079.9 | 1079.9 | 0 |
| turn_complete | 22 | 3896.1 | 11376.5 | 13101.7 | 13101.7 | 0 |
| turns.cancel | 1 | 26.7 | 26.7 | 26.7 | 26.7 | 0 |
| turns.get | 22 | 60.1 | 329.8 | 403.1 | 403.1 | 0 |
| turns.queue.list | 49 | 30.6 | 194.1 | 306.8 | 306.8 | 0 |
| turns.queue.move | 1 | 16.4 | 16.4 | 16.4 | 16.4 | 0 |
| turns.queue.withdraw | 1 | 33.1 | 33.1 | 33.1 | 33.1 | 0 |
| turns.start | 44 | 188.9 | 916.1 | 997.1 | 997.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1122 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1122 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 611 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 241 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 643 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 554.0 | 1321.7 | 1321.7 | 1321.7 | 0 |
| turn_complete | 21 | 4039.6 | 7946.1 | 8879.4 | 8879.4 | 0 |
| turns.cancel | 1 | 24.1 | 24.1 | 24.1 | 24.1 | 0 |
| turns.get | 21 | 76.4 | 204.8 | 224.5 | 224.5 | 0 |
| turns.queue.list | 50 | 26.7 | 138.5 | 185.8 | 185.8 | 0 |
| turns.queue.move | 1 | 11.6 | 11.6 | 11.6 | 11.6 | 0 |
| turns.queue.withdraw | 1 | 66.7 | 66.7 | 66.7 | 66.7 | 0 |
| turns.start | 38 | 78.1 | 1729.1 | 1756.0 | 1756.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1477 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1477 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 11.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 422.9 | 670.1 | 670.1 | 670.1 | 0 |
| turn_complete | 20 | 2903.4 | 6585.0 | 7104.5 | 7104.5 | 0 |
| turns.cancel | 1 | 31.1 | 31.1 | 31.1 | 31.1 | 0 |
| turns.get | 20 | 59.7 | 144.0 | 223.7 | 223.7 | 0 |
| turns.queue.list | 53 | 14.9 | 190.0 | 309.8 | 309.8 | 0 |
| turns.queue.move | 1 | 19.0 | 19.0 | 19.0 | 19.0 | 0 |
| turns.queue.withdraw | 1 | 51.1 | 51.1 | 51.1 | 51.1 | 0 |
| turns.start | 37 | 45.8 | 787.0 | 821.1 | 821.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 631 | 1000 | PASS |
| loop_lag_p99_ms | warn | 631 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 636 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 236 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1189 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 11 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 606.5 | 904.8 | 904.8 | 904.8 | 0 |
| turn_complete | 22 | 2916.0 | 9547.4 | 9898.6 | 9898.6 | 0 |
| turns.cancel | 1 | 21.3 | 21.3 | 21.3 | 21.3 | 0 |
| turns.get | 22 | 60.2 | 151.3 | 201.7 | 201.7 | 0 |
| turns.queue.list | 52 | 18.5 | 189.0 | 219.3 | 219.3 | 0 |
| turns.queue.move | 1 | 13.4 | 13.4 | 13.4 | 13.4 | 0 |
| turns.queue.withdraw | 1 | 31.7 | 31.7 | 31.7 | 31.7 | 0 |
| turns.start | 38 | 76.3 | 744.0 | 805.0 | 805.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 961 | 1000 | PASS |
| loop_lag_p99_ms | warn | 961 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 652 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 260 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2097 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 686 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 576.9 | 913.0 | 913.0 | 913.0 | 0 |
| turn_complete | 16 | 3153.7 | 9452.6 | 9452.6 | 9452.6 | 0 |
| turns.cancel | 1 | 26.2 | 26.2 | 26.2 | 26.2 | 0 |
| turns.get | 16 | 56.3 | 164.3 | 164.3 | 164.3 | 0 |
| turns.queue.list | 51 | 27.5 | 154.8 | 231.7 | 231.7 | 0 |
| turns.queue.move | 1 | 14.6 | 14.6 | 14.6 | 14.6 | 0 |
| turns.queue.withdraw | 1 | 44.8 | 44.8 | 44.8 | 44.8 | 0 |
| turns.start | 35 | 57.7 | 1279.0 | 1321.0 | 1321.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 944 | 1000 | PASS |
| loop_lag_p99_ms | warn | 944 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 24 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1205 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 673.9 | 1089.8 | 1089.8 | 1089.8 | 0 |
| turn_complete | 20 | 2991.3 | 8324.1 | 11223.1 | 11223.1 | 0 |
| turns.cancel | 1 | 21.9 | 21.9 | 21.9 | 21.9 | 0 |
| turns.get | 20 | 59.9 | 134.3 | 220.8 | 220.8 | 0 |
| turns.queue.list | 50 | 29.7 | 176.8 | 384.3 | 384.3 | 0 |
| turns.queue.move | 1 | 12.7 | 12.7 | 12.7 | 12.7 | 0 |
| turns.queue.withdraw | 1 | 31.8 | 31.8 | 31.8 | 31.8 | 0 |
| turns.start | 40 | 64.1 | 959.6 | 1014.8 | 1014.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1198 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1198 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 233 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1133 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks between N = 11 and N = 12 (flaky boundary): loop_lag_max_ms; largest passing N = 11

## r5_poll_storm: Poll storm

### N = 4 (40.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.6 | 15.8 | 22.3 | 22.3 | 0 |
| projects.create | 4 | 1183.8 | 2267.3 | 2267.3 | 2267.3 | 0 |
| projects.workspaces.create | 12 | 5798.2 | 6383.4 | 6383.4 | 6383.4 | 0 |
| sessions.list | 41 | 4.1 | 25.2 | 53.2 | 53.2 | 0 |
| sessions.transcript | 205 | 21.6 | 40.6 | 75.1 | 204.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 251 | 1000 | PASS |
| loop_lag_p99_ms | warn | 251 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 5357 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1813 | 5000 | PASS |
| slow_transaction_per_min | warn | 23.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 6367 | 17000 | PASS |
| read_p95_ms | warn | 25.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (48.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.7 | 32.4 | 36.4 | 36.4 | 0 |
| projects.create | 8 | 2318.8 | 4625.0 | 4625.0 | 4625.0 | 0 |
| projects.workspaces.create | 12 | 8315.4 | 10643.0 | 10643.0 | 10643.0 | 0 |
| sessions.list | 41 | 4.5 | 36.8 | 54.9 | 54.9 | 0 |
| sessions.transcript | 205 | 21.2 | 46.4 | 73.8 | 89.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 9886 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1439 | 5000 | PASS |
| slow_transaction_per_min | warn | 24.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 10629 | 17000 | PASS |
| read_p95_ms | warn | 36.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (55.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 19.1 | 27.8 | 27.8 | 0 |
| projects.create | 16 | 4328.9 | 8466.2 | 8466.2 | 8466.2 | 0 |
| projects.workspaces.create | 9 | 11453.1 | 14826.0 | 14826.0 | 14826.0 | 0 |
| sessions.list | 41 | 3.8 | 20.2 | 25.6 | 25.6 | 0 |
| sessions.transcript | 205 | 20.2 | 37.2 | 56.0 | 82.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14226 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1467 | 5000 | PASS |
| slow_transaction_per_min | warn | 26.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14816 | 17000 | PASS |
| read_p95_ms | warn | 20.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 32 (52.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 19.5 | 22.5 | 22.5 | 0 |
| projects.create | 32 | 8865.6 | 15049.8 | 15264.2 | 15264.2 | 4 |
| projects.workspaces.create | 7 | 15050.5 | 15897.8 | 15897.8 | 15897.8 | 4 |
| sessions.list | 41 | 3.8 | 26.2 | 56.2 | 56.2 | 0 |
| sessions.transcript | 205 | 19.6 | 46.3 | 64.6 | 107.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 8 | 0 | FAIL |
| lease_wait_max_ms | warn | 15008 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1279 | 5000 | PASS |
| slow_transaction_per_min | warn | 35.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15883 | 17000 | PASS |
| read_p95_ms | warn | 26.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 8 | 0 | FAIL |
| error_rate_pct | warn | 2.5 | 1 | WARN |

### N = 24 (53.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.4 | 13.1 | 25.4 | 25.4 | 0 |
| projects.create | 24 | 6493.1 | 12187.8 | 12715.7 | 12715.7 | 0 |
| projects.workspaces.create | 9 | 15033.0 | 16110.6 | 16110.6 | 16110.6 | 3 |
| sessions.list | 41 | 3.6 | 30.8 | 46.4 | 46.4 | 0 |
| sessions.transcript | 205 | 19.8 | 47.8 | 64.8 | 105.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 3 | 0 | FAIL |
| lease_wait_max_ms | warn | 15003 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1290 | 5000 | PASS |
| slow_transaction_per_min | warn | 32.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15806 | 17000 | PASS |
| read_p95_ms | warn | 30.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 0.9 | 1 | PASS |

### N = 20 (53.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 18.2 | 22.0 | 22.0 | 0 |
| projects.create | 20 | 5958.2 | 10845.8 | 11347.7 | 11347.7 | 0 |
| projects.workspaces.create | 8 | 13512.4 | 15721.4 | 15721.4 | 15721.4 | 1 |
| sessions.list | 41 | 4.7 | 20.8 | 44.0 | 44.0 | 0 |
| sessions.transcript | 205 | 19.6 | 41.9 | 69.7 | 84.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1419 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15694 | 17000 | PASS |
| read_p95_ms | warn | 20.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

### N = 18 (54.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 19.7 | 27.7 | 27.7 | 0 |
| projects.create | 18 | 5213.1 | 9985.4 | 9985.4 | 9985.4 | 0 |
| projects.workspaces.create | 7 | 12386.8 | 14721.7 | 14721.7 | 14721.7 | 0 |
| sessions.list | 41 | 3.8 | 17.4 | 46.0 | 46.0 | 0 |
| sessions.transcript | 205 | 20.4 | 37.6 | 49.6 | 100.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14115 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1369 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14700 | 17000 | PASS |
| read_p95_ms | warn | 17.4 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20 (54.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.4 | 18.6 | 25.2 | 25.2 | 0 |
| projects.create | 20 | 5693.9 | 11088.5 | 11659.7 | 11659.7 | 0 |
| projects.workspaces.create | 7 | 14282.1 | 15987.0 | 15987.0 | 15987.0 | 1 |
| sessions.list | 41 | 3.9 | 26.0 | 50.2 | 50.2 | 0 |
| sessions.transcript | 205 | 19.9 | 41.1 | 86.5 | 98.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1417 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15927 | 17000 | PASS |
| read_p95_ms | warn | 26.0 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

### N = 20 (67.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 18.6 | 28.9 | 28.9 | 0 |
| projects.create | 20 | 6161.6 | 11329.4 | 11888.3 | 11888.3 | 0 |
| projects.workspaces.create | 6 | 13236.5 | 15366.4 | 15366.4 | 15366.4 | 0 |
| sessions.list | 41 | 3.5 | 26.1 | 45.6 | 45.6 | 0 |
| sessions.transcript | 205 | 19.7 | 48.7 | 90.3 | 185.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14610 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1335 | 5000 | PASS |
| slow_transaction_per_min | warn | 23.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15335 | 17000 | PASS |
| read_p95_ms | warn | 26.1 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks between N = 18 and N = 20 (flaky boundary): lease_wait_timeouts; largest passing N = 18

## r7_transcripts: Long transcripts

### N = 1000 (27.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 2.8 | 22.3 | 33.0 | 33.0 | 0 |
| sessions.list | 82 | 3.2 | 19.6 | 27.5 | 27.5 | 0 |
| sessions.transcript | 410 | 16.6 | 44.1 | 63.2 | 88.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 19.6 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2000 (34.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.0 | 19.7 | 30.2 | 30.2 | 0 |
| sessions.list | 82 | 3.6 | 21.2 | 28.7 | 28.7 | 0 |
| sessions.transcript | 410 | 17.5 | 43.9 | 53.5 | 76.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 21.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 5000 (73.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.0 | 21.5 | 31.0 | 31.0 | 0 |
| sessions.list | 82 | 3.2 | 19.6 | 36.7 | 36.7 | 0 |
| sessions.transcript | 410 | 18.6 | 48.5 | 69.2 | 86.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 19.6 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10000 (205.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.2 | 22.9 | 42.8 | 42.8 | 0 |
| sessions.list | 82 | 3.2 | 22.2 | 39.3 | 39.3 | 0 |
| sessions.transcript | 410 | 20.0 | 48.1 | 71.6 | 89.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 22.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (35.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1035.5 | 2079.0 | 2079.0 | 2079.0 | 0 |
| projects.workspaces.create | 13 | 5080.5 | 5941.0 | 5941.0 | 5941.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 200 | 1000 | PASS |
| loop_lag_p99_ms | warn | 200 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4728 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1653 | 5000 | PASS |
| slow_transaction_per_min | warn | 29.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 5921 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20000 (198 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1047.3 | 2125.2 | 2125.2 | 2125.2 | 0 |
| projects.workspaces.create | 3 | 15041.0 | 15047.4 | 15047.4 | 15047.4 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 3 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| lease_held_max_ms | warn | 5001 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 517 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15005 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 1 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks between N = 13 and N = 14 (flaky boundary): loop_lag_max_ms; largest passing N = 13. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 16: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks at N = 11: loop_lag_max_ms; largest passing N = 10. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks between N = 11 and N = 12 (flaky boundary): loop_lag_max_ms; largest passing N = 11. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks between N = 18 and N = 20 (flaky boundary): lease_wait_timeouts; largest passing N = 18. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:\Users\user\AppData\Local\Temp/x11-reports --name after3
```
