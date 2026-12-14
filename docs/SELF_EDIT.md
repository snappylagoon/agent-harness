# Self-editing the core

An agent can change the harness core in its own git worktree, start a second copy of the program (a candidate) from that worktree, look at it, read its log and stop it. The original candidate loop is built; the [complete lifecycle](specs/SELF_EDIT_LIFECYCLE_PLAN.md) is being implemented in separate verified milestones. A fully automatic edit-to-merge-to-restart flow is not enabled yet.

## What exists

| Part | Where | What it does |
|---|---|---|
| Candidate tools | `packages/agent/src/tools/Candidates.ts`, names in `packages/agent/src/tools/BuiltinNames.ts` | `candidate_start(worktree?, workdir?)`, `candidate_stop(id, grace_seconds?)`, `candidate_status(id)`, `candidate_logs(id, tail?, level?, since?, until?, offset?, limit?)`, `candidate_call(id, method, params?)`, `candidate_view(id, app_url?, path?, mode, ...)` (screenshot, DOM or console of a page, in `CandidateView.ts`). The candidate has a temp data folder, a free port on 127.0.0.1, a token and a key of its own; it never touches the live data folder, port or executable. Detail in [PLUGINS.md](PLUGINS.md) ("The candidate tools") |
| Process tools | `packages/agent/src/tools/Processes.ts` | `process_start(command, name?, workdir?, env?)`, `process_stop(id, grace_seconds?)`, `process_list`, `process_status(id)`: long-lived named processes of the session, stopped when it ends |
| `log_read` | `packages/agent/src/tools/LogRead.ts` | tail, level, time filter and paging over a log file |
| Build id | `build_id` of `GET /healthz` ([API_SERVER.md](API_SERVER.md)) | the git commit (with `-dirty` for uncommitted changes) the program was built from; `candidate_start` fails `build_id_mismatch` when it differs from the worktree commit |
| Protected paths hook | `builtin:protected_paths` ([HOOKS.md](HOOKS.md)) | asks in every mode for a protected path, and refuses the main checkout (`AGENT_HARNESS_MAIN_CHECKOUT`) |
| Agent | `config/agents/core-builder.agent.yaml` ([AGENTS.md](AGENTS.md)) | the shipped agent that has these tools and a `deny_commands` list (no push, force, `reset --hard`, `rm -r*`, `sudo`, `gh api`, `curl`) |
| Skill | `config/skills/agha-edit-core/SKILL.md` ([MARKETPLACE.md](MARKETPLACE.md), "Internal skills") | the loop below, for an agent that has the candidate tools |

## The loop

```mermaid
flowchart TD
    A[Edit in agent-harness-worktrees/slug on branch self/slug] --> B[Targeted gates: typecheck of the package, touched tests]
    B --> C[Commit locally]
    C --> D[candidate_start with the worktree]
    D --> E[candidate_call to see the change]
    E --> F{Error?}
    F -- yes --> G[candidate_logs or log_read]
    G --> H[candidate_stop]
    H --> A
    F -- no --> I[candidate_stop and report: files, commands, counts]
```

## Seeing the UI

`candidate_view` opens a page in a headless Edge or Chrome that is already installed (env `AGH_BROWSER`, else the usual install paths; nothing is downloaded: `no_browser`). The candidate serves the API only, so the agent serves the app itself (for example `process_start` of the app dev server in the worktree, pointed at the candidate url) and passes `app_url`; only `http://127.0.0.1` and `http://localhost` are opened. `mode` is `screenshot` (a PNG path and size), `dom` (text, or the outerHTML of `selector`) or `console` (messages and page errors), or a list. A person approves each call.

Example of the driver itself (a screenshot of a local page taken with the real driver and Edge, `candidate_view` code path; not a screen of the app):

![candidate_view driver check](images/self-edit/candidate-view-driver-check.png)

The unit tests use a fake driver; the real driver was run once by hand with Edge. Screens of the candidate app itself are not captured yet.

## Rules

- Work only in the worktree (`agent-harness-worktrees/<slug>`, branch `self/<slug>`); never the main checkout or the running install.
- The loopback allowlist (`packages/protocol/src/LocalUrl.ts`, used by `candidate_view` and the dock's Browser pane) and the CSP `frame-src` of `tauri.conf.json` are protected-path material: change them only with the person's say-so (they are not yet in `PROTECTED_PATHS`).
- Protected paths always need the person: the permission, scope and file-path rules, `BuiltinHooks.ts`, the pty and terminal code (`packages/host/src/terminals/`, `methods/Terminals.ts`, the API `Terminals.ts` and `Origin.ts`: a terminal is a shell; the `terminals:run` scope is declared in `Scopes.ts`, itself protected), `tests/guards/**`, the golden manifests, `scripts/Golden.ts`, `config/agents/**`, `.github/**`, auth, secrets and the sidecar launch code.
- No new dependency. Never push or merge. Live model runs only on Haiku.
- Only targeted tests, each with a timeout, long commands in the background with a log; never the full suite unless the brief says so.

Known limit: `bash` is not a sandbox. The `deny_commands` list and the hook are text matches, and a command that builds a path at run time slips past them; the worktree-only rule rests on those two and on the agent's instructions.

## Proof bundle and log review

Before a promotion the candidate gets a proof bundle (S3.2) and a log review (S3.3). Both are pure code under `scripts/selfedit/`; the CLI is `scripts/SelfEditProof.ts`.

| File | What it does |
|---|---|
| `scripts/selfedit/Protected.ts` | `PROTECTED_PATTERNS`: the list of the `builtin:protected_paths` hook (reused, not copied) (it holds `config/self-edit.policy.yaml`); `protectedTouched(paths)` |
| `scripts/selfedit/LogReview.ts` | `reviewCandidate({ logLines, journal? })`: fails on any error line of the candidate log (the G51 scan, only `busy` allowed) and on any journal verifier finding; warnings are counted, not failed |
| `scripts/selfedit/Proof.ts` | `ProofBundle`, `buildProof`, `proofOk`, `renderProofMarkdown`, `writeProof`, `parseProof` |
| `scripts/SelfEditProof.ts` | the CLI |

The bundle (`proof.json` and `proof.md`) holds: the sha, the base and the worktree; every gate with its status and seconds; the golden `report.md` and its status; the WebView2 result (when given); the candidate log summary (error and warning count, lines, problems); the cost (the sum of `usdPerModel` of the golden report); the diff stat (files, insertions, deletions, paths); the protected files touched; and an `approval` field (`{ decision, by, at }`) that stays `null` until the approval step fills it (below).

`proofOk` is true when every gate is PASS, the error count is 0 and there is no journal problem. A protected file does not fail the proof: it is listed as "needs the user".

```
bun scripts/SelfEditProof.ts --report=work/golden --log=<candidate log> [--base=<ref>] [--out=work/self-edit-proof] [--webview2=<json>] [--journal=<json>]
```

It reads `report.json` and `report.md` of the golden report dir, the candidate log file and `git diff --stat <base>...HEAD`, and writes the two files into `--out`. The tests (`tests/scripts/SelfEditProof.test.ts`, `SelfEditLogReview.test.ts`) use a fake runner: no process but `git` is ever started by the CLI.

## Preflight and schema version

The API program has a `--check` mode (docs/API_SERVER.md "Lifecycle"): it runs the startup migration on a copy of the database and prints one JSON line, `preflight`, with `stored_version`, `build_version`, `added_tables`, `added_columns`, `dropped_columns`, `downgrade_refused`, `old_build_tolerates` and `reasons`; the exit code is 0 when the previous build tolerates the change and 3 when not. The store keeps a `schema_version` table, and a build refuses a database stamped newer than itself unless `--allow-downgrade`. The swap supervisor (S2.10, S2.11) runs `--check` on the new binary first and restores its database copy on a rollback only when `old_build_tolerates` is false. Added tables and nullable columns are tolerated; a dropped column or a newer stored version is not.

## Drain and restart

The first part of the handover (phase S2, steps S2.1 to S2.3 of the plan; the client rebind, the supervisor and the rollback are later steps).

- **`host.drain`** (REST `POST /api/v1/harness/host/drain`, scope `admin:operator`, `agha host drain`; host method `hostDrain`; not `admin.drain`, which is the embedder's). Params: `timeout_seconds` (30), `cancel_after_timeout` (true), `restart` (false), `pending_swap`. From the first call the host refuses every door that starts a turn (`turns.start`, `steer`) with `shutting_down` (503); `host.draining` says so, for the server and the supervisor. It then polls for running turns to end or reach a wait (`awaiting_*`, which resume after the restart). When the time is up it cancels the turns still running through `cancelTurn` (the `turn.cancelled` path, reason `host_draining`) and counts delegates (turns with a parent) apart, and cancels the running jobs. The result has the counts (`turns_ended`, `turns_waiting`, `turns_cancelled`, `delegates_cancelled`, `jobs_cancelled`, `turns_running`), `timed_out`, and an `errors` list of what could not be cancelled. Idempotent: a second call, while draining or after, answers with the first outcome and does no new work. The wait reads an injectable clock (`HostOptions.drainTiming`), so tests use a fake one.
- **Terminals** do not survive a drain: when it cancels (`cancel_after_timeout`, the default) it closes every terminal, writing a visible notice into each (`the host is restarting: this terminal is closed`), killing every shell tree and closing every pty, as an engine stop does; a restored pane shows "process ended, last screen kept" and offers a respawn.
- **`host.restarting`** is published on the bus (source `host`, `data` `{ reason, pending_swap? }`) before the wait begins, when `host.drain` is called with `restart: true`; the call waits for the store, so the event is stored before anything stops. Subscribers (the app, S2.5) use it to wait for a new endpoint instead of showing an error. The bus consumers are at-least-once, so a side effect keyed on the event `id` must be idempotent (S2.12: the notification and webhook consumers, built in a separate change).
- **Recovery on start.** With `HostOptions.previousWorker` (the API program reads it from `AGENT_HARNESS_PREVIOUS_WORKER`) the host runs one recovery sweep as it starts, with `idleForSeconds: 0`, and `loops.recovery.workerGone` is true for that worker id, so the jobs of the process before it become `lost` at once and are delivered, not after the idle time. The sweep closes every turn still running in the store, so set the option only in a handover, when the old process has stopped. With the option unset nothing changes.

## Client rebinding

The app keeps one client when the engine is replaced by an updated one (apps/agent-harness-app/src/connection/Swap.ts; the SDK side is the endpoint ref, `createEndpointRef`).

- **Endpoint ref.** The browser and desktop connections build the REST client, the model client and the socket on one `EndpointRef`. Moving it with `provide` makes every later request and every socket reconnect use the new URL and token; screens keep their state.
- **`host.restarting`.** The bus event (`EventType.HostRestarting`, subscribed with the other types, no query key) marks the swap pending (`swap.markPending()`). The stream is expected to drop next.
- **Waiting.** With a swap pending, a stream that ends does not use the growing-pause retry: the bus loop waits for `swap.waitForEndpoint` (`busTiming.swapWaitMs`, 120 s), then reopens `events.subscribe` with `after` = the last seq it saw and looks at everything. A `reconnected` of the SDK socket and a `gap` also invalidate everything. If no endpoint comes in time the usual retry takes over.
- **Boot screen.** A pending swap shows a "The engine is restarting with an update" status screen over the app (`BootPhase.Restarting`; the app underneath stays mounted), back to Ready on `provide`, and the Failed screen with the reason only if no endpoint arrives within 120 s. A sidecar `failed` status during a swap does not show the Failed screen.
- **Wired in `src/native/Tauri.ts`** (see the next section): the restart path calls `swap.provide` with the new endpoint.

Tests: `tests/app/Swap.test.ts`, `tests/app/BusRefresh.test.ts` ("a host that is restarting"), `tests/app/BootState.test.ts`. No screenshot of the restarting screen was taken (no headless browser run in this step).

## Swap and rollback (handover protocol)

`scripts/selfedit/Swap.ts` (S2.10, S2.11, S2.13) is the supervisor. It runs outside the engine it replaces and is plain logic over injected ports (process, clock, file system, git, http, notifications, publish), so every test uses fakes and never touches the real app, sidecar or data folder. `swap(opts, ports)` returns `{ outcome: promoted | rolled_back | failed, reason, oldSha, newSha, tag, restoreDb, drain, notes, endpoint }`.

The protocol, in order. Each step is written to the journal before it starts:

1. **Tag** `pre-promote-<n>` (the next free number) on the old sha (`tag`).
2. **Back up** the database file and its `-wal` and `-shm` to the backup folder (`backup`).
3. **Preflight**: run the new binary with `--check` (`preflight`). Exit 3 or `downgrade_refused` does not block the swap: it sets `restoreDb` for a later rollback. Only a check that cannot run or prints no `preflight` line stops the swap (outcome `failed`, nothing changed, the user is told).
4. **Drain** the old engine with `host.drain` (`restart: true`, `pending_swap` = the new sha; `drain`). A drain that times out or reports errors does not stop the swap; the reason goes into `notes`. The drain publishes `host.restarting`.
5. **Stop** the old engine (`stop_old`): close its stdin, wait the grace, `POST /shutdown`, wait, then kill. Every wait uses the injected clock. Without a process handle (the app owns the child) the ladder is the shutdown request and a wait for /healthz to go away.
6. **Place** the new binary (`place_binary`): copy it to `binaries/agent-harness-api-<sha>` (never over a running exe), keep the old one as `.prev` and write `sidecar-active.json`, as planned by `planBinarySwitch`.
7. **Start** it (`start_new`) with a new launch token and `AGENT_HARNESS_PREVIOUS_WORKER=<old worker id>` (read from `meta.info`), and wait for the `listening` line.
8. **Health** (`health`): poll `/healthz` until `status` is `ok` and `build_id` equals the expected build id, then one authenticated `meta.info` call that must succeed.
9. **Publish** (`publish`) the endpoint (the pointer the app reads) and write `done`.

The journal is one JSON file (`phase`, the options, the state). Phases are the constant `SwapPhase`: `tag`, `backup`, `preflight`, `drain`, `stop_old`, `place_binary`, `start_new`, `health`, `publish`, `rollback`, `done`, `rolled_back`, `failed`.

**Rollback** (S2.11) happens on a health timeout, a build id mismatch, a failed first RPC, or a start failure (no `listening` line, process exit). It kills the new process, puts the pointer back (`planRollback`: the `.prev` copy, or no pointer when the old one was the shipped sidecar), restores the database copy only when the preflight flagged it (`restoreDb`), starts the old binary, checks its health against the old build id, publishes its endpoint and notifies the user with the reason and the outcome. If the rollback itself fails the outcome is `failed` and the notification says so loudly.

**Recovery**: `recoverSwap(journalPath, ports)` finishes what a crashed supervisor left. Phases `tag`, `backup`, `preflight`: nothing to undo, the journal is cleared and the old engine stays. `drain` (the old engine may refuse turns now), `stop_old`, `place_binary`, `start_new`, `health`, `publish`: the new engine is stopped if its endpoint was journaled, then the rollback above runs, so one engine, the old one, runs and is published. `done`, `rolled_back`, `failed`: nothing to do.

**Run it** (not run against a real app yet):

```
bun scripts/SelfEditSwap.ts --new=<binary> --sha=<sha> --data-dir=<app data> --journal=<file> --old-url=<url> --old-token=<token> --old-program=<path> [--db=<file>] [--triple=<t>]
bun scripts/SelfEditSwap.ts --recover --data-dir=<app data> --journal=<file>
```

The CLI wires the real ports (`Bun.spawn`, `fetch`, the file system, git); its publish step writes `<data dir>/sidecar-endpoint.json` and its notification goes to standard error and `self-edit-notices.log`. Tests: `tests/scripts/SelfEditSwap.test.ts` (fake process, clock, file system, git, http; a flag-parse test for the CLI).

**Unverified, and pending gates.**
- The Rust emit of `sidecar-restart` was not added: nothing is compiled here. Until it exists the app does not follow the published file by itself, and the question of which side owns the new child (the supervisor starts and checks it; the app's `restart({ program })` also spawns the program) is open: decide it with the real gate.
- The shell scope (`apps/agent-harness-app/src-tauri/capabilities/default.json`, a protected file, not changed) needs an entry that allows the versioned sidecar folder, `binaries/agent-harness-api-*`; the user must approve it.
- Gates to run: a real swap on Windows (old child stops, new binary starts, the client follows); the antivirus timeout on a new unsigned exe; a rollback with a real crash.

## Approval policy and lock

`config/self-edit.policy.yaml` says when a promotion may go without asking. It is a protected path itself (an entry of `PROTECTED_PATHS`, so `builtin:protected_paths` asks in every mode when an agent edits it). Keys are snake_case:

| Key | Meaning |
|---|---|
| `protected_paths` | extra protected entries; merged with the hook list, which always stays: the file can add, never weaken |
| `max_usd` | the cost cap of a proof run (the value of `golden --max-usd`) |
| `auto_approve.enabled`, `max_files`, `max_insertions`, `allowed_paths` | the rules of an automatic approval: size limits and the folders every changed path must start with (docs, tests, ui-plugins) |

`scripts/selfedit/Policy.ts` loads it (`Bun.YAML`, an injectable reader) and rejects an unknown key, a wrong type or a negative cap with a message that names the key. `evaluate(policy, proofBundle)` is pure and answers `{ decision: "auto_approve" | "needs_user", reasons }`. A protected file touched (hook list, extra entries or the proof's own list), a proof that is not ok, or a cost over `max_usd` is always `needs_user`; so is a change over a size limit or outside the allowed folders.

`scripts/selfedit/Lock.ts` holds one promotion at a time: `withPromotionLock(fn)` takes `work/golden/.lock` (the golden lock, so a promotion and a full golden run never overlap), refuses with `PromotionBusyError` while a live process holds it, takes over the lock of a dead pid, and releases in `finally`. The take-over is `acquireLock` of `scripts/Golden.ts`, whose disk and pid calls are injectable (`LockDeps`). Tests: `tests/scripts/SelfEditPolicy.test.ts`, `SelfEditLock.test.ts`.

## Approval

`requestApproval` in `scripts/selfedit/Approval.ts` runs `evaluate` on the proof bundle. `auto_approve` is recorded as `{ decision: "auto_approved", by: "policy", at }` and nobody is asked. `needs_user` publishes one `self_edit.approval_requested` event on the bus (the proof summary: sha, gates, cost, protected files touched, diff stat, the policy reasons) and waits for `self_edit.approval_answered` of that approval id. The notification service raises a `self_edit_approval` notification ("Self-edit approval needed"), and the app shows a card with the summary and **Approve** and **Reject** (docs/APP.md); the card calls `notifications.answer_self_edit` (docs/EVENT_BUS.md, "Self-edit approval"). No answer in 10 minutes (`DEFAULT_APPROVAL_TIMEOUT_MS`) is a rejection with `by: "timeout"`. The decision (`auto_approved`, `approved` or `rejected`, the constants `ApprovalDecision` and `ApprovalBy` of `Proof.ts`) is set in the bundle and `proof.json` and `proof.md` are written again.

The channel, the clock, the id source and the writer are injected: `busApprovalChannel(bus, sleep)` is the real channel over a bus, a test passes a fake. Tests: `tests/scripts/SelfEditApproval.test.ts`, `tests/app/NotificationsUi.tsx`, `tests/notifications/Rules.test.ts`. No screenshot of the card was taken (no headless browser run in this change).

## Sidecar restart and versioned binaries

The app side of the handover (S2.6, S2.7; the supervisor that drives it is S2.10).

- **Versioned binaries** (`src/sidecar/Binaries.ts`, pure): a new build is never written over the running exe (Windows locks it). It gets a path `binaries/agent-harness-api-<sha>[.exe]` under the app data folder, the previous one is copied to `<path>.prev` for the rollback, and the pointer file `sidecar-active.json` says which path is active. The Rust command `active_sidecar` reads the pointer; the app asks for it at start and spawns that program, or the shipped sidecar when there is none.
- **`SidecarManager.restart({ program? })`**: new phase `restarting` (events `begin_restart`; `restarting` goes to `starting` through `advance`, or to `failed`). It stops the old child as `stop` does (the shutdown request, the grace, the kill; nothing to do when the child is already gone after `host.drain`), spawns the program with a new launch token, waits for `listening` and `/healthz`, and returns the new `{ url, token }`. The listening wait is `restartListenTimeoutMs` (120 s, a new unsigned exe is scanned again by the antivirus). A failure ends in `failed` with the log; the supervisor rolls back by calling `restart` again with the previous program (from `failed` it is a plain start of that program). A second `restart` while one runs is refused.
- **Exit during a swap.** With the `swapPending` option (the swap channel's `pending()`), a child that exits while `ready` leads to `restarting`, not `failed`; without a pending swap it is a crash as before.
- **Swap hook.** `startSidecarConnection` reads `active_sidecar`, starts that program, and listens to the Tauri event `SIDECAR_RESTART_EVENT` (`sidecar-restart`, payload `{ program }`): it marks the swap pending, calls `manager.restart`, then `swap.provide({ baseUrl, token })`. The Rust emit of that event is still not written: the supervisor (next section) publishes the new endpoint by file, and the emit stays a pending, unverified part.
- **Unverified, and pending gates.** `TauriSpawner` runs a versioned program with `Command.create(<path>)`; Rust and the Tauri shell plugin were not compiled or run here. The shell scope (`capabilities/default.json`, a protected file) has no entry for the versioned folder, so that spawn is refused by a real shell until one is added and approved; I did not change it. Gates still to run: a real restart on Windows (old child stops, new binary starts, client follows), and the antivirus timeout on a new unsigned exe.

Tests: `tests/app/Sidecar.test.ts` (fake spawner and sleep, no real process). No screenshot: nothing visible changes except the existing restarting screen.

## App web bundle (T2)

A UI-only change needs no new binary: the sidecar serves a newer web bundle and the app swaps to it by a page reload.

- **Layout.** `<data>/web/<version>/` (the `--web-dir` flag, or `AGENT_HARNESS_WEB_DIR`; default `<data>/web` when `--data` is set) holds one built bundle per folder, `index.html` at its root. The pointer `web-active.json` `{ "version", "prev" }` names the active folder and the previous one (`apps/agent-harness-api/src/WebBundle.ts`). It is read on every request, so a pointer change is live.
- **Routes** (`WEB_BUNDLE_VERSION_PATH`, `WEB_BUNDLE_PATH_PREFIX` of the protocol package): `GET /app-bundle/version` answers `{ source: "versioned" | "bundled", version }`; `GET /app-bundle/<file>` serves a file of the active folder. No pointer, or a folder without `index.html`: `bundled`.
- **Staging and activating.** Build the app with `AGENT_HARNESS_BUNDLE_VERSION=<version>` (vite `define` `__APP_BUNDLE_VERSION__`, `bundled` when unset: it must equal the folder name), copy `dist` to `web/<version>/`, then write the pointer last (the previous version moves to `prev`).
- **Swap** (`apps/agent-harness-app/src/sidecar/WebBundle.ts`, pure; wired in `Boot.tsx`). After the sidecar is ready the app calls `checkBundle` once (3 s timeout, never throws: any failure means stay). A versioned answer whose version differs from `BUILD_BUNDLE_VERSION` and is not recorded as failed makes the app write the loading marker and `window.location.replace(<sidecar>/app-bundle/index.html)`. A reload (F5, a restart) is the swap; there is no live replacement of the running page.
- **Fallback.** The marker lives in `sessionStorage` (`agent-harness.bundle-loading`). A page that reaches Boot ready calls `markReady`. A version still marked loading at the next check never became ready: it is added to `agent-harness.bundle-failed` and skipped, so the app stays on the bundle it shipped with.
- **Unverified, pending gates.** (1) A page served from the sidecar origin has no Tauri IPC without a remote-URL entry in `capabilities/default.json` (and a CSP allowing it), both protected files that I did not change: such a page cannot start or restart a sidecar until that is added and approved. (2) A real reload on Windows (WebView2) to the loopback URL was not run. (3) The vite `base` is not set (default `/`), so asset URLs of a bundle served under `/app-bundle/` need `base: "./"`; I did not change it here because the Tauri build and the dev server also use it. Rust and the shell were not touched or compiled.

Tests: `tests/app/WebBundle.test.ts` (parse, decision table, markers, `checkBundle` with a fake fetch and timer), `tests/api/WebBundle.test.ts` (the server side). No screenshot: nothing visible changes.

## Desktop shell updater (T4)

Tier T4 (S3.8) replaces the desktop shell itself, which the swap of the sidecar (above) cannot do. **Everything here is unverified: the Rust and the JSON config were written from the Tauri v2 updater documentation and were not compiled or run (no Rust toolchain on the machine that wrote them).**

- **What it is.** The Tauri updater plugin (`tauri-plugin-updater`, a new Cargo dependency: `Cargo.lock` is not regenerated, the owner approves it). `tauri.conf.json` has `bundle.createUpdaterArtifacts: false` so a normal build needs no key; a release build turns it on with `bun run --cwd apps/agent-harness-app tauri build --config "{\"bundle\":{\"createUpdaterArtifacts\":true}}"` and `TAURI_SIGNING_PRIVATE_KEY` set (it then writes the installer and its `.sig`) and `plugins.updater` with `pubkey`, `endpoints` and, on Windows, `installMode: "passive"`. The endpoint serves a `latest.json` manifest, built by `buildUpdaterManifest`.
- **Placeholders the owner replaces.** `pubkey` is `REPLACE_WITH_UPDATER_PUBLIC_KEY` and the endpoint is `https://updates.example.invalid/...`. The owner makes the key pair with `bun run tauri signer generate`, keeps the private key out of the repo and out of any agent's reach, signs the build with it (`TAURI_SIGNING_PRIVATE_KEY`), and hosts the manifest and bundles over https. No key was generated here.
- **Rust commands.** `shell_update_check` returns the pending `{ version, notes, date }` or nothing. `shell_update_install` downloads and installs it (the plugin verifies the signature against `pubkey` and refuses a bad one) and does **not** restart. The Rust side cannot verify that the user approved: that gate is in `scripts/selfedit/ShellUpdate.ts` (`runShellUpdate`), which calls the install only after approval.
- **Capability.** No permission was added to `capabilities/default.json`: the commands are the app's own, covered by `core:default`, and the page never calls the plugin directly.
- **Flow.** Check, plan with `planShellUpdate`, approval through the existing approval card and `requestApproval` (user-gated, never automatic), a database backup like the swap, reset of the `sidecar-active.json` pointer so a stale versioned sidecar from a self-edit does not shadow the sidecar the new shell ships, install, restart, then the normal health check and rollback of the swap supervisor for the sidecar.
- **Whole app.** A shell update replaces the whole app, the bundled sidecar included. On Windows the plugin runs the NSIS or MSI installer, which handles the running exe; this code never writes over a running exe.

Pending gates: generate the keys; host the manifest over https; a real signed build on Windows; a real update from version N to N+1; a bad signature is refused; the antivirus scan of the new installer. No screenshot: nothing visible changed.

## Not built

- S2.12: idempotent bus consumers and webhook or notification side effects by event `id` (a separate change; delivery is at-least-once on a handover).
- The Rust parts are written but not compiled or run here: the emit of `sidecar-restart`, the shell-scope entry and the updater commands (T4 above). They are unverified.
- Built (above): the supervisor, rollback and their tests (S2.10, S2.11, S2.13), the proof bundle, the log review, the approval policy, the approval card, the lock, the web bundle swap (T2, S3.7), the updater config (T4, S3.8) and the screenshot, DOM and console view tool (S3.9). The calibration of the live tests (S3.10) is documented below and not yet run.

Until the gates below are done, the person reviews the branch and promotes it. See [SELF_EDIT_CORE_PLAN.md](specs/SELF_EDIT_CORE_PLAN.md).

## Calibrating the live tests

A live test blocks only after calibration. The command, where `calibration.md` and `calibration.json` land, the 100 percent rule and the manifest `advisory` list are in [GOLDEN.md](GOLDEN.md), "Calibrating the self-edit tests": `AGH_E2E_MODEL=bedrock-eu:eu.anthropic.claude-haiku-5-5 bun run golden:calibrate` (5 runs, Haiku, credentials only from the ambient environment). A test below 100 percent is fixed or put on the `advisory` list. G64 live is advisory until then; none is calibrated yet.

## Pending live gates

Nothing below was run in the build of this feature (no live model, no real sidecar swap, no signed build):

- G64 live on Haiku (`tests/golden/host/SelfEditCore.golden.test.ts`); being fixed on branch `fix/g64-live`, and it may fail until that merges.
- A swap on a real sidecar: the supervisor with the real exe, the client rebind, and a rollback.
- T2: the remote IPC capability, a real page reload on Windows, and the vite `base`.
- T4: the keys, the https manifest, a signed Windows build, an update from N to N+1, a bad signature refused, the antivirus scan.
- Original swap/updater activation and recovery gates remain unverified. Separate new supervisor primitives have compiled Windows fixture evidence, as described below; this does not prove a real app replacement.
- S2.12, idempotent consumers: not built.
- S3.10, the calibration itself: documented above, the runs are pending.

## Golden test

G64, `tests/golden/host/SelfEditCore.golden.test.ts`: an agent edits a trivial string in a worktree, starts a candidate, sees the change through `candidate_call` and reads its log. The offline run uses a fake candidate program; the live run on Haiku is a pending gate.

Phase S1 has no screen of its own (the results are tool answers in the chat); the only image is the driver check above.

## Lifecycle implementation milestones

Durable job requests are available through the authenticated SDK (`client.selfEdit.create/status/cancel/retry`) and CLI (`agha self-edit create --in request.json`, `status`, `cancel`, `retry`). Creation captures a session, request identity, claimed local target/base/deployed build, explicit execution mode, exact bounded command manifest, action authorization and deadline. Writes require operator authority plus session Admin access; status reads require session visibility. Target claims are not treated as verified Git capture. A created job is `requested` and does not launch a runner.

The job reducer owns legal transitions, child binding identities, attempt/revision/lease fencing, expiry and cancellation. Trusted lifecycle facts are absent from the public API. Transactions publish only sanitized session-scoped phase/revision facts; public status excludes filesystem paths, command arguments, credential references and internal receipts. Create/retry/cancel command identity is durable; requested jobs can cancel immediately because no effect has begun. Retry of active-effect checkpoints is unavailable until reconciliation can prove the previous owner's effects. Builder/reviewer execution and automatic merge/restart remain pending integration.

New jobs also retain private, append-only usage provenance. The existing transaction owner verifies the actual held parent turn, authenticated caller, worker and process birth before recording its attempt association; child bindings retain their actual session, turn and parent-call relation before execution. Review changes, retries and base advancement preserve prior identities, including multiple attempts that reuse one held parent. This history contains no prices or model text and is omitted from public status and phase notifications. Legacy jobs without it remain explicitly unavailable for complete job-cost accounting; missing history is never treated as zero usage.

The trusted Source promotion proof reads the existing usage ledger over those parent turns and their verified descendants, including failed and replaced children from prior attempts. Missing, inconsistent or unpriced ledger entries refuse proof creation before approval. Exact decimal USD strings are preserved in the private proof and approval request, and the existing pricing owner compares them against the policy cap without converting the ledger value to a floating-point number. The snapshot records the active parent turn, its journal sequence and deduplicated turn IDs; it is recorded cost so far, not a claim that the active parent has finished. The approval card labels that distinction. Existing configured turn budgets and the policy's user-approval behavior are unchanged. Full installed Driver and activation acceptance remain separate gates.

The short Runtime worker also returns separate terminal-ledger metadata beside its canonical job result. Completed, Cancelled and RolledBack jobs require complete retained lineage, terminal turns and operation attempts, settled ledger entries and stable per-turn journal sequences. Active or recovery-required jobs, missing/unpriced usage and stale fences remain explicitly unavailable. That result is read before storage closes and written only after the existing storage-close barrier; it is not native process-exit evidence. Oversized priced metadata becomes unavailable within the existing result-size bound, without a zero-cost substitute. The Driver must still verify the actual worker birth and zero-process completion, all recorded consumers, receipt linkage and release before final publication. Positive full desktop catch-up and final publication remain acceptance gates.

The fixed Driver Runtime launcher measures and pins the supplied bundle manifest, runtime, entry and companions before launching with only `SystemRoot` and `--no-install --no-env-file`. It requires actual retained controller membership, a matching private operation intent and unused output/receipt paths. A successful native exit with zero descendants must precede reading the bounded private result. The launcher compares its process birth and job scope, then publishes a private completion linking the manifest, envelope, intent, native receipt and result hashes with the observed revision and lease generation. This is transport evidence: canonical job checks still govern effects, and terminal cost remains separate from stop evidence. Installed registration must supply the trusted manifest; this launcher does not enable discovery, admission release or final publication.

The separate full-job orchestration entry is `scripts/selfedit/DriverEntry.ts`. It refuses startup until the trusted native registration insertion supplies matching execution references and fixed private adapters. It is excluded from the normal browser desktop release: that release continues to use `DesktopControllerEntry.ts` and its bootstrap-only closure. Neither renderer arguments nor arbitrary JSON can supply the native adapters.

`Driver.ts` consumes the existing scan/replay projection into one deployment-wide queue. A hint only schedules a canonical short Runtime read. The Driver reconciles existing durable Source and supervisor facts, then rereads canonical state before selecting one effect; changed revisions discard the plan. Requested Source work, swap, desktop catch-up, admission release and terminal publication run serially. Unknown previous effects stop the queue rather than repeat a launch. A cancellation or higher-attempt hint aborts the active operation but retains its queue slot until its owning adapter settles; it cannot start an overlapping retry. The queue is bounded to 128 pending jobs and 32 reconciliation/effect steps per invalidation, with explicit refusal rather than silent truncation or polling.

The trusted adapters retain all authority: Source and swap repeat canonical/native fences before their effects, catch-up requires the actual desktop offer and committed Runtime receipt, and release requires the same terminal canonical revision plus an all-recorded-consumer native stop receipt including the latest reader. Final private publication links that reader/result, stop and admission evidence with the canonical result receipt. Completed and RolledBack jobs require released admission; cancellation may instead retain verified unchanged admission. Terminal pricing is the accepted reader's exact result, including explicit unavailable cost, without repricing. Publication remains idempotent through the existing private fact owner, not a second canonical lifecycle.

The Driver exposes a lifetime promise; the entry closes discovery and native resources on failure without polling. Close waits for in-flight work, independently attempts native cleanup even if subscription cleanup rejects, and reports uncertain cleanup explicitly. These orchestration contracts and interleaving tests do not attest a production native adapter. Actual installed registration/discovery, canonical adapter binding, positive desktop catch-up, release and final publication remain acceptance gates.

The fixed `scripts/selfedit/DriverSource.ts` process binding accepts only the registered Source manifest and configuration digest, pins the complete launch closure and private inputs, and runs the existing Source worker with `SystemRoot` and both fixed Bun flags. The worker retains its own unconditional native BEGIN and original parent-policy checks before opening storage. The binding requires a native zero-descendant receipt and matching result PID/creation time before recording a returned Source result. Refused or cancelled runs retain their native receipt without claiming a successful result. Because Source BEGIN legitimately advances generations, the returned result must also match the native owner's sealed job generation after process exit. Source execution is bounded by the supplied canonical job deadline and the existing 180-second process maximum; cleanup does not infer exit from a timeout. This process binding is separate from the pending full installed registration and Driver adapter construction.

`scripts/selfedit/DriverSourcePort.ts` binds that launcher to the Driver Source effect. It checks the original job/session/attempt, controller birth and registered configuration/Source references, then repeats the canonical read after private envelope construction. A changed canonical job refuses dispatch. Construction callbacks receive detached input and cannot replace the captured references, deadline or cancellation signal by mutating their caller object. This adapter does not create caller permissions or approval callbacks; the Worker still verifies its original policy and actual native membership. Production canonical-reader construction and the remaining native/release/publication adapters are separate work.

The canonical-read binding in `scripts/selfedit/DriverRead.ts` uses the registered Runtime manifest and configuration digest, fixed tenant/deployment scope and an owned `read_job` envelope. Its operation attempt comes from the recorded discovery hint or previous canonical read, with no default attempt. The private intent must match that attempt; the returned canonical attempt may be newer. Subsequent fences use the canonical attempt. It waits for the measured Runtime launch, actual native exit and pinned result/completion hashes before decoding the full job. The core lifecycle owns `selfEditJobSchema`: every phase keeps its matching state fields, unknown fields and incomplete identities refuse, and request/event input trimming cannot silently normalize a stored identity. Missing legacy usage provenance stays absent. The Runtime result decoder also requires exact priced totals and matching sorted turn/sequence metadata, or an explicit unavailable result. These decoders validate structure, while the actual storage read, native receipt and current fences provide provenance; JSON alone cannot authorize effects. Positive desktop catch-up and full installed authority remain separate gates.

`scripts/selfedit/DriverCatchUp.ts` binds the short `commit_runtime` operation. It requires the canonical job's actual desktop job offer, exact engine birth/generation and registered configuration/Runtime closure, then rereads canonical state after construction. Catch-up exclusively creates a new operation-local copy of the exact supervisor journal bytes; an existing destination, including a Windows case alias or hard link, refuses instead of being reused. A retry requires a fresh operation and snapshot. The Runtime worker pins that immutable snapshot while the original journal remains appendable. Native saved ACK, probation and canonical transaction checks still run inside the worker. Only a native-linked `runtime_committed` result for Completed or RolledBack returns from this adapter. API fixture offers refuse before storage; they cannot stand in for desktop acceptance. Actual positive desktop catch-up, release and final publication remain required.

Private Source and short Runtime worker envelopes require separate retained directory identities. Before opening storage, the worker queries the verified native owner's `DIRECTORIES` command and compares the actual source/deployment directory file IDs and canonical paths with the envelope, including its directory-derived deployment ID. Native `ROOTS` generation-file identities continue to fence generations and cannot substitute for directory identities. Missing legacy directory fields or another deployment are refused. Replacing a directory creates a different installed identity; existing jobs are not automatically retargeted. These worker checks do not enable the pending native full-execution registration, engine deployment insertion or private startup scan.

The DB-free Driver has a bounded metadata reconciliation consumer for the private scan/stream transport (`DriverTransport.ts`, below), which is written but not bound to a native registration. Its scan cursor is the committed bus head captured before the first page; replay covers inserts during pagination, including inserts behind the raw repository cursor. Empty filtered pages retain that raw cursor. Duplicate and stale revisions are ignored; contradictory hints, unavailable transport or incomplete enumeration fail closed. Retention gaps trigger a fresh bounded scan through the same adapter. Limits are 100 rows per page, 100 pages, 4,096 cached revision hints and four gap rescans per connection. Startup and rescan hints are buffered until enumeration completes, and disposal aborts the subscription. Closing becomes Closed only after the actual iterator settles successfully; cleanup rejection remains a screened failure. A timed-out close can be acknowledged afresh after actual settlement, while duplicate calls share the pending receipt. Hints only invalidate the existing Driver owner: every effect still requires a canonical Runtime reread, original grants and native fencing. The consumer does not expose a normal launch-token bypass or enable an installed scan endpoint (the Host side `apps/agent-harness-api/src/native/SelfEditDiscovery.ts` is still not installed by `Serve`).

The trusted preparation adapter is available through the exact server-only `@agent-harness/sessions/selfedit` entry. It captures the authorized project repository, canonical local base and SHA; prepares a job-owned worktree; copies an explicitly selected environment file through trusted opaque I/O; and retains a private receipt for retry and cleanup. Real Windows fixtures verified protected NTFS ACLs, source/reparse checks, cancellation/helper exit and exact byte preservation. Cleanup waits for consumers to stop and removes only owned secret/partial files, retaining the worktree and branch. No real environment file is copied by merely importing the adapter.

Preparation Git excludes system/global config and system attributes, disables hooks/fsmonitor/templates/global attributes and refuses configured external filter drivers before worktree creation or status. Independent review demonstrated a smudge callback before this correction. Filter-dependent local checkout is explicitly unsupported during preparation; it is not silently transformed or skipped. The adapter alone does not bind or launch a builder, enforce a network sandbox, merge a base or activate the app. POSIX code exists but Windows evidence does not establish Linux runtime support.

The new external supervisor has typed effect receipts, a flushed checksummed journal, durable owner fencing and private Windows IPC/launcher primitives. Disposable Windows tests proved ACL restrictions, detached lifetime, duplicate handoff, cancellation, process creation-identity checks and interrupted-owner refusal. Independent review found a mutable receipt-owner alias; constructor identity and returned receipts now have separate ownership and the regression passes. Supervisor source/launcher/journal files are included in the existing protected promotion-path registry.

`scripts/selfedit/DriverReadEnvelope.ts` constructs private read metadata from the fixed registered config, tenant/deployment scope and fresh native custody. It requires the recorded job/session/attempt, actual controller birth, verified directory/generation identities and controller-only engine endpoint before creating an operation intent. It copies the exact pinned config bytes into a newly restricted operation directory. Canonical reads may return a newer attempt, but cannot select another session. This constructor does not supply the pending installed registration or discovery authority.

`scripts/selfedit/DriverStopped.ts` binds terminal consumer accounting to the existing `ManagedDataFence`. It checks the exact pinned canonical Runtime completion and result, verifies the recorded Source intent, and requires actual native owner/fence instances from the supervisor recovery owner. It scans every recorded operation and checks exact controller birth and raw accounting before writing a private stop fact, then repeats the fence after ACL helper settlement. Canonical and native lease generations remain separate fields. The receipt is scoped to the current canonical revision and Runtime reference; it does not release admission or authorize reuse after new consumers start. Release and final publication still require their own current native checks.

`scripts/selfedit/DriverRelease.ts` requires the exact registered config/Runtime references and matching terminal `runtime_committed` packet. It repeats actual consumer-stop accounting for the committed and current readers, queries the saved native desktop ACK and current job offer, and records an immutable release intent before the control command. Native confirmed-open observation is required before its receipt is published. Recovery can settle that same recorded intent after native confirmation; an uncertain pending intent stays unknown and is not dispatched again. Its metadata and reconciliation controls do not establish positive actual desktop release. Installed native insertion and the actual desktop acceptance proof remain required.

`scripts/selfedit/DriverPublication.ts` binds the released-path private terminal receipt to the exact current Runtime cost/sequence snapshot, stop receipt and owning immutable admission result. It repeats actual native consumer accounting and saved desktop ACK/current confirmed-open checks after private helper settlement, then writes a checksummed pinned fact without reopening storage or emitting a new lifecycle event. Exact-chain replay is immutable; a conflicting chain refuses rather than replacing history. Unavailable usage remains unavailable. Cancelled jobs with unchanged admission remain closed pending measured prior-engine provenance. Metadata tests do not establish positive actual desktop publication or installed acceptance.

Source completion records use private version 2. After actual child exit, the producer queries the current job seal and actual root/directory identities under the same live lease, revalidates that lease and records the result digest, child birth, exact configuration and dispatch-to-seal observations before immutable publication. `scripts/selfedit/DriverSourceHistory.ts` reads those protected records against fresh current native custody and the fixed execution closure. Historical counters have observation names and are never passed to `BEGIN_RESULT` or adopted as live membership. That native command intentionally attests only the current namespace. Missing version 1 observations, mismatched owners/directories/execution, unknown stop and modified references refuse. Actual synthetic retry/base-advance coverage verifies the same held parent across attempts, exact priced turn deduplication and unchanged live lease during historical reads; it does not attest cross-owner adoption or installed recovery.

Serializable installation contracts live in `scripts/selfedit/ArtifactContract.ts`, `scripts/selfedit/WorkerConfiguration.ts` and `scripts/selfedit/DriverRegistration.ts`. The existing artifact and Source entrypoints reexport those same schema objects. Native registration can import these metadata contracts without booting Source or Host modules; schema validation alone grants no native authority. The retained Driver role remains separate from the three Source, Runtime and storage-worker manifests.

`scripts/selfedit/DriverSwapIo.ts` constructs swap I/O from the fixed registered storage-worker manifest and an already held native fence. It pins and rechecks the manifest, runtime, entry and every companion before returning the existing swap I/O owner. Storage operations recheck that complete closure before native dispatch, use both Bun isolation flags and a `SystemRoot`-only environment, and require the existing native operation-stop checks. Actual retained-controller tests cover a companion canary, production storage-worker placement and a disposable SQLite snapshot. This does not supply the pending installed registration or complete swap orchestration.

### Per-job policy copy

The registered Source configuration (`WorkerConfiguration.ts`, `config.source.policy {path,digest}`) holds one absolute global policy path and stays immutable, so one installed configuration can serve many jobs. The Source envelope (`SourceWorker.ts`) therefore has a required field `policy: {path, digest}`: a private per-job byte copy of that policy. Rules:

- `scripts/selfedit/DriverPolicyCopy.ts` (`copyDriverPolicy`) reads the pinned registered policy, checks its SHA-256, and writes the bytes into the job root (temp file, `fsync`, link, never overwrites an existing file). Any digest, scope or existing-destination difference throws `driver_policy_copy_refused`; there is no fallback and the registered configuration and digests are never rewritten.
- The Worker reads and pins only `envelope.policy`. It requires `envelope.policy.digest` to equal `config.source.policy.digest` (`source_worker_policy_digest_invalid`) and the path to be below the job root. It never opens the registered global path.
- `assertDriverSourceScope` in `DriverSourcePort.ts` repeats the check on the Driver side: the digest must equal the registered policy digest and the path must lie below `<deploymentRoot>/jobs/<jobId>`, otherwise `driver_source_scope_unconfirmed`.

Tests: `tests/scripts/SelfEditDriverPolicyCopy.test.ts`, `SelfEditDriverSourcePort.test.ts`, `SelfEditSourceWorker.test.ts` (the Windows preflight test is only kept in sync by reading).

### Driver discovery transport and capability

`scripts/selfedit/DriverTransport.ts` (`bindDriverDiscoveryTransport`) implements the `scan()` and `subscribe()` ports of `DriverDiscovery.ts` over the fixed private Host routes (`SelfEditDiscoveryPrivatePath.Scan` and `.Events`, POST, wire snake_case):

| Rule | Behavior |
|---|---|
| Endpoint | `http` on `127.0.0.1` or `[::1]` only, no credentials, path, query or fragment (`driver_transport_endpoint_refused`) |
| Capability | 64 hex characters, sent only in `SELF_EDIT_DISCOVERY_CAPABILITY_HEADER`, never put in an error message or echoed |
| Requests | no redirects, no cache, status 200 only; scan has a 10 s timeout |
| Bounds | scan body at most 128 KiB, each event frame at most 4096 bytes, strict UTF-8, strict zod wire schemas; breaches fail with fixed `driver_transport_*` codes |
| Gaps | a bus gap frame is passed through so `DriverDiscovery` runs its bounded rescan |
| Abort | the caller signal and the lifetime signal abort the request and cancel the body reader; an aborted stream ends quietly |

`DriverEntry.ts` exports `discoveryPortsFromTransport`, which only wraps this binder: the endpoint and capability come from the trusted native insertion, never from argv or env. `DriverCapability.ts` is the pure currentness contract: a capability receipt (`scopeId`, `capabilityRef`, `registrationDigest`, `generation`, `expiresAt`) carries only a hash of the secret; `capabilityCurrency` returns Current, Missing, Mismatch, Expired or Revoked by comparing it with what the Host bridge reports through `installed()` (revocation wins; the bridge, not the receipt, is the authority). `createCapabilityRevocation` is one owner that aborts every pending request and stream. Tests: `tests/scripts/SelfEditDriverTransport.test.ts`, `tests/api/SelfEditDiscovery.test.ts`. The real issuance of the capability by the desktop and the registration of the bridge are native authority and remain pending.

### Prior-engine ports

`PriorContract.ts` is now consumed by `Driver.ts`: `SelfEditDriverPorts.prior` has `capturePrior(scope)` and `assertPriorUnchanged(request)`, and replies are parsed with `managedPriorCaptureSchema` and `managedPriorAssertionSchema`. `runSwapWithPrior` runs one swap effect as Idle, Captured, then Done (the swap settled) or Swapped (the swap was cancelled), and Done only when the assertion is `unchanged` for the same job, attempt, deployment and snapshot. An unavailable, changed, mismatched, malformed or thrown reply refuses: a cancelled unchanged admission stays closed and the fence is retained without proof. These are ports and a pure step function only; the actual pre-BEGIN capture and post-BEGIN assertion in the native engine owner are not built.

### Supervisor startup recovery

`scripts/selfedit/SupervisorRecovery.ts` (`recoverSupervisorOnStart`) runs before any engine start. It opens the checksummed journal; a torn or corrupt tail is never truncated: the journal is preserved through an injected `quarantine`, the result is `Quarantined` and the fence stays closed. A pending effect goes through `supervisor.recover()`, which reconciles through its ports by the recorded process identity (pid plus OS creation time, `SupervisorContract.ts`) and never respawns; a recovery-required receipt is returned as is; a settled receipt with a cancel request runs a bounded rollback; terminal receipts are left alone. Tests in `tests/scripts/SelfEditSupervisorRecovery.test.ts` use injected ports, not a real crash.

### Driver composition

`scripts/selfedit/DriverComposition.ts` (`composeSelfEditDriverPorts`) is the single assembly point: every port named in `SELF_EDIT_DRIVER_PORT_NAMES` (including `prior`) must be supplied, otherwise it throws `self_edit_driver_native_adapter_unavailable`; the execution must be the self-edit kind (`self_edit_driver_execution_disabled`) and equal to the registration the binders were built from (`self_edit_driver_registration_mismatch`). Nothing is built by default. Test: `tests/scripts/SelfEditDriverComposition.test.ts`.

### Still disabled or pending

- Managed supervisor execution (`MANAGED_SUPERVISOR_ENABLED=false`); the normal desktop stays bootstrap-only and no effect is executed automatically by default.
- Native registration and pinning of the Driver, configuration and closures; native issuance of the discovery capability; installing the Host bridge in `Serve`.
- Rust and Tauri compilation, and the actual native BEGIN prior capture.
- Real Windows crash, restart and rollback proofs, and an installed feature acceptance.
- The Playwright managed runner S0 platform gate failed on Windows; it stays unavailable.
- No system prompt, agent instruction or tool description is changed (evidence gate); a step needing that is a pending gate.

Managed supervisor activation is explicitly disabled. Installed trusted dispatch, hardened Swap/storage snapshot and rollback adapters, actual native engine ownership, endpoint acknowledgement and full application restart continuity remain later milestones. No session-owned process tool is presented as a surviving supervisor. The [delivery plan](specs/2026-12-13-self-edit-delivery.md) tracks the remaining integration.
