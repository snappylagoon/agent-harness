Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: after1

- Commit: 2acf2d7d6
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x11-x11-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2235.9 s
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
| sessions.create | 1 | 48.2 | 48.2 | 48.2 | 48.2 | 0 |
| turn_complete | 1 | 2181.5 | 2181.5 | 2181.5 | 2181.5 | 0 |
| turns.get | 1 | 124.9 | 124.9 | 124.9 | 124.9 | 0 |
| turns.start | 2 | 31.0 | 144.1 | 144.1 | 144.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 378 | 1000 | PASS |
| loop_lag_p99_ms | warn | 378 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 35.3 | 250.0 | 250.0 | 250.0 | 0 |
| turn_complete | 8 | 1710.4 | 2689.2 | 2689.2 | 2689.2 | 0 |
| turns.get | 8 | 73.4 | 113.5 | 113.5 | 113.5 | 0 |
| turns.start | 10 | 59.1 | 121.9 | 121.9 | 121.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 221 | 1000 | PASS |
| loop_lag_p99_ms | warn | 221 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 9.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3218 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 370.3 | 578.9 | 578.9 | 578.9 | 0 |
| turn_complete | 10 | 2556.4 | 6451.5 | 6451.5 | 6451.5 | 0 |
| turns.get | 10 | 69.1 | 190.1 | 190.1 | 190.1 | 0 |
| turns.start | 14 | 44.2 | 400.9 | 400.9 | 400.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 406 | 1000 | PASS |
| loop_lag_p99_ms | warn | 406 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 230 | 5000 | PASS |
| slow_transaction_per_min | warn | 13.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1640 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 400.6 | 592.7 | 592.7 | 592.7 | 0 |
| turn_complete | 13 | 1911.1 | 4998.1 | 4998.1 | 4998.1 | 0 |
| turns.get | 13 | 62.4 | 182.5 | 182.5 | 182.5 | 0 |
| turns.start | 20 | 46.2 | 460.7 | 485.3 | 485.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 424 | 1000 | PASS |
| loop_lag_p99_ms | warn | 424 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 17.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2685 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 704.3 | 1096.3 | 1096.3 | 1096.3 | 0 |
| turn_complete | 24 | 3590.1 | 9757.7 | 11962.1 | 11962.1 | 0 |
| turns.get | 24 | 56.8 | 112.9 | 159.3 | 159.3 | 0 |
| turns.start | 39 | 103.9 | 867.3 | 890.9 | 890.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1129 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1129 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 17.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 640 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 241 | 5000 | PASS |
| slow_transaction_per_min | warn | 35.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 480.0 | 735.4 | 735.4 | 735.4 | 0 |
| turn_complete | 19 | 2873.7 | 6834.3 | 6834.3 | 6834.3 | 0 |
| turns.get | 19 | 54.1 | 81.4 | 81.4 | 81.4 | 0 |
| turns.start | 29 | 66.9 | 745.3 | 777.6 | 777.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 607 | 1000 | PASS |
| loop_lag_p99_ms | warn | 607 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3471 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 497.6 | 834.8 | 834.8 | 834.8 | 0 |
| turn_complete | 20 | 2539.1 | 8728.0 | 9185.9 | 9185.9 | 0 |
| turns.get | 20 | 57.5 | 160.8 | 170.7 | 170.7 | 0 |
| turns.start | 33 | 135.2 | 539.9 | 615.4 | 615.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1027 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1027 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 848 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1063 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 525.5 | 797.3 | 797.3 | 797.3 | 0 |
| turn_complete | 21 | 3448.6 | 8607.9 | 8996.0 | 8996.0 | 0 |
| turns.get | 21 | 80.7 | 119.3 | 131.8 | 131.8 | 0 |
| turns.start | 32 | 74.2 | 1049.3 | 1055.3 | 1055.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 968 | 1000 | PASS |
| loop_lag_p99_ms | warn | 968 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 841 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1444 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 459.5 | 770.8 | 770.8 | 770.8 | 0 |
| turn_complete | 20 | 3949.7 | 9635.9 | 10146.2 | 10146.2 | 0 |
| turns.get | 20 | 85.0 | 150.3 | 203.2 | 203.2 | 0 |
| turns.start | 33 | 98.9 | 982.9 | 983.5 | 983.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 772 | 1000 | PASS |
| loop_lag_p99_ms | warn | 772 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1508 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 629.1 | 982.7 | 982.7 | 982.7 | 0 |
| turn_complete | 16 | 4051.2 | 11227.6 | 11227.6 | 11227.6 | 0 |
| turns.get | 16 | 57.4 | 210.2 | 210.2 | 210.2 | 0 |
| turns.start | 29 | 82.2 | 595.2 | 666.1 | 666.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 902 | 1000 | PASS |
| loop_lag_p99_ms | warn | 902 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
| slow_transaction_per_min | warn | 24.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2779 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks between N = 13 and N = 14 (flaky boundary): loop_lag_max_ms; largest passing N = 13

## r2_fanout: Sub-agent fan-out

### N = 1 (32.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 32 | 7.0 | 33.9 | 172.7 | 172.7 | 0 |
| sessions.create | 1 | 30.0 | 30.0 | 30.0 | 30.0 | 0 |
| turns.start | 1 | 96.9 | 96.9 | 96.9 | 96.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (32.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 149 | 6.2 | 154.0 | 331.3 | 334.8 | 0 |
| sessions.create | 4 | 228.2 | 341.9 | 341.9 | 341.9 | 0 |
| turn_complete | 1 | 14.0 | 14.0 | 14.0 | 14.0 | 0 |
| turns.get | 1 | 28.1 | 28.1 | 28.1 | 28.1 | 0 |
| turns.start | 5 | 42.5 | 323.9 | 323.9 | 323.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 294 | 1000 | PASS |
| loop_lag_p99_ms | warn | 294 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 478 | 43.1 | 431.9 | 1561.9 | 1760.6 | 0 |
| sessions.create | 16 | 701.3 | 1070.3 | 1070.3 | 1070.3 | 0 |
| turn_complete | 11 | 210.0 | 5825.8 | 5825.8 | 5825.8 | 0 |
| turns.get | 11 | 55.1 | 116.2 | 116.2 | 116.2 | 0 |
| turns.start | 27 | 31.3 | 201.9 | 1767.6 | 1767.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1533 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1533 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 15 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 16: loop_lag_max_ms; largest passing N = 4

## r3_spam: Message spam

### N = 1 (32.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 42.9 | 42.9 | 42.9 | 42.9 | 0 |
| turns.cancel | 1 | 19.5 | 19.5 | 19.5 | 19.5 | 0 |
| turns.queue.list | 65 | 9.1 | 14.7 | 56.8 | 56.8 | 0 |
| turns.queue.move | 1 | 10.1 | 10.1 | 10.1 | 10.1 | 0 |
| turns.queue.withdraw | 1 | 19.7 | 19.7 | 19.7 | 19.7 | 0 |
| turns.start | 8 | 36.9 | 174.6 | 174.6 | 174.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 321.6 | 469.5 | 469.5 | 469.5 | 0 |
| turns.cancel | 4 | 24.9 | 79.3 | 79.3 | 79.3 | 0 |
| turns.queue.list | 243 | 7.7 | 87.6 | 296.0 | 300.6 | 0 |
| turns.queue.move | 4 | 74.1 | 185.9 | 185.9 | 185.9 | 0 |
| turns.queue.withdraw | 4 | 108.7 | 133.2 | 133.2 | 133.2 | 0 |
| turns.start | 32 | 35.2 | 396.7 | 403.6 | 403.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 447 | 1000 | PASS |
| loop_lag_p99_ms | warn | 447 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 669 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 231 | 5000 | PASS |
| slow_transaction_per_min | warn | 9.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (38.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 742.4 | 1066.8 | 1066.8 | 1066.8 | 0 |
| turns.cancel | 16 | 22.4 | 913.2 | 913.2 | 913.2 | 0 |
| turns.queue.list | 548 | 63.1 | 439.1 | 597.8 | 756.0 | 0 |
| turns.queue.move | 16 | 329.7 | 608.7 | 608.7 | 608.7 | 0 |
| turns.queue.withdraw | 16 | 396.9 | 851.8 | 851.8 | 851.8 | 0 |
| turns.start | 128 | 36.8 | 1704.8 | 1741.7 | 1757.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1571 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1571 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 26.2 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1969 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 270 | 5000 | PASS |
| slow_transaction_per_min | warn | 37.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 553.3 | 871.2 | 871.2 | 871.2 | 0 |
| turns.cancel | 10 | 20.4 | 529.3 | 529.3 | 529.3 | 0 |
| turns.queue.list | 454 | 19.2 | 226.4 | 569.0 | 570.4 | 0 |
| turns.queue.move | 10 | 212.4 | 354.2 | 354.2 | 354.2 | 0 |
| turns.queue.withdraw | 10 | 266.0 | 556.8 | 556.8 | 556.8 | 0 |
| turns.start | 80 | 41.6 | 1456.1 | 1495.2 | 1495.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1326 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1326 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 15.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1936 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 239 | 5000 | PASS |
| slow_transaction_per_min | warn | 33.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 7 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 549.9 | 780.4 | 780.4 | 780.4 | 0 |
| turns.cancel | 7 | 339.4 | 352.5 | 352.5 | 352.5 | 0 |
| turns.queue.list | 360 | 10.5 | 148.0 | 369.7 | 403.4 | 0 |
| turns.queue.move | 7 | 286.7 | 332.4 | 332.4 | 332.4 | 0 |
| turns.queue.withdraw | 7 | 190.8 | 404.4 | 404.4 | 404.4 | 0 |
| turns.start | 56 | 42.9 | 758.1 | 796.9 | 796.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 730 | 1000 | PASS |
| loop_lag_p99_ms | warn | 730 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1092 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 21.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 583.6 | 869.8 | 869.8 | 869.8 | 0 |
| turns.cancel | 8 | 24.4 | 239.5 | 239.5 | 239.5 | 0 |
| turns.queue.list | 391 | 18.1 | 184.2 | 593.3 | 595.2 | 0 |
| turns.queue.move | 8 | 142.4 | 310.3 | 310.3 | 310.3 | 0 |
| turns.queue.withdraw | 8 | 239.4 | 434.7 | 434.7 | 434.7 | 0 |
| turns.start | 64 | 41.3 | 1137.8 | 1150.6 | 1150.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 956 | 1000 | PASS |
| loop_lag_p99_ms | warn | 956 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1296 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 231 | 5000 | PASS |
| slow_transaction_per_min | warn | 31.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1564 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 686.6 | 1142.3 | 1142.3 | 1142.3 | 0 |
| turns.cancel | 10 | 24.8 | 604.4 | 604.4 | 604.4 | 0 |
| turns.queue.list | 440 | 22.6 | 224.3 | 526.5 | 535.2 | 0 |
| turns.queue.move | 10 | 233.3 | 385.1 | 385.1 | 385.1 | 0 |
| turns.queue.withdraw | 10 | 246.5 | 561.0 | 561.0 | 561.0 | 0 |
| turns.start | 80 | 63.6 | 1559.7 | 1650.2 | 1650.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1525 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1525 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 19.2 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1893 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 236 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 572.2 | 899.2 | 899.2 | 899.2 | 0 |
| turns.cancel | 10 | 23.1 | 555.5 | 555.5 | 555.5 | 0 |
| turns.queue.list | 462 | 15.8 | 205.5 | 603.2 | 628.1 | 0 |
| turns.queue.move | 10 | 215.9 | 377.9 | 377.9 | 377.9 | 0 |
| turns.queue.withdraw | 10 | 286.6 | 550.4 | 550.4 | 550.4 | 0 |
| turns.start | 80 | 34.1 | 1273.4 | 1328.5 | 1328.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1179 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1179 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1939 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 10: loop_lag_max_ms; largest passing N = 8

## r4_queue_delete: Queue and delete spam

### N = 1 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 3 | 421.3 | 453.3 | 453.3 | 453.3 | 0 |
| turn_complete | 5 | 2851.8 | 16249.8 | 16249.8 | 16249.8 | 0 |
| turns.cancel | 1 | 14.9 | 14.9 | 14.9 | 14.9 | 0 |
| turns.get | 5 | 65.5 | 94.3 | 94.3 | 94.3 | 0 |
| turns.queue.list | 63 | 9.1 | 71.7 | 105.5 | 105.5 | 0 |
| turns.queue.move | 1 | 18.4 | 18.4 | 18.4 | 18.4 | 0 |
| turns.queue.withdraw | 1 | 16.6 | 16.6 | 16.6 | 16.6 | 0 |
| turns.start | 13 | 42.6 | 160.9 | 160.9 | 160.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 5967 | 4300 | WARN |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 38.4 | 332.4 | 332.4 | 332.4 | 0 |
| sessions.delete | 2 | 98.9 | 12141.8 | 12141.8 | 12141.8 | 1 |
| turn_complete | 10 | 2336.0 | 5814.7 | 5814.7 | 5814.7 | 0 |
| turns.cancel | 1 | 14.7 | 14.7 | 14.7 | 14.7 | 0 |
| turns.get | 10 | 51.5 | 93.3 | 93.3 | 93.3 | 0 |
| turns.queue.list | 59 | 10.5 | 154.1 | 424.3 | 424.3 | 0 |
| turns.queue.move | 1 | 7.3 | 7.3 | 7.3 | 7.3 | 0 |
| turns.queue.withdraw | 1 | 23.3 | 23.3 | 23.3 | 23.3 | 0 |
| turns.start | 20 | 41.9 | 185.4 | 206.3 | 206.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 498 | 1000 | PASS |
| loop_lag_p99_ms | warn | 498 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 230 | 5000 | PASS |
| slow_transaction_per_min | warn | 12.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2300 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 12107 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |

### N = 4 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 323.5 | 518.4 | 518.4 | 518.4 | 0 |
| turn_complete | 13 | 2275.2 | 4892.5 | 4892.5 | 4892.5 | 0 |
| turns.cancel | 1 | 26.7 | 26.7 | 26.7 | 26.7 | 0 |
| turns.get | 13 | 64.9 | 138.3 | 138.3 | 138.3 | 0 |
| turns.queue.list | 57 | 15.3 | 139.8 | 311.8 | 311.8 | 0 |
| turns.queue.move | 1 | 9.8 | 9.8 | 9.8 | 9.8 | 0 |
| turns.queue.withdraw | 1 | 32.6 | 32.6 | 32.6 | 32.6 | 0 |
| turns.start | 25 | 61.8 | 453.4 | 507.0 | 507.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 411 | 1000 | PASS |
| loop_lag_p99_ms | warn | 411 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 16.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2528 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 481.1 | 796.8 | 796.8 | 796.8 | 0 |
| turn_complete | 16 | 2853.4 | 6746.9 | 6746.9 | 6746.9 | 0 |
| turns.cancel | 1 | 26.4 | 26.4 | 26.4 | 26.4 | 0 |
| turns.get | 16 | 56.2 | 294.8 | 294.8 | 294.8 | 0 |
| turns.queue.list | 52 | 17.2 | 244.9 | 303.2 | 303.2 | 0 |
| turns.queue.move | 1 | 20.7 | 20.7 | 20.7 | 20.7 | 0 |
| turns.queue.withdraw | 1 | 27.7 | 27.7 | 27.7 | 27.7 | 0 |
| turns.start | 33 | 77.2 | 676.0 | 901.9 | 901.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 985 | 1000 | PASS |
| loop_lag_p99_ms | warn | 985 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 651 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1476 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 643 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 830.8 | 1502.6 | 1502.6 | 1502.6 | 0 |
| turn_complete | 21 | 5111.9 | 11297.4 | 15379.7 | 15379.7 | 0 |
| turns.cancel | 1 | 29.0 | 29.0 | 29.0 | 29.0 | 0 |
| turns.get | 21 | 65.8 | 196.6 | 209.0 | 209.0 | 0 |
| turns.queue.list | 48 | 22.0 | 165.8 | 296.7 | 296.7 | 0 |
| turns.queue.move | 1 | 16.8 | 16.8 | 16.8 | 16.8 | 0 |
| turns.queue.withdraw | 1 | 27.8 | 27.8 | 27.8 | 27.8 | 0 |
| turns.start | 42 | 88.9 | 1213.9 | 1355.9 | 1355.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1355 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1355 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 16 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 655 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 237 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 477.4 | 816.7 | 816.7 | 816.7 | 0 |
| turn_complete | 19 | 3949.1 | 9026.5 | 9026.5 | 9026.5 | 0 |
| turns.cancel | 1 | 30.0 | 30.0 | 30.0 | 30.0 | 0 |
| turns.get | 19 | 76.6 | 158.1 | 158.1 | 158.1 | 0 |
| turns.queue.list | 53 | 19.2 | 136.8 | 152.5 | 152.5 | 0 |
| turns.queue.move | 1 | 18.7 | 18.7 | 18.7 | 18.7 | 0 |
| turns.queue.withdraw | 1 | 38.8 | 38.8 | 38.8 | 38.8 | 0 |
| turns.start | 37 | 79.8 | 651.1 | 1061.1 | 1061.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1081 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1081 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 861 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 250 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3327 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 12 | 536.4 | 800.9 | 800.9 | 800.9 | 0 |
| turn_complete | 16 | 2908.7 | 10102.0 | 10102.0 | 10102.0 | 0 |
| turns.cancel | 1 | 21.1 | 21.1 | 21.1 | 21.1 | 0 |
| turns.get | 16 | 57.0 | 239.4 | 239.4 | 239.4 | 0 |
| turns.queue.list | 54 | 19.6 | 183.3 | 214.5 | 214.5 | 0 |
| turns.queue.move | 1 | 28.7 | 28.7 | 28.7 | 28.7 | 0 |
| turns.queue.withdraw | 1 | 30.8 | 30.8 | 30.8 | 30.8 | 0 |
| turns.start | 35 | 67.9 | 713.7 | 724.0 | 724.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 766 | 1000 | PASS |
| loop_lag_p99_ms | warn | 766 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 705 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 21.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 723 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 11 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 13 | 492.0 | 773.3 | 773.3 | 773.3 | 0 |
| turn_complete | 16 | 3293.0 | 8306.7 | 8306.7 | 8306.7 | 0 |
| turns.cancel | 1 | 26.6 | 26.6 | 26.6 | 26.6 | 0 |
| turns.get | 16 | 60.1 | 124.8 | 124.8 | 124.8 | 0 |
| turns.queue.list | 53 | 16.2 | 120.6 | 195.4 | 195.4 | 0 |
| turns.queue.move | 1 | 13.1 | 13.1 | 13.1 | 13.1 | 0 |
| turns.queue.withdraw | 1 | 53.8 | 53.8 | 53.8 | 53.8 | 0 |
| turns.start | 33 | 66.5 | 1040.8 | 1042.1 | 1042.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 838 | 1000 | PASS |
| loop_lag_p99_ms | warn | 838 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 601 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 19.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1688 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 521.9 | 879.4 | 879.4 | 879.4 | 0 |
| turn_complete | 11 | 4017.4 | 8216.5 | 8216.5 | 8216.5 | 0 |
| turns.cancel | 1 | 30.8 | 30.8 | 30.8 | 30.8 | 0 |
| turns.get | 11 | 60.1 | 130.3 | 130.3 | 130.3 | 0 |
| turns.queue.list | 54 | 9.4 | 108.2 | 196.3 | 196.3 | 0 |
| turns.queue.move | 1 | 18.6 | 18.6 | 18.6 | 18.6 | 0 |
| turns.queue.withdraw | 1 | 39.1 | 39.1 | 39.1 | 39.1 | 0 |
| turns.start | 31 | 53.9 | 700.4 | 1093.6 | 1093.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1262 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1262 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 16.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 542.5 | 867.8 | 867.8 | 867.8 | 0 |
| turn_complete | 12 | 2707.1 | 8858.8 | 8858.8 | 8858.8 | 0 |
| turns.cancel | 1 | 26.0 | 26.0 | 26.0 | 26.0 | 0 |
| turns.get | 12 | 59.1 | 99.5 | 99.5 | 99.5 | 0 |
| turns.queue.list | 53 | 14.6 | 134.0 | 175.9 | 175.9 | 0 |
| turns.queue.move | 1 | 17.5 | 17.5 | 17.5 | 17.5 | 0 |
| turns.queue.withdraw | 1 | 33.5 | 33.5 | 33.5 | 33.5 | 0 |
| turns.start | 32 | 53.7 | 1216.0 | 1246.4 | 1246.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1156 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1156 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 16.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2089 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 12: loop_lag_max_ms; largest passing N = 11

## r5_poll_storm: Poll storm

### N = 4 (43.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.7 | 31.3 | 80.1 | 80.1 | 0 |
| projects.create | 4 | 1330.1 | 2451.6 | 2451.6 | 2451.6 | 0 |
| projects.workspaces.create | 12 | 5449.2 | 6603.3 | 6603.3 | 6603.3 | 0 |
| sessions.list | 41 | 4.2 | 22.2 | 29.4 | 29.4 | 0 |
| sessions.transcript | 205 | 21.6 | 46.3 | 81.3 | 239.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 236 | 1000 | PASS |
| loop_lag_p99_ms | warn | 236 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 5097 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1849 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 6586 | 17000 | PASS |
| read_p95_ms | warn | 22.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (47.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.6 | 21.1 | 63.1 | 63.1 | 0 |
| projects.create | 8 | 2259.5 | 4579.3 | 4579.3 | 4579.3 | 0 |
| projects.workspaces.create | 11 | 8717.3 | 11623.4 | 11623.4 | 11623.4 | 0 |
| sessions.list | 41 | 4.2 | 21.5 | 36.5 | 36.5 | 0 |
| sessions.transcript | 205 | 21.9 | 52.7 | 83.4 | 120.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 10150 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1595 | 5000 | PASS |
| slow_transaction_per_min | warn | 23.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 11609 | 17000 | PASS |
| read_p95_ms | warn | 21.5 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (55.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 22.3 | 48.0 | 48.0 | 0 |
| projects.create | 16 | 4224.1 | 8112.2 | 8112.2 | 8112.2 | 0 |
| projects.workspaces.create | 9 | 11236.2 | 14857.5 | 14857.5 | 14857.5 | 0 |
| sessions.list | 41 | 4.3 | 38.3 | 60.5 | 60.5 | 0 |
| sessions.transcript | 205 | 20.3 | 44.5 | 59.5 | 91.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14350 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1458 | 5000 | PASS |
| slow_transaction_per_min | warn | 26.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14832 | 17000 | PASS |
| read_p95_ms | warn | 38.3 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 32 (53.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 20.5 | 28.7 | 28.7 | 0 |
| projects.create | 32 | 8807.7 | 15068.8 | 15373.9 | 15373.9 | 3 |
| projects.workspaces.create | 8 | 15030.1 | 16268.3 | 16268.3 | 16268.3 | 4 |
| sessions.list | 41 | 3.8 | 30.3 | 43.6 | 43.6 | 0 |
| sessions.transcript | 205 | 17.6 | 44.0 | 94.6 | 129.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 7 | 0 | FAIL |
| lease_wait_max_ms | warn | 15018 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1387 | 5000 | PASS |
| slow_transaction_per_min | warn | 37.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 16241 | 17000 | PASS |
| read_p95_ms | warn | 30.3 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 7 | 0 | FAIL |
| error_rate_pct | warn | 2.1 | 1 | WARN |

### N = 24 (53.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 19.3 | 39.2 | 39.2 | 0 |
| projects.create | 24 | 6540.0 | 12605.7 | 13087.4 | 13087.4 | 0 |
| projects.workspaces.create | 8 | 15025.6 | 16029.6 | 16029.6 | 16029.6 | 2 |
| sessions.list | 41 | 3.7 | 30.0 | 54.6 | 54.6 | 0 |
| sessions.transcript | 205 | 19.5 | 45.6 | 92.7 | 109.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 2 | 0 | FAIL |
| lease_wait_max_ms | warn | 15005 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1258 | 5000 | PASS |
| slow_transaction_per_min | warn | 32.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15856 | 17000 | PASS |
| read_p95_ms | warn | 30.0 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 2 | 0 | FAIL |
| error_rate_pct | warn | 0.6 | 1 | PASS |

### N = 20 (53.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.5 | 17.8 | 37.5 | 37.5 | 0 |
| projects.create | 20 | 5998.2 | 10726.1 | 11339.3 | 11339.3 | 0 |
| projects.workspaces.create | 7 | 13365.9 | 15015.8 | 15015.8 | 15015.8 | 1 |
| sessions.list | 41 | 6.3 | 26.2 | 38.8 | 38.8 | 0 |
| sessions.transcript | 205 | 20.1 | 49.6 | 92.0 | 103.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1459 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14944 | 17000 | PASS |
| read_p95_ms | warn | 26.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

### N = 18 (54.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 19.4 | 49.1 | 49.1 | 0 |
| projects.create | 18 | 4884.9 | 9793.3 | 9793.3 | 9793.3 | 0 |
| projects.workspaces.create | 8 | 12616.1 | 15530.5 | 15530.5 | 15530.5 | 0 |
| sessions.list | 41 | 3.7 | 20.6 | 47.0 | 47.0 | 0 |
| sessions.transcript | 205 | 19.5 | 46.4 | 61.3 | 73.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14980 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1333 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15518 | 17000 | PASS |
| read_p95_ms | warn | 20.6 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20 (69 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.2 | 25.4 | 35.8 | 35.8 | 0 |
| projects.create | 20 | 5708.8 | 10698.6 | 11189.0 | 11189.0 | 0 |
| projects.workspaces.create | 8 | 13388.7 | 15667.5 | 15667.5 | 15667.5 | 1 |
| sessions.list | 41 | 4.4 | 45.5 | 52.2 | 52.2 | 0 |
| sessions.transcript | 205 | 19.2 | 61.8 | 98.7 | 170.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15002 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1406 | 5000 | PASS |
| slow_transaction_per_min | warn | 23.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15619 | 17000 | PASS |
| read_p95_ms | warn | 45.5 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

### N = 20 (52 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.3 | 20.5 | 32.0 | 32.0 | 0 |
| projects.create | 20 | 5908.7 | 11368.0 | 12048.3 | 12048.3 | 0 |
| projects.workspaces.create | 7 | 14391.9 | 15842.8 | 15842.8 | 15842.8 | 1 |
| sessions.list | 41 | 5.5 | 24.8 | 46.0 | 46.0 | 0 |
| sessions.transcript | 205 | 21.6 | 39.4 | 76.9 | 102.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1315 | 5000 | PASS |
| slow_transaction_per_min | warn | 30 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15807 | 17000 | PASS |
| read_p95_ms | warn | 24.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

Breaking point: breaks at N = 20: lease_wait_timeouts; largest passing N = 18

## r7_transcripts: Long transcripts

### N = 1000 (28 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.1 | 24.4 | 45.9 | 45.9 | 0 |
| sessions.list | 82 | 3.5 | 21.2 | 39.8 | 39.8 | 0 |
| sessions.transcript | 410 | 18.9 | 44.0 | 68.7 | 119.6 | 0 |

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

### N = 2000 (34.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 2.9 | 20.3 | 46.8 | 46.8 | 0 |
| sessions.list | 82 | 2.6 | 23.6 | 52.8 | 52.8 | 0 |
| sessions.transcript | 410 | 17.7 | 44.2 | 69.3 | 80.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 23.6 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 5000 (74.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 2.9 | 20.9 | 46.9 | 46.9 | 0 |
| sessions.list | 82 | 3.5 | 21.4 | 33.4 | 33.4 | 0 |
| sessions.transcript | 410 | 18.6 | 41.0 | 73.5 | 91.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 21.4 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10000 (203.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.0 | 23.9 | 49.2 | 49.2 | 0 |
| sessions.list | 82 | 3.0 | 20.8 | 42.9 | 42.9 | 0 |
| sessions.transcript | 410 | 18.5 | 49.6 | 65.8 | 93.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 20.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (35.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1120.3 | 2094.9 | 2094.9 | 2094.9 | 0 |
| projects.workspaces.create | 13 | 5209.1 | 6057.4 | 6057.4 | 6057.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 377 | 1000 | PASS |
| loop_lag_p99_ms | warn | 377 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4820 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1948 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 6038 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20000 (191 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1116.3 | 2210.7 | 2210.7 | 2210.7 | 0 |
| projects.workspaces.create | 3 | 15045.5 | 15056.2 | 15056.2 | 15056.2 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 3 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| lease_held_max_ms | warn | 5002 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 540 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15004 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 1 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks between N = 13 and N = 14 (flaky boundary): loop_lag_max_ms; largest passing N = 13. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 16: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks at N = 10: loop_lag_max_ms; largest passing N = 8. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks at N = 12: loop_lag_max_ms; largest passing N = 11. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks at N = 20: lease_wait_timeouts; largest passing N = 18. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:\Users\user\AppData\Local\Temp/x11-reports --name after1
```
