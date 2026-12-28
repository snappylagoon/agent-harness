# Bundle contract: code that runs in the packaged app

The packaged desktop app runs the host from a bundle, not from the sources. There are two kinds: a `bun build --compile` executable (the sidecar, `agha`), and the managed desktop's script bundle (`engine.js` run by the shipped `bun.exe`; `BuildSidecar --script`). A bug of this class passes every test from the sources and fails only in the app. This page is the rules. How a bundle is built and what the options do is in [COMPILED_BUILD.md](COMPILED_BUILD.md); it is not repeated here.

## The rules

1. **A plugin module mounted by specifier is in `BUNDLED_MODULES`.** A bundler follows `import` statements; the loader's `import(row.module)` it cannot follow. Add the module to `apps/agent-harness-api/src/Modules.ts` in the same change as the plugins row or the `this.seam(...)` call. `tests/api/Modules.test.ts` checks the shipped plugins files and the seams.
2. **Options handed to a plugin or seam are loader-safe.** The loader copies option values: plain data and functions survive; a class instance, `Date`, `Map`, `Uint8Array` or `AbortSignal` arrives as a plain object. Pass an instance as `{ source: () => value }` (see "Option values through the plugin loader" in COMPILED_BUILD.md; `tests/api/LoaderOptions.test.ts`, `tests/api/SeamOptionsCompiled.test.ts`).
3. **Never locate a file with `import.meta.url`, `import.meta.dir`, `__dirname` or `new Worker(new URL(...))`.** In a bundle those name the executable or the bundle. Instead:
   - A worker is a row of `WORKERS` in `packages/core/src/Workers.ts` (id, source file, output name). The runtime asks `workerUrl(id, import.meta.url)`; it finds the file beside the entry of a bundle, or beside the caller from the sources, honours `AGENT_HARNESS_WORKER_<ID>`, and throws a `WorkerMissingError` that names the file when it is absent. The build ships every row: `BuildSidecar.ts --registered-workers` (the api and cli builds, `PrepareSidecar.ts`, `PrepareManagedDesktop.ts`).
   - An asset (config, yaml, prompts, models, native libraries) that the app needs is listed in the build and copied beside the engine, found through a helper with an environment override and a clear error that names the path (for example `AGENT_HARNESS_MODEL_LABS`, `AGENT_HARNESS_UI_SDK_DIR`).
   - A worker that cannot start must fail the call with its file name, not hang or end in a timeout (`grepScan` remembers the worker's start error).
4. **A child process starts hidden, with a minimal environment, and its failure is logged.** Pass `windowsHide: true` (a console window opens on every start otherwise), build the environment from a short list and do not spread `process.env`, capture stderr, and write a failure to a file in the data folder (the speech engine writes `<data>/speech/host.log`).
5. **A native library is a plain file outside the executable.** A compiled program embeds only JavaScript. Ship the library in a resource folder and load it by path (the speech engine: "The bundled speech engine" in COMPILED_BUILD.md).
6. **Prove it in a bundle.** Build to a temporary folder and drive the bundle over HTTP, as the packaged app does.

## Guards

`bun run test:guards` runs `tests/guards/BundleGuards.test.ts`:

- every `new Worker(` is in a file that imports `@agent-harness/core/Workers`;
- no new `new URL("./x", import.meta.url)`, `import.meta.dir` or `__dirname` lookup in any workspace source (`packages/*/src`, `apps/*/src`, `sdks/*/src`, `plugins/*/src`, `tooling/*/src`) (a ratchet: the recorded sites in `tests/guards/ratchet-exceptions.json`, `bundleUrlLookup` and `bundleDirLookup`, may only shrink);
- every registered worker's source exists, and every program build that runs `BuildSidecar.ts` passes `--registered-workers`;
- every `Bun.spawn`, `spawn`, `execFile` in `packages/host/src` and `packages/agent/src` passes `windowsHide` (ratchet `spawnWindowsHide`).

A recorded site that is not a bug today (a file read only from the sources, such as the source fallback of the Claude Code hook) stays in the list; a new one is a violation. Fix a site, then lower its count.

## Prove it

```
bun scripts/BundledGrepProof.ts --kind script   --work <new folder>   # the managed desktop's engine bundle (runtime bun.exe + engine.js)
bun scripts/BundledGrepProof.ts --kind compiled --work <new folder>   # the compiled sidecar
bun scripts/BundledGrepProof.ts --kind script --work <new folder> --no-workers   # the old build: must fail loudly, naming the worker
```

The script runner (`packages/script-runner`, [SCRIPT_RUNNER.md](SCRIPT_RUNNER.md)) is a child-process owner that follows rules 3 and 4 above: hidden window, allow-listed environment, empty bunfig written to the data folder.

The script builds the bundle into `<work>/build`, starts it on a temporary data folder and a free port with a minimal environment, runs one turn and a grep-mode history search (it goes through `grepScan` and its worker), and prints `RESULT PASS` or `RESULT FAIL`. Only the process it started is stopped, by pid. `scripts/CompiledDictationProof.ts` does the same for dictation with a real model. Use the same pattern for a new feature that touches files, workers, child processes or plugin options. The checklist and the diagnosis steps are in the `bundle-safety` skill (`.claude/skills/bundle-safety/SKILL.md`).
