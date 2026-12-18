# Core and community plugins, step cc0: can the marketplace install an engine plugin?

Status: Investigation, done 2026-12-18. Read only: no code changed, no test run. Plan: [2026-12-18-core-community-plugins-plan.md](../2026-12-18-core-community-plugins-plan.md), sections 3, 4 (D1) and steps cc0, cc4.

## Short answer

No. The marketplace installs bundles of skills, commands and agents from a git clone. It never fetches a release asset, never reads `plugin.json` at the repo root, and never mounts engine code (`definePlugin`). The kernel can already mount a plugin from a file path with the trust tier `marketplace`. The missing part is the glue: fetch, storage, a row builder in the host, a trust prompt and a restart or hot mount. About half of the trust and mount work exists. The fetch seam is easy to add.

## 1. Can the marketplace fetch a GitHub release and load it as an engine plugin?

### What exists

- **Catalogue and git fetch.** A marketplace is a folder or git repo with `.claude-plugin/marketplace.json` (`packages/plugin-marketplace/src/Store.ts:14`, `:73`). A plugin entry has a source: local path, `github`, `url`, `git-subdir` or `npm` (`Store.ts:57-65`). `npm` is refused (`Store.ts:418-420`).
- **Fetch is `git clone`.** `materialize` (`Store.ts:404-441`) runs `git clone --depth 1` (or a `--branch`, or a `checkout --detach <sha>`), copies the folder without `.git`, and returns the commit. A `sha` pin is checked (`PinMismatch`, `Store.ts:431-433`). A policy can allow or block a source (`allowed`, `Store.ts:249-256`).
- **Trust prompt for bundles.** `fetched` (`Store.ts:450-480`) throws `needs_trust` with the source, commit and contents when `trusted` is false. The `/plugin:install` command asks the person first (`Marketplace.ts:115-118`, `confirm: true`). The host method `marketplace.add` carries a `trusted` flag (`packages/host/src/methods/Marketplace.ts:20`, `:66-72`).
- **Storage.** An install is moved to `<stateDir>/cache/plugins/<marketplace>/<plugin>/<key>` (`Store.ts:493-512`, `installedList` at `:606-614`). State files per scope (user, project, local) hold version, key, commit, `enabled`, `source`.
- **Load path of bundles.** The `bundles-directory` plugin reads `enabledBundleFolders` (`packages/plugin-marketplace/src/Bundles.ts:55`) and registers skills, commands and agents. It re-reads on `marketplace/changed` (`Bundles.ts:20`, `:41`). `readManifest` reads only `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` (`Bundle.ts:27`, `:90-93`). It has no field for an engine entry file. `bundleContents` counts scripts but does not run them (`Bundle.ts:325-345`).
- **Kernel can mount engine code from a file.** `Kernel.mount(row)` mounts a row at run time (`packages/kernel/src/Boot.ts:645-658`). A row whose `module` is an absolute path to an existing file is a "file row" (`fileOf`, `Boot.ts:446-466`; `start`, `Boot.ts:894-921`). The reloader bundles it with `Bun.build` and evaluates it (`packages/kernel/src/reload/Bundle.ts:59-70`). The default export is read as `definePlugin` output (`declare`, `Boot.ts:325-331`). A JavaScript entry works as long as the path exists (the candidate loop in `fileOf` tries the exact path first).
- **Trust from the row source.** `RowSource` is `marketplace` or `agent` (`packages/kernel/src/Trust.ts:8`). `trustFromSource` maps `marketplace` to `PluginTrust.Marketplace` (`Trust.ts:13-24`). The plugins row schema accepts `source` (`packages/kernel/src/Config.ts:32`). `trustOf` uses it (`Boot.ts:337-345`). Capability rules for the tier are in `CAPABILITY_POLICY` (`Trust.ts:55-80`): for example `native`, `fs`, `network` are `worker_only` for `marketplace`, and `replace_prompt` needs an operator allow. A non-bundled plugin is also stopped by safe mode and the global kill (`Boot.ts:896-906`).

### What is missing

| Part | State |
|---|---|
| Fetch of a GitHub release asset (`plugin.json` + entry js) | Missing. There is no `fetch` in `plugin-marketplace/src` (only the word in comments). Only `git clone` exists, through the sync `GitRunner` (`Store.ts:111`). |
| Release asset layout | Missing. The plan sets it in cc6 (`plugin.json` + entry + optional `styles.css`). `Bundle.ts` knows another `plugin.json` (inside `.claude-plugin/`), which is a different file with a different job. Do not mix them. |
| Storage of an engine plugin | Partly. The cache folder and state files can hold it, but the state record has no `kind` (bundle or engine), no entry path and no asset hash. |
| Load path | Missing. Nothing turns an installed engine plugin into a `plugins` row. `enabledBundleFolders` returns bundle folders only. A host row builder must read the state and call `kernel.mount({ id, module: <abs entry>, source: "marketplace", options })`. The plugins file path (`Host.ts:1580-1611`) knows shipped rows only. |
| Trust prompt for engine code | Partly. The `needs_trust` pattern exists, but its text counts skills, commands and scripts. An engine plugin needs the capability list (from `plugin.json`, cc1) and a clear "runs code in the host" text. |
| Restart or hot load | Hot mount is possible (`Kernel.mount`, `Kernel.unmount`, `replace`). The host already mounts and unmounts rows live in `setPluginEnabled` and `resetPlugin` (`packages/host/src/methods/PluginsManage.ts`, imported at `Host.ts:92`). The overrides file only stores `enabled` for shipped rows (`PluginOverrides.ts:39-41`, `:43-66`). A marketplace row must be rebuilt from the install state at each boot, because it is not in the plugins file. |
| Grant gate | Exists. A mounted marketplace plugin starts with no grants; `plugins.grant.*` approves each capability (default closed). No new code needed. |

Verdict for question 1: the marketplace cannot install an engine plugin today. A hot mount with trust `marketplace` is feasible without a kernel change.

## 2. What builds a plugins row, and where a new source value goes

There is no code that builds a row with source `marketplace` or `agent` yet. This matches `docs/PLUGIN_CAPABILITIES.md` (the "row source" note near line 112). The pieces are:

| Layer | File and line | What it holds today |
|---|---|---|
| Kernel type | `packages/kernel/src/Trust.ts:8-11` | `RowSource` (`marketplace`, `agent`) and `PluginSource` (adds `bundled`, `path`). |
| Kernel row schema | `packages/kernel/src/Config.ts:32` | `source: z.enum([RowSource.Marketplace, RowSource.Agent])`. |
| Kernel trust | `Trust.ts:13-24`, `Boot.ts:337-345` | `source` to tier. |
| Row input type | `IPluginRowInput` (`Boot.ts`, used in `PluginOverrides.ts:10`) | Carries `source`. |
| Host row builder | `packages/host/src/Host.ts:1580-1635` (`rowsOf`, `rowsOfOptions`, `bootHarness`) | Builds shipped rows only. `source` is never set. |
| Host list | `packages/host/src/methods/Commands.ts:845-925` (`PluginListed`, `listPlugins`) | Row has `trust` from `plugin.trust` (`:920`). It has no `source` field. `origin` comes from `originOfRow` (`PluginOverrides.ts:77`), and is `builtin` or `system_modified` only. |
| Wire | `packages/protocol/src/methods/Commands.ts:152-165` (`PluginView`) | `trust` is `bundled`, `user`, `marketplace`, `self_edited`. No `source`, no `kind`, no `title`. |
| Wire origin | `packages/protocol/src/wire/PluginOrigin.ts:17-23` | `pluginOriginOf` returns `builtin`, `system_modified` or (installed UI plugins) `user`. |
| App model | `apps/agent-harness-app/src/features/settings/PluginManager.ts:8-30` | `SystemPlugin` is inferred from `plugins.list`, so a new wire field reaches it for free. `groupPlugins` uses `origin` only. |

Where a new value goes, in order:

1. **No new `RowSource` is needed for cc4.** `marketplace` already exists and gives trust `marketplace`. Do not add a value for "community": the plan derives `kind` from `trust` in one kernel function (cc1), so a new source would repeat data.
2. If a new source is wanted later (for example `url` for "Add from GitHub URL"), add it in four places: `RowSource` (`Trust.ts:8`), `PluginSource` and `trustFromSource` (`Trust.ts:11-24`), the `z.enum` in `Config.ts:32`, and the docs table in `docs/PLUGIN_CAPABILITIES.md`. Then add the same word to the `PluginView` enum if the wire shows it. The tests in `tests/kernel` that list the trust table need a row.
3. **New code for cc4:** a host function `marketplaceRows(host)` that reads the install state and returns `IPluginRowInput[]` with `source: "marketplace"`. Call it in `createHost` next to `rowsOfOptions` (`Host.ts:1609`) and after an install or uninstall through `Kernel.mount` and `unmount`.
4. `listPlugins` shows these rows with no change, because it lists the kernel snapshot. Its `origin` is wrong for them (`originOfRow` calls it `builtin`). cc1 and cc4 must decide: the `kind` field from cc1 (derived from `trust`) is the right signal for the app. Keep `origin` for the shipped switch only.
5. `PluginOverrides` keys by row id. A marketplace row must not be written to the plugins file. The overrides file can hold its `enabled` flag, but the install state already has `enabled` (`Store.ts:87`, `setEnabled` at `:563`). Use one owner: the install state.

## 3. The smallest seam for a fake fetch in tests

What exists: `IMarketplaceOptions.git?: GitRunner` (`Store.ts:137`, used at `:208`). Tests can already replace `git clone` with a function that copies a fixture folder. That covers `kind: "git"` sources. It does not cover HTTP.

What to add: one option on the store, `fetch?: FetchLike`, in `IMarketplaceOptions` (`Store.ts:131-141`), passed through `IMarketplaceOptions` of `Marketplace.ts:28-37`.

```ts
/** The subset of `fetch` the store uses: a GET that returns bytes. A test passes a map of url to body. */
export type FetchLike = (url: string, init?: { readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal }) => Promise<{ readonly ok: boolean; readonly status: number; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> }>;
```

Rules for it:

- Default is the global `fetch`. A test passes `async (url) => table[url] ?? notFound`.
- The store never touches the network in a test that passes the seam.
- A sync method cannot await. The install path (`fetched`, `materialize`) is sync today. The engine install must be `async` (new methods, see section 4); the bundle path stays sync. Do not turn the whole store async.
- Add a SHA-256 check of each asset against the catalogue or the release notes (see risks). The fake fetch then serves a body and a hash.
- A guard forbids writing the app folder name in full in tests: build it with `["agent","harness","app"].join("-")` if a test needs it. A guard also scans wire strings: put new error codes in `MarketplaceErrorCode` (`Store.ts:23-34`) and in the protocol error table (`packages/protocol/src/wire/Errors.ts:86`).

## 4. How a catalogue file fits

The plan's catalogue is a `community-plugins.json` style file: entries with `id`, `title`, `author`, `description`, `repo`.

Fit with `kind: "git"`:

- A "git" marketplace today is a cloned repo that holds `.claude-plugin/marketplace.json` (`Store.ts:261-305`, kind stored at `:79`, `:302`; pull in `updateMarketplace`, `:336-343`). The `Marketplace` kind enum for the admin is `marketplace | plugin | skills` (`Admin.ts:13`).
- The catalogue shape is different: entries are `{ id, title, author, description, repo }`, not `{ name, source, description, version }` (`CatalogueSchema`, `Store.ts:66-70`; names must match `^[a-z0-9]+(-[a-z0-9]+)*$`). The two can share the transport: add the catalogue repo with `marketplace.add` (git clone, cache, `git pull --ff-only` for refresh), then read a second file name.
- Smallest fit: add a third catalogue file name to `CATALOGUE_FILES` (`Store.ts:73`), for example `community-plugins.json`, and a second parser. `readCatalogue` returns a normalised entry list. The entry for an engine plugin carries `repo` (`owner/repo`) and the store resolves the release (`GET https://api.github.com/repos/<repo>/releases/latest`, or a tag pin) through the fetch seam.
- No new marketplace `kind` is needed for the catalogue itself. A new **plugin kind** is needed: today an installed entry is always a bundle. Add `type: "bundle" | "engine"` to the state record (`Store.ts:87`) and to `IInstalled` (`Store.ts:155`). Do not overload `MarketplaceKind` (`Admin.ts:13`): it names what the app asks about (marketplace, plugin, skills), and an engine plugin is still a `plugin`.
- Descriptions in the catalogue are text the person reads before trusting. The trust prompt must read `plugin.json` from the release, not the catalogue. The catalogue is a hint only.

Proposed method names for cc4 (host `marketplace.*` style, snake_case on the wire, camelCase in TypeScript):

| Wire method | TypeScript | Job |
|---|---|---|
| `marketplace.community.list` | `communityList(host, { query? })` | Entries of the catalogue, with install state. Read only. |
| `marketplace.community.inspect` | `communityInspect(host, { id })` | Fetch the release `plugin.json` and the entry hash. Return capabilities, version, repo, asset hash. No install. |
| `marketplace.community.install` | `communityInstall(host, { id, version?, trusted })` | Fetch, check hash, store, mount. `trusted` false gives `needs_trust` with the inspect data. |
| `marketplace.community.update_check` | `communityUpdateCheck(host)` | Compare installed versions with the latest releases. No change. |
| `marketplace.community.update` | `communityUpdate(host, { id, trusted })` | Fetch again; a new capability set needs a new approval. |
| `marketplace.community.uninstall` | `communityUninstall(host, { id })` | Unmount and remove the folder. |
| `marketplace.community.add_url` | `communityAddUrl(host, { repo })` | "Add from GitHub URL" (cc5), behind the restricted gate. |

Reuse the existing `marketplace.set_enabled` for the switch.

## Recommendation for cc4

1. **Reuse.** The kernel `Kernel.mount` with `source: "marketplace"`, `trustFromSource` and `CAPABILITY_POLICY`; the grant UI and audit; the store's state files, scopes, policy check (`allowed`) and `needs_trust` pattern; the `git` seam for the catalogue clone; the `marketplace/changed` event.
2. **Add, in this order.**
   1. cc1 first (manifest type, `kind` from `trust`). cc4 reads `plugin.json` through that parser and does not make its own.
   2. `FetchLike` option on the store and an async `EngineInstaller` (new file `packages/plugin-marketplace/src/Engine.ts`): resolve release, fetch `plugin.json` and the entry, check hash, write `<cache>/engine/<id>/<version>/`.
   3. An install state machine as an enum plus a pure reducer (AGENTS.md): `idle`, `inspecting`, `needs_trust`, `fetching`, `verifying`, `mounting`, `installed`, `failed`. Events: `inspect`, `trust_given`, `fetched`, `verified`, `mounted`, `error`, `cancel`. Cancel and a stale event after cancel return to `idle`. Tests are a table of transitions.
   4. The host row builder `marketplaceRows` and the boot call, plus the live mount after install.
   5. The `marketplace.community.*` methods, protocol schemas, error codes, catalogue rows (the protocol tests already miss four rows: do not add to that debt).
   6. `docs/PLUGINS.md`, `docs/PLUGIN_CAPABILITIES.md` ("row source" note), `docs/MARKETPLACE.md`.
3. **Keep one owner of state.** The install state file owns `enabled` for marketplace rows. Do not mirror it in the overrides file.
4. **Risks.**
   - Engine code runs in the host process. `worker_only` capabilities are refused until the worker isolation (w9) lands, so a community plugin cannot use `fs`, `network` or `native` yet. Say so in the card (cc5).
   - A release asset can change under a tag. Pin the SHA-256 of the entry in the install state and refuse a mismatch; a new version always asks again (`ask_each_version` rules exist for `self_edited`; `marketplace` uses `ask_once`, so add a re-ask on a changed bundle hash: the kernel already reports `code_changed` through `noteHash`, `Boot.ts:374`).
   - Async install versus the sync store: add new methods, do not make the old ones async.
   - A GitHub API rate limit (60 requests an hour without a token). Cache the catalogue and the latest-release answer, and fail with a clear message.
   - `Bun.build` of a downloaded file runs the build in the host. The entry must be a single prebuilt JS file (the cc6 layout). Refuse a `package.json` or imports outside the file.
   - Safe mode and the global kill already stop non-bundled plugins (`Boot.ts:896-906`). A test must cover a marketplace row under both.
   - The `origin` field is wrong for these rows (see section 2 point 4). Decide it in cc1.
   - A plugin must never set its own trust or kind: read neither from `plugin.json`.
5. **Tests (short, table driven).** The fake `FetchLike` and the `git` fake; a fixture release folder; the reducer table; one host test for mount with `source: "marketplace"` and trust `marketplace`; one for hash mismatch; one for a refused `needs_trust`. No network, no real app data folder.
6. **Do not** split core plugins into repos or add submodules (cc6, cc7).
