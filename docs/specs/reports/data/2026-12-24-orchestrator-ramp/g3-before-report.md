Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g3-before

- Commit: 20abd730d
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g3-g3-round3
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 165.4 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (43.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 97 | 3.4 | 137.0 | 328.2 | 328.2 | 0 |
| jobs.list | 18 | 43.5 | 343.4 | 343.4 | 343.4 | 0 |
| sessions.create | 2 | 83.7 | 566.0 | 566.0 | 566.0 | 0 |
| turn_complete | 1 | 3109.6 | 3109.6 | 3109.6 | 3109.6 | 0 |
| turns.answer | 3 | 200.2 | 281.1 | 281.1 | 281.1 | 1 |
| turns.get | 1 | 43.1 | 43.1 | 43.1 | 43.1 | 0 |
| turns.start | 2 | 106.1 | 180.6 | 180.6 | 180.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 489 | 1000 | PASS |
| loop_lag_p99_ms | warn | 489 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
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

### N = 3 (40.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 86 | 3.6 | 187.7 | 336.0 | 336.0 | 0 |
| jobs.list | 20 | 76.8 | 323.2 | 422.0 | 422.0 | 0 |
| sessions.create | 2 | 96.8 | 604.4 | 604.4 | 604.4 | 0 |
| turn_complete | 1 | 4324.1 | 4324.1 | 4324.1 | 4324.1 | 0 |
| turns.answer | 3 | 284.1 | 1124.0 | 1124.0 | 1124.0 | 1 |
| turns.get | 1 | 122.0 | 122.0 | 122.0 | 122.0 | 0 |
| turns.start | 2 | 88.1 | 191.1 | 191.1 | 191.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 731 | 1000 | PASS |
| loop_lag_p99_ms | warn | 731 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.8 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (40.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 89 | 3.1 | 132.6 | 305.4 | 305.4 | 0 |
| jobs.list | 31 | 68.6 | 214.4 | 248.4 | 248.4 | 0 |
| sessions.create | 2 | 64.4 | 671.4 | 671.4 | 671.4 | 0 |
| turn_complete | 1 | 4244.4 | 4244.4 | 4244.4 | 4244.4 | 0 |
| turns.answer | 3 | 411.9 | 597.8 | 597.8 | 597.8 | 1 |
| turns.get | 1 | 93.4 | 93.4 | 93.4 | 93.4 | 0 |
| turns.start | 2 | 103.9 | 153.9 | 153.9 | 153.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 555 | 1000 | PASS |
| loop_lag_p99_ms | warn | 555 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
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

### N = 5 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 46 | 112.1 | 539.1 | 653.2 | 653.2 | 0 |
| jobs.list | 34 | 196.7 | 753.4 | 787.3 | 787.3 | 0 |
| sessions.create | 2 | 82.5 | 527.9 | 527.9 | 527.9 | 0 |
| turn_complete | 1 | 6853.9 | 6853.9 | 6853.9 | 6853.9 | 0 |
| turns.answer | 3 | 140.9 | 1759.7 | 1759.7 | 1759.7 | 1 |
| turns.get | 1 | 174.1 | 174.1 | 174.1 | 174.1 | 0 |
| turns.start | 2 | 81.2 | 152.5 | 152.5 | 152.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1291 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1291 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 40.3 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 398 | 5000 | PASS |
| slow_transaction_per_min | warn | 7.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.1 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 5: loop_lag_max_ms; largest passing N = 4

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7425 | 2/2 | 362 | 489 | 489 | - | - | - | 8.8 |
| 3 | PASS | - | 9923 | 3/3 | 417 | 731 | 731 | - | - | - | 8.8 |
| 4 | PASS | - | 11571 | 4/4 | 364 | 555 | 555 | - | - | - | 9.0 |
| 5 | FAIL | loop_lag_max_ms | 19989 | 5/5 | 383 | 1291 | 1291 | - | - | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 5: loop_lag_max_ms; largest passing N = 4. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g3-before --report-dir C:/Users/U005345/AppData/Local/Temp/og/g3-before
```
