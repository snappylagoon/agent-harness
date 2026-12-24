# Host freezes with many sessions, and a stress test for them: plan

Status: Plan. Phase A (steps h0 and h1: the diagnostic and the async git work) is built and merged into `dev` (`f355effc1`). Step s1 (the per-tree sub-agent cap and the launch semaphore) is built on `feature/host-scale`; its live stress number is measured in the final stage. Steps b5 and b6 (the applied-event column and the raw transcript reads) are built on `step/b5`. Phases B to F are otherwise not built (see each row). Decisions taken with the owner on 2026-12-23: the app runs from the main checkout (`dev`); the stress run may share the PC with it; the stress profile and harness are tracked in the repo.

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
| b3 | Move read-only methods to `withReadEnv` (`sessions.attention`, `approvals.waiting`, `sessions.context.measure`, `turns.queue.list`, workspace list); today 252 call sites take the write lease and 31 read. Built: the listed reads (and the project, browser and computer list reads) run on `withReadEnv` with labels; see [HOST.md](../HOST.md#read-methods-and-the-lease); the queue delete (`turns.queue.withdraw`, a write) stays on the lease and now waits only for real writers; R4 at N=8 was run once (1 withdraw call, no delete call, no lease wait): see [Appendix b3](reports/2026-12-23-host-scale-baseline.md#appendix-b3-queue-delete-latency-with-8-sessions), not conclusive; the final stage repeats it | M |
| b4 | Group commit for the journal (about 230 lease acquisitions per turn) and the bus append; flush at once at turn end, ask and approval. Built: the journal writes buffered events in one unit (flush at 200 ms or 256 events, at once on ask, approval, permission, suspend and at turn end) and the bus appends publishes without a unit in write-behind batches; see [AGENT_SESSIONS.md](../AGENT_SESSIONS.md) and [HOST.md](../HOST.md); the counter test `tests/host/LeaseGroupCommit.test.ts` saw 46 lease acquisitions per turn of 40 events one unit per event and 2 grouped; the ramp `lease_wait` p99 is measured in the final stage: see [Appendix b4](reports/2026-12-23-host-scale-baseline.md#appendix-b4-group-commit-for-the-journal-and-the-bus-append) | M |
| b5 | Replace `session_applied_events` (91,000 rows) by a `last_applied_seq` column; drop about 7 MB of redundant indexes. Status: built, see Status b5 below | M |
| b6 | Page hot transcript reads in raw SQL (7,021 rows: 56 ms raw, 490 to 650 ms through the ORM). Status: built, see Status b6 below | M |
| b7 | `mmap_size`, periodic `PRAGMA optimize` and `wal_checkpoint`. Status: built, see Status b7 below | S |
| b8 | Find the holder of the 86 `sql_busy` stalls of about 1.2 s (cheap test in the investigation). Status: instrumented and probed, see Status b8 below | S |
| b9 | SQL in a worker thread: one writer and a pool of readers in WAL. Only if lag stays high after b1 to b8. Events stay in the same database (the bus must commit with its cause). Status: conditional, not built; see Status b9 below | L |

## Phase C: load the host creates for itself

| Step | Work | Size |
|---|---|---|
| c1 | Idle write churn: `Serve.ts:236` polls every second with a write transaction; `Host.ts:1826` wakes the embedding loop after every write. Measure the rate, then back off or make it event-driven | S |
| c2 | Watchers: the 2 s sync poll per tracked repo and the refresh of every task folder on any `.git` write become one shared status per directory with backoff | M |
| c3 | Git admission scheduler (tiers, aging, interactive reserve slots) in place of the flat concurrency limit | M |
| c4 | Cut `workspaces.list` calls (1,321 in 6 days) and `project.worktrees_changed` events (1,507) | S |
| c5 | Marketplace install and clone chain async | L |
| c6 | Code graph indexing and spawns off the main thread | L |

Status b5: built on `step/b5` (commit `085f2246a`, merged as `eea676b6d`). The applied-event fence is one column, `session_turns.last_applied_seq`; the table `session_applied_events` is gone (no insert and no index writes per event; one `update` per event). Four redundant foreign-key indexes are dropped and the entities no longer create them. `SCHEMA_VERSION` is 2 (an older build refuses the new database); `migrateAppliedSeq` in `orm/mikro/Migrations.ts` moves the old data and is idempotent. Tests: `tests/db/AppliedSeqMigration.test.ts` (migration, fence, and an explain-query-plan proof per dropped index). The before and after numbers are in [the baseline report](reports/2026-12-23-host-scale-baseline.md#b5-and-b6-before-and-after). Not measured yet: ms per 5,000 events and the live stress number come in the final stage.

Status b7: built (upkeep part: `mmap_size` 256 MB and `journal_size_limit` on writer and reader; `UpkeepScheduler` in `orm/mikro/Upkeep.ts` runs `PRAGMA optimize` and PASSIVE or TRUNCATE `wal_checkpoint` only when the writer lease is free, under the label `upkeep`, with an `upkeep` host-log line; see [STORAGE.md](../STORAGE.md#upkeep-and-pragmas)). Test: `tests/storage/Upkeep.test.ts`. The WAL size before and after is measured in the final stage; no number yet.

Status b8: investigated, holder not found in process. `sql_busy` records now carry `connection`, `recovered`, `walBytes`, `upkeepRunning` and the lease holder (STORAGE.md). `scripts/probe-sql-busy.ts` (isolated temp dir, both file drivers) shows the retry loop works as designed, a replaced libSQL connection leaves no orphaned lock (the next begin takes 0 to 20 ms after the writer commits), and a `wal_checkpoint(TRUNCATE)` on another connection stalls no begin above 33 ms: candidates 1 and 3 are excluded in process, candidate 2 (a writer outside this process) stays open. The proof from a real host needs the new fields in a real `host.log` (final stage). See the investigation 3.4 follow-up.

Status b9: conditional, not built and not decided. Light mode forbids the stress run; the decision rule and the empty result table are in [the baseline report](reports/2026-12-23-host-scale-baseline.md). No code changed. The final-stage ramp at 8 and 16 sessions decides: budgets pass means b9 is not needed; a break means a follow-up step builds the worker.

Status b6: built on `step/b5` (commit `34a8a766f`, merged as `12f89d49e`), although the ranking in the order list defers it. `messages.ofTurns` and `toolCalls.ofTurn` and `ofTurns` run raw SQL and map rows with the entity metadata (`RawRows.ts`), in chunks of 500 turn ids; the result equals the old `plain()` output. Test: `tests/db/RawReadParity.test.ts`. One-off timing on a scratch fixture is in the baseline report; the live stress number comes in the final stage.

Status c2: host part built (shared status and one watch per directory with a reference count, file-name filter, 125 ms debounce, gap and backoff, visibility hook, worktree safety poll with backoff). Not measured yet: git_queue depth and git spawns per minute at 8 sessions, before and after, come from the stress harness in the final stage.

Status c4: host part built (`project.worktrees_changed` coalesced to one event per project per 500 ms). The app part is in the other subtask. Not measured yet: the counts of `workspaces.list` calls and `worktrees_changed` events come from the stress harness in the final stage.

Status c1: built 2026-12-24 (turns loop: read probe `turns.pending`, write claim `turns.claim` only with a pending turn, idle backoff to 30 s, woken by write commits; embedding loop: min nudge interval 5 s, its drain unit `embedding.drain` wakes nothing; `Runner` keeps a nudge that arrives during a tick). There is no cheap read probe for embedding work (facts are claimed by a write), so an embedding tick still opens one write unit per 30 s and per 5 s after a burst of writes. The deterministic test `tests/host/IdleChurn.test.ts` counts 0 write transactions at idle. The before/after rate of write transactions at idle is measured by the idle stress scenario in the final stage.

Status c5: built (marketplace store, engine, imports, admin and the host community and marketplace methods run git through runGitAsync with a 120 s timeout for clone, pull and checkout; results unchanged). Not measured yet: the loop lag during a marketplace install comes from the stress harness in the final stage.

Status c6: built (no worker: the plugin-workers plan is not built, so the work yields instead). The git spawns (`git rev-parse` identity in `SqliteGraphStore.ts`, `git diff` in `CodeGraphService.ts`) and the `rg` residual check are async with a kill on timeout; their sync-spawn ratchet entries are removed. `indexCheckout` and its file walk yield to the loop after about 20 ms of work (`setImmediate`); the write transaction stays synchronous and atomic. `ensureIndexed`, `explore`, `impact`, `outline`, `status` and the tool handler return promises; concurrent callers for one root share one build. Evidence: `tests/plugins/CodeGraphStore.test.ts` (600-file index with a 1 ms ticker: max gap under 50 ms; identity for a repository and for a plain folder; the shared build). Not measured yet: the loop lag during a graph build comes from the stress harness in the final stage.

Status c3: built (`GitScheduler.ts`: classes, tiers, budgets 4/3/2, one interactive reserve slot per class, aging +1 rank per 15 s, background queue cap 32, slot freed on child exit). Evidence from `tests/projects/GitScheduler.test.ts` (fake runner, 40 background reads queued, then one interactive call, general budget 3): the interactive call waited for 38 completions with the flat FIFO limit 3 and for 1 with the scheduler. The callers are tagged: the task-folder status watcher and the council worktree reads are `Background`; the branch list, switch and changes methods and the `workspaces status` git-dir lookup are `Interactive` (`withPriority` in `GitAsync.ts`). Not measured yet: git_queue depth under the stress harness comes in the final stage.

## Phase D: the memory leak

Not proven. Candidates: `MemoryTurnFeed` (up to 10,000 deep-copied events per turn, kept for 256 turns), the trace writer (re-parses every line; leaks a buffer and a timer if a turn ends without `close()`), the unbounded `hostEvents` buffer, `AbortSignal.any` made on every bus read.

| Step | Work | Size |
|---|---|---|
| l1 | Add `heapStats()` and counters to the 30 s `memory` line (feed channels and buffered lines, trace writer bytes, git queue depth, bus subscribers); take one heap snapshot when the heap passes 1.5 GB (built on `step/m0`: owner counters, `AGENT_HARNESS_HEAP_SNAPSHOT_MB`, see docs/LOGGING.md; no counter for open sessions, the host does not track them) | S |
| l2 | Fix the retainers l1 names; cap each buffer. Status: l2 built: sessions part (feed caps, trace writer), see [the l2 report](reports/2026-12-24-l2-retainers.md); host part see l2-host | M |

## Phase E: session load and the user's view

| Step | Work | Size |
|---|---|---|
| s1 | Cap sub-agents per tree (reject at the limit) and add a launch semaphore for root sessions; today nothing caps root sessions | M |

Built (s1): `treeSlots` (`packages/agent/src/LaunchLimits.ts`) counts live sub-agents per task tree, default 16; `SessionDelegateRunner.run` reserves a place before the child session exists and refuses at the limit with `delegate_tree_full` (a tool failure the lead reads; also for background jobs and council members). `startSlots` limits detached turns booting at once, default 8, held until the turn emits its first item (`Host.runDetached`). Both are set by `createHost({ limits })` or `raiseHostLimits`. Tests: `tests/sessions/SubAgentTreeCap.test.ts`, `tests/host/LaunchSemaphore.test.ts`, `tests/agent/LaunchLimits.test.ts`. The live stress number (burst of starts, before and after) is measured in the final stage.
| s2 | Release idle provider processes after a short time, pinned while work is pending | M |
| s3 | Bounded per-client stream buffer with resync; coalesce deltas; one UI publish per frame | M |

Built (s3): the engine already coalesced model deltas at the source (`DeltaBatcher`, 75 ms); harness paths did not. Now each client stream coalesces too: `coalesceDeltas` (`packages/sessions/src/services/FeedCoalesce.ts`, 50 ms or 4096 characters, merged line keeps the last seq) wraps the live loop of `followRaw` in `SessionFeed.ts`. Each `MemoryTurnFeed` reader has a byte budget `readerBytes` (default 8 MiB) next to the item cap; past either it lags and `followTurn` resyncs from the last seq (trace plus `feed.gap`). The WebSocket layer already stops a slow socket (`Lagged` with a cursor). Tests: `tests/sessions/FeedCoalesce.test.ts`, `tests/sessions/Feed.test.ts` (byte budget, item cap). The app part (one publish per frame) is built by the app subtask (see [APP.md](../APP.md)). The live number (UI long tasks and messages per second at 8 streaming sessions, x7 `--ui` probes) is measured in the final stage, not yet.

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

Rules for the run: use a dedicated worktree (for example `agent-harness-worktrees/stress`); never run `--stop` from the main checkout; the stress profile is never the user's profile. The first managed build in that worktree takes many minutes.

## Order

1. l1, b1, s4 (measure first; small).
2. b3, b2 (the stuck Delete and the lease).
3. x0 to x3, then x4 to x6 (a stress run gives a baseline before the bigger changes).
4. Baseline run (x10, built 2026-12-24). Ranked by what broke first (details in the [report](reports/2026-12-23-host-scale-baseline.md)): b2 and b3 first (the lease is held while it awaits git, sqlMs=10 of 5001 ms held), then a proposed step b10 (no lease held across a git await in `projects.create` and `projects.workspaces.create`).
5. Then c3, c2, c4, then l2 (feed counters grow without bound), s1, s5, s3, c1 (measure first). Lower: b4, b5, b7 (SQL is not the cost). Defer: b6 (R7 never broke), b8 (`sql_busy` 0 lines), b9, s2, s6, c5, c6. Before any fix for `loop_lag_max_ms` (breaks at about 13 sessions, no labelled cause): an A/B with the driver at another priority and a host CPU profile.
6. b9, c5 and c6 only if the lag stays after steps 4 and 5.

## Open

- The leak cause (phase D).
- What holds SQLite's write lock outside the lease (b8).
- Whether the 123 s freezes were the sync git `timeout` or laptop sleep; the `syncRunning` field from h0 will show it at the next freeze.
- The `PublicSurface` guard fails on `dev` (`apps/agent-harness-api/src/SettingsTools.ts`) with or without this work.
