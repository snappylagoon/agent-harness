# Compiled build: the host in one executable

`bun build --compile` can ship the host, the libSQL store and the extractors as one file (the desktop sidecar and the CLI). The measurements and the Tauri notes are in [specs/COMPILE_SPIKE.md](specs/COMPILE_SPIKE.md). This page is how to do it.

## Windows local managed resources

Run these commands from the Agent Harness repository root on Windows:

| Command | Purpose |
| --- | --- |
| `bun run agha:run:windows:local` | Build and launch locally |
| `bun run agha:build:windows:local` | Build the debug executable without an installer |
| `bun run agha:launch:windows:local` | Launch an existing build |
| `bun run agha:prepare:windows:local` | Prepare managed resources |
| `bun run agha:package:windows` | Run the existing Tauri installer build |

The engine bundle does not capture any CLI location. Codex, Claude Code, Grok, Antigravity and Pi are found at run time (`availability/CliRuntime.ts`, [HARNESSES.md](HARNESSES.md)) from a rebuilt PATH, with an allow-listed environment: no token, API key or credential file is read or embedded, and an install after the build is seen. See [SUBSCRIPTION_HARNESSES.md](SUBSCRIPTION_HARNESSES.md).

If Bun refuses the cache-directory rename with `EPERM`, preparation uses a bounded Windows PowerShell move after checking both paths remain under the managed resource root. An existing destination is refused.

`bun run agha:prepare:windows:local` stages the fixed bootstrap-only controller, normal desktop engine, native owner and measured Bun runtime under `src-tauri/resources/managed/<content digest>`. Both JavaScript entries use `BuildSidecar --script --minify`; their complete relative asset closures and the normal model catalogue/system prompt are retained. The command accepts no alternate entry or packed-build option. It stages the selected generation and its install descriptor together under `src-tauri/resources/managed/active/`. Windows Tauri copies only that directory to `managed/` in the output, so older cached generations stay outside the package. `bun run agha:build:windows:local` prepares those resources and builds an embedded debug app without creating an installer or signing artifacts.

Preparation keeps a local build cache in `resources/managed/build-cache/` for the controller, engine, speech package, native owner and normal launcher. Keys cover relevant toolchain and build inputs. Recorded bundle dependencies and cached output bytes are checked before reuse, and changed inputs or damaged cache entries rebuild their stage. The catalogue and system prompt are copied from their selected sources on each preparation. A byte-identical active generation keeps its install descriptor and resource timestamps.

The build embeds the bounded installation descriptor in the native executable. The default Windows loader uses that compiled descriptor and the fixed resource directory, verifies and pins every selected artifact, and registers the existing bootstrap-only controller. A missing preparation, changed artifact, reparse path or unknown role refuses startup; a runtime record or environment manifest cannot supply replacement authority. The ordinary data directory remains the app data directory (or the existing explicit `AGENT_HARNESS_DATA_DIR` test override); native custody uses a separate `managed-desktop` child. The fixed normal engine selects the desktop plugin profile and real model catalogue rather than the consumer fake profile.

The fixed normal launcher is `bun run agha:launch:windows:local`; `bun run agha:run:windows:local` runs the build and then that launcher. It selects the prepared measured Rust outer; that outer validates its compiled engine/helper closure before resolving only the shipped DeepSeek and OpenRouter environment references. A protected anonymous pipe feeds a separate normal-only publisher. The native owner binds the exact current directories, generations, desktop birth, engine closure and one intentional launch, consumes once before spawn, and places available values only in that engine's environment. Every publisher, desktop, controller and query child starts with a scrubbed environment. Missing values leave those models unavailable; a direct keyless app launch cannot inherit them as a fallback. The local build and launcher check whether the registered owner is still running. If the owner has exited, they back up the deployment directory and retire the stale registration even when it matches the current build. The build leaves an owner in another checkout running. At launch the verified desktop using the selected database is stopped before the replacement starts (see APP_REBUILD.md). If startup fails, the desktop reports the failed connection stage and its managed error code when available.

The normal profile mounts the existing env-only secrets resolver and live redactor; it supplies no environment map, file provider or database secret store. Synthetic native/Host resolution, independent normal-custody review, and matching production noflag startup/quit/reopen checks pass. The ordinary person UI consent flow also passed through a separately measured test-owned Engine using real registered tools and native pages; it is not the production Engine or another model acceptance. See the [normal local release report](specs/reports/2026-12-14-normal-browser-release.md). Provider values never enter records, arguments, diagnostics or secret-derived hashes. Owned buffers are cleared where supported; the outer and engine OS/runtime environment memory remains live until process exit, without a same-user secrecy guarantee. The task-only acceptance publisher stays separate. No full SelfEdit Driver, Source/Runtime/storage workers, scan endpoint or arbitrary source executor is installed by these commands. The [genuine browser acceptance report](specs/reports/2026-12-14-visible-deepseek-v2-verification.md) remains the genuine model proof. The source candidate now has a measured normal local launcher; coordinator extraction/integration and an approved stopped-writer backup still precede any running user app restart.

Before replacing an existing local app, quit its exact managed owner and confirm both jobs stopped and registration retired. Retain the prior executable and its complete resources. Copy the complete backend data directory, including SQLite WAL/SHM, while writers are stopped; verify the copy before new writes. If custody or copy integrity is unknown, stop the upgrade. The disposable rollback proof restores an old-main-created backup into a fresh directory and reopens it with the old Host; it does not prove that the old Host accepts a newly modified database or that WebView profiles can be rolled back. No live user data was used.

The sidecar always writes its logs to `<data>/logs/` (`host.log`, `sidecar.log`, and from the Tauri shell `sidecar-stderr.log`): see [LOGGING.md](LOGGING.md).

## What a bundle cannot do, and the options that replace it

A bundler follows `import` statements it can read. The harness imports some things by name or location at run time, so a program that is bundled hands them over as values.

| Run-time import | Option that replaces it |
|---|---|
| A plugins row's `module` (`loader.import(row.module)`) | `modules` on `createHost` and `bootHarness`: specifier to module namespace. A row whose module is in the map mounts that module and is never resolved or imported (rows not in the map load as before) |
| The storage driver (`import("storage-mikro-libsql")`) | The same `modules` map, keyed by the driver's package name (`PACKAGES` in `packages/storage/src/Storage.ts`); the `storage` plugin reads it, `openStorage(url, { modules })` takes it directly |
| The extractor Worker's file (`new URL("./ExtractWorker.ts", import.meta.url)`) | `workerUrl` on `FileExtractors` (and `workerUrl` in the `extractors` row's options): where the worker entry is |
| The extractor module a job names (`import(spec.module)`; inside one executable every file's `import.meta.url` is the executable) | The worker entry `@agent-harness/plugin-extractors/Worker` lists the shipped extractors (`registerWorkerExtractors(defaultExtractors())`), and the worker finds them by name. An extractor that is not shipped still loads from its `module` |

Nothing changes when the options are absent. A worker entry has no top-level `await`: a job posted before `onmessage` is set is lost.

## The program

`tests/host/compiled/Hello.ts` is the smallest complete one. The shape:

```ts
import * as storage from "@agent-harness/plugin-storage/Storage";
import * as libsql from "storage-mikro-libsql";
// ...one import per module a row names

const extractors = new FileExtractors({ workerUrl: new URL("./Worker.ts", import.meta.url) }).register(docxExtractor);
const host = await createHost({
  plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:./data/app.db" } } /* ... */],
  modules: { "@agent-harness/plugin-storage/Storage": storage, "storage-mikro-libsql": libsql /* ... */ },
  extractors,
});
```

## The shipped entries

The rules for code that runs in a bundle, and the guards that enforce them, are in [BUNDLE_CONTRACT.md](BUNDLE_CONTRACT.md). Two programs of this checkout are built this way, and both hand the host the same module map (`BUNDLED_MODULES` in `apps/agent-harness-api/src/Modules.ts`, public as `@agent-harness/api/Modules`): every module the shipped plugins files name (clock, storage, models, providers, harnesses, seams, tools, trace, auth, secrets, skills, prompts, commands) and the libSQL driver. A row naming a module that is not in the map still loads by name, so the map is an addition and not a restriction. `bundledOptions()` returns the map, and inside a compiled executable also `extractors: { defaults: true, workerUrl }` (the worker beside the executable); from the sources it returns the map only.

| Program | Entry | What it is |
|---|---|---|
| The sidecar and the standalone `agent-harness-api` | `apps/agent-harness-api/src/Sidecar.ts` | The API server ([API_SERVER.md](API_SERVER.md)): token from `AGENT_HARNESS_LAUNCH_TOKEN`, data folder from `--data` or `AGENT_HARNESS_DATA_DIR` (default `./data`), the base of the sessions' working folders from `--workspaces` or `AGENT_HARNESS_WORKSPACES_DIR` (the desktop app sets it to `Documents/Agent Harness`; the module map is unchanged), the user's command files from `--commands` or `AGENT_HARNESS_COMMANDS_DIR` (the desktop app sets it to `<app data>/commands`; the `commands-examples` module embeds the five example commands as text, so no folder is shipped), stops when standard input closes (on by default here), on `POST /api/v1/harness/shutdown` and on a signal. With no plugins file it runs the consumer set (`apps/agent-harness-api/src/ConsumerPlugins.ts`, the rows of `config/plugins.consumer.yaml` with the database and the file store in the data folder, and the model `fake:scripted`); `--plugins` or `AGENT_HARNESS_PLUGINS` names another file |
| `agha` | `apps/agent-harness-cli/src/bin.ts` | The command line ([CLI.md](CLI.md)): `serve` and `--local` pass the same map |

`bun run --cwd apps/agent-harness-api build` and `bun run --cwd apps/agent-harness-cli build` build them into `dist/`; `bun run app:sidecar` builds the first as the Tauri sidecar file (`apps/agent-harness-app/scripts/PrepareSidecar.ts`: the entry above, `--minify`, the worker as a second entry, `binaries/agent-harness-api-<target triple>[.exe]`). Both are about 124 MB on Windows x64.

A plugin module added to a shipped plugins file must be added to `BUNDLED_MODULES` too; `tests/api/Modules.test.ts` fails for one of `config/plugins.consumer.yaml` that is missing.

The host's `extractors` option takes `true`, a `FileExtractors`, or the options of the `extractors` row (`{ defaults, workerUrl, limits }`). Use the row form with `workerUrl` in a compiled program: a `FileExtractors` instance does not survive the kernel's options (the seam failed to mount and attachments were skipped, with no error).

## Building

```
bun scripts/BuildSidecar.ts <entry.ts> <out> --minify --worker plugins/extractors/src/Worker.ts
```

Flags: `--minify` (3 MB smaller, starts a little faster), `--sourcemap` (inline, +5 MB), `--registered-workers` (ship every worker of the registry, `WORKERS` in `packages/core/src/Workers.ts`: the extractor and the grep worker; every program build passes it), `--worker <file>` (one more extra entry, repeatable), `--target bun-<os>-<arch>` (default: this machine). The script is a script and not the bare CLI because libSQL needs a build plugin: the `libsql` package loads its native addon with a computed `require`, so the plugin rewrites that one line to a literal path and the bundler embeds the `.node` file. The script also names every entry flat, so the worker lands beside the main entry and `new URL("./Worker.ts", import.meta.url)` finds it (the file name is the worker's own).

The first run of a new executable can take several seconds to half a minute (antivirus scans it); later runs start in under a second. A compiled binary reads `.env` and `bunfig.toml` from its working directory; build with the CLI flags `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig` through your own script if it holds credentials. Leave `reload` off: the reloader bundles at run time and is not tested in a compiled binary.

Only Windows x64 was run. The addon is chosen per target from `node_modules/.bun` or `node_modules`; another platform's package is installed only on that platform, so a cross build needs it installed.

## Explicit trusted Bun script bundles

`bun --no-env-file scripts/BuildSidecar.ts <entry.ts> <output.js> --script --minify [--registered-workers]` builds a separate local script tier. It emits the entry, its relative native assets and `<output.js>.manifest.json`. The manifest pins the actual Bun runtime, entry and every emitted companion by SHA256; each companion also has a byte count. There are at most 32 companions, each at most 64 MiB. Installers must retain and verify that whole closure; copying only the JavaScript file loses libSQL's native addon. Invoke the pinned runtime with `--no-env-file` and the selected script. `--build-id <sha[-dirty]>` fixes the build id instead of reading git: the managed desktop preparation reads it once and passes it to the driver and the engine build, so the two bundles cannot get different ids (`managed_build_identity_changed`).

This mode supports one local entry. Cross-target script builds are refused. With `--registered-workers` the workers are built in a second pass as `.js` companions beside the entry (`Worker.js`, `GrepWorker.js`, `StallWatchdogWorker.js`) and pinned in the manifest like any asset. It does not enable managed installation or self-edit promotion. A disposable relocated sidecar test proves real local database and SDK operations without workspace imports; native custody, desktop acknowledgment and full swap acceptance have separate gates. Script bundles do not count as packed executable acceptance.

The private `scripts/selfedit/DesktopControllerEntry.ts` entry is the baseline native desktop bootstrap controller. It accepts only the native installer's strict prepared/bootstrapped records on stdin, measures its actual process birth, checks retained roots and generations, and pins the exact helper/runtime/script/companion closure. It never begins a job during bootstrap. The real desktop client must complete its SDK reads and native ACK before this controller observes probation and releases initial admission. Native custody retains the controller and engine after page transport closes; explicit native shutdown stops both. Sanitized startup refusals are written under the private working directory without input values or credentials.

For private self-edit proof and swap, a trusted script artifact's path and SHA256 identify its manifest file. Review therefore pins the entry, companions, runtime and build ID together. Activation preserves relative names in an immutable directory named by that manifest digest, and preflight resolves the entry through the verified manifest. Private swap script invocations use `--no-install --no-env-file`: a missing computed dependency must fail instead of downloading code outside the reviewed closure. The runtime must match the controller's actual Bun executable; this tier does not authorize an arbitrary runtime upgrade. Single-file artifacts remain a separate format. These artifact checks do not enable the pending full job driver.

`SelfEditDesktopControllerWindows.test.ts` exercises that actual bundled entry and sidecar with the native retained desktop client, SDK ACK, release notification and zero-process shutdown. This is native/module integration evidence, not full Tauri shell, installer or self-edit swap acceptance. The baseline controller performs no job dispatch; full source/recovery/promotion wiring remains a separate feature gate.

The private `scripts/selfedit/RuntimeWorker.ts` entry performs short canonical job reads or supervisor-journal catch-up in a separate owned process. It verifies private references and actual retained controller membership before opening storage, closes storage before publishing its result, and requires `--no-install --no-env-file`. The surviving controller must also confirm the worker's native process tree has exited before taking a snapshot or releasing admission. Catch-up requires the original configuration anchor, saved desktop ACK and matching engine probation; the worker does not release admission. A disposable native test covers canonical reads and process exit. Positive desktop catch-up and full driver acceptance remain pending, as does installed deployment scope binding to a retained directory identity; current generation-file identities cannot supply that authority.

The private `scripts/selfedit/SourceWorker.ts` entry also requires both flags and a hash-pinned launch manifest. It verifies the actual Bun runtime, script entry and companion closure, then proves native controller membership before opening its captured Host or storage. Observer cleanup failure still attempts runtime teardown and prevents result publication. These worker checks do not enable full installed job execution; trusted native registration of the configuration, worker closures and actual directory identity remains required.

## Check

`COMPILED_BUILD=1 bun test tests/host/CompiledBuild.test.ts` builds `tests/host/compiled/Hello.ts` and runs it (a turn that ends `final_answer`, and a docx extracted in the compiled worker). It is skipped without the flag: it writes a 120 MB file and takes 10 to 60 s.

`COMPILED_BUILD=1 bun test tests/host/SidecarBuild.test.ts` builds the sidecar and the CLI, starts the sidecar on a free port as the app does (token in the environment, standard input open), calls `/healthz`, creates a session and runs a scripted turn to `final_answer` through the SDK, attaches a docx and reads its text units (extracted in the compiled worker), stops it by closing its standard input, and runs the compiled `agha --local config`. Each step has a limit and prints `STALE: <step>` when it passes it. It took about 7 s on Windows x64 once the executables had been scanned (the first start of a new executable can take 10 to 15 s). `tests/api/Modules.test.ts` is the part that needs no compiling. `tests/host/CompiledOptions.test.ts` proves the options without compiling.

UI plugin code modules (contract 5, [UI_PLUGINS.md](UI_PLUGINS.md)) are prebuilt `.js` and `.css` files built in the plugin workspace and installed as files: the sidecar compiles nothing for them, so `Bun.build` inside the compiled binary is not needed for them (decided, not tested).

### Option values through the plugin loader

A module that comes from the module map mounts through the plugin loader, which copies option values; a source host mounts a workspace module as a file row, with its options intact. The copy keeps plain data and functions. A class instance, a `Date`, a `Map`, a `Uint8Array`, an `AbortSignal` or an emitter arrives as a plain object without its prototype (`tests/api/LoaderOptions.test.ts`). So the host gives every seam a value it built as a function that returns it, `{ source: () => value }`: the `files`, `extractors`, `secrets`, `access`, `auth` and `localTranscriber` seams. A seam that fails to mount now fails `createHost` (`the <key> seam did not mount: ...`) instead of being silently absent. `tests/api/SeamOptionsCompiled.test.ts` mounts each one from the map.

## The bundled speech engine

On-device dictation runs the `transcribe-cpp` engine in a child process. The engine is native code, and a compiled program embeds only JavaScript, so the engine is not inside the binary: it ships as plain files in a resource folder (spike and launch rules: `docs/specs/2026-12-16-dictation-transcription-client-plan.md`, "Spike t2"). The model is not bundled; it is downloaded after the person agrees.

- **Pinned packages.** `packages/host/package.json` pins `transcribe-cpp` and `koffi` (exact versions) and the five `@transcribe-cpp/<target>` packages as optional dependencies (`win32-x64-cpu-vulkan`, `darwin-arm64-metal`, `darwin-x64-cpu`, `linux-x64-cpu-vulkan`, `linux-arm64-cpu-vulkan`). Bun installs only the one that matches the build machine.
- **The packaging step.** `scripts/PackageEngine.ts <out dir> [<platform>-<arch>]` copies `transcribe-cpp`, `koffi`, its `@koromix/koffi-<os>-<arch>` addon and the matching `@transcribe-cpp/<target>` package (with their licenses) below `<out>/speech-engine/<platform>-<arch>/`, and bundles the engine worker to `worker.js` beside them. JavaScript packages stay in `node_modules/`. On Windows, the transcribe DLLs live in `native/` and the Koffi addon in `native/koffi/`; other platforms retain the npm package layout. The target-to-package table lives in the host Catalogue; the script derives `ENGINE_PACKAGES` from it.
- **Managed desktop builds.** Run `bun scripts/PackageEngine.ts --plan [target]` to print the packaging plan and worker entry as JSON without copying files. The target defaults to the current platform and architecture. Append `--record-inputs <file>` to the packaging command to record the worker build inputs for cache validation. The file contains a JSON array of paths or `null` if build metadata is unavailable.
- **The build check.** The same step fails (non-zero exit), naming the package or the native file (`transcribe.dll`, `libtranscribe.dylib`, `libtranscribe.so`, `koffi.node`), when a package is missing or incomplete. `win32-arm64` has no published engine: it writes nothing and does not fail; the host then reports dictation as unavailable.
- **Where it runs.** `bun run sidecar` (macOS, Linux) calls it into `src-tauri/resources/speech-engine/`, and `tauri.macos.conf.json` and `tauri.linux.conf.json` bundle that folder (not the base `tauri.conf.json`: on Windows the folder does not exist, and naming it there made Tauri's build script fail with "resource path `resources\speech-engine` doesn't exist"; `tests/app/Packaging.test.ts` holds the table). The Windows managed preparation calls it into the stage, so the folder lands in `resources/managed/<digest>/speech-engine/win32-x64/`; every file is hashed and the content digest covers the set, so a changed engine makes a new version directory. The descriptor in `install.json` is unchanged.
- **Windows.** The child driver supplies the packaged `native/transcribe.dll` through `TRANSCRIBE_LIBRARY`, and the worker directs Koffi's resources lookup to `native/`. These shallow paths avoid backend discovery failures under the deep managed-build directory: the old npm paths could leave the engine with zero usable compute devices even when the model, CPU and GPU were available. Rebuild the desktop after this layout change; downloading the model again does not repair engine packaging. A loaded library locks its files. The engine child exits on the idle unload and when the app quits, so an update can replace the folder. The engine needs the Microsoft Visual C++ 2015-2022 x64 runtime 14.40 or newer on the machine (older ones crash with an access violation); the packaging step does not copy it.

The sidecar bundle step has a local hook: when `AGENT_HARNESS_MODEL_PROFILE` names a profile with `local/profiles/<name>/modules/*.ts`, `scripts/BuildSidecar.ts` bundles those modules as local modules of the engine. `bun run local <script> [args]` runs a script from `local/scripts/`. A clean checkout has no `local/` folder and bundles nothing extra. See [LOCAL_EXTENSIONS.md](LOCAL_EXTENSIONS.md).
