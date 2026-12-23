# t3code: how it handles many concurrent threads and provider processes

Source: `C:/Users/U005345/orca/reference/t3code` (pingdotgg/t3code, shallow, read-only). All paths below are relative to that root.
Stack: Node (not Bun) server, Electron desktop, React web, Effect-TS everywhere, node:sqlite. Most claims below were read in code. Items marked (doc) come from `docs/internals/*.md` only.

Best entry docs: `docs/internals/01_architecture.md`, `03_providers.md`, `16_performance-regressions.md`, `15_testing.md`, `09_connection_runtime.md`.

---

## 1. Process model

- Three layers, one rule: the **server owns everything stateful** (provider processes, terminals, git, checkpoints, SQLite). Clients (web, Electron renderer, mobile) only talk RPC over WebSocket. (doc: 01_architecture.md "Ownership boundaries")
- **Desktop = Electron main + a separate server child process.** `apps/desktop/src/backend/DesktopBackendManager.ts` spawns and supervises the server. It restarts with exponential backoff (`INITIAL_RESTART_DELAY` 500 ms, `MAX_RESTART_DELAY` 10 s, line ~50), waits for readiness (3 min timeout because migrations can be slow), and gives the server a 5 s SIGTERM grace so it can stop provider sessions. Native or crashy helpers never load in Electron main (doc: "Desktop process isolation").
- **Provider processes:**
  - **Claude: one `claude` CLI process per thread.** The adapter uses `@anthropic-ai/claude-agent-sdk` `query()` with a custom `spawnClaudeCodeProcess` (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts` ~2044). Capability `supportsMultipleProviderThreadsPerSession: false` (`ClaudeAdapterSupport.ts:53`).
  - **Codex: one `codex app-server` shared by many threads.** `supportsMultipleProviderThreadsPerSession: true` (`CodexAdapterSupport.ts:41`). Threads are attached and detached from a shared session.
  - Others (Cursor, OpenCode, Kiro, Pi, ACP) are `packages/provider-*` behind the `ProviderAdapter` interface (`packages/provider-core/src/server/ProviderAdapter.ts`). Orchestration reads declared capabilities, never provider names.
- **Sub-agents** are modeled as child threads and native subagents in the same projection. They are routed by subagent id, not by active run (doc 03_providers.md "Work outliving a turn"). `DelegateLaunches.ts` throttles delegated launches (see 2).
- **Process ownership and orphan cleanup** (important for crashes):
  - `apps/server/src/process/providerProcesses.ts` writes an ownership record on disk for every child: pid, start time, pgid, owner identity, instance id. On the next start it kills only children it can prove it owned. It never signals on an incomplete record, and never PID 1.
  - `process/windowsJob.ts` uses kernel32 job objects over FFI (kill-on-close, process table).
  - `process/agentScope.ts` runs agents in a systemd slice on Linux with `CPUWeight=10`, `IOWeight=10`, `TasksMax=25%`, and memory limits so agents yield to the server (RAM minus 6 GB for high, minus 4 GB for max).
- **Spawn is off the event loop.** `process/SpawnWorker.ts` runs child spawn in worker threads (`MAX_WORKERS = 4`). Reason in comment: Windows `CreateProcess` runs on the calling thread and antivirus can hold it for seconds. `process/NonBlockingSpawner.ts` does PATH and shebang access checks async, at most 2 at a time overall and 1 per directory, because a hung mount holds a libuv threadpool thread and "the pool's four threads also compress every WebSocket frame".

## 2. Concurrency limits and queues

There is **no global cap on live sessions**. Load is bounded by lifecycle and lane limits instead:

- **Idle unloading (the main lever).** `ProviderSessionManager.ts` lines ~104-107: `DEFAULT_IDLE_TIMEOUT_MS = 2 min`, `NO_RESUME_IDLE_TIMEOUT_MS = 30 min` (a runtime that cannot resume costs more to restart), `DEFAULT_MAX_IDLE_PIN_MS = 4 h`. A finished thread's process is released after 2 min. `releaseIfStillIdle` (~2044) first checks for pending background work, a listening dev server started by the agent, a compaction in flight, or a child awaiting delivery. If any, it pins and retries, up to the max pin (unless process-bound work would die).
- **Viewer-driven loading.** `ThreadViewers.ts` counts WebSocket subscribers per thread. A thread nobody views is not kept loaded; background loads use plain HTTP snapshots and never subscribe (doc 09_connection-runtime.md).
- **Effect outbox lanes.** Side effects (start turn, interrupt, checkpoint, title) go to a SQLite outbox and are run by lane workers. `EffectWorker.ts:1137-1145`:
  - `control`: concurrency 8, hard cap 16 (interrupt, respond to request, detach)
  - `turns`: concurrency 20, hard cap 64, soft slot released after 10 s since "a provider request can hang indefinitely"
  - `titles`: 3/3
  - `housekeeping`: 4/8
  A hung provider call cannot block Stop. Per-thread effect order is kept across lanes (`EffectOutbox.ts:176-500`, `NOT EXISTS active effect` for the same thread).
- **Per-thread command lock.** `ThreadCommandExecutor.ts` is a `KeyedLock<ThreadId>`: commands for one thread are serialized, different threads run in parallel.
- **Subprocess semaphores for git and forge CLIs.** `vcs/VcsProcess.ts:68-73`: 8 total, non-git CLIs 4, background non-git 3, background git 2, plus optional per-key limits. 30 s default timeout, 1 MB default output cap with a `[truncated]` marker.
- **Provider quota pressure state machine** for sub-agent launches: `orchestration-v2/DelegateLaunches.ts` is `healthy | probing | recovering` with a shrinking launch window (24 down to 1), AIMD-like (`transition()`), triggered by 429/529/overloaded/usage_limit signals. Relevant to our 4 sub-agents.
- **Claude boot is slow under load**: `CLAUDE_BOOT_TIMEOUT` is its own long deadline ("about a minute on a host with CPUs 12x oversubscribed", ClaudeAdapter.ts ~2117).

## 3. Orchestration and event sourcing, and its cost

Read `docs/internals/01_architecture.md` first. Shape (`apps/server/src/orchestration-v2/`):

- `Orchestrator.ts` (**21.5k lines**): pure decider. Takes a command, returns events, **no I/O**.
- `EventSink.ts`: commits, in **one DB transaction**, the events, the persisted projections, the command receipt, and the outbox effects. Only after commit does it publish to PubSub / live subscribers (`publishStoredEvents`, ~411). So subscribers never see rolled-back state.
- `EffectWorker.ts`: runs the outbox effects after commit, feeds results back as new commands. A command ack means "intent committed", not "provider finished".
- `ProjectionStore.ts` (14.8k lines): projection tables are the **source of truth**. The event log is only a **bounded replay window** (`ProjectionMaintenance.ts:71 RETAINED_EVENT_HISTORY = 1 day`, `pruneEventStore`). Projections cannot be rebuilt from the log.
- `StepRetention.ts` (optional setting) deletes old tool-call steps in the background without events.
- Cost controls they added:
  - **Provider event batching across threads**: `ProviderCommitBatch.ts`: `MAX_EVENTS = 64`, `MAX_BYTES = 1 MiB`, `MAX_HOLD_NANOS = 100 ms` while another write waits, `STARVATION_MILLIS = 30 s` (a starved subagent stream ranks like a main thread), `MAX_QUEUED = 256`. Several provider streams share one transaction. Flag `T3CODE_PROVIDER_COMMIT_BATCHING`.
  - Snapshot-style events (`message.updated`, `turn_item.updated`, `node.updated`) replace whole entities, so they can be coalesced by key.
  - **Live command output bypasses events entirely**: `CommandOutputHub.ts` (docs: "never route output deltas through `turn_item.updated`, a busy command would flood the event store and stall every thread"). Frames at most every 100 ms per subscriber, 16 KB append cap then send the tail (replace) with a 500 ms interval, `MAX_LIVE_COMMANDS = 64`, `MAX_FINISHED_COMMANDS = 16`. Only expanded rows subscribe.
  - Retry of a whole write on `LockTimeoutError` (`ProviderEventIngestor.ts:83`, 2 retries). Safe because publish happens after commit.
  - Startup recovery selects candidates via indexes, never by scanning completed threads (doc 16).
- Observation: this is heavy machinery (see section "What NOT to copy"). The part that matters for a freeze is the discipline: decide without I/O, commit once, publish after commit, side effects out of band.

## 4. Storage: SQLite, pragmas, paging, read vs write model

- **DB access is off the event loop.** `packages/shared/src/nodeSqliteClient.ts` (1.3k lines) wraps `node:sqlite` in **worker threads**: one **writer worker** (also does WAL checkpoints) and a **reader pool of 4 workers** (`READER_POOL_SIZE = 4`, line 457). Readers refuse a non-WAL DB. Reads run in `readOnly(...)` transactions, so slow reads never queue behind a write. Enabled in `apps/server/src/persistence/Sqlite.ts:181-194` (`readerWorker: true, writerWorker: true`). Inline worker source string so it works in bundles and single-executable builds.
- **Pragmas** (`persistence/Sqlite.ts:100-150`):
  - `busy_timeout = 5000`, `foreign_keys = ON`
  - `journal_mode = WAL`
  - `synchronous = NORMAL` (comment: FULL fsyncs every event commit; NORMAL only loses post-checkpoint commits on OS crash or power loss, no corruption)
  - `checkpoint_fullfsync = ON`
  - `journal_size_limit = 128 MiB` (`WAL_SIZE_LIMIT_BYTES`)
  - `auto_vacuum = INCREMENTAL` (set only on a fresh DB)
  - `temp_store = MEMORY` (FILE during migrations)
  - Deletes `sqlite_stat1` and runs `ANALYZE sqlite_schema` so stale stats do not cause scans.
  - CLI processes set `wal_autocheckpoint = 0` so only the owning server checkpoints.
  - A server-ownership lock prevents a second process from migrating under a running server (`ServerOwnsDatabaseError`); a damaged DB gets a recovery message.
- **Read model vs write model:** writes go through the event sink into projection tables (`orchestration_v2_projection_*`), reads are served from the projections. There is no separate read DB.
- **Bounded reads and paging** (`threadHistoryPaging.ts`):
  - `THREAD_HISTORY_PAGE_POLICY`: max 10 user turns, 75 items, 500 turn items, **1 MiB encoded**; older pages 40 turns, 2 MiB.
  - Cold open loads the active window only, excluding finished runs and duplicate message tables.
  - Jumping far back returns "a gap" instead of loading every row.
  - Raw tool bodies (command output, tool results, file-change bodies) are **omitted from thread snapshots** and fetched on demand.
  - Shell (sidebar) snapshots are partial: only active rows, the 25 newest settled threads, no idle subagents; resumes send deltas (`ShellChangeLog.ts`, `MAX_CHANGED_AGGREGATES = 50`, else a snapshot).
  - Replay cursor is `sequence + eventLogId` so a restored DB cannot replay a different history.
- Logs: trace and provider logs use async serialized writes with rotation, because sync appends stall the loop on slow Windows disks (doc 16 "Persistence and background work invariants").

## 5. Streaming deltas to the UI

Layered coalescing, each with a bound:

1. **At the provider adapter:** `Adapters/ProviderTextDeltaCoalescer.ts`, per (turn, item) buffer, `flushIntervalMs: 50` (Claude 50 ms, `ClaudeAdapter.ts:11218`; Codex `CODEX_ASSISTANT_DELTA_FLUSH_INTERVAL_MS = 50`). Token deltas are batched before they become events, with `complete`/`flushTurn` flushing on boundaries.
2. **At the live stream to each client:** `ThreadLiveEventCoalescer.ts`: 50 ms window (`COALESCE_WINDOW`), `MAX_PENDING_UPDATES = 512`. Streaming `message.updated`, `turn-item.updated` for the same entity key are replaced by the latest, but each survivor **keeps its original sequence position** so a resume cursor cannot skip an unrelated earlier update. Any non-coalescible event flushes first (order preserved).
3. **Byte-budgeted buffer with ACK backpressure:** `LiveStreamBudget.ts`: per subscriber `LIVE_STREAM_MAX_ITEMS = 1000`, `LIVE_STREAM_MAX_SERIALIZED_BYTES = 8 MiB`. Size is estimated cheaply (`estimateJsonBytes`, WeakMap cache, no real stringify). Items stay charged until the client's next pull ACKs them. On overflow the stream **fails with "Resume from the last received sequence"** and frees its buffer. A slow client is dropped and resyncs, instead of growing server memory.
4. **Socket level:** 20 s heartbeat frame so proxies do not cut the socket (`socketHeartbeat.ts`); WebSocket frame compression runs on the libuv pool (so spawn and fs probes are limited).
5. **Client:** `packages/client-runtime/src/state/threadStream.ts` has `MAX_TEXT_DELTA_RESYNCS = 2` then falls back to full events. Mounted consumers share one stream per thread; a short-lived cache keeps state and cursor for back-navigation. Active projections are **persisted to the client cache only when the run settles** (`environmentThreads.ts` ~662) because encoding during streaming is costly. Lists use `@legendapp/list` (virtualized). Large components use `useStableCallback` to avoid closures retaining old renders (doc 10_web-ui.md).
6. Wire budgets are enforced in CI (`apps/server/benchmarks/transferBudgetV2.integration.test.ts`, `wireTransferBenchmark.integration.test.ts`, `packages/client-runtime/benchmarks/wireEfficiency.test.ts`).

## 6. Not blocking the event loop

- SQLite in worker threads (section 4); process spawn in worker threads (section 1); path probes via async fs with limits.
- Effect fibers, not threads, for everything else: each concern is a forked fiber with a scope, an interrupt on close, and semaphores. No raw `setInterval`.
- Native or heavy work out of process: a Rust `native/resource-monitor` binary for process telemetry (`resourceTelemetry/ResourceMonitorBinary.ts`), `windowsShellOpenWorker.ts`, `claude-history-worker.ts`, PDF/doc text extraction in a child with `--max-old-space-size=192` (`provider/DocumentText.ts:113`).
- Sync fs/crypto is allowed only with an explicit lint override and a reason comment (`// oxlint-disable ... node-builtin-import -- ...`). Cheap guards, for example `jsonStringBytes` avoids FFI for short strings.
- Lint rules and CI benchmarks enforce this (`oxlint-plugin-t3code/`; no wall-clock in tests, etc.).

## 7. Git and worktrees

- **All git runs as a subprocess** through `vcs/VcsProcess.ts` (limits in section 2) with `GIT_OPTIONAL_LOCKS=0` for read commands (`GitVcsDriverCore.ts:1912`) so status reads do not take `index.lock` against the agent.
- **Status is a shared, reference-counted stream per cwd**: `vcs/VcsStatusBroadcaster.ts`.
  - Cache of **256 cwds** (`VCS_STATUS_CACHE_CAPACITY`), eviction keeps watched ones.
  - Local status is refreshed by a **HEAD watcher** (event driven), not a poll. Remote (PR, upstream) status uses a poller whose delay **backs off to 5 min when nothing changes** (`VCS_STATUS_IDLE_POLL_MAX_DELAY`) and on failure 30 s up to 15 min (`remoteRefreshFailureDelay`).
  - One permit per cwd for remote reads that write the cache (avoids stale-overwrite races).
  - Pollers and watchers start when the first subscriber arrives and are interrupted when the last leaves (`subscriberCount`).
  - A held `index.lock` is retried with exponential backoff to 30 s.
- Untracked files: large untracked input is kept out of the review index (git diff reads every untracked byte, about 5 ms/MB), untracked-root scans have failure backoff (`GitVcsDriverCore.ts:173-3417`).
- **Checkpoints use hidden git refs** (`checkpointing/CheckpointStore.ts`, `vcs/checkpointCaptureIndex.ts`). They never add commits to the user's branch and are captured after the turn as an outbox effect, not on the critical path. Rollback is refused before touching files if the provider cannot roll back its conversation.
- Worktrees: `workspace/TaskFolders.ts`, `worktreesDirectory.ts`, `git/sharedCheckoutGuard.ts`, `workspace/restoreMissingWorktree.ts`; worktree cleanup runs as best-effort `Effect.ignoreCause({log:true})` steps.
- File watching is minimal: `watchDirectoryReplacements.ts` (parent-directory `fs.watch` with stat identity to notice a replaced folder, for example the `.git` dir), HEAD watching in the broadcaster, and `launcherWatch.ts`. There is **no recursive project file watcher**; workspace search uses an index (`workspace/WorkspaceSearchIndex.ts`) and git for change data.

## 8. Memory caps and cleanup of finished sessions

- Idle release (2 min) closes the provider process; thread state stays in SQLite; resume uses the provider's native resume (or a summary handoff when it cannot, so that case waits 30 min).
- `ResourceCleanupService.ts` per thread: terminals, previews, devices, attachments, scheduled tasks. Terminal manager caps: history 5,000 lines / 8 MiB, `DEFAULT_MAX_RETAINED_INACTIVE_SESSIONS = 128`, 16 KB chunks (`terminal/Manager.ts:117-143`).
- Event log pruned to 1 day; steps optionally deleted; WAL capped at 128 MiB; incremental vacuum.
- Per-subscriber 8 MiB live budget; `CommandOutputHub` 64 live / 16 finished commands; VCS cache 256.
- `report:server --soak <minutes>` fits heap slope to catch leaks (doc 16).
- Host pressure: Rust resource monitor attributes CPU and RAM per process group, per thread (`resourceTelemetry/ResourceAttribution.ts`); the UI has host-pressure notices (`packages/client-runtime/src/hostPressureDismissals.ts`). It warns; it does not enforce a session cap.
- Background keep-awake/idle logic: `background/BackgroundPolicy.ts`, `KeepAwake.ts`.

## 9. Crash recovery, supervision, resume

- Desktop supervises server (section 1). Server startup runs `ProviderRuntimeRecoveryService.reconcile` (`serverRuntimeStartup.ts:540-576`, also on shutdown with `prepareForShutdown`).
- Recovery (`ProviderRuntimeRecoveryService.ts`): terminalize runs whose provider process is gone, stop orphan sessions, close pending requests, **retire effects tied to a lost provider process instead of replaying them**, requeue the rest. Counts reported in `ProviderRuntimeRecoverySummary`. `MAX_RESENDS = 3`; user messages resend only if the restart is less than 5 min old (planned update restarts). Restart continuation notes tell the agent what background work was cancelled (`RestartBackgroundNote.ts`, `RestartContinuation.ts`).
- Durable intent: commands are idempotent via receipts (`OrchestrationCommandReceipts.ts`, `CommandReceiptStore.ts`); the outbox gives at-least-once with per-thread ordering.
- Every terminal path (completion, Stop, error, process exit) must settle open tool calls, subagents and pending requests (doc 03). `UsageLimitRecoveryWorker.ts` resumes after quota resets.
- Process ownership records (section 1) kill orphans from a previous crashed server.
- Early Stop trap: cancel only after the provider's turn-started signal (doc 03).

## 10. Tests and fake providers

- **Contract tests for every adapter:** `packages/provider-testing/src/adapterContract.ts` (lifecycle, interrupt, multi-turn, faults, symlink cwd) and `adapterHarness.ts`. Each adapter has a `*.testkit.ts` (for example `Adapters/ClaudeAdapter.testkit.ts`, `CodexFakeClient.ts`, `ClaudeQueryFake.ts` which fakes the SDK `query()` with scripted SDK messages).
- **Recorded real-provider replays** (`packages/provider-testing/src/replayTranscript.ts`, NDJSON; `apps/server/replays/*.replay.test.ts`, `testkit/ProviderReplayHarness.ts`) run through the real orchestrator, adapter and projections. Doc rule: hand-written frames guess wire behavior, record real ones.
- **Story DSL** for orchestrator behavior (`apps/server/stories/*.story.ts`, engine in `apps/server/testkit/story/`): `Story.runningTurn`, `Story.emit(Provider.assistantMessage(...))`, `Thread.send`, with a `StubAdapter`. Files like `RestartAndRecovery.story.ts`, `QueueAndHolds.story.ts`, `SteeringAndStop.story.ts`.
- **Deterministic time**: `it.effect` runs on TestClock; no sleeps or polling in tests; wait via `EffectWorker.drain`, Deferred or event; lint rules enforce it (doc 15_testing.md).
- `provider-testing/src/fakeCli.ts` writes fake CLI launchers (POSIX shell or Windows `.cmd`) for subprocess tests.
- **Load benchmarks:** `scripts/metrics/server/server-metrics.ts`: real `claude` CLI against a **fake Anthropic HTTP API** (`serveFakeAnthropic`, line ~199). Scenarios `scaling` (per-thread cost vs fixed cost), `working` (5/10/20 threads editing in worktrees at once, with one client subscribed to all), `--soak` (10 threads open, one replaced every 4 turns), `--stress` (20 reconnecting clients). Metrics: CPU, wakeups, RSS, heap, first-request latency. `ab` mode alternates A B B A for noise. Also `report:client` (Playwright, replayed threads, long-task trace, React render counts) and `report:wire` (RX+TX bytes). Doc 16 says "turns per minute that stay flat as threads are added mean the server, not the agents, is the bottleneck".
- Test culture (`15_testing.md`): keep bar for new tests, no flaky retries, no wall-clock deltas.

---

## The 10 most transferable techniques, ranked for agent-harness

1. **Move SQLite off the main thread** (writer worker plus reader pool of 4, WAL readers only; `packages/shared/src/nodeSqliteClient.ts`, wired in `persistence/Sqlite.ts`). For Bun, `bun:sqlite` is synchronous, so this is the likeliest cause of a host-process freeze with 8 sessions. Use a Bun `Worker` for writes and for heavy reads. Pair with their pragma set: WAL, `synchronous=NORMAL`, `busy_timeout`, `journal_size_limit`, `temp_store=MEMORY`.
2. **Coalesce streaming deltas in layers with fixed windows**: 50 ms at the adapter, 50 ms plus "latest wins per entity key, keep original sequence" at the per-client stream, flush on any non-coalescible event (`ProviderTextDeltaCoalescer.ts`, `ThreadLiveEventCoalescer.ts`). Cheap and gives the biggest drop in event volume.
3. **Bounded per-subscriber buffer with fail-and-resync** (`LiveStreamBudget.ts`: 1000 items / 8 MiB, ACK on next pull, overflow means "resume from last sequence"). Slow UI never grows host memory. Needs a resume cursor, which costs little to add.
4. **Release provider processes after a short idle time, but pin when work is pending** (`ProviderSessionManager.ts` `releaseIfStillIdle`: 2 min default, check background tasks, listening dev servers, children awaiting delivery, max pin 4 h). Cuts the live process count to the number of active threads. Also load a session only when the thread is viewed or has work (`ThreadViewers.ts`).
5. **Never put raw tool output in the event path** (`CommandOutputHub.ts`): separate live channel, 100 ms frames, tail-replace when a subscriber lags, 64 live commands LRU, subscribe only when the row is expanded. Snapshots omit raw tool bodies; fetch on demand.
6. **Bounded reads by bytes and rows with "gap" markers** (`threadHistoryPaging.ts` policy: 1 MiB per page, 10 user turns). Cold-open only the tail of a thread. Shell/sidebar list sends only active rows plus a few recent, then deltas.
7. **Outbox with lanes and caps** (`EffectOutbox.ts`, `EffectWorker.ts:1137`): Stop and approvals on a `control` lane that provider hangs cannot block; turns lane soft limit 20 / hard cap 64 with a 10 s soft-slot release; per-thread ordering; a per-thread keyed lock for commands. Gives backpressure and Stop that always works.
8. **Ref-counted shared git status with event-driven refresh and idle backoff** (`VcsStatusBroadcaster.ts`): one watcher/poller per cwd while at least one subscriber exists, `GIT_OPTIONAL_LOCKS=0`, HEAD watch for local, 5-minute idle backoff for remote, 256-entry cache, semaphore-limited git subprocesses (8 total, 2 for background, 30 s timeout, 1 MB output cap). With several worktrees this is the usual hidden CPU sink.
9. **Process ownership records plus kill-on-close** (`providerProcesses.ts`, `windowsJob.ts`, desktop backend manager backoff and ready probe): a crashed host never leaves orphan agent CLIs, and recovery only kills what it provably owns (never by name pattern). Recovery on boot terminalizes dead runs, retires effects bound to lost processes, resends at most 3 times, and notes what was cancelled to the agent.
10. **Load and soak benchmark with a fake model API** (`scripts/metrics/server/server-metrics.ts`): N threads working at once, soak with churn, heap slope, `ab` alternation. We could reuse the idea with a fake Anthropic-compatible server plus our real host to reproduce the 7-8 session freeze and gate regressions. Related: adapter contract suite plus recorded-transcript replays (`provider-testing`), TestClock-only tests, no sleeps.

Honorable mentions: spawn in worker threads on Windows (`SpawnWorker.ts`); limiting async access probes so the libuv pool (4 threads) is not exhausted (`NonBlockingSpawner.ts`); delegate-launch AIMD throttle on 429/529 (`DelegateLaunches.ts`); persist active thread caches to the client only when a run settles; `RETAINED_EVENT_HISTORY` 1 day.

## What NOT to copy

- **Full event sourcing plus projections plus outbox** (`Orchestrator.ts` 21.5k lines, `ProjectionStore.ts` 14.8k, `EventSink.ts` 1.8k, 200 migrations). It is very costly to build and maintain, and its replay log is not even a rebuildable log (1 day window). For a Bun and SQLite desktop app, keep the principles (commit then publish, side effects out of the transaction, per-thread lock, idempotent receipts) in a much smaller form.
- **Effect-TS everywhere.** It underlies most of their guarantees (fibers, scopes, interrupt, semaphores, TestClock) but is a total-commitment framework. Port the patterns using plain AbortSignal, async queues and semaphores.
- **Their remote and multi-device layer** (relay, T3 Connect, Tailscale, peer linking, guest share, mobile clients). Not our problem.
- **Giant single files** and the sheer number of special cases in them (`ClaudeAdapter.ts` is more than 11k lines, `GitVcsDriverCore.ts` 12k). Tests like `Story` DSL are good; the files are not.
- **One Claude process per thread with no global cap.** t3code relies on idle release plus lane caps. For 7-8 active sessions we still want an explicit cap on concurrently live provider processes and on concurrent boots (Claude boots can take a minute under CPU oversubscription), which they lack. Add a launch semaphore.
- **systemd slice and Windows job-object FFI** (`agentScope.ts`, `windowsJob.ts` via `ffi-rs`) are heavy; copy the idea (kill-on-close, ownership file), not the machinery. On Tauri/Windows a job object created by the host is enough.
- **Syncing git status at their scale of features** (PR sync, auto-fetch, auto-pull); take only the ref-counted watcher and backoff.
- Their performance claims are mostly measured with their own harness. Their server targets 20 working threads on a fast dev machine; do not assume the numbers carry over to a Windows host with antivirus.

## Gaps and caveats

- No explicit global max-live-sessions was found (searched for `maxActive`, `MAX_CONCURRENT`, launch permits). Cap behaviour is by idle release and lane limits only.
- I did not read the Electron renderer render path in depth beyond the docs and stream code; React-level batching claims come from docs 10 and 16.
- No file watching of the project tree was found other than HEAD, directory-replacement and settings watchers.
