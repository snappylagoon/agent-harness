Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: after2

- Commit: 2acf2d7d6
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x11-x11-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 2294.3 s
- Verdict: FAIL

## What could not be run

- R2 part not built: F children per lead: the `fanout` script has a fixed child count
- R2 part not built: the `deep_nest` script
- R3 part not built: a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)
- R4 part not built: a delete with held children, a held question and an open approval in one session
- R10 part not built: a `tools_mix` script that runs git through the bash tool

## Scenarios

## r1_sessions: Concurrent sessions

### N = 1 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 38.6 | 38.6 | 38.6 | 38.6 | 0 |
| turn_complete | 5 | 1569.9 | 3944.8 | 3944.8 | 3944.8 | 0 |
| turns.get | 5 | 90.2 | 92.6 | 92.6 | 92.6 | 0 |
| turns.start | 5 | 54.0 | 64.7 | 64.7 | 64.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2 (33.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 2 | 45.7 | 322.9 | 322.9 | 322.9 | 0 |
| turn_complete | 2 | 1852.5 | 2396.8 | 2396.8 | 2396.8 | 0 |
| turns.get | 2 | 87.8 | 116.1 | 116.1 | 116.1 | 0 |
| turns.start | 4 | 44.4 | 83.3 | 83.3 | 83.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 227 | 1000 | PASS |
| loop_lag_p99_ms | warn | 227 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1273 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 348.9 | 478.7 | 478.7 | 478.7 | 0 |
| turn_complete | 7 | 1826.2 | 4022.3 | 4022.3 | 4022.3 | 0 |
| turns.get | 7 | 75.8 | 103.5 | 103.5 | 103.5 | 0 |
| turns.start | 11 | 64.1 | 421.1 | 421.1 | 421.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 276 | 1000 | PASS |
| loop_lag_p99_ms | warn | 276 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 11.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (39.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 401.1 | 576.6 | 576.6 | 576.6 | 0 |
| turn_complete | 17 | 3477.6 | 10005.6 | 10005.6 | 10005.6 | 0 |
| turns.get | 17 | 61.5 | 389.3 | 389.3 | 389.3 | 0 |
| turns.start | 25 | 118.0 | 339.8 | 368.4 | 368.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 598 | 1000 | PASS |
| loop_lag_p99_ms | warn | 598 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 832 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 247 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1225 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 559.2 | 888.3 | 888.3 | 888.3 | 0 |
| turn_complete | 16 | 3253.0 | 6182.2 | 6182.2 | 6182.2 | 0 |
| turns.get | 16 | 55.8 | 133.9 | 133.9 | 133.9 | 0 |
| turns.start | 31 | 65.5 | 1198.4 | 1202.8 | 1202.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 889 | 1000 | PASS |
| loop_lag_p99_ms | warn | 889 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 243 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2897 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 32 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 32 | 917.0 | 1642.4 | 1706.5 | 1706.5 | 0 |
| turn_complete | 25 | 7103.9 | 14925.4 | 16494.0 | 16494.0 | 0 |
| turns.get | 25 | 103.3 | 388.3 | 388.7 | 388.7 | 0 |
| turns.start | 53 | 391.9 | 2280.1 | 2380.4 | 2380.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1537 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1537 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 32 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 900 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 241 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 918 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 24 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 24 | 834.1 | 1222.4 | 1291.8 | 1291.8 | 0 |
| turn_complete | 20 | 3973.8 | 9268.7 | 12443.9 | 12443.9 | 0 |
| turns.get | 20 | 56.6 | 156.8 | 165.3 | 165.3 | 0 |
| turns.start | 44 | 121.3 | 948.5 | 1075.8 | 1075.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1205 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1205 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 18.2 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 265 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1105 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 20 | 627.0 | 1009.3 | 1070.9 | 1070.9 | 0 |
| turn_complete | 26 | 4839.1 | 12991.9 | 13379.2 | 13379.2 | 0 |
| turns.get | 25 | 88.4 | 270.1 | 273.3 | 273.3 | 0 |
| turns.start | 39 | 190.1 | 883.5 | 1120.4 | 1120.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1038 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1038 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 839 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 238 | 5000 | PASS |
| slow_transaction_per_min | warn | 26.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 862 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 18 (39.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 798.7 | 1371.6 | 1371.6 | 1371.6 | 0 |
| turn_complete | 24 | 2952.6 | 10479.2 | 14102.5 | 14102.5 | 0 |
| turns.get | 24 | 64.6 | 141.9 | 149.6 | 149.6 | 0 |
| turns.start | 40 | 151.4 | 1042.1 | 1130.5 | 1130.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1264 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1264 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 21.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1070 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 242 | 5000 | PASS |
| slow_transaction_per_min | warn | 28.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1560 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 18 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 712.9 | 1148.8 | 1148.8 | 1148.8 | 0 |
| turn_complete | 21 | 4676.8 | 10956.9 | 11066.9 | 11066.9 | 0 |
| turns.get | 21 | 59.7 | 170.5 | 190.5 | 190.5 | 0 |
| turns.start | 39 | 216.7 | 911.7 | 968.8 | 968.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1143 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1143 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 612 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 234 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2344 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| slow_request_p99_ms | warn | 629 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 18 (39.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 558.5 | 938.9 | 938.9 | 938.9 | 0 |
| turn_complete | 21 | 3527.7 | 7934.3 | 11351.8 | 11351.8 | 0 |
| turns.get | 21 | 63.2 | 227.2 | 252.4 | 252.4 | 0 |
| turns.start | 39 | 64.6 | 1360.4 | 1386.6 | 1386.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1034 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1034 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 18: loop_lag_max_ms; largest passing N = 16

## r2_fanout: Sub-agent fan-out

### N = 1 (29.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 32 | 7.3 | 13.6 | 119.5 | 119.5 | 0 |
| sessions.create | 1 | 42.2 | 42.2 | 42.2 | 42.2 | 0 |
| turns.start | 1 | 66.9 | 66.9 | 66.9 | 66.9 | 0 |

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

### N = 4 (32.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 157 | 5.4 | 87.2 | 250.7 | 309.5 | 0 |
| sessions.create | 4 | 256.0 | 363.4 | 363.4 | 363.4 | 0 |
| turn_complete | 1 | 9.0 | 9.0 | 9.0 | 9.0 | 0 |
| turns.get | 1 | 38.6 | 38.6 | 38.6 | 38.6 | 0 |
| turns.start | 5 | 53.6 | 316.6 | 316.6 | 316.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 227 | 1000 | PASS |
| loop_lag_p99_ms | warn | 227 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 456 | 30.1 | 598.5 | 904.0 | 1120.9 | 0 |
| sessions.create | 16 | 728.7 | 1276.9 | 1276.9 | 1276.9 | 0 |
| turn_complete | 7 | 79.2 | 4081.0 | 4081.0 | 4081.0 | 0 |
| turns.get | 7 | 27.9 | 82.3 | 82.3 | 82.3 | 0 |
| turns.start | 23 | 39.7 | 276.4 | 1163.3 | 1163.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 984 | 1000 | PASS |
| loop_lag_p99_ms | warn | 984 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 11.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1452 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 32 (39.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| jobs.list | 503 | 77.6 | 1320.8 | 2672.1 | 3017.8 | 0 |
| sessions.create | 32 | 1468.0 | 2392.0 | 2446.2 | 2446.2 | 0 |
| turn_complete | 16 | 2589.1 | 9927.1 | 9927.1 | 9927.1 | 0 |
| turns.get | 16 | 49.4 | 210.2 | 210.2 | 210.2 | 0 |
| turns.start | 43 | 38.8 | 276.1 | 3064.8 | 3064.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2088 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2088 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 15.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 948 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 15.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 950 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 32: loop_lag_max_ms; largest passing N = 16

## r3_spam: Message spam

### N = 1 (32.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 1 | 47.0 | 47.0 | 47.0 | 47.0 | 0 |
| turns.cancel | 1 | 16.0 | 16.0 | 16.0 | 16.0 | 0 |
| turns.queue.list | 65 | 9.1 | 17.6 | 76.9 | 76.9 | 0 |
| turns.queue.move | 1 | 8.1 | 8.1 | 8.1 | 8.1 | 0 |
| turns.queue.withdraw | 1 | 15.3 | 15.3 | 15.3 | 15.3 | 0 |
| turns.start | 8 | 35.5 | 170.9 | 170.9 | 170.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 229 | 1000 | PASS |
| loop_lag_p99_ms | warn | 229 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 356.5 | 496.5 | 496.5 | 496.5 | 0 |
| turns.cancel | 4 | 27.5 | 91.2 | 91.2 | 91.2 | 0 |
| turns.queue.list | 233 | 8.6 | 92.0 | 202.2 | 203.4 | 0 |
| turns.queue.move | 5 | 90.1 | 123.3 | 123.3 | 123.3 | 0 |
| turns.queue.withdraw | 5 | 106.1 | 128.6 | 128.6 | 128.6 | 0 |
| turns.start | 40 | 30.2 | 353.9 | 394.1 | 394.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 448 | 1000 | PASS |
| loop_lag_p99_ms | warn | 448 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 642 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 17.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2606 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (39.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 846.3 | 1357.4 | 1357.4 | 1357.4 | 0 |
| turns.cancel | 16 | 21.4 | 926.5 | 926.5 | 926.5 | 0 |
| turns.queue.list | 574 | 44.5 | 402.6 | 623.7 | 827.6 | 0 |
| turns.queue.move | 16 | 334.1 | 609.2 | 609.2 | 609.2 | 0 |
| turns.queue.withdraw | 16 | 413.4 | 793.0 | 793.0 | 793.0 | 0 |
| turns.start | 128 | 65.7 | 1920.0 | 1987.7 | 1993.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1867 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1867 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 26.1 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1951 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 262 | 5000 | PASS |
| slow_transaction_per_min | warn | 39.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 621.2 | 943.8 | 943.8 | 943.8 | 0 |
| turns.cancel | 10 | 24.0 | 588.3 | 588.3 | 588.3 | 0 |
| turns.queue.list | 448 | 33.6 | 302.0 | 502.4 | 517.5 | 0 |
| turns.queue.move | 10 | 177.8 | 367.0 | 367.0 | 367.0 | 0 |
| turns.queue.withdraw | 10 | 260.4 | 497.6 | 497.6 | 497.6 | 0 |
| turns.start | 80 | 29.2 | 1206.8 | 1253.3 | 1253.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1086 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1086 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 20.9 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1924 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 234 | 5000 | PASS |
| slow_transaction_per_min | warn | 33.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1708 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 7 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 7 | 560.3 | 770.5 | 770.5 | 770.5 | 0 |
| turns.cancel | 7 | 24.4 | 331.8 | 331.8 | 331.8 | 0 |
| turns.queue.list | 390 | 7.9 | 100.1 | 265.5 | 348.3 | 0 |
| turns.queue.move | 7 | 128.6 | 220.1 | 220.1 | 220.1 | 0 |
| turns.queue.withdraw | 7 | 182.4 | 349.5 | 349.5 | 349.5 | 0 |
| turns.start | 56 | 44.3 | 696.8 | 753.2 | 753.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 744 | 1000 | PASS |
| loop_lag_p99_ms | warn | 744 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1294 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 16 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1177 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 8 | 484.5 | 762.4 | 762.4 | 762.4 | 0 |
| turns.cancel | 8 | 304.3 | 332.8 | 332.8 | 332.8 | 0 |
| turns.queue.list | 408 | 9.6 | 169.1 | 289.7 | 501.3 | 0 |
| turns.queue.move | 9 | 264.8 | 308.2 | 308.2 | 308.2 | 0 |
| turns.queue.withdraw | 9 | 204.9 | 436.8 | 436.8 | 436.8 | 0 |
| turns.start | 72 | 39.3 | 782.6 | 825.9 | 825.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 702 | 1000 | PASS |
| loop_lag_p99_ms | warn | 702 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1117 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 231 | 5000 | PASS |
| slow_transaction_per_min | warn | 24 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2014 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 655.2 | 1292.4 | 1292.4 | 1292.4 | 0 |
| turns.cancel | 10 | 24.6 | 580.9 | 580.9 | 580.9 | 0 |
| turns.queue.list | 440 | 18.7 | 297.5 | 465.4 | 494.1 | 0 |
| turns.queue.move | 10 | 233.3 | 382.4 | 382.4 | 382.4 | 0 |
| turns.queue.withdraw | 10 | 237.9 | 530.3 | 530.3 | 530.3 | 0 |
| turns.start | 80 | 78.9 | 1686.3 | 1797.4 | 1797.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1662 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1662 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 17.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1927 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 238 | 5000 | PASS |
| slow_transaction_per_min | warn | 31.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1236 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 568.9 | 900.6 | 900.6 | 900.6 | 0 |
| turns.cancel | 10 | 22.6 | 544.2 | 544.2 | 544.2 | 0 |
| turns.queue.list | 461 | 29.7 | 290.2 | 457.9 | 491.6 | 0 |
| turns.queue.move | 10 | 205.1 | 367.4 | 367.4 | 367.4 | 0 |
| turns.queue.withdraw | 10 | 265.0 | 502.4 | 502.4 | 502.4 | 0 |
| turns.start | 80 | 31.0 | 1118.2 | 1183.5 | 1183.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1046 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1046 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1910 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 249 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 10: loop_lag_max_ms; largest passing N = 8

## r4_queue_delete: Queue and delete spam

### N = 1 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 5 | 36.1 | 362.6 | 362.6 | 362.6 | 0 |
| sessions.delete | 2 | 115.1 | 5845.2 | 5845.2 | 5845.2 | 1 |
| turn_complete | 5 | 2512.7 | 4502.9 | 4502.9 | 4502.9 | 0 |
| turns.cancel | 1 | 11.9 | 11.9 | 11.9 | 11.9 | 0 |
| turns.get | 4 | 60.1 | 100.5 | 100.5 | 100.5 | 0 |
| turns.queue.list | 61 | 9.1 | 117.5 | 305.3 | 305.3 | 0 |
| turns.queue.move | 1 | 7.2 | 7.2 | 7.2 | 7.2 | 0 |
| turns.queue.withdraw | 1 | 16.4 | 16.4 | 16.4 | 16.4 | 0 |
| turns.start | 15 | 40.7 | 157.2 | 157.2 | 157.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 291 | 1000 | PASS |
| loop_lag_p99_ms | warn | 291 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1946 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| slow_request_p99_ms | warn | 5813 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.1 | 1 | WARN |

### N = 2 (37.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 4 | 396.3 | 518.3 | 518.3 | 518.3 | 0 |
| turn_complete | 4 | 3405.5 | 17285.6 | 17285.6 | 17285.6 | 0 |
| turns.cancel | 1 | 30.1 | 30.1 | 30.1 | 30.1 | 0 |
| turns.get | 4 | 62.4 | 82.7 | 82.7 | 82.7 | 0 |
| turns.queue.list | 61 | 9.5 | 89.1 | 221.7 | 221.7 | 0 |
| turns.queue.move | 1 | 13.9 | 13.9 | 13.9 | 13.9 | 0 |
| turns.queue.withdraw | 1 | 28.0 | 28.0 | 28.0 | 28.0 | 0 |
| turns.start | 13 | 48.3 | 227.4 | 227.4 | 227.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1176 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 4 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 6 | 369.4 | 543.2 | 543.2 | 543.2 | 0 |
| turn_complete | 15 | 2758.1 | 6395.6 | 6395.6 | 6395.6 | 0 |
| turns.cancel | 1 | 10.9 | 10.9 | 10.9 | 10.9 | 0 |
| turns.get | 14 | 60.2 | 174.0 | 174.0 | 174.0 | 0 |
| turns.queue.list | 55 | 21.2 | 179.2 | 247.6 | 247.6 | 0 |
| turns.queue.move | 1 | 5.7 | 5.7 | 5.7 | 5.7 | 0 |
| turns.queue.withdraw | 1 | 15.8 | 15.8 | 15.8 | 15.8 | 0 |
| turns.start | 26 | 47.2 | 273.5 | 337.5 | 337.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 302 | 1000 | PASS |
| loop_lag_p99_ms | warn | 302 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 259 | 5000 | PASS |
| slow_transaction_per_min | warn | 19.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3055 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (39.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 10 | 569.3 | 817.3 | 817.3 | 817.3 | 0 |
| turn_complete | 19 | 3409.4 | 10020.6 | 10020.6 | 10020.6 | 0 |
| turns.cancel | 1 | 25.4 | 25.4 | 25.4 | 25.4 | 0 |
| turns.get | 19 | 73.8 | 253.3 | 253.3 | 253.3 | 0 |
| turns.queue.list | 52 | 18.4 | 224.0 | 229.6 | 229.6 | 0 |
| turns.queue.move | 1 | 26.5 | 26.5 | 26.5 | 26.5 | 0 |
| turns.queue.withdraw | 1 | 22.4 | 22.4 | 22.4 | 22.4 | 0 |
| turns.start | 35 | 65.9 | 512.5 | 537.8 | 537.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 592 | 1000 | PASS |
| loop_lag_p99_ms | warn | 592 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 604 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 242 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1908 | 4300 | PASS |
| git_queue_queued_max | warn | 2 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (37.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 18 | 543.9 | 934.7 | 934.7 | 934.7 | 0 |
| turn_complete | 19 | 4846.2 | 14170.2 | 14170.2 | 14170.2 | 0 |
| turns.cancel | 1 | 28.7 | 28.7 | 28.7 | 28.7 | 0 |
| turns.get | 19 | 60.2 | 230.3 | 230.3 | 230.3 | 0 |
| turns.queue.list | 48 | 43.1 | 191.2 | 398.2 | 398.2 | 0 |
| turns.queue.move | 1 | 23.2 | 23.2 | 23.2 | 23.2 | 0 |
| turns.queue.withdraw | 1 | 54.1 | 54.1 | 54.1 | 54.1 | 0 |
| turns.start | 40 | 73.8 | 1207.7 | 1222.8 | 1222.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1097 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1097 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 17.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 24.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 12 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 14 | 441.8 | 741.7 | 741.7 | 741.7 | 0 |
| turn_complete | 17 | 3818.1 | 10873.6 | 10873.6 | 10873.6 | 0 |
| turns.cancel | 1 | 23.6 | 23.6 | 23.6 | 23.6 | 0 |
| turns.get | 17 | 62.2 | 260.2 | 260.2 | 260.2 | 0 |
| turns.queue.list | 54 | 17.6 | 118.5 | 251.8 | 251.8 | 0 |
| turns.queue.move | 1 | 10.6 | 10.6 | 10.6 | 10.6 | 0 |
| turns.queue.withdraw | 1 | 62.3 | 62.3 | 62.3 | 62.3 | 0 |
| turns.start | 35 | 50.3 | 991.3 | 1020.7 | 1020.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 774 | 1000 | PASS |
| loop_lag_p99_ms | warn | 774 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 256 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2711 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 14 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 562.6 | 972.9 | 972.9 | 972.9 | 0 |
| turn_complete | 21 | 4203.1 | 10425.3 | 11423.9 | 11423.9 | 0 |
| turns.cancel | 1 | 24.9 | 24.9 | 24.9 | 24.9 | 0 |
| turns.get | 21 | 61.6 | 282.1 | 293.5 | 293.5 | 0 |
| turns.queue.list | 48 | 31.8 | 276.9 | 334.8 | 334.8 | 0 |
| turns.queue.move | 1 | 14.1 | 14.1 | 14.1 | 14.1 | 0 |
| turns.queue.withdraw | 1 | 37.8 | 37.8 | 37.8 | 37.8 | 0 |
| turns.start | 41 | 90.3 | 1452.9 | 1454.1 | 1454.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1236 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1236 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.1 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 642 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3297 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| slow_request_p99_ms | warn | 502 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (53 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 1289.9 | 1869.5 | 1869.5 | 1869.5 | 0 |
| turn_complete | 15 | 4414.5 | 9173.9 | 9173.9 | 9173.9 | 0 |
| turns.cancel | 1 | 30.0 | 30.0 | 30.0 | 30.0 | 0 |
| turns.get | 15 | 59.7 | 136.8 | 136.8 | 136.8 | 0 |
| turns.queue.list | 49 | 21.6 | 144.8 | 207.0 | 207.0 | 0 |
| turns.queue.move | 1 | 15.8 | 15.8 | 15.8 | 15.8 | 0 |
| turns.queue.withdraw | 1 | 36.9 | 36.9 | 36.9 | 36.9 | 0 |
| turns.start | 36 | 63.3 | 1304.9 | 1479.4 | 1479.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1338 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1338 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 4.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 14.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 612.1 | 925.8 | 925.8 | 925.8 | 0 |
| turn_complete | 20 | 3407.5 | 9939.7 | 11536.7 | 11536.7 | 0 |
| turns.cancel | 1 | 28.0 | 28.0 | 28.0 | 28.0 | 0 |
| turns.get | 20 | 64.6 | 211.5 | 217.2 | 217.2 | 0 |
| turns.queue.list | 49 | 46.5 | 172.6 | 268.6 | 268.6 | 0 |
| turns.queue.move | 1 | 17.4 | 17.4 | 17.4 | 17.4 | 0 |
| turns.queue.withdraw | 1 | 37.2 | 37.2 | 37.2 | 37.2 | 0 |
| turns.start | 39 | 75.9 | 738.1 | 1008.3 | 1008.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1086 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1086 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 241 | 5000 | PASS |
| slow_transaction_per_min | warn | 27.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 13 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 15 | 731.8 | 1021.0 | 1021.0 | 1021.0 | 0 |
| turn_complete | 14 | 3569.5 | 9544.3 | 9544.3 | 9544.3 | 0 |
| turns.cancel | 1 | 26.9 | 26.9 | 26.9 | 26.9 | 0 |
| turns.get | 14 | 60.4 | 205.9 | 205.9 | 205.9 | 0 |
| turns.queue.list | 53 | 10.7 | 142.5 | 180.8 | 180.8 | 0 |
| turns.queue.move | 1 | 17.6 | 17.6 | 17.6 | 17.6 | 0 |
| turns.queue.withdraw | 1 | 37.9 | 37.9 | 37.9 | 37.9 | 0 |
| turns.start | 36 | 55.9 | 892.6 | 893.0 | 893.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1200 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1200 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 22.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2718 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 13: loop_lag_max_ms; largest passing N = 12

## r5_poll_storm: Poll storm

### N = 4 (41.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 39 | 4.1 | 18.2 | 21.7 | 21.7 | 0 |
| projects.create | 4 | 1317.8 | 2475.6 | 2475.6 | 2475.6 | 0 |
| projects.workspaces.create | 12 | 5251.4 | 7101.3 | 7101.3 | 7101.3 | 0 |
| sessions.list | 39 | 4.1 | 33.7 | 47.3 | 47.3 | 0 |
| sessions.transcript | 195 | 22.5 | 65.9 | 384.4 | 436.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 408 | 1000 | PASS |
| loop_lag_p99_ms | warn | 408 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 5542 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 2243 | 5000 | PASS |
| slow_transaction_per_min | warn | 23.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 7076 | 17000 | PASS |
| read_p95_ms | warn | 33.7 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 8 (46.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.7 | 31.3 | 33.2 | 33.2 | 0 |
| projects.create | 8 | 2357.6 | 4671.9 | 4671.9 | 4671.9 | 0 |
| projects.workspaces.create | 11 | 8445.0 | 10930.4 | 10930.4 | 10930.4 | 0 |
| sessions.list | 41 | 4.1 | 20.2 | 59.1 | 59.1 | 0 |
| sessions.transcript | 205 | 22.3 | 45.0 | 74.2 | 86.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 9579 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1509 | 5000 | PASS |
| slow_transaction_per_min | warn | 24.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 10915 | 17000 | PASS |
| read_p95_ms | warn | 20.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 16 (54.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.5 | 21.8 | 51.9 | 51.9 | 0 |
| projects.create | 16 | 4877.8 | 9211.8 | 9211.8 | 9211.8 | 0 |
| projects.workspaces.create | 8 | 11255.8 | 14364.2 | 14364.2 | 14364.2 | 0 |
| sessions.list | 41 | 4.0 | 23.9 | 64.7 | 64.7 | 0 |
| sessions.transcript | 205 | 20.9 | 42.6 | 73.6 | 110.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 13772 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1492 | 5000 | PASS |
| slow_transaction_per_min | warn | 26.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14341 | 17000 | PASS |
| read_p95_ms | warn | 23.9 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 32 (49.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 40 | 3.5 | 25.4 | 33.5 | 33.5 | 0 |
| projects.create | 32 | 10640.4 | 15047.1 | 15230.6 | 15230.6 | 8 |
| projects.workspaces.create | 6 | 15036.1 | 16217.3 | 16217.3 | 16217.3 | 3 |
| sessions.list | 40 | 4.1 | 23.5 | 69.9 | 69.9 | 0 |
| sessions.transcript | 202 | 21.9 | 51.3 | 88.5 | 114.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 11 | 0 | FAIL |
| lease_wait_max_ms | warn | 15008 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1188 | 5000 | PASS |
| slow_transaction_per_min | warn | 32.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 16189 | 17000 | PASS |
| read_p95_ms | warn | 23.5 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 11 | 0 | FAIL |
| error_rate_pct | warn | 3.4 | 1 | WARN |

### N = 24 (53.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.1 | 24.4 | 45.8 | 45.8 | 0 |
| projects.create | 24 | 7044.9 | 12879.3 | 13365.8 | 13365.8 | 0 |
| projects.workspaces.create | 7 | 15017.0 | 16354.3 | 16354.3 | 16354.3 | 2 |
| sessions.list | 41 | 3.5 | 23.2 | 26.1 | 26.1 | 0 |
| sessions.transcript | 205 | 18.9 | 45.7 | 81.0 | 106.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 2 | 0 | FAIL |
| lease_wait_max_ms | warn | 15002 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1499 | 5000 | PASS |
| slow_transaction_per_min | warn | 32.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 16339 | 17000 | PASS |
| read_p95_ms | warn | 23.2 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 2 | 0 | FAIL |
| error_rate_pct | warn | 0.6 | 1 | PASS |

### N = 20 (53.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.1 | 21.0 | 26.6 | 26.6 | 0 |
| projects.create | 20 | 5473.0 | 10509.0 | 11202.6 | 11202.6 | 0 |
| projects.workspaces.create | 8 | 13630.5 | 15893.7 | 15893.7 | 15893.7 | 1 |
| sessions.list | 41 | 3.9 | 19.8 | 24.9 | 24.9 | 0 |
| sessions.transcript | 205 | 19.0 | 46.0 | 65.8 | 117.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15023 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1389 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15881 | 17000 | PASS |
| read_p95_ms | warn | 19.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

### N = 18 (50.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 2.9 | 10.1 | 41.8 | 41.8 | 0 |
| projects.create | 18 | 4951.2 | 9341.5 | 9341.5 | 9341.5 | 0 |
| projects.workspaces.create | 8 | 11351.4 | 14718.2 | 14718.2 | 14718.2 | 0 |
| sessions.list | 41 | 4.0 | 24.0 | 50.5 | 50.5 | 0 |
| sessions.transcript | 205 | 20.3 | 47.9 | 75.1 | 118.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14106 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1416 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 14688 | 17000 | PASS |
| read_p95_ms | warn | 24.0 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20 (52.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.4 | 11.4 | 23.3 | 23.3 | 0 |
| projects.create | 20 | 5857.8 | 10659.5 | 11171.2 | 11171.2 | 0 |
| projects.workspaces.create | 7 | 13151.7 | 15624.2 | 15624.2 | 15624.2 | 0 |
| sessions.list | 41 | 4.3 | 29.4 | 41.9 | 41.9 | 0 |
| sessions.transcript | 205 | 20.8 | 51.9 | 64.7 | 121.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 14917 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1448 | 5000 | PASS |
| slow_transaction_per_min | warn | 30.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15611 | 17000 | PASS |
| read_p95_ms | warn | 29.4 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20 (54.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 41 | 3.6 | 15.2 | 21.0 | 21.0 | 0 |
| projects.create | 20 | 5521.7 | 10488.0 | 11004.7 | 11004.7 | 0 |
| projects.workspaces.create | 8 | 13302.9 | 15973.3 | 15973.3 | 15973.3 | 1 |
| sessions.list | 41 | 5.0 | 17.4 | 22.3 | 22.3 | 0 |
| sessions.transcript | 205 | 19.8 | 43.7 | 59.4 | 98.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 1 | 0 | FAIL |
| lease_wait_max_ms | warn | 15006 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 1503 | 5000 | PASS |
| slow_transaction_per_min | warn | 29.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15961 | 17000 | PASS |
| read_p95_ms | warn | 17.4 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 1 | 0 | FAIL |
| error_rate_pct | warn | 0.3 | 1 | PASS |

Breaking point: breaks between N = 18 and N = 20 (flaky boundary): lease_wait_timeouts; largest passing N = 18

## r7_transcripts: Long transcripts

### N = 1000 (43.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 78 | 3.6 | 36.4 | 66.7 | 66.7 | 0 |
| sessions.list | 78 | 4.0 | 37.7 | 75.8 | 75.8 | 0 |
| sessions.transcript | 395 | 20.3 | 77.0 | 141.7 | 269.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 37.7 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 2000 (34.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 2.6 | 20.2 | 32.4 | 32.4 | 0 |
| sessions.list | 82 | 3.6 | 21.4 | 39.5 | 39.5 | 0 |
| sessions.transcript | 410 | 18.0 | 49.3 | 73.3 | 102.1 | 0 |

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

### N = 5000 (75.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 82 | 3.1 | 24.8 | 39.4 | 39.4 | 0 |
| sessions.list | 82 | 3.3 | 23.8 | 35.3 | 35.3 | 0 |
| sessions.transcript | 410 | 18.9 | 45.0 | 66.6 | 90.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 23.8 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10000 (205.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| history.search | 81 | 2.9 | 26.4 | 52.2 | 52.2 | 0 |
| sessions.list | 81 | 3.2 | 37.4 | 50.8 | 50.8 | 0 |
| sessions.transcript | 406 | 19.3 | 52.2 | 82.0 | 197.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| read_p95_ms | warn | 37.4 | 100 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 10000

## r10_git: Git heavy

### N = 1000 (37.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1137.5 | 2395.2 | 2395.2 | 2395.2 | 0 |
| projects.workspaces.create | 12 | 5404.2 | 6125.2 | 6125.2 | 6125.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 400 | 1000 | PASS |
| loop_lag_p99_ms | warn | 400 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 1.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4801 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 2018 | 5000 | PASS |
| slow_transaction_per_min | warn | 25.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 6103 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 20000 (185.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| projects.create | 4 | 1237.5 | 2460.3 | 2460.3 | 2460.3 | 0 |
| projects.workspaces.create | 3 | 15046.3 | 15049.3 | 15049.3 | 15049.3 | 3 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_lines_per_min | warn | 0 | 18 | PASS |
| lease_wait_timeouts | fail | 3 | 0 | FAIL |
| lease_wait_max_ms | warn | 15001 | 19000 | PASS |
| lease_held_max_ms | warn | 5000 | 5000 | PASS |
| slow_transaction_p99_ms | warn | 620 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 15005 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 3 | 0 | FAIL |
| error_rate_pct | warn | 42.9 | 1 | WARN |

Breaking point: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000

## Breaking point

- r1_sessions: breaks at N = 18: loop_lag_max_ms; largest passing N = 16. First resource that broke: loop_lag_max_ms.
- r2_fanout: breaks at N = 32: loop_lag_max_ms; largest passing N = 16. First resource that broke: loop_lag_max_ms.
- r3_spam: breaks at N = 10: loop_lag_max_ms; largest passing N = 8. First resource that broke: loop_lag_max_ms.
- r4_queue_delete: breaks at N = 13: loop_lag_max_ms; largest passing N = 12. First resource that broke: loop_lag_max_ms.
- r5_poll_storm: breaks between N = 18 and N = 20 (flaky boundary): lease_wait_timeouts; largest passing N = 18. First resource that broke: lease_wait_timeouts.
- r7_transcripts: no break up to the end of the ladder; largest passing N = 10000. First resource that broke: none.
- r10_git: breaks at N = 20000: lease_wait_timeouts; largest passing N = 1000. First resource that broke: lease_wait_timeouts.

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir C:\Users\user\AppData\Local\Temp/x11-reports --name after2
```
