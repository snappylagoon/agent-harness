Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g6-after2

- Commit: 71fbbe741
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g6-g6-round6
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 40.1 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (40.1 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 117 | 2.4 | 45.0 | 119.1 | 280.7 | 0 |
| jobs.list | 14 | 27.5 | 316.0 | 316.0 | 316.0 | 0 |
| sessions.create | 2 | 47.7 | 278.9 | 278.9 | 278.9 | 0 |
| turn_complete | 1 | 2083.4 | 2083.4 | 2083.4 | 2083.4 | 0 |
| turns.answer | 2 | 26.1 | 77.4 | 77.4 | 77.4 | 1 |
| turns.get | 1 | 107.4 | 107.4 | 107.4 | 107.4 | 0 |
| turns.start | 2 | 49.9 | 62.1 | 62.1 | 62.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 297 | 1000 | PASS |
| loop_lag_p99_ms | warn | 297 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 3.0 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.0 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.7 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 1 | 0 | FAIL |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: breaks at N = 2: orch_children_unfinished; largest passing N = none

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | FAIL | orch_children_unfinished | 5087 | 1/2 | 261 | 297 | 297 | - | - | - | 9.0 |

## Breaking point

- r13_orch: breaks at N = 2: orch_children_unfinished; largest passing N = none. First resource that broke: orch_children_unfinished.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g6-after2 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g6-after2
```
