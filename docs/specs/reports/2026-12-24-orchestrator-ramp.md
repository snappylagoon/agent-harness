# Orchestrator ramp: sub-agents per orchestrator, round by round

Status: final measurement done (round 0 baseline by step g0; rounds 1 to 8 and three final ramps appended). The target is NOT met overall: capacity is met (B0 = 3 to median B >= 12, runs >= 12, 6, >= 12) and the loop lag p99 at N = 3 is met (336 ms against 540 ms), but the wall at N = 3 is not (median 7057 ms against 5171 ms, 0.75 of the baseline 9401 ms, target 0.55). See the Result section.

Plan: user request of 2026-12-23, "stress test an orchestrator with many sub agents; increase by one until it crashes, read the logs, find the root cause, patch, repeat, until performance is up 80 percent". How to run: [docs/STRESS.md](../../STRESS.md), section "Orchestrator ramp". Raw data: [data/2026-12-24-orchestrator-ramp](data/2026-12-24-orchestrator-ramp/).

## Result

This is the final measurement of phase G (step g8, three full ramps from N = 1 on the code of round 8, seed 1, `--step-duration 20`, mock model, below-normal priority, isolated temp data dir, run lock, one run at a time, `--to 12`). Raw data: `data/2026-12-24-orchestrator-ramp/final-1-report.md`, `final-2-report.md`, `final-3-report.md`, the host log of the failing step `final-2-R13-N7.host.jsonl`, and three repeats of N = 7 (`final-n7-1-report.md` to `final-n7-3-report.md`).

**The target is NOT met overall.** The capacity part and the loop lag part are met. The wall time part is not met.

### Capacity: B0 = 3 to B

| Run | Largest passing N (B) | First failing N | Note |
|---|---|---|---|
| final-1 | >= 12 (ramp stopped at 12) | - | all 12 steps PASS |
| final-2 | 6 | 7 | `loop_lag_max_ms` 1421 ms (limit 1000) |
| final-3 | >= 12 (ramp stopped at 12) | - | all 12 steps PASS |
| **Median** | **12** (a lower bound: two ramps did not fail) | | baseline B0 = 3 |

The three capacities are B >= 12, B = 6 and B >= 12; the median is B >= 12, four times B0 (target: at least ceil(1.8 x 3) = 6). The worst run is B = 6, which still meets the target of 6. The ramp was not taken above N = 12.

The failure of final-2 at N = 7: the host log (`final-2-R13-N7.host.jsonl`) has 33 lines: 28 `loop_lag` lines from 14:04:37 to 14:05:00 (the worst drift 1421 ms, `inFlight` 0 and no `ops` except one request of 98 ms) and 5 `slow_transaction` lines, and no `lease_wait`, `git_queue`, `sql_busy` or stall line. All 7 children ended `succeeded`. It is the same picture as in round 7: the main thread is busy with synchronous work and the single worst drift crossed the limit of 1000 ms. Three repeats of N = 7 passed (wall 13125, 12284, 12240 ms; lag p99 642, 541, 629 ms), and N = 7 passed in final-1 and final-3, so N = 7 failed once in 6 steps. This one was a load spike or a rare long stretch; its cause is not proven. The open N = 2 failure of g6-after2 did not come back: N = 2 passed in all three final ramps (0 of 3, and 0 of 29 since round 6).

### Speed at N = B0 = 3

| Number | Baseline (round 0, median of 3) | final-1 | final-2 | final-3 | After (median of the 3 final runs) | Target | Met |
|---|---|---|---|---|---|---|---|
| Orchestrator wall time ms | 9401 | 7234 | 6803 | 7057 | **7057** (0.75 of the baseline) | <= 5171 (0.55) | **No** |
| Loop lag p99 ms | 981 | 324 | 336 | 366 | **336** (0.34 of the baseline) | <= 540 (0.55) | **Yes** |

### The target

| Part | Target | Result | Met |
|---|---|---|---|
| Capacity B | >= 6 | median >= 12 (runs: >= 12, 6, >= 12) | Yes |
| Wall time at N = 3 | <= 5171 ms | 7057 ms (single steps 6803 to 7234 ms) | No |
| Loop lag p99 at N = 3 | <= 540 ms | 336 ms (single steps 324 to 366 ms) | Yes |
| Overall (all three) | | | **No** |

The wall time at N = 3 is 25 percent lower than the baseline (about 1.33 times faster); the target was about 1.8 times faster. The loop lag p99 at N = 3 is about 2.9 times lower. Capacity is at least four times the baseline.

### Which round gave which gain

The speed numbers are N = 3 medians (wall ms / lag p99 ms) of the round sections. The baseline is 9401 / 981. A gain is called "proven" only when it is outside the spread of the runs or backed by a profile.

| Round | Change | Measured effect | Proven |
|---|---|---|---|
| 0 | Baseline, no fix | B0 = 3, 9401 / 981 | - |
| 1 | The Turns loop no longer claims a delegate launch turn (`turn_not_pending` of the first asking child); the `answerer` persona answers sub-agent asks with `approvals.answer` | Fixes a hard failure of the first asking child at N = 4 and a 98 s answerer stall; B stays 3; 8105 / 839 | The failure fix: yes (failing test before, passing after). The speed gain: no (noise) |
| 2 | The children of one batch yield to the event loop between whole units of work | One 1.0 to 1.4 s stretch is split; B median 4 (one run 6); 12826 / 824 under 92 to 94 percent machine load | No (not comparable under that load) |
| 3 | The children start 40 ms apart (`staggerChildStart`) | B 4 to 5; 9747 / 641 | No (inside the noise) |
| 4 | Cache of the directory scan for the children of one batch (3 s), the build in three stretches | B 5 to >= 8; wall 8.9 to 15.2 s, lag 0.43 to 0.89 s | No (spread larger than the change) |
| 5 | Pure per-child work (folder skills, system info) done once per scan | B >= 8; 8554 / 417 | No (one run each side) |
| 6 | The agent context is appended with one parse of the new message, not six passes over all messages | 8429 / 399 to about 6.7 s / about 0.4 s (6288 and 7046 ms; B >= 8 in two of three ramps, one ramp failed at N = 2, not explained) | Yes in part: a CPU profile put 10.3 percent of the samples inside that parse; the largest measured wall gain of the phase |
| 7 | `aiMessageWithId` and `aiMessageWithCaller` parse only the new field | 7168 / 430 to 6604 / 370 (about 8 percent), B >= 8 | No (inside the spread of 5957 to 7521 ms) |
| 8 | Cache of the parsed value of the stored message columns on read | 7351 / 424 to 6767 / 366 (about 8 percent), B >= 8 | No (inside the spread of 6270 to 7258 ms) |
| Final | No change | 7057 / 336, B median >= 12 | - |

Reading of the table: the capacity gain (B0 = 3 to B >= 12) comes from the correctness fix of round 1 and from the removal of the long single stretches of main thread work in rounds 2 to 6, which lowered the loop lag at N = 3 and N = 4 below the limit that broke the baseline. The wall time fell from 9401 to about 7000 ms over the whole phase; round 6 is the only round whose wall time gain is supported by evidence beyond the spread of the runs. The effects of rounds 2 to 5, 7 and 8 on the wall time are small, and no run can separate them from the machine load.

### Open causes (why the wall time target is not met)

1. The main thread is saturated while the children run: MikroORM and libSQL statements (about 30 percent of the samples in the round 6 profile), the first parse of each row, and per-step units of the engine. No profile exists after round 6, so the ranking of what is left is unknown.
2. The turn snapshots run about 8 git calls for each checkpoint, two checkpoints for each turn (about 1 s at N = 3 in round 6); process spawn blocks the main thread. Best next candidate.
3. The number of SQL statements per child turn was never counted.
4. The single failure at N = 7 of final-2 (loop lag max 1421 ms with no lease, git or SQL line) and the earlier one at N = 2 of g6-after2 are not explained.
5. The sidecar does not exit after its stdin closes (`STALE: the sidecar ... did not exit after its stdin closed` after every step; the harness kills it); this blocks `bun --cpu-prof` profiles without a local patch.

### Noise caveat

The host and the driver share one machine with other agents of the swarm and the person's app. The loop lag has a floor of 200 to 500 ms even at N = 1, and the same code gives wall times that differ by 10 to 15 percent between runs (final N = 3: 6803 to 7234 ms; N = 1: 4122 to 4714 ms). These runs were taken one after the other in about 30 minutes, with no other stress run; the load of other processes was not controlled. A speed gain below about 15 percent can not be shown with three runs; the wall time target would need a gain of about 27 percent on top of the final state.

## Definition

This is our reading of the request. It is stated here so that a later round can not move the goal.

- **Scenario.** R13 `r13_orch`. One orchestrator session (catalog agent `orchestrator`, delegates `[builder]`) starts N sub-agents at once with N calls of `agent_builder`. Each sub-agent runs a mock script: a thinking block, 3 to 6 tool calls (`file_read`, `bash`), a final answer. One child in four first asks a question (`ask_user_question`); the `answerer` persona answers it. The orchestrator waits for all children (`jobs.list` until none runs). Isolated temp data folder, own port, the mock model (profile `stress-mock-wide`, no network), below-normal priority, the run lock, one run at a time. Never the person's app or data.
- **Ramp.** N = 1, 2, 3 ... step +1, a linear ladder. Each step is one run (observation window 20 s; the step lasts longer when the orchestrator needs it, it is never cut off). The ramp stops at the first failing step. That step is the breaking point. The capacity B is the largest passing N.
- **Pass rule.** A step passes when: the host did not crash and stopped cleanly; no turn failed; no stale turn; all N children ended `succeeded`; and the budgets of `scripts/stress/budgets.json` hold. Three budgets are `warn` in the generic ramp and are **promoted to failing** in this ramp: `loop_lag_p99_ms` (limit 1300), `lease_wait_max_ms` (19000, it stands for the lease wait p99) and `git_queue_queued_max` (50). `loop_lag_max_ms` (1000) is `fail` already. The heap slope is a soak row and is not measured.
- **Performance P (two numbers).** (1) Capacity B. (2) Speed at fixed load: the orchestrator wall time (from the send of the lead turn to the end of the last child) and the loop lag p99, both at N = B0.
- **Target.** Capacity >= ceil(1.8 x B0) **and** at N = B0 the median orchestrator wall time <= 0.55 x baseline and the loop lag p99 <= 0.55 x baseline (about 1.8 times faster). The capacity target alone suffices only if the wall time and the lag at B0 do not get worse than the baseline. Provider limits are mocked, so no ceiling that is not ours is expected.
- **Loop per failure.** Read `host.log` (loop_stall, lease_wait with holders, git_queue, sql_busy), the stress report and the sidecar log. Name the root cause with evidence. Write a failing scoped test, patch, rerun the ramp from B-1, append a section here. Stop at the target or after 8 rounds.

## Machine, code and method

- Machine: Intel Core Ultra 7 165H, 22 logical cores, 31 GB RAM, Windows 11 (10.0.26300), Bun 1.4.5. Host and driver share the machine. **Other agents of the same swarm used the machine during the runs**, so the loop lag has a floor of 200 to 500 ms even at N = 1. The three runs below show it (N = 1 loop lag p99 is 407 to 499 ms).
- Code: branch `step/g0-orch-run`, commit `30f02b245` (that is `feature/orch-ramp` tip `e4aae8f23` plus the g0 harness `7143f82da` plus the g0 harness fixes in `30f02b245`). Seed 1, profile `stress-mock-wide`, 20 s per step, `--to 32`.
- Pre-fix honesty note: the integration state is the baseline. No run was done on the older x10 commit (the pre-fix baseline commit); this report compares later rounds with the integration state only.
- Commands (one after the other, each in the background with its own log and a 5400 s timeout):

```
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base1 --report-dir <temp>/og/base1
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base2 --report-dir <temp>/og/base2
bun run stress:orch --from 1 --to 32 --seed 1 --step-duration 20 --name orch-base3 --report-dir <temp>/og/base3
```

- Logs: `<temp>/og/orch-base1.log`, `orch-base2.log`, `orch-base3.log` (temp folder of the machine; not committed). The summaries, the reports and the host log evidence of each step are in `data/2026-12-24-orchestrator-ramp/`.

### Harness fixes needed before the first real run

The first smoke runs showed that the harness of the first g0 subtask did not start any sub-agent. Three small fixes were made (commit `30f02b245`), each with a scoped test, before the baseline was measured:

| Symptom | Root cause | Fix |
|---|---|---|
| 0 of 0 children, no job | The session was a plain chat. Only a chat bound to an agent with a `delegates` list is offered `agent_builder` (docs/AGENTS.md); the lead got `unknown_tool` | The host reads an isolated agents folder (`AGENT_HARNESS_AGENTS_DIR`) with the agents `orchestrator` (delegates `[builder]`) and `builder`; the orch persona creates its session with `agent: orchestrator` (`scripts/stress/Agents.ts`, `Spawn.ts`) |
| The lead answered with lorem text | In a bound chat the control line is not the first line (note blocks come before it); the mock found no `@stress` line | `controlTail` in `packages/plugin-providers/src/Stress.ts` takes the text from the first line that starts with `@stress` (test table in `tests/plugins/StressProvider.test.ts`) |
| `unexpected_errors` 2 at N = 1 | The `answerer` sends first a wrong-kind answer (R6 check); on a question the host takes it as a refusal and fails the turn | Option `answerChecks` (default on); it is off for an `answerer` beside an `orch` lead (`tests/scripts/StressPersona.test.ts`) |

## All runs, per step

Wall = orchestrator wall time. Loop lag is in ms over the `loop_lag` lines of the step (a line is written only when the lag is above the host threshold, so p50 is the median of the logged lags, not of all ticks). RSS is the RSS of the launcher process the driver samples (about 8.7 MB, not the host work); it is not a useful signal in this ramp.

| Run | N | Result | First violated | Wall ms | Children done | Loop lag p50 | Loop lag p99 | Loop lag max | Lease wait max | Git queue max |
|---|---|---|---|---|---|---|---|---|---|---|
| base1 | 1 | PASS | - | 6028 | 1/1 | 386 | 499 | 499 | - | 0 |
| base1 | 2 | PASS | - | 6794 | 2/2 | 266 | 691 | 691 | - | - |
| base1 | 3 | PASS | - | 9401 | 3/3 | 281 | 981 | 981 | - | 1 |
| base1 | 4 | FAIL | loop_lag_max_ms (1261 > 1000) | 9783 | 3/4 | 257 | 1261 | 1261 | - | - |
| base2 | 1 | PASS | - | 5831 | 1/1 | 397 | 484 | 484 | - | 0 |
| base2 | 2 | PASS | - | 7908 | 2/2 | 251 | 780 | 780 | - | 0 |
| base2 | 3 | PASS | - | 8730 | 3/3 | 307 | 900 | 900 | - | 0 |
| base2 | 4 | FAIL | loop_lag_max_ms (1388 > 1000) | 9752 | 3/4 | 273 | 1388 | 1388 | - | - |
| base3 | 1 | PASS | - | 5371 | 1/1 | 268 | 407 | 407 | - | 1 |
| base3 | 2 | PASS | - | 7453 | 2/2 | 276 | 651 | 651 | - | - |
| base3 | 3 | FAIL | loop_lag_max_ms (1182 > 1000) | 10525 | 3/3 | 366 | 1182 | 1182 | 1083 | - |

"-" is no line of that kind in the step.

## Round 0: baseline

### Capacity

| Run | Largest passing N | First failing N | First violated row |
|---|---|---|---|
| base1 | 3 | 4 | loop_lag_max_ms |
| base2 | 3 | 4 | loop_lag_max_ms |
| base3 | 2 | 3 | loop_lag_max_ms |

**B0 = 3** (median of 3, 3 and 2). The ramp never went above N = 4, so `--to 32` was enough and no rerun with a higher `--to` was needed.

### What breaks at B0 + 1 = 4 (runs 1 and 2)

Two rows fail at N = 4. Both are real host behaviour, not a persona problem. The cause of the first one is probably the same in the three runs; the second one is deterministic.

1. **`loop_lag_max_ms`: one stall of 1.2 to 1.4 s at the start of the step.** Each failing step has exactly one large `loop_lag` line, about 3 s after the step start, which is when the lead turn starts its N children. The other lag lines are 200 to 520 ms.

   ```
   base1 N=4  {"t":"2026-12-24T10:03:35.557Z","level":"warn","kind":"loop_lag","pid":30496,"driftMs":1261,"inFlight":0,"ops":[]}
   base2 N=4  {"t":"2026-12-24T10:06:20.755Z","level":"warn","kind":"loop_lag","pid":45740,"driftMs":1388,"inFlight":0,"ops":[]}
   base3 N=3  {"t":"2026-12-24T10:08:21.049Z","level":"warn","kind":"loop_lag","pid":19364,"driftMs":957,"inFlight":0,"ops":[]}
   ```

   `inFlight` is 0 and `ops` is empty in each of them: the stall is not inside a counted request, so the log alone does not name the code that blocks the loop (no `loop_stall` line with `syncRunning` was written). Run 3 shows the same burst one step earlier (N = 3, 1182 ms at the report, a 957 ms line at 10:08:21). Round 1 must first name the code of the burst (child session creation, turn claim, bus commit); the evidence below points at the event log and at the snapshot git lane.
2. **`orch_children_unfinished` (1 of 4 children did not succeed) in runs 1 and 2.** The 4th child (call index 3) is the first asking child (`askShare` 0.25). With N = 6 the same probe (not part of the three runs) showed the same: only call 3 of 6 failed, the other five succeeded. The job record of the failed child, probe at N = 4:

   ```
   tool agent_builder, call call_0_3, state failed, started 10:13:02.939, finished 10:13:03.084 (145 ms)
   error: "turn e01f8eb7-... is not waiting: it was claimed, or it has ended"   (SessionConflict turn_not_pending, SessionTurns.executeTurn)
   ```

   So an asking sub-agent fails at start, before the `answerer` could answer. It is a host defect, or an unsupported case of a background delegate that asks (the claim of its first turn fails). It does not depend on the load. It means that every run ends at N = 4 whatever the loop lag does. It must be fixed in a round before the loop lag can be measured above N = 4.

Other evidence at the passing N = 3 (the host log of the step):

```
base1 N=3 {"kind":"git_queue","lane":"snapshot","waitMs":2063,"queued":0}  and  {"waitMs":1211,"queued":1}
base2 N=3 {"kind":"git_queue","lane":"snapshot","waitMs":2014,"queued":0}
base3 N=3 {"kind":"lease_wait","label":"bus (event log)","outcome":"granted","waitedMs":1078,"holder":"bus (event log)","holderHeldMs":1081}
          (4 lines, 1078 to 1083 ms, all granted, holder the bus event log)
base3 N=3 {"kind":"slow_transaction","label":"bus (event log)","ms":387,"statements":3}
```

So at N = 3 the host already waits 2 s on the snapshot lane of the git queue and, in run 3, 1.08 s on the bus event log lease. No `crash`, no `sql_busy`, no `loop_stall` and no timeout appeared. The sidecar did not exit after its stdin closed in every step (`STALE: the sidecar (pid ...) did not exit after its stdin closed`, 11 times in the 3 runs); the harness killed that pid, and `orch_host_not_stopped` passed. This is the same shutdown delay as in the ramps of the host scale reports; it is not a step failure.

The noise is large: the third run failed one step earlier (N = 3, 1182 ms) than the other two, with the same code. A lag of 1000 ms is hit by one stall, so B0 has an uncertainty of one step.

### Speed at N = B0 = 3 (median of the three runs; run 3 failed this step but its numbers are valid)

| Number | base1 | base2 | base3 | Median = baseline |
|---|---|---|---|---|
| Orchestrator wall time ms | 9401 | 8730 | 10525 | **9401** |
| Loop lag p50 ms | 281 | 307 | 366 | 307 |
| Loop lag p99 ms | 981 | 900 | 1182 | **981** |
| Loop lag max ms | 981 | 900 | 1182 | 981 |
| Lease wait p99 ms | - | - | 1083 | - (one run only) |
| Git queue max queued | 1 | 0 | - | 0 |
| Host RSS max MB (launcher) | 8.7 | 8.7 | 8.7 | 8.7 |

The three values of each speed number are close (wall 8.7 to 10.5 s, lag p99 0.9 to 1.2 s), so the speed baseline is usable, with about 10 to 20 percent noise.

### TARGET (written before any fix)

| Part | Baseline (B0 = 3) | Target |
|---|---|---|
| Capacity B | 3 | **>= ceil(1.8 x 3) = 6** |
| Orchestrator wall time at N = 3 (median of 3 runs) | 9401 ms | **<= 0.55 x 9401 = 5171 ms** |
| Loop lag p99 at N = 3 (median of 3 runs) | 981 ms | **<= 0.55 x 981 = 540 ms** |

Reading: the target is met when B >= 6. If B >= 6 but the wall time or the lag p99 at N = 3 is worse than the baseline, the target is not met. The lag floor of this shared machine is 200 to 500 ms; a round must compare its runs with the same state of the machine and say so.

### Open causes after round 0

1. A burst stall of 1.0 to 1.4 s when the lead starts its children (not named yet).
2. An asking sub-agent fails at start with `turn_not_pending` (deterministic from N = 4).
3. Git snapshot lane waits of about 2 s and a bus event log lease wait of about 1.1 s at N = 3.

## Rounds 1 to 8

Later steps append one section per round, with: N that broke, the symptom, the log evidence, the root cause, the patch commit and the new B (and the speed numbers at N = 3).

### Round 1, part 1: asking child fix

- Symptom: at N = 4 (and N = 6) the child of call index 3, the first asking child, failed after about 145 ms with `turn_not_pending` (`SessionTurns.executeTurn`, the claim returned false). Reproduced with `bun run stress:orch --from 4 --to 4 --seed 1 --step-duration 20`.
- Evidence: a temporary trace (removed) in `executeTurn` and `claimNext` wrote, for the failed turn: `claimNext` took the turn id 64 ms before `executeTurn` failed, and the turn was then `running` and held by the host worker. The turn request was the `orch_child` index 3 launch turn (metadata `delegated_by_call`).
- Root cause: the Turns loop of the host (`Host.ts`, loop `turns`, every second, `executeNextTurn` then `claimNext`) takes any pending turn. `SessionDelegateRunner.run` (`SessionSubAgents.ts`) commits the child turn as pending, then waits (event loop lag, other starts) before it calls `executeTurn`. When the loop tick fell in that gap, the loop claimed and ran the turn, and the runner failed its claim. Which child is hit depends on timing; in the three round 0 runs and in the probe it was call 3.
- Fix: `claimNext` takes an option `skipMetadataKeys`; `executeNextTurn` skips a pending turn that has the key `delegated_by_call` (constant `DELEGATED_BY_CALL`, `records/Turn.ts`). The runner that made the child turn runs it itself. Other turns are unchanged.
- Test: `tests/sessions/ServicesCTurns.test.ts`, "executeNextTurn leaves a delegate launch turn to its launcher" (2 cases). It failed before the patch (the launch turn was claimed) and passes after.
- Patch commit: see the git log of branch step/g1-g1-ask-fix (message "Turns loop: do not claim a delegate launch turn").
- Not hit by this scenario (no fix here): the project and workspace lease across a git await (b10) and `sessions.delete` latency: the orch scenario creates no projects or workspaces and deletes no sessions.
- Known limit: a launch turn left pending by a crashed host is no longer picked up by the Turns loop.
- Ramp numbers: see part 2.

### Round 1, part 2: the ramp after the ask fix (subtask g1-ramp)

Code: `step/g1` (the ask fix `9fc362a2b`) plus the harness fix below. Commands (same seed, from N = 2, one run at a time, mock model, below-normal priority, isolated temp data dir):

```
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g1-a --report-dir <temp>/og/g1-a
bun run stress:orch --from 2 --to 32 --seed 1 --step-duration 20 --name g1-b --report-dir <temp>/og/g1-b
```

Raw data: `data/2026-12-24-orchestrator-ramp/g1-a`, `g1-b` (summary, report, host log of the failing step) and `g1-profile-N4.txt`.

#### Finding 1: the `answerer` persona did not answer the asks of sub-agents (harness defect, fixed)

- Symptom (run g1-a, N = 4): the step ended `FAIL loop_lag_max_ms` with orchestrator wall 98322 ms, children 4/4 done, and `STALE: turn ... of session ... did not end in 60000 ms` for a turn of the answerer session. The host log shows the 4th child (call 3) asked a question at 10:36:18.7 and its job ended only at 10:37:50.9, 92 s later. The `session_approval_asks` row of that child ask has state `expired` (`expires_at` = `answered_at` = 90 s after it was raised), `answered_by` null: nobody answered it. The persona wrote `turns.answer` n = 2 with no error. An extra probe (`g1-d4`, `g1-d5`) logged the two answers: both went to `turns.answer` for the turn of the child session (`ask:call_0_0`), which only queues an answer request for a turn that holds the call itself. A sub-agent ask is escalated to the root session and has a stored ask record; the app answers it with `approvals.answer` and falls back to `turns.answer` on `ask_not_found` (`apps/agent-harness-app/src/features/approvals/Approvals.ts`). Also the answerer stopped polling after its first answer, so its own question (raised later) stayed open and its turn went stale.
- Root cause: the persona answered with the wrong method and stopped polling too early. It was hidden before the ask fix because the asking child failed at start.
- Fix (`scripts/stress/Persona.ts`, `Stress.ts`): `answerOne` calls `approvals.answer` first and `turns.answer` on `ask_not_found` (as the app does); beside an `orch` lead (no answer checks) the answerer keeps polling after an answer (`ORCH_ANSWERER_POLLS` = 400 polls, about a minute) so it answers the asks of sub-agents as they come. Other scenarios are unchanged.
- Tests (`tests/scripts/StressPersona.test.ts`, 77 pass, 0 fail): "beside an orch lead the answerer polls on after an answer" and "the answerer of an orch run polls for a minute, not 2 s". Before the change the file did not load (`ORCH_ANSWERER_POLLS` missing) and the first test would see `Following`.
- Commit: "Stress answerer: answer the asks of sub-agents with approvals.answer and keep polling beside an orch lead".

#### Ramp numbers

| Run | Code | Largest passing N (B) | First failing N | First violated row | Wall at N = 4 | Lag p99 at N = 4 |
|---|---|---|---|---|---|---|
| g1-a | ask fix, old answerer | 3 | 4 | loop_lag_max_ms | 98322 ms (answerer stall) | 1099 ms |
| g1-b | ask fix + answerer fix | 3 | 4 | loop_lag_max_ms | 11150 ms, children 4/4 | 1165 ms |

**B is still 3.** The failure of N = 4 changed: round 0 ended at N = 4 with `orch_children_unfinished` plus the lag row; now all 4 children succeed and only `loop_lag_max_ms` (1099 and 1165 ms, limit 1000) fails. The target B >= 6 is not met.

#### Speed at N = 3

| Number | Round 0 (median of 3) | g1-a | g1-b | Round 1 (median of g1-a, g1-b) | Target |
|---|---|---|---|---|---|
| Orchestrator wall time ms | 9401 | 8048 | 8161 | 8105 | <= 5171 |
| Loop lag p99 ms | 981 | 854 | 824 | 839 | <= 540 |
| Loop lag max ms | 981 | 854 | 824 | 839 | - |
| Lease wait p99 ms | - | - | - | - (no lease_wait line) | - |
| Git queue max queued | 0 | - | - | - (no git_queue line at N = 3) | - |

Wall time is 14 percent lower and lag p99 is 14 percent lower than the round 0 median; this is inside the noise of a shared machine (round 0 spread was 10 to 20 percent), so it is not a proven gain. The two Round 0 side waits at N = 3 (snapshot git lane 2 s, bus event log lease 1.1 s) did not appear in either run (no `git_queue` and no `lease_wait` line at N = 3): they are not proven causes. **The target is not met** (wall 8105 > 5171, lag p99 839 > 540, B = 3 < 6).

#### Finding 2: the loop lag burst of N = 4 is one stretch of 1.0 to 1.3 s of busy main-thread JavaScript (cause named, no patch yet)

- Symptom: one `loop_lag` line of 1099, 1165 and 1194 ms (g1-a, g1-b, probe) about 3 s after the step start, `inFlight` 0, `ops` [], no `syncRunning`, no `syncRecent` (no counted sync call is running), no `loop_stall` (below its 2 s threshold).
  ```
  g1-a N=4  {"t":"2026-12-24T10:32:57.217Z","kind":"loop_lag","driftMs":1099,"inFlight":0,"ops":[]}
  g1-b N=4  {"t":"2026-12-24T10:43:59.833Z","kind":"loop_lag","driftMs":1165,"inFlight":0,"ops":[]}
  probe N=4 {"t":"2026-12-24T10:48:19.027Z","kind":"loop_lag","driftMs":1309,"inFlight":0,"ops":[]}
  ```
- Evidence: a CPU profile of the host at N = 4 (summary in `data/2026-12-24-orchestrator-ramp/g1-profile-N4.txt`). In the 1.5 s window of the stall the profile has no idle time: 999 ms of JS and 467 ms of native frames. By library: MikroORM core and sql 606 ms, libsql sync calls 164 ms, our packages about 220 ms, directory scans (`scanProjectContext`, `externalSkillRoots`) about 120 ms. No function has more than 80 ms self time. So the loop is not blocked by one call: it is kept busy by the work of the lead starting N sub-agents (child session creation, turn start, units of work with MikroORM change sets and synchronous libsql statements) run back to back with no turn of the event loop in between, because the storage driver is synchronous and each `await` of it resolves as a microtask.
- Two patch trials, both reverted (they did not give a result, so no patch is committed):
  1. A `setImmediate` yield before the `begin` query in `wrapBegin` (`packages/storage/src/orm/mikro/Begin.ts`): N = 3 failed with `orch_children_unfinished` (1 of 3 children, 2 `turn_failed` lines). A yield between the lease and the `begin` lets another statement use the same connection; this is not safe.
  2. A `setImmediate` yield at the start of `Host.runEnv` before the unit is taken (no connection or lease held): safe (N = 3 passed, wall 8428 ms, children 3/3) but N = 4 still failed `loop_lag_max_ms` (1063 ms, wall 12335 ms). The burst is therefore not a chain of host-level units that start together.
- Root cause (status): named as CPU-bound synchronous ORM and SQL work in one stretch of the main thread when the lead starts N children; the exact stretch (which sub-agent step has no yield inside) is not yet found. Round 2 should add timing marks inside `SessionDelegateRunner.run` (`SessionSubAgents.ts`, between `startTurn`, `unit.commit` and `executeTurn`) and in the lead tool batch, or move the context scans (`scanProjectContext`, `externalSkillRoots`) off the hot path, then re-profile.

#### Items of the task that this scenario does not hit

`b10` (project and workspace lease across a git await) and the `sessions.delete` latency do not occur here: the orch scenario creates no project or workspace and deletes no session. No fix was made for them.

#### Open causes after round 1

1. The N = 4 loop lag burst (1.0 to 1.3 s of busy synchronous ORM and SQL JavaScript while the lead starts its children). Not patched.
2. B is 3; the speed target is not met.
3. Snapshot git lane (about 2 s) and bus event log lease (about 1.1 s) waits seen in round 0 did not reproduce at N = 3 in round 1; keep them on the watch list.
4. The sidecar does not exit after its stdin closed (`STALE: the sidecar ... did not exit`, in every step; the harness kills the pid; unchanged from round 0).

#### Diagnosis aid added

`AGENT_HARNESS_STRESS_CPU_PROF_DIR=<dir>` makes `scripts/stress/Spawn.ts` start the host with `bun --cpu-prof --cpu-prof-dir <dir>`. Bun writes the profile only when the host process exits itself; the harness kills a host that does not exit after its stdin closes, so no profile appears unless the host exits (the probe here used a local, not committed, exit timer in `Sidecar.ts`).

#### Noise

Other agents share the CPU: the lag floor at N = 1 to 2 is 200 to 500 ms, and p50 lag was 300 to 350 ms in every step. Compare only runs with the same code and seed, and read a difference below about 20 percent as noise.

### Round 2

Code: branch `step/g2-g2-round2` (from `step/g2`, which is the integration tip `a73fbc3f0`). Same seed, same commands as before, from N = 2, mock model, below-normal priority, isolated temp data dir, run lock. Raw data: `data/2026-12-24-orchestrator-ramp/g2-*` (summary json of each run, `g2-after-report.md`, `g2-before2-report.md`, and the host log of the failing step of g2-after N = 7 and of g2-before2 N = 3).

#### Finding: the start of the children is one unbroken chain of microtasks

- Symptom: at N = 4 (and from N = 3 under load) one `loop_lag` line of 1.0 to 1.4 s, about 3 s into the step, `inFlight` 0, `ops` [] (round 1, finding 2). Round 2 first runs (machine at 92 to 94 percent CPU from other agents): g2-before N = 2 FAIL `loop_lag_max_ms` (wall 16881 ms, p99 1247 ms); g2-before2 N = 2 PASS, N = 3 FAIL `loop_lag_max_ms` (wall 20017 ms, p99 2590 ms).
- Evidence: temporary timing marks (removed) in `SessionDelegateRunner.runInTree` plus a 50 ms timer that wrote a line when it ran more than 250 ms late. At N = 4 the lead tool batch calls `run` four times in one turn of the loop. The marks of the 4 children (`run-start` to `before-exec`) fall inside one gap of the timer: first gap 9358.9 to 10451.4 ms = 1093 ms, with the marks of all four children (each about 450 to 500 ms of createSession, startTurn, commit) in between and no timer line between them. The four children are interleaved only by microtasks (the libsql driver is synchronous), so no timer, lease or turn loop of the host can run until the last one reaches `executeTurn`. This agrees with the round 1 profile (many short ORM and SQL steps with no idle time).
- Why the round 1 trials did not help: a yield in `wrapBegin` sat between the lease and the begin (unsafe), and a yield at `Host.runEnv` start comes before the lead tool batch, not inside it, so the N children still started together.
- Two probes: a `setImmediate` yield at the start of `run` and before `executeTurn` did not split the gap (two gaps of 1007 and 1010 ms; the host timers do not run between immediates). A timer turn (`setTimeout(0)`) did: gaps of 626 and 761 ms and the step passed with p99 640 ms (N = 4, one run each; noise caveat below).
- Root cause: the N children of one tool batch start in one stretch of microtasks with no timer turn between them.
- Patch: `SessionDelegateRunner.run` (`packages/sessions/src/services/SessionSubAgents.ts`) awaits `yieldToLoop()` (one `setTimeout(0)` turn) at the start (before the tree slot is reserved and before any read) and after `unit.commit()` just before `executeTurn`. Both points are between whole units of work: no transaction is open and no lease is held (the trial in `wrapBegin` was not). Nothing else is changed. Commit: see the git log of branch step/g2-g2-round2 (message "Delegate start: let the event loop turn between whole units of work").
- Test: `tests/sessions/SubAgentYield.test.ts`, table of 2 points (a timer set at the point fires before the runner goes on). Both cases failed before the patch (received false) and pass after (7 pass with SubAgentUnits and SubAgentTreeCap, 0 fail).

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | First violated | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|---|
| g2-before | round 1 | under 2 (N = 2 failed) | 2 | loop_lag_max_ms | - | - |
| g2-before2 | round 1 | 2 | 3 | loop_lag_max_ms | 20017 | 2590 |
| round 1 (g1-a, g1-b, quieter machine) | round 1 | 3 | 4 | loop_lag_max_ms | 8105 (median) | 839 (median) |
| g2-after | round 2 | **6** | 7 | loop_lag_max_ms (1064 ms p99, N = 7) | 9053 | 564 |
| g2-after2 | round 2 | 2 | 3 | loop_lag_max_ms | 15443 | 1143 |
| g2-after3 | round 2 | 4 | 5 | loop_lag_max_ms | 12826 | 824 |

Median of the three after runs: B = 4, wall at N = 3 12826 ms, lag p99 at N = 3 824 ms. Median of the two before runs of this round: B = 2 (one run under 2), wall 20017 ms, lag p99 2590 ms (one run that reached N = 3). Lease wait and git queue: no `lease_wait` and no `git_queue` line in the host logs of the failing steps (g2-before2 N = 3, g2-after N = 7).

Noise caveat: the machine ran at 92 to 94 percent CPU from other agents of the swarm during every run of this round, much more than in rounds 0 and 1 (lag floor 200 to 500 ms there). The three after runs differ by a factor of 3 in B (6, 2, 4). A difference under about 20 percent is noise; the before and after runs of this round are not from the same machine state, so only the direction is shown: the same seed passed N = 6 once and never passed more than N = 3 before. The numbers of round 1 (quieter machine) are the fair baseline for the speed rows.

#### Target

Not met reliably. B reached 6 in one run of three (median 4, above the round 1 B = 3). Wall at N = 3 (median 12826 ms) and lag p99 at N = 3 (median 824 ms) do not meet the target (5171 ms, 540 ms); under this load they are worse than the round 1 numbers, and are not comparable with them. A quiet-machine rerun in the final stage is needed to judge the speed rows.

#### Open causes after round 2

1. The stretch is split, not removed: the lead tool batch before `run` (about 250 ms) and the child `executeTurn` start (context scans `scanProjectContext`, `externalSkillRoots`, about 120 ms, and ORM change sets) still run as long chains. Next: cache the context scans per project for delegate starts, and cut the per-child commits.
2. The ramp breaks at the next N by `loop_lag_max_ms` (1064 ms at N = 7): the work per child (about 100 ms of sync CPU) grows with N, so a lag of about 1 s returns at a higher N.
3. Sidecar does not exit after stdin closes (unchanged).
4. Load of the shared machine hides the speed rows; rerun when quiet.

### Round 3

Code: branch `step/g3-g3-round3` (from `step/g3`, integration tip `20abd730d` with the round 2 yield). Same seed and commands, from N = 2, mock model, below-normal priority, isolated temp data dir, run lock. Raw data: `data/2026-12-24-orchestrator-ramp/g3-*` (summary json and report of each run, the host log of the failing step of g3-before N = 5 and g3-after N = 6, and the marks of `g3-agentfor-marks-N5.jsonl`).

Load of the machine: 88 percent CPU before the first run, 98 to 100 percent while the runs went, 83 percent after. Other agents of the swarm used it, as in round 2. The speed rows are therefore not comparable with rounds 0 and 1.

#### Target check on the code of round 2 (g3-before)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 7425 | 489 |
| 3 | PASS | 9923 | 731 |
| 4 | PASS | 11571 | 555 |
| 5 | FAIL loop_lag_max_ms (1291 ms) | 19989 | 1291 |

B = 4. At N = 3: wall 9923 ms (target 5171), lag p99 731 ms (target 540). **Target not met**, so one fix round was done. One before run only (the second would have cost 5 minutes; round 2 had already shown a spread of 2 to 6).

#### Finding: the child agents are built back to back, and they all finish together

- Symptom: the failing step has no single big stall. The host log of N = 5 (`g3-before-R13-N5.host.jsonl`) has lag lines of 250 to 650 ms all through the step, plus 998, 1291 and 933 ms lines when the children start. `inFlight` 0, `ops` [], no `lease_wait`, no `git_queue`, no `sql_busy`, no `loop_stall`. `turn.execute` transactions of 210 to 400 ms (12 to 18 statements) are the other slow rows.
- Evidence: temporary timing marks (removed again) in `agentFor` of `registryAgentSource` (`Host.ts`, the build of the agent of a turn) at N = 5 (`g3-agentfor-marks-N5.jsonl`). The four first children start their build within 65 ms of each other (the round 2 yield before `executeTurn` is a `setTimeout(0)`; N timers set together fire together). The directory scan `scanProjectContext` is cheap (10 to 25 ms per child, so the cache of scans named in round 2 would save about 100 ms at N = 4; one value of 525 ms was a pause of the whole process under the 100 percent load, not scan work). The rest of the build (notes, skills, `registryAgent`) then ends for the four children within 3 ms of each other, 300 ms after the scans: that is one stretch of about 4 x 75 ms of synchronous work. At N = 8 it is 600 ms, so the lag grows with N.
- Root cause: the round 2 yield separates the lead from the children, but not the children from each other. N timers of 0 ms fire in one timer phase, so the child builds run back to back as one stretch of N x 75 ms.
- Patch: `SessionDelegateRunner.run` (`packages/sessions/src/services/SessionSubAgents.ts`) replaces the yield before `executeTurn` with `staggerChildStart()`: each child takes the next free start slot, `CHILD_START_GAP_MS` (40 ms) after the slot of the previous child (a module level slot, so the children of one batch are spaced). The yield at the start of `run` stays. Both points are between whole units of work: no transaction and no lease is held (the delegate slot is held, as before the patch). The cost is 40 ms of start delay per child: 160 ms for N = 5.
- Test: `tests/sessions/SubAgentYield.test.ts`, table of 3 cases on the pure slot function `takeChildStartSlot` (4 children ready together get slots 0, 40, 80, 120; children a little apart; a child after the queue drained). A first version that measured the gaps of the real `executeTurn` calls failed before the patch (gap 0 ms for 4 children) but was flaky under the 100 percent machine load (a late timer shortens a gap), so it was replaced by the deterministic table. The slot function is new with the patch, so the table could not run before it. Run with `SubAgentUnits` and `SubAgentTreeCap`: 10 pass, 0 fail.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | First violated | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|---|
| g3-before | round 2 | 4 | 5 | loop_lag_max_ms (1291 ms) | 9923 | 731 |
| g3-after | round 3 | **5** | 6 | loop_lag_max_ms (p99 1108 ms) | 8301 | 440 |
| g3-after2 | round 3 | 4 | 5 | loop_lag_max_ms (p99 1074 ms) | 11192 | 843 |

Median of the two after runs: B = 4.5 (5 and 4), wall at N = 3 9747 ms, lag p99 at N = 3 641 ms. Before: B = 4, 9923 ms, 731 ms. Per step at N = 5: before FAIL (p99 1291), after PASS (970) and FAIL (1074): the gain is inside the noise (spread of the after runs: 4 to 5, wall at N = 3 8301 to 11192 ms). The first after run did meet the lag part of the target at N = 3 (440 ms) but not the wall time.

#### Target

**Not met.** B 4 to 5 (target 6), wall at N = 3 about 9.7 s (target 5.2 s), lag p99 about 0.64 s (target 0.54 s). The machine ran at 98 to 100 percent CPU, so the numbers are not a clean measure; the direction is small and positive at best (B 4 to 5 against 4; the p99 at N = 3 median 641 against 731 ms), not proven.

#### Open causes after round 3

1. The builds of the child agents are still about 75 ms of synchronous work each, with no turn of the loop inside (notes, skills, `registryAgent`, ORM change sets); the stagger spaces them, it does not make them smaller. Next: find what in that build is repeatable per delegate agent (the scan and the notes of a child with the same roots) and cache it, or yield between its steps where no `reading` unit is open (needs a check of each await in `agentFor`).
2. `turn.execute` transactions of 210 to 400 ms with 12 to 18 statements are one stretch each and cannot be split (a transaction is open).
3. The ramp still breaks by `loop_lag_max_ms` at N = 5 or 6; the lag at that N is about 1 s.
4. The sidecar does not exit after stdin closes (unchanged).
5. Machine load (98 to 100 percent) hides the speed rows; a quiet-machine rerun in the final stage is needed.

### Round 4

Code: branch `step/g4-g4-round4` (from `step/g4`, integration tip `b54be1d08` with the round 3 stagger). Same seed and commands, from N = 2 up to N = 8, mock model, below-normal priority, isolated temp data dir, run lock. Raw data: `data/2026-12-24-orchestrator-ramp/g4-*` (summary json and report of each run, the host log of the failing step of g4-after N = 6 and g4-after2 N = 8).

Load of the machine: other agents of the swarm used it during all runs (the run waited for the run lock of another run at each step start; the 5 minute ladders ran in different load, see the spread below). The speed rows are not comparable with rounds 0 and 1. The first start of the before run was killed (by pid) because the same worktree was being edited; it was restarted from the clean worktree `og-g4` (code of `step/g4`).

#### Target check on the code of round 3 (g4-before)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 7327 | 443 |
| 3 | PASS | 9128 | 625 |
| 4 | PASS | 12397 | 618 |
| 5 | PASS | 12510 | 677 |
| 6 | PASS | 14294 | 811 |
| 7 | PASS | 15009 | 916 |
| 8 | PASS | 17355 | 974 |

The ladder ended at N = 8 (`--to 8`) with no failing step: B >= 8 on this run, so the capacity part of the target (B >= 6) was met by this one run, in a quieter minute than in round 3 (round 3: B 4 to 5). At N = 3: wall 9128 ms (target 5171), lag p99 625 ms (target 540). The speed part is **not met**, so one fix round was done.

#### Finding: every child agent build repeats the same directory scan, and it is one stretch of work

- Symptom (open cause 1 of round 3): about 75 ms of synchronous work per child in `agentFor` (`registryAgentSource`, `Host.ts`), with no turn of the loop inside; the stagger of round 3 spaces the builds but does not make them smaller.
- Evidence: the round 3 marks (`g3-agentfor-marks-N5.jsonl`): `scanProjectContext` takes 10 to 25 ms per child, the same roots for all children of one lead; notes, skills and `registryAgent` follow with no await that yields. No new timing marks were added in this round (light mode); the code read of `agentFor` confirms that the scan is a function of the roots only, and that no `reading` unit or transaction is open between the scan and `registryAgent`.
- Root cause: the N children of one delegate batch have the same roots (the project repos, or the chat folders) and each one walks the directories again (context files, skill folders), and the whole build runs in one stretch.
- Patch: (a) `createScanCache` and `scanProjectContextCached` in `packages/host/src/ProjectContext.ts`: a cache of whole scans keyed by the roots (label and path, in order), valid for `SCAN_CACHE_TTL_MS` (3000 ms), at most 32 entries; `agentFor` uses it, so a changed `AGENTS.md` or skill file shows after at most 3 s. Other callers (`projects.get`, the summary of a project) keep the uncached `scanProjectContext`. (b) `yieldBetweenBuildSteps()` (a `setImmediate`) in `agentFor` after the scan and before `registryAgent`: the build is three stretches, not one; no transaction, lease or `reading` unit is open at either point. The instructions text, the notes, the skills and the agent are the same as before. A scan keeps the redaction of the first caller within the TTL (the redactor changes only when a secret is added; a secret added within 3 s shows after the TTL).
- Test: `tests/host/ScanCache.test.ts`, table of 5 cases on `createScanCache` with an injected clock and scan counter (five children of one batch: 1 scan; other roots: 2; same path with another label: 2; a read just inside the TTL: 1; a read at the TTL: 2). Deterministic, no timers. It could not run before the patch because the cache is new with it. 5 pass, 0 fail. `tests/host/ProjectContext.test.ts` (the integration test of the context text): the test of the unit scan passes; the host integration test fails at the line `<name>orca-cli</name>` **with and without** the patch (same line, run on the clean `step/g4` worktree): a failure that exists before this work (the skills block of the prompt is rendered as `available_skills:` text, not `<name>` tags); the AGENTS.md and CLAUDE.md markers of that test pass with the patch.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | First violated | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|---|
| g4-before | round 3 | >= 8 (no failing step up to N = 8) | - | - | 9128 | 625 |
| g4-after | round 4 | 5 | 6 | loop_lag_max_ms (1555 ms) | 8926 | 434 |
| g4-after2 | round 4 | 7 | 8 | loop_lag_max_ms (1106 ms) | 15228 | 888 |

The three runs ran in different machine load: the spread of the same code is larger than any change from this patch (wall at N = 3: 8926 to 15228 ms; lag p99 at N = 3: 434 to 888 ms; the after runs have B 5 and 7 against B >= 8 before). The first after run met the lag part at N = 3 (434 ms <= 540) and had the lowest wall time at N = 3 of the four runs (8926 ms) but not the wall target; the second after run had the machine busy from the first step (N = 2 wall 15197 ms, twice the value of the other runs). No gain is proven; no regression is proven either.

#### Target

**Not met.** Capacity B was at or above 6 in all three runs but one (g4-after: 5; g4-before >= 8; g4-after2: 7). The speed part at N = 3 is not met: wall 8.9 to 15.2 s (target 5.2 s), lag p99 0.43 to 0.89 s (target 0.54 s). The patch does remove repeated work (the scan runs once per 3 s for the children of one batch) and splits the build into three stretches, but the load of the machine hides its effect, so the numbers do not prove it. A quiet-machine rerun in the final stage is needed to measure it.

#### Open causes after round 4

1. The rest of the child build (notes, skills, `registryAgent`, ORM change sets) is still synchronous work between the two new yields; its size per child was not re-measured with marks in this round.
2. `turn.execute` transactions of 210 to 400 ms with 12 to 18 statements are one stretch each (a transaction is open).
3. The ramp still breaks by `loop_lag_max_ms` at N = 6 to 8 under load; the lag at that N is 1.1 to 1.5 s.
4. The sidecar does not exit after stdin closes (`STALE: the sidecar did not exit after its stdin closed` is printed at each step; the harness kills it; unchanged).
5. Machine load hides the speed rows; the target check needs a quiet machine.

### Round 5

Code: branch `step/g5-g5-round5` (from `step/g5`, integration tip `952a8664b` with rounds 3 and 4). Same seed and commands, from N = 2 up to N = 8, mock model, below-normal priority, isolated temp data dir, run lock. Raw data: `data/2026-12-24-orchestrator-ramp/g5-*` (report of each run; the before run has only N = 2 and N = 3, see below).

Load of the machine: shared with other agents of the swarm and the user's app; load was high during the before run (loop lag p99 4582 ms at N = 3, the highest of all rounds) and lower during the after run. The speed rows are not comparable between the two runs. Light mode: one run of each.

#### Target check on the code of round 4 (g5-before)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 8394 | 554 |
| 3 | FAIL (loop_lag_max_ms) | 12282 | 4582 |

B = 2 on this run, caused by a machine stall (p99 4.6 s at N = 3, a 90 s step), not by the code: the target is **not met** on this run. One fix round was done.

#### Finding: the rest of the child build repeats pure work per child

- Symptom (open cause 1 of round 4): between the two yields of round 4 and `registryAgent`, each child still runs synchronous work in one stretch.
- Evidence (code read, no timing marks in light mode): in `agentFor` (`packages/host/src/Host.ts`) every child (a) runs `AiSkillSchema.parse` for each scanned skill, from a scan that is now shared by the whole batch (round 4 cache), so the result is identical for all N children; (b) calls `readSystemInfo()` (`os.version()`, `Intl.DateTimeFormat().resolvedOptions()`), a value that does not change within a batch; (c) runs from the last yield of round 4 (before `automationCatalogueTools`) through the plugin tools and `registryAgent` with only awaits that may complete without a turn of the loop. `createGitReader()` is not synchronous work (it spawns git asynchronously), so it was left unchanged. The size of each part was not measured.
- Root cause: pure work that depends only on the shared scan (or on nothing) is repeated per child, and `registryAgent` starts in the same stretch as the skill validation.
- Patch: in `packages/host/src/ProjectContext.ts`, `memoByScan` (a value computed once per scan object, in a `WeakMap`, so it lives as long as the cached scan) and `createTtlValue` (one read per `SCAN_CACHE_TTL_MS`). In `Host.ts`, `folderSkillsOfScan` (the validated folder skills, per scan) and `systemInfoCached` replace the per-child work; `yieldBetweenBuildSteps()` is added before the skills are built and `registryAgent` runs (no transaction, lease or `reading` unit is open there). The note text, the skills and the agent are the same as before; the system info can be up to 3 s old.
- Test: `tests/host/BuildMemo.test.ts`, two tables (5 cases) with a counter and an injected clock, no timers (children of one scan compute once; two scans twice; one batch reads the system once; a read just inside the TTL reuses; a read at the TTL reads again). The helpers are new with the patch, so the test cannot run before it. `bun test tests/host/BuildMemo.test.ts tests/host/ScanCache.test.ts`: 10 pass, 0 fail.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | First violated | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|---|
| g5-before | round 4 | 2 | 3 | loop_lag_max_ms (p99 4582 ms) | 12282 | 4582 |
| g5-after | round 5 | >= 8 (no failing step up to N = 8) | - | - | 8554 | 417 |

After run per step: N = 2 7355 ms / p99 423; N = 3 8554 / 417; N = 4 10843 / 535; N = 5 12324 / 544; N = 6 12763 / 593; N = 7 14931 / 643; N = 8 16824 / 722.

The two runs ran in very different machine load, so the gain is not proven: the before run was hit by a machine stall. The after run is in the range of the best earlier runs (g4-before: wall 9128 / p99 625 at N = 3; g4-after: 8926 / 434).

#### Target

**Partly met on the after run, not proven.** B >= 8 (target 6) and lag p99 at N = 3 417 ms (target 540) are met; wall at N = 3 8554 ms is not (target 5171 ms). The before run did not meet any part (B = 2, under a machine stall). A single run each cannot separate the patch from the load; a quiet-machine rerun with three runs per side is needed in the final stage.

#### Open causes after round 5

1. The wall time at N = 3 stays at about 8.5 s even in a quieter minute (target 5.2 s): the turn time is bound by the `turn.execute` transactions and the mock model steps, not by the child build alone.
2. `turn.execute` transactions of 210 to 400 ms with 12 to 18 statements are one stretch each (a transaction is open); one `slow_transaction` of 4246 ms was seen in the before run under the machine stall.
3. The size of each part of the child build (notes, plugin tools, `registryAgent`) is still not measured with marks.
4. The sidecar does not exit after stdin closes (`STALE: the sidecar did not exit after its stdin closed`; the harness kills it; unchanged).
5. Machine load hides the speed rows; a quiet-machine rerun is needed.

### Round 6

Code: branch `step/g6-g6-round6` (from `step/g6`, integration tip `71fbbe741` with rounds 1 to 5). Same seed and commands, from N = 2 up to N = 8, mock model, below-normal priority, isolated temp data dir, run lock. Raw data: `data/2026-12-24-orchestrator-ramp/g6-*` (the report of each ramp, and `g6-profile-N3.txt`, the profile summary and the timeline of one N = 3 step). Light mode: scoped tests only; one before ramp, three after ramps.

Load of the machine: moderate and not constant (other agents of the swarm and the user's app run on it). Pre-patch N = 3 walls seen in this round, all on the code of round 5: 8429 (g6-before), 7964, 8981, 8738 and 7166 ms (four single N = 3 steps taken for the diagnosis, one of them with the profiler). So the pre-patch range is 7.2 to 9.0 s; the load adds noise of about 10 to 15 percent.

#### Target check on the code of round 5 (g6-before)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 7688 | 487 |
| 3 | PASS | 8429 | 399 |
| 4 | PASS | 11281 | 470 |
| 5 | PASS | 12295 | 514 |
| 6 | PASS | 13300 | 525 |
| 7 | PASS | 14486 | 618 |
| 8 | PASS | 16855 | 760 |

B >= 8 (no failing step up to N = 8) and lag p99 at N = 3 of 399 ms are within the target; the wall at N = 3 is 8429 ms against 5171 ms: the target is **not met** on the code of round 5. One fix round was done.

#### Finding: the host appends each message to the agent context with six passes over all messages

- Symptom: at N = 3 a child turn of 6 or 7 steps takes 3.9 to 4.9 s (`session_turns.duration_ms` 4400, 3881 and 4854 ms, `waited_ms` 32 to 41), about 630 ms per step, while the step itself needs little: the mock model is about 90 ms per tool step (latency 40, first token 20, three pieces of 15 ms), the bash tool takes 0.1 to 0.2 s (`[exit 0 in 0.2 s]`) and `file_read` is refused at once. The lead turn ends at 3.2 s and the three children run from 2.3 s to 6.1, 6.7 and 6.9 s (events table). The wall at N = 3 is therefore the time of the children, and about 3 s of each child turn is host work.
- Evidence (candidates checked and ruled out first): (a) the `turn.execute` transactions (12 statements, 213 to 220 ms) only appear after the children ended (at 8.7, 10.0 and 11.2 s, the continuation turns of the lead), so they are not on the path of the wall; (b) a run without the turn snapshots (local, not committed change of the `snapshotsDir` option, two N = 3 runs): wall 7351 and 7490 ms against 7964 to 8981 ms with them, so the git snapshot lane costs about 1 s at most; (c) no fixed sleep or poll interval is on the child path (the grep of timers in `packages/host`, `packages/sessions`, `packages/agent` finds only the 40 ms start gap and the 75 ms delta flush). Then a CPU profile of the host (`bun --cpu-prof`, the host exit forced by a local, not committed, change of `Serve.ts`, see the data file `g6-profile-N3.txt`): in the window of the children (2.8 to 11.5 s) the main thread has no idle time (942 samples, about 100 to 140 for each second); self time by library: our code 145, zod 128, MikroORM core and sql 196, libsql native 75, process spawn 38. 97 of the 942 samples (10.3 percent) are inside a parse of the agent context (`records/Context.ts`, the schema `superRefine` and `checkBase`, which parses the whole transcript with `ModelInputSchema` again), called from `aiAgentContextAppended` and `aiAgentContextWithTurn`; `appendMessages` is 100 samples inclusive.
- Root cause: `aiAgentContextAppended` parsed the new message and then the whole turn (the messages in the schema and again in `checkBase`) and the whole transcript (twice again), and the nested turn once more: about six passes over all messages for each appended message, so the cost of one turn grows with the square of its length. `aiAgentContextWithTurn` (every step changes the spend) did the same for a change that touches no message. Three children run on one main thread, so this work of all children adds up to the wall time.
- Patch (`packages/agent/src/records/Context.ts`, one file; the file is outside the files this step owns and the edit is minimal): `aiAgentContextAppended` parses only the new message, checks the conversation rules (`aiConversationIssue`, the same rules `checkBase` ran) once on the transcript and once on the turn, and shares the old frozen messages; when a rule is broken it takes the old full parse, which throws with the same issue text. `aiAgentContextWithTurn` parses only the changed field when the change is one of the turn's own fields (`turnId`, `caller`, `spend`, `startedAt`, `recall`; one shared `TURN_OWN_SHAPE` is used by the schema and by this path); any other change takes the old full parse. The context a caller receives is equal to the one the full parse gives (the test compares them).
- Test: `tests/agent/ContextFastPath.test.ts`, one table of two appends and two single cases (5 tests; the spy on `ModelInputSchema.safeParse` counts the full parses). Before the patch: 3 fail (the full parse ran 3 times for the spend change), 2 pass (the two refusals); after the patch: 5 pass. With `tests/agent/Records.test.ts` (the existing tests of the same functions): 107 pass, 0 fail.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | First violated | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|---|
| g6-before | round 5 | >= 8 (no failing step up to N = 8) | - | - | 8429 | 399 |
| g6-after | round 6 | >= 8 | - | - | 6288 | 337 |
| g6-after2 | round 6 | none | 2 | orch_children_unfinished (1 of 2 children, one `turn_failed` line) | - | - |
| g6-after3 | round 6 | >= 8 | - | - | 7046 | 474 |

Per step (wall ms / lag p99 ms): before N = 2 7688 / 487, 3 8429 / 399, 4 11281 / 470, 5 12295 / 514, 6 13300 / 525, 7 14486 / 618, 8 16855 / 760. After N = 2 5489 / 338, 3 6288 / 337, 4 8547 / 448, 5 9126 / 498, 6 9270 / 550, 7 10382 / 414, 8 12410 / 526. After3 N = 2 5181 / 273, 3 7046 / 474, 4 9342 / 556, 5 9862 / 566, 6 11468 / 534, 7 12605 / 461, 8 13635 / 515. Four more single N = 2 steps after the patch (after the failed run): 5232, 7070, 6647 and 6552 ms, all PASS (children 2/2).

Reading: on the same seed the wall is lower at every N in both complete after runs (N = 3: 6288 and 7046 against 8429, and against the pre-patch range 7.2 to 9.0 s of the diagnosis steps); that is 16 to 25 percent against g6-before and a smaller gain against the best pre-patch step. The machine load changed between the runs (the after3 ramp was slower than the after ramp at every N with the same code), so the size of the gain is not proven. **One of the three after ramps failed at N = 2** (`orch_children_unfinished`, 1 of 2 children, one `turn_failed` line in the host log digest); the host log of that step was not kept, and it did not come back in 4 repeated N = 2 steps and in the after3 ramp (0 of 11 further steps failed). It is not known whether the patch caused it: the paths it changes are deterministic and covered by the test, but the failure was not reproduced, so it stays an open item and must be rechecked in the final stage (repeat N = 2 and 3 ten times, keep `host.log` of a failing step).

#### Target

**Partly met.** Capacity B >= 6 is met (B >= 8 in two of three after ramps, one ramp failed at N = 2, see above) and lag p99 at N = 3 is met (337 and 474 ms against 540 ms). The wall at N = 3 is not met: 6288 and 7046 ms against 5171 ms (the target needs 0.55 of the baseline 9401 ms). A quiet-machine three-run comparison on both sides is for the final stage.

#### Open causes after round 6

1. The main thread is saturated while the children run (no idle time in the profile), so the wall is the sum of the work of all children: MikroORM and libsql statements (about 30 percent of the samples in the window: `find` of `EntityManager`, `QueryBuilder`, libsql `js_run`), zod parsing of messages that are not part of the agent context (`core/src/Messages.ts` content parsing, about 13 percent of self time before the patch), and per-step units of the engine. The next candidates are the number of statements for each step (the extra `select changes()` after every plain write in `wrapWriteCount`) and parsing messages again when they are read back.
2. The failure at N = 2 of g6-after2 (1 of 2 children unfinished, one `turn_failed`) is not explained: the host log was lost. See above.
3. Process spawn blocks the main thread (38 samples of native `spawn` in the window; `GitAsync.start`, about 25 to 50 ms for each git call on this Windows machine) and the turn snapshots run about 8 git calls for each checkpoint, two checkpoints for each turn; the run without snapshots was about 1 s faster at N = 3.
4. The sidecar does not exit after stdin closes (`STALE: the sidecar did not exit after its stdin closed`; the harness kills it; unchanged). This also blocks `bun --cpu-prof` profiles without a local patch.
5. Machine load hides the speed rows; a quiet-machine rerun with three runs per side is needed.

### Round 7

Code: branch `step/g7-g7-round7` (from `step/g7`, integration tip `5746a9f9c` with rounds 1 to 6). Same seed and commands (`--seed 1 --step-duration 20`), mock model, below-normal priority, isolated temp data dir, run lock, one run at a time. Raw data: `data/2026-12-24-orchestrator-ramp/g7-*` (the report of each run). Light mode: scoped tests only.

Load of the machine: moderate and not constant (other agents of the swarm and the user's app run on it). The before runs and the after runs were taken one after the other in the same hour, so the load is similar but not equal; the noise is 10 to 15 percent.

#### Target check on the code of round 6 (g7-before, g7-before-n3-r2, g7-before-n3-r3)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 6463 | 430 |
| 3 (ramp) | PASS | 7168 | 430 |
| 3 (repeat 2) | PASS | 7052 | 352 |
| 3 (repeat 3) | PASS | 7493 | 653 |
| 4 | PASS | 8938 | 502 |

At N = 3 the median wall is **7168 ms** (target 5171 ms) and the median lag p99 is 430 ms (target 540 ms; the third repeat saw 653 ms). B >= 8 stays as in round 6. The wall target is **not met**; one fix round was done.

#### Finding: every model step parses each message it makes two or three more times

- Symptom: after round 6 the main thread is still saturated while the children run, and zod parsing of messages was the second largest block of self time in the round 6 profile (128 of 942 samples, `core/src/Messages.ts`).
- Evidence (candidates checked first): (a) the extra `select changes()` of `wrapWriteCount` is **not** run on the host path: the libSQL driver (`cacheQueries` in `packages/storage-mikro-libsql/src/Driver.ts`) answers every plain write with `numAffectedRows: changes`, and `wrapWriteCount` returns at once when that field is set, so the candidate costs nothing there and is dropped. (b) `aiMessageWithId` and `aiMessageWithCaller` (called for each message the model step and the user turn make: `agent/src/default/nodes/Generate.ts`, `engine/Transcript.ts`, `Turn.ts`, `Run.ts`, `core/src/Client.ts`) parsed the whole message again with `AiMessageSchema`, content parts included (a tool result can be large), to change one field that no rule of the message reads. (c) The git snapshot calls were not changed in this round: the round 6 measure (about 1 s at N = 3) stays open.
- Root cause: the two helpers rebuilt the message through the full schema, so each id or caller change cost one full content parse; a step makes the id and (for a call from a caller) the caller change on every message.
- Patch (`packages/core/src/Messages.ts`, one file): the two fields get their own schema constants (`MESSAGE_ID_SCHEMA`, `MESSAGE_CALLER_SCHEMA`), the same ones the message schema uses; `aiMessageWithId` and `aiMessageWithCaller` parse only the new value, share the content that was parsed already, and return a frozen message equal to the one the full parse gives. An empty id or a caller without an id is still refused.
- Test: `tests/core/MessageFastPath.test.ts` (5 tests: three changes with the spy on `AiMessageSchema.parse` counting full parses and a comparison with the full parse, and two refusals). Before the patch: 3 fail (2 full parses for each change), 2 pass (the refusals); after the patch: 5 pass. With `tests/core/Messages.test.ts` (the existing tests of the same functions) and `tests/agent/ContextFastPath.test.ts`: 37 pass and 5 pass, 0 fail.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|
| g7-before (3 runs) | round 6 | >= 4 (ramp N = 2 to 4) | - | 7168 (median of 7168, 7052, 7493) | 430 (median of 430, 352, 653) |
| g7-after (ramp N = 2 to 8) | round 7 | >= 8 | - | 6604 | 370 |
| g7-n3-1, g7-n3-2 | round 7 | - | - | 7521, 5957 | 456, 228 |

After, median of the three N = 3 steps: wall **6604 ms**, lag p99 370 ms. Per step of g7-after (wall ms / lag p99 ms): N = 2 6020 / 345, 3 6604 / 370, 4 8257 / 400, 5 8797 / 415, 6 9575 / 557, 7 10738 / 449, 8 12520 / 546. Before (g7-before): N = 2 6463 / 430, 3 7168 / 430, 4 8938 / 502. Same-seed steps are lower at every N that both runs have (N = 2 to 4: 7 to 8 percent), and the gain at N = 3 on the medians is 8 percent; the spread of the three after steps (5957 to 7521 ms) is larger than the gain, so the gain is small and not proven.

N = 2 repeats after the patch (g7-n2-1 to g7-n2-6): 4953, 5586, 4776, 6394, 5455 and 5726 ms, all PASS (children 2/2). Together with the N = 2 step of g7-after and the one of g7-before, 8 of 8 N = 2 steps passed. **The failure of g6-after2 did not come back** (0 of 8 here, 0 of 15 since round 6); no host log of a failing step exists, so its root cause is still unknown.

#### Target

**Partly met, as after round 6.** Capacity B >= 6 is met (B >= 8). Lag p99 at N = 3 is met (median 370 ms against 540 ms). The wall at N = 3 is **not met**: median 6604 ms (single steps 5957 to 7521 ms) against 5171 ms, that is 0.70 of the baseline 9401 ms where the target is 0.55.

#### Open causes after round 7

1. The main thread is saturated while the children run (round 6 profile): MikroORM and libSQL statements (about 30 percent of the samples), the other zod parsing (the read back of stored messages in `EntitiesRecords`, not changed here), and per-step units of the engine. Next candidate: parse a stored message once per read, or not at all for rows the host wrote itself.
2. The extra `select changes()` of `wrapWriteCount` is ruled out (see above); no other statement-count fix is named yet. The SQL statements per child turn were not counted in this round.
3. The turn snapshots run about 8 git calls for each checkpoint, two checkpoints for each turn (about 1 s at N = 3 in round 6); unchanged. Process spawn blocks the main thread (about 25 to 50 ms for each git call on this machine).
4. The failure at N = 2 of g6-after2 is not reproduced and not explained (0 of 15 steps since round 6).
5. The sidecar does not exit after stdin closes (`STALE: the sidecar ... did not exit after its stdin closed`; the harness kills it; unchanged); this blocks `bun --cpu-prof` profiles without a local patch.
6. Machine load hides the speed rows; a quiet-machine rerun with three runs per side is for the final stage.

### Round 8

Code: branch `step/g8-g8-round` (from `step/g8`, integration tip `2236e2061` with rounds 1 to 7). Same seed and commands (`--seed 1 --step-duration 20`), mock model, below-normal priority, isolated temp data dir, run lock, one run at a time. Raw data: `data/2026-12-24-orchestrator-ramp/g8-*` (the report of each run). Light mode: scoped tests only.

Load of the machine: moderate and not constant (other agents of the swarm and the user's app run on it); the noise is 10 to 15 percent. The after runs of the ramp ran while two scoped test files ran beside them (about 10 s at the start of g8-after), so g8-after N = 2 is slightly disturbed.

#### Target check on the code of round 7 (g8-before, g8-before-n3-r2, g8-before-n3-r3)

| N | Result | Wall ms | Lag p99 ms |
|---|---|---|---|
| 2 | PASS | 6685 | 442 |
| 3 (ramp) | PASS | 7609 | 433 |
| 3 (repeat 2) | PASS | 6884 | 323 |
| 3 (repeat 3) | PASS | 7351 | 424 |
| 4 | PASS | 9671 | 508 |

At N = 3 the median wall is **7351 ms** (target 5171 ms) and the median lag p99 is 424 ms (target 540 ms). The wall target is **not met**; one fix round was done.

#### Finding: a stored message is parsed again with zod on every read

- Symptom: open cause 1 of round 7. Every model step and every continuation reads the messages of the turn again, and each row read back went through `AiMessageSchema.parse` (the column type `validatedJson`, `packages/storage/src/orm/mikro/Types.ts`), content parts included.
- Evidence: by the code. `SessionMessageEntity.message` (`EntitiesRecords.ts`) and `AskEntity.content` (`EntitiesAsks.ts`) use `typedJson(AiMessageSchema, ...)`, and `ValidatedJson.convertToJSValue` parses on each read; the same stored text is read once per step for the whole turn. The profile of round 6 shows zod message parsing as the second largest self time block. **This round did not take a new profile and did not count the parse calls in a stress run** (light mode; the sidecar does not exit, so `--cpu-prof` stays blocked, open cause 5); the git snapshot calls (open cause 3) were not measured either, so the claim that the read parse is the biggest remaining cost is not proven.
- Root cause: the read path has no memory: equal stored text is decoded and fully validated again each time, although the host wrote it itself.
- Patch (`packages/storage/src/orm/mikro/Types.ts`, `Columns.ts`, `EntitiesRecords.ts`, `EntitiesAsks.ts`): `validatedJson` and `typedJson` get an option `cached`. A cached column keeps the parsed value of a stored text in a bounded map (16 million characters per column, oldest entry out first; a text over one eighth of that is not kept). A repeated read of the same text returns the same read-only parsed value, equal to the full parse. A text that fails the schema is never kept, so data from outside is still refused on every read; the write path and the schema are not changed. Only the two message columns use `cached`.
- Test: `tests/storage/MessageReadParse.test.ts` (4 tests: three reads of one row, cached and not cached in one table; equality with the full parse; an invalid text refused on each read). Before the patch: 1 fails (cached: 3 parses, expected 1), 3 pass; after the patch: 4 pass. With `tests/storage/Json.test.ts`, `tests/sessions/FileMessages.test.ts` and `tests/storage/LocalQueryPlans.test.ts`: 5 pass and 21 pass, 0 fail. `tsc --noEmit -p packages/storage`: no output.

#### Ramp numbers

| Run | Code | B (largest passing N) | First failing N | Wall at N = 3 ms | Lag p99 at N = 3 ms |
|---|---|---|---|---|---|
| g8-before (3 runs) | round 7 | >= 4 (ramp N = 2 to 4) | - | 7351 (median of 7609, 6884, 7351) | 424 (median of 433, 323, 424) |
| g8-after (ramp N = 2 to 8) | round 8 | >= 8 | - | 6270 | 329 |
| g8-n3-1, g8-n3-2 | round 8 | - | - | 6767, 7258 | 366, 484 |

After, median of the three N = 3 steps: wall **6767 ms**, lag p99 366 ms. Per step of g8-after (wall ms / lag p99 ms): N = 2 7532 / 483, 3 6270 / 329, 4 9456 / 475, 5 9100 / 489, 6 9925 / 639, 7 18840 / 977, 8 13670 / 624. Before (g8-before): N = 2 6685 / 442, 3 7609 / 433, 4 9671 / 508. The gain at N = 3 on the medians is 8 percent, inside the spread of the three after steps (6270 to 7258 ms): **not proven**. N = 7 of g8-after (18840 ms, lag p99 977 ms) is an outlier against N = 6 and N = 8 (the max lag stayed under the budget, the step passed); a one-off load spike on the machine is likely but no host log was kept to prove it. All steps PASS; the failure of g6-after2 did not come back (0 of 11 steps in this round, 0 of 26 since round 6).

#### Target

**Partly met, as after round 7.** Capacity B >= 6 is met (B >= 8). Lag p99 at N = 3 is met (median 366 ms against 540 ms). The wall at N = 3 is **not met**: median 6767 ms (single steps 6270 to 7258 ms) against 5171 ms, that is 0.72 of the baseline 9401 ms where the target is 0.55.

#### Open causes after round 8

1. The main thread is saturated while the children run: MikroORM and libSQL statements (about 30 percent of the samples in round 6), and per-step units of the engine. The read back parse is now cached, but the cost of the first parse of each row, and the write side, remain. No profile exists after rounds 7 and 8 to rank what is left.
2. The turn snapshots run about 8 git calls for each checkpoint, two checkpoints for each turn (about 1 s at N = 3 in round 6); unchanged. Process spawn blocks the main thread (about 25 to 50 ms for each git call). This is the best next candidate.
3. The SQL statements per child turn were not counted.
4. The failure at N = 2 of g6-after2 is not reproduced and not explained.
5. The sidecar does not exit after stdin closes (`STALE: the sidecar ... did not exit after its stdin closed`, seen again at the end of the g8 runs; the harness kills it); this blocks `bun --cpu-prof` profiles without a local patch.
6. Machine load hides the speed rows; a quiet-machine rerun with three runs per side is for the final stage.
