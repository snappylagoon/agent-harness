# Orca: many parallel sessions plus git (reference study)

Repo: `C:/Users/U005345/orca/reference/orca` (stablyai/orca, shallow, read-only). All paths below are relative to that root.
Method: static reading of the source and docs. I did not run Orca. Numbers are constants read from the code. Where I infer, I say so.

Scale of the codebase: `src/main` has about 200 subfolders. Orca is a very mature, over-engineered system. Many of its techniques are small. Take the small ones.

---

## 1. Process model

| Process | What lives there | Evidence |
|---|---|---|
| Electron main | IPC, window, stores, hook server, orchestration. Kept thin on purpose. | `src/main/index.ts`, `AGENTS.md` |
| Renderer (React, xterm.js) | UI, one xterm per mounted terminal pane | `src/renderer/src/components/terminal-pane/` |
| **Terminal daemon** (separate detached process, outlives the app) | Owns all PTYs, a headless xterm emulator per session, scrollback, history files, spawn admission | `src/main/daemon/` (`daemon-entry.ts`, `server/daemon-server.ts`), launched by `daemon/launch/daemon-launched-child-spawn.ts` |
| **Rust PTY host** `orca-terminal-host` (detached, outlives daemon JS upgrades) | Only OS PTY handles, child I/O, process-tree inspection. No VT emulation, no domain concepts. | `native/orca-terminal-host/README.md`, `src/main/pty/rust-pty-host/` |
| File-watcher child process(es) | `@parcel/watcher` subscriptions, max 8 physical children, crash fuse (3 crashes per 2 min) | `src/main/ipc/filesystem/watcher-process/` (`child-lifecycle/parcel-watcher-child-registry.ts`, `supervision/parcel-watcher-crash-fuse.ts`) |
| Electron utility process "Orca background worker" | Hosts heavy worker threads (whole-file parses, scans) so their heap is outside main's V8 cage (about 3.25 GB). Host start timeout 4 s, falls back to in-process threads, crash-loop guard. | `src/main/utility-worker-host/utility-worker-host.ts` (header comment explains the OOM reason) |
| Worker threads in main (named roles) | `orca-profile-state-writer`, `orca-child-process-spawner`, `orca-worktree-catalog`, `orca-journal-sql-writer`, `orca-github-cache-writer`, `orca-main-thread-hang-watchdog`, `orca-port-scan`, `orca-usage-scan`... | `src/main/worker-threads/worker-thread-roles.ts` |
| Agent hook server | Loopback HTTP server in main. Agents POST status events. Body max 1 MB. | `src/main/agent-hooks/`, `src/shared/agent-hook-listener/request-body.ts` |

Key design choices:
- **PTYs are not owned by the app process.** Quit or crash of Electron does not kill agents. The daemon and the Rust host survive. Main reattaches on start.
- **Child-process spawn happens on a worker thread** (`src/main/worker-thread-child-process/`). Comment in `worker-thread-child-process.ts`: Windows code-integrity hashing can block `CreateProcessW` for seconds on the calling loop. Worker has 45 s idle teardown. Git commands opt in with `spawnOnWorkerThread` (`git-exec-file.ts`).
- **Static ratchet against sync spawn in main**: `config/scripts/static-analysis/process-boundaries/check-main-sync-spawn-ratchet.mjs` counts `execFileSync`/`spawnSync` per file against `config/main-sync-spawn-baseline.txt`. CI job: `.github/workflows/main-blocking-work.yml`. The count may only go down.

## 2. How many agents/terminals at once, and the limits

Orca has no hard "N agents" number. It has layered admission limits.

Daemon spawn admission (`src/main/daemon/admission/terminal-spawn-gate.ts`, contract in `src/shared/terminal/pty/admission/spawn-admission-contract.ts`):
- Intents: `interactive` (user, always admitted), `user-resume`, `automatic-restore`, `automation`. Charges: `interactive | user | automatic`.
- `DEFAULT_SPAWN_ADMISSION_LIMITS`: automatic concurrency 3, token bucket 1 spawn/s with burst 3, **max live automatic terminals 8**, user-resume concurrency 3 and 4 per 10 s bucket.
- Decision type: `admit | wait(retryAt) | defer(reason: paused|live_cap|pressure|deadline) | refuse_retryable`. A deferred spawn never forks.
- Host-wide terminal ledger: `DEFAULT_MAX_HOST_TERMINALS = 256` (`admission/host-terminal-ledger.ts`), user-configurable to 4096 (`src/shared/terminal/runtime-policy/terminal-limit-policy.ts`), persisted at `~/.orca/host-settings/<hash>/terminals.json`.
- Also reads the OS PTY limit (`admission/system-pty-limit.ts`: `kern.tty.ptmx_max` on macOS, `/proc` devpts max on Linux).
- **Process-growth circuit breaker** (`admission/process-growth-breaker.ts`, sampled by `daemon-process-growth-monitor.ts` every 5 s active / 30 s idle): trips on more than 40 new descendants/s sustained for 10 s over 3 rising samples. Host "elevated" at 1500 descendants. A trip pauses *automatic* work (`mode: paused, reason: pressure | unclean_host_death | operator`). User can resume.
- Restores after an unclean host death are paused, not replayed blindly (`automatic-work-run-marker.ts`, `legacy-restore-records.ts`).

Renderer terminal mounting (`src/renderer/src/components/terminal-pane/parking/`, `.../terminal/workspace-mounting/`):
- Mounted worktrees LRU limit 8 (`mounted-worktree-lru-eviction.ts`).
- Hot-retain after hiding: 4 worktrees / 6 tabs, 5 min; cold park delay 30 s (`retention/terminal-hidden-view-parking.ts`).
- Prewarm budget: hover 1 + neighbor 2 worktrees (`worktree-prewarm/terminal-worktree-prewarm.ts`).

Other caps: git children 13 per runtime (below), worktree deletes 2 (`WORKTREE_DELETE_CONCURRENCY`, `src/main/git/worktrees/removal/worktree-delete-limit.ts`), file watchers 8 children.

Stated scale target in tests: "50 ACK-backpressured OpenCode PTYs" (`docs/readme/terminal-perf.md`). Fleet gate seeds about 1,900 workspaces and 25 streaming terminals plus 25 streaming chats (`docs/readme/fleet-perf-gate.md`).

## 3. Keeping git fast with many worktrees

### 3.1 Admission scheduler (the biggest single idea)
`src/shared/git/admission/git-admission-state.ts` and `git-admission-scheduler.ts`; wired in `src/main/git/command-runner/admission/git-subprocess-admission.ts`, called from `git-exec-file.ts` and `git-stream-stdout.ts`.
- Every git child must `acquireGitAdmission()` first.
- Budgets: `general` cap = `max(2, min(4, cpus-4))`, network 3, checkout 2. Plus "headroom" slots usable only by `interactive` tier: general +2, network +1, checkout +1. Per-route cap 2 (+1) for WSL/UNC routes. `MAX_GIT_CHILDREN = 13`.
- Tiers: `interactive | status | background`. Waiters are promoted one tier per 15 s of waiting (`GIT_ADMISSION_AGING_MS`) so background work cannot starve forever. Candidate heap in `git-admission-candidate-heap.ts`.
- Tier travels by `AsyncLocalStorage` (`admission/git-operation-executor.ts`) so a worktree-create flow lifts all its git calls to `interactive` without threading options.
- The slot is freed when the *child exits*, not when a timed-out caller gives up (`releaseGitAdmissionAfter`).
- Kill switch: `ORCA_GIT_ADMISSION_DISABLED=1`.

### 3.2 Command hygiene
- Read-only commands (`classifyGitCommand(args) === 'read'`) get `GIT_OPTIONAL_LOCKS=0` automatically (`git-exec-file.ts`, `git-environment/git-process-env.ts: gitOptionalLocksDisabledEnv`). This is the env-var form of `--no-optional-locks`. It stops `git status` from rewriting the index and fighting an agent's `git commit`.
- Read timeout 120 s (`src/shared/git/commands/git-command-timeout.ts`); merge-preview 15 s. Non-read commands have no default timeout.
- Non-interactive env, untranslated output, pathspec-mode reset on every child (`baseGitProcessEnv`).
- **fsmonitor is turned OFF, not on**, for `background` tier and all `git worktree` subcommands: `-c core.fsmonitor=` (`src/shared/git/compatibility/git-background-fsmonitor-args.ts`). Reason in the comment: avoid auto-spawning a persistent fsmonitor daemon per dormant worktree.
- `-c gc.auto=0`-style maintenance skip for fetch with a timeout/signal (`withFetchSkipAutoMaintenanceArgs`).
- `git status --porcelain=v2 --branch` streamed and parsed incrementally, with a **row limit of 1000** (`DEFAULT_GIT_STATUS_LIMIT`, `src/shared/git/status/git-status-limit.ts`). Over the limit the repo is marked "huge" and evidence-free polling stops (`gitStatusHugeByWorktree`). Staged and conflicted rows past the cap are read separately from the index (`status-index-past-limit.ts`).
- Untracked handling reuses git's untracked cache and expands directories itself rather than forcing `-uall` every poll (`status-porcelain-stream.ts`, rollback env `ORCA_GIT_STATUS_UNTRACKED_EXPANSION=0`).
- Before a status read it waits up to 1 s for `index.lock` to disappear (an agent mid-commit), then remembers stale locks (`status-index-lock-wait.ts`).
- Long-lived `git cat-file --batch` pool for blob reads (`src/main/git/source-control/diffs/git-cat-file-batch-pool.ts`).
- Doc rule (`docs/agents-md-refs/git-workflow.md`): never fan out ref x tree scans. Bounded `--max-count`.

### 3.3 Coalescing and caching
- Status reads share one in-flight read per key via a lease owner (`statusReadLeaseOwner.lease(cacheKey, signal, ...)` in `status/status-read.ts`). Latecomers join the running read.
- `git worktree list` coalesced across callers and abort signals; generation counter invalidates a scan joined before a mutation (`src/main/git/worktrees/catalog/worktree-scan-cache.ts`). Perf contract: `worktree-scan-coalescing.performance.test.ts`.
- Disk fast path for describing a created worktree with a 500 ms deadline so a hung mount cannot pin the libuv pool (`catalog/created-worktree-disk-probe.ts`).
- Settled-diff cache with input stamps (`source-control/settled-diff-cache.ts`, `input-stamps/`).

### 3.4 Polling cadence (renderer-driven, only for what is on screen)
`src/renderer/src/components/right-sidebar/source-control/sync/`:
- `use-worktree-git-status-observation.ts`: safety poll **60 s**, activity debounce **125 ms**, activity minimum gap **3 s**, slow-task backoff max 5 min.
- `git-status-refresh-scheduler.ts`: one in-flight run, one trailing run, safety vs activity reasons. Safety runs use tier `background`, activity runs tier `status`. Gaps scale with last run duration (`lib/source-control/refresh/coalesced-poll-runner.ts: slowTaskRequiredIdleMs`) so a slow scan cannot become continuous polling (issue #7983).
- Polling is only for the *active* worktree and only when a git consumer (sidebar tab, open diff) is visible (`shouldPollActiveGitStatus`). Hidden window pauses the scheduler; unfocused window scales cadence; resume or OS wake triggers one catch-up (`use-git-status-window-presence.ts`).
- Watch-driven refresh: file-system events debounced 125 ms (`git-status-file-watch-refresh.ts`). Watching uses `@parcel/watcher` in a child process with a canary that probes delivery every 10 s and restarts a stalled watcher with 30 s to 5 min backoff (`event-delivery/parcel-watcher-delivery-canary.ts`).
- Branch compare refresh 30 s up to 5 min (`use-branch-compare.ts`). Conflict-operation poll 3 s only while a conflict exists.
- Inactive worktrees: no per-worktree git polling. Their agent state comes from hooks, not git.

## 4. Not blocking the main process
- Worker threads for every heavy/IO-bound job (roles list above); sqlite writes on a worker (`profile-state-writer-thread`).
- Heavy parsers in a utility process so heap pressure cannot kill main.
- Process spawn on a worker thread (Windows AV stall).
- **Main-thread hang watchdog** in a worker thread (`src/main/hang-watchdog/`): heartbeat every 2 s, check every 5 s, stall flagged at 8 s, hard timeout 45 s (`hang-watchdog-worker-protocol.ts`). Captures stacks, annotates the sync fs/blocking call that was running (`diagnostics/main-blocking-call-slot.ts`). `hang-watchdog-durability.performance.test.ts` guards it.
- Daemon equivalent: `DaemonAsyncIoProbe` (`src/main/daemon/health/daemon-async-io-probe.ts`) does an async `stat` with a 5 s timeout, result cached 30 s, and reports `stalled`. Born from a real incident (`docs/bug-reproductions/daemon-async-io-stall.md`: 213 sessions, libuv completions stopped, timers still fired). Rule there: detect, never auto-restart or replay input.
- Yielding: daemon socket reader reads 64 KB per turn then yields (`daemon/transport/framing/daemon-stream-ingest-turn-bound.ts`). Idle emulator suspensions are paced 25 ms apart across sessions with +/-15% jitter (`daemon/sessions/idle-emulator-suspend-pacer.ts`) so bulk restore or wake from sleep does not stall the loop.
- Heavy startup work staged: terminal prewarm is split into mount, layout, WebGL stages, each its own task (`terminal-worktree-prewarm.ts` header comment).

## 5. Output streaming to the renderer (batching, flow control, backpressure, scrollback)

Layered pipeline: Rust host -> daemon (headless xterm model) -> daemon socket -> main IPC -> renderer xterm.

1. **PTY read pause/resume (Rust host)**: `pause`/`resume` stops the reader. Unix masters are `O_NONBLOCK`; 16 MiB write queue on a writer thread.
2. **Daemon stream batcher and backpressure** (`src/main/daemon/transport/stream/`): per-session high/low water 256 KB / 128 KB; global 4 MB / 1 MB; under global pressure per-session drops to 64 KB / 32 KB (`daemon-stream-backpressure.ts`). Pause failsafe auto-resumes after 5 s so a lost resume cannot wedge a shell; 60 s no-progress watchdog sheds backlog; typed input behind a paused stream forces a resume within 2 s (`sessions/session-producer-pause.ts`).
3. **Droppable background sessions**: for a session nobody is looking at, the daemon *drops the middle* of the queued stream and keeps a tail: 512 KB per session, 64 KB minimum, 2 MB shared budget (`daemon-stream-keep-tail-drop.ts`). A `DataGapEvent` tells the client. Terminal query sequences in dropped data are salvaged because a hidden program may be waiting for a reply. The daemon's headless emulator keeps the full model, so a snapshot can repair the view.
4. **Main -> renderer batching** (`src/main/ipc/pty/delivery/constants.ts`): flush timer 2 ms, 16 KB per flush chunk, at most 2 writes per flush, drain continuation 1 ms.
5. **Credit/ACK flow control main <-> renderer**: renderer ACKs consumed chars. Per-PTY in-flight cap 512 KB, total in-flight cap 8 MB, reserves for interactive (256 KB) and the active PTY (512 KB). Producer pause when pending > 256 KB, resume < 32 KB, reassert every 5 s (`delivery/pty-producer-flow-control.ts`). Resync timeout 5 s, heal after 10 s of ACK silence, dispatcher-ready watchdog 10 s.
6. **Hidden terminals get nothing**: `delivery/pty-hidden-delivery-gate.ts` drops renderer delivery for hidden PTYs after model ingestion, keeps a bounded tail, sends a "restore needed" marker. On reveal the renderer gets a snapshot from the daemon emulator. Hidden output only produces a throttled "activity" notice. Parked terminals keep a *byte watcher* (`terminal-pane/parking/output-watchers/`) that runs OSC/status scanners without an xterm.
7. **Interactive priority**: first 1 KB within a 100 ms window after keystroke bypasses batching (`INTERACTIVE_OUTPUT_*` constants).
8. **Scrollback caps**: renderer default 5,000 rows (1k to 50k) (`src/shared/terminal/replay/terminal-scrollback-policy.ts`); *daemon live grid only 1,000 rows per session* (`daemon/sessions/daemon-session-scrollback-window.ts`) because "durable history supplies the deeper restore window". Output backlog cap is `max(2 MB, rows*120 chars)`. Pending-output buffer per session 2 MB then flagged overflowed.

Targets (nightly renderer budgets, now historical): median typing latency 25 ms, worst 300 ms, timer drift 150 ms, queued chars under 2 MiB, dropped backlogs 0 (`config/scripts/performance/terminal-reporting/terminal-perf-report-budgets.mjs`).

## 6. Persistence

Not "a JSON file". It is a hybrid, with an explicit durability policy.
- **Main profile state: SQLite (better-sqlite3), WAL, `synchronous = FULL`, `checkpoint_fullfsync = ON`, `journal_size_limit = 8 MiB`** (`src/main/persistence/profile-state/database/profile-state-database.ts`). Sole writer is a **worker thread** (`profile-state/writer/profile-state-writer-thread.ts`); it stops itself after idle and reopens in about 22 ms. Separate backup worker with rotation and pre-migration backup. Quarantine of a corrupt DB (`profile-state/recovery/`). Legacy JSON import in `profile-state/legacy-json/`.
- **Write scheduling**: dirty-domain tracking, debounce 1 s, max wait 5 s (`loading-store/profile-writing/write-scheduling.ts`). Domain patches rather than whole-profile rewrites (`profile-state/documents/profile-state-domain-patches.ts`, `window-save-view-patch-narrow.ts`). Group commit (`durable-mutation-batch.ts`). Layout write-behind (`terminal-topology/layout-command-write-behind.ts`). Flush at quit.
- **`AtomicSnapshotWriter`** (`src/main/persistence/atomic-snapshot-writer.ts`) for small files: coalesce, temp file + rename (Windows retry), skip unchanged content, stale temp cleanup after 24 h.
- **Agent status cache**: min 3 min between routine saves, turn edges coalesced to 1 s, retry backoff 1 to 30 s, quit flush waits at most 200 ms on a lock (`agent-hooks/server/server-constants.ts`). Rule: a crash may lose only a bounded window.
- **Per-session terminal history**: files in the daemon (`daemon/history/storage/`), periodic checkpoint every 5 s, 15 s deadline, 45 s full-checkpoint cooldown (`daemon/providers/adapter/daemon-pty-runtime-state.ts`). Restore is capped to 1,000 live rows plus durable replay.
- Agent chat journals use their own SQL writer worker with 75 s idle stop (`native-chat/agent-session-journal/`).
- GitHub cache has its own writer worker.

## 7. Memory management for inactive worktrees/terminals
- **Renderer**: park/unpark terminals (unmount xterm, keep a byte watcher), hot-retain window, LRU of 8 mounted worktrees, eviction-exempt tabs (running agent, split mount lease). See section 2.
- **Daemon**: each session's headless emulator **suspends after 60 s idle** (5 s once exited), writing a checkpoint, and resumes on demand (`daemon/sessions/suspended-emulator-checkpoint.ts`, `session-emulator-slot.ts`). The emulator is lazy-loaded (`emulation/headless-xterm-lazy.ts`). Timers jittered and paced.
- **No per-worktree git processes at rest**: no fsmonitor daemon (disabled), no polling of inactive worktrees, cat-file pool bounded.
- **Observability of memory**: collector and per-workspace memory series (`src/main/memory/collector.ts`, `workspace-memory-series.ts`), per-process footprint via native helper (`native/process-footprint-macos`), main-thread allocation sampler and spike capture, OS pressure level using Chromium thresholds (`system-memory-pressure.ts`), utility-worker heap sampler.
- Bounded maps everywhere: `BoundedMap`, `CLOSED_AGENT_STATUS_TAB_IDS_MAX = 1024`, `MAX_REFRESH_ORDERING_WORKTREES = 1024`.
- Disk: `pnpm reclaim-space` and automatic idle-worktree cleanup (`docs/readme/worktree-storage-maintenance.md`).

## 8. Crash recovery
- **Daemon reattach**: daemon outlives app; main connects with token over a private socket (0600, peer-UID check) or named pipe. Protocol version negotiation. Live handover to a replacement daemon: pause stream at a barrier, replacement `claimController` with buffered output up to 4 MiB/PTY (`daemon/launch/daemon-live-handover.ts`, README of the Rust host).
- **Endpoint ownership protocol** (`src/main/daemon/AGENTS.md`): bind a private name, `link` (never overwrite), prove the incumbent dead by connecting, `rename` atomically. "Never collapse can't-tell into dead." Learned from 23 defects over 7 review rounds. Never trust `kill(pid,0)`.
- **Respawn throttle**: 5 daemon launches per 60 s (`daemon-respawn-throttle.ts`). Recovery budget 32 s of a 60 s startup gate (`daemon-recovery-budget.ts`).
- **Cold restore** if the daemon is gone: replay durable history with a seed transfer (`daemon/history/restoration/`, `history/seed-transfer/`).
- **Automatic restore is gated** by the spawn admission (section 2) and paused after an unclean host death; refused restores are kept as records the user can run manually (`legacy-restore-records.ts`).
- Watcher crash fuse, utility-host crash loop guard (`utility-worker-host-crash-loop.ts`), profile DB failure reopen policy, startup failure dialog (`profile-state/startup/profile-state-startup-recovery-dialog.ts`).
- Crash/hang evidence: durable breadcrumbs, previous-hang detection on next launch (`hang-watchdog/previous-hang-detection.ts`), diagnostic bundle (`observability/bundle.ts`).

## 9. Hooks and agent status detection cost
`src/main/agent-hooks/README.md`:
- Two channels: managed per-agent hooks (POST to loopback server) and **OSC 7501** "Program Status Protocol" read from the PTY stream. Hooks win; OSC fills gaps (hooks off, not installed, silent 2 min).
- Hook request path is bounded (1 MB body), dedups same-identity mutations, and has a perf contract that counts lookups per hook (`agent-hooks/runtime/agent-hook-main-path.performance.test.ts`: "trim agent hook path on main").
- The fleet gate drives 20 hook events/s across 10 workspaces through the real endpoint and measures main stalls.
- Parked (unmounted) terminals still detect completion with a byte watcher on the PTY stream, not a mounted xterm.
- Status persistence rate-limited (section 6). Maps capped at 1024 entries. Orphan PTY rows expire.
- Hidden-terminal side effects come from main-side "facts" (`terminal-side-effect-facts-handler.ts`, `terminalMainSideEffectAuthority`) so the renderer does not scan bytes for hidden panes.

## 10. Tests, perf contracts, budgets, CI
- **`*.performance.test.*` contracts** (523 files match across the repo; counted with `find`). Rules in `docs/agents-md-refs/test-antipatterns.md`: count operations (frames sent, store publications, I/O calls) at the owning layer against hardcoded literals, never wall time; name the incident (PR number); fake clocks; seconds to run. I/O budgets use `countIo` / `expectIoAtScale` from `src/shared/testing/operation-count.test-support.ts` with exact ceilings at N and 10N. CI: `.github/workflows/performance-contracts.yml` (nightly, plus Linux/macOS x3 shards/Windows x3 on PR).
- **Static ratchets** for blocking work in main (`run-main-blocking-ratchets.mjs`), sync spawn, import boundaries; baseline files only shrink.
- **Fleet perf gate** (`docs/readme/fleet-perf-gate.md`, `config/scripts/performance/fleet-gate/`): real app, OLD vs NEW counterbalanced, ~1,900 synthetic workspaces. Scenarios: idle, typing (10 keys/s), streaming (20 hook events/s), switch, combined-load (25 streaming terminals + 25 chats), launch burst of 25, chat-memory, optional 1-12 h memory soak. Metrics: main to renderer msg/s, no-op message/s, store publications and subscriber wakeups, renderer long tasks, main stalls over 100 ms (a 50 ms timer's lateness), heap MB. Fails only when every NEW run is worse than every OLD run beyond margin; `INCOMPLETE` if the workload did not happen. Runs only when hot paths changed.
- `bench:idle-cpu` (synthetic spinners), `bench:worktree-refresh-churn`, `bench:terminal-multiplex-ack-pacing`, `bench:terminal-partial-escape-tail`, `bench:wsl-git-shell`, `bench:session-write-hot-path` (`package.json` scripts, `config/scripts/performance/`).
- Honest caveat in the repo: the rendered-terminal perf nightly was retired after failing for weeks unnoticed (`docs/readme/terminal-perf.md`). A perf gate that nobody reads rots.
- Repo `AGENTS.md`: agents run tests with `ORCA_BACKGROUND_LAUNCH=1`, never steal focus, run only touched tests, `pnpm check:changed` once before push.

---

## Top 10 transferable techniques, ranked by value for agent-harness

1. **Admission scheduler for subprocesses (git first).** One global gate with class budgets (general/network/checkout), an `interactive` reserve ("headroom") and tier aging at 15 s. Slot released when the child exits, not when the caller times out. Files: `src/shared/git/admission/*`, `main/git/command-runner/admission/*`. With 8 sessions each running git, this likely removes most of your freeze. Small to port (about 800 lines, pure TypeScript, injectable clock).
2. **Auto `GIT_OPTIONAL_LOCKS=0` plus a read timeout for every read-only git call**, and `-c core.fsmonitor=` for background and `worktree` commands. Cheap, one function (`git-exec-file.ts`, `git-background-fsmonitor-args.ts`).
3. **Single-flight and coalescing for status/worktree-list** keyed by (path, options), with one trailing re-run and a generation counter to invalidate across mutations (`status-read.ts`, `worktree-scan-cache.ts`, `git-status-refresh-scheduler.ts`).
4. **Duration-aware poll pacing**: required idle = max(minGap, lastRunDuration x k, capped at 5 min); poll only the focused worktree and only when a consumer is visible; pause on hidden window; catch-up on resume (`coalesced-poll-runner.ts`, `use-git-status-window-presence.ts`). Everything else is event-driven (hooks).
5. **Credit-based output flow control with watermarks and a failsafe** (PTY/agent stream -> UI): batch at 2 ms/16 KB, per-stream and total in-flight caps, high/low watermark pause with hysteresis, auto-resume failsafe 5 s, reassert pause (`ipc/pty/delivery/constants.ts`, `pty-producer-flow-control.ts`, `session-producer-pause.ts`). For agent text streams, apply the same to your Bun -> Tauri channel.
6. **Do not send hidden sessions' output to the UI.** Drop it, keep a bounded tail plus a model in the host, send a "restore needed" marker, and rebuild from a snapshot on reveal (`pty-hidden-delivery-gate.ts`). For you: sub-agent sessions that are not on screen should deliver only status deltas.
7. **Put the process that owns sessions outside the UI process, and cap automatic work**: separate daemon survives crashes; automatic restore limited to 3 concurrent, 1 per s, 8 live; paused after unclean death; defer instead of fork (`terminal-spawn-gate.ts`). Apply to sub-agent spawn: a token bucket plus a live cap, with `interactive` bypass.
8. **Event-loop stall watchdog on a separate thread** (heartbeat 2 s, stall 8 s) that records what the main thread was doing, plus an async-I/O liveness probe for the sessions host (`hang-watchdog/`, `daemon-async-io-probe.ts`). It turns "freezes" into evidence. A Bun Worker can do the same job.
9. **Persistence discipline**: SQLite WAL with a single writer on a worker, debounce 1 s / max-wait 5 s, dirty-domain patches instead of whole-state writes, bounded-loss windows for derived state (status 3 min, turn edges 1 s), atomic temp+rename with skip-unchanged for small files, quit flush with a 200 ms busy timeout (`write-scheduling.ts`, `server-constants.ts`, `atomic-snapshot-writer.ts`).
10. **Perf contracts that count operations, plus a ratchet against blocking calls.** Hardcoded op-count ceilings at N and 10N (`countIo`/`expectIoAtScale`), a baseline file for sync spawn/fs calls that may only shrink, and a small OLD vs NEW load run (25 streaming sessions + hook events/s) that measures main-loop lateness with a 50 ms timer (`fleet-gate-main-probe.mjs`). Turns your "7-8 sessions freeze" into a regression gate.

Honorable mentions: bounded in-memory maps everywhere; jittered, paced timers for bulk idle work (`idle-emulator-suspend-pacer.ts`); lazy idle-stopped worker threads that reopen fast; kill-switch env vars per mechanism; watcher in a child process with a delivery canary.

## What NOT to copy
- **The whole daemon plus Rust PTY host plus live-handover stack.** About 25 subfolders and a protocol with 69+ versions, built for PTYs that must survive app upgrades. Your agents are not PTYs. A simple "sessions host process the UI reconnects to" is enough, if you need survival at all. The socket endpoint ownership protocol alone cost 23 defects over 7 review rounds (`daemon/AGENTS.md`).
- **Three-layer terminal delivery** (daemon batcher + main batcher + renderer ack + hidden gate + snapshot restore + resync/heal timers). Take the watermark idea; skip the resync, dispatcher-ready watchdog and window-holder machinery.
- **Cross-platform WSL/UNC/SSH git routing** (`host-routing/`, `wsl/`): irrelevant unless you support WSL.
- **Parcel watcher child plus canary plus crash fuse** unless you actually watch the filesystem. They poll on a long timer (60 s) plus hooks; that is the cheap part to copy.
- **SQLite `synchronous=FULL` plus `checkpoint_fullfsync`** for everything. Orca uses it for user state. For high-rate session transcripts use WAL with `synchronous=NORMAL` (Orca does exactly that in `agent-hooks/identity/agent-identity-worker-entry.ts`).
- **Heavy proliferation of tiny files and tests.** Their own `AGENTS.md` says the unit suite is deliberately small, yet 523 performance-test files exist. Do not mirror the file count.
- **Retired nightly UI perf job.** Do not build a rendered-terminal perf nightly you will not read; keep gates operation-count based and PR-scoped.
- **Telemetry/diagnostic-bundle infrastructure** unless you need field data.

## Gaps and caveats
- I did not find `--no-optional-locks` as a flag; Orca uses `GIT_OPTIONAL_LOCKS=0`. Equivalent effect.
- I found no use of `core.untrackedCache` or `core.fsmonitor=true` being *enabled* by Orca; it relies on the user's git config for untracked cache and disables fsmonitor for background work.
- I did not verify the real-world numbers (how many agents Orca runs in practice). Limits above are code defaults. The 8-live-automatic cap is called "initial defaults; tune from observe-only counts" in the source (`spawn-admission-contract.ts`).
- Not read in depth: `src/main/runtime/orchestration/`, mobile, cloud, ACP, plugins, browser.
