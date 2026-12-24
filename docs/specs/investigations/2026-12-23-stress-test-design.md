# Stress test design: spam the real app with sessions and sub-agents

Status: design only. Nothing was built, started, stopped or edited. Read from `C:/Users/U005345/orca/agent-harness` at `dev` 637aede61.
Built 2026-12-24: S6 (`scripts/stress/{Scenarios,Ramp,Budgets,Search,Report}.ts`, `budgets.json`, `bun run stress:ramp` and `stress:soak`, `tests/scripts/StressScenarios.test.ts`, docs/STRESS.md; R9 not built). Built 2026-12-24: S7 (`scripts/stress/Ui.ts`, `--ui K`, `tests/scripts/StressUi.test.ts`, docs/STRESS.md). Built 2026-12-24: S5 (personas `reader`, `tabber`, `gitter`, `churner` in `scripts/stress/Persona.ts`; repo fixtures `scripts/stress/Fixtures.ts`; seeder `scripts/stress/Seed.ts`; docs/STRESS.md). Built 2026-12-23: S4 (`scripts/stress/{Spawn,Metrics,Driver,Persona,Stress}.ts`, `bun run stress`, docs/STRESS.md), S3 and S3b (`packages/plugin-providers/src/Stress.ts`, `StressScript.ts`, `tests/plugins/StressProvider.test.ts`, `StressScript.test.ts`; limits through the plugin option `limits` or `AGENT_HARNESS_STRESS_LIMITS`, see docs/PLUGINS.md). S2 profiles built 2026-12-23: `config/profiles/stress-mock/` and `stress-mock-wide/` (profile.yaml, model_labs.yaml, model_providers.yaml, plugins.yaml), guard `tests/guards/StressDoorOnlyInStressProfiles.test.ts`, docs/MODELS.md "Stress profiles".

Goal: many concurrent sessions and sub-agents on the real host (real SQLite, real git worktrees, real UI), a mock model, mock users, run isolated from the user's running app, with budgets and a breaking-point search.

## 0. Findings that shape the design

1. A parallel-instance launcher already exists: `bun run app:desktop:parallel -- --name <slug>` (`scripts/DesktopParallel.ts`, docs/APP.md "Parallel instances", tests `tests/scripts/DesktopParallel.test.ts`). It already gives its own data folder, identifier, window title, Vite port (14200 to 14999), tauri `--config` overlay, state folder `%LOCALAPPDATA%\agent-harness-parallel\<slug>` (`run.json`, `desktop.log`) and `--stop`. Build the stress runner on it. Do not write a second launcher.
2. A fake provider exists (`packages/plugin-providers/src/Fake.ts`, `ScriptedBinding`, model `fake:scripted`) but it is too small: it cycles a list of replies, emits the whole answer as one stream chunk (no deltas, no thinking), has a fixed `delayMs`, no failures, no per-session script. Extend it as a new provider (section 2).
3. The managed desktop keeps its engine port and launch token private to the window (docs/WEBVIEW2_TESTS.md; `managed_engine.rs:545` puts a per-launch `AGENT_HARNESS_LAUNCH_TOKEN` in the engine env). CDP attach is refused by design in every normal build (`lib.rs`, "Managed desktop browser environment refused"; "no bypass may be added"). So an external driver has no token and no CDP in the real desktop. Two honest routes follow (section 3): a headless host with a driver-owned token (broad load), and the real desktop with a stress-only door (full fidelity).
4. `PerfProbe.ts` reads `lag_ms|ms|max_ms|duration_ms|elapsed_ms|lagMs` from `host.log`, but `loop_lag` lines carry `driftMs` and `lease_wait` / `git_queue` carry `waitedMs` / `waitMs`. Its `loop_lag` summary was therefore empty. Fixed in step S1 (built): `PerfProbe` now digests through `scripts/stress/HostLogTail.ts`, which reads `driftMs`, `waitedMs` and `waitMs`.
5. `ErrorBoundary` (`apps/agent-harness-app/src/lib/ErrorBoundary.tsx`) only `console.error`s. A React render crash is not reported to the host (`ClientReport.ts` reports window `error`, `unhandledrejection`, long tasks, slow and failed fetches; React boundaries swallow render errors before `window.onerror`). Detect crashes by DOM text, not by the log.
6. The client reporter is capped at 20 events per minute (`MAX_PER_MINUTE`), so `client_event` long-task counts in `host.log` undercount under load. Measure UI long tasks in-page.
7. Sub-agent limits that bound any load: 3 running delegates per chat (`limits.maxRunningDelegates`), 4 model streams open in the host (`packages/agent/src/Slots.ts`), 20 waiting delegates per chat then `delegate_cap_reached` (docs/JOBS_AND_SUBAGENT_SESSIONS.md). With a mock model, host-wide concurrency is capped by the 4 streams, so mock latency decides queue depth. The stress run must also run a profile with the cap raised, or the host never gets past 4 live turns.

## 1. Isolation

### 1.1 What makes two instances clash, and the fix

| Resource | Default (user's app) | Clash? | Stress instance | Where set / verified |
|---|---|---|---|---|
| App data dir (agent.db, logs/, gateway/, traces/, workspaces/, tool-output/, projects/, hook-sounds/, ui-plugins/, managed-desktop/, webview/) | `%APPDATA%\com.agentharness.desktop` | yes | `%APPDATA%\com.agentharness.desktop-stress` | `AGENT_HARNESS_DATA_DIR`; `lib.rs data_dir()` l.105, webview profile `data.join("webview")` l.327, `hook_audio.rs` l.93, `Serve.ts` l.172/199/282 (traces, files, sidecar.log all derive from it) |
| Tauri identifier | `com.agentharness.desktop` | yes (WebView2 profile, updater id) | `com.agentharness.desktop-stress` | `tauriConfigOverride()` in `DesktopParallel.ts` via `--config` |
| Single-instance plugin | none | no | none | `Cargo.toml` has no `single-instance`; docs/APP.md "the app has no single-instance lock" |
| Sidecar/host port | `--port 0` (random) | no | random | `Serve.ts` usage; listening line `{"event":"listening","port":N}` |
| WebSocket | same port as host (`WS_PATH`) | no | same | docs/API_SERVER.md |
| Launch token | random per launch | no | random (private) | `managed_engine.rs:545` |
| Lockfile / pid | `managed-desktop/deployment/native-desktop-registration.json`, `owner.lock` under the data dir | only if data dir shared | own data dir, own registration | `StopStaleDesktop.ts clearStaleRegistration`, `supervisor.rs:438` |
| Managed bundle (engine, owner.exe, outer) | `<checkout>/apps/agent-harness-app/src-tauri/target/debug/managed/<hash>` and `src-tauri/resources/managed/<dir>` | yes if same checkout (locked exe, shared `target`) | a separate worktree has its own `target` | docs/APP.md "Not per instance, on purpose: the cargo target folder" |
| Vite dev port | 1420 | yes | free port 14200 to 14999, baked into engine + devCsp + `main_origin_allowed` | `AGENT_HARNESS_DEV_PORT`, `DevPort.ts`, `lib.rs` l.46 to 54 |
| Keychain / secret store | none in the shell (no `keyring` in `Cargo.toml`); secrets are DB rows encrypted with `AGENT_HARNESS_MASTER_KEY` | no | inside the data dir DB | `plugin-secrets/src/crypto/MasterKey.ts` |
| Hook sounds | `<data>/hook-sounds/<kind>/current.json` | only if data dir shared | own data dir | `hook_audio.rs` |
| `local/` profile folder | `local/profiles/<name>` of the checkout | build-time only, read-only | profile `stress-mock` (new) in the stress worktree | `ModelSource.ts profileDir()` |
| Model profile | `AGENT_HARNESS_MODEL_PROFILE` (user's, baked at build) | baked into the managed engine per build | `stress-mock` | `ModelSource.ts`, `BuildManagedDesktop.ts` forwards it |
| Process kill by checkout root | `StopStaleDesktop.stopStaleDesktop(root)`, `local/scripts/desktop-stop.ts` | **yes, dangerous** | never run from the user's checkout | see 1.2 |

### 1.2 The one real hazard: kill scope is the checkout, not the instance

`DesktopParallel --stop` ends the instance pid tree and then calls `stopStaleDesktop(record.root)`, which kills every `agent-harness-app.exe`, engine, owner and Vite process whose path lies under that checkout root. If the user's app runs from the checkout the stress runner is started from, `--stop` kills the user's app. `DesktopParallel.start()` only refuses when another parallel record has the same root; it does not look for a non-parallel app of the same checkout.

Rules for the design:

- Always run the stress instance from a dedicated worktree, for example `C:/Users/U005345/orca/agent-harness-worktrees/stress` (the creating-worktrees skill rule: `<parent>/<project>-worktrees/<slug>`). It then has its own `src-tauri/target` (own `managed/<hash>` bundle, own locked exe) and its kill scope cannot reach the user's processes.
- Built (step x0): `stopInstanceProcesses` and `instanceProcessesOf` in `scripts/StopStaleDesktop.ts` (pid tree through `parentId` plus a data-dir needle with a trailing boundary); `assertIsolated`, `findForeignApp` and the `--check` flag in `scripts/DesktopParallel.ts`; `stop()` no longer calls `stopStaleDesktop`. Tests use fake process lists.
- Smallest code change S0 (about 25 lines, `scripts/DesktopParallel.ts`): in `start()` and `stop()`, before doing anything, call `listRunning()` + `staleOf(..., ROOT)`. If an `agent-harness-app.exe` of this root is running and its pid is not the pid in a `run.json` of any parallel record, refuse with `this checkout runs a non-parallel app; use another worktree`. In `stop()`, kill only the pids that are descendants of `record.pid` plus processes whose command line contains the instance data dir (the same needle `PerfProbe.discoverPort` already uses), and drop the `stopStaleDesktop(record.root)` call for stress instances. Add a test to `tests/scripts/DesktopParallel.test.ts`.
- Add a dry-run assertion in the stress runner: print the instance data dir, state dir, vite port, identifier and worktree path, and refuse if any equals `%APPDATA%\com.agentharness.desktop`, port 1420, or the main checkout path.

### 1.3 Exact commands

Prepare once (PowerShell, from the main checkout; this only creates a worktree and does not touch the running app):

```
git -C C:/Users/U005345/orca/agent-harness worktree add C:/Users/U005345/orca/agent-harness-worktrees/stress -b stress/mock-load dev
```

Start (from the stress worktree; the wrapper below does the same with the stress profile and budgets):

```
cd C:/Users/U005345/orca/agent-harness-worktrees/stress
bun install
$env:AGENT_HARNESS_MODEL_PROFILE = "stress-mock"
bun run app:desktop:parallel -- --name stress --model-profile stress-mock --dry-run   # review the plan
bun run app:desktop:parallel -- --name stress --model-profile stress-mock
```

Wrapper (built in step x8, `scripts/stress/App.ts`): `bun run stress:app -- --name stress [--duration S] [--no-nice] [--keep] [--stop] [--dry-run] [--probe-every S] [--sample-every S] [--ready-timeout-min M] [--no-uia] [--model-profile NAME]`. It asserts the worktree and the isolation rules above, takes the stress run lock, runs `DesktopParallel --model-profile stress-mock` as a child process, samples the process tree per class, probes the window with UI Automation and then stops only that instance. It does not drive load yet: the driver token file `<data>/stress/driver.json` is only checked for (pending live gate). See docs/STRESS.md, "Full desktop".

Stop only this instance: `bun run app:desktop:parallel -- --name stress --stop` (after S0). The state folder `%LOCALAPPDATA%\agent-harness-parallel\stress\run.json` holds the pid; the wrapper also installs a `finally` that stops it and removes only `<APPDATA>\com.agentharness.desktop-stress` when `--clean` is given.

### 1.4 Lightweight variant that needs no Rust build (breadth mode)

For fast iteration and CI, run the host without the shell, exactly as golden steps do (`scripts/golden/Steps.ts isolationEnv`, `scripts/golden/SpawnSidecar.ts launchToken/parseListening/makeStopper`, `tests/golden/host/Sidecar.golden.test.ts`):

```
AGENT_HARNESS_LAUNCH_TOKEN=agha_launch_<43 chars>   # chosen by the driver
AGENT_HARNESS_DATA_DIR=<tmp>/data  AGENT_HARNESS_FILES_DIR=<tmp>/files
AGENT_HARNESS_TRACE_DIR=<tmp>/trace  AGENT_HARNESS_WORKSPACES_DIR=<tmp>/workspaces
AGENT_HARNESS_PROJECTS_DIR=<tmp>/projects  AGENT_HARNESS_MODEL_PROFILE=stress-mock
bun apps/agent-harness-api/src/Sidecar.ts --port 0 --data <tmp>/data   # prints {"event":"listening","port":N}
```

The driver knows the token and the port, so it needs no stress door. It is the same host code, SQLite and git; it lacks Tauri, WebView2 and the managed supervisor. The UI is then served by `bun run --cwd apps/agent-harness-app dev` on a free port and opened in Edge by Playwright as `http://localhost:<vite>/?api=http://127.0.0.1:<port>&token=<token>` (browser mode, `connection/Plan.ts planConnection`; `tests/e2e/ChatOpen.browser.ts` is prior art for Edge + `playwright-core`). Use full desktop mode for the final soak and the pre-release run; use breadth mode for ramps and in the gated tier.

### 1.5 The driver token in full desktop mode

The managed engine scrubs its env (`env_clear` in `selfedit/ManagedDesktopOuter.rs`; `managed_engine.rs` builds the engine env explicitly), so the driver cannot choose the launch token and the `auth` static row needs `AGENT_HARNESS_TOKEN_PEPPER` which is not passed. Smallest change S2: a `stress-mock` profile plugin (`config/profiles/stress-mock/plugins.yaml` row, module in the shipped bundle) that, only when the profile is active, mints a long random token at engine start, writes `<data>/stress/driver.json` `{port, token}` (file in the instance's own data dir, mode user-only), and registers it as a second `auth` principal with caller kind `service`. No env var, no change to the shell, absent from every other profile. The driver reads that file. Never print the token; the runner redacts it in logs.

## 2. Mock model: provider `stress`

### 2.1 How models are defined (where to hook)

- Catalogue files: `config/model_providers.yaml`, `config/model_labs.yaml`; per profile in `config/profiles/<name>/` or `local/profiles/<name>/` (local wins), selected at build time by `AGENT_HARNESS_MODEL_PROFILE` (`apps/agent-harness-app/scripts/ModelSource.ts`: `modelSource`, `profilePluginsSource`, `profileDefaultModel`, `profileOperationModels`). `profile.yaml` has `default_model` and optional `operation_models`; the default is verified against the profile's offerings, so the profile's `model_providers.yaml` must list the offering.
- Runtime binding: a plugin row registers `ctx.providers.register(id, bindingEntry(provider, () => binding))` and `ctx.models.register(...)`, as `Fake.ts` does (`protocol: "fake"`). A binding implements `generate` and `stream` (`IAiBinding`, `ChatStreamItem` chunks or an `aiCallError`).
- Local modules: `@local/<profile>/<File>` bundled by the `scripts/BuildSidecar.ts` hook (docs/LOCAL_EXTENSIONS.md). A tracked module must instead be listed in `apps/agent-harness-api/src/Modules.ts BUNDLED_MODULES` (docs/BUNDLE_CONTRACT.md; use the `bundle-safety` skill checklist, a bare `import.meta.dir` or `new Worker` breaks in the compiled engine).
- Existing prior art to reuse: `ScriptedChat.ts` (`scriptedChatChunks`, `scriptedChatResult`), `Fake.ts ScriptedReplySchema` (text, tools, usage, delayMs), `tests/support/ToolCallProvider.ts`, `tests/support/ScriptedModel.ts`, `tests/support/LongSession.ts` (seeds long transcripts directly into storage).

### 2.2 Design

New files:

- `packages/plugin-providers/src/Stress.ts`: plugin `provider-stress`, protocol `stress`, models `stress:mock`, `stress:mock-fast`, `stress:mock-slow`. Shipped (tracked) so the guards and docs checks see it; mounted only by the profile `plugins.yaml`, `enabled` nowhere else.
- `packages/plugin-providers/src/StressScript.ts`: pure script engine (no I/O), table-tested.
- `config/profiles/stress-mock/{profile.yaml,model_labs.yaml,model_providers.yaml,plugins.yaml}`: default_model `stress:mock`; the provider row declares `max_completion_tokens`, context 200000, and `supported_parameters: [tools, tool_choice]`; `plugins.yaml` mounts the provider and the S2 door. A second tracked profile `stress-mock-wide` sets the delegate and stream limits high (`limits.maxRunningDelegates: 64`, model streams 64) so the host, not the slot cap, is the bottleneck. Check where those limits are configured (`packages/agent/src/Slots.ts` options, `createHost`) and expose them as plugin options of the profile; if there is no option, S3b adds `AGENT_HARNESS_STRESS_LIMITS` read only by the stress plugin.

Selecting it: `AGENT_HARNESS_MODEL_PROFILE=stress-mock` at build (the profile is baked into the managed engine, so a stress build is a distinct build; this is why it lives in its own worktree) and, per session, `settings.model = "stress:mock"`. In breadth mode no rebuild is needed: the profile is read when the sidecar starts from source.

Script selection (per session, deterministic, no globals):

1. The first user message may start with a control line `@stress {json}` (also in sub-agent task text, so the lead's scripted delegate call can pass the script down); or
2. the session metadata `stress_script` (set with `sessions.create`/`settings.update` by the driver); or
3. a default named script by hash of `session_id` (reproducible mix).

Script step grammar (one reply per model call; `then` picks what follows after tool results come back):

```
{ latency: { kind: "fixed"|"uniform"|"lognormal", ms|min|max|mu|sigma, firstTokenMs },
  stream: { deltaChars: 24, deltaMs: 15, jitter: 0.3 },       // many small chunks, not one
  thinking: { chars: 800, signature: true },                   // reasoning_details / thinking block
  text: "…" | { gen: "lorem", chars: 20000 },
  tools: [ { name: "file_read", input: {...} }, { name: "bash", input: {...} },
           { name: "agent_builder", input: { task: "@stress {...}" } },    // sub-agent spawn
           { name: "ask_user_question", input: {...} } ],     // question; approvals come from tools needing them
  usage: { input, output },
  fault: { kind: "http_429"|"http_500"|"validation"|"stream_cut"|"truncated_args"|"hang"|"slow_drip",
           at: "before_first_chunk"|"mid_text"|"mid_tool_args", p: 0.05 },
  bigOutput: { toolResultKb: 512 } }
```

Mapping of faults to the real error surface (so retry paths are exercised, `AiCallErrorKind` in `packages/core/src/Errors.ts`, codes in `ErrorCodes.ts`):

| Fault | Emission |
|---|---|
| 429 | `aiCallError({ kind: Throttle, code: RateLimited, retryable: true })` as first stream item |
| 500 / transport | `kind: Transport, code: FakeDown (rename StressDown), retryable: true` |
| Bedrock ValidationException | `kind: Request, retryable: false`, message `ValidationException: …` (the app must show it, not freeze) |
| stream cut | yield some chunks, then end the generator without a finish chunk |
| cut-off tool-call arguments | tool_calls delta with truncated JSON (matches commit 53a736d21 "Treat cut-off tool-call arguments as truncation") |
| hang | never resolve until the `AbortSignal` fires (proves cancel and timeouts free their slot) |
| slow drip | one chunk per 2 s (proves the UI does not block on a long stream) |
| content filter | `kind: ContentFilter` |

Rules for the mock: honour `AbortSignal` everywhere (a leaked timer is itself a leak the test would blame on the host), seeded PRNG (`seed` in the script, default hash of session id) so a failure replays, no network, zero cost, cap on generated bytes, record per-call counters (`calls`, `activeStreams`, `maxActiveStreams`) exposed through a stress-only counter in `<data>/stress/mock-stats.json`, flushed every second, so the report can show model concurrency without the host's own logs.

Named scripts for the ramps: `chat_short` (one reply 200 chars, thinking 300), `chat_stream_long` (20 kB in 15 ms deltas), `tools_mix` (file_read, bash echo, file_write, grep, then a final answer), `fanout_N` (N `agent_builder` / `agent_explorer` calls in one reply, each child on `chat_short`; tool name is `agent_<catalog id>`, docs/AGENTS.md), `ask_then_answer` (`ask_user_question`), `approval_bash` (a bash command that needs approval, then one that does not), `deep_nest` (a child that spawns a child up to the depth limit), `fail_mix` (p=0.1 of each fault), `big_tool_output` (512 kB to 5 MB tool results, `tool-output/` spill), `git_heavy` (bash `git status`, `git log`, `git diff` in the bound workspace).

Cost and safety: no network, no credentials, no `AWS_*` needed. The profile must not list any provider with `credential_ref`, so a mis-selected build cannot spend money.

## 3. Mock users and driver

### 3.1 API surface

REST is `POST|GET /api/v1/harness/...` per method (`packages/protocol/src/methods/*.ts`, one file per group; docs/API_SERVER.md, docs/PROTOCOL.md). The typed client is `apps/agent-harness-client-sdk` (`createClient({ baseUrl, token })` in `Rest.ts`; WebSocket in `Socket.ts` with `ReconnectOptions`). Methods the driver needs (wire names):

| Action | Method |
|---|---|
| projects, repos, workspaces | `projects.create/add`, `projects.repos.add`, `projects.workspaces.create/list/status/remove` |
| sessions | `sessions.create` (with `project`, `workspace`), `.list`, `.get`, `.delete`, `.transcript`, `.children`, `.delegates`, `.attention`, `.mark_seen`, `.settings.update` |
| turns | `turns.start` (`stream: true/false`), `turns.follow` (subscription), `turns.cancel`, `turns.steer`, `turns.get`, `turns.list` |
| queue | `turns.queue.list/move/promote/withdraw`, `turns.queue.edit.begin/commit/cancel` (start a turn on a busy session = queue entry) |
| questions | `turns.answer` (the held question has its own ask id, commit 6cdbd1f10; answer of the wrong kind is refused, so the driver must also test that refusal) |
| approvals | `approvals.list/inbox/waiting/claim/release/answer`, `approvals.watch` |
| jobs / sub-agents | `jobs.list/get/cancel`, `jobs.watch`, `sessions.delegates` |
| events | `host.events`, `sessions.watch`, WebSocket `WS_PATH` |
| host health | `GET /healthz`, `host.doctor`, `client.log` |

Driver implementation: `scripts/stress/Driver.ts` (Bun). One `Persona` per mock user, each a small explicit state machine (idle, sending, waiting_for_turn, answering, reading, deleting) driven by a seeded RNG, per AGENTS.md "state machines, events". Personas:

- `typist`: create session, send a message, follow the turn to the end, repeat (think time 0.5 to 5 s).
- `spammer`: send N messages without waiting (queue growth), `turns.queue.withdraw` random entries, `queue.move`, `queue.edit.*`, cancel mid-turn.
- `fanout`: send `fanout_N`, watch `jobs.watch`, cancel half of the children, answer one question, approve one.
- `answerer`: poll `approvals.inbox` and `turns.answer`, answer after a random delay, sometimes with the wrong kind (expect refusal), sometimes twice (expect idempotent refusal).
- `reader`: opens many sessions: `sessions.transcript` on 1k to 10k message sessions, `sessions.list` paging, search.
- `tabber`: opens 3 to 30 `turns.follow` / `sessions.watch` streams and drops them abruptly (socket kill, no close frame), reconnects with the cursor (gap marker path, `asGap` in `Client.ts`).
- `gitter`: `projects.workspaces.create/status(refresh)/remove` on repos of 1k to 20k files, 1 to 10 workspaces per project, polling `workspaces.status` every 1 s (the workspace list polling).
- `churner`: create and delete sessions in a loop (cascade deletes, orphan rows).

Long transcripts: seed through the host's own API where practical (a `@stress` script of 1000 turns with `tools_mix` is slow but real). For 1k to 10k messages use a seeding mode that inserts rows with the storage layer the way `tests/support/LongSession.ts seedLongSession` does, into the instance's DB while the host is stopped, then start the host. Document both; the seeded path is the default for the ramp, the real path for one run to check they agree.

### 3.2 Real UI driving

- Breadth mode: Playwright (`playwright-core`, Edge channel, as `tests/e2e/ChatOpen.browser.ts`) opens K pages (K = 1, 2, 4, 8) on the stress Vite URL with `?api&token`. Each page runs one UI persona: open a session, type and send via the composer, switch tabs and panes, open the sub-agent tree, scroll long transcripts. Per page, in-page probes injected with `addInitScript`: `PerformanceObserver('longtask')`, a `requestAnimationFrame` frame-time ring (p50, p95, p99, max), `performance.memory.usedJSHeapSize` (Chromium), count of DOM nodes, the existing `window.__freezeProbe` (`apps/agent-harness-app/src/lib/FreezeProbe.ts`, verdict rules `inert_on`, `long_task`, `turn_end_requests`), and a watcher for the failure screens.
- Failure screens to detect (selectors by role and text, not by class):
  1. Error boundary "The app stopped working" (`lib/ErrorBoundary.tsx`, root boundary in `main.tsx`; buttons Reload, Start without plugins).
  2. Navigation screen with role `alert`, "The workspace could not be loaded." or "This session or project no longer exists." and buttons Retry and Open Chats (`layout/Shell.tsx` l.69, `NavigationPhase.Failed|Missing` in `features/navigation/Controller.ts`).
  3. Boot failure "The engine did not start" with "Try again" (`Boot.tsx`), and the restart overlay `[data-native-restart-overlay]` stuck for more than the budget.
  4. Plugin-page placeholders "The page of plugin ... stopped working" (`Shell.tsx`) and slot placeholders (`slots/Slot.tsx`, `EntryPlaceholder crashed`).
  Any hit fails the run with a screenshot, the page console log and the host.log window around the time.
- Full desktop mode: there is no CDP and no token. Use UI Automation (`scripts/browser-live/Drive.ps1`, `tests/e2e/support/Uia.ts`, the `PluginData.webview2.ts` spec as model) for a few scripted actions and for a screenshot-and-text check of the same failure screens, run at a low rate (the UIA route is slow). The heavy load still comes from the HTTP/WebSocket driver using the S2 token, so the real window renders the same sessions the driver is hammering; the UIA probe samples "does the window answer a click within 2 s" every 30 s and records process RSS of `agent-harness-app.exe` and `msedgewebview2.exe` children by command-line needle (the data dir), as `PerfProbe.discoverPort` does.

What causes the Retry / Open Chats screen (item 2): `Controller.ts` ends a workspace lookup in `Failed` when `resolveSession` / `prepareProject` rejects, including the 15 s guard "Workspace lookup timed out; retry to continue." (l.111, 132, 164), and in `Missing` on `session_not_found` or `ProjectNotFound`. Under load it is reached through a host that answers a session or project read slower than 15 s (lease wait up to the 15 s lease timeout, event-loop lag, SQLite busy), or a session deleted by the `churner` persona while a tab is open. The error-boundary screen (item 1) comes from an exception during render: a malformed or huge transcript row, an unknown event kind (`ignoreUnknown`), a null where a view expected a value after a partial `sessions.watch` update, a stale cache entry after delete, or a plugin UI module throwing. Item 3 comes from a host that is dead or not reachable at boot or after `host.restarting`.

### 3.3 Scenario ramps

Each scenario is a table row in `scripts/stress/scenarios.ts` (name, personas with counts, script mix, duration, ramp, expected budgets). A step holds for a plateau (default 90 s after warm-up 30 s), then the next step starts without restarting the host (so leaks accumulate; one variant restarts per step for isolation).

| Id | Shape | Steps |
|---|---|---|
| R1 concurrent sessions | `typist` x N on `chat_stream_long` | N = 1, 2, 4, 8, 16, 32, 64, 128 |
| R2 sub-agent fan-out | `fanout` x M leads, each spawns F children | (M,F) = (1,3), (1,20), (4,10), (16,10), (32,20), plus `deep_nest` |
| R3 message spam | `spammer` x S | S = 1, 4, 16, 64 sessions, 20 messages each without waiting; queue withdraw/move/edit at 5 per second |
| R4 queue/delete spam | `spammer` + `churner` on the same sessions | delete a session with a running turn, running children, a held question, an open approval; expect clean cancel and no orphan job |
| R5 poll storm | `gitter` x P + `reader` x Q | workspace status polling at 1 s with P = 4 to 64 projects, 1 to 10 workspaces each |
| R6 questions and approvals | `answerer` + `fanout` with `ask_then_answer`, `approval_bash` | 50 held asks, 50 pending approvals at once, answered in random order and after 0 to 60 s |
| R7 long transcripts | `reader` on seeded sessions | 1k, 2k, 5k, 10k messages; 1 to 8 sessions open at once; transcript fetch, scroll, tab switch |
| R8 sockets | `tabber` | 50, 200, 1000 websocket/SSE subscribers, abrupt drops at 1 per second, reconnect with cursor |
| R9 faults | `typist` with `fail_mix` | p of fault 0.05, 0.2, 0.5; hangs and cancels; check no stuck turn, no stuck slot, UI shows the error |
| R10 git heavy | `gitter` + `tools_mix` bash git | repos with 1k, 20k files; 10 concurrent worktree creates and removes; `git_queue` stays bounded |
| R11 soak | a mixed profile at 50 percent of the breaking point | 1 h (nightly 8 h), constant load; leak slope, no restart |
| R12 UI under load | R1 at N = 16 plus K UI pages | K = 1, 4, 8; frame time and failure screens |

## 4. Measurement and pass/fail

### 4.1 Sources

| Source | What | How |
|---|---|---|
| `<data>/logs/host.log` (JSON lines, `packages/core/src/HostLog.ts`; rotates at 5 MB x 5 files, so tail it live, do not read at the end) | `loop_lag` (`driftMs`, `inFlight`, `ops`; written above 200 ms, tick 100 ms in `Vitals.ts`), `lease_wait` (`waitedMs`, `outcome`: granted, timeout, settle_timeout, `holder`), `lease_held` (`ms`), `slow_transaction` (`ms`, `label`, `statements`; above 200 ms), `sql_busy` (`phase`, `retries`, `waitedMs`, `outcome`: begun, gave_up, abandoned), `git_queue` (`waitMs`, `queued`, `timedOut`), `slow_request` (`op`, `ms`, `status`; above 500 ms), `memory` (`rssMb`, `heapUsedMb`, `inFlight`, `runningJobs` every 30 s), `child_spawn/child_exit/slow_child`, `job_start/job_end`, `crash`, `client_event` | a tailer (`scripts/stress/HostLogTail.ts`) that follows rotation by inode/size and keeps raw lines for the report; replaces the `driftMs`-blind digest in `PerfProbe.ts` (fix the field list there too, step S1) |
| Host process | RSS, handle count, thread count, CPU of the engine pid and its children | `Get-Process` / `Get-CimInstance` every 5 s, found by data-dir needle |
| Webview | RSS of `msedgewebview2.exe` children of the app, window responsiveness probe | same needle; UIA click-latency probe |
| SQLite | DB size, WAL size, row counts of `sessions`, `session_turns`, `session_messages`, jobs | read-only open of `<data>/agent.db` every 30 s (the PluginData spec already reads it read-only) |
| Mock | active streams, calls, faults injected | `<data>/stress/mock-stats.json` |
| Driver | per-op latency (p50, p95, p99, max), error rate by code, time from `turns.start` to first delta and to end, queue depth, orphan checks | histograms in `scripts/stress/Metrics.ts` |
| Browser pages | frame time p95/p99, long-task count and max, JS heap, DOM node count, failure-screen hits | in-page probes |
| Disk | data dir size, `tool-output/` and `traces/` growth, worktree count under `projects/` and `workspaces/` | `du`-style walk every 60 s |

### 4.2 Budgets (defaults; tuned after the first baseline, stored in `scripts/stress/budgets.json`, each with `level: block|warn`)

| Metric | Budget |
|---|---|
| host `loop_lag` | no line above 1000 ms; p99 of `driftMs` below 200 ms at or below the plateau load; lines per minute below 5 |
| `lease_wait` | no `outcome: timeout` or `settle_timeout` ever (blocks); `waitedMs` max below 2000 |
| `lease_held` | max below 5000 ms |
| `slow_transaction` | p99 `ms` below 500; count per minute below 20 |
| `sql_busy` | 0 with `outcome: gave_up` or `abandoned`; `retries` max below 10 |
| `git_queue` | 0 with `timedOut`; `waitMs` p99 below 3000; `queued` below 50 |
| `slow_request` | p99 `ms` below 1500; read methods (`sessions.list`, `sessions.get`, `workspaces.status`) p95 below 300 ms measured by the driver |
| `crash` | 0 |
| host RSS | below 2.0 GB at the top plateau; growth slope at idle (after load stops and 2 min settle) below 20 MB per hour, measured as a linear fit of `heapUsedMb` over a 30 min idle tail after a forced GC window (soak only) |
| webview RSS | below 1.5 GB; slope below 30 MB per hour while idle |
| handles and threads | after load stops, return within 10 percent of the pre-load value within 5 min (leak check for sockets, children, worktrees) |
| leaks of state | after the run: 0 running jobs, 0 pending approvals owned by deleted sessions, 0 turns in a non-terminal state, 0 `child_spawn` without `child_exit`, worktree dirs equal DB rows |
| turn latency | `turns.start` to first delta below mock first-token latency + 500 ms at the plateau; end of every turn within script time + 2 s x queue factor |
| UI | 0 failure-screen hits (blocks); frame time p95 below 50 ms, p99 below 100 ms; long tasks above 200 ms below 5 per minute per page; max long task below 1000 ms (the same rule as `FreezeProbe.verdict`); JS heap slope below 20 MB per hour |
| API | error rate below 0.5 percent excluding injected faults; every injected fault surfaces as a visible error and the session stays usable |
| fairness | a probe session (`typist` with one message per 10 s) sees p95 below 2 x its unloaded latency while N others run |

Define "idle slope" precisely so the number is not noise: stop all personas, wait 2 min, sample `memory` lines for 30 min, drop the first 5 min, fit a line, report MB per hour and the 95 percent interval; fail only when the lower bound exceeds the budget.

### 4.3 Report

`scripts/stress/Report.ts` writes `docs/specs/reports/<date>-stress-<name>.md` (existing style: title, run facts, what could not be run, tables) and `work/stress/<run>/` (raw: `host.log` copy, driver histograms JSON, process samples CSV, screenshots, `report.json`). Header: commit sha, worktree, profile, host version, machine (CPU, RAM, disk), data-dir path, run duration, verdict. Body: one table per scenario step (N, ops/s, latency percentiles, each budget with value and PASS/WARN/FAIL), a timeline plot per run as an ASCII sparkline or a linked CSV, the first violated budget with the 60 log lines around it, the top 10 `slow_transaction` labels, the top `lease_wait` holders, the leak table, the UI table, and "how to reproduce" (the seed and the exact command). The report states the breaking point and the first resource that broke. Guard: `docs/specs/README.md` index row added by the runner's `--index` step or by hand (docs:check requires it); the evidence gate is not involved (no prompt text changes).

### 4.4 Breaking-point search

Per scenario family, an adaptive search: start at the lowest step, double while all `block` budgets pass, on the first failure bisect between the last pass and the first failure (3 bisections), repeat the boundary step twice more to confirm (flaky boundary is reported as a band, not a point). Stop conditions: a `crash`, a host unresponsive for 30 s (`/healthz` fails 3 times), disk below 5 GB, or the wall limit. Output: "breaks at N = 48 sessions: lease_wait timeout, holder `turn:start`", plus the largest passing N. Each step prints a line per 10 s with elapsed seconds (AGENTS.md "visible progress"), carries an internal timeout and prints `STALE: <step>`, and the runner is run in the background with a log (never a foreground wait). Only processes the runner started are stopped (it records pids; AGENTS.md "clean up what you start"; named `agent-harness-stress-<id>`).

### 4.5 How it fits `bun run golden`

Do not add the ramp to the default gate. Add one small golden step and keep the rest as a separate opt-in command.

- Built as G68 (G66 and G67 were taken), app tier, advisory; warn rows only print; no fault mix (R9 not built). Design text: `G66-stress-smoke`, tier `offline` (no model, no cost), lane `alone`, 3 minutes: breadth mode, 8 sessions x 2 fan-out x 1 fault each, one UI page, strict budgets only for the `block` rows (no crash, no lease timeout, no failure screen, no orphan job, no leak at the end). Register in the golden manifest (`tests/golden/support/Manifest.ts` style) and `scripts/golden/path-map.json` for paths `packages/plugin-providers/src/Stress*.ts`, `scripts/stress/**`, `packages/storage/**`, `packages/agent/src/{Slots,Jobs,Delegates}.ts`, `apps/agent-harness-api/src/{Server,Vitals,Requests}.ts`. The fast tier stays untouched (this runs under `--tier=app` or a new `--tier=stress`, which the runner must not select by default; calibrate flakiness with `--calibrate` first; mark `advisory` until stable).
- `bun run stress` (smoke, 3 min), `bun run stress:ramp` (R1 to R10 search, 30 to 90 min), `bun run stress:soak -- --hours 1`, `bun run stress:app` (full desktop, from the stress worktree). `stress:ramp` and `stress:soak` run nightly or on demand from a worktree, never on every push.
- The golden runner never touches the user's app or data dir (docs/GOLDEN.md rule 8); the stress runner keeps the same rule and its guard test (`tests/scripts/StressIsolation.test.ts`) asserts it.
- Guards to satisfy: `tests/guards` scans for stray wire-string literals; use `AiErrorCode`, `HostLogKind`, `ClientEventKind`, `mcpToolName`, `BuiltinTool` and the protocol method names from `@agent-harness/protocol`, never literals. `docs:check` needs a `docs/STRESS.md` page and index rows in `docs/README.md` and `docs/specs/README.md`.

## 5. Build plan

Sizes: S under 0.5 day, M 0.5 to 1.5 days, L 2 to 4 days. One person; a swarm can cut it to about 3 days of wall time.

| Step | Work | Files | Size | Depends on | Swarm lane |
|---|---|---|---|---|---|
| S0 | Isolation safety (built in step x0): refuse a non-parallel app of the same checkout; targeted kill by pid tree and data-dir needle; test | `scripts/DesktopParallel.ts`, `scripts/StopStaleDesktop.ts` (export a pid-scoped stop), `tests/scripts/DesktopParallel.test.ts` | S | none | A |
| S1 (built) | Host-log reader: tailer with rotation, digest by kind with the right field names; fix `PerfProbe` field list; unit tests on sample lines | `scripts/stress/HostLogTail.ts`, `scripts/PerfProbe.ts`, `tests/scripts/` | S | none | A |
| S2 | Stress door: profile plugin that mints the driver token and writes `<data>/stress/driver.json`; `stress-mock` and `stress-mock-wide` profiles | `config/profiles/stress-mock*/`, `packages/plugin-providers/src/StressDoor.ts`, `apps/agent-harness-api/src/Modules.ts` | M | none | B |
| S3 | Mock provider and script engine, faults, deltas, thinking, abort-safe timers, stats file; table tests per fault and per script | `packages/plugin-providers/src/Stress.ts`, `StressScript.ts`, `tests/plugins/StressProvider.test.ts` | L | none | B |
| S3b | Raise delegate and stream limits for the wide profile (option or env read only by the stress plugin) | `packages/agent/src/Slots.ts` or profile option | S | S3 | B |
| S4 | Breadth runner: spawn host with isolated env (reuse `scripts/golden/SpawnSidecar.ts`, `Steps.ts isolationEnv`), driver core, metrics, personas `typist`, `spammer`, `fanout`, `answerer` | `scripts/stress/{Driver,Persona,Metrics,Spawn}.ts` | L | S1, S2, S3 | C |
| S5 | Personas `reader`, `tabber`, `gitter`, `churner`; repo fixtures (1k and 20k files); long-transcript seeder (from `tests/support/LongSession.ts`) | `scripts/stress/Persona.ts` (all personas live in this one file), `scripts/stress/{Fixtures,Seed}.ts` | M (built 2026-12-24) | S4 | C |
| S6 | Scenarios R1 to R12, budgets file, breaking-point search, report writer, `bun run stress*` scripts, `docs/STRESS.md`, index rows | `scripts/stress/{Scenarios,Ramp,Budgets,Search,Report}.ts`, `package.json`, docs | L (built 2026-12-24) | S4, S5 | D |
| S7 (built) | Browser UI probes: Playwright pages, in-page probes, failure-screen detectors, screenshots | `scripts/stress/Ui.ts`, `tests/e2e/` reuse of Edge launcher | M | S4 | E |
| S8 (built 2026-12-24; live run pending) | Full desktop wrapper `stress:app`: worktree check, DesktopParallel with stress profile, UIA liveness probe, process sampler | `scripts/stress/App.ts`, `scripts/browser-live/` reuse | M | S0, S2, S6 | F |
| S9 (built as G68: G66 and G67 were taken; app tier, advisory) | Golden smoke step G66, path-map rows, calibration run, advisory flag | `tests/golden/host/Stress.golden.test.ts`, `scripts/golden/path-map.json` | S | S6, S7 | D |
| S10 | First baseline run, tune budgets, write the first report in `docs/specs/reports/` | report | M | all | serial |

Parallel plan for the `implement-plan` swarm: lanes A, B in parallel at the start (no shared files); C starts when S1 to S3 land (the provider can be stubbed with the existing `Fake.ts` replies for the driver's first tests); D, E, F follow. Merge order is serial into an integration branch with an independent verifier per step. A guard test per step: the isolation test (S0) and the "no literal wire strings" guard are the ones most likely to fail on first push.

### Risks

1. Killing or disturbing the user's app: mitigated by S0, the dedicated worktree, the dry-run assertions and a refusal when the instance data dir, port or worktree equals the defaults.
2. The first managed build of the stress worktree takes many minutes (full Rust build, docs/APP.md); it needs `bun install`, `cargo`, `CARGO_HOME` shared. Plan for it; do not run `bun run app:desktop` there with the user's app on the same checkout.
3. The stress profile bakes a different engine; it must never be used as the user's profile (separate worktree and `target`, name the profile in the window title, already `Agent Harness [stress]`).
4. The managed engine hides token and port: the S2 door is a stress-profile-only privilege. Review it as security-sensitive (random token, user-only file, absent from every other profile, a guard test that no non-stress plugins row names it).
5. Model stream cap of 4 and delegate cap of 3 hide host limits unless the wide profile is used. Run both and report both.
6. SQLite is a single writer: expect `sql_busy` and lease waits to be the first break. A run at the true breaking point can corrupt nothing (WAL), but keep a copy of `agent.db` out of the run folder and do not leave a multi-GB DB in `%APPDATA%`; the runner removes its data dir with `--clean`.
7. Disk and git worktree growth: 64 sessions x worktrees x 20k-file repos is GBs; the runner checks free space and the worktree count, and removes only paths under its own projects dir.
8. The client reporter cap (20 per minute) and the lack of an error-boundary report make UI faults invisible in logs; the browser probes are required, not optional. Consider S11 (optional, small): have `ErrorBoundary.componentDidCatch` call `clientReporter.report({ kind: ClientEventKind.Error, name: "render", message })` so real users' crashes also reach `host.log`.
9. UIA-driven checks in the real window are slow and fragile; keep them as liveness probes, not as the load.
10. Flaky budgets: calibrate (3 baseline runs, p95 of the baseline + 30 percent) before any budget blocks; use `warn` until then.
11. Windows only for the full desktop mode; breadth mode and the mock work anywhere Bun runs.
12. Mock fidelity: a mock cannot reproduce provider-specific behaviour (Bedrock `ValidationException` body shapes, real chunk sizes). The fault table matches the host's error classes, not the vendors' wire format; keep one live-tier run per release as a cross-check.

## 6. Open questions for the owner

- Which checkout does the user's running app belong to? If it is the main checkout, S0 matters even more; if it is a worktree, the stress worktree must not be that one.
- Is it acceptable that the stress profile and `Stress.ts` are tracked in the repo (recommended: testable, guard-checked), or must they live in `local/` (ignored; then no golden step)?
- Should `stress:app` be allowed on this PC at all while the user's app runs (CPU and disk contention can slow the user's app even when isolated)? Suggest a `--nice` option (below-normal priority for the stress process tree) and a cap on concurrent worktrees.
