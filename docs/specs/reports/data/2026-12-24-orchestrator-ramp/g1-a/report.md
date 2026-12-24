Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g1-a

- Commit: a562a15cd
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g1-g1-ramp
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 202.7 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (41.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 28 | 6.6 | 159.5 | 505.4 | 505.4 | 0 |
| jobs.list | 16 | 91.0 | 345.5 | 345.5 | 345.5 | 0 |
| sessions.create | 2 | 91.9 | 482.9 | 482.9 | 482.9 | 0 |
| turn_complete | 4 | 1827.6 | 2491.3 | 2491.3 | 2491.3 | 0 |
| turns.answer | 3 | 18.3 | 157.2 | 157.2 | 157.2 | 0 |
| turns.get | 4 | 72.7 | 114.3 | 114.3 | 114.3 | 0 |
| turns.start | 5 | 46.7 | 242.5 | 242.5 | 242.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 620 | 1000 | PASS |
| loop_lag_p99_ms | warn | 620 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 5.8 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 3422 | 4300 | PASS |
| git_queue_queued_max | warn | 1 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.7 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 34 | 19.5 | 183.1 | 258.4 | 258.4 | 0 |
| jobs.list | 21 | 44.5 | 206.9 | 245.9 | 245.9 | 0 |
| sessions.create | 2 | 44.9 | 380.5 | 380.5 | 380.5 | 0 |
| turn_complete | 4 | 1355.2 | 3133.6 | 3133.6 | 3133.6 | 0 |
| turns.answer | 3 | 230.1 | 395.8 | 395.8 | 395.8 | 0 |
| turns.get | 4 | 66.3 | 108.4 | 108.4 | 108.4 | 0 |
| turns.start | 5 | 62.0 | 66.8 | 66.8 | 66.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 854 | 1000 | PASS |
| loop_lag_p99_ms | warn | 854 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 221 | 5000 | PASS |
| slow_transaction_per_min | warn | 9.6 | 48 | PASS |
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

### N = 4 (123.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 8 | 18.9 | 205.3 | 205.3 | 205.3 | 0 |
| jobs.list | 574 | 6.9 | 36.1 | 179.3 | 433.2 | 0 |
| sessions.create | 2 | 42.8 | 419.1 | 419.1 | 419.1 | 0 |
| turn_complete | 3 | 3692.4 | 60001.5 | 60001.5 | 60001.5 | 1 |
| turns.answer | 2 | 76.9 | 822.1 | 822.1 | 822.1 | 0 |
| turns.get | 2 | 65.1 | 83.9 | 83.9 | 83.9 | 0 |
| turns.start | 27 | 25.4 | 233.1 | 427.8 | 427.8 | 4 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1099 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1099 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 5.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 222 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 378 | 1100 | PASS |
| unexpected_errors | fail | 4 | 0 | FAIL |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 1 | 0 | FAIL |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 4: loop_lag_max_ms; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 6661 | 2/2 | 336 | 620 | 620 | - | - | 1 | 8.7 |
| 3 | PASS | - | 8048 | 3/3 | 302 | 854 | 854 | - | - | - | 8.9 |
| 4 | FAIL | loop_lag_max_ms | 98322 | 4/4 | 251 | 1099 | 1099 | - | - | - | 378 |

## Breaking point

- r13_orch: breaks at N = 4: loop_lag_max_ms; largest passing N = 3. First resource that broke: loop_lag_max_ms.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g1-a --report-dir C:/Users/U005345/AppData/Local/Temp/og/g1-a
```
