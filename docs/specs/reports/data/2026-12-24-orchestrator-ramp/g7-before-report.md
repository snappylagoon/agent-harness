Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g7-before

- Commit: 5746a9f9c
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g7-g7-round7
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 119.2 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (42.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.1 | 89.7 | 186.1 | 187.7 | 0 |
| jobs.list | 17 | 32.2 | 199.8 | 199.8 | 199.8 | 0 |
| sessions.create | 2 | 90.7 | 556.2 | 556.2 | 556.2 | 0 |
| turn_complete | 1 | 2867.5 | 2867.5 | 2867.5 | 2867.5 | 0 |
| turns.answer | 3 | 225.9 | 262.2 | 262.2 | 262.2 | 1 |
| turns.get | 1 | 60.7 | 60.7 | 60.7 | 60.7 | 0 |
| turns.start | 2 | 100.4 | 167.5 | 167.5 | 167.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 430 | 1000 | PASS |
| loop_lag_p99_ms | warn | 430 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 4.2 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.4 | 48 | PASS |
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

### N = 3 (38.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 109 | 3.0 | 92.3 | 165.2 | 275.3 | 0 |
| jobs.list | 15 | 46.4 | 275.1 | 275.1 | 275.1 | 0 |
| sessions.create | 2 | 55.5 | 398.4 | 398.4 | 398.4 | 0 |
| turn_complete | 1 | 3620.8 | 3620.8 | 3620.8 | 3620.8 | 0 |
| turns.answer | 2 | 21.3 | 501.3 | 501.3 | 501.3 | 1 |
| turns.get | 1 | 124.3 | 124.3 | 124.3 | 124.3 | 0 |
| turns.start | 2 | 105.5 | 108.2 | 108.2 | 108.2 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 430 | 1000 | PASS |
| loop_lag_p99_ms | warn | 430 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 224 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.7 | 48 | PASS |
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

### N = 4 (38.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 100 | 3.0 | 60.6 | 101.4 | 159.6 | 0 |
| jobs.list | 26 | 32.9 | 246.1 | 274.9 | 274.9 | 0 |
| sessions.create | 2 | 38.0 | 299.2 | 299.2 | 299.2 | 0 |
| turn_complete | 1 | 3543.4 | 3543.4 | 3543.4 | 3543.4 | 0 |
| turns.answer | 3 | 358.8 | 598.3 | 598.3 | 598.3 | 1 |
| turns.get | 1 | 102.5 | 102.5 | 102.5 | 102.5 | 0 |
| turns.start | 2 | 48.8 | 72.1 | 72.1 | 72.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 502 | 1000 | PASS |
| loop_lag_p99_ms | warn | 502 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 9.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 4

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 6463 | 2/2 | 303 | 430 | 430 | - | - | - | 9.0 |
| 3 | PASS | - | 7168 | 3/3 | 247 | 430 | 430 | - | - | - | 9.0 |
| 4 | PASS | - | 8938 | 4/4 | 235 | 502 | 502 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 4. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 4 --seed 1 --step-duration 20 --name g7-before --report-dir C:/Users/U005345/AppData/Local/Temp/og/g7-before
```
