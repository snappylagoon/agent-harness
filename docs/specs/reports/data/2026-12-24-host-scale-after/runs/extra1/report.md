Status: Measured by bun run stress:ramp. Raw data is in work/stress/.

# Stress ramp: extra1

- Commit: 2acf2d7d6
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x11-x11-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 240.9 s
- Verdict: FAIL

## What could not be run

- R6 part not built: pending approvals (`approval_bash`): only held questions are raised
- R8 part not built: a fixed subscriber count: the streams of one tabber vary per cycle

## Scenarios

## r6_questions: Questions and approvals

### N = 5 (43.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 324 | 2.9 | 77.4 | 448.8 | 825.2 | 0 |
| jobs.list | 29 | 6.7 | 123.4 | 277.3 | 277.3 | 0 |
| sessions.create | 6 | 684.4 | 1242.0 | 1242.0 | 1242.0 | 0 |
| turn_complete | 4 | 10.9 | 13.2 | 13.2 | 13.2 | 0 |
| turns.get | 4 | 8.7 | 23.2 | 23.2 | 23.2 | 0 |
| turns.start | 10 | 66.7 | 868.8 | 868.8 | 868.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 728 | 1000 | PASS |
| loop_lag_p99_ms | warn | 728 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 10 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 530 | 2.8 | 117.4 | 492.6 | 684.1 | 0 |
| jobs.list | 29 | 4.4 | 148.3 | 443.9 | 443.9 | 0 |
| sessions.create | 11 | 629.8 | 963.3 | 963.3 | 963.3 | 0 |
| turn_complete | 5 | 13.5 | 9907.5 | 9907.5 | 9907.5 | 0 |
| turns.get | 5 | 20.8 | 50.1 | 50.1 | 50.1 | 0 |
| turns.start | 16 | 29.2 | 726.7 | 726.7 | 726.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 694 | 1000 | PASS |
| loop_lag_p99_ms | warn | 694 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
| slow_transaction_per_min | warn | 7.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

### N = 25 (39.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 1225 | 60.4 | 819.5 | 2127.5 | 3178.3 | 0 |
| jobs.list | 68 | 91.8 | 1169.7 | 2912.9 | 2912.9 | 0 |
| sessions.create | 28 | 1461.5 | 2406.8 | 2466.9 | 2466.9 | 0 |
| turn_complete | 18 | 146.4 | 2776.5 | 2776.5 | 2776.5 | 0 |
| turns.get | 18 | 106.6 | 122.0 | 122.0 | 122.0 | 0 |
| turns.start | 46 | 52.3 | 2851.0 | 3229.1 | 3229.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2130 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 2130 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 10.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 2156 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 21.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| slow_request_p99_ms | warn | 2169 | 17000 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |

Breaking point: breaks at N = 25: loop_lag_max_ms; largest passing N = 10

## r8_sockets: Sockets

### N = 50 (37.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 50 | 1961.7 | 3105.8 | 3221.4 | 3221.4 | 0 |
| sessions.watch | 3268 | 302.0 | 451.9 | 452.1 | 459.8 | 287 |
| turns.follow | 924 | 302.2 | 451.8 | 453.6 | 453.8 | 84 |
| turns.start | 229 | 2551.1 | 5434.7 | 5720.3 | 5792.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 5169 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 5169 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 7.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_per_min | warn | 0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 8.3 | 1 | WARN |

Breaking point: breaks at N = 50: loop_lag_max_ms; largest passing N = none

## r12_ui: UI under load

### N = 1 (79.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| sessions.create | 16 | 1304.9 | 2165.7 | 2165.7 | 2165.7 | 0 |
| turn_complete | 18 | 3188.7 | 9835.9 | 9835.9 | 9835.9 | 0 |
| turns.get | 18 | 59.5 | 184.2 | 184.2 | 184.2 | 0 |
| turns.start | 30 | 148.2 | 1536.4 | 1749.5 | 1749.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1619 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1619 | 1300 | WARN |
| loop_lag_lines_per_min | warn | 6.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 656 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 313 | 5000 | PASS |
| slow_transaction_per_min | warn | 10.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 379 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| ui_failure_screens | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 1: loop_lag_max_ms; largest passing N = none

## Breaking point

- r6_questions: breaks at N = 25: loop_lag_max_ms; largest passing N = 10. First resource that broke: loop_lag_max_ms.
- r8_sockets: breaks at N = 50: loop_lag_max_ms; largest passing N = none. First resource that broke: loop_lag_max_ms.
- r12_ui: breaks at N = 1: loop_lag_max_ms; largest passing N = none. First resource that broke: loop_lag_max_ms.

## Browser UI

Failure-screen hits: 0

| page | result | budget rows |
| --- | --- | --- |
| 0 | WARN | failure_screens=0/0 PASS; frame_p95=18.6/50 PASS; frame_p99=370.4/100 WARN; long_tasks_per_minute=0/5 PASS; long_task_max=0/1000 PASS |

## How to reproduce

Seed: 1

```
bun run stress:ramp --scenario R6,R8,R12 --step-duration 20 --wall-minutes 35 --seed 1 --report-dir C:\Users\user\AppData\Local\Temp/x11-reports --name extra1
```
