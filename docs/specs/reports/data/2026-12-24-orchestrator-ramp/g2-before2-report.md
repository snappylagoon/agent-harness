Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g2-before2

- Commit: a73fbc3f0
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g2-g2-round2
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 113.8 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (49 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 87 | 3.6 | 233.0 | 812.7 | 812.7 | 0 |
| jobs.list | 20 | 69.1 | 328.7 | 412.6 | 412.6 | 0 |
| sessions.create | 2 | 116.6 | 1356.1 | 1356.1 | 1356.1 | 0 |
| turn_complete | 1 | 5378.2 | 5378.2 | 5378.2 | 5378.2 | 0 |
| turns.answer | 2 | 166.1 | 795.1 | 795.1 | 795.1 | 1 |
| turns.get | 1 | 215.2 | 215.2 | 215.2 | 215.2 | 0 |
| turns.start | 2 | 322.0 | 455.3 | 455.3 | 455.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 938 | 1000 | PASS |
| loop_lag_p99_ms | warn | 938 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 283 | 5000 | PASS |
| slow_transaction_per_min | warn | 7.3 | 48 | PASS |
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

### N = 3 (64.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 35 | 60.9 | 507.5 | 519.6 | 519.6 | 0 |
| jobs.list | 24 | 258.3 | 550.6 | 1908.2 | 1908.2 | 0 |
| sessions.create | 2 | 235.7 | 1465.3 | 1465.3 | 1465.3 | 0 |
| turn_complete | 1 | 8339.8 | 8339.8 | 8339.8 | 8339.8 | 0 |
| turns.answer | 3 | 2028.7 | 2842.5 | 2842.5 | 2842.5 | 1 |
| turns.get | 1 | 33.1 | 33.1 | 33.1 | 33.1 | 0 |
| turns.start | 2 | 183.5 | 321.3 | 321.3 | 321.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 2590 | 1000 | FAIL |
| loop_lag_p99_ms | fail | 2590 | 1300 | FAIL |
| loop_lag_lines_per_min | warn | 20.4 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 478 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.7 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.5 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 3: loop_lag_max_ms; largest passing N = 2

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 10984 | 2/2 | 280 | 938 | 938 | - | - | - | 8.8 |
| 3 | FAIL | loop_lag_max_ms | 20017 | 3/3 | 446 | 2590 | 2590 | - | - | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 3: loop_lag_max_ms; largest passing N = 2. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g2-before2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g2-before2
```
