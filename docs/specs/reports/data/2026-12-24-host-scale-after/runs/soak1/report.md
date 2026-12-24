Status: Measured by bun run stress:soak. Raw data is in work/stress/.

# Stress soak: soak1

- Commit: 2acf2d7d6
- Worktree: C:\Users\user\orca\agent-harness-worktrees\hs-x11-x11-run
- Profile: stress-mock-wide
- Machine: Intel(R) Core(TM) Ultra 7 165H, 22 cores, 31 GB RAM, win32 10.0.26300
- Data dir: one isolated folder under C:\Users\user\AppData\Local\Temp, removed after the run
- Duration: 1854.9 s
- Verdict: FAIL

## What could not be run

Nothing was skipped.

## Scenarios

## r11_soak: Soak

### N = 16 (1854.9 s)

| op | count | p50 ms | p95 ms | p99 ms | max ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| approvals.waiting | 80 | 3.5 | 336.3 | 758.4 | 758.4 | 0 |
| history.search | 1588 | 88.5 | 128.9 | 165.4 | 428.6 | 0 |
| jobs.list | 144 | 143.7 | 2532.5 | 2771.5 | 2789.9 | 0 |
| projects.create | 1 | 1923.0 | 1923.0 | 1923.0 | 1923.0 | 0 |
| projects.workspaces.create | 342 | 1539.3 | 2299.9 | 2642.3 | 2939.1 | 0 |
| projects.workspaces.list | 186 | 56.4 | 6169.2 | 8528.8 | 9272.6 | 0 |
| projects.workspaces.remove | 334 | 1993.0 | 2720.3 | 2896.4 | 3046.4 | 0 |
| projects.workspaces.status | 186 | 3.0 | 179.3 | 361.5 | 411.6 | 0 |
| sessions.create | 70 | 416.7 | 1809.4 | 3090.4 | 3090.4 | 0 |
| sessions.delete | 57 | 2074.2 | 60737.1 | 60831.6 | 60831.6 | 56 |
| sessions.list | 3348 | 4.8 | 22.8 | 148.6 | 838.8 | 0 |
| sessions.transcript | 7940 | 21.5 | 88.5 | 278.1 | 1015.5 | 0 |
| sessions.watch | 364 | 303.9 | 452.4 | 452.6 | 452.7 | 0 |
| turn_complete | 79 | 9117.6 | 60002.3 | 60005.2 | 60005.2 | 17 |
| turns.cancel | 1 | 395.4 | 395.4 | 395.4 | 395.4 | 0 |
| turns.follow | 28 | 303.3 | 452.7 | 452.7 | 452.7 | 0 |
| turns.get | 62 | 94.2 | 538.6 | 669.4 | 669.4 | 0 |
| turns.queue.list | 182 | 11.2 | 241.1 | 430.8 | 447.7 | 0 |
| turns.queue.move | 3 | 34.2 | 855.3 | 855.3 | 855.3 | 0 |
| turns.queue.withdraw | 3 | 94.7 | 242.6 | 242.6 | 242.6 | 0 |
| turns.start | 521 | 569.6 | 1994.6 | 2354.9 | 2662.5 | 99 |

| budget | level | value | limit | result |
| --- | --- | --- | --- | --- |
| loop_lag_max_ms | fail | 1113 | 1000 | FAIL |
| loop_lag_p99_ms | warn | 765 | 1300 | PASS |
| loop_lag_lines_per_min | warn | 11.6 | 18 | PASS |
| lease_wait_timeouts | fail | 0 | 0 | PASS |
| lease_wait_max_ms | warn | 2727 | 19000 | PASS |
| slow_transaction_p99_ms | warn | 2341 | 5000 | PASS |
| slow_transaction_per_min | warn | 34.2 | 48 | PASS |
| sql_busy_gave_up | fail | 0 | 0 | PASS |
| git_queue_timed_out | fail | 17 | 0 | FAIL |
| git_queue_wait_p99_ms | warn | 30000 | 4300 | WARN |
| git_queue_queued_max | warn | 24 | 50 | PASS |
| slow_request_p99_ms | warn | 120002 | 17000 | WARN |
| read_p95_ms | warn | 179.3 | 100 | WARN |
| crash | fail | 0 | 0 | PASS |
| host_rss_max_mb | warn | 658 | 1100 | PASS |
| heap_slope_mb_per_hour | warn | 79.2 | 20 | WARN |
| unexpected_errors | fail | 124 | 0 | FAIL |
| error_rate_pct | warn | 1.1 | 1 | WARN |

## Breaking point

No search was run.

## How to reproduce

Seed: 1

```
bun run stress:soak --soak --hours 0.5 --seed 1 --report-dir C:\Users\user\AppData\Local\Temp/x11-reports --name soak1
```
