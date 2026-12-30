# Plugin reload and sweep on Bun

Code: `packages/core/kernel/src/reload/` (`Reloader`, `Bundle`, `Sweep`), wired into the kernel in `packages/core/kernel/src/Boot.ts`
(`kernel.reload`, `kernel.watch`, `kernel.sweep`, see `docs/PLUGINS.md`). Scenarios: `tests/bdd/plugins/ReloadFeatures/Reload.feature`
(13 scenarios, about 6 s, the reloader alone) and `tests/bdd/plugins/EndToEnd/` (15 scenarios, about 9 s: a whole deployment
booted from a plugins file and edited live; 108 swaps across three plugins end with one bundle per plugin and RSS growth of a few
MB); both part of the default `bun test`. Bun 1.4.5, Windows x64, `@deepseek-ai/cordis` 4.1.0. Context: `docs/specs/PLUGIN_ARCHITECTURE.md` section 4 and
`spikes/cordis-bun/README.md`.

## API

```ts
const reloader = new Reloader(ctx, {
  cacheDir,                      // bundles are written here as <id>.<hash>.cjs
  external,                      // bare specifiers kept out of bundles, added to Cordis, zod and @harness/kernel, @agent-harness/kernel
  shared,                        // folders of host code (the application's `src/`, and every `@agent-harness/*` package, which a plugin `require`s as the host's own) left as require()s of the host's own modules, not bundled
  decorate,                      // (id, handle) => handle, applied to each built plugin before it is mounted (the kernel marks the owner row)
  debounceMs: 50,
  maxSwapsBeforeRecycle: 500,    // after this many swaps: needsRecycle = true, onRecycle(reason)
  maxRssGrowthMb,                // optional: advise a recycle when RSS after a sweep is this far over the start
  onResult, onRecycle,
});
await reloader.add({ id, entry, config });   // first mount; a failure registers nothing
reloader.watch();                            // fs.watch on every folder holding a source file of a plugin, debounced
await reloader.reload(id);                   // or be told: rebuild and swap now
await reloader.fileChanged(path);            // reload every plugin whose build included this file
await reloader.remove(id);                   // dispose its listeners, timers, services
reloader.infoOf(id);                         // { hash, file, swaps } of the running bundle; fiberOf(id), has(id)
await reloader.sweep();                      // delete stale bundles, collect garbage, apply the recycle policy
reloader.needsRecycle / reloader.recycleAdvice / reloader.swaps
await reloader.dispose();
```

`reload` resolves to `{ id, status, hash?, error?, stage?, ms, swaps }`. `status` is `applied`, `unchanged` (the rebuilt bundle
is byte-identical, nothing is touched), `rolled-back` (the old plugin is mounted; `stage` says `build`, `load` or `mount`
and `error` says why) or `failed` (first mount; nothing registered). Reloads are serialised.

## How a swap works

1. `Bun.build` the plugin entry: `format: "cjs"`, `target: "bun"`, kernel, Cordis and zod external (bare specifiers, resolved from
   the plugin's own folder at run time, so every plugin shares the host's instances and `instanceof` holds: tested; the
   `@agent-harness/plugin-*` packages are external as well, so a helper imported from a sibling plugin package is shared, not copied), with the
   metafile, whose inputs are the plugin's local dependency set.
2. Hash the bundle text; write `<cacheDir>/<id>.<hash>.cjs`; evaluate the text off to the side (indirect `eval` of Bun's CJS
   wrapper, `require` made with `createRequire(entry)`). A syntax error or a throw at load ends here with the old plugin
   untouched (`rolled-back`, stage `build` or `load`).
3. Dispose the old plugin and wait until it is really gone (see below), then `ctx.plugin(new)` and await it. If `apply` throws
   (stage `mount`) the new plugin is disposed and the old one is mounted again (`rolled-back`).
4. Cordis re-applies dependents of a service the plugin provides (disposing them first). The tests show a consumer applied twice
   and disposed once after one swap.

It is dispose-then-mount, not mount-then-dispose: a plugin that provides a service cannot overlap with its replacement (Cordis
refuses a second provider of one key in one scope), so there is a short window with no provider. Dependents wait for the new one.

**Shared host code.** Bundling host code into every plugin gives each plugin its own copy of every class, enum object and symbol
(measured: a bundled provider produced messages whose `AiRole` the host's zod schemas rejected, and a bundled harness's
events were not recognised by the host's agent). So the kernel passes `shared: [<base>/src]` and a Bun build plugin leaves an
import that resolves into it as an external `require` of that file. The path keeps the platform's separators: on Windows a
`require` of a forward-slash absolute path and an `import` of the backslash form are two module-registry entries and give two
copies (measured), so the build writes the native form. Shared code is not rebuilt by a swap and is not in a plugin's
dependency set.

Dependency-aware rebuild: the watcher maps a changed file to every plugin whose metafile lists it, so editing
`greeter/lib/punct.ts` reloads the greeter and not an unrelated plugin (tested). A new local import is picked up at the next
build (the watched folders are re-synced after every build).

Cordis facts learned: `registry.delete(plugin)` starts disposal but its service is released only when dependents have cleaned
up, and a second `fiber.dispose()` call returns early. The reloader therefore awaits `fiber.inertia` too; without it the next
`ctx.plugin` failed with `service "greeter" has been registered`. This only appeared with a consumer present.

## In the kernel

`bootHarness({ plugins, reload })` creates one `Reloader` on the root context. A row that is a file path goes through
`reloader.add`; its Cordis plugin object is wrapped (`Object.create`) to set the fiber's `entry` to the row id, which is how
registries record the owner. `kernel.watch()` calls `reloader.watch()` and, for a plugins file, `fs.watch` on its folder with
a debounce, serialising the syncs. `reload.sweepEvery` (default 25, 0 disables) sweeps in the background once that many swaps
have happened since the last sweep; `kernel.sweep()` does it now. Recycle advice (`maxSwapsBeforeRecycle`, `maxRssGrowthMb`)
is in `snapshot().reload` and `onRecycle`; the kernel does not restart the process.

## Sweep: what was measured

200 swaps of a plugin with 120 functions and an 800-row table (about 100 KB of bundle), `Bun.gc(true)` before every reading,
RSS in MB, start about 50 MB. `memory.ts` loads each variant in isolation; `reloader.ts` is the real `Reloader` (both scripts were removed with `kernel/reload/bench`; the numbers stay as measured).

| Mechanism | RSS growth per swap | JS heap after 200 swaps | Verdict |
|---|---|---|---|
| ESM `import(hashedFile)` (the spike's approach) | 0.33 MB | 22 MB, 354k objects, linear | Leaks: the module stays in Bun's registry. +66 MB at 200 swaps |
| ESM import, then delete the bundle file | 0.31 MB | 22 MB | Same. Deleting the file frees disk only |
| ESM import, then `delete require.cache[path]` | 0.20 MB | 10 MB, 125k objects | Partial: some objects are released, RSS and heap still grow. Not reliable |
| **CJS bundle evaluated from text** (indirect `eval` of the wrapper, `createRequire`) | **0.155 MB** at 200 swaps, tail about 0.07 | **0.9 MB, 8k objects, flat** | **Reclaims.** The heap does not grow at all; what remains is native memory of `Bun.build` itself |
| `Bun.build` alone, nothing loaded | 0.056 MB | 0.5 MB | The floor: the residual RSS growth is the bundler, not our code |
| One `Worker` per load, `terminate()` the old one | 0.28 MB | about 0.5 MB (main heap) | Heap is clean but RSS still grows as fast as plain ESM: no gain, more machinery |

End to end with the real `Reloader` (200 swaps, `reloader.ts` (removed, see above)):

| | RSS start | after 50 | after 100 | after 200 | per swap | bundle files left |
|---|---|---|---|---|---|---|
| No sweep | 62.6 | 89.4 | 98.3 | 131.9 (108.8 after a final `gc`) | 0.231 MB | 201 |
| `sweep()` every 25 swaps | 62.6 | 78.1 | 81.3 | 87.4 | 0.124 MB | 1 |

About 15 MB of the growth is the first 50 swaps (allocator warm-up); from there it is about 0.07 MB per swap with sweeping, against
about 0.2 MB without. In the BDD scenario 60 swaps with a sweep every 20 grow RSS by about 1 MB between the first sweep and the last.
Swap time is about 80 ms (build dominated).

**Chosen mechanism.** Emit plugins as CommonJS, evaluate them from text so Bun's ESM registry never sees them, keep only the
current module object, and in `sweep()` (a) delete every `.cjs` in the cache folder that no mounted plugin runs from and (b)
`Bun.gc(true)`. Nothing else is needed for the code of old versions, because nothing references it once Cordis has disposed
the plugin.

**What remains and what does not work**

- `Bun.build` leaks native memory, about 0.06 MB per build, with or without loading anything. That is the floor, so the
  recycle policy stays: `maxSwapsBeforeRecycle` (default 500, about 35 MB at the measured rate) and optionally `maxRssGrowthMb`
  make `needsRecycle` true and call `onRecycle(reason)`. The reloader does not restart anything itself. Implementing the
  recycle (new process, state handed over) belongs to the host, and the plan in `docs/specs/PLUGIN_ARCHITECTURE.md` already says to
  swap the process.
- Anything a plugin loads by `import()` from inside itself, or through a bare specifier that is not external, enters Bun's ESM
  registry and stays. Keep plugin code self-contained (bundled) and shared packages external via `require`.
- Plugins are CommonJS after bundling, so no top-level `await` in a plugin entry (put it in `apply`).
- `node:vm` `runInThisContext` on Bun's wrapper returned `undefined` here, so indirect `eval` is used. Not pursued.
- Heap objects held by the plugin itself (module-level caches, listeners it registered outside `ctx`) are not freed until it lets
  go of them; the sweep cannot know. Use `ctx.effect` and `ctx.on` so disposal undoes them (tested: listeners, timers, registry
  entries are gone after `remove`).
- Not measured: Linux and macOS, plugins much larger than 100 KB, a plugin that holds sockets or child processes open.
- A swap and a file-watcher reload of the same edit can race (the explicit `reload` and the watcher both rebuild): reloads are
  serialised and the second sees an identical bundle (`unchanged`), so it is one swap.
- `fs.watch` is non-recursive, one watcher per source folder; a folder deleted and recreated while watched is not re-watched until
  the next build. `reload(id)` and `fileChanged(path)` do not depend on it.
- The worker-per-plugin and process-per-plugin fallbacks (step c) were not built: step (b) reclaims, so only the recycle signal
  is implemented. The worker measurement above says a worker alone would not return RSS either.
