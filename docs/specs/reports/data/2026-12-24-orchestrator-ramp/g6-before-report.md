Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g6-before

- Commit: 71fbbe741
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g6-g6-round6
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 298.6 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (45.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 98 | 3.2 | 164.6 | 206.3 | 206.3 | 0 |
| jobs.list | 18 | 49.8 | 284.9 | 284.9 | 284.9 | 0 |
| sessions.create | 2 | 82.6 | 593.7 | 593.7 | 593.7 | 0 |
| turn_complete | 1 | 3274.4 | 3274.4 | 3274.4 | 3274.4 | 0 |
| turns.answer | 3 | 106.7 | 294.7 | 294.7 | 294.7 | 1 |
| turns.get | 1 | 58.7 | 58.7 | 58.7 | 58.7 | 0 |
| turns.start | 2 | 97.0 | 197.2 | 197.2 | 197.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 487 | 1000 | PASS |
| loop_lag_p99_ms | warn | 487 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1057 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 106 | 3.1 | 88.2 | 214.9 | 278.5 | 0 |
| jobs.list | 22 | 41.1 | 205.3 | 292.2 | 292.2 | 0 |
| sessions.create | 2 | 53.0 | 401.2 | 401.2 | 401.2 | 0 |
| turn_complete | 1 | 3529.8 | 3529.8 | 3529.8 | 3529.8 | 0 |
| turns.answer | 2 | 41.5 | 554.3 | 554.3 | 554.3 | 1 |
| turns.get | 1 | 90.3 | 90.3 | 90.3 | 90.3 | 0 |
| turns.start | 2 | 69.9 | 109.4 | 109.4 | 109.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 399 | 1000 | PASS |
| loop_lag_p99_ms | warn | 399 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1027 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 96 | 3.4 | 105.9 | 148.3 | 148.3 | 0 |
| jobs.list | 35 | 53.6 | 148.4 | 221.6 | 221.6 | 0 |
| sessions.create | 2 | 46.0 | 333.0 | 333.0 | 333.0 | 0 |
| turn_complete | 1 | 3659.0 | 3659.0 | 3659.0 | 3659.0 | 0 |
| turns.answer | 3 | 318.0 | 506.1 | 506.1 | 506.1 | 1 |
| turns.get | 1 | 81.3 | 81.3 | 81.3 | 81.3 | 0 |
| turns.start | 2 | 57.9 | 88.9 | 88.9 | 88.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 470 | 1000 | PASS |
| loop_lag_p99_ms | warn | 470 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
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

### N = 5 (40.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 87 | 4.0 | 146.4 | 290.4 | 290.4 | 0 |
| jobs.list | 32 | 66.5 | 303.3 | 307.2 | 307.2 | 0 |
| sessions.create | 2 | 45.5 | 315.7 | 315.7 | 315.7 | 0 |
| turn_complete | 1 | 4418.6 | 4418.6 | 4418.6 | 4418.6 | 0 |
| turns.answer | 3 | 63.0 | 968.7 | 968.7 | 968.7 | 1 |
| turns.get | 1 | 80.3 | 80.3 | 80.3 | 80.3 | 0 |
| turns.start | 2 | 73.5 | 84.1 | 84.1 | 84.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 514 | 1000 | PASS |
| loop_lag_p99_ms | warn | 514 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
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

### N = 6 (38 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 88 | 3.7 | 221.9 | 499.9 | 499.9 | 0 |
| jobs.list | 32 | 64.1 | 231.2 | 341.4 | 341.4 | 0 |
| sessions.create | 2 | 39.0 | 374.5 | 374.5 | 374.5 | 0 |
| turn_complete | 1 | 5395.3 | 5395.3 | 5395.3 | 5395.3 | 0 |
| turns.answer | 3 | 62.9 | 110.8 | 110.8 | 110.8 | 1 |
| turns.get | 1 | 38.7 | 38.7 | 38.7 | 38.7 | 0 |
| turns.start | 2 | 60.8 | 102.5 | 102.5 | 102.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 525 | 1000 | PASS |
| loop_lag_p99_ms | warn | 525 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 7 (54.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 76 | 11.2 | 254.0 | 535.0 | 535.0 | 0 |
| jobs.list | 33 | 95.2 | 253.2 | 338.1 | 338.1 | 0 |
| sessions.create | 2 | 80.2 | 568.1 | 568.1 | 568.1 | 0 |
| turn_complete | 1 | 5834.1 | 5834.1 | 5834.1 | 5834.1 | 0 |
| turns.answer | 3 | 177.4 | 273.5 | 273.5 | 273.5 | 1 |
| turns.get | 1 | 91.0 | 91.0 | 91.0 | 91.0 | 0 |
| turns.start | 2 | 96.1 | 170.3 | 170.3 | 170.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 618 | 1000 | PASS |
| loop_lag_p99_ms | warn | 618 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 15.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.1 | 48 | PASS |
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

### N = 8 (40.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 67 | 16.5 | 330.2 | 697.3 | 697.3 | 0 |
| jobs.list | 37 | 88.5 | 406.1 | 417.1 | 417.1 | 0 |
| sessions.create | 2 | 76.9 | 562.6 | 562.6 | 562.6 | 0 |
| turn_complete | 1 | 6508.8 | 6508.8 | 6508.8 | 6508.8 | 0 |
| turns.answer | 4 | 185.8 | 264.2 | 264.2 | 264.2 | 1 |
| turns.get | 1 | 85.6 | 85.6 | 85.6 | 85.6 | 0 |
| turns.start | 2 | 101.6 | 174.5 | 174.5 | 174.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 760 | 1000 | PASS |
| loop_lag_p99_ms | warn | 760 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 20.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 214 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.9 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 8

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7688 | 2/2 | 258 | 487 | 487 | - | - | 0 | 9.0 |
| 3 | PASS | - | 8429 | 3/3 | 286 | 399 | 399 | - | - | 0 | 9.0 |
| 4 | PASS | - | 11281 | 4/4 | 274 | 470 | 470 | - | - | - | 8.8 |
| 5 | PASS | - | 12295 | 5/5 | 232 | 514 | 514 | - | - | - | 9.0 |
| 6 | PASS | - | 13300 | 6/6 | 282 | 525 | 525 | - | - | - | 9.0 |
| 7 | PASS | - | 14486 | 7/7 | 311 | 618 | 618 | - | - | - | 8.8 |
| 8 | PASS | - | 16855 | 8/8 | 321 | 760 | 760 | - | - | - | 8.9 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g6-before --report-dir C:/Users/U005345/AppData/Local/Temp/og/g6-before
```
