# Rebuild the app from the app

The command palette has **Rebuild the app**. It builds the latest `dev` in a separate folder while the app keeps working, then swaps: the app closes and the new build opens. It exists for the desktop app that runs from a checkout (`bun run agha:run:windows:local`). An installed app is not built from a checkout, so the command is hidden there.

The app starts the runner with full plain Win32 paths (stripping any Windows `\\?\` verbatim prefix). It does not trust its own `PATH`, which is cleared when the app starts from the managed launcher. Bun comes from the file named by `AGENT_HARNESS_BUN` (a path to `bun.exe`), then `PATH`, then `BUN_INSTALL\bin`, then `%USERPROFILE%\.bun\bin` (recovering the home folder from `%LOCALAPPDATA%` or `%APPDATA%` when `USERPROFILE` was cleared), then the npm global folder `%APPDATA%\npm`. In each folder the app looks for `bun.exe` and for `node_modules\bun\bin\bun.exe`: a bun installed with `npm install -g bun` has only a `bun.cmd` shim in the npm folder, and the real program sits in that package. When bun is nowhere, the start fails with `rebuild_start_failed: bun was not found`, and the message lists the places it looked in.

## What the person sees

1. Open the palette (Ctrl+K), pick **Rebuild the app**, pick a model profile (**Default** is the profile the build uses with none set), press **Rebuild**.
2. The dialog shows the step (1 to 4 of 4: the clean folder, the profile hook, the dependencies, the build) and the end of the build log. **Cancel the rebuild** stops it; the running app is never touched by a build.
3. When the build is ready, the dialog says so and shows how many chats have a turn that did not end (working, or waiting for the person). With none, **Swap now** closes the app and opens the new build (about 40 seconds). With some, **Swap when they end** waits for them (up to 30 minutes, then the app is kept and the rebuild fails at `wait`), and **Stop them and swap** stops them at once; the recovery sweep of the new host then closes them at its start. See "Running turns" below.
4. The new app says "Rebuilt: now running `<commit>`" once.

## How it works

| Part | Where | Job |
|---|---|---|
| State machine | `apps/agent-harness-app/src/features/rebuild/State.ts` | `idle`, `building` (phases `prepare`, `hook`, `install`, `build`), `ready_to_swap`, `swapping`, `done`, `failed`, `canceled`; one reducer, `stepRebuild`; a stale event changes nothing; a status that stopped beating shows as failed (`viewOf`) |
| Runner | `apps/agent-harness-app/scripts/RebuildDesktop.ts` | owns every transition and writes `<data>/rebuild/status.json` every 5 seconds |
| Pure helpers | `apps/agent-harness-app/src/features/rebuild/Plan.ts` | the two slots, the build environment, the hook lookup |
| Native commands | `apps/agent-harness-app/src-tauri/src/rebuild.rs` | `app_rebuild_info`, `app_rebuild_status`, `app_rebuild_start`, `app_rebuild_swap`, `app_rebuild_cancel`, `app_rebuild_ack` |
| Dialog and palette entry | `apps/agent-harness-app/src/features/rebuild/`, `features/palette/CommandPalette.tsx` | the screen |

The page sends only a profile name. It never sends a command line. The native command checks the name (`[a-z0-9-]`, at most 64 characters, or empty for the default) and starts the runner; the runner checks it again and refuses a name that has no profile folder.

**Detached.** The native command runs `bun.exe ... RebuildDesktop.ts --spawn`, which opens `<data>/rebuild/rebuild.log` directly, spawns a detached background copy of `RebuildDesktop.ts` without `--spawn`, and exits at once. The background runner's parent is that short-lived trampoline rather than the app, so the swap step (`taskkill /T`) stops the app without stopping the runner. Passing literal paths directly to Bun avoids PowerShell `Start-Process` wildcard path resolution on `\\?\` or `[...]` paths. When the app started under the managed launcher's scrubbed environment, `windowsRunnerEnv` reconstructs standard Windows system variables (`SystemDrive`, `USERPROFILE`, `ProgramData`, `ComSpec`) and `PATH` from the Windows environment registry without leaking `AGENT_HARNESS_*` or `TAURI_*` variables of the running app. Output (stdout and stderr) goes to `<data>/rebuild/rebuild.log`.

**Local build storage.** On Windows the managed build checks for running generations before preparation. In both `src-tauri/resources/managed` and `src-tauri/target/debug/managed` it keeps the three newest generated directories, published versions and versions in use. The preparation cache also keeps three complete entries per component. If the process scan fails, cleanup is skipped. The Rust desktop builds only an rlib for the executable. Dev builds omit debug symbols and incremental compilation, trading longer recompiles for lower disk use. Old Cargo artifacts from earlier profiles may remain until cleaned.

**Two slots.** A running exe is locked on Windows and cannot be built over. The runner builds in `<repo>-worktrees/app-run` or `app-run-b`, whichever the running app is not in (`slotFor`). The first rebuild creates a slot; later ones move it to the ref (`git checkout --detach`) and reuse its caches. A slot must have no tracked changes.

**Steps of the runner.**

1. `prepare`: the slot at the ref (default `dev`). A profile with no folder in `local/profiles` or `config/profiles` fails here.
2. `hook`: the per-machine command of the profile, if any (below), run in the main checkout. Then `local/profiles` and `local/scripts` are copied into the slot.
3. `install`: `bun install --frozen-lockfile` when `bun.lock` changed, and the resource files the managed prepare needs.
4. `build`: `bun run agha:build:windows:local` in the slot, with an environment that has no `AGENT_HARNESS_*` or `TAURI_*` variable of the running app, only `AGENT_HARNESS_MODEL_PROFILE` when a profile is chosen. It ends with the registration clean-up, which leaves a running owner alone.
5. `ready_to_swap`: waits up to 30 minutes for `<data>/rebuild/go` (written by **Swap now**). A `cancel` file ends it as `canceled`.
6. `swapping`: `scripts/StopStaleDesktop.ts` of the running checkout, then `bun run agha:launch:windows:local` in the slot. Then `done`.

A failed or canceled build leaves the running app alone. A failure in the swap leaves no app running; the log says why, and `bun run agha:run:windows:local` starts one by hand.

**Windows shortcut.** Double-click `Agent Harness.lnk` in the checkout root to start the built app with your existing sessions. This restarts the desktop if it is already open. Each local desktop build refreshes its checkout's shortcut. After a successful in-app swap, the main checkout's shortcut points to the newly started slot. A canceled or failed swap leaves that shortcut unchanged.

**Running a completed build on Windows.** `bun run agha:run:windows:local` builds and launches the desktop. To launch the existing build, use `bun run agha:launch:windows:local`. Both commands use the original session database. In-app swaps pass the running data directory explicitly.

The launcher checks the exclusive deployment lock even if the desktop has retired its registration. For a live owner, it checks the exact deployment and source paths, helper generation, parent process, executable and Windows process creation time. It stops the verified desktop first so WebView2 can release the profile. It gives the managed owner four seconds to exit before stopping its remaining process tree. This interrupts active work in that instance. The launcher waits for both the deployment lock and the WebView2 profile lock to be released. WebView2 can remain busy after the engine exits. The launcher reports progress every ten seconds and stops after 90 seconds if WebView2 still owns its lock. A matching registration alone cannot authorize another window to use the old engine. The launcher backs up the old deployment before clearing an exited owner's registration. If ownership or shutdown cannot be confirmed, the launch stops without opening a different profile.

**One runner at a time.** `<data>/rebuild/lock` names the runner's process; a lock whose status is older than 30 seconds is taken over. A second start answers `rebuild_running`.

## Running turns

A relaunch stops the app, its engine and the CLIs under it, so a running turn is lost. Step 1 of [the durable runners plan](specs/2026-12-28-durable-agent-runners-plan.md) puts a guard in front of every stop (`apps/agent-harness-app/scripts/RebuildGuard.ts`; the table of states is at the top of the file; tests `tests/scripts/RebuildGuard.test.ts`). It reads the turns that are `running`, `awaiting_tool` or `awaiting_approval` from `<data>/agent.db` (read-only), counts them only while an app, engine or sidecar of this checkout is alive (a row left by a crash is not a running turn), lists them (title, state, harness, model, age) and then:

| Situation | Result |
|---|---|
| No running turn | goes on |
| Turns, `--force-stop-turns` or `AGENT_HARNESS_FORCE_STOP_TURNS=1` | lists them, then stops |
| Turns, a terminal | asks: wait, stop anyway, or cancel (the default) |
| Turns, `--wait-for-turns[=minutes]` or `AGENT_HARNESS_WAIT_FOR_TURNS` | waits (default 30 minutes); if they do not end, nothing is stopped and the run fails |
| Turns, no terminal (CI, a pipe, the in-app rebuild) | does not hang and does not stop anything: exit code 4 with a message that names `--force-stop-turns` |
| The turns cannot be read (the file is locked, the schema differs) | treated as unknown, never as none: the same ask, refusal or force |

It applies to `app:prepare:desktop` (so `app:desktop`, `:watch` and `:build`, through their `pre` script), the `StopStaleDesktop.ts` command and, before the swap of the managed launcher, `awaitDesktopLaunch` (`agha:launch:windows:local`). `bun run` gives a `pre` script no arguments, so pass the force or wait through the environment: `AGENT_HARNESS_FORCE_STOP_TURNS=1 bun run app:desktop`. `--registration` never stops anything and skips the guard.

**In-app rebuild.** The runner has no terminal, so it runs the guard itself before `stop`: the state stays `ready_to_swap` while it waits (the dialog still offers **Cancel the rebuild**). **Stop them and swap** writes `force` into the `go` file (`app_rebuild_swap` with `force: true`); a plain go waits. A cancel ends the wait as canceled. After its own decision the runner passes `--force-stop-turns` to the stop script and sets `AGENT_HARNESS_FORCE_STOP_TURNS=1` for the run step, so the later scripts do not ask again.

**What this does not do.** A guard only stops a rebuild that would lose work; it does not keep the work alive. The turn list is read from the database, so a turn of another data folder (`app:desktop:parallel` instances, other profiles) is not seen when the app was started with a different `AGENT_HARNESS_DATA_DIR` than the one the script resolves. The tree kill (`taskkill /T /F`) and the job object with kill-on-close are unchanged: a turn survives a rebuild only after the relay of the plan (steps 4 and 5). The unused `DesktopOnly` plan stays unwired: killing only the desktop shell would leave the engine and its job, and a shell restart that keeps the engine needs the owner and reconnect work above.

## The per-machine hook

A profile may need a step before the build (for example, merging two profiles into one). It lives in the git-ignored `local/rebuild.json`, never in a tracked file:

```json
{ "before": { "<profile>": ["bun", "run", "local", "<script>"] } }
```

No file, or no row for the profile, means no hook.

## Run it by hand

```
bun apps/agent-harness-app/scripts/RebuildDesktop.ts --data <app data folder> --root <running checkout> [--profile <name>] [--ref dev]
```

`--root` is the checkout the running app was built from; the slot is chosen from it.

## Tests

`tests/app/Rebuild.test.ts` (the transition table, stale events, what the person may do, the file reading, the slot, the profile name), `tests/scripts/RebuildDesktop.test.ts` (the helpers and scrubbed Windows environment reconstruction), `tests/scripts/RebuildDesktopFlow.test.ts` (the real runner and `--spawn` detach against a throwaway checkout with stub build and run steps: the swap, a verbatim `\\?\` data path under a scrubbed environment with a profile hook and `plugins.yaml`, a failed build, a cancel, an unknown profile, a second runner), and the Rust unit tests in `rebuild.rs`.

Not covered by a test: the real managed build, the Tauri IPC handler call itself, and the dialog in a real window. Try it once by hand after building the desktop app.

## Desktop-only cleanup planning (not active in rebuild)

`scripts/StopStaleDesktop.ts` exports the pure `planDesktopCleanup(running, root, mode?, self?)` helper. It consumes a process snapshot and returns `targets` (process records and taskkill arguments) and `ambiguous` records; it lists no processes, runs no commands and changes no registration. `DesktopCleanupMode.Full` is the default and uses the existing `staleOf` selection with `/PID <pid> /T /F`. The existing CLI, `stopStaleDesktop`, parallel-instance cleanup and rebuild swap still perform full cleanup.

Explicit `DesktopCleanupMode.DesktopOnly` plans only positively identified `agent-harness-app.exe` processes inside the checkout's Tauri target directory. Executable metadata or the command's first executable token must supply an absolute path; available name, path and command metadata must agree. Missing or conflicting identity and invalid or duplicate PIDs are returned as ambiguous without commands. Foreign executables and the caller are excluded. Parent links and data-folder arguments do not grant desktop identity: engines, owners, workers, managed runtimes, launchers and Vite are not selected, even when they are parents or children of the desktop. Each desktop-only target has `/PID <pid> /F`, never `/T`.

This is a planning seam for future independent background ownership, not a swap-survival guarantee. A snapshot can become stale, including through PID reuse. Before enabling desktop-only cleanup in rebuild:

- Give the engine/owner and workers an independent lifetime: desktop exit, launcher shutdown and native job-object/sidecar teardown must not terminate them.
- Establish a durable, authenticated owner identity and reconnect protocol so the replacement desktop reattaches to the same engine, sessions and running turns. Recovery must distinguish a live owner from an abandoned turn.
- Revalidate process identity immediately before executing a plan, fail closed on ambiguity or stale identity, and retain bounded failure reporting. A plan alone is not authorization to execute it later.
- Coordinate registration, runtime-generation retention and build cleanup so a running owner's resources remain usable across the swap.
- Prove ongoing turn and worker survival, reconnect, cancellation and failure recovery across a real swap before switching the rebuild caller to this mode.

`tests/scripts/StopStaleDesktop.test.ts` exercises this seam with synthetic process snapshots and a mocked taskkill interpreter, including parent-linked engines/workers, ambiguous identity and unchanged default full plans. It does not launch or terminate processes.
