# Commands, machine and code of the after runs

Date: 2026-12-24. This is the "after" data of the host scale plan (step x11), measured on code `2acf2d7d6` (feature/host-scale after the merge of step b9, the database worker thread), run from the worktree of step x11 (branch `step/x11-x11-run`). The baseline to compare with is [../2026-12-23-host-scale-baseline/](../2026-12-23-host-scale-baseline/) (commands in its `commands.md`). All runs were made one at a time (the run lock), in the background with a log file and a timeout, each with its own isolated data folder under the OS temp folder, an own port, the mock model profile `stress-mock-wide`, the host at below-normal priority, and seed 1. No run touched the desktop app or its data.

Machine: the same as the baseline: Intel Core Ultra 7 165H, 22 logical cores, 31 GB RAM, Windows 11 (10.0.26300), Bun 1.4.5. The driver (the personas) and the host ran on this one machine; the host ran at below-normal priority, the driver at normal priority. The desktop app of the owner was running on the same machine during the runs (a source of noise that the baseline had too).

## The three after ramps (same arguments as the baseline)

```
timeout 3000 bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/x11-reports --name after1
(the same with --name after2 and --name after3)
```

| run | code | duration | exit | steps run |
|---|---|---|---|---|
| after1 | `2acf2d7d6` | 2237 s | 1 (budget FAIL, expected: breaking points found) | 46 |
| after2 | `2acf2d7d6` | 2296 s | 1 | 48 |
| after3 | `2acf2d7d6` | 2230 s | 1 | 46 |

No step ended `STALE` (`staleSteps` is empty in the three `report.json`). As in the baseline, every step prints `STALE: the sidecar (pid N) did not exit after its stdin closed`: the host does not exit by itself after its stdin closes, the harness kills only that pid tree. The line is informational. The three long steps at the end of each run (about 190 to 205 s) are the R10 step with the 20000 file repo (`git add` of the fixture).

R1 stopped at the first break and bisected, as in the baseline: it did not reach N=32, 64 or 128.

## The soaks

```
timeout 3300 bun run stress:soak --hours 0.5 --seed 1 --report-dir <temp>/x11-reports --name soak1
timeout 3000 bun run stress --sessions 8 --personas spammer=1,fanout=1,answerer=1,reader=1,tabber=1,churner=1 --duration 1800 --seed 1
```

- `soak1` (R11, N=16: 8 typists and one of each other persona, with `gitter`): code `2acf2d7d6`, 1857 s, exit 1 (a FAIL row: `git_queue_timed_out` 17 and `unexpected_errors` 124). It ran to the end: no timeout, no stop by the operator. The host did not wedge for the whole run as in the baseline (no `lease_wait` timeout), but 17 turns went stale and only 63 turns completed. `result` data in `runs/soak1/`.
- `soak2` (the same persona table without `gitter`, plain `stress`, no budgets): code `2acf2d7d6`, 1844 s, exit 1 (unexpected errors, stale turns). Its result is `runs/soak2/result.json`.

## Extra scenarios (R6, R8, R12)

```
timeout 2400 bun run stress:ramp --scenario R6,R8,R12 --step-duration 20 --wall-minutes 35 --seed 1 --report-dir <temp>/x11-reports --name extra1
```

`extra1`: code `2acf2d7d6`, 242 s, exit 1 (breaking points found). These three were not run in the baseline, so there is no "before". Edge and `playwright-core` were available: R12 started the browser page (the UI probe ran: `ui.skipped` is false, 1 page, 871 frames, 0 failure screens, 0 long tasks over 200 ms, frame p99 370 ms against 100 ms: a WARN). The ramp stopped each scenario at its first break: R6 broke at A=25 (`loop_lag_max_ms`, largest passing A=10), R8 at T=50 (`loop_lag_max_ms`, no passing rung), R12 at K=1 (`loop_lag_max_ms`, no passing rung). R6 A=50, R8 T=200 and T=1000 and R12 K=4 and K=8 were therefore not tried. R9 is still not built.

## Differences from the baseline commands

None for the ramps and the soaks (same arguments, same seed, same machine). The soak `soak1` at `--of-breaking-point` was not needed. The extra run is new. The code is newer: the baseline code was `057f7593c` to `b07749683`.

## Where the raw data is

`runs/<name>/report.json`, `report.md`, `progress.log` (the command output) and `steps/<scenario>-N<n>-<index>.json` and `.host.jsonl` for `after1`, `after2`, `after3`, `soak1` and `extra1`; `runs/soak2/result.json` and `progress.log`. Absolute paths were rewritten to `user`. `steps.csv` is one row per step of the ramps (same columns as the baseline `steps.csv`; runs `after1` to `after3` and `extra1`). `compare.json` holds the before and after numbers: per scenario the largest passing N, the first failing N and the first budget to break; per rung the budget values of the three runs and their median; the soak summaries; the heap slope; the queue withdraw (queue delete) latency; the UI probe. The idle write transactions per minute were not measured (no idle scenario; the host log has no line for every write transaction): `compare.json` says so.
