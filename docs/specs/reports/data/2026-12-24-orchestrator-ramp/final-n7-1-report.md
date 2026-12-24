Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: final-n7-1

- Commit: f3d9b938f
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g8-g8-final
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 38.3 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 7 (38.3 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 82 | 4.1 | 199.9 | 599.0 | 599.0 | 0 |
| jobs.list | 31 | 55.1 | 218.4 | 229.4 | 229.4 | 0 |
| sessions.create | 2 | 59.3 | 429.8 | 429.8 | 429.8 | 0 |
| turn_complete | 1 | 5871.0 | 5871.0 | 5871.0 | 5871.0 | 0 |
| turns.answer | 3 | 269.1 | 342.4 | 342.4 | 342.4 | 1 |
| turns.get | 1 | 112.5 | 112.5 | 112.5 | 112.5 | 0 |
| turns.start | 2 | 100.6 | 108.8 | 108.8 | 108.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 642 | 1000 | PASS |
| loop_lag_p99_ms | warn | 642 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 14.1 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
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
| 7 | PASS | - | 13125 | 7/7 | 301 | 642 | 642 | - | - | - | 8.9 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 7. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 7 --to 7 --seed 1 --step-duration 20 --name final-n7-1 --report-dir C:/Users/U005345/AppData/Local/Temp/og/final/n71
```
