# Stress runs: `bun run stress`, `stress:ramp`, `stress:soak`

`bun run stress` starts one isolated host with the mock model and drives it with personas for a set time. It then prints a metrics summary and writes a JSON result. It is the breadth runner of the host scale plan ([plan](specs/2026-12-23-host-scale-and-stress-plan.md), [design](specs/investigations/2026-12-23-stress-test-design.md)). The scenarios R1 to R13, the budgets, the reports and the breaking-point search come in step x6. This page covers what is built now: nine personas, repo fixtures and a long-transcript seeder.

## What a run does

1. It takes the run lock (see below). While it waits, it prints a line.
2. It starts the host (`bun apps/agent-harness-api/src/Sidecar.ts`) with the profile `stress-mock-wide` (the `stress` mock provider, no network, no paid model). The host runs at below-normal priority.
3. It starts the metrics collector: the latency of each driver call, the error codes, the RSS of the host process and a digest of `host.log` (`scripts/stress/HostLogTail.ts`).
4. It runs the personas at the same time for the duration. A progress line with the elapsed seconds comes every 10 seconds.
5. It stops the personas, waits for them to end, prints the metrics and writes the result.
6. It stops the host by its pid and releases the lock. This also happens after a failure or Ctrl+C.

## Browser approval load

Run `bun scripts/stress/ApprovalLoad.ts` with Edge and Playwright installed. The runner uses a temporary host, three linked repositories and two mock orchestrators with nine children each. It seeds 60 historical turns per parent in two repositories. Six simultaneous history reads per parent start when an approval appears and repeat after all children finish.

The browser clicks Approve for one Bash request under each parent without opening a transcript. The run checks for two successful replies, one execution per command, all 18 final answers and correct file counts in both history batches. Click timing starts at the browser click event and ends at the response headers. The script also reports the HTTP request portion separately.

## Isolation

- The host has its own folder under the OS temp folder (`agent-harness-stress-run<pid>-*`): data, files, trace, workspaces and projects folders. The folder is removed at the end.
- The host has its own free port and its own token. The run never reads or writes the data folder of the desktop app.
- The mock model needs no credential and makes no network call.
- Only the process the run started is stopped, by pid (and its process tree). No process is stopped by image name.

## Arguments

| Argument | Default | Meaning |
|---|---|---|
| `--sessions N` | 1 | Number of `typist` personas (one session each) |
| `--personas typist=2,spammer=1,fanout=1,answerer=1,reader=1,tabber=1,gitter=1,churner=1` | none | Count per persona. A row replaces the row of the same name; `--sessions` sets only `typist` |
| `--duration S` | 30 | Seconds the personas run |
| `--seed X` | 1 | Seed of all random draws (think times, picks). A persona draws from `seed:persona-id` |
| `--profile NAME` | `stress-mock-wide` | Model profile folder under `config/profiles/` |
| `--ui K` | 0 (off) | Open K browser pages for the UI probes (see Browser UI probes) |
| `--transcript-messages N` | 1000 | Reader: messages in each seeded session (ramp value 10000) |
| `--transcript-sessions N` | 2 | Reader: seeded sessions |
| `--repo-files N` | 1000 | Gitter: files in the repo fixture (ramp value 20000) |
| `--children N` | 0 (the script default, 4) | Orch: sub-agents the lead starts |

Example: `bun run stress --sessions 8 --duration 20`. One example per new persona: `bun run stress --sessions 0 --personas reader=2 --transcript-messages 10000`, `--personas tabber=3`, `--personas gitter=1 --repo-files 20000`, `--personas churner=4`.

## Personas

Each persona is a small state machine in `scripts/stress/Persona.ts`. The states are `idle`, `sending`, `following`, `acting`, `thinking` and `stopped`. A pure function (`stepPersona`) maps a state and an event to the next state and one command. The runner executes the command and feeds the result back as an event. A failure retries after a think time; a number of failures in a row (default 5) stops the persona. An event that does not fit the state is stale and changes nothing.

| Persona | One cycle |
|---|---|
| `typist` | Create a session once. Send a `chat` turn, follow it to the end, think, repeat |
| `spammer` | Send a burst of messages without waiting (the queue grows). Withdraw one random queue entry, move one, cancel the running turn, wait until the queue is empty, think |
| `fanout` | Send the `fanout` script (3 sub-agents). Watch the jobs of the session, cancel half of them, follow the parent turn to the end, think |
| `reader` | No turn. Walk a seeded transcript from the newest turn back (`sessions.transcript`, newest first, `pageDepth` pages of `pageSize` turns), page `sessions.list`, run a `history.search`. Think, repeat |
| `tabber` | Send a `chat` turn, open 3 to 30 streams (`sessions.watch` and `turns.follow` of that turn) and drop them at once, without waiting for the end of the feed. Start a second turn while the tabs are gone. Reconnect each stream with its last cursor, read for a short time, count the gap markers (`gaps`) |
| `gitter` | No turn. Create a project on the repo fixture, make 1 to 10 workspaces (`projects.workspaces.create`), poll `projects.workspaces.list` and `status` every `pollMs` (1 s) for 3 rounds, remove the workspaces. The project is made once and reused |
| `churner` | Create a session, send a `chat` turn, delete the session: half of the time while the turn runs (a refusal counts as `tolerated`), half of the time after the turn ended (it must work). Repeat with a new session |
| `orch` | Send the lead script once with `--children N`, follow the lead turn, then read `sessions.children` until all expected child sessions have ended. Each stage has a five-minute deadline. The report records time from send to last child (`orchWallMs`), child sessions seen (`childrenSeen`) and child sessions that reached a final answer (`childrenDone`). The run waits for the orchestrators to finish even if `--duration` has elapsed. |
| `answerer` | Send a turn that asks a question. Poll `approvals.waiting` and answer any held question or approval after a random delay. The first answer has the wrong kind (it must be refused). The second answer is sent twice (the repeat must be refused or acknowledged as already held) |

The personas `reader`, `tabber` and `gitter` need no turn: their first step is an action (`startsWithAct`). `reader` without seeded sessions and `gitter` without a repo fixture log the line `needs ...` and stop with the reason `broken`. The `stats` gain `gaps`. A stream is dropped from the client side (`stream.close()` and an abort): the SDK offers no way to cut the socket without a close frame, so this is the closest the driver gets. Think times and the other options (`streams`, `pollMs`, `pollRounds`, `workspacesMax`, `pageSize`, `pageDepth`) are in `DEFAULT_PERSONA_OPTIONS`. Calls that can race with a turn (cancel, withdraw, move, answer) may be refused by the host: that counts as `tolerated`. A failure of a call that must work, a turn that ends `failed`, or a wrong-kind answer that is not refused counts as `unexpected`.

## Fixtures and long transcripts

- **Repo fixture** (`scripts/stress/Fixtures.ts`, `makeRepoFixture({ files })`): a git repo under the OS temp folder with exactly `files` small files in nested folders (100 per folder), one commit, a fixed author. `REPO_SIZE_SMALL` is 1000 and `REPO_SIZE_LARGE` is 20000. The run makes it before the host starts when the table has `gitter` and removes it at the end, also after a failure.
- **Seeded transcripts** (default, `scripts/stress/Seed.ts`, `seedTranscriptSessions`): when the table has `reader`, the run seeds `--transcript-sessions` sessions of about `--transcript-messages` messages (4 per turn) into the host database through the `prepare` hook of `startStressHost`, before the host starts. The owner is the caller of the launch token.
- **Real path** (slower, no seeding): no persona builds it yet. Send many `@stress` turns to one session (for example a long `typist` run) and read it back with `reader`. Use it when the seeder and the schema may differ.

## The run lock

Only one stress run may run at a time. The lock is the file `agent-harness-stress.lock` in the OS temp folder. It holds the pid of the owner. A waiting run prints `stress lock: waiting for pid N ...` and gives up after 120 seconds with `STALE: stress lock`. The lock of a dead owner is taken over.

## Reading the result

The last line is `stress: result <path>`. The file `result.json` there has:

- `ok`, `stale` (the step that did not end, or null) and `elapsedS`.
- `totals` and one entry per persona: `turnsCompleted`, `turnsFailed`, `turnsStale`, `sent`, `tolerated`, `unexpected`, `refusals`.
- `metrics`: per call `count`, `p50`, `p90`, `p99`, `max` (ms) and `errors`; `errorsByCode`; `hostRss`; and `hostLog` (loop lag, lease wait, git queue, slow transactions, SQL busy retries, slow requests, memory).
- `hostPid` and `hostStopped`.

Exit codes: 0 clean, 1 unexpected errors, 2 a stale step, 64 bad arguments.

## Browser UI probes

To exercise two parents with seven children each, run `bun run stress --sessions 0 --personas orch=2,answerer=1 --children 7 --profile stress-mock --ui 1`. Each orchestrator should report seven children seen and seven final answers.

`--ui K` opens K pages in Edge (through `playwright-core`) on the app in browser mode (`<vite>/?api=<host url>&token=<token>`) while the personas run. It is optional. Without Edge or `playwright-core` the run prints `stress: ui probes skipped: <reason>` and goes on; a skipped probe never fails a run. Manual use: `bun scripts/stress/Ui.ts --host-url U --token T --pages K --duration S`.

- The app is served by `bun run --cwd apps/agent-harness-app dev` on a free port at below-normal priority. If it does not answer in 60 seconds the probe prints `STALE: ui server`, stops it and is skipped. Only the pid it started (and its tree) is stopped.
- Each page runs an in-page probe (`scripts/stress/Ui.ts`, `probeScript`): long tasks (`PerformanceObserver`), a frame-time ring (`requestAnimationFrame`), the DOM node count, the JS heap (null when the browser has none), `window.__freezeProbe.verdict()` when present, and a detector (every 500 ms) of the failure screens: the error boundary (`The app stopped working`), the navigation failure (role `alert` with `The workspace could not be loaded.` or `This session or project no longer exists.`, and the buttons `Retry` and `Open Chats`) and the plugin page placeholder (`stopped working.`). A screen counts once each time it appears.
- Light actions (open Chats) run every 3 seconds; a missing control is ignored.
- Budgets per page: 0 failure-screen hits (FAIL); frame p95 below 50 ms and p99 below 100 ms (WARN); long tasks over 200 ms below 5 per minute (WARN); longest long task below 1000 ms (FAIL). A failure screen hit or a FAIL row saves a screenshot in the run folder (next to `result.json`); the paths are in `ui.screenshots`.
- `result.json` has `ui`: the report (`ok`, `pages` with `summary`, `budget` and `level`, `screenshots`, `failureScreenHits`), `{ skipped: true, reason }`, or null when `--ui` is 0. Failure screen hits count as unexpected errors for `ok`.
- The probe stops the browser and the Vite server at the end, also after an abort or a stale step.

## `STALE:` lines

A step that does not end prints `STALE: <step>` and the run goes on to clean up. The UI probe adds the line `STALE: ui server`. The steps are `lock`, `host`, `health`, `personas`, `drain` and `stop`. A hard timeout (duration plus the lock timeout plus 180 seconds) prints `STALE: <step>`, stops the host, releases the lock and exits with code 2. A turn that does not end in 60 seconds prints `STALE: turn <id> of session <id> did not end ...` and counts as `turnsStale`.

## Scenarios R1 to R13

Each scenario is a row of `SCENARIOS` in `scripts/stress/Scenarios.ts` (id, ladder, persona table). `argsFor(id, n, base)` maps a ladder step to the arguments of one run. A scenario that cannot run is listed with a reason in the report; it is never faked.

| Id | Persona table | Ladder | What it proves | Status |
|---|---|---|---|---|
| R1 `r1_sessions` | `typist=N` | N = 1, 2, 4, 8, 16, 32, 64, 128 | Concurrent sessions: where the host breaks | built |
| R2 `r2_fanout` | `fanout=M` | M = 1, 4, 16, 32 leads | Sub-agent fan-out and jobs | built; not built: F children per lead (the `fanout` script has a fixed count), `deep_nest` |
| R3 `r3_spam` | `spammer=S` | S = 1, 4, 16, 64 | Queue, withdraw, move, cancel under spam | built; the burst is the persona default (8), the 5 per second edit rate is not tunable |
| R4 `r4_queue_delete` | `typist=N,spammer=1,churner=1` | N = 1 to 128 | Delete of a queued message (`turns.queue.withdraw` in the ops table of the report) and of sessions while N others run | built; not built: a delete with held children, a held question and an open approval in one session |
| R5 `r5_poll_storm` | `gitter=P,reader=2` | P = 4, 8, 16, 32, 64 | Workspace status polling and the git queue | built |
| R6 `r6_questions` | `answerer=A,fanout=ceil(A/10)` | A = 5, 10, 25, 50 | Held questions answered | built; not built: pending approvals (`approval_bash`) |
| R7 `r7_transcripts` | `reader=4`, 4 seeded sessions | 1000, 2000, 5000, 10000 messages | Transcript reads on long sessions | built |
| R8 `r8_sockets` | `tabber=T` | T = 50, 200, 1000 (each opens 3 to 30 streams per cycle) | Stream and socket handling, drops, reconnects | built; not built: a fixed subscriber count |
| R9 `r9_faults` | `typist` with a fault mix | p = 5, 20, 50 percent | Stuck turns and slots after faults | not built (`available: false`): no persona option sends a script with a fault probability |
| R10 `r10_git` | `gitter=4` | 1000 and 20000 repo files | Git queue stays bounded on big repos | built; not built: a `tools_mix` bash git script |
| R11 `r11_soak` | `typist=N/2` plus one of each other persona | one run of H hours | Leak slope, no restart | built (`stress:soak`) |
| R12 `r12_ui` | `typist=16` plus K pages | K = 1, 4, 8 | Frame time and failure screens under load | built (needs Edge and `playwright-core`; skipped otherwise) |
| R13 `r13_orch` | `orch=1,answerer=1` | N = 1 to 64 sub-agents, linear (`stress:orch`, not in `stress:ramp`, not in `all`) | One orchestrator with N sub-agents: where the host breaks | built (see Orchestrator ramp) |

## Desktop-limit mock ramp

`bun run stress:ramp --desktop-mock --seed 1 --step-duration 30 --wall-minutes 15 --name desktop-baseline --report-dir work/stress/desktop-baseline`

This opt-in fixed matrix runs one R13 orchestrator at each of **6, 7 and 8 children**, using `stress-mock`, the existing orchestrator/answerer personas and isolated hosts. Add `--dry-run` to inspect it without starting a host. Existing ramp, soak and `stress:orch` defaults stay on `stress-mock-wide`; their searches are unchanged. The wide profile explicitly overrides model streams and running subagents to 64. The desktop mock profile has neither override: the source defaults are currently 16 model calls across adaptive provider windows, 128 running subagents per chat, 8 concurrent detached starts and 128 live sub-agents per tree. These are source defaults, not a runtime observation. The report records the profile YAML options, imported default limits, commit, seed, machine, budgets and reproduction command. Unset `AGENT_HARNESS_STRESS_LIMITS` first: this mode rejects that inherited override, profile/scenario flags and soak flags.

The fixed matrix attempts every rung even after a completion or responsiveness failure, with no bisection, confirmation or retry. Before each rung it checks cancellation and the wall limit (the wall limit bounds starting another rung, not the current run). A stale run or unclean host shutdown ends the matrix immediately. The existing per-run lock, timeout, progress and cleanup paths still apply. The report records unrun rungs and the stop reason; an incomplete matrix cannot exit successfully.

Completion requires the existing orchestrator completion rows (lead present, no failed/stale turn, all requested children succeeded, clean host shutdown), no crash/unexpected-error/stale budget failure and `result.ok`. Responsiveness evaluates the remaining existing orchestrator budget rows, including the existing warning promotions. A responsiveness failure can coexist with successful completion. Missing timing evidence is `unmeasured`, not a responsiveness pass. Warnings and unmeasured responsiveness do not fail the exit code; completion/budget failures exit 1, stale runs 2 and interruption 130.

The Markdown report shows completion and responsiveness separately. The raw `work/stress/<name>-<timestamp>/report.json` (path recorded in the Markdown) holds verdict rows and available orchestrator wall time (send to last child), total run elapsed seconds, operation latency summaries, loop lag and lease wait distributions; each rung retains its full result and available host-log evidence under `steps/`. Missing evidence is null. Per-child startup timing and desktop-swap recovery timing are unavailable. This mock baseline does **not** establish independent child processes or survival across desktop swaps: those require runtime ownership/reconnect work and integration evidence from the process layer. No live model or UI is involved.

## Orchestrator ramp (R13, `stress:orch`)

One orchestrator session starts N sub-agents at once. N goes from `--from` to `--to` in steps of +1 (a linear ladder, `linearSteps` and `searchBreakingPoint({ linear: true })`: every step runs once, there is no bisection and no confirm run) and the run stops at the first failing step. That step is the breaking point; the capacity B is the largest passing N. Each step is one `runStress` run with `orch=1,answerer=1` and `--children N` (isolated data dir, mock model, below-normal priority, the run lock).

The scripts (`packages/plugin-providers/src/StressScript.ts`; control line `{"script":"orch","children":N,"askShare":0.25}`):

- `orch` is the lead. It uses `agent_start` to submit N assignments in batches of up to ten. Each task contains `@stress {"script":"orch_child","index":i,"askShare":s}` and a short brief. It then answers briefly, including on later turns that deliver child results.
- `orch_child` (index i) is deterministic per index: a thinking block, 3 to 6 tool calls (`file_read` of `README.md` and `bash` `echo stress`, each in its own step), a final answer, then stop. A share `askShare` of the children (spread evenly: 0.25 is every 4th child) first calls `ask_user_question`; the `answerer` persona answers it.
- `children` is valid only on `orch` (1 to 256) and `index` only on `orch_child`; any other script refuses them. These two scripts are not default scripts: the hash of a session id never picks them.

The host returns a job handle for each accepted assignment and delivers the result later to the lead. The persona measures completion from the child sessions. The `stress-mock-wide` profile sets `maxRunningSubagents` to 64. Each task tree also has a `maxLiveSubagentsPerTree` cap of 128 by default. A refusal at that cap (`delegate_tree_full`) leaves a requested child missing from the completion count. Record any higher cap in the run report.

A step passes only when none of these rows fails (`orchVerdicts` in `scripts/stress/Orch.ts`):

| Row | Fails when |
|---|---|
| budgets of `budgets.json` | the generic fail rows (`crash`, `loop_lag_max_ms`, `lease_wait_timeouts`, `unexpected_errors`, `git_queue_timed_out`, `sql_busy_gave_up`, `stale`) fail |
| promoted rows | `loop_lag_p99_ms`, `lease_wait_max_ms` and `git_queue_queued_max` are `warn` in the generic ramp and are **promoted to fail** here (the file itself is not changed). The lease wait has no p99 budget row: the max row stands for it, the p99 is only reported. The heap slope is a soak row and is not measured |
| `orch_turn_failed` | the lead turn ended `failed`, or there is no `orch` persona report |
| `orch_children_unfinished` | fewer than N child sessions reached a final answer |
| `orch_stale_turns` | a turn or a child did not end in time |
| `orch_host_not_stopped` | the host was not stopped cleanly |

Every other `warn` row stays a warning. Per step the report has an `Orchestrator ramp` table (N, result, first violated row, orchestrator wall time, children done, loop lag p50, p99 and max, lease wait p99 and max, git queue max, host RSS max) and the raw dir gets `orch-summary.json` (the same numbers per step, the largest passing N, the first failing N and the row that broke first). Each step also keeps its full result under `steps/`.

The stress runner writes two agent definitions in an isolated agents folder (`AGENT_HARNESS_AGENTS_DIR`). It binds the lead to `orchestrator`, which can start `builder` through `agent_start`. Beside an `orch` lead the `answerer` skips the wrong-kind and duplicate-answer checks. The definition, the target and the measured rounds are in [the orchestrator ramp report](specs/reports/2026-12-24-orchestrator-ramp.md).

To find what keeps the host loop busy, set `AGENT_HARNESS_STRESS_CPU_PROF_DIR=<dir>` for a run: the host then starts with `bun --cpu-prof --cpu-prof-dir <dir>`. Bun writes the profile only when the host exits by itself (the harness kills a host that does not exit after its stdin closes), so a profile needs a host that exits on its own.

Result of phase G (eight rounds, details and numbers in [the orchestrator ramp report](specs/reports/2026-12-24-orchestrator-ramp.md)). The baseline was B0 = 3 (wall time at N = 3 9401 ms, loop lag p99 981 ms). After round 8 three full ramps from N = 1 (seed 1, 20 s per step, `--to 12`) gave B >= 12, B = 6 and B >= 12 (median B >= 12; the failing step was N = 7, `loop_lag_max_ms` 1421 ms, once in 6 steps of N = 7, not explained), a median wall time at N = 3 of 7057 ms and a median loop lag p99 of 336 ms. The target (capacity >= 6, wall time and lag p99 each <= 0.55 of the baseline) is met for the capacity and the lag and **not met** for the wall time (0.75 of the baseline). The load of the machine moves a run by 10 to 15 percent, so a gain below about 15 percent is not shown by three runs.

What changed in phase G, in the harness and in the host behaviour:

- The `answerer` persona answers the asks of sub-agents with `approvals.answer` (falling back to `turns.answer`) and keeps polling.
- The Turns loop of the host no longer claims a subagent launch turn (a turn with the metadata key `delegated_by_call`): the runner that made it runs it.
- Assignment start: the children of one batch yield to the event loop and start 40 ms apart.
- The agent build for the children shares one scan of the project folders (3 s cache) and its pure derived work.
- The agent context and a message are appended with a parse of the new part only, not of the whole transcript; the parsed value of a stored message is cached on read (bounded memory; a text that fails the schema is never kept).

## Budgets

The limits are calibrated on a baseline (see Calibration below). The rows are in `scripts/stress/budgets.json` (`id`, `metric`, `limit`, `level`); `scripts/stress/Budgets.ts` loads and evaluates them. A value above its limit gives WARN on a `warn` row and FAIL on a `fail` row. A budget with no data in a run is skipped. A stale run adds a failing `stale` row. The heap slope row applies only to a soak.

| Id | Metric | Limit | Design limit | Level | Source of the limit |
|---|---|---|---|---|---|
| `loop_lag_max_ms` | loop_lag max ms | 1000 | 1000 | fail | design |
| `loop_lag_p99_ms` | loop_lag p99 ms | 1300 | 200 | warn | calibrated |
| `loop_lag_lines_per_min` | loop_lag lines per minute | 18 | 5 | warn | calibrated |
| `lease_wait_timeouts` | lease_wait with outcome timeout or settle_timeout | 0 | 0 | fail | design |
| `lease_wait_max_ms` | lease_wait waited max ms | 19000 | 2000 | warn | calibrated |
| `lease_held_max_ms` | lease_held max ms | 5000 | 5000 | warn | design |
| `slow_transaction_p99_ms` | slow_transaction p99 ms | 5000 | 500 | warn | calibrated |
| `slow_transaction_per_min` | slow_transaction lines per minute | 48 | 20 | warn | calibrated |
| `sql_busy_gave_up` | sql_busy with outcome gave_up or abandoned | 0 | 0 | fail | design |
| `sql_busy_retries_max` | sql_busy retries max | 10 | 10 | warn | design |
| `git_queue_timed_out` | git_queue lines with timedOut | 0 | 0 | fail | design |
| `git_queue_wait_p99_ms` | git_queue wait p99 ms | 4300 | 3000 | warn | calibrated |
| `git_queue_queued_max` | git_queue queued max | 50 | 50 | warn | design |
| `slow_request_p99_ms` | slow_request p99 ms | 17000 | 1500 | warn | calibrated |
| `read_p95_ms` | driver read ops p95 ms (sessions.list, sessions.get, workspaces.status) | 100 | 300 | warn | calibrated |
| `crash` | crash lines | 0 | 0 | fail | design |
| `host_rss_max_mb` | host RSS max MB | 1100 | 2048 | warn | calibrated |
| `heap_slope_mb_per_hour` | heap growth MB per hour (soak only) | 20 | 20 | warn | design |
| `unexpected_errors` | persona calls that failed unexpectedly | 0 | 0 | fail | design |
| `error_rate_pct` | driver error rate percent | 1 | 0.5 | warn | calibrated |
| `ui_failure_screens` | browser failure-screen hits | 0 | 0 | fail | design |

### Calibration

Date 2026-12-24, commit `057f7593c` plus the harness fixes of step x10 (`b07749683`), Intel Core Ultra 7 165H (22 cores, 31 GB), Windows 11, mock model, host at below-normal priority, seed 1. Method: three baseline ramps (`base1`, `base2`, `base3`: R1, R2, R3, R4, R5, R7 and R10, 20 s per step) and two 30 minute soaks. For each budget the values of all steps with no FAIL verdict (88 steps; the ones below a breaking point) were pooled. The new limit is the p95 of that pool times 1.3, rounded up and never below a floor (read p95 100 ms). A `fail` row keeps its design limit (the zero rows and `loop_lag_max_ms` 1000: a passing step is below it by definition). Rows with no data (`lease_held_max_ms`, `sql_busy_retries_max`, `ui_failure_screens`), or a spread of more than 3 between the runs (`git_queue_queued_max`, `heap_slope_mb_per_hour`: the two soaks measured -120 and +137 MB/h) keep their design limit. `host_rss_max_mb` comes from the host `memory` lines of the two soaks (maximum 820 MB, times 1.3). No level changed: every calibrated row stays `warn`, so the breaking points measured under the design `fail` rows stay the yardstick for the fixes of the plan. The "Design limit" column is the target the fixes aim at; the calibrated limit only guards against a regression of the baseline. The numbers behind each row are in `docs/specs/reports/data/2026-12-23-host-scale-baseline/calibration.json`.

After run (step x11, 2026-12-24, code `2acf2d7d6`, same commands and seed): the breaking points, the budgets and the soaks against the baseline are in [the after report](specs/reports/2026-12-23-host-scale-after.md). The calibrated limits did not change and stay at level `warn`; the heap slope limit stays at the design value 20 (the two after soaks give +79.2 and +86.6 MB/h, both positive, still not calibrated). `R6`, `R8` and `R12` ran once (`extra1`); R9 is still not built.

To tune: edit the file, or pass another file with `--budgets PATH` (same format). A WARN never ends a ramp; a FAIL marks the step as failing and starts the breaking-point search.

## Breaking-point search

`scripts/stress/Search.ts` (`searchBreakingPoint`) walks the ladder of a scenario from the lowest step. The first step with a FAIL verdict is the first failing step. For a scenario that bisects (R1, R3, R4, R5) it then tries up to 3 values between the last pass and the first failure, and repeats the boundary step twice: a mixed result is a band, not a point. A scenario with named rungs (R2, R6 to R10, R12) is not bisected. R13 uses the linear option (see Orchestrator ramp). It stops on the first of: a stale step, a host that is dead or not stopped, the wall limit (`--wall-minutes`), an interrupt (SIGINT), or the end of the ladder. The verdict line reads `breaks at N = 48: <budget id>; largest passing N = 32`, `breaks between N = a and N = b (flaky boundary)`, or `no break up to the end of the ladder`. The budget id is the first resource that broke. The host restarts for every step (each step is one `runStress` run).

## Report

A ramp writes `docs/specs/reports/<date>-stress-<name>.md` (or `--report-dir`) and the raw data `work/stress/<name>-<time>/report.json`. The folder `steps/` next to it keeps the full result of each step (`<scenario>-N<n>-<index>.json`: host log digest, error codes, personas) and the host log lines that explain a break (`.host.jsonl`: loop lag and stall, lease, git queue, SQL busy, slow transactions and requests, memory, crash). The report has the commit, the machine, what could not be run (unavailable scenarios and parts not built), the ops table and the verdict rows of every step, the breaking point of each scenario and the UI probe. A report added to `docs/specs/reports/` needs a row in `docs/specs/README.md`. The per-run `result.json` stays in the OS temp folder (see Reading the result).

## Full desktop: `bun run stress:app`

`bun run stress:app` (`scripts/stress/App.ts`) runs the whole desktop app, not only the host. It starts one isolated parallel instance of the checkout it is run from through `scripts/DesktopParallel.ts` with the `stress-mock` profile, then for a soak time it samples the processes of the instance and probes the window with UI Automation. At the end it stops only that instance. It drives no load by itself (see Pending live gates).

**Use a dedicated worktree.** The run refuses the main checkout, an instance whose data folder is the default one, and a checkout that runs a non-parallel app (your own app). Example (PowerShell):

```
git worktree add -b stress C:/Users/<you>/orca/agent-harness-worktrees/stress
cd C:/Users/<you>/orca/agent-harness-worktrees/stress
bun install
bun run stress:app -- --dry-run     # review the plan: nothing is started
bun run stress:app -- --name stress --duration 600
```

The first managed build in that worktree takes many minutes (Rust and the sidecar). Run it in the background with a log and read the tail. A log that did not grow for 2 minutes is stale.

| Flag | Default | Meaning |
|---|---|---|
| `--name SLUG` | `stress` | The instance (1 to 24 characters of `a-z`, `0-9`, `-`). Its data folder is `%APPDATA%\com.agentharness.desktop-<slug>` |
| `--duration S` | 60 | Soak time after the window is ready |
| `--no-nice` | nice is on | Without it, every process of the instance goes to below normal priority |
| `--dry-run` | off | Prints the plan, runs the isolation check and `DesktopParallel --dry-run`, starts nothing, takes no lock |
| `--keep` | off | Does not stop the instance at the end |
| `--stop` | off | Only stops this instance and exits |
| `--probe-every S` | 30 | UI Automation probe interval |
| `--sample-every S` | 5 | Process sample interval |
| `--ready-timeout-min M` | 30 | Wait for the window; then `STALE: ready` |
| `--no-uia` | probe is on | Turns the probe off |
| `--model-profile NAME` | `stress-mock` | The model profile of the instance (the stress door profile) |

What it does, in order: the checkout gate; `DesktopParallel --check`; the run lock (the same file as `bun run stress`, so a host run and a desktop run never overlap); `DesktopParallel --name <slug> --model-profile stress-mock` as a child process with its log in the temp folder; the run record `%LOCALAPPDATA%\agent-harness-parallel\<slug>\run.json`; the soak loop; the stop; the result.

- **`--nice`.** Rust and webview children appear late, so on every sample tick the processes of the instance (the process tree of the recorded pid plus the processes whose command line names its data folder, never this process) that were not yet lowered go to below normal priority. The number is printed.
- **Sampler.** Each tick takes the memory of every process of the instance and sums it per class: `host` (`agent-harness-api` sidecar), `webview` (`msedgewebview2.exe`), `shell` (`agent-harness-app.exe`), `other`. At the end it prints max, last and slope in MB per hour per class and PASS/FAIL lines against the budgets: webview RSS below 1.5 GB, slope below 30 MB/h for host and webview. A slope over less than 10 minutes is printed as SKIP. It also digests `<data>/logs/host.log` like `bun run stress`.
- **UIA probe.** `scripts/stress/AppLive.ps1` finds the window `Agent Harness [<slug>]` of the shell process and one visible element (the `New session` link), and prints one JSON line with the time in ms. It never clicks, types or takes the foreground. Each call has a 20 s limit. Three failures in a row are the verdict FAIL `window not responding` (not stale).
- **Stop scope.** It runs `bun scripts/DesktopParallel.ts --name <slug> --stop`: the process tree of the recorded pid and the processes naming the data folder. It never calls `stopStaleDesktop` and never stops a process by image name. It runs in a `finally`, on SIGINT and SIGTERM and after errors, unless `--keep`. The data folder is kept.
- **Result.** `agent-harness-stress-app-<slug>-<time>/result.json` in the temp folder: RSS summaries, probe latencies, the verdict rows and the host log digest.
- **Exit codes.** 0 pass, 1 a FAIL row or a refusal, 2 stale (`STALE: ready`, or the lock), 64 bad arguments, 130 interrupted.

The stress door file `<data>/stress/driver.json` is only checked for (present or absent); its token is never read or printed.

**Pending live gates (not run in the step that built this):**

- A first managed build and a real `stress:app` run in a dedicated worktree. It takes many minutes and was NOT run; the numbers above are therefore unmeasured.
- Driving personas through `driver.json` in desktop mode. The wrapper does not drive load yet.
- A run of `AppLive.ps1` against a real window (the element name `New session` comes from `scripts/browser-live/Drive.ps1`).

## Commands

| Command | What it does |
|---|---|
| `bun run stress [flags]` | One run (see Arguments) |
| `bun run stress:ramp [--scenario R1\|R1,R3\|all] [--step-duration S] [--wall-minutes M] [--budgets PATH] [--report-dir DIR] [--name NAME] [--seed X] [--profile NAME] [--dry-run]` | The search of each scenario. Default: R1 to R10 (R9 is listed as not run). `all` adds R12. Step 30 s, wall limit 90 min. `--dry-run` prints the planned steps and exits |
| `bun run golden --only=G68` | The golden smoke step: two bounded runs (2 and 8 sessions, 60 s each) against the real host with the mock model. App tier, advisory, about 3 minutes (see Tests) |
| `bun run stress:orch [--from N] [--to N] [--step-duration S] [--wall-minutes M] [--budgets PATH] [--report-dir DIR] [--name NAME] [--seed X] [--profile NAME] [--dry-run]` | R13 as a linear ladder N = from..to (default 1..32, at most 64), +1 each, stopping at the first failing step. Step duration 20 s (the least time of a step: the orchestrator is awaited, never cut off), wall limit 90 min. Writes the report and `orch-summary.json`. Exit codes as below: 0 every step passed, 1 a step failed (the breaking point is in the report), 2 stale, 64 bad arguments (it prints the usage), 130 interrupted. `--dry-run` prints the planned steps and starts no host |
| `bun run stress:soak [--hours H] [--of-breaking-point N] [...]` | R11 as one run of H hours (default 1) at half of N sessions (default 16), judged with the heap slope row. Same entry file as the ramp (`Ramp.ts --soak`) |

| `bun run stress:app [flags]` | The full desktop in a dedicated worktree (see Full desktop) |
| `bun run stress:forge` | The forge load check (see Forge load check): no host, 0 then 20 watched pull requests on a fake gh |

Run the ramp and the soak in the background with a log, and read its tail every 30 to 60 seconds: `bun run stress:ramp > work/ramp.log 2>&1 &`. A log that has not grown for 2 minutes is stale: stop only the process you started, by pid. A stale step prints `STALE: <scenario> N=<n> <step>`, ends the ramp and exits 2. Exit codes: 0 pass, 1 a budget FAIL, 2 stale, 64 bad arguments, 130 interrupted. Only one run holds the host at a time (the run lock). Never run these against the desktop app: they start their own isolated host.

## Forge load check: `bun run stress:forge`

`scripts/stress/ForgeLoad.ts` checks the cost of watched pull requests (plan section 7). It starts no host. It builds the real `ForgeWatcher` and the real forge admission (`scheduleForge`, class forge, 4 slots) in process. The gh child is a fake that sleeps 1.5 s. A real gh is never spawned.

It runs twice for 60 seconds each: N=0 (baseline), then N=20 watches. It prints one line per 10 seconds with the elapsed seconds, and then one result line per run: `loop_lag_max_ms`, `loop_lag_p99_ms` (drift of a 100 ms interval), `queue_depth_max` (forge queue), `child_peak` (fake children at once), `children` and `events` (`forge.pr_changed` publishes). The fake returns a new value on each read, so every read after the first publishes: this is the worst case for events.

Pass: loop_lag_max_ms of the N=20 run is not above the `loop_lag_max_ms` row of `budgets.json` (1000), and `child_peak` is at most 4. Exit codes: 0 pass, 1 over budget, 2 stale. The hard timeout prints `STALE: forge load`. The result is in [the forge load report](specs/reports/2026-12-24-forge-load.md).

## Tests

`tests/scripts/StressForge.test.ts` covers the forge load check with a 20 ms fake gh: children stay within the forge budget, no watches means no child, and the verdict table of `judge`.

`tests/scripts/StressApp.test.ts` covers the arguments, the checkout gate (main checkout, foreign app, dedicated worktree), the nice targets with fake process lists, the process classes, the budget rows, the probe line and the failures in a row, the stop plan and the dry-run text (no real process). `tests/scripts/StressScenarios.test.ts` covers the scenario table (a ladder or a reason for each id, `argsFor` of representative steps), the ramp arguments, the dry-run plan, a ramp with a fake runner (pass, budget fail, stale) and the isolation check of `Ramp.ts`. `tests/scripts/StressPersona.test.ts` holds the transition tables (all nine personas), the options and the flags (`--children`). `tests/scripts/StressOrch.test.ts` covers the `stress:orch` arguments, the dry-run plan, the step verdict table (each failing cause and the promoted rows), the step record and a ramp with a fake runner (stops at the first failing step, writes the report and `orch-summary.json`). `tests/scripts/StressSearch.test.ts` also covers `linearSteps` and the linear search. The script engine tests (`tests/plugins/StressScript.test.ts`) cover the child-count parameter (N distinct children, `fanout` still 3, refused counts) and the `orch_child` shape. `tests/scripts/StressFixtures.test.ts` covers the fixtures and the seeder. `tests/scripts/StressSmoke.test.ts` runs a 1-session and an 8-session run of 8 seconds against the real host with the mock model, and one run of the four new personas (seeded transcript, 100-file repo); it checks that turns completed, that no unexpected error happened, and that the host is stopped and the lock released.

`tests/golden/host/Stress.golden.test.ts` is the golden step G68 (app tier, advisory: reported, does not block, until a calibration run exists; the design name G66 was taken). It runs `runStress` twice with `stress-mock-wide`, a fixed seed and `--ui 0`: 2 sessions, then `typist=6,fanout=2`, 60 seconds each. It asserts that the run is not stale, that turns completed, that the host is stopped and not alive, that the lock file is gone, and that no budget row of level `fail` failed (the message names the budget id and value). Rows of level `warn` only print one line each (id, value, limit) to the log: they stay warn-only until calibrated. The ramp and the soak (`stress:ramp`, `stress:soak`) stay on demand and are never in a golden tier. Known limit: no persona option selects a fault mix yet (R9), so the smoke has no fault per session.

## Known limit

A run with `spammer`, `fanout` and `answerer` ran clean (0 unexpected errors), but the `answerer` found no held question: the `ask_user_question` call of its inline script did not hold the turn on the default agent, so its poll loop ended after 40 polls and the wrong-kind and double-answer checks did not run. The answer code path is therefore not yet proven against a live ask, and R6 may report held questions that never held. The scenarios and parts listed as not built above (R9 faults, F children of `fanout` (R13 has a child count), approvals, `deep_nest`, `tools_mix`) need persona options or scripts that do not exist yet. The baseline report is [2026-12-23-host-scale-baseline](specs/reports/2026-12-23-host-scale-baseline.md) (step S10).

## Agent admission probes

Run `bun scripts/stress/AgentAdmission.ts legacy fixed default` for one and two parents with nine child sessions each. The process uses temporary libSQL storage and scripted generators. Set `WAVE_DELAY_MS` to change the simulated model duration from 1200 ms. Each wave reports concurrent calls, completion and timer delay, with a 60-second worker deadline. The three modes share the current start pacing and database handoff code.

Run `bun scripts/stress/AdmissionMatrix.ts` for JSON lines comparing scheduling primitives with simulated model and Git durations and in-memory SQLite writes. Percentile arrays are p50, p95 and p99 in milliseconds. Control probes time a timer wakeup and a database read. Actual approval delivery needs the host and UI.

See the [admission investigation](specs/2026-12-27-adaptive-admission.md) for measurements and coverage limits.

## Repository and database doubling test

Run `bun scripts/stress/RepositoryWave.ts 128` to double one parent's child count from one through 128. An optional second number selects the first power of two for resuming a ramp. For example, `bun scripts/stress/RepositoryWave.ts 512 256` exercises 256 and 512 with temporary tree overrides. The process leaves the normal model stream ceiling in place.

Set `WAVE_APPROVALS=1` to require a real session approval for each fixture edit. The driver answers only the expected tool once per child through the parent session. Decision latency measures the service call through commit. It excludes time before the driver collects the pending asks, rendering and human input. The test clock is fixed, so the probe does not exercise expiry. The normal probe uses bypass permissions on the fixture tool.

Each wave uses a fresh libSQL file, a temporary Git repository, scripted model replies and real child sessions. Every child enters a write tool before any file work begins. Each owns one file, appends text, stages it, reads back the index, truncates the text, stages and verifies again, deletes the file and stages the removal. The monitor reads job state and requests interactive status while work proceeds. The worker checks completion and the clean checkout, then closes storage. The parent reopens the database read-only, checks integrity, foreign keys, successful job counts and distinct child IDs, and removes its own temporary directory.

The fixture tool allows 240 seconds including the barrier. Each normal Git request gets a 90-second queue budget, interactive status gets five seconds and a wave has a 300-second worker deadline. These budgets apply to the probe only. Zero slow lease or Git wait means no matching warning was recorded. Timer delay uses a 10 ms interval. Status and job-read timings measure those operations directly. A zero status sample count means no measurement.
