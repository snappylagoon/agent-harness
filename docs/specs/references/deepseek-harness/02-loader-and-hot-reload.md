# DeepSeek Harness: loader and hot reload

Source read (data only, nothing run): `references/deepseek-harness/` (abbreviated `DSH/`). Two HMR implementations exist: the vendored upstream `vendor/hmr` (small, 428 lines) and the DSH-owned `packages/boot/hmr` (1143 lines, derived from it). Paths below are relative to `DSH/`.

## 1. Config file format

Rows are a top-level YAML array (`vendor/include/README.md`, "File format"). Row type, `vendor/loader/src/config/entry.ts:298-311`:

```ts
interface EntryOptions { id: string; name: string; config?: any;
  group?: boolean|null; disabled?: boolean|null; inject?: Inject|null }
```
`isolate` and `intercept` are added in `config/isolate.ts:132-136`. Validation: `config/utils.ts:119-160` (`name` required, `group:true` requires `config` array, `disabled` is boolean or `!!js`).

- **ids**: stable, tree-local; random 8-hex if absent (`tree.ts:132-139`). Nested ids join with `:` (`tree.ts:82`, `resolve` 142). DSH patch P11 allows `:` inside explicit ids (`vendor/README.md`, P11).
- **name -> module**: a module specifier imported at runtime by `EntryTree.import` (`tree.ts:226-273`). Forms: `cordis:xyz` builtin; Windows drive path turned into a file URL; relative (`./plugins/app`) against the config file URL; bare package name (`'@deepseek-ai/dsh-session'`) via Node's internal loader `internal.import(name, baseUrl, {})` (`tree.ts:245`). Fallback without internals: a generated `.cordis/resolve.mjs` helper that calls `import.meta.resolve` in the config's package scope (`resolve.ts:396-403`).
- **groups/nesting**: `group: true`, `config` is the child row list (`group.ts:113-127`). `disabled` on a group disables all descendants (`entry.ts:380-390`).
- **`!!js`**: YAML tag parsed into `{__jsExpr}`; evaluated with `new Function('ctx','expr','with (ctx) { return eval(expr) }')` (`config/utils.ts:5-9`). Config expressions run after the entry's injected services activate, against that plugin context (`ctx.headlessStartup.task`, `bundle/headless/cordis.patch.yml:27`). `disabled: !!js "!ctx.get('profileContext')"` is re-evaluated at each mount decision (`bundle/base/cordis.patch.yml:22`).
- **Layering by id**: `vendor/include/src/patch.ts:105-181` `applyPatches`. A patch is `{insert: [...rows]}` (appended to root or to a named group) or `{id, ...overrides}`; `name` mismatch skips the patch with a warning; `config` is replaced whole, never deep-merged (`patch.ts:164-166`, restated in `bundle/base/cordis.patch.yml:6-8`). Order: base bundle, other bundle patches, then the user's `cordis.patch.yml` (profile, then home) ("last write wins per row", `bundle/base/cordis.patch.yml:1-4`; `boot/app-boot/README.md` Profiles). A `PatchIndex` records which layer owns each row and key so runtime edits write back to the right place (`patch.ts:72-93`, `include/README.md` "Patch composition").
- Include reads/writes the file with an atomic temp-file + rename and a journal that merges runtime commits with file edits; file edits win conflicts (`include/README.md`; `index.ts:552-577`).

## 2. Loader lifecycle

1. `Loader extends EntryTree` (`loader/src/index.ts:77`) is a Cordis service; `Include` (file-backed tree) is mounted as a plugin and creates an `EntryGroup` for the rows.
2. `EntryGroup.update(rows)` diffs old/new by id: create/replace the new ones, `remove` the missing ones, in parallel (`group.ts:86-104`). Each failed create is logged, siblings still start (`group.ts:97-99`).
3. `Entry._init` (`entry.ts:551-564`): import module -> `unwrapExports` (default/esModule interop, `index.ts:230-237`) -> `registry.plugin(plugin, config)` which yields a Cordis fiber stored in `entry.fiber`. Import failure is only logged (`_reportImport`, `entry.ts:526`); the entry stays without a fiber.
4. **Row changed** (`Entry.update`, `entry.ts:426-459`): options are merged, then `deepEqual` per key. Only `config` changed and the schema marks fields `volatile` -> updated in place, no remount, `loader/volatile-update` event (`entry.ts:448-452`, `466-499`). Otherwise `_patchContext` -> `fiber.update(config, true)` (`entry.ts:410-414`): that one fiber restarts with new config. `disabled` -> `fiber.dispose()` (`entry.ts:438-441`).
5. **Dependents**: not handled by the loader. Cordis `inject` does it: a plugin waits for the services it names; when a provider fiber unloads or appears, `reflect.notify` makes dependents re-check (`vendor/cordis/src/reflect.ts:357-365`, `fiber.ts:625`). Loader also keeps `ctx.reflect.notify(['loader'])` after init (`entry.ts:545-548`). Not found: explicit code that restarts dependents on config change beyond this service-availability mechanism.
6. **Failures**: no rollback of config rows. Invalid new options reject with `EntryValidationError` and dispose the entry already registered under that id (`group.ts:23-29, 50-66`). A fiber that failed stays failed until an explicit update ("Failed fibers require an explicit update", P10). File parse/validate failure on refresh: `ConfigFileError` is thrown and the running tree is kept (`include/README.md`; HMR logs it, `vendor/hmr/src/index.ts:149-150`). Not found: a "previous-good config snapshot" mechanism.
7. A plugin that disposes itself marks its row `disabled: true` and commits to the file (`loader/src/index.ts:149-195`).

## 3. HMR

**Trigger**: chokidar watcher over `root` dirs, debounced 100 ms (`vendor/hmr/src/index.ts:120-129`, config 404-421). Per changed path (lines 129-155):
- file is in the process entry's static graph ("externals", computed from `process.argv[1]`, lines 110-118) -> `loader.exit()` (full restart; the host decides what that does, default is a no-op, `loader/src/index.ts:225-227`);
- file is in Node's ESM `loadCache` -> stash, debounce, `partialReload`;
- file is an Include's config file -> `include.refresh()`;
- else emit `hmr/change`.

**Module graph**: yes. It uses Node's private `ModuleLoader.loadCache` and each `ModuleJob.linked` (`vendor/hmr/src/index.ts:30-41`, 183-188). `analyzeChanges` (197-250) marks as *accepted* every changed file and every importer of one, and as *declined* externals and files whose imports are all declined. `partialReload` (252-295): plugin entry files are atomic reload units; for each configured entry it resolves `name` -> URL and walks the entry's dependency tree (skipping declined files and `node_modules`); if any dependency is accepted the whole plugin is scheduled and its dependency set joins `accepted`.

**Cache invalidation (the key trick)**: no query strings, no vm, no custom import. It reaches into Node internals and deletes the entries (`vendor/hmr/src/index.ts:313-332`):
```ts
Map.prototype.delete.call(this.internal.loadCache, filename)
... delete require.cache[filepath]     // CJS too
```
Then it calls the normal loader import of the plugin entry (`this.ctx.loader.import(filename)` -> `internal.import`, line 347). Because every accepted module was evicted, Node re-evaluates the entry and all evicted dependencies fresh; declined modules (framework, unchanged shared ones) are still cached, so they keep their identity. Requires `--expose-internals` or `node-addon-require-builtin` to obtain `internal/modules/esm/loader` (`loader/src/internal.ts:346-383`; `vendor/hmr/src/index.ts:79-81` throws without it). The two Node loader shapes (v1 <24.12, v2 later) are detected by method presence, not version (`internal.ts:371-383`). DSH desktop starts Node with `--expose-internals` (`apps/desktop/src/host-process.ts:259`).

**Apply** (`vendor/hmr/src/index.ts:343-401`): (a) back up evicted cache entries, (b) re-import all changed plugin entries first; any throw -> `rollback()` restores caches and nothing else changed (349-352); (c) per plugin: `registry.delete(oldPlugin)` (disposes every fiber of it), then `parent.registry.plugin(newPlugin, oldFiber.rawConfig)` re-mounts in the same parent with the same config and re-attaches `fiber.entry` (354-361, 369-376); (d) if mounting throws, rollback caches, delete the new plugin, re-register the old plugin (384-397). DSH version adds: serialised queue shared with config reloads (`packages/boot/hmr/README.md` "Understand the implementation"), a content comparison (inode/size/mtime) instead of only watcher events, CommonJS `children` traversal, entry namespaces kept in `entry.moduleNamespace` (P9), per-entry removal of partially activated replacements, and "restore previous modules and plugin implementations" on failure (README). But: "A replacement that fails to import or start stays inactive until its files or dependencies are corrected; the previous version is not restored" applies to the profile-recomposition path (README, Known Limitations), while the module-replacement path restores (`packages/boot/hmr/tests/modules.spec.ts:178-190, 267`).

**Class identity and state**: not addressed explicitly. There is no state hand-off, serialization, or keep-alive marker; `instanceof` is not mentioned in the HMR code, docs, or tests (grep found no hit). What exists is structural: (1) the reload unit is the whole plugin, disposed and mounted again, so objects created by the old plugin belong to its disposed fibers; (2) shared/framework modules are declined and not re-evaluated, so classes imported from them keep identity; (3) cross-plugin communication goes through Cordis services (`ctx.xxx`), which the dependents re-resolve after the provider restarts (`reflect.notify`), so they do not hold old-class references across the boundary. State in a replaced service is lost unless the plugin persists it itself; the sole in-place mechanism is the `volatile` config path, which updates config references without remount (P8). Persistence is done in separate stores (sessions, SQLite), not by HMR. README note: "Reloading a contributing plugin can change later request prefixes; HMR does not rewrite conversation history."

## 4. What is not hot-reloadable

- Anything in the process entry's static import graph (host/kernel, Cordis, Loader, app-boot): `loader.exit()` / reported as `pending` with reason `host-module` (`boot/hmr/README.md`, `docs/subsystems/boot.md:52-60`).
- Plugins running outside a Loader entry (`unmanaged-plugin`); changes to `package.json` alone; dynamic `import()` of stale modules (importer keeps running); Workers and TSX loader threads keep their caches; packed web-worker runtime has no `loadCache` (config reload only); if module caches cannot be compared, `restartReason: 'module-comparison'`. Native modules: not found in the source.
- The host process is never restarted by HMR itself ("HMR itself does not restart the process").

## 5. Runtime

Node only: `engines.node ^24.22.3 || >=26.13.1` (`package.json:8-9`); loader supports Node 22-24 internals. No Bun support or mention was found in `vendor/loader`, `vendor/hmr`, `vendor/include`, `packages/boot/hmr`. Heavy reliance on private Node APIs (`internal/modules/esm/loader`, `Module._cache`, `_pathCache`).

## 6. Tests / docs showing intended behaviour

`packages/boot/hmr/tests/modules.spec.ts` (e.g. 178 restores old plugin on import failure; 233 dependency change reloads plugin but not framework modules; 152 consumer reactivates after provider reload), `package-reload.spec.ts`, `reconciliation.spec.ts`, `scripts/cordis-vendor-hmr-include.spec.ts` (named in `vendor/README.md` P4). These use mocked module jobs, not real Node evaluation. Docs: `packages/boot/hmr/README.md`, `vendor/{loader,hmr,include}/README.md`, `docs/subsystems/boot.md` (profile reconciliation), `docs/cordis-primer.md`.

---

## The mechanism in one paragraph

A config tree of rows (`id`, `name`, `config`, `disabled`, `!!js`) is mounted as Cordis fibers; each row imports its module by specifier and starts it as a plugin. On a source change, a watcher finds which loaded modules changed, uses Node's internal module graph to compute the set of changed modules plus their importers (accepted) minus framework modules (declined), deletes the accepted entries from Node's ESM/CJS caches, re-imports each affected plugin's entry file (which re-evaluates the evicted subgraph), then disposes the old plugin and mounts the new one with the same config in the same place. On any failure before or during mounting it restores the caches and the old plugin. Identity is preserved by the declined set; state is not carried over.

## How it compares with our measured facts

- Our "cache-busted import reloads only the entry": they avoid this by evicting the module-map entries of the whole changed subgraph, not by renaming specifiers. That is only possible because Node exposes a mutable `loadCache`. We found no equivalent in the source for Bun.
- Our "`bun --hot` makes new class identity everywhere": they get partial reload with selective identity, because only accepted modules are re-evaluated and framework/shared ones are kept. Their reload is not global.
- They never state anything about `instanceof` across versions; the design simply keeps objects of one plugin inside that plugin and exchanges data through services.

## What we would need to replicate, prioritised

1. A plugin boundary and a mount tree with dispose/restart per unit (Cordis fibers do this; our host process, M0/M1).
2. Config rows by id with whole-`config` replacement patches and a diff that restarts only the affected row (`Entry.update`, `applyPatches`). Pure data, no Node internals.
3. Atomic "import new first, swap second, restore on failure" (`vendor/hmr/src/index.ts:343-397`). Works for any import mechanism.
4. A module-graph partition: kernel/shared (never reloaded, shared identities) vs plugin subgraphs (reloaded as one unit). In Bun this needs a mechanism we do not have measured (see questions); the fallback is the bundle-per-plugin approach already in our doc (section 2.2), where the shared libraries are marked external. That reproduces their declined/accepted split with a build step instead of cache eviction.
5. An explicit list of what requires a restart, reported to the user (`pending` with a reason).
6. A volatile-config concept for values that can be updated in place.

## What we should not copy

- Reaching into runtime-private module caches and `--expose-internals`; fragile across Node versions (they carry a v1/v2 shim) and not available in Bun.
- `with(ctx){eval(expr)}` for `!!js` expressions (arbitrary code from config; fine for a local trusted profile, bad for agent-edited config).
- The 1100-line reconciliation logic (inode/mtime comparison, package-manager integration); it exists to support pnpm-installed bundles, which we do not have.
- Reliance on mocked tests to prove module reload.

## Open questions I could not answer from the source

- Whether Bun exposes anything equivalent to `loadCache` (not addressed anywhere here).
- What happens to objects still referencing a replaced plugin's classes (long-lived tasks, in-flight requests): no handling or test found.
- Whether dependents restart cleanly in a real reload when a provider is replaced, beyond the mocked test at `modules.spec.ts:152`.
- Native module behaviour on reload: not found.
- Exact semantics of failed-fiber recovery after a config error (P10 says explicit update needed; no test read).
