Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g8-before

- Commit: 2236e2061
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-round
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 126.8 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (45.2 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 100 | 3.3 | 118.1 | 177.3 | 194.8 | 0 |
| jobs.list | 16 | 40.8 | 323.9 | 323.9 | 323.9 | 0 |
| sessions.create | 2 | 83.3 | 574.2 | 574.2 | 574.2 | 0 |
| turn_complete | 1 | 2972.5 | 2972.5 | 2972.5 | 2972.5 | 0 |
| turns.answer | 3 | 187.3 | 400.4 | 400.4 | 400.4 | 1 |
| turns.get | 1 | 52.0 | 52.0 | 52.0 | 52.0 | 0 |
| turns.start | 2 | 96.3 | 187.7 | 187.7 | 187.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 442 | 1000 | PASS |
| loop_lag_p99_ms | warn | 442 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 5.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 226 | 5000 | PASS |
| slow_transaction_per_min | warn | 2.7 | 48 | PASS |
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

### N = 3 (40.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 108 | 3.0 | 86.5 | 200.1 | 275.7 | 0 |
| jobs.list | 18 | 24.4 | 272.6 | 272.6 | 272.6 | 0 |
| sessions.create | 2 | 64.7 | 466.4 | 466.4 | 466.4 | 0 |
| turn_complete | 1 | 3657.7 | 3657.7 | 3657.7 | 3657.7 | 0 |
| turns.answer | 2 | 193.0 | 519.1 | 519.1 | 519.1 | 1 |
| turns.get | 1 | 123.2 | 123.2 | 123.2 | 123.2 | 0 |
| turns.start | 2 | 104.4 | 117.3 | 117.3 | 117.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 433 | 1000 | PASS |
| loop_lag_p99_ms | warn | 433 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 5.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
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

### N = 4 (40.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 94 | 2.8 | 114.0 | 270.6 | 270.6 | 0 |
| jobs.list | 25 | 56.6 | 155.4 | 244.7 | 244.7 | 0 |
| sessions.create | 2 | 49.8 | 609.0 | 609.0 | 609.0 | 0 |
| turn_complete | 1 | 4255.9 | 4255.9 | 4255.9 | 4255.9 | 0 |
| turns.answer | 3 | 377.3 | 618.9 | 618.9 | 618.9 | 1 |
| turns.get | 1 | 89.6 | 89.6 | 89.6 | 89.6 | 0 |
| turns.start | 2 | 100.8 | 121.5 | 121.5 | 121.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 508 | 1000 | PASS |
| loop_lag_p99_ms | warn | 508 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.7 | 18 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 4

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 6685 | 2/2 | 317 | 442 | 442 | - | - | - | 9.0 |
| 3 | PASS | - | 7609 | 3/3 | 283 | 433 | 433 | - | - | - | 9.0 |
| 4 | PASS | - | 9671 | 4/4 | 295 | 508 | 508 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 4. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --seed 1 --step-duration 20 --from 2 --to 4 --name g8-before
```
