Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g2-after

- Commit: a73fbc3f0
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g2-g2-round2
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 250.7 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (38.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.1 | 77.0 | 144.7 | 291.0 | 0 |
| jobs.list | 16 | 64.0 | 229.4 | 229.4 | 229.4 | 0 |
| sessions.create | 2 | 66.7 | 707.9 | 707.9 | 707.9 | 0 |
| turn_complete | 1 | 2903.2 | 2903.2 | 2903.2 | 2903.2 | 0 |
| turns.answer | 3 | 73.1 | 202.9 | 202.9 | 202.9 | 1 |
| turns.get | 1 | 45.4 | 45.4 | 45.4 | 45.4 | 0 |
| turns.start | 2 | 128.1 | 164.1 | 164.1 | 164.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 407 | 1000 | PASS |
| loop_lag_p99_ms | warn | 407 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 232 | 5000 | PASS |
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

### N = 3 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 98 | 3.4 | 147.4 | 484.0 | 484.0 | 0 |
| jobs.list | 21 | 56.8 | 191.5 | 468.1 | 468.1 | 0 |
| sessions.create | 2 | 54.1 | 598.3 | 598.3 | 598.3 | 0 |
| turn_complete | 1 | 3953.0 | 3953.0 | 3953.0 | 3953.0 | 0 |
| turns.answer | 2 | 176.8 | 658.7 | 658.7 | 658.7 | 1 |
| turns.get | 1 | 85.2 | 85.2 | 85.2 | 85.2 | 0 |
| turns.start | 2 | 120.5 | 143.5 | 143.5 | 143.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 564 | 1000 | PASS |
| loop_lag_p99_ms | warn | 564 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 285 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2024 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (40.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 88 | 3.4 | 158.5 | 303.8 | 303.8 | 0 |
| jobs.list | 34 | 61.3 | 200.7 | 242.4 | 242.4 | 0 |
| sessions.create | 2 | 75.7 | 751.8 | 751.8 | 751.8 | 0 |
| turn_complete | 1 | 4414.8 | 4414.8 | 4414.8 | 4414.8 | 0 |
| turns.answer | 3 | 412.5 | 642.4 | 642.4 | 642.4 | 1 |
| turns.get | 1 | 91.4 | 91.4 | 91.4 | 91.4 | 0 |
| turns.start | 2 | 158.2 | 174.0 | 174.0 | 174.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 613 | 1000 | PASS |
| loop_lag_p99_ms | warn | 613 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.9 | 48 | PASS |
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

### N = 5 (45.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 84 | 3.5 | 146.0 | 522.0 | 522.0 | 0 |
| jobs.list | 32 | 61.4 | 383.1 | 405.6 | 405.6 | 0 |
| sessions.create | 2 | 72.0 | 511.6 | 511.6 | 511.6 | 0 |
| turn_complete | 1 | 4907.9 | 4907.9 | 4907.9 | 4907.9 | 0 |
| turns.answer | 3 | 161.4 | 822.1 | 822.1 | 822.1 | 1 |
| turns.get | 1 | 99.5 | 99.5 | 99.5 | 99.5 | 0 |
| turns.start | 2 | 86.7 | 162.8 | 162.8 | 162.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 923 | 1000 | PASS |
| loop_lag_p99_ms | warn | 923 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2178 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 6 (44.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 67 | 8.3 | 388.6 | 676.9 | 676.9 | 0 |
| jobs.list | 32 | 73.8 | 306.1 | 371.1 | 371.1 | 0 |
| sessions.create | 2 | 117.5 | 1364.3 | 1364.3 | 1364.3 | 0 |
| turn_complete | 1 | 8253.3 | 8253.3 | 8253.3 | 8253.3 | 0 |
| turns.answer | 3 | 239.5 | 495.5 | 495.5 | 495.5 | 1 |
| turns.get | 1 | 84.9 | 84.9 | 84.9 | 84.9 | 0 |
| turns.start | 2 | 174.9 | 310.8 | 310.8 | 310.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 959 | 1000 | PASS |
| loop_lag_p99_ms | warn | 959 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 20.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 297 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 7 (41.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 59 | 68.3 | 623.2 | 885.5 | 885.5 | 0 |
| jobs.list | 35 | 127.1 | 551.9 | 972.7 | 972.7 | 0 |
| sessions.create | 2 | 72.8 | 506.5 | 506.5 | 506.5 | 0 |
| turn_complete | 1 | 5514.7 | 5514.7 | 5514.7 | 5514.7 | 0 |
| turns.answer | 3 | 79.7 | 230.0 | 230.0 | 230.0 | 1 |
| turns.get | 1 | 32.3 | 32.3 | 32.3 | 32.3 | 0 |
| turns.start | 2 | 161.6 | 237.0 | 237.0 | 237.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1064 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1064 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 32.1 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 498 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 7: loop_lag_max_ms; largest passing N = 6

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 6889 | 2/2 | 228 | 407 | 407 | - | - | - | 8.8 |
| 3 | PASS | - | 9053 | 3/3 | 301 | 564 | 564 | - | - | 0 | 8.8 |
| 4 | PASS | - | 12384 | 4/4 | 258 | 613 | 613 | - | - | - | 8.8 |
| 5 | PASS | - | 12928 | 5/5 | 401 | 923 | 923 | - | - | 0 | 9.0 |
| 6 | PASS | - | 16805 | 6/6 | 369 | 959 | 959 | - | - | - | 9.0 |
| 7 | FAIL | loop_lag_max_ms | 17804 | 7/7 | 266 | 1064 | 1064 | - | - | - | 8.8 |

## Breaking point

- r13_orch: breaks at N = 7: loop_lag_max_ms; largest passing N = 6. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g2-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g2-after
```
