Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g7-before-r3

- Commit: 5746a9f9c
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g7-g7-round7
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 38.3 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 3 (38.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 106 | 3.1 | 89.4 | 203.5 | 276.0 | 0 |
| jobs.list | 15 | 65.5 | 251.9 | 251.9 | 251.9 | 0 |
| sessions.create | 2 | 56.1 | 451.5 | 451.5 | 451.5 | 0 |
| turn_complete | 1 | 3885.8 | 3885.8 | 3885.8 | 3885.8 | 0 |
| turns.answer | 2 | 168.8 | 738.6 | 738.6 | 738.6 | 1 |
| turns.get | 1 | 136.9 | 136.9 | 136.9 | 136.9 | 0 |
| turns.start | 2 | 91.6 | 96.8 | 96.8 | 96.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 653 | 1000 | PASS |
| loop_lag_p99_ms | warn | 653 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.3 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 223 | 5000 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 3

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | PASS | - | 7493 | 3/3 | 261 | 653 | 653 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 3. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 3 --to 3 --seed 1 --step-duration 20 --name g7-before-r3 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g7-before-r3
```
