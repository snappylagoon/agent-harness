# Commands, machine and code of the baseline runs

Date: 2026-12-24 (plan date 2026-12-23). All runs were made one at a time (the run lock), in the background with a log file and a timeout, from the worktree of step x10 (branch `step/x10-run`). Every run used its own isolated data folder under the OS temp folder, an own port, the mock model profile `stress-mock-wide`, the host at below-normal priority, and seed 1. No run touched the desktop app or its data.

Machine: Intel Core Ultra 7 165H, 22 logical cores, 31 GB RAM, Windows 11 (10.0.26300), Bun 1.4.5. The driver (the personas) and the host ran on this one machine; the host ran at below-normal priority, the driver at normal priority.

## The three baseline ramps

```
timeout 3000 bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/x10-reports --name base1
timeout 3000 bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/x10-reports --name base2
timeout 3000 bun run stress:ramp --scenario R1,R2,R3,R4,R5,R7,R10 --step-duration 20 --wall-minutes 45 --seed 1 --report-dir <temp>/x10-reports --name base3
```

| run | code | duration | exit | steps run |
|---|---|---|---|---|
| base1 | `057f7593c` (no x10 changes) | 2120.6 s | 1 (budget FAIL, expected: breaking points found) | 44 |
| base2 | `bbd5ef8b8` (host RSS budget also reads the host memory lines; the report header says `b07749683` because HEAD moved during the run) | 2002.5 s | 1 | 41 |
| base3 | `b07749683` (adds the host log evidence lines per step) | 2184.6 s | 1 | 46 |

Exit 1 is the expected result: each ramp ends on a breaking point. No step ended `STALE` (`staleSteps` is empty in all three `report.json`). Every step prints `STALE: the sidecar (pid N) did not exit after its stdin closed`: the host does not stop by itself within the grace time after its stdin closes, the harness then kills only that pid tree, and `hostStopped` is true. The line is informational here; it adds about 10 s per step.

The step duration is 20 s of personas; a step takes 30 to 55 s with the host start and stop (R7 and R10 add the seeding and the 20000 file repo fixture: `git add` took 83 to 89 s).

Not run: R6 (not asked), R8 (not asked), R9 (not built, `available: false`), R11 (the soaks), R12 (needs Edge and `playwright-core`; not run). R1 stops at the first failing step (N=16) and bisects (N=12, 14, 13); it did not reach N=32, 64 or 128, because the host already breaks at 13 sessions.

## The soaks

```
timeout 3300 bun run stress:soak --hours 0.5 --seed 1 --report-dir <temp>/x10-reports --name soak1
timeout 3000 bun run stress --sessions 8 --personas spammer=1,fanout=1,answerer=1,reader=1,tabber=1,churner=1 --duration 1800 --seed 1
```

- `soak1` is R11 as built (8 typists and one of each other persona, N=16: `--of-breaking-point` accepts only 16). Code `b07749683`, 1854.8 s, exit 1. The first attempt with `--of-breaking-point 12` was refused by the harness (R11 has one step, 16) and ran nothing.
- `soak2` is the same persona table without `gitter` (plain `stress`, no budgets, no report file; `runs/soak2/result.json` is its result). Code `b07749683`, 1854.1 s, exit 1. It was run because in `soak1` the `gitter` persona wedged the whole host (see SUMMARY.md), which makes the heap slope of `soak1` meaningless.

## Where the raw data is

`runs/<name>/report.json` (budget verdicts and ops per step), `runs/<name>/report.md` (the auto report), `runs/<name>/progress.log` (the command output), `runs/<name>/steps/<scenario>-N<n>-<index>.json` (full result of one step: host log digest, error codes, personas), and for `base3` and `soak1` also `steps/*.host.jsonl` (the host log lines that explain a break). `base1` and `base2` have no `.host.jsonl` because the harness saved them only from `b07749683`. Absolute paths were rewritten to `user`.

`steps.csv` is one row per step run, `ladders.md` the full ladder tables, `evidence-base3.md` the grouped host log evidence, `calibration.json` the numbers behind each budget limit.
