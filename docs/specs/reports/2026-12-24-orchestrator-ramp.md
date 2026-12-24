# Orchestrator ramp: sub-agents per orchestrator, round by round

Status: in progress (round 0 baseline measured by step g0; later rounds append).

Plan: user request of 2026-12-23, "stress test an orchestrator with many sub agents; increase by one until it crashes, read the logs, find the root cause, patch, repeat, until performance is up 80 percent". How to run: [docs/STRESS.md](../../STRESS.md), section "Orchestrator ramp". Raw data: [data/2026-12-24-orchestrator-ramp](data/2026-12-24-orchestrator-ramp/).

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
- ramp numbers: see part 2.
