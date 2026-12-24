Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: final-n7-3

- Commit: f3d9b938f
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-final
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 37.7 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 7 (37.6 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 89 | 3.6 | 214.9 | 553.5 | 553.5 | 0 |
| jobs.list | 30 | 55.7 | 268.5 | 296.7 | 296.7 | 0 |
| sessions.create | 2 | 51.7 | 389.3 | 389.3 | 389.3 | 0 |
| turn_complete | 1 | 5264.7 | 5264.7 | 5264.7 | 5264.7 | 0 |
| turns.answer | 3 | 211.5 | 325.9 | 325.9 | 325.9 | 1 |
| turns.get | 1 | 94.0 | 94.0 | 94.0 | 94.0 | 0 |
| turns.start | 2 | 40.8 | 90.5 | 90.5 | 90.5 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 629 | 1000 | PASS |
| loop_lag_p99_ms | warn | 629 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 229 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 7

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7 | PASS | - | 12240 | 7/7 | 291 | 629 | 629 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 7. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 7 --to 7 --seed 1 --step-duration 20 --name final-n7-3 --report-dir C:/Users/U005345/AppData/Local/Temp/og/final/n73
```
