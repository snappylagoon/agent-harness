Status: Measured by bun run stress:orch. Raw data is in work/stress/.

# Stress orchestrator ramp: g5-after

- Commit: 952a8664b
- Worktree: C:\Users\U005345\orca\agent-harness-worktrees\og-g5-g5-round5
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder per run under C:\Users\U005345\AppData\Local\Temp, removed after the run
- Duration: 280.8 s
- Verdict: WARN

## What could not be run

Nothing was skipped.

## Scenarios

## r13_orch: Orchestrator with N sub-agents

### N = 2 (47 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 101 | 3.0 | 99.5 | 192.0 | 214.2 | 0 |
| jobs.list | 19 | 40.1 | 321.5 | 321.5 | 321.5 | 0 |
| sessions.create | 2 | 79.5 | 539.2 | 539.2 | 539.2 | 0 |
| turn_complete | 1 | 2793.0 | 2793.0 | 2793.0 | 2793.0 | 0 |
| turns.answer | 3 | 115.1 | 117.9 | 117.9 | 117.9 | 1 |
| turns.get | 1 | 50.6 | 50.6 | 50.6 | 50.6 | 0 |
| turns.start | 2 | 93.7 | 172.6 | 172.6 | 172.6 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 423 | 1000 | PASS |
| loop_lag_p99_ms | warn | 423 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 6.4 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 228 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.3 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| git_queue_wait_p99_ms | warn | 1044 | 4300 | PASS |
| git_queue_queued_max | warn | 0 | 50 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 8.9 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.8 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

### N = 3 (38.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 104 | 3.3 | 109.2 | 276.7 | 426.2 | 0 |
| jobs.list | 21 | 37.0 | 238.8 | 338.7 | 338.7 | 0 |
| sessions.create | 2 | 40.6 | 275.0 | 275.0 | 275.0 | 0 |
| turn_complete | 1 | 3599.6 | 3599.6 | 3599.6 | 3599.6 | 0 |
| turns.answer | 2 | 228.1 | 573.9 | 573.9 | 573.9 | 1 |
| turns.get | 1 | 101.3 | 101.3 | 101.3 | 101.3 | 0 |
| turns.start | 2 | 66.5 | 84.4 | 84.4 | 84.4 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 417 | 1000 | PASS |
| loop_lag_p99_ms | warn | 417 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 10.9 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 219 | 5000 | PASS |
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

### N = 4 (38.5 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 93 | 3.2 | 139.1 | 173.9 | 173.9 | 0 |
| jobs.list | 29 | 42.9 | 224.5 | 269.4 | 269.4 | 0 |
| sessions.create | 2 | 44.3 | 487.1 | 487.1 | 487.1 | 0 |
| turn_complete | 1 | 4204.0 | 4204.0 | 4204.0 | 4204.0 | 0 |
| turns.answer | 3 | 376.9 | 580.9 | 580.9 | 580.9 | 1 |
| turns.get | 1 | 87.9 | 87.9 | 87.9 | 87.9 | 0 |
| turns.start | 2 | 101.5 | 134.0 | 134.0 | 134.0 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 535 | 1000 | PASS |
| loop_lag_p99_ms | warn | 535 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12.5 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 218 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 5 (40 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 85 | 3.4 | 223.2 | 297.0 | 297.0 | 0 |
| jobs.list | 30 | 70.0 | 300.0 | 356.6 | 356.6 | 0 |
| sessions.create | 2 | 46.4 | 455.3 | 455.3 | 455.3 | 0 |
| turn_complete | 1 | 4702.3 | 4702.3 | 4702.3 | 4702.3 | 0 |
| turns.answer | 3 | 73.6 | 1010.4 | 1010.4 | 1010.4 | 1 |
| turns.get | 1 | 42.1 | 42.1 | 42.1 | 42.1 | 0 |
| turns.start | 2 | 75.2 | 81.7 | 81.7 | 81.7 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 544 | 1000 | PASS |
| loop_lag_p99_ms | warn | 544 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 12 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 4.5 | 48 | PASS |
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

### N = 6 (38.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 82 | 3.1 | 224.4 | 336.5 | 336.5 | 0 |
| jobs.list | 30 | 84.1 | 319.4 | 320.1 | 320.1 | 0 |
| sessions.create | 2 | 80.3 | 548.3 | 548.3 | 548.3 | 0 |
| turn_complete | 1 | 4954.6 | 4954.6 | 4954.6 | 4954.6 | 0 |
| turns.answer | 3 | 111.4 | 975.2 | 975.2 | 975.2 | 1 |
| turns.get | 1 | 35.5 | 35.5 | 35.5 | 35.5 | 0 |
| turns.start | 2 | 101.8 | 168.1 | 168.1 | 168.1 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 593 | 1000 | PASS |
| loop_lag_p99_ms | warn | 593 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 18.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 220 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.6 | 48 | PASS |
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

### N = 7 (39.7 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 78 | 7.6 | 248.3 | 600.2 | 600.2 | 0 |
| jobs.list | 35 | 71.6 | 417.3 | 515.2 | 515.2 | 0 |
| sessions.create | 2 | 82.0 | 550.8 | 550.8 | 550.8 | 0 |
| turn_complete | 1 | 5921.4 | 5921.4 | 5921.4 | 5921.4 | 0 |
| turns.answer | 3 | 258.4 | 442.6 | 442.6 | 442.6 | 1 |
| turns.get | 1 | 41.1 | 41.1 | 41.1 | 41.1 | 0 |
| turns.start | 2 | 89.7 | 177.8 | 177.8 | 177.8 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 643 | 1000 | PASS |
| loop_lag_p99_ms | warn | 643 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 13.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 217 | 5000 | PASS |
| slow_transaction_per_min | warn | 1.5 | 48 | PASS |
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

### N = 8 (38.4 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 66 | 27.3 | 348.3 | 692.2 | 692.2 | 0 |
| jobs.list | 37 | 96.5 | 326.8 | 346.1 | 346.1 | 0 |
| sessions.create | 2 | 56.4 | 489.0 | 489.0 | 489.0 | 0 |
| turn_complete | 1 | 6335.2 | 6335.2 | 6335.2 | 6335.2 | 0 |
| turns.answer | 4 | 74.0 | 246.0 | 246.0 | 246.0 | 1 |
| turns.get | 1 | 37.6 | 37.6 | 37.6 | 37.6 | 0 |
| turns.start | 2 | 99.4 | 141.3 | 141.3 | 141.3 | 0 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 722 | 1000 | PASS |
| loop_lag_p99_ms | warn | 722 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 26.6 | 18 | WARN |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| slow_transaction_p99_ms | warn | 227 | 5000 | PASS |
| slow_transaction_per_min | warn | 3.1 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 0 | 0 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 9.0 | 1100 | PASS |
| unexpected_errors | fail | 0 | 0 | PASS |
| error_rate_pct | warn | 0.9 | 1 | PASS |
| orch_turn_failed | fail | 0 | 0 | PASS |
| orch_children_unfinished | fail | 0 | 0 | PASS |
| orch_stale_turns | fail | 0 | 0 | PASS |
| orch_host_not_stopped | fail | 0 | 0 | PASS |

Breaking point: no break up to the end of the ladder; largest passing N = 8

## Orchestrator ramp

| N | result | first violated | wall ms | children done | loop_lag p50 ms | loop_lag p99 ms | loop_lag max ms | lease_wait p99 ms | lease_wait max ms | git_queue max | RSS max MB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | PASS | - | 7355 | 2/2 | 324 | 423 | 423 | - | - | 0 | 8.9 |
| 3 | PASS | - | 8554 | 3/3 | 238 | 417 | 417 | - | - | - | 8.8 |
| 4 | PASS | - | 10843 | 4/4 | 311 | 535 | 535 | - | - | - | 9.0 |
| 5 | PASS | - | 12324 | 5/5 | 355 | 544 | 544 | - | - | - | 9.0 |
| 6 | PASS | - | 12763 | 6/6 | 273 | 593 | 593 | - | - | - | 9.0 |
| 7 | PASS | - | 14931 | 7/7 | 412 | 643 | 643 | - | - | - | 9.0 |
| 8 | PASS | - | 16824 | 8/8 | 267 | 722 | 722 | - | - | - | 9.0 |

## Breaking point

- r13_orch: no break up to the end of the ladder; largest passing N = 8. First resource that broke: none.

## How to reproduce

Seed: 1

```
bun run stress:orch --from 2 --to 8 --seed 1 --step-duration 20 --name g5-after --report-dir C:/Users/U005345/AppData/Local/Temp/og/g5-after
```
