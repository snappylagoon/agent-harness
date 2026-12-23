# deepseek-harness: many concurrent sessions and sub-agents

Study of `C:/Users/U005345/orca/reference/deepseek-harness` (shallow clone, HEAD e018ed8b). Read-only.
Paths are relative to that repo unless noted. Claims marked (inferred) are my reading, not stated in the repo.

## 0. Short verdict

- Everything runs in ONE Node process (the "Host"). Sessions, sub-agents, tools, persistence and the web server share one event loop. There are no per-session processes and no worker pool for agents.
- Isolation is by process only at the edges: Electron main spawns the Host as a child; heavy or risky work (PTC code execution, VACUUM, migration verify, browser-use, exec-host) goes to workers or child processes.
- So their answer to "many sessions" is not parallelism. It is: bounded everything, cold sessions cost nothing in memory, the UI gets batched/backpressured streams, and long synchronous work yields to the event loop.
- They have NO global cap on root sessions, NO per-child wall-clock or token budget (only depth, and a per-tree child count), and NO event-loop-lag monitor in production code. Do not assume they solved those.

## 1. Process model

| Layer | Evidence |
|---|---|
| Desktop = Electron main + one Host child process | `docs/architecture.md` "Desktop application"; `apps/desktop/src/host-process.ts` (spawn, IPC `ready`/`fatal`, teardown `exitsWithin(exited,10_000)` then SIGTERM then SIGKILL at lines ~425-440); `apps/desktop-host/src/index.ts` |
| Host = single Node process, plugin tree (Cordis) | `docs/architecture.md`; `AGENTS.md` |
| UI <-> Host = ONE WebSocket multiplexing many logical streams (`/api/remote.mux`) | `packages/api/gateway/src/stream-server.ts` (`RemoteStreamMuxServer`, `RemoteStreamMuxConnection`) |
| All agents (roots, sub-agents) are objects in the Host | `packages/subagent/subagent-spawn-in-process/README.md` ("runs each delegated task in a fresh child agent that shares this process"), `packages/core/agent-loop` |
| Worker threads / child processes only for isolated jobs | `session-persistence-sqlite/src/worker.ts` (VACUUM + WAL truncate), `session-persistence-jsonl/src/migration-verifier.ts`, `ptc-runtime/ptc-runtime-node/src/worker.ts` (child process, `--max-old-space-size=512`), `experimental/exec-host*`, `experimental/browser-use-stagehand-native/src/worker.ts`, `boot/plugin-market/src/worker.ts` |
| Out-of-process sub-agents exist as providers, one execution each | `packages/subagent/subagent-{acp,codex,claude-code,dsh-sdk}`; `subagent/src/out-of-process.ts` |

Sub-agent providers: `spawn` (fresh in-process child), `fork` (in-process child seeded with parent history), and external ACP / Codex / Claude Code / DSH SDK (single execution, no follow-ups).

## 2. Concurrency limits and queues

Global:
- No cap on concurrent root sessions found. The IM bridge README states hosted agents "stay resident in memory ... the host does not evict idle agents" (`packages/experimental/im/README.md:304`). The GUI path avoids this a different way: a UI "reference" keeps Client data alive "not Host Agents" (`packages/api/session-controller/README.md:90`), and cold sessions are viewed from stored headers and projection-cache rows without activating an Agent.
- Per-step parallel tool calls: `maxParallelToolCalls`, volatile, default 10, `1` = serial (`packages/core/agent-loop/README.md:30`; `core/tool-registry-native/README.md:36`). PTC `maxParallelSubCalls` default 10, `maxPendingCalls` 128.
- Background jobs: `maxConcurrentJobsPerOwner` default 10; at the limit `start()` FAILS, it does not queue (`packages/jobs/jobs-local/README.md`).
- Restore after crash: `concurrency: 2` sessions restored at once (`packages/experimental/session-auto-resume/README.md`).
- Small fixed fan-outs for I/O: `listConcurrency: 3` (sqlite legacy reads), `persistedReadConcurrency: 4` (session-query), `fileUploadConcurrency: 3`, `maxConcurrentConversions: 2` (office-kit), forge `maxConcurrentRequests: 4`. Pattern: every fan-out has a small named, configurable cap.

Per tree (sub-agents) - the important one:
- `maxActiveSubagents` default **8**, volatile (live-editable), per subagent tree (root consumes no slot). `packages/subagent/subagent/src/index.ts:165-174`.
- Implemented as `ActivationPool` = a `Set<symbol>` of slots; `reserve(capacity)` THROWS `ACTIVATION_LIMIT_REACHED` when full, no queue. `packages/subagent/subagent/src/activation.ts:14-36`.
- Why reject instead of queue (README line 59): "a parent waiting for descendants must not wait for its own occupied slot" (deadlock avoidance).
- Slot is reserved BEFORE any await (reconstruction), released only after handle cleanup finishes, so a dying child still counts. Idle resident children, children with parked inbox input, and stopping children all hold slots. Lowering the limit never kills children; it refuses new admissions (`running` may exceed `limit`).
- Cold resume of a persisted child also takes a slot; a "maintenance restoration" (e.g. changing a cold child's model) takes none.
- Introspection: `ctx.subagents.capacityOf(caller)` -> `{ running, limit }` (reserves nothing).
- Per-session: one writer per session (see section 7), one turn at a time per agent; extra prompts go to the inbox as `queue` (next turn) or `steer` (next step) (`docs/architecture.md` Turn flow; `core/agent/README.md:64`).

## 3. Sub-agent spawning and bounds

- Tool: `packages/subagent/tool-subagent` (one tool instance per target provider; model gets a name back immediately: "started subagent <name>"). Completion is pushed to the parent as a user-role notice (`subagent/README.md:204`), so the parent never has to poll. `wait_agent` is a bounded-timeout inbox wait (`tool-subagent-control/src/wait-agent.ts`, timer plus abort plus dispose all clear resources).
- Manager: `subagent/src/manager.ts` (1584 lines). `resident: Map<SessionId, Activation>` is the live set. A per-child lock serializes delivery, release and disposal. Names are reserved synchronously before any await (`reserveName`, line 554) so racing spawns cannot collide.
- Depth: `maxDepth` default **1** (Host setting, per-tool override; `0` forbids delegation). `subagent/src/depth.ts`: depth is persisted in the session header (`delegationDepth`) and is monotone - a resumed child cannot reset to depth 0 via fresh options. The tool stays visible at the cap and errors on the attempt.
- Token/time per child: none beyond inheriting the parent's `maxTokens` (`child-agent.ts:81`) and optional `agentOptions.maxTokens`. No wall-clock or step budget per child. A child can use a cheaper model (`modelSelection`, `defaultModel`).
- Lifecycle edges: paired `subagent/start` and `subagent/end` events carry a `runId` per residency epoch; end is published only after resource release and parent notification (`manager.ts` ~1299-1302). Parent disposal or archive cancels running descendants through ancestry that survives an offline middle creator (`archive-admission.ts`).
- Sub-agent sessions are NEVER auto-resumed after a crash; the parent decides whether to delegate again (`session-auto-resume/README.md`).

## 4. Session state: storage, loading, eviction

- Source of truth = append-only event log per session (`docs/subsystems/session.md`, `docs/subsystems/persistence.md`). Model history is DERIVED from the log; "model-visible implies logged".
- A live (attached) session keeps its whole log in memory. There is no paging or eviction of a live agent's log. Cold sessions are not loaded at all.
- Two backends behind `ctx.sessionPersistence`:
  - JSONL (default profile): per session directory, checksummed concatenated Zstandard frames, atomic materialization, per-batch fsync append, torn-tail truncation before first append (`packages/session/session-persistence-jsonl`).
  - SQLite (opt-in, most relevant to us), `packages/session/session-persistence-sqlite`:
    - `node:sqlite` `DatabaseSync`, ONE connection, WAL, `synchronous=FULL`, `page_size=16384`, `journal_size_limit=64MiB`, busy timeout 5 s (`sqlite.ts:410-424`). Synchronous calls run on the Host thread, so they keep each statement short and batch (below).
    - One row per event (`seq`, `type`, `time` columns; `data` JSON, or zstd when >=1024 chars and smaller). Derived tables (`session_llm_calls`, `session_tools`, ...) are filled at append and rebuilt in bounded transactions after open. `ANALYZE`/`PRAGMA optimize` on open and close (README: 2.3 s -> 22 ms query).
    - Fork = new Segment pointing at parent prefix (no copy). Consequence: sessions cannot be deleted.
    - Cold archive: sessions idle `coldAfterDays` (30) are written as one zstd-12 JSONL frame under `sessions.sqlite.cold/`, DB keeps envelopes. Hourly background pass. Open restores payloads in one transaction. Not archived if >256 MiB, shared fork history, or damaged.
    - Corruption policy `recovery: replace` moves the bad DB (+ -wal, -shm) aside and starts empty; a lock is never treated as damage (`sqlite.ts:341-357`).
    - VACUUM/WAL-truncate run in a worker; local writes wait asynchronously meanwhile "instead of letting SQLite's synchronous busy handler block the Host" (`sqlite.ts:512-520`, `worker.ts`, `vacuum.ts`).
- List/search of many sessions never opens bodies: list reads headers + persisted projection-cache rows (`packages/session/session-projection-cache`); rule "Cold reads are the last resort" (`docs/defensive-patterns/conversation-and-session.md:52`). `session-query` keeps a revision-keyed LRU-ish cache of cold read-only sessions, `preparedSessionCacheSize: 5` (`packages/session-query/session-query/README.md:62`).
- Client holds sessions by refcounted reference; rule "reclaim when `refCount == 0 && inflight == 0`", never by enumerating business states (`defensive-patterns/conversation-and-session.md:87`).
- Context (model) compaction is separate from transcript retention: auto-compaction at `thresholdRatio 0.8` of window minus headroom (`packages/compaction/compaction-basic`). It does not evict stored events.
- Tool output is bounded before it reaches the log: bash returns tails only, rest discarded; `spill` stores big text out of the log and returns a locator (`docs/subsystems/spill.md`, `packages/spill/spill-policy`).
- Retained-string rule: copy small excerpts of big strings (V8 sliced strings keep the 16 MB parent alive) (`defensive-patterns/conversation-and-session.md:130`).

## 5. Streaming events to the UI (batching and backpressure)

Host side:
1. LLM deltas are folded into compact records (`AssistantStreamAccumulator`, `docs/subsystems/llm-streaming.md#compact-assistant-streams`): consecutive deltas of one block become ONE record with timestamp gaps. This is what is persisted and what a reconnecting client receives.
2. Live frames (`agent/assistant-stream`) are process-local, not durable. `SessionAssistantStreamAccumulator` (`packages/api/session-controller/src/assistant-stream.ts`) keeps one cached immutable baseline per revision so many reconnects share it; frames carry a dense `revision` and any gap resets the state.
3. Per-subscriber buffer `ListenerBuffer` (`session-controller/src/history/listener.ts:176`) is an unbounded `Deque`. Caveat: bounding happens downstream (next point), not here.
4. Connection-wide downlink queue with byte accounting: all logical streams of one socket enqueue into ONE ordered write queue; `queuedBytes > streamOutboxBytes` pauses the SOURCES (`backlogDrained`), not the socket. `bufferedAmount` read after `send()` decides whether completion counts as peer activity. `permessage-deflate` only for frames >= 1024 chars. Uplink: per-stream bounded inbox `streamInboxBytes`, overflow fails that stream with `gateway/uplink-overflow`. Heartbeat: ping, `MAX_MISSED_HEARTBEATS = 2`. (`packages/api/gateway/src/stream-server.ts:42-60, 166-400`)
5. Reconnect: every follow starts with a complete baseline (header, tail page, cursor, projections). History window is bounded: at least 50 messages / 2 turns, stop at 500 counted messages (`session-controller/README.md:77`); older pages load on demand. Sequence gaps repaired with a tail page.

Client side:
- `ConversationAssembler` publication vocabulary: `none | animation-frame | immediate`. High-frequency deltas use `animation-frame`, which waits THREE rAFs and coalesces (`packages/client/ui-conversation/src/client/conversation/assembly.ts:243-262`). Rule: no `immediate` and no full recompute per chunk (`defensive-patterns/conversation-and-session.md:150`).
- `store` `rafBatch`: N changes in a frame equal 1 subscriber notification (`packages/client/store/src/client/index.ts:100-118`).
- Reconnect of an unfinished 100,000-delta reasoning stream has a 125 ms / 30 MiB budget (`benchmarks/active-stream-reconnect`).

## 6. Not blocking the event loop

- Cooperative yielding with time slices: session list uses `performance.now()` deadline and `scheduler.yield()` between complete rows, `listWorkSliceMs` default 16 ms, cancellable per row (`packages/api/session-controller/src/list.ts:116-137`; test `tests/list-scheduling.host.spec.ts` asserts fairness with `setImmediate` probes).
- SQLite: decode rows in groups of `CODEC_GROUP_EVENTS = 256` with `await setImmediate()` between groups (`sqlite.ts:49, 1198-1201`); writes grouped: `await setImmediate()` before each commit group so concurrent writers share one transaction and one fsync, group cap `COMMIT_GROUP_MAX_EVENTS = 1024`, per-batch SAVEPOINT so one bad batch does not fail peers (`sqlite.ts:1248-1290`).
- Live write buffer: events are admitted synchronously, flushed at 200 ms or 256 events whichever first (`session-persistence-sqlite/src/buffer.ts`, constants `sqlite.ts:53-61`). Producer never waits. Failure pauses auto-writes and retains the batch; the next explicit flush retries and throws.
- Async fs and `ctx.subprocess` everywhere in tools (spawn with argv, bounded `maxBytes` tail collectors, optional `spill`). Child env strips credentials and `DSH_*` (`packages/subprocess/subprocess/README.md`).
- File search shells out to `rg --files` with caps (`search.maxEntries 100000`, `maxResults 512`, `maxLines 5000`, `maxBytes 2 MiB`, `maxFileBytes 32 MiB`) (`packages/api/workspace-files/README.md`).
- CPU-heavy or untrusted JS goes to a child process with a heap cap (`maxOldGenerationSizeMb 512`, `timeoutMs 120000`, `maxOutputBytes`, `maxPendingCalls 128`).
- Honest gap: `node:sqlite` is synchronous on the Host thread. They mitigate with small statements and batching; they do not move it to a worker (only VACUUM is). No `monitorEventLoopDelay` anywhere in `packages/` or `apps/` (grep).

## 7. Git, worktrees, file watching, locking

- Worktrees (experimental, `packages/experimental/worktree`): `git` is run as an async subprocess through `ctx.subprocess` with `timeoutMs 300000` for mutations, `queryTimeoutMs 10000` for reads, `maxOutputBytes`, `graceMs`, scrubbed `GIT_*` env, filters disabled by `GIT_CONFIG_*` (`src/process.ts`, `src/index.ts:138-141, 989-1005`). Error `WORKTREE_TIMEOUT` says effects are unknown. Per-checkout path lock `exclusiveCheckout(path, body)` (`src/index.ts:686`). A session's message is held in its next-turn queue until its requested worktree exists (`index.ts:557-575`).
- Git is not polled. Git info is fetched on demand, per Session, with a timeout; the forge status feature batches (`statusBatchSize`) and caps concurrency (`maxConcurrentRequests 4`). I found no global git throttle or queue beyond that.
- File watching: only per opened target, opened by the UI stream `changes(path)`; follows a file or a directory's direct entries, not a recursive tree. Watch is registered before yielding `ready`; changes seen during setup are queued; duplicates ignored by version (`packages/api/workspace-files/src/changes.ts`). Closes with the stream. Config HMR watch is separate and optional (`packages/boot/hmr`).
- Cross-process write exclusion per session: kernel lock file `session.lock` (flock on POSIX; Win32 semaphore handle through `win32.ts`); "never expire a stalled writer or unlink a live lock file"; lock released by the kernel on process death (`session-persistence-sqlite/src/lease.ts`, jsonl twin). Second writer gets `SessionAlreadyOwnedError`; UI shows `session/writer-held`.
- SQLite lock policy: 5 s busy timeout then `SESSION_STORAGE_LOCKED`, never treated as corruption; different-build writers must not share a DB.

## 8. Memory caps (summary)

| Thing | Cap | Where |
|---|---|---|
| Job output ring | 256 KiB live, 16 KiB after settle | `jobs-local` |
| Process stdout collect | `maxBytes` tail + optional spill file | `subprocess` |
| WS uplink per stream, downlink per connection | `streamInboxBytes`, `streamOutboxBytes` | `gateway/stream-server.ts` |
| Crash reports | keep 10 | `apps/desktop/src/crash-report.ts` (`CRASH_REPORTS_RETAINED`) |
| Crash report error section / host stderr tail | bounded, 64 KiB stderr tail | `crash-report.ts`, `host-process.ts` |
| Sub-agents per tree | 8 | `subagent` |
| Cold session prepared cache | 5 | `session-query` |
| History page window | ~50 messages min, 500 max | `session-controller` |
| Trace/telemetry retention | not found as a size cap; telemetry is event-derived (`session-telemetry`) | n/a |

## 9. Crash recovery and supervision

- Host crash: Desktop gets IPC `fatal` or a non-zero exit, builds `DesktopHostFatalError` with diagnostic, writes a crash report, shows a native dialog with actions `exit | restart | disable-plugins | reveal-credentials | reset-credentials | report` (`apps/desktop/src/fatal-recovery.ts`, `crash-report.ts`, `host-process.ts:325-345`). It does NOT silently auto-restart in a loop.
- Session resume after crash: durability checkpoints make work durable before a model request, before a top-level tool with side effects, and before the next step; checkpoint failure is fail-closed (`packages/session/session-checkpoint-policy`). On open, an interrupted log gets synthetic closers (missing tool errors, open `step/end`, `turn/end{interrupted}`) appended under write ownership; read-only observers balance in memory only (`docs/subsystems/persistence.md:108-112`).
- Optional bundle `session-auto-resume`: marks sessions with a running turn; at next start restores them with `concurrency: 2`, sends a logged continuation message. Crash-loop guard: if the previous Host died before `settleMs` (60 s), policy `unsettledPolicy: ask` shows a card instead of resuming. `selectionLimit: 10`. Sub-agents are not marked.
- Tool timeouts and orphan handling: bash foreground timeout kills and reports; jobs cancel on agent disposal; a cancel that hangs "force-fails the record and warns" so teardown cannot deadlock (`jobs-local/README.md`).
- Rule "Dispose must reach quiescence, not just request it": await child exit after kill (`docs/defensive-patterns/general.md:225`). Host teardown: 10 s graceful, SIGTERM, +5 s SIGKILL, +5 s give up.
- DB damage: move aside and continue (`recovery: replace`), keep the bytes.

## 10. Stress and load tests; mocking the model

- Model mocking: tests replace only the LLM adapter, keep everything else real ("Prefer the real implementation over a mock", `docs/testing.md`). Tools: `packages/test-support/llm-replay` (recorded sessions), `llm-mock-server` (scriptable Messages-compatible HTTP/SSE: resets, stalls, malformed chunks, 429, 5xx, tool calls), `experimental/llm-mock` (fixed reply), `agent-loop-testkit`, `MockAdapter` in ACP harness. Snapshot tests replay a recorded parent session plus child sessions (`snapshots/`, `docs/testing.md` Snapshot tier).
- Stress: `apps/web/stress-tests/reasoning-chunks.stress.ts` (`pnpm run test:web:stress`, opt-in). A test-owned `LlmAdapter` emits 100,000 reasoning deltas, 128 per 16 ms, externally paced, through the REAL Host + Gateway + browser (Playwright). A page-side `setInterval` heartbeat measures max main-thread delay and a scheduled click; both must be < 250 ms. Zero console warnings allowed.
- Benchmarks (`benchmarks/`, `pnpm run test:bench`, required PR gate): synthetic corpora, fresh child process per sample, 5 samples, median budgets, peak RSS, 2x CI time scale + 1.25x headroom, one automatic rerun, source-constant budgets (no env override). Relevant: `session-corpus` (3,000-session list, 1,000-session search/fork, 5,300 header-only startup; asserts at most one `readdir` per dir), `agent-continuation` (100 turns + 800 reads; repeated discovery of inactive fork children), `active-stream-reconnect`, `long-session-browser`, `terminal-io`. `test:bench:memory 4g|8g` reruns under a swapless cgroup cap.
- Unit tests for concurrency: `packages/subagent/subagent/tests/{control,continuation,activation-policy,parked-wait,run-settlement}.spec.ts` (limit reached, cold resume at capacity, parked inbox).
- Not found: no test that runs 8+ concurrent root sessions with live streams at once; no event-loop-lag gate on the Host.

## 11. Ten most transferable techniques, ranked for us

1. **Cap sub-agents per tree with a slot pool that REJECTS (no queue), reserved before any await, released after cleanup.** (`activation.ts`, 20 lines.) Default 8; for us start at 3-4 and make it live-editable. Return a clear tool error to the model. Directly prevents the 4-sub-agent pile-up.
2. **Connection-wide byte-bounded downlink queue that pauses sources, not the socket** (`stream-server.ts` `backlogDrained`). One ordered queue across all sessions, `queuedBytes > cap` stops pulling from the producers. Pair with heartbeat and `bufferedAmount` read. Fixes UI freeze from 7-8 streams at once.
3. **Three-level UI publication policy (`none | animation-frame | immediate`) plus rAF-batched stores.** Streaming deltas never publish immediately and never trigger a full rebuild; coalesce across several frames (they wait 3 rAFs).
4. **Compact deltas at the source and persist only the compact form.** Merge consecutive same-block deltas into one record with timestamp gaps; reconnect sends one shared cached baseline per revision, not a replay.
5. **Write-behind event log with group commit.** Admit events synchronously into a buffer; flush on 200 ms or 256 events; `await setImmediate()` before each commit so multiple sessions share one transaction/fsync; SAVEPOINT per batch; failure pauses auto-writes and retains the batch; durability checkpoints (flush) only before model request / side-effecting tool / next step. Direct fit for our SQLite.
6. **Time-sliced cooperative yielding.** `performance.now()` deadline + `scheduler.yield()` between whole rows (16 ms slice), decode large reads in groups of 256 with `setImmediate`. Apply to session list, history load, anything that loops over rows.
7. **Cold sessions cost zero memory: list from header + projection cache, never open the body; UI reference counting (`refCount==0 && inflight==0`) releases; viewing a session does not activate an agent.** Cache of cold reads limited to 5.
8. **Heavy or blocking work off the main thread, with the caller queueing asynchronously meanwhile** (VACUUM worker; writers wait on a promise instead of SQLite's blocking busy handler). Plus: child process with heap cap, deadline and output cap for code execution.
9. **Bound every buffer and fan-out with a named, configurable cap**: process output tail + spill file, job ring 256 KiB, per-owner job limit, per-tool parallel calls (10), small I/O concurrency numbers (2-4), history page window. Fail loudly at limit with a message the model can act on.
10. **Crash-safe resume with a crash-loop guard.** Append synthetic closers for an interrupted turn under write ownership; auto-resume with `concurrency: 2` and `ask` instead of `resume` if the previous run died within 60 s of start; never auto-resume sub-agents; kernel file lock per session so a second process cannot corrupt a log; DB damage moves aside rather than blocks.

Also worth copying cheaply: depth stored in the persisted header and monotone (`depth.ts`); per-child serializer lock plus synchronous name reservation; the 100k-chunk paced-adapter stress test with a page-side heartbeat; benchmark discipline (fresh process, median, budgets in source, one rerun).

## 12. What NOT to copy

- **Single process for everything with a synchronous SQLite on the main thread.** It works for them because of small batches and yields; with 8 live streams plus 4 sub-agents it is exactly the freeze risk. If we can, run the DB writer in a worker (they only do it for VACUUM). They also have no event-loop-lag monitor; add one (`monitorEventLoopDelay`) rather than trusting yields.
- **No global cap on root sessions and no eviction of live agents** (IM README admits it). Whole live log stays in memory. Add an LRU/idle eviction of idle root agents ourselves.
- **Reject-only admission with no queue** works for sub-agents because of the deadlock argument, but for root prompts and LLM calls a short FIFO queue or rate limiter is better. They have no LLM-call concurrency or rate limit across sessions (found only per-stream idle timeout `streamIdleTimeoutMs 300000`).
- **Unbounded `ListenerBuffer` per subscriber** (`history/listener.ts`): a slow follower grows memory until the connection-level pause kicks in. Bound it or drop-to-baseline.
- **No per-child wall-clock, step or token budget.** Only depth and count. For crash-prone desktop use add per-child max steps / timeout.
- **Sessions cannot be deleted in the SQLite backend** (shared fork segments), and archive does not shrink the file. Their `synchronous=FULL` + 16 KiB pages + per-event zstd is a durability-over-speed choice (294 MB vs 187 MB for frames); take the batching, not necessarily FULL.
- **Cordis plugin framework, `.agents/notes` ceremony, 100% coverage gate, i18n triplicate docs, Windows-wine CI.** Heavy governance, not a concurrency technique.
- **No auto-restart of the Host**: they show a dialog and let the user restart. For our "crashes with 7-8 sessions" case an automatic supervised restart with a crash-loop guard (technique 10) is better than their manual flow.
- **Do not assume their Windows story**: locking uses a native addon (`@deepseek-ai/node-addon-system`) and Win32 semaphore code; Linux/macOS get the most coverage ("Fixtures replay on macOS/Linux").

## Key files index

- Slots and limits: `packages/subagent/subagent/src/{activation,index,manager,depth,child-agent}.ts`, `packages/subagent/subagent/README.md` (Activation capacity), `packages/subagent/tool-subagent/README.md`
- Streaming: `packages/api/gateway/src/stream-server.ts`, `packages/api/session-controller/src/{assistant-stream,list}.ts`, `packages/api/session-controller/src/history/listener.ts`, `packages/client/ui-conversation/src/client/conversation/assembly.ts`, `packages/client/store/src/client/index.ts`
- Persistence: `packages/session/session-persistence-sqlite/src/{sqlite,buffer,lease,cold,vacuum,worker}.ts` and its README, `docs/subsystems/persistence.md`, `packages/session/session-checkpoint-policy`
- Recovery: `packages/experimental/session-auto-resume/README.md`, `apps/desktop/src/{host-process,fatal-recovery,crash-report}.ts`
- Tests: `apps/web/stress-tests/reasoning-chunks.stress.ts`, `benchmarks/AGENTS.md`, `benchmarks/{session-corpus,agent-continuation,active-stream-reconnect}`, `docs/testing.md`, `packages/test-support/{llm-mock-server,llm-replay,agent-loop-testkit}`
- Rules worth reading: `docs/defensive-patterns/{general,conversation-and-session}.md`
