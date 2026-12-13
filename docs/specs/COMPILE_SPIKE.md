# Compile spike: shipping the sidecar and the CLI as one binary

Status: spike done; the product changes below (items 1 to 5, and the build script of item 6) are built, see [../COMPILED_BUILD.md](../COMPILED_BUILD.md): `modules` on `bootHarness`/`createHost`/`openStorage`, `FileExtractors({ workerUrl })`, the worker finds shipped extractors by name (`@agent-harness/plugin-extractors/Worker`), `scripts/BuildSidecar.ts`; a compiled hello passes without the spike workarounds (`tests/host/CompiledBuild.test.ts`, 2 s build, 9 s first run). Items 7 to 9 (sidecar entry, reload, locked file) are not built. Answers the first risk of [SDK_CLI_API_UI_PLAN.md](SDK_CLI_API_UI_PLAN.md): does `bun build --compile` work for the host, libSQL's native addon, the extractor Worker and `unpdf`, `fflate` and `fast-xml-parser`? **Yes, with a build script and a few small product changes; no product code was changed by the spike.** Scripts and how to run them: `spikes/compile/README.md`. Measured with Bun 1.4.5, Windows 11 x64, one machine, other agents running; macOS and Linux are untested.

## Recommendation

**One binary** (`bun build --compile`, `--minify`), built by a script (not the bare CLI), for both the desktop sidecar and the CLI. About 124 MB on disk (about 57 MB gzipped, so the installer is smaller), 0.6 s from spawn to ready, 146 MB resident. The Bun runtime alone is 110 MB, so a "runtime plus sources" fallback is no smaller (128 MB) and is slower; keep it only as the fallback if a later Bun release breaks the recipe. The `bun:sqlite` store is a real alternative to libSQL for the sidecar (below): 10 MB smaller and a faster start, but it is a different store, so the libSQL recipe is the default.

Three conditions: (1) the product changes in "What the product code needs" (without them the recipe works through virtual modules and a worker shim kept in the build, which is fragile); (2) sign the binary or accept the first-run delay (below); (3) the shell stops the sidecar by closing its stdin, because Windows has no SIGTERM.

## What worked and what did not

| # | Question | Result |
|---|---|---|
| 1 | Hello host (`createHost`, libSQL file, fake provider, one turn) under `bun` | Works. Ready in 0.4 s, whole run 0.6 s |
| 1 | Compiled with a bare `bun build --compile` | **Fails.** The kernel and `storage` import their modules by name at run time (`loader.import(row.module)`, `import(packageName)`); a bundler cannot see them: "no storage plugin is mounted" |
| 1 | Same, modules registered as virtual modules (`Bun.plugin`, `build.module`) | Works for the plugin modules. `libsql` then fails: `Cannot find module '@libsql/win32-x64-msvc'` (it does `require(`@libsql/${target}`)` with a computed name) |
| 1 | libSQL native addon **embedded** | **Works.** A build plugin rewrites that one line to `require("<path>/index.node")`; the bundler embeds the 8.9 MB `.node` file in the executable and loads it at run time. Needs `Bun.build` (the API), not the CLI, to run the plugin |
| 1 | `bun:sqlite` store (`sqlite:` URL, `storage-mikro-sqlite`) | Works, no native file, no build plugin |
| 1 | `--minify`, `--sourcemap` | Both work. `--minify` is 3 MB smaller and starts slightly faster; `--sourcemap` (inline) adds 5 MB |
| 2 | Extractor Worker in a compiled binary | Works with a recipe (below). Naive: `ModuleNotFound resolving "B:\~BUN\root\ExtractWorker.ts"` |
| 2 | `unpdf` (pdf.js), `fflate`, `fast-xml-parser` | Bundle and run: docx, pptx, xlsx, PDF and text extracted inside the binary (units match the fixtures) |
| 3 | `Bun.serve`: REST and WebSocket on one random loopback port, bearer token from the environment (constant time), `/healthz`, feed with a cursor | Works, compiled and under bun |
| 3 | Clients | A Bun client (all checks pass) and **headless Edge** (Chromium, the WebView2 engine): `fetch`, 401 without the token, `WebSocket` authenticated through a subprotocol, reconnect from a cursor after a "sleep" with no gap and no duplicate |
| 3 | Stop on stdin close | Works (exit 0 in under 10 ms) |
| 3 | Stop on `POST /v1/shutdown` | Works (exit 0) |
| 3 | Stop on a signal | **Not on Windows.** `proc.kill("SIGTERM")` and `SIGINT` end the process at once, handlers do not run. Ctrl-C in a console does run a `SIGINT` handler (not tested here) |
| 4 | One binary: host, libSQL file store, local file store, extractors, server, token | **Works.** Turn ends `final_answer`; a docx and a PDF attached through REST are `ready` with 1 unit each; the feed carries the events; stdin close exits 0 |
| 5 | Tauri sidecar | Requirements below; not run (no Tauri or Rust installed) |
| 6 | Fallback: `bun build` bundle (no compile) plus the Bun runtime | Works: 7 MB bundle + 2.4 MB worker + 9 MB native modules beside it; 0.9 s to ready |
| 7 | Other platforms | Windows only tested |

## Commands and flags that work

```
cd spikes/compile
bun build.ts sidecar.ts out/sidecar.exe --minify --worker ExtractWorker.ts      # the real shape
bun build.ts hello.ts out/hello.exe                                             # no extractors: no --worker
```

`build.ts` calls `Bun.build({ entrypoints: [main, worker], compile: { target: "bun-windows-x64", outfile }, minify, sourcemap, plugins })`. Its one plugin patches `libsql/index.js` as above and picks `@libsql/<platform>` from `node_modules/.bun`. The bare CLI (`bun build --compile main.ts worker.ts`) is enough for the worker, not for libSQL. Other flags of the CLI seen in `bun build --help` that matter here: `--windows-hide-console`; `--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig` (a compiled binary reads `.env` and `bunfig.toml` from its working directory by default: turn both off for a sidecar that holds a token and credentials); `--asset` (embed a file); `--bytecode` (untested here, may cut start time).

Three things the recipe needs, found by trying:

1. **Plugin modules by name.** The entry imports every module a plugins row may name and registers it as a virtual module under its specifier before the kernel boots (`registry.ts`, `Bun.plugin` with `build.module(specifier, () => ({ exports, loader: "object" }))`). Also `storage-mikro-libsql` (the driver `storage` imports by name).
2. **A working folder outside the repository.** `Boot.packageSource` calls `Bun.resolveSync(specifier, cwd)`; when it fails it reads `package.json` files from the cwd to say "does not export". Inside the checkout it finds them and refuses the embedded module; from any other folder it falls through to the loader and the virtual module. A sidecar must set its cwd to its data folder anyway.
3. **The Worker.** In a compiled executable every bundled file's `import.meta.url` is the executable's own URL (`file:///B:/%7EBUN/root/<exe>`).
   - `new Worker(new URL("./ExtractWorker.ts", import.meta.url))` resolves to `B:/~BUN/root/ExtractWorker.ts`: that is where an extra entry point lands **when it sits in the same folder as the main entry** (entries land at their path relative to their common folder). So `spikes/compile/ExtractWorker.ts` is a two-line file next to the main entry that imports the product's worker; list it as a second entry.
   - The product worker does `import(spec.module)` with `spec.module` = the extractor file's `import.meta.url` = the executable's URL. Importing that resolves to the main module (it hung: every extraction timed out). `ExtractWorkerPre.ts` is imported first, registers the shipped extractors as a virtual module and, in a `message` listener that runs before the product's, rewrites `spec.module` to it.
   - **No top-level `await` in the worker entry.** A job posted before `onmessage` is set is lost (a first version with `await import(...)` timed out).

## Measurements

Wall times include the process start; "cold" is the first run of a freshly built file, "warm" the median of the next seven. Resident memory is after the turn. One machine, other agents running: read them as orders of magnitude.

| Program | Size | Cold | Warm | Ready | RSS |
|---|---|---|---|---|---|
| hello, `bun hello.ts` (libSQL) | n/a | 1.0 s | 1.03 s | 0.41 s | 174 MB |
| hello, compiled, libSQL, plain | 125 MB | 7.4 s | 0.80 s | 0.32 s | 163 MB |
| hello, compiled, libSQL, `--minify` | 122 MB | 6.8 s | 0.76 s | 0.33 s | 159 MB |
| hello, compiled, libSQL, `--sourcemap` | 130 MB | 7.4 s | 0.78 s | 0.32 s | 162 MB |
| hello, compiled, `bun:sqlite`, plain | 117 MB | 6.6 s | 0.57 s | 0.13 s | 152 MB |
| hello, compiled, `bun:sqlite`, `--minify` | 114 MB | 2.1 s | 0.54 s | 0.13 s | 148 MB |
| hello, `bun hello-sqlite.ts` | n/a | 0.85 s | 0.84 s | 0.25 s | 163 MB |
| server only (REST, WebSocket, token), compiled `--minify` | 110 MB | 5.9 s | 0.04 s to listening | 10 ms | 24 MB |
| server only under bun | n/a | n/a | 0.07 s | 9 ms | 27 MB |
| **sidecar**, compiled, `--minify` | 124 MB | 2 to 30 s | 0.6 s to ready | 0.34 s | 146 MB |
| sidecar, compiled, plain | 127 MB | 2.2 s | 0.65 s to ready | 0.34 s | 146 MB |
| sidecar as a `bun build` bundle (7 MB + 2.4 MB worker + 9 MB native modules), run with `bun` | 18 MB + 110 MB runtime | n/a | 0.9 s to ready | 0.6 s | 147 MB |

Other sizes: `bun.exe` 110 MB (a compiled "hello" is the runtime plus the bundle, so the runtime is nearly all of it); the minified sidecar gzips to 57 MB, `bun.exe` to 52 MB. Inside the sidecar: a scripted turn about 160 ms, a docx 50 to 90 ms, a PDF about 100 ms (each in a Worker started per file).

**Cold start is dominated by the antivirus.** The first run of a freshly built executable took 2 to 15 s, and once over 30 s (a check that waited 30 s gave up: `STALE`); from the second run it is 0.5 to 0.8 s. See the risks. A compiled binary is faster than the same program under `bun` (0.8 s against 1.0 s) because the bundle is already parsed.

## What the product code needs

None of these is needed to make the spike run (the scripts work around each), and none was changed. Each makes the compiled path first-class and removes a workaround.

1. `packages/kernel/src/Boot.ts` (`start`, `packageSource`, `loader.import`): a way to give the kernel its modules as values: a `modules` map (specifier to module namespace) on `bootHarness` and `createHost`, tried before the loader and before the package lookup. Reason: the specifier import cannot be bundled, and the lookup from the cwd is fragile (condition 2 above).
2. `packages/storage/src/Storage.ts` (`loadAdapter`, `PACKAGES`): the same map, or static imports behind a build flag, for `import(packageName)`. Reason: same.
3. `packages/sessions/src/files/ExtractWorker.ts`: find the extractor by name from the shipped list (`plugin-extractors` `defaultExtractors()` or a registry the worker imports) instead of `import(spec.module)`; keep `spec.module` for third-party extractors. Reason: `import.meta.url` is the executable's URL in a bundle, so `worker.module: import.meta.url` (Docx, Pdf, Pptx, Text, Xlsx in `packages/plugin-extractors/src`) cannot name a file.
4. `packages/sessions/src/files/Extractor.ts` (`runInWorker`): take the worker location from an option of `FileExtractors` (default as now) so a build can name `B:/~BUN/root/ExtractWorker.ts`, or document that the worker entry sits beside the main entry. Reason: the path is only right by the same-folder rule.
5. `packages/sessions/src/files/ExtractWorker.ts`: no top-level `await` before `onmessage` is set (it has none today; keep it so, and say it in a comment). Reason: a lost first job.
6. `packages/storage-mikro-libsql` (or `packages/storage/src/orm/mikro/Begin.ts` neighbours): nothing to change if the build keeps the plugin; the alternative is to load the addon ourselves with a literal `require`. Reason: the computed `require` in the `libsql` package.
7. A sidecar entry (`apps` or `packages/api`, not written): `process.stdin` close and `POST /v1/shutdown` both call `host.dispose()`; do not rely on signals on Windows. Reason: measured above.
8. `packages/kernel` reload (`Reloader`) uses `Bun.build` at run time: leave `reload` off in the sidecar. Not tested in a compiled binary.
9. Observed, not caused by compiling: after `host.dispose()` the database file stays locked until the process exits (`EBUSY` removing the temp folder), with libSQL and with `bun:sqlite`. Matters for deleting a data folder from the app and for tests; worth its own look.

## Tauri sidecar requirements (v2 docs, read; not run)

- **Binary name.** In `src-tauri/tauri.conf.json`, `bundle.externalBin: ["binaries/agent-harness-api"]`. The file must exist as `src-tauri/binaries/agent-harness-api-x86_64-pc-windows-msvc.exe` (the name, a dash, the target triple from `rustc --print host-tuple`, then `.exe` on Windows). Our compile output is renamed to that. One file per platform to ship (`aarch64-apple-darwin`, `x86_64-unknown-linux-gnu`, and so on).
- **Permission.** In `src-tauri/capabilities/default.json`: `shell:allow-spawn` (and `shell:allow-kill`, `shell:allow-stdin-write`) with `{ "name": "binaries/agent-harness-api", "sidecar": true, "args": [...] }`, where `args` is `false` (none), `true`, or a list of literals and `{ "validator": "<regex>" }`. The token must not be an argument (a command line is visible to other processes): pass it by environment. The plugin needs `tauri-plugin-shell` registered with `.plugin(tauri_plugin_shell::init())` and Rust 1.94 or later.
- **Starting it.** Rust: `app.shell().sidecar("agent-harness-api")` (the bare name, not the path), `.args([...])`, then `.spawn()`, which returns `(rx, child)`. JavaScript: `Command.sidecar("binaries/agent-harness-api", args, { env, cwd })`. `SpawnOptions` has `env` (key and value strings), `cwd`, `encoding` and `processGroup`. The docs do not show `env` in the sidecar page; it is in the JavaScript reference. Set `cwd` to the app data folder (condition 2) and `env` to `{ AGENT_HARNESS_TOKEN, ... }`.
- **Reading it.** stdout and stderr arrive one event per line (`CommandEvent::Stdout`, `Stderr`; in JavaScript a `data` event). The sidecar prints one JSON line `{"event":"listening","port":N,"url":"http://127.0.0.1:N"}`; the shell reads it, then polls `GET /healthz`, then gives the webview the URL and the token. A `close` event (`code`, `signal`) and an `error` event report an exit or a failed start.
- **Stopping it.** `child.kill()` ends the process; on Windows that is a hard terminate, so no handler runs (measured with `proc.kill`). Do this first: `child.write("\n")` is not enough; close its stdin (drop the child's stdin, or send a shutdown request over REST with the token) and wait up to a few seconds for `close`, then `kill()`. Set `processGroup: true` so the kill reaches children (a job object on Windows). The sidecar treats stdin close as "stop" (spike 3).
- **Webview.** The page talks to `http://127.0.0.1:<port>` and `ws://127.0.0.1:<port>`: the app's content security policy must allow those in `connect-src` (the docs fetched here do not cover it; check against WebView2). The browser WebSocket cannot send headers, so the token goes in the subprotocol (`bearer.<token>`), as the spike does, never in the URL.
- **Not covered by the docs I fetched:** `Child.kill` on Windows beyond `processGroup`, a stdin close from Rust, and the CSP for loopback.

### Risks of an unsigned compiled binary

Not tested (no signing certificate; one machine). Observed: the first run of a new executable took 2 to 15 s and once more than 30 s, which looks like Defender scanning a new, unsigned, 120 MB file (later runs were 0.6 s). Expect SmartScreen to warn on a downloaded unsigned installer, and some antivirus products to flag a Bun-compiled executable (a self-extracting runtime that loads an embedded `.node` file is a common malware shape). Plan: sign the installer and the sidecar, keep the file hash stable between releases, and show a "starting" state in the app that tolerates 30 s on the first launch. The embedded `.node` file is written to a temporary folder when it loads; a locked-down machine that blocks execution from temp would stop libSQL (the `bun:sqlite` store has no such file).

## Fallback measured: the runtime plus the sources

- **Bundle, no compile.** `bun build sidecar.ts ExtractWorker.ts --target bun --outdir dist --external libsql`, then `ExtractWorker.js` renamed `ExtractWorker.ts` (the product starts it by that name) and `libsql`, `@libsql/win32-x64-msvc`, `@neon-rs/load`, `detect-libc` copied into `dist/node_modules`. 18 MB in all, run with `bun dist/sidecar.js`: ready in 0.9 s, 147 MB. It passes the same check as the compiled binary (turn, docx, PDF, token, stdin close).
- **Sources in a folder.** The whole `packages/` source is 3.6 MB of TypeScript, but it needs `node_modules` (175 installed packages): not measured further, a production install would be tens of MB. Starting from sources takes about 1.0 s for the host alone.
- **As a Tauri resource.** The runtime (110 MB) ships as the sidecar (`externalBin: ["binaries/bun"]`, renamed with the triple) and the bundle folder as `bundle.resources`; the shell runs `Command.sidecar("binaries/bun", ["<resource>/dist/sidecar.js"])` with the resource path from the path API. Total about 128 MB, no smaller than the binary, with two files to keep in step and a user-visible `bun.exe` process. Not run.

## Other platforms

`bun build --compile --target=...` takes `bun-<os>-<arch>` with an optional variant: `bun-windows-x64` (and `-baseline`, `-modern`), `bun-windows-arm64`, `bun-linux-x64` (and `-baseline`, `-modern`), `bun-linux-arm64`, `bun-linux-x64-musl`, `bun-linux-arm64-musl`, `bun-darwin-x64`, `bun-darwin-arm64`. This list is from Bun's documentation as I know it; I could not fetch the page (404) and only confirmed that an unknown target is refused with a pointer to it. **Untested: macOS and Linux, and every cross-compile.**

Windows only, in this report: the `@libsql/win32-x64-msvc` path in `build.ts` (the build picks `@libsql/<platform>-<arch>` from `node_modules/.bun`, and the other platforms' packages are `optionalDependencies` of `libsql` that `bun install` fetches only for the host, so a cross-build needs them installed too), the `B:/~BUN/root` virtual root (Bun uses a different root on other systems; the recipe relies only on the same-folder rule), the missing SIGTERM, the antivirus cold start, the `.exe` naming, and the Edge check. The signal behaviour on macOS and Linux should be the normal one.

## Not done

Hang and terminate of a stuck extraction in the compiled binary (the `timeout` path of `runInWorker`) was not exercised; a real WebView2 inside Tauri was not (headless Edge stands in); `--bytecode`, cross-compiling and a signed build were not tried.
