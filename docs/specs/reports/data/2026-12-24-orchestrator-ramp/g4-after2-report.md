Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g4-after2

- Commit: b54be1d08
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g4-g4-round4
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 323.5 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (47.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 65 | 22.1 | 372.3 | 454.3 | 454.3 | 0 |
| jobs.list | 25 | 154.7 | 385.3 | 598.2 | 598.2 | 0 |
| sessions.create | 2 | 121.2 | 1284.4 | 1284.4 | 1284.4 | 0 |
| turn_complete | 1 | 6475.7 | 6475.7 | 6475.7 | 6475.7 | 0 |
| turns.answer | 2 | 539.1 | 828.0 | 828.0 | 828.0 | 1 |
| turns.get | 1 | 74.1 | 74.1 | 74.1 | 74.1 | 0 |
| turns.start | 2 | 108.5 | 311.9 | 311.9 | 311.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 875 | 1000 | PASS |
| loop_lag_p99_ms | warn | 875 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 30.4 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 325 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (72.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 64 | 21.2 | 318.9 | 380.0 | 380.0 | 0 |
| jobs.list | 28 | 148.2 | 355.3 | 387.7 | 387.7 | 0 |
| sessions.create | 2 | 87.8 | 859.7 | 859.7 | 859.7 | 0 |
| turn_complete | 1 | 6154.0 | 6154.0 | 6154.0 | 6154.0 | 0 |
| turns.answer | 3 | 747.5 | 1627.9 | 1627.9 | 1627.9 | 1 |
| turns.get | 1 | 175.3 | 175.3 | 175.3 | 175.3 | 0 |
| turns.start | 2 | 119.5 | 269.7 | 269.7 | 269.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 888 | 1000 | PASS |
| loop_lag_p99_ms | warn | 888 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 636 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (43.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 82 | 5.7 | 158.1 | 366.3 | 366.3 | 0 |
| jobs.list | 31 | 64.5 | 366.8 | 383.7 | 383.7 | 0 |
| sessions.create | 2 | 85.3 | 667.1 | 667.1 | 667.1 | 0 |
| turn_complete | 1 | 4851.8 | 4851.8 | 4851.8 | 4851.8 | 0 |
| turns.answer | 3 | 533.1 | 688.2 | 688.2 | 688.2 | 1 |
| turns.get | 1 | 115.4 | 115.4 | 115.4 | 115.4 | 0 |
| turns.start | 2 | 101.6 | 192.8 | 192.8 | 192.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 654 | 1000 | PASS |
| loop_lag_p99_ms | warn | 654 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 5 (38.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 87 | 3.3 | 133.4 | 289.1 | 289.1 | 0 |
| jobs.list | 29 | 63.9 | 319.7 | 367.3 | 367.3 | 0 |
| sessions.create | 2 | 80.3 | 612.1 | 612.1 | 612.1 | 0 |
| turn_complete | 1 | 4848.8 | 4848.8 | 4848.8 | 4848.8 | 0 |
| turns.answer | 3 | 245.5 | 743.9 | 743.9 | 743.9 | 1 |
| turns.get | 1 | 92.2 | 92.2 | 92.2 | 92.2 | 0 |
| turns.start | 2 | 90.9 | 179.4 | 179.4 | 179.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 568 | 1000 | PASS |
| loop_lag_p99_ms | warn | 568 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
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

### N = 6 (42.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 82 | 5.2 | 296.3 | 639.7 | 639.7 | 0 |
| jobs.list | 33 | 50.8 | 334.9 | 387.2 | 387.2 | 0 |
| sessions.create | 2 | 88.4 | 570.9 | 570.9 | 570.9 | 0 |
| turn_complete | 1 | 5146.8 | 5146.8 | 5146.8 | 5146.8 | 0 |
| turns.answer | 3 | 184.4 | 570.4 | 570.4 | 570.4 | 1 |
| turns.get | 1 | 27.5 | 27.5 | 27.5 | 27.5 | 0 |
| turns.start | 2 | 96.4 | 190.7 | 190.7 | 190.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 582 | 1000 | PASS |
| loop_lag_p99_ms | warn | 582 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 15.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1114 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 7 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 76 | 20.2 | 281.0 | 569.6 | 569.6 | 0 |
| jobs.list | 34 | 97.8 | 284.0 | 292.3 | 292.3 | 0 |
| sessions.create | 2 | 83.6 | 571.6 | 571.6 | 571.6 | 0 |
| turn_complete | 1 | 6015.3 | 6015.3 | 6015.3 | 6015.3 | 0 |
| turns.answer | 3 | 113.9 | 119.5 | 119.5 | 119.5 | 1 |
| turns.get | 1 | 40.9 | 40.9 | 40.9 | 40.9 | 0 |
| turns.start | 2 | 99.4 | 185.9 | 185.9 | 185.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 606 | 1000 | PASS |
| loop_lag_p99_ms | warn | 606 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 19.5 | 18 | WARN |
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

### N = 8 (39.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 62 | 33.2 | 433.6 | 652.2 | 652.2 | 0 |
| jobs.list | 38 | 90.8 | 435.4 | 448.1 | 448.1 | 0 |
| sessions.create | 2 | 49.9 | 505.5 | 505.5 | 505.5 | 0 |
| turn_complete | 1 | 6615.5 | 6615.5 | 6615.5 | 6615.5 | 0 |
| turns.answer | 4 | 73.0 | 257.5 | 257.5 | 257.5 | 1 |
| turns.get | 1 | 109.8 | 109.8 | 109.8 | 109.8 | 0 |
| turns.start | 2 | 94.2 | 164.7 | 164.7 | 164.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1106 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1106 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 22.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 381 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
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

Breaking point: breaks at N = 8: loop_lag_max_ms; largest passing N = 7

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 15197 | 2/2 | 318 | 875 | 875 | - | - | - | 8.9 |
| 3 | PASS | - | 15228 | 3/3 | 333 | 888 | 888 | - | - | - | 8.9 |
| 4 | PASS | - | 13005 | 4/4 | 333 | 654 | 654 | - | - | - | 8.9 |
| 5 | PASS | - | 12233 | 5/5 | 352 | 568 | 568 | - | - | - | 9.0 |
| 6 | PASS | - | 13090 | 6/6 | 266 | 582 | 582 | - | - | 0 | 9.0 |
| 7 | PASS | - | 15150 | 7/7 | 313 | 606 | 606 | - | - | - | 8.8 |
| 8 | FAIL | loop_lag_max_ms | 17443 | 8/8 | 398 | 1106 | 1106 | - | - | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 8: loop_lag_max_ms; largest passing N = 7. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g4-after2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g4-after2
```
