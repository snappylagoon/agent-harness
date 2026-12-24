Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g5-before

- Commit: 952a8664b
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g5-g5-round5
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 90.2 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (44.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 3.8 | 167.3 | 243.3 | 243.3 | 0 |
| jobs.list | 18 | 85.8 | 262.5 | 262.5 | 262.5 | 0 |
| sessions.create | 2 | 79.6 | 709.5 | 709.5 | 709.5 | 0 |
| turn_complete | 1 | 3575.9 | 3575.9 | 3575.9 | 3575.9 | 0 |
| turns.answer | 3 | 131.5 | 299.5 | 299.5 | 299.5 | 1 |
| turns.get | 1 | 62.7 | 62.7 | 62.7 | 62.7 | 0 |
| turns.start | 2 | 223.7 | 234.0 | 234.0 | 234.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 554 | 1000 | PASS |
| loop_lag_p99_ms | warn | 554 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 216 | 5000 | PASS |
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

### N = 3 (46 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 48 | 27.7 | 234.6 | 4457.1 | 4457.1 | 0 |
| jobs.list | 21 | 73.6 | 265.6 | 3471.2 | 3471.2 | 0 |
| sessions.create | 2 | 69.9 | 528.6 | 528.6 | 528.6 | 0 |
| turn_complete | 1 | 4010.9 | 4010.9 | 4010.9 | 4010.9 | 0 |
| turns.answer | 2 | 48.9 | 723.0 | 723.0 | 723.0 | 1 |
| turns.get | 1 | 114.4 | 114.4 | 114.4 | 114.4 | 0 |
| turns.start | 2 | 96.0 | 173.0 | 173.0 | 173.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 4582 | 1000 | FAIL |
| loop_lag_p99_ms | fail | 4582 | 1300 | FAIL |
| loop_lag_lines_per_min | warn | 9.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 4249 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 4246 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 1.3 | 1 | WARN |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 3: loop_lag_max_ms; largest passing N = 2

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 8394 | 2/2 | 225 | 554 | 554 | - | - | - | 8.8 |
| 3 | FAIL | loop_lag_max_ms | 12282 | 3/3 | 429 | 4582 | 4582 | 4249 | 4249 | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 3: loop_lag_max_ms; largest passing N = 2. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g5-before --report-dir C:/Users/U005345/AppData/Local/Temp/og/g5-before
```
