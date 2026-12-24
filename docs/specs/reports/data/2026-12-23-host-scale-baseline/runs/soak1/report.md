Status: Measured by bun run stress:soak. Raw data is in work/stress/.

# Stress soak: soak1

- Commit: b07749683
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x10-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 1854.8 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r11_soak: Soak

### N = 16 (1854.8 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 39 | 175.9 | 2075.3 | 15043.9 | 15043.9 | 1 |
| history.search | 1764 | 18.7 | 28.4 | 42.2 | 476.8 | 0 |
| jobs.list | 3 | 1767.5 | 2074.7 | 2074.7 | 2074.7 | 0 |
| projects.create | 1 | 1899.9 | 1899.9 | 1899.9 | 1899.9 | 0 |
| projects.workspaces.create | 92 | 1401.3 | 3524.6 | 4242.5 | 4242.5 | 0 |
| projects.workspaces.list | 51 | 51.8 | 6805.3 | 8656.3 | 8656.3 | 0 |
| projects.workspaces.remove | 89 | 16622.0 | 17043.2 | 17174.6 | 17174.6 | 0 |
| projects.workspaces.status | 51 | 2.9 | 249.7 | 300.7 | 300.7 | 0 |
| sessions.create | 15 | 506.1 | 2519.9 | 2519.9 | 2519.9 | 0 |
| sessions.delete | 2 | 233.6 | 4542.0 | 4542.0 | 4542.0 | 1 |
| sessions.list | 1764 | 4.6 | 12.8 | 34.9 | 363.7 | 0 |
| sessions.transcript | 8820 | 23.4 | 39.2 | 95.3 | 1073.9 | 0 |
| sessions.watch | 313 | 302.2 | 451.9 | 452.9 | 453.0 | 0 |
| turn_complete | 34 | 13486.0 | 60005.4 | 60012.5 | 60012.5 | 12 |
| turns.cancel | 1 | 841.6 | 841.6 | 841.6 | 841.6 | 0 |
| turns.follow | 28 | 303.5 | 452.9 | 453.0 | 453.0 | 0 |
| turns.get | 22 | 424.4 | 15046.0 | 15046.9 | 15046.9 | 5 |
| turns.queue.list | 31 | 338.6 | 3958.6 | 15046.2 | 15046.2 | 1 |
| turns.queue.move | 2 | 742.2 | 777.4 | 777.4 | 777.4 | 0 |
| turns.queue.withdraw | 2 | 835.4 | 1502.9 | 1502.9 | 1502.9 | 0 |
| turns.start | 437 | 845.5 | 15013.5 | 15069.5 | 15110.0 | 123 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1064 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 1064 | 200 | WARN |
| loop_lag_lines_per_min | warn | 1.6 | 5 | PASS |
| lease_wait_timeouts | fail | 521 | 0 | FAIL |
| lease_wait_max_ms | warn | 15043 | 2000 | WARN |
| lease_held_max_ms | warn | 17091 | 5000 | WARN |
| slow_transaction_p99_ms | warn | 16951 | 500 | WARN |
| slow_transaction_per_min | warn | 6.3 | 20 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 5 | 0 | FAIL |
| git_queue_wait_p99_ms | warn | 30000 | 3000 | WARN |
| git_queue_queued_max | warn | 21 | 50 | PASS |
| slow_request_p99_ms | warn | 16898 | 1500 | WARN |
| read_p95_ms | warn | 249.7 | 300 | PASS |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 461 | 2048 | PASS |
| heap_slope_mb_per_hour | warn | -119.6 | 20 | PASS |
| unexpected_errors | fail | 133 | 0 | FAIL |
| error_rate_pct | warn | 1.1 | 0.5 | WARN |

## Breaking point

No search was run.

## How to reproduce

Seed: 1

```
bun run stress:soak --soak --hours 0.5 --seed 1 --report-dir C:/Users/user/AppData/Local/Temp/x10-reports --name soak1
```
