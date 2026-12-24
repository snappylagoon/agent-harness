Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g4-after

- Commit: b54be1d08
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g4-g4-round4
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 240.7 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (42 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.7 | 92.8 | 214.4 | 359.7 | 0 |
| jobs.list | 17 | 55.6 | 280.7 | 280.7 | 280.7 | 0 |
| sessions.create | 2 | 87.3 | 558.9 | 558.9 | 558.9 | 0 |
| turn_complete | 1 | 3032.7 | 3032.7 | 3032.7 | 3032.7 | 0 |
| turns.answer | 3 | 45.8 | 116.1 | 116.1 | 116.1 | 1 |
| turns.get | 1 | 46.4 | 46.4 | 46.4 | 46.4 | 0 |
| turns.start | 2 | 104.0 | 177.1 | 177.1 | 177.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 436 | 1000 | PASS |
| loop_lag_p99_ms | warn | 436 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.9 | 48 | PASS |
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

### N = 3 (41.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 102 | 3.4 | 118.8 | 192.9 | 239.4 | 0 |
| jobs.list | 22 | 45.2 | 178.3 | 323.5 | 323.5 | 0 |
| sessions.create | 2 | 83.6 | 550.9 | 550.9 | 550.9 | 0 |
| turn_complete | 1 | 3772.8 | 3772.8 | 3772.8 | 3772.8 | 0 |
| turns.answer | 2 | 23.2 | 564.7 | 564.7 | 564.7 | 1 |
| turns.get | 1 | 113.4 | 113.4 | 113.4 | 113.4 | 0 |
| turns.start | 2 | 98.4 | 177.8 | 177.8 | 177.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 434 | 1000 | PASS |
| loop_lag_p99_ms | warn | 434 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.7 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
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

### N = 4 (57 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 89 | 3.4 | 144.2 | 392.1 | 392.1 | 0 |
| jobs.list | 30 | 68.0 | 226.4 | 231.5 | 231.5 | 0 |
| sessions.create | 2 | 78.2 | 571.4 | 571.4 | 571.4 | 0 |
| turn_complete | 1 | 4387.3 | 4387.3 | 4387.3 | 4387.3 | 0 |
| turns.answer | 3 | 309.3 | 616.3 | 616.3 | 616.3 | 1 |
| turns.get | 1 | 120.5 | 120.5 | 120.5 | 120.5 | 0 |
| turns.start | 2 | 95.5 | 166.5 | 166.5 | 166.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 578 | 1000 | PASS |
| loop_lag_p99_ms | warn | 578 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.1 | 48 | PASS |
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

### N = 5 (42.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 62 | 43.0 | 436.6 | 524.2 | 524.2 | 0 |
| jobs.list | 34 | 109.5 | 479.1 | 541.0 | 541.0 | 0 |
| sessions.create | 2 | 93.1 | 596.3 | 596.3 | 596.3 | 0 |
| turn_complete | 1 | 5218.9 | 5218.9 | 5218.9 | 5218.9 | 0 |
| turns.answer | 3 | 68.1 | 784.1 | 784.1 | 784.1 | 1 |
| turns.get | 1 | 101.8 | 101.8 | 101.8 | 101.8 | 0 |
| turns.start | 2 | 96.0 | 178.9 | 178.9 | 178.9 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 637 | 1000 | PASS |
| loop_lag_p99_ms | warn | 637 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 25.4 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 6 (57.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 54 | 227.7 | 969.3 | 1545.7 | 1545.7 | 0 |
| jobs.list | 40 | 241.0 | 755.6 | 1321.0 | 1321.0 | 0 |
| sessions.create | 2 | 268.6 | 893.0 | 893.0 | 893.0 | 0 |
| turn_complete | 1 | 10103.6 | 10103.6 | 10103.6 | 10103.6 | 0 |
| turns.answer | 3 | 146.2 | 1154.3 | 1154.3 | 1154.3 | 0 |
| turns.get | 1 | 311.2 | 311.2 | 311.2 | 311.2 | 0 |
| turns.start | 2 | 224.9 | 233.7 | 233.7 | 233.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1555 | 1000 | FAIL |
| loop_lag_p99_ms | fail | 1555 | 1300 | FAIL |
| loop_lag_lines_per_min | warn | 41.7 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 726 | 5000 | PASS |
| slow_transaction_per_min | warn | 6.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1121 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 6: loop_lag_max_ms; largest passing N = 5

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7226 | 2/2 | 270 | 436 | 436 | - | - | - | 9.0 |
| 3 | PASS | - | 8926 | 3/3 | 336 | 434 | 434 | - | - | - | 8.8 |
| 4 | PASS | - | 11598 | 4/4 | 277 | 578 | 578 | - | - | - | 9.0 |
| 5 | PASS | - | 16002 | 5/5 | 351 | 637 | 637 | - | - | - | 9.0 |
| 6 | FAIL | loop_lag_max_ms | 29072 | 6/6 | 403 | 1555 | 1555 | - | - | 0 | 9.0 |

## Breaking point

- r13_orch: breaks at N = 6: loop_lag_max_ms; largest passing N = 5. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g4-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g4-after
```
