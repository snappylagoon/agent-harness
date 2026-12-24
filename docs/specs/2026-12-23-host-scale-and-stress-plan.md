# Host freezes with many sessions, and a stress test for them: plan

Status: Built, measured, with open items (2026-12-24). Built: phase A (h0, h1), phase B (b1 to b8; b9 is conditional and NOT built, see Status b9), phase C (c1 to c6), phase D (l1, l2), phase E (s1, s3 to s6; s2 not built) and phase F (x0 to x11, except R9 faults). Phase G (an orchestrator with N sub-agents, `stress:orch`, R13; 8 rounds) is built and measured in [the orchestrator ramp report](reports/2026-12-24-orchestrator-ramp.md): capacity B0 = 3 before, median B >= 12 after (three ramps: >= 12, 6, >= 12); at N = 3 the wall time went from 9401 to 7057 ms (0.75 of the baseline; target 0.55 = 5171 ms, NOT met) and the loop lag p99 from 981 to 336 ms (target 540 ms, met); so the phase G target is met for capacity and lag, NOT met for the wall time. How it works is in the docs pages: [STORAGE.md](../STORAGE.md) (lease, upkeep, pragmas, raw reads), [HOST.md](../HOST.md) (read methods and the lease, loops), [AGENT_SESSIONS.md](../AGENT_SESSIONS.md) (journal group commit, feed caps, launch limits), [LOGGING.md](../LOGGING.md) (the host log kinds and counters), [STRESS.md](../STRESS.md) (the harness, scenarios, budgets), [APP.md](../APP.md) (navigation wait, one publish per frame), [PLUGINS.md](../PLUGINS.md) (the stress provider). The measured result is in [the after report](reports/2026-12-23-host-scale-after.md) against [the baseline](reports/2026-12-23-host-scale-baseline.md): proven, the write lease no longer wedges the host (soak1: 521 lease timeouts to 0, 17 to 63 turns); likely better, the session count at the lag break (R4 7 to 11, R3 5 to 8); NOT improved, R5 and R10 (`lease_wait_timeouts`), `sessions.delete`, git queue timeouts and the heap slope; the cause of the loop lag at 13 to 16 sessions is still open and the proposed step b10 is not built. Decisions taken with the owner on 2026-12-23: the app runs from the main checkout (`dev`); the stress run may share the PC with it; the stress profile and harness are tracked in the repo.

## Context

The desktop app shows "Retry / Open chats" and the user cannot delete a queued message when 7 or 8 sessions run (4 of them sub-agents).

That screen is not a React crash. It is the navigation failure screen (`apps/agent-harness-app/src/layout/Shell.tsx:69`). `features/navigation/Controller.ts` shows it when a workspace lookup times out after 15 s. The real cause is that the **host process stops answering**.

Evidence (host log `%APPDATA%/com.agentharness.desktop/logs/host.log{,.1}`, 2026-12-17 to 2026-12-23):

- `loop_lag` up to 123 s. 7,171 of 9,595 records have no request attached.
- `git_queue`: 65 calls queued, waits up to 26 s. A `GET .../workspaces` took 123 s.
- `lease_wait` on the single write lease: 6,569 waits, p50 1.1 s, p90 4.5 s, p99 14.8 s. `host.withEnv` is 61% of them.
- Heap grew about 600 MB per hour to 9 GB with nothing in flight (host pid 30540, 2026-12-22). Lag frequency rises with heap size (about 21 per hour under 150 MB; 355 to 450 per hour above 1 GB). At 8 GB the host pauses 5 s about every 15 s.
- SQLite is not slow: a write costs 0.3 ms raw. The same units take 400 to 1,900 ms in the log because the lease is held across many event-loop turns. The loop is the bottleneck, so the freeze and the database wait are one problem.

Investigations behind this plan (all read from source and logs; none proves the leak cause):

- [Blocking work and leaks in the host](investigations/2026-12-23-host-blocking-work.md)
- [Database speed](investigations/2026-12-23-database-speed.md)
- [Stress test design](investigations/2026-12-23-stress-test-design.md)
- References: [DeepSeek Harness](investigations/2026-12-23-reference-deepseek-harness-sessions.md), [t3code](investigations/2026-12-23-reference-t3code-sessions.md), [Orca](investigations/2026-12-23-reference-orca-sessions.md)

## Techniques taken from the three references

All three run SQLite or the stream path so that one slow client or one slow call cannot stall the rest.

| Technique | Source | Step |
|---|---|---|
| One admission scheduler for git children: tiers, aging, slot freed on child exit | Orca | c3 |
| `GIT_OPTIONAL_LOCKS=0`, read timeouts, fsmonitor off for background git, one shared in-flight read per key | Orca, t3code | h1 (built), c3 |
| Shared git status per directory with a reference count and backoff; poll only what is visible, pause when hidden | t3code, Orca | c2 |
| SQLite writer and readers in worker threads; bounded thread loads with gap markers | t3code | b9 |
| Group commit with a flush on risky points (turn end, ask, approval) | DeepSeek, t3code | b4 |
| Per-client bounded stream buffer; on overflow fail and resync from a sequence number | t3code, DeepSeek | s3 |
| Coalesce deltas (50 ms) at the source; UI publishes once per animation frame | t3code, DeepSeek | s3 |
| Slot pool for sub-agents that rejects at the limit; a launch semaphore for root sessions | DeepSeek, Orca | s1 |
| Release an idle provider process after 2 minutes, pinned while work is pending | t3code | s2 |
| Main-loop stall watchdog on its own thread | Orca | s4 |
| A ratchet against new blocking calls; performance tests that count operations, not time | Orca | h1 (built), x6 (built) |

Not copied: the event-sourcing stack, Effect-TS, the terminal daemon and Rust host, `synchronous=FULL` for high-rate transcripts, and a single process with synchronous SQLite on the main thread (DeepSeek).

## Phase A: built

| Step | Work | State |
|---|---|---|
| h0 | `loop_lag` lines carry `syncRunning` and `syncRecent` (`packages/core/src/SyncCalls.ts`, `apps/agent-harness-api/src/Vitals.ts`) | Built |
| h1 | Git work through the async runner (worktrees, remotes, probe, clone, checkpoints, turn changes); sync default timeout 20 s; shared in-flight read-only calls; `GIT_OPTIONAL_LOCKS=0`; slot held until child exit; trusted-config cache 30 s; `workspaces list/status` share one load for 3 s; `turn_changes.list` reads names and counts; ratchet guard `NoNewSyncSpawn` | Built |

Left sync on purpose (each has a timeout and a `syncCall` label): the code graph spawns, `reg query`, PowerShell probes, `taskkill`.

## Phase B: the write lease and the database

Goal: a UI click never waits behind agent writes.

| Step | Work | Size |
|---|---|---|
| b1 | Lease logs split SQL time from await time; log the holder and its label (built on `step/m0`) | S |
| b2 | `host.facts` as one unit with one commit (holds 8.9 s median today). Built: reads on the read unit, one write unit and one commit for all runs | S |
| b3 | Move read-only methods to `withReadEnv` (`sessions.attention`, `approvals.waiting`, `sessions.context.measure`, `turns.queue.list`, workspace list); today 252 call sites take the write lease and 31 read. Built: the listed reads (and the project, browser and computer list reads) run on `withReadEnv` with labels; see [HOST.md](../HOST.md#read-methods-and-the-lease); the queue delete (`turns.queue.withdraw`, a write) stays on the lease and now waits only for real writers; R4 at N=8 was run once (1 withdraw call, no delete call, no lease wait): see [Appendix b3](reports/2026-12-23-host-scale-baseline.md#appendix-b3-queue-delete-latency-with-8-sessions), not conclusive; x11 repeated it: R4 N=8 `turns.queue.withdraw` max 30.3 ms before, 27.6 ms after (one call per step, no change provable); `sessions.delete` still takes 5.8 to 12.1 s (3.6 to 11.9 s before): see [the after report](reports/2026-12-23-host-scale-after.md) | M |
| b4 | Group commit for the journal (about 230 lease acquisitions per turn) and the bus append; flush at once at turn end, ask and approval. Built: the journal writes buffered events in one unit (flush at 200 ms or 256 events, at once on ask, approval, permission, suspend and at turn end) and the bus appends publishes without a unit in write-behind batches; see [AGENT_SESSIONS.md](../AGENT_SESSIONS.md) and [HOST.md](../HOST.md); the counter test `tests/host/LeaseGroupCommit.test.ts` saw 46 lease acquisitions per turn of 40 events one unit per event and 2 grouped; the soak `lease_wait` p99 went from 15019 to 2377 ms (521 timeouts to 0), not separated from b2 and b3 (all merged before the run; [after report](reports/2026-12-23-host-scale-after.md)): see [Appendix b4](reports/2026-12-23-host-scale-baseline.md#appendix-b4-group-commit-for-the-journal-and-the-bus-append) | M |
| b5 | Replace `session_applied_events` (91,000 rows) by a `last_applied_seq` column; drop about 7 MB of redundant indexes. Status: built, see Status b5 below | M |
| b6 | Page hot transcript reads in raw SQL (7,021 rows: 56 ms raw, 490 to 650 ms through the ORM). Status: built, see Status b6 below | M |
| b7 | `mmap_size`, periodic `PRAGMA optimize` and `wal_checkpoint`. Status: built, see Status b7 below | S |
| b8 | Find the holder of the 86 `sql_busy` stalls of about 1.2 s (cheap test in the investigation). Status: instrumented and probed, see Status b8 below | S |
| b9 | SQL in a worker thread: one writer and a pool of readers in WAL. Only if lag stays high after b1 to b8. Events stay in the same database (the bus must commit with its cause). Status: conditional, NOT built; the x11 data decide: see Status b9 below | L |

## Phase C: load the host creates for itself

| Step | Work | Size |
|---|---|---|
| c1 | Idle write churn: `Serve.ts:236` polls every second with a write transaction; `Host.ts:1826` wakes the embedding loop after every write. Measure the rate, then back off or make it event-driven | S |
| c2 | Watchers: the 2 s sync poll per tracked repo and the refresh of every task folder on any `.git` write become one shared status per directory with backoff | M |
| c3 | Git admission scheduler (tiers, aging, interactive reserve slots) in place of the flat concurrency limit | M |
| c4 | Cut `workspaces.list` calls (1,321 in 6 days) and `project.worktrees_changed` events (1,507) | S |
| c5 | Marketplace install and clone chain async | L |
| c6 | Code graph indexing and spawns off the main thread | L |

Status b5: built on `step/b5` (commit `085f2246a`, merged as `eea676b6d`). The applied-event fence is one column, `session_turns.last_applied_seq`; the table `session_applied_events` is gone (no insert and no index writes per event; one `update` per event). Four redundant foreign-key indexes are dropped and the entities no longer create them. `SCHEMA_VERSION` is 2 (an older build refuses the new database); `migrateAppliedSeq` in `orm/mikro/Migrations.ts` moves the old data and is idempotent. Tests: `tests/db/AppliedSeqMigration.test.ts` (migration, fence, and an explain-query-plan proof per dropped index). The before and after numbers are in [the baseline report](reports/2026-12-23-host-scale-baseline.md#b5-and-b6-before-and-after). Not measured: ms per 5,000 events (no timing run). Live: R7 read p95 at 10000 messages 39.7 to 22.2 ms (median of three runs, shared with b6 and the other steps).

Status b7: built (upkeep part: `mmap_size` 256 MB and `journal_size_limit` on writer and reader; `UpkeepScheduler` in `orm/mikro/Upkeep.ts` runs `PRAGMA optimize` and PASSIVE or TRUNCATE `wal_checkpoint` only when the writer lease is free, under the label `upkeep`, with an `upkeep` host-log line; see [STORAGE.md](../STORAGE.md#upkeep-and-pragmas)). Test: `tests/storage/Upkeep.test.ts`. The WAL size before and after is not measured: no host log line of the x11 runs carries `walBytes` (only `sql_busy` lines do, and there were none).

Status b8: investigated, holder not found in process. `sql_busy` records now carry `connection`, `recovered`, `walBytes`, `upkeepRunning` and the lease holder (STORAGE.md). `scripts/probe-sql-busy.ts` (isolated temp dir, both file drivers) shows the retry loop works as designed, a replaced libSQL connection leaves no orphaned lock (the next begin takes 0 to 20 ms after the writer commits), and a `wal_checkpoint(TRUNCATE)` on another connection stalls no begin above 33 ms: candidates 1 and 3 are excluded in process, candidate 2 (a writer outside this process) stays open. Not proven from a real host: x11 wrote 0 `sql_busy` lines in three ramps and two soaks, so the new fields were never written and candidate 2 stays open. See the investigation 3.4 follow-up.

Status b9: conditional, NOT built. The x11 ramp ran: at 8 sessions all lag and lease budgets pass; at 16 sessions the lease budgets pass and `loop_lag_max_ms` fails (R1 1086 ms median, R4 1122 ms), so the rule as written says build it. The data does not tie the lag to SQL (`sql_busy` 0 lines, `slow_transaction` p99 flat at 221 to 270 ms, no labelled blocking call), so the build waits for the owner and for the A/B run (driver at another priority, host CPU profile). Table: [baseline report, b9](reports/2026-12-23-host-scale-baseline.md#b9-database-worker-thread-decision).

Status b6: built on `step/b5` (commit `34a8a766f`, merged as `12f89d49e`), although the ranking in the order list defers it. `messages.ofTurns` and `toolCalls.ofTurn` and `ofTurns` run raw SQL and map rows with the entity metadata (`RawRows.ts`), in chunks of 500 turn ids; the result equals the old `plain()` output. Test: `tests/db/RawReadParity.test.ts`. One-off timing on a scratch fixture is in the baseline report; the live number is R7 read p95 at 10000 messages, 39.7 to 22.2 ms (median of three runs).

Status c2: host part built (shared status and one watch per directory with a reference count, file-name filter, 125 ms debounce, gap and backoff, visibility hook, worktree safety poll with backoff). Measured in x11: `git_queue` p99 at 8 sessions (max equals p99 per step) R1 3052 to 1225 ms and R4 3138 to 1908 ms (median of three runs, likely better, inside the spread of the baseline runs); soaks: 30 s waits remain (timed out 5 to 17 in soak1, 52 to 55 in soak2). Not measured: git spawns per minute (the harness does not count them).

Status c4: host part built (`project.worktrees_changed` coalesced to one event per project per 500 ms). The app part is in the other subtask. Not measured: the harness does not count `workspaces.list` calls or `worktrees_changed` events. The nearest number is R5 (pollers call the list): its break did not improve (18 to 20 pollers after, 15 to 22 before).

Status c1: built 2026-12-24 (turns loop: read probe `turns.pending`, write claim `turns.claim` only with a pending turn, idle backoff to 30 s, woken by write commits; embedding loop: min nudge interval 5 s, its drain unit `embedding.drain` wakes nothing; `Runner` keeps a nudge that arrives during a tick). There is no cheap read probe for embedding work (facts are claimed by a write), so an embedding tick still opens one write unit per 30 s and per 5 s after a burst of writes. The deterministic test `tests/host/IdleChurn.test.ts` counts 0 write transactions at idle. The before/after rate of write transactions at idle is NOT measured: no idle scenario exists and the host log does not record every write transaction.

Status c5: built (marketplace store, engine, imports, admin and the host community and marketplace methods run git through runGitAsync with a 120 s timeout for clone, pull and checkout; results unchanged). Not measured: no scenario installs from a marketplace.

Status c6: built (no worker: the plugin-workers plan is not built, so the work yields instead). The git spawns (`git rev-parse` identity in `SqliteGraphStore.ts`, `git diff` in `CodeGraphService.ts`) and the `rg` residual check are async with a kill on timeout; their sync-spawn ratchet entries are removed. `indexCheckout` and its file walk yield to the loop after about 20 ms of work (`setImmediate`); the write transaction stays synchronous and atomic. `ensureIndexed`, `explore`, `impact`, `outline`, `status` and the tool handler return promises; concurrent callers for one root share one build. Evidence: `tests/plugins/CodeGraphStore.test.ts` (600-file index with a 1 ms ticker: max gap under 50 ms; identity for a repository and for a plain folder; the shared build). Not measured: no scenario builds a code graph.

Status c3: built (`GitScheduler.ts`: classes, tiers, budgets 4/3/2, one interactive reserve slot per class, aging +1 rank per 15 s, background queue cap 32, slot freed on child exit). Evidence from `tests/projects/GitScheduler.test.ts` (fake runner, 40 background reads queued, then one interactive call, general budget 3): the interactive call waited for 38 completions with the flat FIFO limit 3 and for 1 with the scheduler. The callers are tagged: the task-folder status watcher and the council worktree reads are `Background`; the branch list, switch and changes methods and the `workspaces status` git-dir lookup are `Interactive` (`withPriority` in `GitAsync.ts`). Under the harness the git queue still times out at 30 s in both soaks (soak1 5 to 17, soak2 52 to 55 timed out), so c3 is not shown to help at that load; at 8 sessions the p99 wait is lower (see c2).

## Phase D: the memory leak

Not proven. Candidates: `MemoryTurnFeed` (up to 10,000 deep-copied events per turn, kept for 256 turns), the trace writer (re-parses every line; leaks a buffer and a timer if a turn ends without `close()`), the unbounded `hostEvents` buffer, `AbortSignal.any` made on every bus read.

| Step | Work | Size |
|---|---|---|
| l1 | Add `heapStats()` and counters to the 30 s `memory` line (feed channels and buffered lines, trace writer bytes, git queue depth, bus subscribers); take one heap snapshot when the heap passes 1.5 GB (built on `step/m0`: owner counters, `AGENT_HARNESS_HEAP_SNAPSHOT_MB`, see docs/LOGGING.md; no counter for open sessions, the host does not track them) | S |
| l2 | Fix the retainers l1 names; cap each buffer. Status: l2 built: sessions part (feed caps, trace writer), see [the l2 report](reports/2026-12-24-l2-retainers.md); host part see l2-host. x11: soak1 `feedChannels` 30 to 24 over 29 minutes (92 at the end before), but `feedBufferedLines` 18748 at the end (8346 before) and the heap slope is +79.2 and +86.6 MB/h (limit 20): not proven fixed | M |

## Phase E: session load and the user's view

| Step | Work | Size |
|---|---|---|
| s1 | Cap sub-agents per tree (reject at the limit) and add a launch semaphore for root sessions; today nothing caps root sessions | M |

Built (s1): `treeSlots` (`packages/agent/src/LaunchLimits.ts`) counts live sub-agents per task tree, default 16; `SessionDelegateRunner.run` reserves a place before the child session exists and refuses at the limit with `delegate_tree_full` (a tool failure the lead reads; also for background jobs and council members). `startSlots` limits detached turns booting at once, default 8, held until the turn emits its first item (`Host.runDetached`). Both are set by `createHost({ limits })` or `raiseHostLimits`. Tests: `tests/sessions/SubAgentTreeCap.test.ts`, `tests/host/LaunchSemaphore.test.ts`, `tests/agent/LaunchLimits.test.ts`. Not measured: no scenario bursts starts; R2 at 16 leads gives lag 1533 to 1745 ms in two of three runs (2007 to 2354 ms before; one run passed 16 leads), which is suggestive and not an isolated proof.
| s2 | Release idle provider processes after a short time, pinned while work is pending | M |
| s3 | Bounded per-client stream buffer with resync; coalesce deltas; one UI publish per frame | M |

Built (s3): the engine already coalesced model deltas at the source (`DeltaBatcher`, 75 ms); harness paths did not. Now each client stream coalesces too: `coalesceDeltas` (`packages/sessions/src/services/FeedCoalesce.ts`, 50 ms or 4096 characters, merged line keeps the last seq) wraps the live loop of `followRaw` in `SessionFeed.ts`. Each `MemoryTurnFeed` reader has a byte budget `readerBytes` (default 8 MiB) next to the item cap; past either it lags and `followTurn` resyncs from the last seq (trace plus `feed.gap`). The WebSocket layer already stops a slow socket (`Lagged` with a cursor). Tests: `tests/sessions/FeedCoalesce.test.ts`, `tests/sessions/Feed.test.ts` (byte budget, item cap). The app part (one publish per frame) is built by the app subtask (see [APP.md](../APP.md)). The live number: the R12 probe (`extra1`, K=1) saw 0 long tasks over 200 ms and a frame p99 of 370 ms (WARN against 100); there is no baseline probe, so no before and after.

| s4 | Stall watchdog on its own thread that logs when the main loop is late by more than 2 s (built on `step/m0`) | S |
| s5 | The navigation failure screen: say "the host is busy", retry by itself, and do not give up at 15 s while the host is alive (built on `step/s5`: `navigationWait` in `features/navigation/Controller.ts`, asks `meta.health`, quiet retry up to 5 minutes; docs/APP.md) | S |
| s6 | Supervised automatic host restart with a crash-loop guard (DeepSeek needs a manual restart; t3code restarts with backoff). Built (branch step/s6): backoff 1, 2, 4, 8 s, at most 5 restarts in 2 minutes; Rust `host_restart.rs`; app side `restarted` event, `ManagedSidecarManager.reconnect()`, `connection/Managed.ts`, `BootState.ts`, tests in `tests/app/Sidecar.test.ts` and `BootState.test.ts` | M |

## Phase F: stress test and isolated app

Design: [stress test design](investigations/2026-12-23-stress-test-design.md). Steps x0 to x10 are its S0 to S10, in the same order.

| Step | Work | Lane |
|---|---|---|
| x0 | Isolation safety: refuse a non-parallel app of the same checkout; stop by process tree and data-dir needle only (built: `--stop` stops only the instance; `--check` and `--dry-run` assert the isolation; the `x0` branch, not yet merged) | A |
| x1 | Host-log reader (`scripts/stress/HostLogTail.ts`, built); fix `PerfProbe` field names (`driftMs`, `waitedMs`, `waitMs`; built, its lag summary was empty) | B |
| x2 (profiles built 2026-12-23: `config/profiles/stress-mock/`, `stress-mock-wide/`, `tests/guards/StressDoorOnlyInStressProfiles.test.ts`, `tests/scripts/StressProfiles.test.ts`, docs/MODELS.md) | Stress door (driver token file) and the `stress-mock` and `stress-mock-wide` profiles | A |
| x3 (built 2026-12-23: `plugin-providers/Stress.ts`, `StressScript.ts`, docs/PLUGINS.md) | `stress` mock provider: latency, deltas, thinking, tool calls, sub-agents, questions, approvals, faults (429, 500, `ValidationException`, stream cut, hang); wide limits for the 4-stream and 3-delegate caps | A |
| x4 (built 2026-12-23: `scripts/stress/{Spawn,Metrics,Driver,Persona,Stress}.ts`, `bun run stress`, `tests/scripts/StressCore.test.ts`, `StressPersona.test.ts`, `StressSmoke.test.ts`, docs/STRESS.md) | Breadth runner and the personas `typist`, `spammer`, `fanout`, `answerer` | C |
| x5 (built 2026-12-24: `scripts/stress/{Persona,Fixtures,Seed,Driver,Stress}.ts`, `tests/scripts/StressPersona.test.ts`, `StressFixtures.test.ts`, `StressSmoke.test.ts`, docs/STRESS.md) | Personas `reader`, `tabber`, `gitter`, `churner`; repo fixtures; long-transcript seeder | C |
| x6 (built 2026-12-24: `scripts/stress/{Scenarios,Ramp,Budgets,Search,Report}.ts`, `scripts/stress/budgets.json`, `package.json` scripts `stress:ramp` and `stress:soak`, `tests/scripts/StressScenarios.test.ts`, docs/STRESS.md; R9 faults not built: no persona option selects a fault mix; the baseline is in [the x10 report](reports/2026-12-23-host-scale-baseline.md)) | Scenarios R1 to R12 (1 to 128 sessions, soak), budgets, breaking-point search, report; `docs/STRESS.md` | D |
| x7 (built 2026-12-24: `scripts/stress/Ui.ts`, `--ui K` of `bun run stress`, `tests/scripts/StressUi.test.ts`, docs/STRESS.md) | Browser UI probes (error boundary, navigation failure screen, long tasks) | E |
| x8 (built 2026-12-24: `scripts/stress/App.ts`, `AppLive.ps1`, `bun run stress:app`, `tests/scripts/StressApp.test.ts`, docs/STRESS.md; live desktop run pending: needs a dedicated worktree and a multi-minute Rust build) | `stress:app`: full desktop in its own worktree through `app:desktop:parallel`, with `--nice` | F |
| x9 (built 2026-12-24: `tests/golden/host/Stress.golden.test.ts` as G68 because G66 and G67 were taken, app tier, advisory and not yet calibrated; `Steps.ts` passes `advisory` for app steps; `scripts/golden/path-map.json` rows; docs/GOLDEN.md, docs/STRESS.md; no stress number is claimed; no fault mix: R9 not built) | One offline golden smoke step (about 3 minutes); ramps and soak stay on demand | D |
| x10 (built 2026-12-24: baseline report, calibrated budgets: [report](reports/2026-12-23-host-scale-baseline.md), raw data in `reports/data/2026-12-23-host-scale-baseline/`, `scripts/stress/budgets.json`, docs/STRESS.md) | First baseline, tune budgets, report in `docs/specs/reports/` | serial |
| x11 (built 2026-12-24: [after report](reports/2026-12-23-host-scale-after.md), raw data in `reports/data/2026-12-24-host-scale-after/`, three ramps, two soaks and an R6, R8, R12 probe on code `2acf2d7d6`; b9 decision in the baseline report) | After-run, comparison report, plan status | serial |

Rules for the run: use a dedicated worktree (for example `agent-harness-worktrees/stress`); never run `--stop` from the main checkout; the stress profile is never the user's profile. The first managed build in that worktree takes many minutes.

## Order

1. l1, b1, s4 (measure first; small).
2. b3, b2 (the stuck Delete and the lease).
3. x0 to x3, then x4 to x6 (a stress run gives a baseline before the bigger changes).
4. Baseline run (x10, built 2026-12-24). Ranked by what broke first (details in the [report](reports/2026-12-23-host-scale-baseline.md)): b2 and b3 first (the lease is held while it awaits git, sqlMs=10 of 5001 ms held), then a proposed step b10 (no lease held across a git await in `projects.create` and `projects.workspaces.create`).
5. After run (x11, built 2026-12-24): see the [after report](reports/2026-12-23-host-scale-after.md). Then c3, c2, c4, then l2 (feed counters grow without bound), s1, s5, s3, c1 (measure first). Lower: b4, b5, b7 (SQL is not the cost). Defer: b6 (R7 never broke), b8 (`sql_busy` 0 lines), b9, s2, s6, c5, c6. Before any fix for `loop_lag_max_ms` (breaks at about 13 sessions, no labelled cause): an A/B with the driver at another priority and a host CPU profile.
6. b9, c5 and c6 only if the lag stays after steps 4 and 5. c5 and c6 are built; b9 is not (the lag stayed at 13 to 16 sessions, but nothing ties it to SQL; see Status b9).

## Open

- The cause of `loop_lag_max_ms` breaking at 13 to 16 sessions (x11 did not move it beyond the spread of the runs): the A/B run with the driver at another priority and a host CPU profile.
- Step b10 (no write lease held across a git await in `projects.create` and `projects.workspaces.create`): proposed by the baseline, not built; R5 and R10 still break on `lease_wait_timeouts`.
- The heap slope: +79 to +87 MB/h after l2, limit 20; needs a soak of hours.
- The leak cause (phase D).
- What holds SQLite's write lock outside the lease (b8).
- Whether the 123 s freezes were the sync git `timeout` or laptop sleep; the `syncRunning` field from h0 will show it at the next freeze.
- The `PublicSurface` guard fails on `dev` (`apps/agent-harness-api/src/SettingsTools.ts`) with or without this work.
