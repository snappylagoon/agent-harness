---
name: bundle-safety
description: Checklist and diagnosis for code that runs in the packaged app (a compiled executable or the managed desktop script bundle). Use when something "works in dev but not in the app", "only fails in the packaged app", "compiled app" or "sidecar" breaks, "managed desktop" differs from the sources, or when you add or touch a `new Worker`, `import.meta.url`, `import.meta.dir`, `BUNDLED_MODULES`, a plugin or seam option, a child process (`Bun.spawn`), or a file the app reads at run time.
---

# Bundle safety

The packaged app runs the host from a bundle. A bug here passes every source test. The rules are in `docs/BUNDLE_CONTRACT.md` (one source of truth; `docs/COMPILED_BUILD.md` explains the build). Read the contract before you change anything below.

## Checklist

1. Plugin module mounted by specifier: add it to `BUNDLED_MODULES` in `apps/agent-harness-api/src/Modules.ts`.
2. Option handed to a plugin or seam: plain data or functions only. An instance, `Date`, `Map`, `Uint8Array` or `AbortSignal` goes as `{ source: () => value }`.
3. Worker: add a row to `WORKERS` in `packages/core/src/Workers.ts`, start it with `workerUrl(id, import.meta.url)`. Never `new Worker(new URL("./X.ts", import.meta.url))`. Every build passes `--registered-workers`.
4. File the app reads at run time (config, yaml, prompt, model, native library): list it in the build (`PrepareSidecar.ts`, `PrepareManagedDesktop.ts`), copy it beside the engine, find it through a helper with an env override and an error that names the path. Do not use `import.meta.dir` or `__dirname`.
5. Child process: `windowsHide: true`, a minimal env (no `process.env` spread), capture stderr, log failures to a file in the data folder.
6. Native library: a plain file outside the executable.
7. Prove it in a bundle (below), then run `bun run test:guards` and `bun run docs:check`.

## Diagnose a failure that appears only in the app

1. Read the logs the app writes in its data folder: `<data>/speech/host.log` for dictation, the sidecar's stderr for the rest. A message such as `ModuleNotFound resolving "...\X.ts" (entry point)` or `B:\~BUN\root\X.ts` means a file was looked up beside a bundle that does not ship it. A plugin or seam that "is not mounted" means a missing `BUNDLED_MODULES` entry or an option the loader copied.
2. Compare the two paths. Sources: `packages/core/kernel/src/Boot.ts` (`fileOf` and the loader import a row's module by file or name). Bundle: the `modules` map handed to `createHost`. A difference between them is usually the bug.
3. Reproduce without touching the running app: build the bundle into a temporary folder and drive it on a temporary data folder and a free port. Never start, stop or restart the user's app, and never touch its data folder. Stop only processes you started, by pid.

## Commands

```
# the managed desktop's engine bundle, run by a copy of bun.exe
bun scripts/BundledGrepProof.ts --kind script --work <new folder>
# the compiled sidecar
bun scripts/BundledGrepProof.ts --kind compiled --work <new folder>
# a build that omits the workers: must fail loudly, naming the worker file
bun scripts/BundledGrepProof.ts --kind script --work <new folder> --no-workers
# dictation with a real model, the same pattern
bun scripts/CompiledDictationProof.ts --work <new folder> --sample <jfk.wav> --model <id>=<gguf>
# build by hand
bun --no-env-file scripts/BuildSidecar.ts apps/agent-harness-api/src/ManagedDesktopEntry.ts <tmp>/engine.js --script --minify --registered-workers
bun scripts/BuildSidecar.ts apps/agent-harness-api/src/Sidecar.ts <tmp>/sidecar.exe --minify --registered-workers
# guards and docs
bun run test:guards
bun run docs:check
```

Run long commands in the background with a log and a timeout; a log that does not grow for 2 minutes is stale (AGENTS.md, "Running commands"). Copy the pattern of `scripts/BundledGrepProof.ts` for a new feature: build to a temp folder, start with a minimal environment, call the API, judge the result, stop by pid.
