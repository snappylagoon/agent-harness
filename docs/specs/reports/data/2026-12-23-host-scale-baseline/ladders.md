## Ladders and verdicts

### R1

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1 | 33.1 | WARN | - | loop_lag_p99_ms |
| base1 | 2 | 37.5 | WARN | - | loop_lag_p99_ms |
| base1 | 4 | 40.1 | PASS | - | - |
| base1 | 8 | 37.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base1 | 16 | 54.9 | FAIL | loop_lag_max_ms (1473 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 12 | 37.6 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 14 | 37.9 | FAIL | loop_lag_max_ms (1451 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 13 | 37.5 | FAIL | loop_lag_max_ms (1040 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 13 | 39.5 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 13 | 37.5 | FAIL | loop_lag_max_ms (1094 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 1 | 37.8 | WARN | - | loop_lag_p99_ms |
| base2 | 2 | 40.3 | WARN | - | loop_lag_p99_ms |
| base2 | 4 | 40.2 | PASS | - | - |
| base2 | 8 | 37.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base2 | 16 | 39.7 | FAIL | loop_lag_max_ms (1614 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base2 | 12 | 40 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 14 | 37.4 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 15 | 37.6 | FAIL | loop_lag_max_ms (1459 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 15 | 37.6 | FAIL | loop_lag_max_ms (1401 / 1000) | loop_lag_p99_ms |
| base2 | 15 | 39.5 | FAIL | loop_lag_max_ms (1417 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 1 | 32.8 | WARN | - | loop_lag_p99_ms |
| base3 | 2 | 37.8 | WARN | - | loop_lag_p99_ms |
| base3 | 4 | 37.6 | WARN | - | loop_lag_p99_ms |
| base3 | 8 | 37.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 16 | 39.7 | FAIL | loop_lag_max_ms (1693 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 12 | 39.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 14 | 40.1 | FAIL | loop_lag_max_ms (1413 / 1000) | loop_lag_p99_ms |
| base3 | 13 | 39.7 | FAIL | loop_lag_max_ms (1126 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 13 | 40 | FAIL | loop_lag_max_ms (1262 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 13 | 37.6 | FAIL | loop_lag_max_ms (1206 / 1000) | loop_lag_p99_ms |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=12, firstFailing=13, band 12-13, first violated loop_lag_max_ms
- base2: stoppedBy=breaking_point, largestPassing=14, firstFailing=15, first violated loop_lag_max_ms
- base3: stoppedBy=breaking_point, largestPassing=12, firstFailing=13, first violated loop_lag_max_ms

### R2

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1 | 30 | PASS | - | - |
| base1 | 4 | 37.4 | PASS | - | - |
| base1 | 16 | 39.7 | FAIL | loop_lag_max_ms (2007 / 1000) | loop_lag_p99_ms |
| base2 | 1 | 34.2 | PASS | - | - |
| base2 | 4 | 38.6 | WARN | - | loop_lag_p99_ms |
| base2 | 16 | 39.9 | FAIL | loop_lag_max_ms (2354 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 1 | 32.1 | PASS | - | - |
| base3 | 4 | 39.2 | WARN | - | loop_lag_p99_ms |
| base3 | 16 | 37.4 | FAIL | loop_lag_max_ms (2089 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=4, firstFailing=16, first violated loop_lag_max_ms
- base2: stoppedBy=breaking_point, largestPassing=4, firstFailing=16, first violated loop_lag_max_ms
- base3: stoppedBy=breaking_point, largestPassing=4, firstFailing=16, first violated loop_lag_max_ms

### R3

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1 | 32.3 | PASS | - | - |
| base1 | 4 | 40 | WARN | - | loop_lag_p99_ms |
| base1 | 16 | 39.4 | FAIL | loop_lag_max_ms (3056 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 10 | 40.3 | FAIL | loop_lag_max_ms (1592 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 7 | 37.5 | FAIL | loop_lag_max_ms (1082 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 5 | 39.9 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 7 | 37.5 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 7 | 39.9 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base2 | 1 | 32.8 | PASS | - | - |
| base2 | 4 | 54.6 | FAIL | loop_lag_max_ms (1166 / 1000) | loop_lag_p99_ms |
| base2 | 2 | 38.7 | WARN | - | loop_lag_p99_ms |
| base2 | 3 | 37.6 | WARN | - | loop_lag_p99_ms |
| base2 | 4 | 37.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 4 | 38 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 1 | 32.3 | PASS | - | - |
| base3 | 4 | 37.4 | WARN | - | loop_lag_p99_ms |
| base3 | 16 | 39.3 | FAIL | loop_lag_max_ms (2119 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 10 | 39.9 | FAIL | loop_lag_max_ms (1466 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 7 | 39.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 8 | 39.9 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 10 | 37.7 | FAIL | loop_lag_max_ms (1377 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 10 | 37.4 | FAIL | loop_lag_max_ms (1491 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=5, firstFailing=7, band 5-7, first violated loop_lag_max_ms
- base2: stoppedBy=breaking_point, largestPassing=3, firstFailing=4, band 3-4, first violated loop_lag_max_ms
- base3: stoppedBy=breaking_point, largestPassing=8, firstFailing=10, first violated loop_lag_max_ms

### R4

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1 | 40.2 | WARN | - | loop_lag_p99_ms, slow_request_p99_ms, error_rate_pct |
| base1 | 2 | 39.6 | WARN | - | loop_lag_p99_ms, slow_request_p99_ms, error_rate_pct |
| base1 | 4 | 40.4 | WARN | - | loop_lag_p99_ms |
| base1 | 8 | 37.8 | FAIL | loop_lag_max_ms (1031 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base1 | 6 | 37.5 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 7 | 37.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base1 | 8 | 52.6 | WARN | - | loop_lag_p99_ms |
| base1 | 8 | 37.6 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 1 | 39.3 | WARN | - | loop_lag_p99_ms, slow_request_p99_ms, error_rate_pct |
| base2 | 2 | 39.1 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 4 | 39.6 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 8 | 37.7 | FAIL | loop_lag_max_ms (1188 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 6 | 40.2 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 7 | 39.8 | WARN | - | loop_lag_p99_ms |
| base2 | 8 | 39.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base2 | 8 | 37.6 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 1 | 37.4 | WARN | - | loop_lag_p99_ms, slow_request_p99_ms, error_rate_pct |
| base3 | 2 | 37.6 | WARN | - | loop_lag_p99_ms, slow_request_p99_ms, error_rate_pct |
| base3 | 4 | 39.8 | WARN | - | loop_lag_p99_ms, git_queue_wait_p99_ms |
| base3 | 8 | 39.9 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min, git_queue_wait_p99_ms |
| base3 | 16 | 37.6 | FAIL | loop_lag_max_ms (1799 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 12 | 39.7 | WARN | - | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 14 | 37.5 | FAIL | loop_lag_max_ms (1418 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 13 | 39.4 | FAIL | loop_lag_max_ms (1515 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 13 | 39.6 | FAIL | loop_lag_max_ms (1466 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |
| base3 | 13 | 37.6 | FAIL | loop_lag_max_ms (1050 / 1000) | loop_lag_p99_ms, loop_lag_lines_per_min |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=7, firstFailing=8, band 7-8, first violated loop_lag_max_ms
- base2: stoppedBy=breaking_point, largestPassing=7, firstFailing=8, band 7-8, first violated loop_lag_max_ms
- base3: stoppedBy=breaking_point, largestPassing=12, firstFailing=13, first violated loop_lag_max_ms

### R5

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 4 | 46.3 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_request_p99_ms |
| base1 | 8 | 44.5 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base1 | 16 | 39.3 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base1 | 32 | 53.3 | FAIL | lease_wait_timeouts (8 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |
| base1 | 24 | 46.7 | FAIL | lease_wait_timeouts (2 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |
| base1 | 20 | 45.7 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base1 | 22 | 49 | FAIL | lease_wait_timeouts (8 / 0) | loop_lag_p99_ms, lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |
| base1 | 22 | 43.9 | FAIL | lease_wait_timeouts (1 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base1 | 22 | 43.8 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 4 | 46.7 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_request_p99_ms |
| base2 | 8 | 46.4 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 16 | 48.2 | FAIL | lease_wait_timeouts (1 / 0) | loop_lag_p99_ms, lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 12 | 53.8 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 14 | 38.7 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 15 | 41.5 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 16 | 40 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 16 | 45.6 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 4 | 65.3 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_request_p99_ms |
| base3 | 8 | 46.6 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 16 | 42.4 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 32 | 52 | FAIL | lease_wait_timeouts (9 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |
| base3 | 24 | 43.7 | FAIL | lease_wait_timeouts (1 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 20 | 41.6 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 22 | 42.4 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 24 | 46.5 | FAIL | lease_wait_timeouts (2 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |
| base3 | 24 | 43.9 | FAIL | lease_wait_timeouts (2 / 0) | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms, error_rate_pct |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=20, firstFailing=22, band 20-22, first violated lease_wait_timeouts
- base2: stoppedBy=breaking_point, largestPassing=15, firstFailing=16, band 15-16, first violated lease_wait_timeouts
- base3: stoppedBy=breaking_point, largestPassing=22, firstFailing=24, first violated lease_wait_timeouts

### R7

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1000 | 27.2 | PASS | - | - |
| base1 | 2000 | 34.4 | PASS | - | - |
| base1 | 5000 | 74.5 | PASS | - | - |
| base1 | 10000 | 204.6 | PASS | - | - |
| base2 | 1000 | 44.4 | PASS | - | - |
| base2 | 2000 | 35.7 | PASS | - | - |
| base2 | 5000 | 75 | PASS | - | - |
| base2 | 10000 | 201.2 | PASS | - | - |
| base3 | 1000 | 27 | PASS | - | - |
| base3 | 2000 | 33.8 | PASS | - | - |
| base3 | 5000 | 71.6 | PASS | - | - |
| base3 | 10000 | 200.1 | PASS | - | - |

Search result per run:

- base1: stoppedBy=ladder_end, largestPassing=10000, firstFailing=-
- base2: stoppedBy=ladder_end, largestPassing=10000, firstFailing=-
- base3: stoppedBy=ladder_end, largestPassing=10000, firstFailing=-

### R10

| run | N | elapsed s | verdict | first FAIL budget (value / limit) | WARN rows |
| --- | --- | --- | --- | --- | --- |
| base1 | 1000 | 42.9 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base1 | 20000 | 193.8 | FAIL | lease_wait_timeouts (4 / 0) | lease_wait_max_ms, lease_held_max_ms, slow_transaction_p99_ms, slow_request_p99_ms, error_rate_pct |
| base2 | 1000 | 42 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base2 | 20000 | 190.1 | FAIL | lease_wait_timeouts (4 / 0) | lease_wait_max_ms, lease_held_max_ms, slow_transaction_p99_ms, slow_request_p99_ms, error_rate_pct |
| base3 | 1000 | 42.4 | WARN | - | lease_wait_max_ms, slow_transaction_p99_ms, slow_transaction_per_min, slow_request_p99_ms |
| base3 | 20000 | 203.8 | FAIL | lease_wait_timeouts (4 / 0) | lease_wait_max_ms, lease_held_max_ms, slow_transaction_p99_ms, slow_request_p99_ms, error_rate_pct |

Search result per run:

- base1: stoppedBy=breaking_point, largestPassing=1000, firstFailing=20000, first violated lease_wait_timeouts
- base2: stoppedBy=breaking_point, largestPassing=1000, firstFailing=20000, first violated lease_wait_timeouts
- base3: stoppedBy=breaking_point, largestPassing=1000, firstFailing=20000, first violated lease_wait_timeouts
