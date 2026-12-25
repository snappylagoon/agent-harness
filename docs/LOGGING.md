# Logging: the host log

The host writes one rotating JSON-lines file, `<data>/logs/host.log`, so a freeze or a slow call can be read after the fact. On Windows the desktop app's data folder is `%APPDATA%\com.agentharness.desktop`. The API is `packages/core/src/HostLog.ts` (`configureHostLog`, `hostLog`, `hostLogSpan`, `flushHostLog`). A log call never throws and never blocks; lines are buffered and written in one batch. A line is `{"t":"<ISO>","level":"warn","kind":"loop_lag","pid":1,...fields}`.

Rules: a kind is a row of `HostLogKind`, never a string at the call site; thresholds are rows of `HostLogThresholdMs`; fields hold ids, names and numbers, never a request body, a prompt, a tool argument or a secret. The file rotates at 5 MB and keeps 5 files.

## The files in `<data>/logs/`

| File | Written by | What it holds |
|---|---|---|
| `host.log` (and `.1` to `.4`) | `hostLog` | The events below |
| `sidecar.log` (and `.1`) | `serve` in `apps/agent-harness-api/src/Serve.ts` | Everything the sidecar writes to standard output and standard error (`console.log`, `console.error`, `process.stderr.write`). Default path; `--log-file <path>` or `AGENT_HARNESS_LOG_FILE` moves it. Rotated once at 5 MB |
| `sidecar-stderr.log` (and `.1`) | The Tauri shell, `src-tauri/src/managed_engine.rs` | The raw standard error of the managed engine process, also when the engine dies before it can write its own log. Rotated once at 5 MB. The stdout reader of the shell skips a line over 16 KB and keeps draining |

## What is logged

| Kind | Level | When | Fields |
|---|---|---|---|
| `host_start` | info | The server listens | `version`, `dataDir`, `port` |
| `host_stop` | info | The server has stopped (`stop()` or `POST /api/v1/harness/shutdown`) | `version` |
| `crash` | error | `unhandledRejection` or `uncaughtException` (the log is flushed; after an exception the process exits with code 1) | `source`, `error` with its stack |
| `loop_lag` | warn | The event loop was late by more than `HostLogThresholdMs.LoopLag` (checked every 100 ms) | `driftMs`, `inFlight`, `ops` (the oldest in-flight requests: `op`, `ms`), `syncRunning` (a blocking call still running: `label`, `runningMs`), `syncRecent` (blocking calls of 100 ms or more that ended inside the lag: `label`, `ms`). A blocking call is wrapped in `syncCall(label, run)` (`packages/core/src/SyncCalls.ts`) |
| `loop_stall` | warn | The stall watchdog (a worker thread, heartbeat every 250 ms) saw the main loop late by more than 2000 ms. The watchdog thread writes the line, so it appears even while the main loop is blocked | `lateMs`, `thresholdMs`, `syncRunning` (the blocking call still running: `label`, `runningMs`), `syncLabel` (its label) |
| `lease_wait` | warn | A unit waited `HostLogThresholdMs.LeaseWait` or more for the database lease, or gave up (`timeout`) | `unit`, `ms`, `outcome` (`granted` or `timeout`), `holder` (the label of the unit that held the lease), `sqlMs`, `awaitMs` of the holder so far |
| `lease_held` | warn | A unit held the lease for `HostLogThresholdMs.LeaseHeld` or more (`still_held` while it runs, `released` at the end) | `unit`, `ms`, `outcome`, `holder`, `sqlMs` (time inside SQL statements), `awaitMs` (time awaiting other work while it held the lease) |
| `journal_retry` | warn | A journal batch hit a lease timeout (the database was busy) and will be tried again after a wait; each try writes one line (see [AGENT_SESSIONS.md](AGENT_SESSIONS.md)) | `turnId`, `attempt`, `waitedMs`, `nextDelayMs`, `holder` (the label of the unit that held the lease) |
| `lease_across_external` | warn | External work (a git call) started while the current flow held the database lease; the lease is held for the whole call and every other unit waits. Strict mode throws `LeaseHeldAcrossExternalError` instead of logging (see [STORAGE.md](STORAGE.md)) | `holder` (label of the unit the flow holds), `what` (the work, for example `git status`), `stack` |
| `nested_lease` | warn | A unit asked for the database lease while its own flow already held it through another unit (the wait could never end). Strict mode throws instead of logging | `holder` (label of the unit the flow holds), `waiter` (label of the unit that asked), `stack` (of the waiter) |
| `upkeep` | info (`failed`: warn) | The idle upkeep ran one action on the writer connection under the lease label `upkeep` (see [STORAGE.md](STORAGE.md#upkeep-and-pragmas)) | `action` (`optimize`, `checkpoint_passive`, `checkpoint_truncate`), `ms`, `outcome` (`done`, `busy`, `failed`), and for a checkpoint `busy`, `log`, `checkpointed` |
| `memory` | info | Every 30 s | `rssMb`, `heapUsedMb`, `heapSize`, `objectCount`, `extraMemorySize` (JavaScriptCore `heapStats()`; sizes in bytes), `inFlight`, `runningJobs`, and the owner counters (`CounterName`, `packages/core/src/Counters.ts`; an owner registers a getter, several getters of one name are summed): `feedChannels`, `feedBufferedLines` (turn feed), `traceBufferedBytes`, `traceOpenWriters` (trace writers), `gitQueueDepth` (calls waiting in the git queues), `forgeQueueDepth` (calls waiting in the forge queue), `busSubscribers` (event bus), `forgeCacheHits`, `forgeCacheMisses` (forge cache reads served from the cache, and reads that needed a fetch), `busBuffered` (events published without a unit, waiting for the bus flush), `leaseAcquisitions` (write and read lease grants since the start), `hostEventsBuffered` (events held for `host.events` streams; each stream holds at most `HOST_EVENTS_CAP` = 1000: when a slow consumer is full, the oldest event is dropped and the next item carries `lagged: true` so the client resyncs) |
| `slow_request` | warn | A REST call (by its logical method, for example `sessions.list`), a model API route (`METHOD /path`) or a WebSocket call (`ws <method>`) took `HostLogThresholdMs.SlowRequest` or more | `op`, `ms`, `status`, `requestId` |
| `git_call` | warn | A git call took `HostLogThresholdMs.SlowGit` or more | `op`, `lane`, `cwd`, `ms` |
| `git_queue` | warn | A git call waited `HostLogThresholdMs.SlowGit` or more in its queue, or left the queue with a time-out (`timedOut`). `lane` is `default` or `snapshot` | `op`, `lane`, `waitMs`, `queued` |
| `client_event` | warn or error | The app reported something (see below) | `source: "app"`, `callerId`, `event`, `name`, `message`, `ms`, `status` |
| `notice` | info | The notification service decided what to do with an event for one person (`NoticeDecision`, `packages/notifications/src/Decision.ts`): `delivered`, `skipped_focused`, `skipped_disabled`, `skipped_unseen_duplicate` or `skipped_coalesced`. An event with no matching rule, or a replay, makes no line | `decision`, `kind`, `eventId`, `sessionId`, `personId`, and for `delivered` the window chosen for the toast and the sound (`osClientId`, `soundClientId`, null when none) |

The monitors are in `apps/agent-harness-api/src/Vitals.ts`; their timers are unref'd. Set `AGENT_HARNESS_HEAP_SNAPSHOT_MB` (a positive number, off when unset) to write one heap snapshot, once per process, to `<data>/logs/heap-<pid>-<time>.json` when the heap in use passes that size at a `memory` sample; a `notice` line with the path (or the error) follows. The in-flight table is `Requests.ts` (`RequestTracker`): one entry per request with its operation name and start time. Streams (SSE) and the WebSocket upgrade are not timed as requests.

## The client log

`client.log` is a method of the protocol (`POST /api/v1/harness/client-log`, scope `notifications:write`, at most 20 events a call). The app (`apps/agent-harness-app/src/lib/ClientReport.ts`) reports:

| `event` | Source |
|---|---|
| `longtask` | A `PerformanceObserver` entry of more than 200 ms |
| `error`, `unhandled_rejection` | The window `error` and `unhandledrejection` events (a short message, no content) |
| `slow_fetch` | A call that took 1 s or more to its headers |
| `failed_fetch` | A call that threw (an abort is not reported) or answered 500 or more |
| `resize_probe` | One report of `window.__resizeProbe.run` (docs/APP.md, "Resize probe"), at level info |
| `notice` | What the app did with an OS notice the server sent to this window, at level info. `name` is the `NoticeResult` (`apps/agent-harness-app/src/native/NoticeResult.ts`): `shown`, `skipped_stale` (the event was more than 30 s old), `permission_denied`, `unsupported` or `failed` (`message` has the error) |

Events are batched (2 s), rate limited to 20 a minute (the rest are dropped), clipped to 200 characters, and sent through the connection of `ClientProvider`. The wrapper never reports the `client-log` call itself. The event kinds are `ClientEventKind` in `@agent-harness/protocol`.

## Tests

`tests/api/Vitals.test.ts`, `tests/api/ServeLogFile.test.ts`, `tests/api/ClientLog.test.ts`, `tests/app/ClientReport.test.ts`; the stderr file and its rotation: `cargo test --lib stderr_log` in `apps/agent-harness-app/src-tauri`.
