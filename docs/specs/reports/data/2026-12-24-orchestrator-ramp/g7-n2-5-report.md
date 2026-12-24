Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g7-n2-5

- Commit: 5746a9f9c
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g7-g7-round7
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 37.9 s
- Verdict: PASS

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (37.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 106 | 2.8 | 35.9 | 128.5 | 154.8 | 0 |
| jobs.list | 15 | 40.9 | 161.3 | 161.3 | 161.3 | 0 |
| sessions.create | 2 | 59.7 | 341.6 | 341.6 | 341.6 | 0 |
| turn_complete | 1 | 2271.4 | 2271.4 | 2271.4 | 2271.4 | 0 |
| turns.answer | 3 | 152.2 | 277.5 | 277.5 | 277.5 | 1 |
| turns.get | 1 | 45.7 | 45.7 | 45.7 | 45.7 | 0 |
| turns.start | 2 | 51.9 | 96.4 | 96.4 | 96.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 312 | 1000 | PASS |
| loop_lag_p99_ms | warn | 312 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 7.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 225 | 5000 | PASS |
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

Breaking point: no break up to the end of the ladder; largest passing N = 2

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 5455 | 2/2 | 229 | 312 | 312 | - | - | - | 8.8 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 2. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 2 --seed 1 --step-duration 20 --name g7-n2-5 --report-dir C:/Users/U005345/AppData/Local/Temp/og/g7-n2-5
```
