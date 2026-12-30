# Plugins: the kernel, registries, boot and config

The design and its evidence are in `docs/specs/PLUGIN_ARCHITECTURE.md`. This page is how to use what is built: the package
`packages/kernel` (`@agent-harness/kernel`), using the versioned `@snappylagoon/core` runtime, the host Cordis peer and its loader plugin on Bun.

## The kernel

Every plugin imports the kernel by its **bare package name**, so `Context`, `Service` and `Registry` have one class identity
across plugins (a plugin bundled for reload keeps the kernel external). The kernel re-exports Cordis `Context` and `Service`,
adds `definePlugin`, the `Registry` base, the service keys, `bootHarness` and the plugins-file schema. It imports nothing
from `src/`: the entry interfaces are small structural shapes (`packages/kernel/src/Entries.ts`) that the plugins fill from
the existing code.

## Assignment and subagent compatibility

Plugin APIs call work an **assignment** and a child actor/session a **subagent**. Existing integrations can keep their old names.

| Preferred name | Compatibility name | Behavior |
|---|---|---|
| `ctx.assignableAgents`, `registerAssignmentOptions` | `ctx.delegates`, `registerDelegateOptions` | One registry and owner; entries, disposal, snapshots and grants are shared. Registry change notifications retain the `delegates` identifier. Inject the service name used by the registration helper. |
| `assignment_options` | `delegate_options` | Same capability; existing persisted grant keys remain `delegate_options`. |
| `spawn_subagents` | `spawn_delegates` | Same bundled-only capability; persisted keys remain `spawn_delegates`. |
| `@agent-harness/plugin-tools/AgentTalk`, name `agent-talk` | `@agent-harness/plugin-tools/DelegateTalk`, name `delegate-talk` | Same `agent_*` tools and options. Mount one spelling. |
| `@agent-harness/plugin-tools/Assignments`, name `tools-assignments`, option `assignments` | `@agent-harness/plugin-tools/Delegates`, name `tools-delegates`, option `delegates` | Same runtime; either module accepts either option spelling. |
| `taskBoard.assignment`, `createTaskBoardAssignment` | `taskBoard.delegation`, `createTaskBoardDelegation` | Same lifecycle, issue ownership and release behavior. Existing hook and option entry ids remain stable. |
| Host `listSubagentSessions` | `listDelegateSessions` | Same rich session rows and scope checks. `listSubAgentSessions` remains the separate direct-child listing. |
| Host options `catalogAssignments`, `assignmentToolPerAgent` | `catalogDelegates`, `delegateToolPerAgent` | Preferred option wins when both are supplied. |
| Host review default `assignment.review` | `delegation.review` | Both default paths are exposed; settings parsing and persisted-setting compatibility belong to the sessions settings layer. |
| Provider stress option `limits.runningSubagents` | `limits.runningDelegates` | Preferred option wins; both also work in `AGENT_HARNESS_STRESS_LIMITS`. |
| `/subagents`, `ClientAction.OpenSubagents` | `/delegates`, `ClientAction.OpenDelegates` | Same client action (`open_delegates`), supported by existing clients. |

When updating plugin config, the module paths above can be changed independently of the row `id`. Keep the row id to preserve its grants, preferences and provenance. The API application's bundled module map must include the preferred module paths before using them in bundled config. Legacy paths remain public exports. Bundle hash changes retain the existing reapproval rule.

The agent runtime currently emits `<delegate_result ...>` for background results; emission of `<assignment_result ...>` is still pending benchmark evidence. Transcript readers must accept both result tags and both `assignment_question` and `delegate_question`. Turn metadata may contain both `assignment` / `assigned_by_call` and `delegate` / `delegated_by_call` for the same work; count that work once. Registry tool handlers receive one runner through both `extras.assignments` and `extras.delegates`; the canonical invocation field wins when both are supplied.

## Plugin manifest (plugin.json)

A plugin folder may hold a `plugin.json`. The kernel reads it with `loadPluginManifest(folder)`. The file is snake_case. An unknown key is an error.

| Field | Required | Note |
|---|---|---|
| `id` | yes | kebab-case. It equals the `definePlugin` `name`. |
| `title` | yes | One line. |
| `description` | yes | One line, at most 120 characters. |
| `version` | yes | The plugin version. |
| `min_host_version` | no | The host refuses a plugin that needs a newer host. |
| `author`, `homepage` | no | Free text and a URL. |
| `repo` | no | `github:owner/repo`. |
| `category` | no | `browser`, `computer`, `voice`, `review`, `data`, `models`, `integration` or `other` (the default). |
| `experimental` | no | Boolean. The default is `false`. The list shows a badge. |
| `capabilities` | no | The same strings as in `definePlugin`. The default is empty. |
| `entry` | no | The module file, for example `dist/index.js`. |

Without a `plugin.json`, the loader falls back to `package.json`. The `id` is the package `name` without the `@scope/` and `plugin-` prefixes. The title comes from the id. The description comes from `package.json`; the loader clips it to 120 characters with an ellipsis. The category is `other`. `manifestFolderOf(modulePath)` finds the package folder of a resolved source file. It stops at a `node_modules` folder.

Every bundled plugin folder (`plugins/<id>`) holds a `plugin.json` with the `id`, `title`, `description`, `category`, `experimental` and `capabilities` that `plugins.list` shows. One file covers one package, even when the package holds several `definePlugin` names. `tests/kernel/BundledManifests.test.ts` checks them.

The kind of a plugin is `core` or `community`. The kernel derives it from the trust with `pluginKind(trust)`: `bundled` gives `core`, every other trust gives `community`. A plugin never sets its own trust or kind. At load, `checkManifestAgainstCode(manifest, { name, capabilities })` lists a mismatch between the manifest and the code: an id that differs from the `definePlugin` name, and capabilities that differ as sets.

## Core plugin folders emulate a repo

Each core plugin lives in `plugins/<id>`. The folder is shaped like the repo of a community plugin, so it can move to its own repo later with no change of layout.

| Path | Purpose |
|---|---|
| `plugin.json` | The manifest (see above). The kernel reads it when it exists. |
| `README.md` | What the plugin does, its capabilities and seams, how to build a release. |
| `src/` | The sources. The entry is `src/index.ts`. |
| `package.json` | The package name, version and exports. |

Each release folder contains `plugin.json` and may include `styles.css` from the folder root or `src/`. A single-entry release sets `entry` to `index.js`. A multi-entry release keeps the manifest’s `entries` and bundles each separately. For Clock, load `System.js` or `Manual.js`. Packages `@agent-harness/*` stay external in the bundle. Export keys that differ only by case (Task Board's `./Ui` and `./ui`) are written as distinct portable files (`Ui.export.js`, `ui.export-2.js`) instead of colliding on a case-insensitive filesystem; shared code between entries is written under `chunks/`.

Build a release with the script:

```
bun scripts/PluginRelease.ts plugins/clock [--out <dir>] [--dry-run] [--timeout <seconds>]
```

| Flag | Meaning |
|---|---|
| `--out <dir>` | The base folder. The release goes to `<dir>/<id>/`. The default is `dist/plugins`. |
| `--dry-run` | List the files the script would write. No build and no write. It prints the hash of each source file. |
| `--timeout <seconds>` | The default is 120. A step that runs longer prints `STALE: <step>` and the script exits non-zero. |

The script prints one progress line per step with the elapsed seconds, and one `sha256  <file>` line per output file. Without a `plugin.json`, it derives the manifest from `package.json` with the loader fallback and writes it. It never uses the network and never writes outside the out folder.

Self-containment rule: a plugin imports other packages only through their public entries. A relative import never leaves the package folder. The guard `tests/guards/PluginFolders.test.ts` enforces this.

Later, the folders move to real repos (deferred step cc7). The host will vendor a pinned copy of a repo. The move copies the folder and keeps the layout. The kind stays derived from the trust by `pluginKind`. A plugin never sets its own kind.

## Community plugins

A community plugin is an engine install: a GitHub release with a `plugin.json` and one prebuilt JS file (docs/MARKETPLACE.md, "Community plugins"). The host mounts it. The engine installer only fetches, checks and records it.

**The gate.** Each person has a community gate: `restricted` (the default) or `allowed`. `plugins.community_gate.get` reads it. `plugins.community_gate.set` changes it and writes an audit fact of kind `community_gate`. The host keeps it in `community-gate.json` beside the plugin overrides file (in memory when the host has no overrides file).

| Gate | Boot | Install, update, enable | Browse and uninstall |
|---|---|---|---|
| `restricted` | No community plugin mounts. | Refused with `community_restricted` (403). | The list, `inspect` and `update_check` read. `uninstall` and disable work. |
| `allowed` | The enabled ones mount. | Work. | Work. |

Setting the gate acts at once: `restricted` unmounts every community plugin, and `allowed` mounts the enabled ones. Safe mode and the global kill always win: nothing community mounts while either is on, whatever the gate says.

**The row.** At boot, `createHost` reads the install state of the `marketplace` row and adds one row (`marketplaceRows` in `packages/host/src/methods/Community.ts`) for each enabled engine install: `{ id, module: <absolute entry file>, source: "marketplace" }`. The kernel gives it trust `marketplace` and so kind `community`. The plugin never sets either. The row is not written to the plugins file or to the overrides file: the install state (`installed.json`, `enabled`) owns the switch. Its capabilities stay closed until `plugins.grants.approve` approves them.

**The state of one plugin.** One pure reducer in `plugin-marketplace` (`reduceCommunity`) owns the states `available`, `downloading`, `awaiting_approval`, `installed_disabled`, `enabled`, `update_available`, `removing` and `failed`. The host keeps the states that the install state cannot show (in flight, `failed`, `update_available`) in memory. A stale call returns the state unchanged with `changed: false`.

| Call | Does |
|---|---|
| `plugins.catalogue.list` | Lists the catalogue entries with `installed`, `update_available`, `state` and `actions`. |
| `marketplace.community.inspect` | Shows the version, repo, capabilities and JS file hash. Keeps nothing. |
| `marketplace.community.install` | Without `trusted`, answers `needs_trust` and keeps nothing. With it, keeps the files and the plugin is off. `sha256` pins the hash the person saw; another hash gives `marketplace_hash_mismatch`. |
| `marketplace.community.add_url` | Installs from a GitHub URL (`https://github.com/owner/repo`, `github:owner/repo` or `owner/repo`) that the catalogue does not list. The id comes from the release `plugin.json`. Same flow as `install`: `needs_trust` first, then `trusted`. The record keeps the repo as its source. |
| `marketplace.set_enabled` | For `<id>@community`, turns the plugin on or off in the install state and mounts or unmounts it now. |
| `marketplace.community.update_check` | Looks at the newest release. A new version, hash or capability set gives `update_available`. |
| `marketplace.community.update` | Moves to the newest release. It needs `trusted`; `needs_trust` says if the hash or the capabilities changed. An enabled plugin mounts again. |
| `marketplace.community.uninstall` | Unmounts, then deletes the files and the record. |

**URL installs.** A plugin added by URL has no catalogue review. The app shows a second warning before it asks for the approval. It gets the same trust (`marketplace`) and kind (`community`) as a catalogue plugin, and the same gate. `plugins.catalogue.list` lists only the catalogue entries: the app reads the URL-installed plugins from `plugins.list` (kind `community`). If the id is also in the catalogue, the URL must name the same repo, or the call is refused with `invalid_input`.

The catalogue comes from `createHost({ communityCatalogue })`: a folder, `owner/repo` or a git URL with `community-plugins.json`. Without it the catalogue is empty. A catalogue that is a git source is read again after five minutes.

## Seams and registries

Cordis allows one provider per service key. So there are two kinds of service:

| Kind | Keys | Providers | Contributors |
|---|---|---|---|
| Registry (`Registry<T>`) | `models`, `providers`, `harnesses`, `tools`, `skills`, `prompts`, `commands`, `ui`, `agents`, `projectTypes`, `hooks` (a plugin adds one with `registerHook(ctx, spec)`: docs/HOOKS.md, "Plugin hooks"; its handler gets read-only host lookups in `call.lookups`: docs/PLUGIN_CAPABILITIES.md, "Host lookups") , `turnTools` (per-turn tools, `registerTurnTools(ctx, spec)`, needs `turn_tools`: docs/PLUGIN_CAPABILITIES.md, "Turn tools") | the kernel mounts one per key at boot | any number of plugins `register` entries |
| Seam (single provider) | `storage`, `clock`, `files` (and the session-side `embedding`, `access`, `screen`, `traceStore`, `tenant`) | exactly one plugin; swap it by changing which row is mounted | none |

A registry entry is registered **for the life of the contributing plugin**:

```ts
ctx.tools.register("echo", { handler: (input) => input }, ctx);   // (id, entry, the plugin's ctx)
```

When that plugin is unmounted, reloaded or replaced, its entries are removed, with no code in the plugin (the registry hangs
the removal on `ctx.effect`). A second registration of one id throws `DuplicateEntryError` (`duplicate id "echo" in registry
"tools"`), which fails that plugin and leaves the first entry alone. API: `register(id, entry, ctx)` (returns an early
remover), `get`, `require` (throws, listing what exists), `has`, `list()` (`{ id, entry, owner? }`, owner is the config row),
`ids()`. Every change emits `registry/changed` with `{ registry, kind: "added" | "removed", id }`:

```ts
root.on("registry/changed", (change) => ...);
```

Entry types (all minimal: `version?`, `description?` plus the handler or factory): `IModelEntry`, `IProviderEntry`,
`IHarnessEntry`, `IToolEntry`, `ISkillEntry`, `IAgentEntry`; seam types `IStorageService` (a `kind` label, `mikro-<database>`: `mikro-libsql`, `mikro-sqlite`, `mikro-postgres`, chosen by the URL option of the `storage` row; the plugin narrows it by
augmenting the interface) and `IClockService` (as `IClock`). The keys are declared on `Context` by module augmentation, so
`ctx.tools`, `ctx.clock` and `ctx.storage` are typed. To add a service key of your own, augment `Context` the same way.
`ctx.data` (the `data` row, `@agent-harness/plugin-data`) is a non-seam service where a plugin declares durable collections: see PLUGIN_DATA.md. A collection can hold files in the `files` seam (`collection.files`). Each write also leaves a change event and a bus wake ("Change events" there). A collection can also be opened to the public REST and WebSocket API (`api` in its manifest, and `apiAllow` in the `data` row); the SDK helper `sdk.pluginData.collection<T>()` and the `agha plugin-data` verbs use that API. A user can bind a change to a webhook, an automation run or an agent wake (host methods `createPluginReaction` and siblings; docs/PLUGIN_DATA.md, "Reactions"). A plugin may also say what it uses in the optional plain-data field `data` of `definePlugin` (`collections`, `files`, `vectors`); the plugins manager lists it ("Permissions" in PLUGIN_DATA.md). The package `plugin-notes-data` is the example.

## Writing a plugin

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

A plugin **declares** what it needs with `capabilities` (wire strings such as `contribute_tools`, `data:notes`, `network:example.com`); a `data` declaration adds `data:<collection>`, `files` and `vectors`. Default closed: a plugin that comes from a path gets nothing until a person approves it (docs/PLUGIN_CAPABILITIES.md). A bundled plugin is granted by the host. `definePlugin` keeps the field.

**Events.** A plugin that declares `events_publish` and `events_subscribe:<topic>` (and holds the grants) reaches the bus through `ctx.pluginEvents`, never a bus handle. The host stamps the source and the tenant. Without a grant, both calls throw `capability_denied`. Rules and the deny list: docs/EVENT_BUS.md, "Plugin events service".

```ts
export default definePlugin({
  name: "notes-sync",
  capabilities: ["events_publish", "events_subscribe:turn.*"],
  apply(ctx) {
    // publishes "plugin.notes-sync.synced" with source "plugin:notes-sync"; data is ids and small state
    void ctx.pluginEvents.publish("plugin.notes-sync.synced", { note_id: "n1" });
    const stop = ctx.pluginEvents.subscribe(["turn.started"], (event) => {
      // event is a frozen copy: seq, id, type, source, subject, time, data
    });
    ctx.effect(() => stop);
  },
});
```

To **provide a seam**, construct a `Service` subclass in `apply`: `class Clock extends Service { constructor(ctx) { super(ctx, "clock"); } }`
and `new Clock(ctx)`. Replacing that plugin disposes every dependent, then applies them again on the new provider.

`inject` is **all required**: the plugin waits (status `pending`) until every key is provided, is re-applied when one is
replaced, and is disposed when one goes away. For a service that is only used if present, do not list it; call
`ctx.get("key")`, which is `undefined` when absent and is **not** followed: the plugin is not re-applied when the service
appears, and a value taken once keeps the old provider after a swap. Two helpers cover this, without bending Cordis:

- **Follow a service at each use**: `liveService(ctx, "clock")` returns a getter that reaches whichever provider is mounted at
  the time of the call, and `liveClock(ctx)` is the `clock` seam read that way (a swapped clock plugin is followed, no clock
  means system time). `tools-builtin` (`current_time`, when its `tools` list it) and `storage` (the store's clock) use it, so swapping the clock row
  changes what they report with no re-apply. A harness reads `ctx.get(...)` inside each `factory()` call, so a harness built
  after a swap gets the new services.
- **Follow a registry**: `onRegistryChange(ctx, "providers", (change) => ...)` (also accepts a list of keys) runs when an entry
  of that registry is added or removed, until the plugin is disposed. It is a plain listener on `registry/changed`: it
  notifies, it does not re-apply. A plugin that wants to be applied again calls `ctx.fiber.restart()` in the handler (take
  care that its own registrations also emit). A declarative `watches: [...]` on `definePlugin` was not added: re-applying on
  every change of a registry the plugin also writes to loops, and the listener is the same capability without that trap.

Do not assume a disposal order between sibling plugins; Cordis manages provider and dependent lifetimes.

A plugin that throws from `apply` rejects only itself. Cordis does not retry a failed plugin: `kernel.replace(id)` (or a
config edit that changes it) mounts it again.

## Boot and the kernel handle

```ts
const kernel = await bootHarness({ plugins: loadPluginsConfig("config/plugins.yaml").plugins });
kernel.root.tools.list();            // the root Cordis context
await kernel.mount({ id: "x", module: "./plugins/x/src/X.ts", options: {} });
await kernel.replace("x", { options: { prefix: "b-" } });   // re-import and remount; dependents re-apply
await kernel.unmount("x");
await kernel.sync(rows);             // make the mounted set equal to these rows
kernel.snapshot();
await kernel.dispose();
```

`bootHarness` creates a shared Core runtime, mounts the loader and kernel registries through it, then mounts the rows in order. A row
whose module cannot be imported is recorded as `failed` with the error; a plugin whose `apply` throws is `failed` too; neither
stops the others. `IBootConfig.builtins` maps names to in-memory plugins, addressed `module: "cordis:<name>"` (tests, embedding).

`snapshot()` returns, for inspection: `plugins` (`id`, `module`, `enabled`, `status`: `active | pending | loading | failed |
disabled | unloading | swapping | lost`, `error?`, `provides`), `services` (key to the providing row id, or `kernel` for the registries) and
`registries` (the ids in each, with the owning row). It is a plain value, safe to serialise.

The status is read from a stored record per row (`PluginRecord`: the row, `via`, and a `PluginPhase`: `mounting | mounted | swapping | failed | disabled | lost | unmounting`), moved by one function `pluginStep(record, event)`; nothing is derived from several stores. A `mounted` row reads Cordis' own fiber (`pending` while it waits for a service, `loading`, `active`, `failed` when an effect threw); `swapping` is a reload in progress, and `lost` is a swap that failed whose old code did not come back (the row stays, with the error, until `reload(id)`, `replace(id)` or a `sync` that changes it mounts it again). An enabled row whose plugin has gone is `lost`, never `disabled`. `plugins.list` shows `lost` as `failed` and `swapping` as `loading` (the wire has four words). `mount`, `unmount`, `replace`, `reload` and each step of `sync` run one at a time per plugin id, in the order asked (an `unmount` asked during a `mount` waits for it), and a reload the watcher starts takes the same turn; after `dispose()` (phase `running`, `disposing`, `disposed`) every one of them rejects with `KernelDisposedError`, and `dispose()` waits for the ones in flight.

## Shared Core ownership and offline dependency

The public `bootHarness` path uses `createRuntime` from
`@snappylagoon/core`. Core owns its Cordis root and the loader, registry and
kernel-service fibers. Harness retains plugin IDs, grants, safe mode, file
loading, watchers, per-plugin operation lanes and last-good reload recovery.
Core never decides plugin trust. `Context` and `Service` exported by the kernel
use Core's public `./cordis` entry and resolve to the host's single Cordis peer.
The narrow authoring entry continues to re-export that same peer directly.
Reload bundles keep Core, its public subpaths and Cordis external. Evaluation
binds the public Core namespaces and Cordis to imports captured by the host,
so a plugin outside the host tree cannot select a missing or conflicting local
peer. Other host-owned packages (`@agent-harness/*`, the legacy kernel alias
and Zod) resolve from the kernel. Plugin-specific external dependencies keep
resolving from the plugin entry. Host-owned `require.resolve` calls use host
lookup paths, ignoring caller-supplied paths that could redirect those peers.

A host can lend a Core runtime to `bootHarness({ runtime, plugins })`. The
kernel uses exactly `runtime.context`; it creates no second root. The host
retains ownership of the runtime and unrelated services/effects. It must keep
that runtime alive until kernel disposal finishes. One root can host one
Harness kernel at a time. Existing loader or kernel registry services cause
boot to reject rather than overwrite their owner. The
`@agent-harness/kernel/` runtime-ID prefix is reserved for kernel internals.
Core acquires them atomically using `acquire` and returns a lease bound to the
acquired generation. Failed acquisition unwinds only that generation before
queued work advances. Disposal calls each lease's conditional `release`, so
an earlier queued lender mount or a later lender replacement remains owned
by the lender. Replacing an internal service may make the kernel unavailable;
it does not transfer cleanup ownership of the replacement to the kernel.

| Event | Ownership and cleanup |
| --- | --- |
| Normal boot | Validate rows and host release paths before allocating effects; all kernel services must become active. |
| Partial boot failure | Drain only startup effects acquired by this attempt, release the root reservation and surface the primary error. Include any cleanup error as well. A borrowed runtime can be retried. |
| Dispose | Stop admission and watchers; join in-flight work; drain plugin rows, then internal services. Repeated disposal joins one promise. |
| Owned runtime | Dispose Core and its root after kernel effects drain. |
| Borrowed runtime | Release only this kernel's acquired generations; restore module-map and registration-gate bindings. Leave host effects and runtime admission alive. |

`createHost` already calls `bootHarness` when it owns the kernel, so its normal
boot path adopts Core without a separate adapter. Hosts supplying a kernel
retain the existing `createHost({ kernel })` ownership contract. Each object
keeps one cleanup owner; the host's existing shutdown hooks are not also passed
to Core's `runLifecycle`.

Shared Core is the sole kernel runtime. `bootHarness` either creates and owns
one or borrows the host's runtime; the explicit `runtime: "legacy"` option has
been removed. Core makes an owned root terminal during disposal, so retained
contexts and delayed code cannot register new services after cleanup completes.

The kernel declares `file:../../vendor/snappylagoon-core-0.1.3.tgz`; the root
test project declares the same original archive as an explicit dev dependency.
This private local candidate retains generation-bound leases and the 0.1.2
queued acquisition result fix, and adds default ESM JavaScript and declarations
alongside Bun source exports. It is not a public release. The adjacent
`vendor/snappylagoon-core-0.1.3.json` records its source commit, measured SHA-256,
tool versions and independent-verification-pending status. Static inspection
matched its source/docs bytes and manifest to that commit, checked exact archive
membership and export targets, and measured the lockfile's SHA-512 integrity.
Consumer resolution, typecheck and runtime acceptance remain pending Astra review.
The archive contains no Cordis copy or sibling checkout reference. Harness
supplies the `~4.1.0` Cordis peer. Updating this artifact requires a new recorded
source commit and measured digest; workspace release pins have separate owners.

The archive is resolved in the Harness lockfile. Reproduce the local install
from the Harness Git root with
`bun --no-env-file install --offline --ignore-scripts --frozen-lockfile --filter agent-harness --filter @agent-harness/kernel`.
This installs the root test and kernel dependencies from the local archive
without lifecycle scripts or registry version changes. Bun may also re-install
already locked local plugin archives when linking the root. Core and kernel
use the same installed Cordis peer. Astra owns tests and builds; from the
Harness Git root run:

```sh
bun test tests/kernel/SharedCore.test.ts tests/kernel/Lifecycle.test.ts tests/kernel/SafeMode.test.ts tests/kernel/CapabilityRefusal.test.ts tests/kernel/ReloadSharedModules.test.ts tests/kernel/ReloadHostPeers.test.ts --reporter=verbose --timeout=60000
bun run --cwd packages/kernel typecheck
bun run golden --only=G00-guards
bun run golden --only=G00-docs
```

The focused tests cover public service replacement, Cordis identity, borrowed
ownership, boot unwind and retry, safe mode, contribution admission, reload
rollback, terminal disposal and isolated packaged-plugin peer binding.
Packaged-consumer, SDK isolation, independent
plugin and offline desktop acceptance remain separate Wave 13 gates. The
workspace Wave 11 check is a useful earlier proof, but currently exercises the
authoring API and does not replace these boot-path checks.

## Reload, watch and sweep on the kernel

A row whose `module` is a file path (absolute, `./` or `../`, or `file:`) and that exists is mounted through the reloader
(`docs/RELOAD.md`): bundled with `Bun.build`, evaluated from text, and swapped when its source changes. `cordis:<name>`
builtins and rows naming an installed package keep the plain loader path (no source to rebuild).
A row may also name a **workspace package specifier**, such as `@agent-harness/plugin-tools/Builtin`: the kernel resolves it with
Bun's resolver (from the kernel's base directory) and, when it lands on a TypeScript file outside `node_modules` (a workspace
package, whose `exports` point at source), treats it as the file row of that file: bundled, watched and hot reloaded the same. Host code (the `@agent-harness/*` packages) is **shared, not
bundled** (imports of it stay `require`s of the host's own modules, so classes and `instanceof` have one identity); only the
plugin's own files (and the relative imports among them) are bundled and reloaded. The `@agent-harness/plugin-*` packages count as host code too: a plugin that imports a sibling plugin package by name shares the host's instance of it. `zod`, Cordis and
the kernel are external too.

```ts
const kernel = await bootHarness({ plugins, reload: { sweepEvery: 25, maxSwapsBeforeRecycle: 500 } });
kernel.watch({ config: "config/plugins.yaml" });   // sources of file rows, data the plugins watch, and the plugins file
await kernel.reload("clock");                      // now: rebuild and swap (a row on the loader path is replaced)
await kernel.sweep();                              // delete stale bundles, collect garbage (also automatic every sweepEvery swaps)
kernel.unwatch();
```

- `watch()` follows the source files of every mounted file row through the reloader's dependency sets (editing a local
  dependency reloads only the plugins that include it), and, with `config`, the plugins file: a change is read and `sync`ed. A
  file that does not parse or validate is refused as a whole (`snapshot().configError`, and `onConfigSync`); the running set is
  untouched until the next good file.
- Data a plugin reads at apply time is watched by the plugin through `watchFiles(ctx, paths, onChange)`, active only while the
  kernel watches: `models-catalogue` follows its two YAML files (`config/model_labs.yaml` and `config/model_providers.yaml`, read and checked together) `skills-directory` its folders and `commands-directory` its command files (a file that cannot be read is named and the last good version stays; docs/COMMANDS.md; it also provides the `commandsFiles` service, the folder and a `refresh()` that makes a `commands.save` show at once, like `promptsFiles` and `agentsFiles`), re-applying itself when the new
  data loads and refusing data that does not (the last good set keeps serving). The directory plugins (commands, skills, models, prompts, agents) share one machine for this, `LastGoodSet` in `@agent-harness/kernel` (`loading | serving | refusing`, `lastGoodStep`): a read gives the files that loaded and the ones refused; a refused file keeps its last good version, a file that is gone leaves, and a refusal is announced once (the console and an event: `commands/refused`, `skills/refused` with `{path, message}`, `models/refused` with `{paths, message}`, `prompts/refused`, `ui/refused` with `{path, message}`) until the file reads again; the memory of announced refusals is bounded.
- `skills-directory` reads a skill folder's front matter and attached files; `skills/refused` names a folder that no longer loads, `skills/warned` a field or file left out (config/skills/README.md).
- **The person's own skills and their history.** `skills-authored` always marks its `directory` as the person's own skills folder, and `skills-directory` does so with the option `user: true` (default false; bundles with a `prefix`, `skills-internal`, Claude Code's folders and shipped skills are never the person's own). The rows share the `skillsFiles` service (`@agent-harness/plugin-skills/Directory`: the first user folder, `owns(folder)` and a `refresh()` that makes a `skills.put` or a restore show at once), made by the first such row; `skills-authored`'s refresh also unregisters a skill whose folder is gone or renamed. `skill_write` also takes `scope` (`project`: `<project>/.agent-harness/skills`), `files`, a `tools` list on create and op `delete`, and `skills-authored` mounts the `skill-writer` service for `script-tools` (docs/TOOL_GROUPS.md, "Skills and tools in sync"). `writeSkillFolder` (`plugin-skills/Authored`) is the one writer of a skill folder, used by `skill_write`, `skills.put` and the restore: it writes `SKILL.md` and the text files, removes the files not named, reads the folder back through the loader and puts it back as it was when it does not load. `renameSkillFolder` moves a user-owned skill folder to its new name, writes the new `SKILL.md` and the existing files plus any named `files` through `writeSkillFolder`, and moves the folder back to its old name when the write fails (used by `skills.put` with `previous_name`).
  The history of a user-owned skill (kind `skill`, key the skill name, content `{name, skillMd, files, legacyHash}`) is written by: `skill_write` (source `tool`, author the session), `skills.put` (source `api`; a rename records the old snapshot with source `system` and a tombstone under the old name, and version 1 under the new name with `renamed_from`), a restore (source `restore`) and the file hook of the directory rows (source `file`, author null: a skill that loaded in this pass and differs from what this process last handed to the `versions` seam; the host's and the tool's own writes are skipped, a refused pass records nothing). All best effort: a store that fails never fails the write. The content hash covers only `skillMd` and `files` (never the absolute folder or `legacyHash`). `skill_write` op `delete` records a tombstone (content null) for a user skill; `skills.put` has no delete, and a rename is the only tombstone under its old name.
- The prompts plugin keeps the same history (kind `prompt`, key the prompt id): its file hook records a hand edit of an `op_*.md` file as source `file`, `prompt_edit` records as source `tool` (a reset is a tombstone, awaited first: a history that fails refuses it), and `prompts.set` and `prompts.reset` record as source `api` (docs/CONFIGURATION.md).
- `snapshot()` adds, per plugin, `via` (`reloader` or `loader`), `swaps`, `bundle` (hash of the running bundle) and
  `lastReload` (`rolled-back` with its stage and error says a bad edit was refused), and `reload`: `swaps`, `sweeps`,
  `bundles` (files in the cache folder; after a sweep, one per file row), `needsRecycle` and `recycleAdvice`,
  `watching`, `lastSweep`. The cache folder is `reload.cacheDir`, or a temp folder removed on `dispose`.
- A row is mounted from its bundle with its config row as the owner: `snapshot().registries` names the row that registered each
  entry, as for loader rows.
- A row that fails its first mount (a build error, a throw in `apply`) is `failed` and not watched; `kernel.reload(id)` or a
  `sync` that changes it retries. A changed `options` or `enabled` of a file row remounts it (a fresh build, swap count
  restarts), because the options are given to `apply` once.

## Config: `config/plugins.yaml`

```yaml
plugins:
  - id: clock                      # unique, no colon or whitespace
    module: ./plugins/clock/src/System.ts  # a package name or a path; default export (or `apply`) is the plugin
    options: {}                    # handed to apply(ctx, options)
    enabled: true
```

A file may also hold an operator allow list, `allow: { <plugin id>: [capability, ...] }`: a ceiling (a plugin with an entry gets nothing beyond it) and a pre-approval (a listed capability needs no ask). It is the only part of the file that touches grants. `plugins.list` shows each plugin's `trust` and its declared capabilities.

A row may later get the option `isolation: process | worker` (default `process`; add-only). It is specified in docs/specs/2026-12-18-plugin-worker-isolation-spec.md and not built: today a row with `isolation` is an error, and `worker` will be refused with a clear error until the build is done.

The file is validated with zod (`PluginsConfigSchema`; unknown fields and duplicate ids are errors that give the path, for
example `plugins.0.module`). `loadPluginsConfig(path)` reads it, `parsePluginsYaml(text)` parses text. Editing the file and
calling `kernel.sync(rows)` creates new rows, removes missing ones (and what they registered), remounts a plugin whose
`options` or `enabled` changed, and re-imports one whose `module` changed. `kernel.watch({ config })` does that on every
edit of the file. The shipped file is a working offline default (clock, MikroORM storage over a libSQL file, model catalogue, Bedrock and Ollama
providers that build nothing until called, the scripted provider disabled, the harnesses (our own loop and `claude_code`, which can reach any model through the local model gateway, `docs/MODEL_GATEWAY.md`, experimental; `pi` and `codex` are experimental and not mounted, `config/plugins.experimental.yaml`) and the router, built-in tools,
a skills folder, and the `memory` row, off until its tenant is yours: the search tools `memory` and `session` (each with ops `search` and `read`), registered once, with the explicit option `embedding: none | "<provider:model>"`, see docs/MEMORY.md); `bun examples/Kernel.ts [file] [--no-watch]` boots it with watching on and logs every reload and sync.

### Migrating copied Clock rows

A plugins file copied before the Clock move may still name the old file rows, for example:

```yaml
  - id: clock
    module: ./packages/plugin-clock/src/System.ts
```

A copied row may instead name the old `Manual.ts` source.

The old `packages/plugin-clock` folder is gone. The kernel accepts a copied old relative row only as an explicit compatibility fallback when the original file is missing: it maps `<workspace>/packages/plugin-<id>/src/...` to `<workspace>/plugins/<id>/src/...`, anchored to the kernel base directory's workspace manifest (`package.json` declaring the official `packages/*` and `plugins/*` workspaces), and only when the destination package's `package.json` declares `@agent-harness/plugin-<id>` and the resolved file's real path stays inside that package's real `src` folder. It never falls back when the old file exists, for a missing target, wrong package identity or non-workspace anchor, or across a traversal or symlink escape; those rows still fail and need a manual update. The row keeps its original raw `module`, default user trust (kind `community`), grants and reloader behavior, watching the relocated source. Keep the row `id` (`clock`) so its grants, preferences and provenance stay attached.

| Row style | Update `module` to | Resolution and trust |
|---|---|---|
| File row from the repository root | `./plugins/clock/src/System.ts` or `./plugins/clock/src/Manual.ts` | Relative to the kernel's base directory (`baseUrl`, by default the process working directory), not the plugins file's folder; use an absolute path or `file:` URL when the host starts elsewhere. By default a path row has user trust (kind `community`), mounted through the reloader and watched at that source file. |
| Public package entry | `@agent-harness/plugin-clock/System` or `@agent-harness/plugin-clock/Manual` | Resolved by Bun from the kernel's base directory through the package's public `exports`; it needs the workspace/package installed and linked. By default it is treated as bundled trust (kind `core`) unless the host or row `source` sets trust, and has no source path in the row. |

All 33 official plugins now live under `plugins/<id>`; any copied `packages/plugin-<id>` rows still need the explicit update above.

## The model plugins

The model files (`config/model_labs.yaml`, `config/model_providers.yaml`; docs/MODELS.md) are read by three plugins, none of which lists a model:

- `plugin-models/Catalogue` registers one `models` entry per enabled offering, keyed `<provider>:<wire id>`. An entry carries its `key`, its
  `lab` and `labModel` (the card), the offering (`providerModel`), its `pricing` (the card's list price with the offering's laid over it,
  `mergePricing`) and its `capabilities` as they resolve. Options: `labs` and `providers`, the paths, when they are not found by
  `AGENT_HARNESS_MODEL_LABS`, `AGENT_HARNESS_MODEL_PROVIDERS` and `config/`; `user`, the path of the user layer (`models.user.yaml`, laid over the two; default
  `AGENT_HARNESS_MODELS_USER`; nothing is created when it is absent); `watch: true`, to follow the files and the user file even when the kernel does not
  watch (the desktop engine never does). A bad edit of any file is refused (`models/refused`); the last good version serves. It provides the
  `modelsFiles` service (like `promptsFiles`): `userPath`, `directory`, `write(text)` (the user file, atomically), `current()` and `refresh()`, which re-reads
  the files at once so a write shows in `models` and in the provider plugins with no watcher.
  `plugin-models/Inline` takes the same two documents as options, as objects, in place of the files.
- `plugin-providers/Bedrock`, `Ollama`, `Local`, `Openai`, `Openrouter`, `Anthropic` and `Google` register a `providers` entry for EACH enabled provider row whose `protocol` they
  serve (`bedrock_converse`, `ollama`, `transcribe_cpp`, `openai`, `openrouter`, `anthropic_messages`, `gemini_generate_content`), built from the row's `connection` (a Bedrock row's `region` and `profile`, an Ollama or OpenAI-compatible row's `base_url`) and, for the HTTP ones, its `credential_ref` through the `secrets` seam.
  Their plugin rows are just `module` and `enabled`: there are no region or URL options. They read the files through `modelsFiles` when it is there and register again on each refresh. A deployment with no providers file has the
  built-in `ollama`, `bedrock-eu` and `bedrock-us`. `plugin-providers/Fake` is a test double with options of its own; it registers its
  provider and models through the same entries.
- `plugin-providers/Stress` (`provider-stress`) is the mock provider of the stress test (docs/specs/investigations/2026-12-23-stress-test-design.md, section 2): no network, no paid call. Provider `stress` (option `id`), protocol `stress`, models `stress:scripted` (option `model`), `stress:mock`, `stress:mock-fast` (no waits) and `stress:mock-slow` (waits times 5); context 200000. Options (strict): `id`, `model`, `seed`, `defaultScript` (a built-in or custom script name), `scripts` (named custom scripts), `statsFile`, `limits` (`{modelStreams, runningSubagents}`), `contextTokens`, `outputTokens`.
  A script is `{seed?, steps[], then?: cycle|repeat_last|stop, finalText?}`; a step has `latency` (`fixed`, `uniform`, `lognormal`, `firstTokenMs`), `stream` (`deltaChars`, `deltaMs`, `jitter`), `thinking` (`chars`, `signature`), `text` (a string or `{gen: "lorem", chars}`), `tools`, `usage` and `fault` (`http_429`, `http_500`, `validation`, `stream_cut`, `truncated_args`, `hang`, `slow_drip`, at `before_first_chunk`, `mid_text` or `mid_tool_args`, with a probability `p`). The grammar and the seeded planner are `plugin-providers/src/StressScript.ts`.
- `plugin-providers/StressDoor` (`stress-door`) lets a stress driver call a managed engine. The engine env is scrubbed and the engine has no pepper, so the driver has no token. At start the plugin mints a fresh token (`agha_StressDoor01_<secret>`), adds the authenticator `stress-door` to the auth chain (`AuthService.addAuthenticator`; see [AUTH.md](AUTH.md)) and writes `<dataDir>/stress/driver.json`: `{token, pid, startedAt, port?}`. The file is written to a temp file and renamed, with mode 0600 (chmod does nothing on Windows). `port` is there only when option `port` or the environment variable `AGENT_HARNESS_PORT` gives it. The engine runs with `--port 0`, so the driver reads the port from the startup line of the instance. Every start overwrites the file with a new token. On dispose the file and the authenticator are removed. The token is never logged. Options (strict): `dataDir` (required; the profile row sets `${data}`), `tenant` (default `default`), `port`. Only `config/profiles/stress-mock` and `config/profiles/stress-mock-wide` mount it, never another profile.
  Selection order per call: a first line `@stress {json}` in a user message (also in a sub-agent task text), then the session metadata `stress_script`, then the `defaultScript` option, then a default script chosen by a hash of the session id. A session is told apart by `session_id`, `user` or `metadata.session_id` of the request, else by a hash of its first user message; each session has its own counters. A call that follows tool results serves the next step; any other call starts again at step 0.
  Faults: `http_429`, `http_500` and `validation` yield a call error (rate_limited, retryable; http_error, retryable; invalid_request with `ValidationException`, not retryable); `stream_cut` ends the stream with no finish chunk; `truncated_args` ends a tool call with cut arguments and finish reason `length`; `hang` waits for the abort signal only. The waits honour the signal and leave no timer behind.
  `statsFile` is a JSON object rewritten atomically (temp file, then rename, at most every 250 ms): calls, per model, per script, faults fired, aborted, bytes streamed and the most streams seen at once. The `limits` option (or, when it is absent, the environment variable `AGENT_HARNESS_STRESS_LIMITS` as JSON, read only by this plugin) calls `setMaxModelStreams` and `setDefaultRunningSubagents` once at mount so the host, not the 4-stream and 3-delegate caps, is the bottleneck; with neither, the limits are untouched. The kernel has no unmount hook for them, so a process that mounts the plugin keeps the raised limits until it exits.
- `registryClient` / `registryCatalogue` (`plugin-providers/Resolve`) rebuild the layers (labs, cards, providers, offerings) from the
  registries, so a card's settings and a provider's defaults reach every call, and an unmounted plugin changes what resolves.

## A full agent loop, and the provenance of its calls

`plugins/agent` builds an agent from the registries alone (`registryAgent(root, spec)`): its model through `registryClient` (the
`models` and `providers` registries), its tools through `RegistryToolRuntime` (the `tools` registry, read at each listing and each
call, so an unmounted tool is a tool error `unavailable` on the next call and an edited one runs its new code), its skills from
`skills`, its loop from `harnesses` through the router. Build one agent per turn (a session's agent source does) to reach what is
mounted at that moment. A tool handler gets the loop's own call id and live objects (job host, assignment runner, caller) as
`call.extras`; `registerRuntime` hands them on, so a background tool or a sub-agent served from a plugin still starts a job or a child
session. The fake provider can script real tool calls in its options (`replies: [{ tools: [{ name, input }] }, "text"]`; `cycle: false`
keeps the last reply once the script is spent).

The kernel provides one more service, `provenance`: `ctx.provenance.of(registry, id)` resolves an entry to the plugin row that
registered it, the bundle hash it runs from, its swap count and its own `version`; `ctx.provenance.record({ kind, registry, id,
turnId, ref })` does so *at the moment of a call* and announces `provenance/recorded` (with a `boot` id for the kernel boot).
`registryAgent` records the harness at `request.received`, the model and its provider at `model.requested`, and the tool (or skill)
at `tool.started`. The plugin `plugins/trace/src/Archive.ts` appends each record to `<dir>/provenance/<turnId>.jsonl`, so the record
outlives the kernel. `plugins/trace/src/Builder.ts` builds a session's trace from stored data only; see docs/specs/SELF_EDITING_AND_TRACES.md.

## The built-in tools and the working folder

The `tools-builtin` plugin (`@agent-harness/plugin-tools/Builtin`, `builtinTools` in `packages/agent/src/tools/Builtin.ts`) serves, by default, exactly one tool:

| Tool | Access | Asked about |
|---|---|---|
| `bash(command, workdir, timeout_seconds)` | delete (a command can change anything) | read-only commands no; a risky command yes; a command nothing knows yes (in `auto` mode the permission check judges it); with `allow: ["bash:inside_folder"]` (the app's retired "Accept edits" mode) a command that only writes inside the session folder no; see "The shell" below |

**`grep` and `glob` tolerate foreign argument names.** A call that carries `recursive`, `r`, `include`, `exclude`, `type`, `n`, `i` or `files_with_matches` (`SEARCH_FOREIGN_INPUT` in `packages/agent/src/tools/FileSearch.ts`) is not refused: the names are dropped and the result starts with one line `ignored input: <names> (<reason>)`. Any other unknown name is still refused with `invalid_input`; the model-facing schema is unchanged.

**The other built-in tools are selectable, not served.** The file tools and `http_get` are still built and tested; they are served only when the row's `tools` option lists them (`tools: [bash, file_read, grep]`), as is `current_time` (the names are `BuiltinTool` in `packages/protocol/src/BuiltinTools.ts`, re-exported by `packages/agent/src/tools/BuiltinNames.ts`; `DEFAULT_BUILTIN_TOOLS` is `[bash]`, `FILE_TOOLS` the file tools). An agent that names one of them in `tools.enabled` needs a host whose row lists it.

| Selectable tool | Access | Asked about |
|---|---|---|
| `file_read(op, path, ...)`: op `read` (`offset`, `max_characters`) | read | no (it refuses secret files: `.env`, keys, `.git`) |
| `file_read` op `list` (`pattern`, `recursive`, `limit`; `path` defaults to `.`) | read | no |
| `file_read` op `image` | read | no (a PNG, JPEG, GIF or WebP of at most 5 MB; the model is shown the image itself, as a file part after the result) |
| `file_write(op, path, ...)`: op `write` (`content`, `overwrite`) | delete (it may overwrite) | yes, each call |
| `file_write` op `edit` (`old_text`, `new_text`, `replace_all`) | delete (it changes a file) | yes, each call, as op `write`: the approval is set per tool |
| `move_file(from, to)` | delete (it removes the source) | yes, each call, as `file_write`; not when both paths are in a folder given with full access |
| `grep(pattern, path, glob, ignore_case, context_lines, max_results, output)` | read | no |
| `glob(pattern, path)` | read | no |
| `http_get(url)` | read | yes, each call (https, allowed hosts only) |
| `current_time(timezone)` | read | no |
| `process_start(command, name, workdir, env)` | delete (it starts a program that keeps running) | yes, each call |
| `process_stop(id, grace_seconds)` | delete (it ends a process) | yes, each call |
| `process_list()`, `process_status(id)` | read | no |
| `log_read(path, tail, level, since, until, offset, limit)` | read | no (it refuses secret files and paths outside the granted folders) |
| `candidate_start(worktree, workdir)`, `candidate_stop(id, grace_seconds)`, `candidate_call(id, method, params)`, `candidate_view(id, app_url, path, mode, selector, wait_ms, width, height, save_to)` | delete (a program starts, ends, or is changed through its API) | yes, each call |
| `candidate_status(id)`, `candidate_logs(id, tail, level, since, until, offset, limit)` | read | no |
| `terminal_open(cwd, shell, title, placement)` | delete (it starts a shell) | yes, each call |
| `terminal_send(id, text, enter, interrupt)` | delete (it types into a shell) | yes, unless every typed line is a read-only command (`terminalSendUnasked`) |
| `terminal_run(id, command, timeout_seconds)` | delete (it types a command into a shell) | yes, unless the one command line is read-only (`terminalRunUnasked`) |
| `terminal_list()`, `terminal_read(id, mode, after_line, max_lines)`, `terminal_wait(id, until, text, idle_ms, timeout_seconds)` | read | no |

**The terminal tools** (`TERMINAL_TOOLS` in `BuiltinNames.ts`; `packages/agent/src/tools/Terminals.ts`; docs/HOST.md, "Terminals (methods)"). They are listed by name in `tools` like the process tools, and work only when the host runs terminals (`terminals.enabled`): the host gives the plugin the programmatic option `terminals` (a function from the call's session and caller to an `AgentTerminalPort`, or null), and with none the tools are not served (a call that finds the port null answers `terminals_not_configured`). `terminal_open` answers `{id, title, cwd, status, shell}` (plus `placement` when given: `beside`, `below`, `tab` or `new_group`, the closed `PanePlacement` list; it says where the Show terminal link opens the pane, default beside the focused one; an unknown value is refused); that result is the card the chat shows for the call, and the app puts a "Show terminal" link on it that focuses or opens the terminal's pane (no new event kind: it is the `tool.result` of `terminal_open`). `terminal_read` in `stream` mode (default) answers `{lines, next_line, truncated, status, exit_code}` (ANSI removed; pass `next_line` back as `after_line` to read only what is new; `max_lines` default 200, at most 1000), in `screen` mode `{rows, cursor, alternate_screen, status, exit_code}` (for a full-screen program). `terminal_wait` ends on `idle`, `text` or `exit` or after `timeout_seconds` (default 30, at most 120) and answers `{reason, status, exit_code, waited_ms}`. A chat sees and writes its own agent-opened terminals and the user's terminals that are shared; another chat's terminal is `terminal_not_found`, an unshared one of the user is `terminal_not_shared` for a write. `terminal_send` is a shell-style tool for the permission layer (`HIGH_RISK_TOOLS.shell`, its `text` is a command line key): `deny_commands` (every line of a multi-line text), the `read_only` shell profile, the risk class and the hooks `builtin:secret_path_guard` and `builtin:protected_paths` all see the typed text; an `interrupt` alone has no command line. `terminal_run` (D7.4) types one command line (no newline) and waits for it to finish, at most `timeout_seconds` (default 30, at most 120); it answers `{reason, exit_code, output, truncated, marks, status, waited_ms}` and its `command` goes through the same command rules as `terminal_send`. With `marks: true` the shell reported the command's start and end (OSC 633, below): `reason` is `finished` and `exit_code` is exact. With `marks: false` the shell sends none: the call waits for quiet output (`reason: idle`) and `exit_code` is null. `reason` is also `timeout` (the command may still run: use `terminal_wait` and `terminal_read`) or `exit` (the shell ended). `output` is what the command printed, ANSI removed, cut to its last 20000 characters (`truncated`). **OSC 633 marks** (`packages/host/src/terminals/Marks.ts`: a pure scanner and a command tracker over `A` prompt start, `B` prompt end, `C` output start, `D;code` finished, `E;line` command line; offsets are ring offsets, nothing is removed from the stream) are emitted only by shells the host starts with the opt-in integration of `Shells.ts` (`shellIntegration`): bash and Git Bash (`PROMPT_COMMAND` and `PS0` in the launch environment) and PowerShell 7 and Windows PowerShell (a wrapped `prompt`; no pre-execution hook, so the output start is the end of what was typed). cmd, fish, sh, zsh and WSL have no cheap safe hook and answer `marks: false`; a user rc file that replaces `PROMPT_COMMAND` or `prompt` turns the marks off too, which the call notices after a 3 second grace for the first mark. Tests: `tests/host/TerminalMarks.test.ts`, `tests/agent/TerminalTools.test.ts`, `tests/host/TerminalAgentTools.test.ts`; there is no live golden for `terminal_run` yet (pending gate). A session's end (`deleteSession`) closes the terminals its agent opened.

**The process tools and `log_read`** (`PROCESS_TOOLS` in `BuiltinNames.ts`; `packages/agent/src/tools/Processes.ts`, `LogRead.ts`). `process_start` runs a command in the platform's shell as `bash` does (same `workdir` rules, same environment without secrets, plus an `env` that may not name a credential: `env_not_allowed`) but the process outlives the call: it answers `{id, pid, logFile, name}` (the name defaults to `agent-harness-candidate-<id>`), its stdout and stderr go to `process-logs/` in the session's working folder, and its stdin stays open. `process_stop` closes stdin, waits `grace_seconds` (default 10, at most 60) for the process to end by itself, then kills the whole tree, and answers `{id, exited, killed, exitCode}`. `process_list` and `process_status` (state, pid, exit code, uptime, last log lines) show the session's own processes only: another session gets `not_found`. When the runtime is closed (the host's shutdown) every process is killed; `ProcessRegistry.endSession` kills one session's. At most 8 run per session. `log_read` reads the tail (default 200 lines) of a log, or a page from a byte `offset`, keeps lines at a minimum `level` (debug, info, warn, error) and inside a `since`/`until` window, and ends with `[next_offset: N]`; it reads the logs of processes started in this runtime and files inside the granted folders.

**The candidate tools** (`CANDIDATE_TOOLS` in `BuiltinNames.ts`; `packages/agent/src/tools/Candidates.ts`; selectable by name, not served by default). A candidate is a second copy of this program started from a task checkout, so a session can run, look at and call what it changed without touching the running install. `candidate_start(worktree?, workdir?)` takes the checkout (default the working folder; the usual `workdir` rules apply, and it must be the root of a git work tree that has `apps/agent-harness-api/src/Sidecar.ts` and is not the checkout the host runs from: `not_a_worktree`, `not_a_checkout`, `live_install`). It makes a folder `agent-harness-candidate-<id>` under the OS temp folder (never the app data folder, never `./data`) with a data folder and the log `candidate.log`, picks a free port on 127.0.0.1, makes a launch token and a master key for it, and runs `bun apps/agent-harness-api/src/Sidecar.ts --data <data> --port <port> --exit-on-stdin-close --agent-model fake:scripted` in the worktree as a process of the registry above (the token, the key, the data folder and its own database url are in the process environment only). It waits (60 s) for the `listening` line in the log, then (60 s) for `GET /healthz`, and compares the `build_id` it reports (a `-dirty` suffix ignored) with `git rev-parse HEAD` of the worktree: `candidate_timeout` (the process is stopped, the log tail in the message), `candidate_exited` or `build_id_mismatch` stop it too. It answers `{id, pid, url, port, logFile, dataDir, buildId, worktree}`: the token is in no answer, log line or error. `candidate_status` shows the state, url, build id, whether `/healthz` answers now and the last log lines; `candidate_logs` answers what `log_read` answers for the candidate's log (same filters and `[next_offset: N]`); `candidate_stop` closes stdin, waits `grace_seconds` (default 10, at most 60), kills the tree and deletes the data folder (the log stays), and a second stop is harmless. `candidate_call(id, method, params)` sends one request with the candidate's token to the candidate's own URL only (never one the model names): `method` is a catalogue name (`sessions.create`), mapped to its verb and route through the `x-method` entries of the worktree's `packages/protocol/generated/openapi.json` (`unknown_method` when there is none); the params fill the `{path}` placeholders, the rest is the query of a GET or DELETE and the JSON body otherwise; it answers `HTTP <status>` and the JSON body, cut when long. A method that stops the server (`shutdown`) is refused (`use_candidate_stop`). A candidate belongs to the session that started it (another gets `not_found`) and is stopped when the session ends or the runtime closes. `candidate_view(id, app_url?, path?, mode, selector?, wait_ms?, width?, height?, save_to?)` (`packages/agent/src/tools/CandidateView.ts`) lets the agent see a UI change: it opens a page in a headless Edge or Chrome through `playwright-core` and answers a PNG path and size (`screenshot`, in the candidate's temp folder or `save_to` inside its worktree), the page text or the outerHTML of `selector` (`dom`, cut at 20000 characters) or the console messages and page errors of the load and `wait_ms` (`console`); `mode` may be a list. The candidate's sidecar serves the API only, so the agent serves the app itself (for example `process_start` of the app dev server in the worktree, pointed at the candidate url) and passes its address as `app_url`. Only the candidate's own url or an `http://127.0.0.1` or `http://localhost` `app_url` is opened (`url_not_local`); the handle follows the session rule of `candidate_call` (`not_found`); the token is in no url or answer. The browser is found through env `AGH_BROWSER` or the usual Edge and Chrome install paths and is never downloaded (`no_browser`); it is always closed, and a view ends within 60 s (`view_timeout`). A person approves each call.

**Script tools (`script-tools`).** `@agent-harness/plugin-script-tools` gives the model `tool_read`, `tool_write` and `tool_run`, and offers each active script tool as `script___<name>` at every turn. It names its capabilities one by one (`contribute_tools`, `hooks_gate`, `turn_tools`; nothing is implicit) and is one row: the three tools, the gate hook `plugin:script-tools:script_tool_gate` (a forced ask for `create`, `update` and an untrusted run; an open breaker blocks) and a turn tools entry whose `list(query)` feeds `tools.list` and `skills.list`. The tools are offered only while the gate hook is registered. Options are plain data (`userDir`, `trustFile`, `dataDir`, `projectRoot`). It runs scripts through `@agent-harness/script-runner` and pairs with `skills-authored` through two optional services. It is in `BUNDLED_MODULES` and `apps/agent-harness-api/resources/plugins.desktop.yaml`. See [SCRIPT_TOOLS.md](SCRIPT_TOOLS.md).

**Browser tools (`browser-tools`).** `@agent-harness/plugin-browser-tools` declares `turn_tools` and `browser_automation` explicitly (a bundled plugin with a `capabilities` field has exactly those), registers one turn-tools entry that builds the eight `browser_*` tools through `ctx.browserAutomation`, and lists them for `tools.list` (rows show `plugin: "browser-tools"`). The core copy was deleted: the plugin is the only source of the tools. The profile restriction is read lazily at the first action, because the factory limit is 2 s. A revoked grant is enforced at each call, and the host filters the plugged tools by the agent's `tools.enabled`. It never reaches the relay, the sessions journal or the bus; those stay in core. It is in `BUNDLED_MODULES` and in the three plugins files. See [BROWSER.md](BROWSER.md) ("Where the code lives") and [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md).

**Computer tools (`computer-tools`).** `@agent-harness/plugin-computer-tools` declares `turn_tools` and `computer_automation` explicitly, registers one turn-tools entry (`plugin:computer-tools:computer`) and builds the `computer_*` tools through `ctx.computerAutomation`. It declares no hooks. In slice c2 it offers four tools (`computer_apps`, `computer_attach`, `computer_snapshot`, `computer_close`); a port that is unavailable for the turn still lists them and refuses each call with the reason. It is in `BUNDLED_MODULES` and has a row in `plugins.yaml` and `apps/agent-harness-api/resources/plugins.desktop.yaml`, off by default (`enabled: false`); the consumer file has none. See [COMPUTER.md](COMPUTER.md) and [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md).

**The shell (`bash`).** One command in the **platform's shell**: `bash -c` (else `sh -c`) on Linux and macOS; on Windows the first of: the shell asked for (the row option `shell` or `AGENT_HARNESS_SHELL`, docs/CONFIGURATION.md), Git Bash (`bash.exe` of the Git install, `-c`; never the WSL launcher `System32\bash.exe`), `pwsh`, `powershell.exe -NoProfile -NonInteractive -Command`, `cmd.exe /d /s /c`. The lookup is done once per process and checked again only when the found executable is gone. The tool id stays `bash`; its description is built per host when the row is applied and names the real shell and the OS (`PowerShell 7 (\`pwsh\`) on Windows`), so the model writes the right dialect (`packages/agent/src/tools/Shell.ts`: `chooseShell`, `shellArgv`, `describeShell`, each testable with the platform and the installed shells injected). `command` runs with `workdir` as its cwd: the session's working folder by default, or a folder a person gave (Folders you add) or a repo of the session's project, by absolute path or relative to the working folder; anything else is refused `outside_root`, a file `not_a_folder`, a place of keys `secret_path`. stdin is closed, so a command that waits for input fails at once. The environment is the process's without secrets: no `AWS_*`, `AZURE_*`, `AGENT_HARNESS_*` (the master key included), `ANTHROPIC_*`, `OPENAI_*`, `GITHUB_*`, and nothing named `*_TOKEN`, `*_KEY`, `*_SECRET`, `*_PASSWORD` (`SECRET_ENV_NAMES` in `packages/agent/src/tools/ShellRules.ts`). The output (both streams, in arrival order) is kept to 30,000 bytes, the head and the tail with a `[N bytes cut]` marker between them, and the host's result screen (`redactToolResults`) then takes known secrets out of it. When the output is cut and the host has a tool output folder (the `toolOutputDir` host option, `<data>/tool-output` in the API server), the whole output is also written to `<folder>/<session id>/bash-<time>-<id>.txt`, byte for byte, outside every working folder, and the marker names it: `... [N bytes cut; full output in <path>] ...`, so the model reads the middle with `grep`, `sed -n` or `Get-Content` (the tool description says so only when the folder is set). A short output leaves no file; a timeout or a cancel keeps what was written. The file stops at 50 MB (`SPILL_MAX_BYTES`) and the marker then says it is incomplete. A session's folder is deleted with the session, and files older than 7 days at the start of the host (`packages/host/src/ToolOutput.ts`). `timeout_seconds` accepts integer seconds from 1 through 3600, defaulting to 120; oversized values are rejected as invalid input before execution; at the limit, or when the turn is cancelled, the whole process tree is killed (a process group on Unix, `taskkill /T /F` on Windows, only the pid this call started and what it started). The result is a first line `[exit 0 in 0.4 s]` (or `[timed out after ...]`, `[aborted after ...]`) and the output: a command that fails is a result the model reads, not a failed call. **A job longer than the limit** is started detached, its output in a file, and read later; the description gives the idiom of the real shell (`DETACHED_IDIOMS` in `Shell.ts`, one table by shell kind): `nohup <command> > <log> 2>&1 &` in bash, sh, Git Bash and WSL; `Start-Process -WindowStyle Hidden -FilePath cmd.exe -ArgumentList '/c <command> > <log> 2>&1'` in PowerShell (not `-RedirectStandardOutput`: measured, it hands the job this call's pipes and the call lasts as long as the job); `start /b <command> > <log> 2>&1` in cmd. A pipe held by a background child keeps a call open until the timeout. Measured on Windows PowerShell 5: that job outlives the shell when the call ends, and is killed by `taskkill /T` only if the call is still running (a timeout or cancel) when it starts. The turn's `maxSeconds` is wall-clock time between steps, so a long call is not cut by it but can overrun it.

**It is not a sandbox, and it is not path-guarded the way the file tools are.** The folder guard stops the cwd, not the command: a shell can read and write any path the process can, `cd ..` is a command, and a program in the read-only list is trusted to do what its name says. What stands between a command and the machine is the approval below, the command rules (`permissions.denyCommands`, enforced by the approval node on every call of a shell tool, in every mode, autonomous runs included), the environment without secrets, and the folder a call starts in. A session in a workspace cannot start a command in the linked main checkout of a repo the workspace holds (`main_checkout_in_task`, naming the worktree to use); that stops the accident, not a command that `cd`s there.

**How a `bash` call is decided.** Deny rules (a tool deny, a `denyCommands` match) refuse first, whatever the mode. Then `classifyCommand` (`packages/agent/src/tools/ShellRisk.ts`; the lists are in `packages/agent/src/tools/ShellRules.ts`) reads the command text, with no model and no disk, into one of three:

| Risk | Meaning | What happens |
|---|---|---|
| `safe` | every simple command is a read-only program with no redirection and no substitution: `ls`, `dir`, `cat`, `type`, `head`, `tail`, `wc`, `pwd`, `echo`, `rg`, `grep`, `find` without `-delete`/`-exec`, `git status`/`diff`/`log`/`show`/`branch`, `--version`, PowerShell's `Get-ChildItem`/`Get-Content`/`Select-String` | runs without asking (`IToolEntry.unasked`) |
| `risky` | `rm`, `del`, `rmdir`, `Remove-Item`, `mv`, a redirect or `tee` into a file, `sed -i`, `git push`/`reset`/`clean`/`checkout --`/`commit`, `curl`/`wget`/`iwr`, a pipe into a shell or `iex`, `sudo`, `chmod`, `npm install`-style downloads, a shell inside the shell, any command substitution | asked, in every mode but bypass: in `auto` mode it is not put to the permission check, no model is called |
| `unsure` | anything else: a program no list knows, a variable as the program, an unclosed quote, a command that names `.env`, `.ssh` or another place of secrets, a here-document | asked in `manual` mode; judged by the permission check in `auto` mode (the usual one small model call, `allow` or `ask`; a command with a network or destructive word is high-risk, so only the check's chat leg may judge it). **A command that names a place of secrets is asked about whatever the class and the mode**, by the built-in hook `builtin:secret_path_guard` (docs/HOOKS.md): no model judges it |

Ambiguity is never `safe`. An ask is answered as for any tool (once, for the turn, for the session); **a yes for the session covers every later `bash` call, risky ones included**, because standing approvals are per tool, so deny rules are what holds then. The person's own ask rule (`permissions.ask`) for `bash` beats the read-only pass. A command whose `workdir` is inside a folder given with **`full`** access runs without asking, as a write does there (`unasked`; deny rules still win); with no `workdir` the session's own folder is meant, whose access is not read, so it is classified like any command. The permission mode `bypass_permissions` runs everything, `autonomous` asks nothing. A CLI harness (Claude Code, Codex, Pi) is served the tool over the local MCP endpoint like every tool of ours and asks for it each call through its approval route (the read-only pass is the in-process loop's); a coding turn also keeps the CLI's own shell, whose commands the command rules still screen.

`current_time(timezone)` follows the clock seam when listed. `bash` is built when listed or by default; the shell is chosen once, when the row is applied.

**A working folder per session.** `bash` and the file tools resolve their folder on every call from the session that made it: `<base>/<session id>` (the id is stable, a title is not), made on the first tool call that reaches it, so nothing is created until a tool needs it. A call outside a session works in `<base>/shared`. The base is, first that is set: the per-session override hook (`sessionWorkspaces({ override })` in `packages/agent/src/tools/Workspaces.ts`, a function `(context) => base | undefined`; no session setting feeds it yet), the row's `workspaces` option (a folder, or `{ base }`; the host's `workspaces` option fills it for a row that names neither it nor `root`; `--workspaces <dir>` of the API program), the environment variable `AGENT_HARNESS_WORKSPACES_DIR`, else `workspaces` in the working directory. A row with `root: <dir>` keeps the library's form: one fixed folder for every session, never created. In a program, `builtinTools(root)` takes a folder or a resolver `(context: ToolCallContext) => absolute folder` (`ToolCallContext`: `conversationId`, `sessionId`, `caller`); a tool function is given the call's `conversationId` and `caller` in its `AiToolContext`.

**A session's own folder, and its project.** `sessionWorkspaces({ folder })` takes a hook `(context) => absolute folder | undefined` that wins over `<base>/<session id>`: the folder is then the working folder itself (a session bound to a project works in the project's folder, or in one of its workspaces; docs/PROJECTS.md). `projectFolder({ projectRoot, workspace })` picks it: the root when `workspace` is null, else `<root>/workspaces/<workspace>`; a workspace that is not a plain name (a separator, `..`, a leading dot) or that resolves outside `<root>/workspaces` throws. The tools row takes the two hooks as programmatic options (`sessionFolder`, and `sessionFolders`: the folders a session may reach besides its own, such as its project's repos, each with an `ask` or `full` access), set by the host and not from yaml. `WorkspaceFolders` is `(context?) => folders`, so the folders are per session; a chat session's tools merge the session's folders with the chat's own list ("Folders you add"), de-duplicated by path, the session's entry winning. One resolver, `sessionReach` (`packages/agent/src/tools/SessionReach.ts`, a pure function of its inputs), says what a session reaches: a session bound to a project (`projectBound(context)`) reaches only `sessionFolders` (its project's repos and reference folders), unchanged; a chat reaches its own list, and its project's repos too when its project folders switch is on. The file tools, `bash`, the file tree, the terminals, the git folders and the `folders` key of the `system_reminder` note all read it; with no session it is empty, never the library. `unasked` reads the folders of the call's own session (`IToolEntry.unasked` is given `{ allow, conversationId }`), so a `full` access of a session folder is honoured there, and a chat's `full` folder never makes a write unasked in a project session. The guard below is unchanged: only the folders it is given differ.

**The guard (file tools).** Every path (`..`, an absolute path, a drive path or a UNC path on Windows, a link that points out) is resolved with its links followed and refused as `outside_root` when it is not inside the folder; the message names the folder. The absolute path of the folder itself is accepted. `grep` and `glob` walk the folder without following a link.

**Folders you add.** A person can give the tools (`bash` as a `workdir`, the file tools as paths) more folders than the session's own (the Folders dialog of a chat, the Folders tab of the app's settings, the "+" menu's Add folder…). There are two lists. **The library** is a small file (`{ "folders": [{ "path", "access" }] }`, `workspace.folders.*`, operator only for `full`) that the host names in its `workspaceFolders` option and fills into the `foldersFile` option of the built-in tools row that sets neither `foldersFile` nor `root` (`rowsWithFolders`); the tools and the host hold the same store of it (`workspaceFolderStore`). It is the **Global** scope: the folders every new chat starts with. **A chat's list** is kept per chat in the table `session_folders` (`session_id`, `path`, `access`, `position`, `created_at`; one row per folder, the path unique per session without regard to case) with `session_folder_prefs` (`session_id`, `project_folders_enabled`, `seeded_at`), both removed with the session. A new chat gets a **copy** of the library once (the first read or write of its list makes it and sets `seeded_at`; two first calls make one copy), so a later change of the library does not change a chat that exists; a chat that existed before this change takes its copy the same way on its first read (a lazy copy). The methods are `session.folders.list`, `add`, `remove`, `set_access` and `set_project_folders` (`SessionFolderMethod`, `packages/core/src/SessionFolders.ts`). **Add folder has a scope** (`FolderScope`): `chat` (the default) writes this chat's list only; `global` writes the library and this chat's list. `remove` and `set_access` with `global` act on the library only (the chats keep their copies); with `chat` on this chat's list only. Each row of the list has an `origin` (`FolderOrigin`): `global` when the path is also in the library, else `chat`. **The project folders switch** (`session.folders.set_project_folders`, the flag `project_folders_enabled`) is per chat and off by default: on, the chat also reaches the repos of its project, each with `ask`, and they are not copied into the list; a chat names a project through its parent session's project binding, so a chat without one gets nothing from the switch. A change publishes `session.folders_changed` (a chat's list or flag) or `workspace.folders_changed` (the library) on the bus. The host reads each chat's resolved reach into a map every turn and after a `session.folders.*` change, because the tools resolve their folders without waiting. A session bound to a project is unchanged: it reaches only its project's repos and reference folders, and its `folders` key of the `system_reminder` note lists no chat folder (the repos are in the project note); the switch exists for a chat only. In a given folder the guard is the same: an absolute path inside it is fine (a relative path still means the session's folder), `..` and links that point out are refused as `outside_root`, and keys and credentials (`.env`, `.ssh`, `*.pem` ...) stay unreadable, the secret check being made on the path below the given folder. A folder to give must exist, must not be a whole drive and must not hold keys by its name. **Access** is `ask` (the default: a write or an edit asks first, as in the session's own folder, and the person may allow it once, for the turn or for the session) or `full` (a write or an edit whose `path` is inside it runs without asking: `IToolEntry.unasked`, asked of the tool by the approval node through every runtime that wraps it, `IAiToolRuntime.unasked`; a deny rule still wins). Reads never ask. `full` is an operator's to give, as running a session without asking is (`workspace_folder_forbidden`), in both scopes. **Adding a folder makes no project, and a project's repos are not in this list.** `workspace.folders.add` stores the folder and answers `{ path, access }`; `workspace.folders.list` lists only what a person gave, and the Project column of the old list is gone. Adding or removing a repo of a project, or removing a project, never changes this list (a repo stays in `project_repos`), and removing a folder touches this list only. One time, when the host opens, a cleanup removes from the library what the earlier version wrote for project repos: a library path is removed only when a project repo holds the same path and its access is `ask` (the library cannot tell such a path from one added by hand), the removed paths are listed in the host log, and a marker `library_cleaned: true` in the file stops a second run. A failure skips the cleanup and leaves the marker unset.

**The model is told its folder.** While a tool that works in the folder is enabled for the turn (`bash` or a file tool), the system text carries a piece named `workspace` (an inline skill the host builds per turn). With `bash` the host also asks the tool's registry entry for its shell (`IToolEntry.shell`) and says: "Your working folder is <absolute path>. Commands run there (shell: PowerShell 7 (`pwsh`) on Windows). Folders you may also use ...", and that a `workdir` outside the allowed folders is refused; with only file tools it says "Your working folder for this session is <absolute path>. File tools take paths relative to it." and that outside it only the folders of a `folders` key of the `system_reminder` note are reachable. The folders a person gave are one list for every session, so they are **not** in the system text (a change there would make every session's request cold): the host hands the agent a turn note (`foldersNote`, `packages/agent/src/TurnNote.ts`), the `folders` key of the leading reminder part of the turn's user message listing each path with `writes ask first` or `writes run without asking` (`commands that change things ask first` or `run without asking` when the shell is the tool). It is written on the first turn that has folders and whenever the list or an access changes (an empty list after a told one says so), and it is stored with the message, so later turns replay it unchanged. The context meter lists the `workspace` piece by that name. A client reads the path with `sessions.workspace.get` (docs/PROTOCOL.md): `{ path, exists }`, for the session's owner. Clients hide every leading note, not only this one (docs/AGENT_SESSIONS.md).

**`move_file`.** Moves or renames a file or a folder, creating the destination's folders (`packages/agent/src/tools/MoveFile.ts`). The source must exist (`not_found`) and the destination must not (`exists`): nothing is ever replaced, so a move cannot lose a file. Both paths go through the same guard as every file tool (`outside_root`), neither may be a place of keys and credentials (`secret_path`), a folder is not moved into itself (`into_itself`), and the working folder or a given folder is not moved itself (`is_root`). Across two drives the item is copied and then removed. It answers `moved <from> to <to>`. This is what organizing a folder is made of: the model lists it, makes the subfolders by moving files into them, and none is lost.

**Inspecting a tool.** `tools.get` (host `getTool`) gives one tool in full: its input schema (a JSON Schema, as the model is given it) and, for a tool that declares one, its result schema: an MCP server's `outputSchema` is carried on the tool's spec (`AiToolSpec.outputSchema`, never sent to a model) and on its registry entry (`IToolEntry.outputSchema`); the built-in tools return text and have none. `skills.get` (host `getSkill`) gives a skill's instructions. The app opens both from its lists (docs/APP.md, "Inspecting").

**`file_write` op `edit`.** Replaces text in an existing UTF-8 file. The file must exist (`not_found`: use op `write`), be text with no NUL (`not_text`) and at most 2,000,000 bytes (`too_large`). `old_text` is not empty (`empty_old_text`) and differs from `new_text` (`no_change`), which may be empty to delete. It must occur exactly once (`no_match` with a hint; `ambiguous` with the count, asking for more context) unless `replace_all` is true. A file that uses CRLF throughout is matched and written in CRLF whatever the model typed; a byte order mark and the trailing newline are kept; the write is atomic (a temporary file in the folder, renamed over the file). It answers `edited <path>: <n> replacement(s)` and a short diff-like preview (the first three changes, at most 1,500 characters).

**`glob` and `grep`.** `glob(pattern, path)` lists files (not folders) whose path below `path` matches the glob (`*`: any run but `/`; `**`: any run, and `**/` also matches no folder; `?`; `{a,b}`), as paths relative to the working folder, sorted by name (case-blind), at most 500, ending with `(truncated: 500 of N matches shown)` when there are more. `grep(pattern, ...)` searches file text with a JavaScript regular expression: `path` is a subfolder or one file, `glob` filters by name (a glob with a `/` is matched against the path below `path`), `context_lines` 0 to 5, `max_results` default 100 and at most 500, and `output` is `content` (`path:line:text`, context lines as `path-line-text`, `--` between groups), `files` or `count`. Both skip `node_modules`, `.git`, `bin`, `obj`, `dist` and the like below the starting path (a `path` that is one of them, or inside one, is searched), and walk at most 20,000 files. `grep` also skips secret files, binary files (a NUL byte, or not UTF-8) and files over 1,000,000 bytes (counted in a note), cuts a line at 300 characters (noted), and stops after 5 seconds with the partial result and `timed_out`. The patterns compile through `core/PatternSearch.ts`, the compilers the history search uses (`GLOB_MAX` and `GREP_MAX_PATTERN` 200 characters; `pattern_too_long`, `bad_pattern`); a pattern that repeats a repeated group, `(a+)+`, is refused as `bad_pattern`. One match in progress cannot be interrupted, so the time is checked between lines and a line is matched over at most 5,000 characters; the history search, which runs its patterns in a worker, is the stronger bound.

## The issue tools: `issues`

The `issues` plugin (`plugins/tools/src/Issues.ts`, off by default) registers the three issue tools `issue_read`, `issue_write` and `issue_review` once (`docs/ISSUES.md`). Options: `tenant` (left out: the `tenant` seam's), `timeoutSeconds` (10) and `prefix`. It reads the `storage` seam and the `access` seam at each call. An agent uses the tools by listing them in `tools.enabled`.

```yaml
  - id: issues
    module: ./plugins/tools/src/Issues.ts
    options: { tenant: default }
```

### The bundled plugin `issue-gate`

`issue-gate` (`plugins/issue-gate`, module `@agent-harness/plugin-issue-gate/IssueGate`) is the proof of `hooks_gate` with read-only host lookups (docs/PLUGIN_CAPABILITIES.md, "Proof: issue-gate"): a `pre_tool_use` gate on the catalog assignments that blocks an assignment whose `issue` is unknown or closed. It was a built-in hook of the host and is now an ordinary plugin hook; a host built without this row has no issue-first guard. The plugin also declares `delegate_options` and supplies the `issue` and `task_folder` arguments of the catalog assignments of a project chat (docs/PLUGIN_CAPABILITIES.md, "Delegate options (r1)"). With no `issue-gate` row the host has no such argument.

```yaml
  - id: issue-gate
    module: "@agent-harness/plugin-issue-gate/IssueGate"
```

The proof plugins `capability-sample` and `capability-sample-probe` (`plugins/capability-sample`, rows `enabled: false`) show one plugin that uses the hooks, data, turn-tools and plugin-events seams with exact declared capabilities, and one that is refused what it did not declare (docs/PLUGIN_CAPABILITIES.md, "Proof: the capability sample").

## Known limits

- Hot reload of plugin **code** is the reloader's, for file rows. A row on the loader path (`cordis:<name>`, a package) is
  imported once and Bun caches it: `replace` re-applies the same code.
- Provenance names the plugin **row** and bundle hash of the entry that was registered at the call. A sub-agent's own tools and the
  agent's own tools (not in the registry) have no plugin and are recorded as "the agent's own". A bundle hash is only known for rows
  mounted from a file; a row on the loader path has a plugin id and no hash.
- The provenance archive and the session trace store are directories next to the database, not tables: a session is explainable from
  stored data only while those directories are kept with the database.
- Host code (the `@agent-harness/*` packages) is shared and not reloaded by a swap; a change there needs a restart. A helper shared by several
  plugins lives in a plugin package (`@agent-harness/plugin-models/Entry`, used by the providers) and is imported by package name: the
  bundle leaves it external (`@agent-harness/*` is external by default), so every plugin shares one instance, one module state and
  one class identity, and `instanceof` holds (tested: `HarnessRouteError`). Two caveats: such a module is host code, not reloaded
  by a swap (a change needs a restart); and a plugin that wants a helper of its own package shared must import it by that package's
  name (`@agent-harness/plugin-tools/Runtime` from `plugin-tools/src/Builtin.ts`), because a relative import inside the package is
  bundled as a private copy.
- A file row that was never mounted successfully is not watched.
- Plugins are full-trust in-process code. Nothing here stops one plugin from unmounting another's service. See [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md) for the capability and trust model.
- The reload measurements (docs/RELOAD.md) were taken on Windows only; the swap itself is portable but the figures are not.
- Install with plain `bun install`: each package declares its own dependencies (including `@smithy/types`, which `agent` imports), so the isolated linker works; the kernel is one copy that plugins `require` through the host (`docs/PACKAGES.md`).

## The prompts plugin

`plugins/prompts/src/Directory.ts` (row `prompts` in `config/plugins.yaml`) puts the prompts of `config/prompts/<prompt id>.md`
into the `prompts` registry (`Registry<IPromptEntry>`, keyed by prompt id: `op_`, the aspect and the operation in snake_case, so `op_title_generate`,
`op_summaries_session`, `op_summaries_session_update`, `op_summaries_turn`, `op_memory_extract`, `op_memory_recall`, `op_memory_resolve`,
`op_decisions_classify`, `op_decisions_decide`, `op_catalogue_select`, and `op_decide`, which `permission.check` names as its prompt; the table is in docs/CONFIGURATION.md). A file whose name lacks the `op_` prefix is refused, naming the file it should be. The file format, the parameters of each
operation, and the refusal rules are in `config/prompts/README.md`; `config/prompts/examples/` holds the built-in texts
(generated by `bun examples/ExportPrompts.ts`).

- **Options:** `directory` (the folder; top level only, `README.md` skipped) and `prompts`, inline prompts by prompt id: text, or
  `{description, parameters, template}`. The inline prompts sit under the folder: when both name one operation, **the folder wins**.
- **Live:** the plugin watches the folder while the kernel watches (`kernel.watch()`), or always with `watch: true` (the desktop app's engine never calls `kernel.watch()`, so its row says `watch: true`, as the commands and agents rows do); an edit, an addition or a removal reaches the next operation call with no restart. A write through `prompts.set` or `prompts.reset` also re-reads the folder at once (the `promptsFiles` service), without waiting for a watcher.
- **The user's folder:** the host's `promptsDir` option (`AGENT_HARNESS_PROMPTS_DIR`, `--prompts`; the app sets it to `<app data>/prompts`) is the `directory` of every `plugin-prompts/Directory` row that names none, and the host makes the folder. `apps/agent-harness-api/resources/plugins.desktop.yaml` has such a row (`options: { watch: true }`).
- **Options** (continued): `watch` (follow the folder whether or not the kernel watches; default false). A
  file that does not parse, names an unknown operation or declares other parameters than the operation fills is refused
  (console, and the `prompts/refused` event with `{operation, source, message}`) and the previous prompt for that operation stays;
  a removed file falls back to the inline prompt, then to the built-in. Unmounting removes every entry it registered.
- **Precedence**, decided once in `packages/agent/src/prompts/Source.ts` (`IPromptSource`, `withSourcePrompt`): a session type's
  `prompt` setting for the operation, then the `prompts` registry, then the built-in default. `registryAgent` gives the agent a
  source over the registry (`registryPromptSource`), read at each call. The preamble and the answer's schema are still added by
  `systemOf`. A prompt that declares no parameters is plain text, except that a file for an operation with required
  parameters that uses none of them is refused unless its front matter says `plain: true`. `op_summaries_session_update` is the update
  rule of the summary (plain text, no parameters), read when a previous summary exists.
- **Outside an agent:** the session side asks the same source through `SessionEnv.prompts` (an `IPromptSource`, optional; a host
  passes `registryPromptSource(ctx)`): the `memory.resolve` call, and the title, facts and turn summary a turn with no graph has
  made after it (`services/SessionSideCalls.ts`). The agent's permission check (auto mode) is the `permission.check` operation and takes `op_decide`.

## Agents: the `agents` registry and `agents-directory`

`agents-directory` (`@agent-harness/plugin-agents/Directory`, package `plugin-agents`) reads `*.agent.yaml` files (docs/AGENTS.md) into the `agents` registry. Options: `shipped` (the agents of `config/agents/`, embedded: `agha`), `user` (a folder; default `AGENT_HARNESS_AGENTS_DIR`), `projects` (project folders; the `.agent-harness/agents` of each is read), `bundles` (bundle name to folder; ids `<bundle>:<slug>`), `watch` (follow the folders though the kernel does not) and `create` (make the user folder). A file may use the keys `delegates`, `deny_commands` and `shell_profile` (docs/AGENTS.md). It is a directory plugin on `LastGoodSet`: a bad file is refused (`agents/refused`, naming the keys) and its last good version keeps serving; a name shadowed by a higher scope, or a file named for another slug, is `agents/warned`. The row is in `config/plugins.yaml`, `apps/agent-harness-api/resources/plugins.desktop.yaml` and `config/plugins.consumer.yaml`.

## UI contributions: the `ui` registry and `ui-directory`

A plugin can put entries in the desktop app's slots (docs/specs/UI_SLOTS.md; how the app shows them is in docs/APP.md, "Slots"). An entry is data, never code: a manifest the app interprets.

```ts
definePlugin({
  name: "acme-ui",
  inject: ["ui"],
  apply(ctx) {
    ctx.ui.register("pin", { manifest: { slot: "chat.turn.assistant.actions", order: 10, kind: "button", label: "Pin",
      action: { type: "command", name: "pin", args: { turn: "${turn.id}" } } } }, ctx);
  },
});
```

- **Checked on registration.** `ctx.ui.register(id, { manifest }, ctx)` runs the protocol's validator (`uiEntryProblems`, `packages/protocol/src/wire/Ui.ts`: the slot, the kind the slot takes, the fields, the bindings of the slot, the limits) and throws `InvalidUiEntryError` naming the id and every reason; the plugin then fails to mount.
- **Owned by the plugin row.** The local id is stored as `<row id>/<id>` (the row id lower-cased, anything outside `a-z0-9_-` made `-`), so two plugins may use one local id. Unmounting or reloading the plugin removes its entries; every change emits `registry/changed` with `registry: "ui"`.
- **Slots exist by declaration.** A slot is real only if the tables of `packages/protocol/src/wire/Ui.ts` name it (`UiSlotId`, with `UI_SLOT_KINDS`, `UI_SLOT_SINCE`, `UI_SLOT_BINDINGS`, `UI_SLOT_CARDINALITY`, `UI_SLOT_SCOPE`, `UI_SLOT_PRIORITY` and `UI_SLOT_REPLACEABLE` beside it). An entry for any other slot is refused at registration with a message that names the plugin and the slot and lists the nearest valid ids. A `one` slot takes a single entry per cell (the slot, and its key, at one `priority`; lower wins, default 0): a second entry at the same priority is refused at registration, naming both ids, and a different priority shadows. `chat.composer` is the one `one` slot; it, `app.nav.item`, `settings.tab` and `app.palette.item` are `replaceable` (`replaces`, `hidden`; never the protected built-ins).
- **Contract 4** (`UI_CONTRACT = 4`, add-only; the shapes are in docs/specs/UI_SLOTS.md, "Contract 4"): the slots `app.sidebar.right`, `app.floating`, `chat.composer` and `app.palette.item`; the kinds `screen` and `command` and the blocks `list`, `stat` and `tabs`; a `source` on `table`, `key_value`, `list` and `stat` that names a read-only method of `UI_DATA_METHODS` (`sessions.list`, `projects.list`, `plugins.list`, `skills.list`, `tools.list`, `commands.list`, `files.tree`; any other is refused naming the method); the actions `navigate` and typed `params` on a command; the entry fields `priority`, `hidden`, `place`, `after` and `replaces`.
  In plain words, the three surfaces a plugin can add to the window: **the right sidebar** (`app.sidebar.right`, a column on the right edge beside every chat and every screen with a project; each `panel` entry is a tab; the person opens, closes and resizes it and the app keeps that), **a floating widget** (`app.floating`, a `panel` that floats above every screen and stays when the person moves between screens; the person drags it and the app keeps the place, `default_position` only says where it first opens), and **the composer** (`chat.composer`, a `panel` shown in place of the message box when no other entry has a lower `priority`; if it fails, shows nothing or is removed, the built-in message box returns). Nothing of this changes the window while no plugin uses it. The approval card, Send and Stop are protected and never replaceable.
  `files.tree` is the read-only data method a file explorer reads (`source: { method: "files.tree", params: { project_id: "${project.id}", path } }`; `session_id` instead of `project_id` for a chat; exactly one of them). Without `path` it answers the granted roots (a chat: its working folder and the folders given to the file tools; a project: its own folder, then its repos); with `path` it answers one level of that folder, folders first, then files, ignored folders left out, at most 1000 entries (`truncated` says more). It never returns file content, never lists outside a granted root (`..` and a link that points out are refused `path_not_granted`, naming the path) and a chat with no folder gets an empty list, never the disk.
- **Contract 5, 6, 7 and 8** (`UI_CONTRACT = 8`, add-only): contract 5 is the `module` kind (code modules); contract 6 adds `api.composer` (slot `chat.composer` only) and `api.chat` to the object a module receives, see docs/UI_PLUGINS.md, "The composer API (contract 6)". Contract 7 adds the slot `app.pane` (kinds `panel` and `module`): a tab of the dock, offered under "Open plugin pane" when `dock.enabled` is on, and `api.pane` for a module in it, see docs/UI_PLUGINS.md, "Plugin panes (contract 7)". Contract 8 lets an `app.pane` entry declare `replaces` (`chat`, `terminal`, `browser` or `tasks`) so the dock draws the plugin's component for that built-in pane kind, see docs/UI_PLUGINS.md, "Replacing a built-in pane (contract 8)". The entry fields and slots of contract 4 are unchanged.
- **The slot catalogue** is `ui.slots.list` (any caller): `{ contract, slots }`, one row per slot with `id`, `since`, `kinds`, `bindings`, `cardinality`, `scope` (`app`, `chat` or `settings`), `context` (the facts a `when` may test) and `replaceable`. It is built by `uiSlotCatalog()` from the tables, never written by hand. The app's mirror of the slot ids, kinds, contracts and cardinality is generated from the same tables (`bun run gen:ui-mirror` writes `apps/agent-harness-app/src/slots/Mirror.generated.ts`; `tests/protocol/UiMirror.test.ts` fails when it is stale).
- **Served by `ui.contributions.list`** (`host.listUi(holds)`): the entries as written (keys verbatim), left out when `requires.contract` is above the host's `UI_CONTRACT` or `requires.scope` names a scope the token does not hold, with a `revision` (a hash of the served set), the `contract`, a `manifestVersion` (the shape of the result, 1), `owners` (`{ owner, rev }` per owner with served entries: `rev` is a hash of that owner's entries and moves only when they do) and `refusals` (`{ owner, path, message }` for every manifest file refused now; a fixed file leaves the list).
- **`ui-directory`** (`@agent-harness/plugin-ui/Directory`, option `directory` or `directories`) reads the `*.json`, `*.yaml` and `*.yml` files of a folder (for example `config/ui/`): each file is one object or a list of objects, every one with an `id` and the fields of a manifest entry. A file is good or refused as a whole. While the kernel watches, an edit is applied in place, a file that no longer reads is refused (`ui/refused`, its last good entries stay), a deleted file's entries go, and an id used by two files belongs to the first by name. The owner is the row's id (for example `config-ui`). Options: `create` makes a missing folder (otherwise a configured missing folder is an error), `watch` follows the folder with the plugin's own debounced watcher even when the kernel does not watch (the desktop engine never does). With no `directory` the folder is read from the environment variable `AGENT_HARNESS_UI_DIR` (`UI_DIR_ENV`); with neither, the plugin mounts and reads nothing. The files refused now are kept in the registry (`ui.refusals()`, cleared when the plugin unmounts) and served in `refusals`; a change of that list emits `registry/changed` with kind `changed`. Mount it with `{ id: config-ui, module: "@agent-harness/plugin-ui/Directory", options: { directory: config/ui } }`.
- **Origin and safe mode.** `ui-directory` registers its entries with `origin: "user"` (`IUiEntry.origin`), and with the environment variable `AGENT_HARNESS_SAFE_MODE=1` (`SAFE_MODE_ENV`) it and `ui-plugins` register nothing. `ui.contributions.list { safe: true }` serves only entries without that origin. Safe mode is no longer UI-plugins-only: with the same variable the kernel mounts bundled plugins only and refuses the rest with `capability_denied`. The operator methods `plugins.kill` (one plugin), `plugins.safe_mode.set` and `plugins.kill_all.set` (scope `config:admin`) sit beside `plugins.grants.approve|deny|revoke`; see [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md), "Audit, safe mode and kill (w6)".
- **`ui-plugins`** (`@agent-harness/plugin-ui/Plugins`, options `directory`, `create`, `watch`, `hostVersion`; the folder defaults to `AGENT_HARNESS_UI_PLUGINS_DIR`) reads one folder per plugin, written by the installer (`plugins/ui/src/Store.ts`, docs/specs/UI_PLUGINS_PLAN.md 4.1, 6.4, 6.5):

  ```
  <root>/<plugin_id>/
    ui.plugin.json   { id, name, version, contract, manifestVersion: 1, engines?: { harness }, source: local|workspace, integrity, entries: [ { id: "<plugin_id>.<entry>", ...UiEntry } ] }
    CHANGELOG.md
    .status          { status: preview|active|disabled|failed, accepted_risk?, last_error }
  ```

  Entries are registered as `<row id>/<plugin_id>.<entry id>` with `origin: "user"` and `status` (`preview` entries are served only to `include_preview`). A `disabled` or `failed` plugin registers nothing. A plugin whose manifest is invalid, that is incompatible, or whose `integrity` (sha256 of its sorted files, the manifest without its own `integrity` field) no longer matches is refused: named in the refusals (`plugin "<id>": ...`) while its last good entries keep serving. The wire shapes, tool names and the manifest schema are in `packages/protocol/src/wire/UiPlugin.ts`.
- **Install is contained.** `installPlugin` validates before it writes (layout, ids, entries, paths inside the folder, no symlink, size limits), refuses an incompatible plugin (a `contract` above the host's, an `engines.harness` range that excludes the running version, an unknown `requires.scope`) with `{ code: "incompatible", unmet }` and writes nothing, unless `accept_risk` names exactly this `{ plugin, version, host }` (recorded in `.status` and in the version snapshot, never inherited by another version or host). It copies, validates the copy with its integrity, and swaps it in; a failure leaves the previous version.
- **Terminal access.** A plugin pane may call `terminals.*` only when its entry declares `requires.scope` with `terminals:run` (to open, type into and close terminals) or `terminals:read` (to list and watch them); `ui.contributions.list` leaves out an entry whose scope the token does not hold, and the install gate names the scope in `unmet` so the person sees that the plugin asks for a shell. A terminal is a shell: an agent session token never holds `terminals:run` without a human approval (docs/PROTOCOL.md, "Terminals").
- **Versions.** The kind `ui_plugin` of `document_versions` (key: the plugin id; content: the manifest, every file's text, the status) is restored by `versions.restore` through the same install path; `ui-plugins` registers the applier.
