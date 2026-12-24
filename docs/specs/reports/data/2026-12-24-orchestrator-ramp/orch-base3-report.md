Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: orch-base3

- Commit: 30f02b245
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g0-orch-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 121.1 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (40.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 25 | 20.2 | 196.8 | 454.2 | 454.2 | 0 |
| jobs.list | 13 | 73.8 | 228.2 | 228.2 | 228.2 | 0 |
| sessions.create | 2 | 47.2 | 541.7 | 541.7 | 541.7 | 0 |
| turn_complete | 4 | 2021.4 | 2210.3 | 2210.3 | 2210.3 | 0 |
| turns.answer | 3 | 18.2 | 31.3 | 31.3 | 31.3 | 0 |
| turns.get | 4 | 80.0 | 127.8 | 127.8 | 127.8 | 0 |
| turns.start | 5 | 58.9 | 135.3 | 135.3 | 135.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 407 | 1000 | PASS |
| loop_lag_p99_ms | warn | 407 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 5.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3037 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 2 (40.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 28 | 7.6 | 202.1 | 479.0 | 479.0 | 0 |
| jobs.list | 19 | 83.0 | 235.0 | 235.0 | 235.0 | 0 |
| sessions.create | 2 | 59.1 | 606.4 | 606.4 | 606.4 | 0 |
| turn_complete | 4 | 1725.8 | 2742.9 | 2742.9 | 2742.9 | 0 |
| turns.answer | 3 | 20.4 | 85.7 | 85.7 | 85.7 | 0 |
| turns.get | 4 | 76.9 | 125.4 | 125.4 | 125.4 | 0 |
| turns.start | 5 | 91.6 | 133.7 | 133.7 | 133.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 651 | 1000 | PASS |
| loop_lag_p99_ms | warn | 651 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 7.4 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (40.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 30 | 18.0 | 471.2 | 1153.2 | 1153.2 | 0 |
| jobs.list | 24 | 77.3 | 525.2 | 560.3 | 560.3 | 0 |
| sessions.create | 2 | 60.8 | 695.9 | 695.9 | 695.9 | 0 |
| turn_complete | 3 | 2076.6 | 3863.6 | 3863.6 | 3863.6 | 0 |
| turns.answer | 3 | 70.9 | 497.2 | 497.2 | 497.2 | 0 |
| turns.get | 3 | 99.9 | 110.5 | 110.5 | 110.5 | 0 |
| turns.start | 4 | 81.4 | 130.2 | 130.2 | 130.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1182 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1182 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 16.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 1083 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 387 | 5000 | PASS |
| slow_transaction_per_min | warn | 10.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 3: loop_lag_max_ms; largest passing N = 2

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PASS | - | 5371 | 1/1 | 268 | 407 | 407 | - | - | 1 | 8.7 |
| 2 | PASS | - | 7453 | 2/2 | 276 | 651 | 651 | - | - | - | 8.7 |
| 3 | FAIL | loop_lag_max_ms | 10525 | 3/3 | 366 | 1182 | 1182 | 1083 | 1083 | - | 8.7 |

## Breaking point

- r13_orch: breaks at N = 3: loop_lag_max_ms; largest passing N = 2. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base3 --report-dir C:/Users/U005345/AppData/Local/Temp/og/base3
```
