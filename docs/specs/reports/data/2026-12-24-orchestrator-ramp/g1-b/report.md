Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g1-b

- Commit: fb05f69bd
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g1-g1-ramp
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 119.2 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (42.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 86 | 3.6 | 122.2 | 554.2 | 554.2 | 0 |
| jobs.list | 24 | 119.0 | 390.4 | 445.7 | 445.7 | 0 |
| sessions.create | 2 | 86.5 | 733.2 | 733.2 | 733.2 | 0 |
| turn_complete | 1 | 2935.8 | 2935.8 | 2935.8 | 2935.8 | 0 |
| turns.answer | 3 | 266.6 | 721.9 | 721.9 | 721.9 | 1 |
| turns.get | 1 | 66.7 | 66.7 | 66.7 | 66.7 | 0 |
| turns.start | 2 | 182.1 | 287.6 | 287.6 | 287.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 676 | 1000 | PASS |
| loop_lag_p99_ms | warn | 676 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 378 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.3 | 48 | PASS |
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

### N = 3 (38.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 104 | 3.2 | 139.7 | 174.6 | 208.4 | 0 |
| jobs.list | 20 | 69.9 | 169.7 | 207.6 | 207.6 | 0 |
| sessions.create | 2 | 54.8 | 356.7 | 356.7 | 356.7 | 0 |
| turn_complete | 1 | 3459.9 | 3459.9 | 3459.9 | 3459.9 | 0 |
| turns.answer | 2 | 11.9 | 615.2 | 615.2 | 615.2 | 1 |
| turns.get | 1 | 87.1 | 87.1 | 87.1 | 87.1 | 0 |
| turns.start | 2 | 93.9 | 261.4 | 261.4 | 261.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 824 | 1000 | PASS |
| loop_lag_p99_ms | warn | 824 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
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

### N = 4 (38.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 81 | 3.3 | 118.6 | 206.3 | 206.3 | 0 |
| jobs.list | 31 | 55.0 | 198.1 | 273.7 | 273.7 | 0 |
| sessions.create | 2 | 76.4 | 706.1 | 706.1 | 706.1 | 0 |
| turn_complete | 1 | 3828.4 | 3828.4 | 3828.4 | 3828.4 | 0 |
| turns.answer | 4 | 201.9 | 1228.9 | 1228.9 | 1228.9 | 1 |
| turns.get | 1 | 97.1 | 97.1 | 97.1 | 97.1 | 0 |
| turns.start | 2 | 147.3 | 180.4 | 180.4 | 180.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1165 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1165 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.3 | 18 | PASS |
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

Breaking point: breaks at N = 4: loop_lag_max_ms; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 10296 | 2/2 | 307 | 676 | 676 | - | - | - | 8.8 |
| 3 | PASS | - | 8161 | 3/3 | 320 | 824 | 824 | - | - | - | 9.0 |
| 4 | FAIL | loop_lag_max_ms | 11150 | 4/4 | 351 | 1165 | 1165 | - | - | - | 8.8 |

## Breaking point

- r13_orch: breaks at N = 4: loop_lag_max_ms; largest passing N = 3. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g1-b --report-dir C:/Users/U005345/AppData/Local/Temp/og/g1-b
```
