Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: orch-base1

- Commit: 30f02b245
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g0-orch-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 173.6 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 1 (38.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 29 | 5.0 | 214.8 | 433.0 | 433.0 | 0 |
| jobs.list | 15 | 61.5 | 206.6 | 206.6 | 206.6 | 0 |
| sessions.create | 2 | 53.0 | 521.7 | 521.7 | 521.7 | 0 |
| turn_complete | 4 | 1624.1 | 2347.0 | 2347.0 | 2347.0 | 0 |
| turns.answer | 3 | 14.6 | 129.3 | 129.3 | 129.3 | 0 |
| turns.get | 4 | 80.4 | 166.4 | 166.4 | 166.4 | 0 |
| turns.start | 5 | 57.7 | 127.8 | 127.8 | 127.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 499 | 1000 | PASS |
| loop_lag_p99_ms | warn | 499 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2636 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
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
| approvals.waiting | 29 | 7.6 | 143.4 | 565.7 | 565.7 | 0 |
| jobs.list | 19 | 57.5 | 191.6 | 191.6 | 191.6 | 0 |
| sessions.create | 2 | 52.6 | 331.1 | 331.1 | 331.1 | 0 |
| turn_complete | 4 | 1945.8 | 2471.9 | 2471.9 | 2471.9 | 0 |
| turns.answer | 3 | 21.4 | 74.8 | 74.8 | 74.8 | 0 |
| turns.get | 4 | 77.7 | 120.7 | 120.7 | 120.7 | 0 |
| turns.start | 5 | 50.9 | 206.4 | 206.4 | 206.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 691 | 1000 | PASS |
| loop_lag_p99_ms | warn | 691 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 5.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.9 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (54.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 30 | 20.2 | 146.7 | 352.4 | 352.4 | 0 |
| jobs.list | 22 | 65.9 | 287.9 | 372.5 | 372.5 | 0 |
| sessions.create | 2 | 67.0 | 674.1 | 674.1 | 674.1 | 0 |
| turn_complete | 4 | 1862.2 | 3694.5 | 3694.5 | 3694.5 | 0 |
| turns.answer | 3 | 152.1 | 507.9 | 507.9 | 507.9 | 0 |
| turns.get | 4 | 92.0 | 107.9 | 107.9 | 107.9 | 0 |
| turns.start | 5 | 128.2 | 156.0 | 156.0 | 156.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 981 | 1000 | PASS |
| loop_lag_p99_ms | warn | 981 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 241 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.5 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 2063 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 4 (40.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 9 | 20.9 | 114.6 | 114.6 | 114.6 | 0 |
| jobs.list | 21 | 73.6 | 300.2 | 463.9 | 463.9 | 0 |
| sessions.create | 2 | 47.6 | 476.8 | 476.8 | 476.8 | 0 |
| turn_complete | 2 | 674.7 | 4198.5 | 4198.5 | 4198.5 | 0 |
| turns.answer | 2 | 86.6 | 962.3 | 962.3 | 962.3 | 0 |
| turns.get | 2 | 74.0 | 98.8 | 98.8 | 98.8 | 0 |
| turns.start | 3 | 106.5 | 161.2 | 161.2 | 161.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1261 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1261 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 1 | 0 | FAIL |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 4: loop_lag_max_ms; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PASS | - | 6028 | 1/1 | 386 | 499 | 499 | - | - | 0 | 8.7 |
| 2 | PASS | - | 6794 | 2/2 | 266 | 691 | 691 | - | - | - | 8.9 |
| 3 | PASS | - | 9401 | 3/3 | 281 | 981 | 981 | - | - | 1 | 8.7 |
| 4 | FAIL | loop_lag_max_ms | 9783 | 3/4 | 257 | 1261 | 1261 | - | - | - | 8.9 |

## Breaking point

- r13_orch: breaks at N = 4: loop_lag_max_ms; largest passing N = 3. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base1 --report-dir C:/Users/U005345/AppData/Local/Temp/og/base1
```
