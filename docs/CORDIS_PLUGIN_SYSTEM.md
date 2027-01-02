# The Cordis plugin system, for someone new to the repo

This page is a guided tour. It adds no new facts: every claim comes from the code under `packages/core/kernel/src`, the shipped
plugin packages, `config/plugins.yaml`, or the existing docs (`docs/PLUGINS.md`, `docs/RELOAD.md`,
`docs/specs/PLUGIN_ARCHITECTURE.md`, `docs/PACKAGES.md`, `spikes/cordis-bun/README.md`). Where a section is a design idea and not
code, it says so.

## TLDR

1. The kernel (`packages/core/kernel`, `@agent-harness/kernel`) is a thin layer over the published `@deepseek-ai/cordis` 4.1.0 and its
   loader plugin, running on Bun. A deployment is a list of rows in `config/plugins.yaml`; each row mounts one plugin.
2. Cordis allows one provider per service key. So a capability with many contributors (tools, models) is a `Registry<T>` that the
   kernel provides; a capability with exactly one implementation (`storage`, `clock`) is a seam provided by one plugin.
3. Plugins that register entries get them removed automatically when the plugin is unmounted, replaced or reloaded.
4. A row whose `module` is a source file is bundled with `Bun.build` (CommonJS, kernel external), evaluated from text, and swapped
   when its source changes. A bad edit is rolled back; stale bundles are swept and `Bun.gc(true)` is called.
5. Plugins are full-trust in-process code, reload was measured on Windows only, and the process should be recycled after about
   500 swaps (the kernel only advises it).

## 1. Boot: config rows to registries and services

`bootHarness({ plugins })` (`packages/core/kernel/src/Boot.ts`) does, in this order: create the root `Context`; mount the Cordis loader
plugin; set `builtins` (in-memory plugins, `module: "cordis:<name>"`); `mountRegistries()` (the five registries, then the
`provenance` service); then `mount(row)` for each row in order. Order between rows does not matter for correctness, because a
plugin that `inject`s a service waits until some row provides it.

```mermaid
flowchart TD
  Y["config/plugins.yaml<br/>(id, module, options, enabled)"] -->|"loadPluginsConfig (zod, strict)"| R["IPluginRow[]"]
  R --> B["bootHarness"]
  B --> C["root Context + Loader"]
  C --> K["mountRegistries(): models, providers,<br/>harnesses, tools, skills, provenance"]
  K --> M{"for each row: mount(row)"}
  M -->|"enabled: false"| D["recorded, status 'disabled'"]
  M -->|"module is a file path or workspace<br/>package resolving to .ts outside node_modules"| RL["Reloader.add: Bun.build, eval, ctx.plugin"]
  M -->|"cordis:name or installed package"| LD["loader.import + loader.create"]
  RL --> P["plugin apply(ctx, options)"]
  LD --> P
  P -->|"registers entries"| REG["Registry rows (owner = row id)"]
  P -->|"new Service(ctx, key)"| SEAM["seam: storage, clock"]
  P -.->|"inject: waits (pending)"| K
```

Details that matter:

- **Config validation.** `PluginRowSchema` is `.strict()`: `id` (no colon or whitespace), `module`, `options` (default `{}`),
  `enabled` (default `true`). Duplicate ids and unknown fields fail with the path (`plugins.0.module`). `Bun.YAML.parse` reads the file.
- **Two mount paths.** `Kernel.fileOf(module)` decides. Paths (`./`, `../`, absolute, `file:`) and workspace package specifiers
  that Bun resolves to a TypeScript file outside `node_modules` go through the `Reloader` (`via: "reloader"` in snapshots).
  `cordis:<name>` builtins and installed packages go through the Cordis loader (`via: "loader"`); there is no source to rebuild,
  and `replace` re-applies the same cached code.
- **Failure isolation.** A module that cannot be imported is recorded as `failed` (an `importFailures` entry); a plugin whose
  `apply` throws is `failed` too. Neither stops the others. Cordis does not retry; `kernel.replace(id)`, `kernel.reload(id)` or a
  config change that touches the row mounts it again.
- **Sync.** `kernel.sync(rows)` makes the mounted set equal to the rows: removes missing ones, replaces a row whose `module`
  changed (or that is in `importFailures`), and remounts one whose `options` or `enabled` changed. `kernel.watch({ config })`
  runs it on each edit of the plugins file; an invalid file is refused whole (`snapshot().configError`) and the running set is left alone.
- **Kernel handle.** `mount`, `unmount`, `replace`, `sync`, `reload`, `watch`/`unwatch`, `sweep`, `snapshot`, `dispose`.
  `snapshot()` is a plain serialisable value: plugins (status, error, provides, via, swaps, bundle, lastReload), `services`
  (key to providing row id, or `kernel`), `registries` (ids with owner) and `reload` stats.
- **The shipped config** (`config/plugins.yaml`) is a working offline default: clock, storage (MikroORM over a libSQL file), the
  model catalogue, Bedrock and Ollama providers (lazy: no SDK or credential touched until a call), a disabled `fake` provider,
  four harnesses and the router, built-in tools, a skills directory, a prompts directory, and a disabled `memory` tool. `config/plugins.example.yaml`
  is a separate, shorter file of example model and provider rows ("copy rows from here"); it is not a second live config.
  `bun examples/Kernel.ts [file] [--no-watch]` boots a config with watching on.

## 2. Registry categories versus single-provider seams

Declared in `packages/core/kernel/src/Services.ts` (`REGISTRY_KEYS`, `SEAM_KEYS`) and typed on `Context` by module augmentation. A seam whose value is
a function or a port of the session side (`access`, `screen`, `traceStore`) is typed in `Entries.ts` by a minimal interface (`object`, or a plain
function type), as `IStorageService` is; the provider in `plugin-seams` narrows it, and a consumer reads it through a `live*` getter that
falls back to the narrow default (owner-only, free text dropped, no trace) when the seam is not mounted.

```mermaid
classDiagram
  class Service {
    <<Cordis>>
    ctx
    name
  }
  class Registry~T~ {
    register(id, entry, ctx) remover
    get(id)
    require(id)
    has(id)
    list() rows with owner
    ids()
    emits registry/changed
  }
  class IModelEntry
  class IProviderEntry
  class IHarnessEntry
  class IToolEntry
  class ISkillEntry
  class IStorageService {
    <<seam, one provider>>
    kind
  }
  class IClockService {
    <<seam, one provider>>
    now()
    sleep(seconds)
  }
  Service <|-- Registry
  Registry --> IModelEntry : "models"
  Registry --> IProviderEntry : "providers"
  Registry --> IHarnessEntry : "harnesses"
  Registry --> IToolEntry : "tools"
  Registry --> ISkillEntry : "skills"
  Registry --> IProjectTypeEntry : "projectTypes"
  Service <|.. IStorageService : "plugin-storage provides"
  Service <|.. IClockService : "System.ts or Manual.ts provides"
```

| | Registry (`Registry<T>`) | Seam (single provider) |
|---|---|---|
| Keys | `models`, `providers`, `harnesses`, `tools`, `skills`, `prompts` | `storage`, `clock`, and the session-side `embedding`, `access`, `screen`, `traceStore`, `tenant` (`plugin-seams`, `docs/HOST.md`) |
| Provided by | the kernel, one per key, no row needed | exactly one plugin row |
| Contributors | any number of plugins call `ctx.<key>.register(id, entry, ctx)` | none |
| Swap | add or remove contributing rows | point the row at another module, e.g. `./plugins/clock/src/Manual.ts` |

How a registry behaves (`packages/core/kernel/src/Registry.ts`):

- `register` ties the entry to the contributor's `ctx` with `ctx.effect(() => remove)`, so disposal of the plugin removes it.
- A second registration of one id throws `DuplicateEntryError`; that plugin fails and the first entry stays.
- The owner recorded is `ctx.fiber.entry.id`, the config row id. For reloader rows the kernel's `ownedBy` wrapper sets it.
- Every add and remove emits `registry/changed` `{ registry, kind, id }`.

Following services that change (`packages/core/kernel/src/Live.ts`): `inject` is all-required and a swap of an injected provider
disposes and re-applies the plugin. For "use if present" do not list the key; use `ctx.get("key")` (undefined when absent, not
followed). `liveService(ctx, key)` returns a getter that reaches the current provider at each call; `liveClock(ctx)` is the clock
read that way (falls back to system time); `onRegistryChange(ctx, key, handler)` is a listener on `registry/changed` that
does not re-apply.

Packages by category (`docs/PACKAGES.md`): `plugin-models` (catalogue plugins), `plugin-providers` (Bedrock, Ollama, Fake,
`registryClient`), `plugin-harnesses` (own loop, ClaudeCode, Pi, Codex, Router), `plugin-tools` (Builtin, Local, Memory,
Delegates, Runtime), `plugin-skills` (Directory), `plugin-prompts` (Directory), `plugin-commands` (Directory, Examples and one module per domain of built-in commands: the `commands` registry, docs/COMMANDS.md); seams `plugin-clock` (System, Manual) and `plugin-storage`; `plugin-trace`
(provenance archive, trace builder) and `plugin-agent` (`registryAgent`, an agent built from the registries alone) use them.

## 3. Life of a plugin entry

The kernel stores one `PluginRecord` per row (`packages/core/kernel/src/Phases.ts`): the row, how it is mounted (`via`) and a `PluginPhase`,
moved by the single function `pluginStep(record, event)`; the kernel, the reloader (through its `onSwap` events) and the loader all go through it, and `snapshot()` reads the record.

| phase | meaning | status shown |
|---|---|---|
| `mounting` | importing the module or applying for the first time | `loading` |
| `mounted` | mounted; Cordis' fiber says more (`fiberStatus`: a typed `switch`, no numeric table) | `pending`, `loading`, `active`, `failed`; no fiber at all is `lost` |
| `swapping` | the reloader is replacing the code | `swapping` |
| `failed` | the import or first mount failed | `failed` |
| `disabled` | `enabled: false` | `disabled` |
| `lost` | a swap failed and the old code did not come back | `lost` |
| `unmounting` | being disposed (the record is then removed) | `unloading` |

Events: `mounted`, `mount_failed`, `swap_started`, `swap_settled`, `swap_lost`, `updated`, `unmount`; a pair that makes no sense throws `IllegalPluginTransition` (`tests/kernel/Phases.test.ts` lists every pair). Operations on one id (`mount`, `unmount`, `replace`, `reload`, the steps of `sync`, a watched reload) run one at a time through a keyed queue; the kernel has a `KernelPhase` (`running`, `disposing`, `disposed`) and one `WatchPhase` (`idle`, `watching`, `stopped`; the reloader has its own) in place of the four copies of "watching".

Reload outcomes (`applied | unchanged | rolled-back | failed`) are kept
separately as `lastReload`. The diagram merges both vocabularies; labels in quotes are the names this page uses.

```mermaid
stateDiagram-v2
  [*] --> pending : row mounted, inject not satisfied
  [*] --> building : file row - Bun.build + eval
  pending --> building : all injected services provided
  building --> failed : first mount - build, load or apply error
  building --> mounted : apply succeeded (status active)
  mounted --> building : source change / kernel.reload
  mounted --> pending : injected provider replaced, re-apply
  mounted --> disposed : unmount, enabled false, row removed
  building --> rolledback : swap - build/load error (old never left)<br/>or mount error (old put back)
  rolledback --> mounted : previous version keeps serving
  failed --> building : reload(id) or sync that changes the row
  disposed --> [*]
  state "rolled back" as rolledback
```

Notes on the mapping:

- `building` is the Reloader's build and load stages (kernel status `loading` while the Cordis fiber applies). A loader-path row
  skips the bundle step and goes straight to applying.
- `rolled back` is not a Cordis state. It is a `lastReload` of `{ status: "rolled-back", stage: "build" | "load" | "mount" }` on a
  plugin whose status is still `active`. If the old version also fails to come back, the plugin is removed from the reloader
  (`Reloader.swap`, the "failed to come back" note) and its record is `lost`, with that error.
- `failed` on first mount: nothing is registered and the row is not watched until it is reloaded or its row changes.
- `disposed` removes everything done through `ctx`: listeners, `ctx.effect` timers, services, registry entries.

## 4. Hot reload: the swap

Code: `packages/core/kernel/src/reload/{Reloader,Bundle,Sweep}.ts`; wiring in `Boot.ts`. Reloads are serialised through one queue.

```mermaid
sequenceDiagram
  participant FS as "fs.watch (one per source folder)"
  participant RL as "Reloader"
  participant BN as "Bun.build"
  participant CX as "Cordis ctx"
  participant K as "Kernel"
  FS->>RL: "file event, debounced 50 ms"
  RL->>RL: "map file to plugins whose build deps include it"
  RL->>BN: "build entry: cjs, target bun, kernel/cordis/zod/@agent-harness/* external, metafile"
  BN-->>RL: "bundle text"
  RL->>RL: "hash text, same hash means 'unchanged', stop"
  RL->>RL: "write id.hash.cjs, evaluate text (indirect eval, createRequire)"
  Note over RL: "build or load error: rolled-back, old plugin untouched"
  RL->>CX: "unmount old: registry.delete, await fiber.dispose and fiber.inertia"
  RL->>CX: "ctx.plugin(new, config) and await apply"
  alt "apply throws (stage mount)"
    RL->>CX: "dispose new, mount old again"
    RL-->>K: "rolled-back (stage mount)"
  else "applied"
    CX-->>CX: "dependents of provided services re-apply"
    RL-->>K: "applied, swaps + 1"
  end
  K->>K: "every sweepEvery (25) applied swaps"
  K->>RL: "sweep()"
  RL->>RL: "delete .cjs not in use, Bun.gc(true)"
  RL-->>K: "recycle advice at 500 swaps (or maxRssGrowthMb)"
```

Key facts, each from the code or `docs/RELOAD.md`:

- **Dispose then mount, not the reverse.** Cordis refuses a second provider of one key in one scope, so a plugin that provides
  a service has a short window with no provider; dependents wait for the new one. The reloader awaits `fiber.inertia`, or the
  next `ctx.plugin` failed with `service "greeter" has been registered`.
- **Class identity.** Bundles keep external: Cordis, zod, `@harness/kernel`, and `@agent-harness/*` (so the `plugin-*` packages
  too), plus any `external` you add. Imports resolving into the `shared` folders (default: `src` under the base directory) stay as
  absolute `require`s of the host's own files. On Windows the path keeps native separators, or two module-registry entries
  appear (measured). The kernel must be imported by bare specifier; a relative external was inlined in the spike.
- **Why CJS from text.** An imported ESM module stays in Bun's registry for the process life; a CJS bundle evaluated from text
  can be collected. Consequence: no top-level `await` in a plugin entry (put it in `apply`).
- **Dependency-aware.** The metafile gives each plugin's local dependency set; editing a local helper reloads only plugins that
  bundled it. Watchers are non-recursive, one per source folder, re-synced after each build.
- **Data is separate.** The reloader follows source only. A plugin that reads data at apply time uses
  `watchFiles(ctx, paths, onChange)` (`Watch.ts`), active only while `kernel.watch()` is on; `onChange` typically validates the
  new data, then `ctx.fiber.restart()`. `models-catalogue` and `skills-directory` do this.
- **Results.** `applied`, `unchanged` (identical bundle, nothing touched), `rolled-back` (with `stage`), `failed` (first mount).
- **Changed `options` or `enabled`** of a file row remounts it with a fresh build and a swap count restarting at 0.
- **Recycle.** `needsRecycle` and `recycleAdvice` are in `snapshot().reload` and `onRecycle`; the kernel never restarts the
  process. The restart (new process, state handed over) is the host's job.

## 5. Writing a plugin

A plugin is a module whose default export (or an `apply` export) is the plugin (`pluginOf` in `Reloader.ts`).
`definePlugin({ name, inject?, apply(ctx, options) })` (`packages/core/kernel/src/Plugin.ts`) types it. Import the kernel by its bare
package name so classes are shared.

Minimal registry contributor (from `docs/PLUGINS.md`):

```ts
import { definePlugin } from "@agent-harness/kernel";

export default definePlugin<{ prefix?: string }>({
  name: "local-tools",
  inject: ["tools"],                       // wait for these services (all required)
  apply(ctx, options) {
    ctx.tools.register(`${options.prefix ?? ""}echo`, { handler: (input) => input }, ctx);
    ctx.on("registry/changed", () => {});  // listeners, timers (ctx.effect) and services are undone on disposal
  },
});
```

Minimal seam provider, the real file `plugins/clock/src/System.ts`:

```ts
import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IClockService } from "@agent-harness/kernel";
import { SystemClock } from "@agent-harness/core";

export class SystemClockService extends Service implements IClockService {
  private readonly clock = new SystemClock();
  constructor(ctx: Context) { super(ctx, "clock"); }
  now(): Date { return this.clock.now(); }
  sleep(seconds: number): Promise<void> { return this.clock.sleep(seconds); }
}

export default definePlugin({
  name: "clock-system",
  apply(ctx) { new SystemClockService(ctx); },
});
```

To mount either one, add a row. `config/plugins.yaml` mounts the clock as:

```yaml
- id: clock
  module: ./plugins/clock/src/System.ts
```

Checklist:

1. Declare `inject` for every service you use unconditionally; leave optional ones out and use `ctx.get` or `liveService`.
2. Register through `ctx` (`registry.register(id, entry, ctx)`, `ctx.on`, `ctx.effect`) so disposal undoes it. Anything held
   outside `ctx` (module-level caches, raw listeners) is not freed by the sweep.
3. Keep the entry self-contained; no top-level `await`; no `import()` from inside the plugin of something not external (it
   enters Bun's ESM registry and stays).
4. Do not assume disposal order between sibling plugins (they dispose concurrently); a dependent never outlives its provider.
5. Edit while `kernel.watch()` runs (or `bun examples/Kernel.ts`) and read `snapshot().plugins[i].lastReload` to see a refusal.
6. An id registered twice fails your plugin with `DuplicateEntryError`; pick a unique id or use the `prefix` option pattern.

Provenance: `ctx.provenance.of(registry, id)` resolves an entry to the row, bundle hash, swap count and version, and `record`
does so at call time (`provenance/recorded`). `plugin-agent`'s `registryAgent` records harness, model, provider and tool/skill,
and `plugin-trace`'s `Archive.ts` writes them to `<dir>/provenance/<turnId>.jsonl` (`docs/PLUGINS.md`).

## 6. The layer rule and its exception for `plugin-*` self imports

`docs/PACKAGES.md`, layer rule 1: a package imports only packages to its left in the dependency graph and never itself by
package name. **Exception, for plugin packages (`plugins/*`) only:** a module may import a *helper* of the same package by package name.
Real cases: `Router.ts` imports `@agent-harness/plugin-harnesses/Errors`; `Builtin.ts`, `Delegates.ts`, `Local.ts` and `Memory.ts`
import `@agent-harness/plugin-tools/Runtime`.

- **Why.** Each entry is bundled privately and `@agent-harness/*` is external. A class shared by several entries (so
  `instanceof` holds, as for `HarnessRouteError`) must load from outside every bundle. A relative import would give each entry its
  own copy.
- **Helper versus entry.** An entry is a module a config row names (or the kernel would mount): it has a `default` or `apply`
  export. Never import an entry, or the package root `index` (a barrel of entries), by package name; that would pull a second
  copy of a plugin into another bundle.
- **Consequence.** A helper is host code: shared, loaded once, not reloaded by a swap. Changing it needs a restart.
- **Enforced** by the guard scenario "a package never imports itself by name" (`tests/bdd/GuardSteps.ts`,
  `features/fake/invariants.feature`).
- Inside a package other imports stay relative; across packages they are package imports (`@agent-harness/core`).

## 7. Measured numbers, as documented

All from `docs/RELOAD.md` unless noted: Bun 1.4.5, Windows x64, `@deepseek-ai/cordis` 4.1.0. The figures were taken on Windows
only; Linux, macOS, plugins much larger than 100 KB, and plugins holding sockets or child processes were not measured.

200 swaps of a plugin with 120 functions and an 800-row table (about 100 KB of bundle), `Bun.gc(true)` before every reading:

| Mechanism | RSS growth per swap | JS heap after 200 swaps |
|---|---|---|
| ESM `import(hashedFile)` (spike approach) | 0.33 MB | 22 MB, 354k objects, linear (leaks) |
| ESM import then delete the file | 0.31 MB | 22 MB |
| ESM import then `delete require.cache[path]` | 0.20 MB | 10 MB, 125k objects (partial) |
| **CJS bundle evaluated from text (chosen)** | **0.155 MB** (tail about 0.07) | **0.9 MB, 8k objects, flat** |
| `Bun.build` alone | 0.056 MB | 0.5 MB (the floor) |
| One `Worker` per load, terminate old | 0.28 MB | about 0.5 MB main heap; no RSS gain |

Real `Reloader`, 200 swaps (RSS in MB, start 62.6):

| | after 50 | after 100 | after 200 | per swap | bundle files left |
|---|---|---|---|---|---|
| No sweep | 89.4 | 98.3 | 131.9 (108.8 after final gc) | 0.231 MB | 201 |
| `sweep()` every 25 swaps | 78.1 | 81.3 | 87.4 | 0.124 MB | 1 |

- About 15 MB of the growth is the first 50 swaps (allocator warm-up); after that about 0.07 MB per swap with sweeping, about 0.2 without.
- Swap time is about 80 ms, build dominated.
- Recycle: `maxSwapsBeforeRecycle` default 500, about 35 MB at the measured rate; `maxRssGrowthMb` optional.
- Earlier spike (`spikes/cordis-bun/README.md`): 50 swaps with plain ESM were correct and cost +11 MB RSS.
- Test coverage: `tests/bdd/plugins/ReloadFeatures/Reload.feature` (13 scenarios, about 6 s) and `tests/bdd/plugins/EndToEnd/`
  (15 scenarios, about 9 s; 108 swaps across three plugins end with one bundle per plugin and RSS growth of a few MB).
- Spike facts: the Cordis kernel passes 7 of 7 checks on Bun; Cordis's own HMR plugin mounted but did not reload on Bun with
  default options (not tuned); `loader.update(id, { name })` to another module does not remount (remove and create does).

## 8. Known limits

From `docs/PLUGINS.md` and `docs/RELOAD.md`: plugins are full-trust, in-process code (nothing stops one from unmounting another's
service); host code (`@agent-harness/*`, including helper modules of plugin packages) is not reloaded by a swap; loader-path rows
are not hot reloadable; reload of the same edit can be triggered twice (the second is `unchanged`); the provenance archive and
trace store are directories next to the database, not tables; there is no drain timeout for dependents (a Cordis gap noted in
`docs/specs/PLUGIN_ARCHITECTURE.md`).

## 9. Proposal, not implemented: shaping an API on top

**Nothing in this section exists in the repository.** `grep` of `packages/core/kernel/src` finds no HTTP listener, route registry or
middleware layer. The sketch only reuses mechanisms that do exist: single-provider seams, `Registry<T>`, owner-tracked
registration, and Cordis `waterfall` (verified in `spikes/cordis-bun/kernel.spike.ts`, where the signature is
`waterfall(name, ...args, inner)` and listeners receive `(...args, next)`).

```mermaid
flowchart LR
  subgraph kernel_additions["proposed additions"]
    L["http seam: one provider<br/>(a plugin that owns the listener)"]
    RR["Registry of Route: method, path, handler, owner"]
    W["waterfall 'http/request'<br/>middleware chain, listeners get (req, next)"]
  end
  CL["client request"] --> L
  L --> W
  W -->|"inner: look up route"| RR
  RR --> H["route handler from a plugin"]
  P1["plugin-x: apply(ctx)"] -->|"ctx.routes.register('GET /x', h, ctx)"| RR
  P2["plugin-auth: apply(ctx)"] -->|"ctx.on('http/request', (req, next) => ...)"| W
```

Shape, by analogy with what exists:

- **Listener seam.** `http` would be a single-provider key like `clock`: one plugin constructs a `Service` that binds the port.
  Replacing it disposes dependents and re-applies them, as for any seam. A plugin that holds a socket is an open question in
  `docs/RELOAD.md` ("a plugin that holds sockets ... not measured"), so disposal through `ctx.effect` (close the server) would have
  to be tested before relying on it with hot reload.
- **Routes as a registry.** `Registry<IRouteEntry>` added to `REGISTRY_KEYS` and `Context` the way the five existing ones are.
  Contributors call `ctx.routes.register(id, entry, ctx)`; unmounting or reloading a plugin removes its routes, and
  `registry/changed` plus `snapshot().registries` already show which row owns each route. A duplicate id (for example `GET /x`)
  would fail the second plugin with `DuplicateEntryError`, giving route collisions for free.
- **Middleware as a waterfall.** The listener would call `ctx.waterfall("http/request", req, inner)` where `inner` dispatches
  to the route registry. Auth, logging and rate limits would be plugins that `ctx.on("http/request", (req, next) => ...)`;
  they are removed with their plugin. Ordering among listeners would need to be specified (the repo says not to assume
  disposal order between siblings, and registration order across hot swaps would change).
- **Registry read at each request, not captured at apply.** Follow the pattern `RegistryToolRuntime` uses for tools (read at each
  listing and call), so an unmounted route is a 404 on the next request and an edited one runs new code.
- **Provenance.** `ctx.provenance.record({ kind, registry, id, turnId, ref })` could name the route and bundle that served a
  request.
- **Open questions.** Authentication and authorisation (plugins are full-trust, and `docs/specs/PLUGIN_ARCHITECTURE.md` section 5 says
  safety plugins must not be reloadable by what they judge); in-flight requests during a swap (there is no drain timeout);
  where request validation lives (zod is already external and shared).
