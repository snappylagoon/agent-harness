Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g8-before-n3-r3

- Commit: 2236e2061
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-round
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 40.8 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 3 (40.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 110 | 2.9 | 93.4 | 230.4 | 284.5 | 0 |
| jobs.list | 16 | 35.6 | 292.1 | 292.1 | 292.1 | 0 |
| sessions.create | 2 | 56.8 | 417.7 | 417.7 | 417.7 | 0 |
| turn_complete | 1 | 3587.9 | 3587.9 | 3587.9 | 3587.9 | 0 |
| turns.answer | 2 | 132.9 | 486.6 | 486.6 | 486.6 | 1 |
| turns.get | 1 | 92.3 | 92.3 | 92.3 | 92.3 | 0 |
| turns.start | 2 | 79.6 | 94.1 | 94.1 | 94.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 424 | 1000 | PASS |
| loop_lag_p99_ms | warn | 424 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 8.8 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | PASS | - | 7351 | 3/3 | 279 | 424 | 424 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 3. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --seed 1 --step-duration 20 --from 3 --to 3 --name g8-before-n3-r3
```
