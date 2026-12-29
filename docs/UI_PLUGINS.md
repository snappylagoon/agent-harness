# UI plugins

A UI plugin is a folder the agent writes and a person approves. It puts entries in the desktop app's slots (docs/PLUGINS.md, "UI contributions"; the slot contract is docs/specs/UI_SLOTS.md). This page describes level 1: a manifest, data only, no code. The plan and the later levels are in docs/specs/UI_PLUGINS_PLAN.md.

## Folder layout

The live folder is `AGENT_HARNESS_UI_PLUGINS_DIR` (the app sets it to `<app data>/ui-plugins`). One folder per plugin:

```
<ui-plugins>/<plugin_id>/
  ui.plugin.json   the manifest: id, name, version, contract, manifestVersion, source, entries, integrity
  CHANGELOG.md     optional
  sdk.d.ts         written by the scaffold: the public types of @agent-harness/ui-sdk, read only by convention
  CONTRACT.md      written by the scaffold: the contract of the template's slot, read only by convention
  .status          written by the host: status, accepted risk, last error
```

Every entry id starts with `<plugin_id>.`; the registry serves it as `ui-plugins/<entry id>`. The installer writes `integrity` (a sha256 of the files); a plugin edited by hand afterwards fails its check and is refused, with the reason in the refusals of `ui.contributions.list`.

## Statuses

| Status | Meaning |
|---|---|
| `preview` | Installed, entries are served marked as a preview |
| `active` | Installed and served |
| `disabled` | Files kept, nothing served, not an error |
| `failed` | Refused: bad manifest, integrity, or incompatible; nothing served |

## The tools (plugin `ui-tools`)

There are two tools. Each takes an `op` and keeps the arguments of that op. `ui_plugin_read` only reads and asks no one. `ui_plugin_write` changes something and a person approves every call. `ui_plugin_read` op `validate` is a read op although it writes `module.js` into the plugin's own workspace folder.

| Tool and op | Access | What it does |
|---|---|---|
| `ui_plugin_write` op `scaffold` | write | Writes `<workspace>/<plugin_id>/`. Template `manifest` (default): a nav item panel and a Settings tab. Template `module`: the SDK's `templates/module` (`ui.plugin.json` for contract 5 with entry `<id>.panel`, `entry: module.js`, `requires.scope: []`; `package.json`; `src/index.tsx`). Refuses an existing folder and the live folder. A compiled sidecar has no source tree: `AGENT_HARNESS_UI_SDK_DIR` names the SDK folder it reads the template and `BuildCli.ts` from (the WebView2 specs resolve it from the workspace's `@agent-harness/ui-sdk` manifest, at `sdks/agent-harness-ui-sdk`; shipping the SDK with the installer is open) |
| `ui_plugin_read` op `docs` | read | `{ topic }`: the contract, generated from the code that enforces it, see [Self-describing tools](#self-describing-tools). Topics: `slots`, `api`, `components`, `slot:<id>`, `example:<id>` (a template name or a slot id); an unknown topic answers with `available: ...` and the closest topic |
| `ui_plugin_read` op `validate` | read | Runs the host's validator on a folder; each problem is its exact sentence. For a module (a `module` entry and a `src/index.tsx` or `src/index.ts`) it first builds `module.js` and `module.css` into the folder and typechecks the source, see [Building a module](#building-a-module) |
| `ui_plugin_write` op `install` | write | Copies a validated folder into the live folder as `preview` or `active`, records a `ui_plugin` version, answers `{application, next_step, problems}` |
| `ui_plugin_read` op `list` | read | Installed plugins: status, version, last error, refusals |
| `ui_plugin_write` op `disable` | write | Sets `disabled` |
| (app: Remove) | | `ui.plugins.remove`, not a tool: records the state, deletes the folder, records a tombstone; `ui_plugin_write` op `restore` with the version it answered puts the plugin back |
| `ui_plugin_write` op `restore` | write | Puts version N of the history back as a new version, active |
| `ui_plugin_write` op `preview` | write | Source preview, see [Source preview](#source-preview-ui_plugin_write-op-preview). It spawns processes, so a person approves every call |

Only `application: "applied"` means the change is in effect. An incompatible plugin (a contract, `engines.harness` or `requires.scope` the host lacks) answers `failed` with `refusal: { code: "incompatible", unmet }` before any file is written; a person may override it with `accept_risk` naming exactly that plugin, version and host. The agent works in its own workspace folder; `install` is the one write to the live folder. A write tool always asks, and the hook `builtin:ui_install_gate` makes an install ask a person in every permission mode.

## Self-describing tools

An agent that builds a plugin does not guess names. Three things give it the contract:

- `ui_plugin_read { op: "docs", topic }` (`plugins/ui/src/Docs.ts`) builds its text from the slot tables of the protocol (`uiSlotCatalog()`, `UI_PROTECTED_BUILTINS`), the SDK sources (the API types and `UI_SDK_COMPONENTS`) and the real template files, never from a hand-written list.
- The scaffold writes `<plugin>/sdk.d.ts` (`uiSdkDeclarations()`: the public types of the SDK in one file) and `<plugin>/CONTRACT.md` (the contract of the template's slot, its props, the protected surfaces and one worked example) into the plugin folder for every template, so an agent confined to its workspace can read them. Both are read only by convention (a header line says so) and the scaffold's answer says so. They are ordinary files of the folder: the validator accepts them, install copies them and the integrity hash covers them; `<plugin>/sdk.d.ts` is outside `src/`, so the module typecheck does not read it.
- A refusal that names an unknown member (slot, kind, field, icon, method, component) ends with `available: ...` and, when one is close, `did you mean "x"?`; the typecheck of a module prints the members of the type it rejected.

## Mounting

On the desktop (`apps/agent-harness-api/resources/plugins.desktop.yaml`): rows `ui-plugins` (`@agent-harness/plugin-ui/Plugins`, `create` and `watch`) and `ui-tools` (`@agent-harness/plugin-ui/Tools`), both in the sidecar's module map (`apps/agent-harness-api/src/Modules.ts`). Both read the folder from the option `directory` or the variable above. The authoring tools live in `plugin-ui` (not a package of their own). The shipped `builder` agent lists them in `tools.enabled`; the skill `agha-ui-plugin` (config/skills) tells the agent the flow.

## Safe mode, history and the other surfaces

- Safe mode (`AGENT_HARNESS_SAFE_MODE=1`, also the host-wide safe mode that mounts bundled plugins only: [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md)): `ui-plugins` registers nothing, and `ui.contributions.list { safe: true }` serves only what ships.
- Versions: each install records a `ui_plugin` document version (key: the plugin id; content: manifest, every file, status). `ui_plugin_write` op `restore` and `versions.restore` rewrite the folder through the install path, so every check runs again.
- Host methods: `ui.plugins.*` (validate, install, list, set status, remove, restore) and `ui.watch` (a push event when the served set changes). The CLI is `agha ui plugins` (below). See docs/specs/PROTOCOL_CATALOGUE.md.

## Authoring from the CLI (`agha ui plugins`)

The CLI ([CLI.md](CLI.md)) shares the scaffold and check helpers (`@agent-harness/plugin-ui/Scaffold`, `@agent-harness/plugin-ui/Check`) with `ui-tools`, so an extension author can scaffold, build, check and hot-swap UI plugins from the terminal:

| Command | Server needed | What it does |
|---|---|---|
| `agha ui plugins new <folder> [--id <id>] [--name <title>] [--template manifest\|module\|composer] [--install] [--active]` | no (unless `--install` or `--active`) | Stages `<folder>` atomically in `.agh-ui-new-*` and renames it into place (`ui.plugin.json`, `CHANGELOG.md`, `<plugin>/sdk.d.ts`, `<plugin>/CONTRACT.md`, plus `package.json` and `src/index.tsx` for `module` and `composer`). Derives `--id` from the folder basename and `--name` from the id when omitted; refuses an existing target or a folder inside `AGENT_HARNESS_UI_PLUGINS_DIR`. With `--install` or `--active`, builds and installs on the running host |
| `agha ui plugins check [<folder>]` | no | Defaults `<folder>` to `.`. Builds `src/index.tsx` or `src/index.ts` (when present on a module plugin) into `module.js` and `module.css` via `@agent-harness/ui-sdk/BuildCli` (resolving Bun from `AGENT_HARNESS_BUN`, the running Bun executable, or `bun`), runs TypeScript typechecking, validates the manifest and folder locally, and prints structured findings (`--json` outputs `{ ok, built, problems, findings, entries, hasModule }`) |
| `agha ui plugins validate <folder>` | yes | Builds module source when present (`--no-build` skips it) and checks the folder against the running host (`ui.plugins.validate`) |
| `agha ui plugins install <folder> [--preview\|--active] [--accept-risk <host-version>]` | yes | Builds module source when present (`--no-build` skips it) and installs into the host's live plugins folder (`preview` by default, `active` with `--active`) |
| `agha ui plugins apply [<folder>] [--preview\|--active]` | yes | Defaults `<folder>` to `.`. Builds module source when present, validates and installs on the running host, preserving `active` status when the plugin is already installed and active (`--preview` or `--active` overrides it), resealing `integrity` and publishing `ui.plugin.installed` so the running app hot-swaps `module.js` and `module.css` |
| `agha ui plugins watch [<folder>] [--preview\|--active]` | yes | Watches `ui.plugin.json` and `src/` (ignoring generated `module.js` and `module.css` build outputs), debounces edits (~150 ms), runs build and `install`, and prints timestamped status lines until stopped |
| `agha ui plugins ls`, `enable <id>`, `disable <id>`, `restore <id> <version>` | yes | Lists installed plugins, changes status, or restores a recorded `ui_plugin` version |

## Code modules (contract 5)

**Composer panels (contract 9).** Add a `module` entry in `chat.composer.context_menu` with `requires.contract` set to `9`, and declare `contract: 9` on the manifest. The entry's `title` becomes a button above the composer. Selecting it loads the module in the same anchored panel as Council, in both an open chat and **New session**. The module can read and update the draft through `api.composer`. Its `sessionId` is `null` until a chat is created. Existing Markdown, table, key-value, and button contributions continue to appear in saved chats. A panel is hidden, not closed, while its chat is not on screen: the module keeps its state, and React runs its effects again when the chat returns.

A plugin that needs more than manifest entries ships a code module: a built ES module that renders React inside the app. This is the third level of [specs/UI_PLUGINS_PLAN.md](specs/UI_PLUGINS_PLAN.md) (L3). The module runs in the app's own page, in the same realm as the app ([Limits](#limits-of-code-modules)).

**The `module` kind.** An entry `{ kind: "module", title, entry, css?, export?, icon?, requires? }`: `title` is the tab title and aria label, `entry` is the path of the built `.js` file inside the plugin folder (relative, no `..`, no leading slash, at most 120 characters), `css` an optional `.css` path under the same rules, `export` the name to render (default `default`), and `requires.host_api` an optional integer. The kind needs contract 5: an entry with `requires.contract` below 5 is refused, and a manifest whose `contract` is above the host's is not installed. Slots that take it: `app.nav.item` (a screen at `/x/<id>`), `settings.tab`, `app.sidebar.right`, `app.floating` (with `default_position` and `width`), `chat.composer` and `chat.aside`. The slots keep their own contract numbers. An entry from a `config/ui/` folder has no module files, so a module there is refused ("module entries belong to an installed UI plugin").

**What `ui.contributions.list` serves.** A module entry carries `module: { plugin, file, css?, hash }`; `hash` is the first 16 hex characters of the sha256 of the module file, recomputed when the folder changes (so the owner's `rev` changes and the app loads the new file).

**Delivery.** The Tauri shell registers the custom scheme `agh-ui` (`src-tauri/src/lib.rs`). The app builds `<origin>/<plugin>/<file>?v=<hash>`, with the origin from `uiOriginFor` (`src/modules/UiOrigin.ts`): `http://agh-ui.localhost` on Windows (WebView2), `agh-ui://localhost` elsewhere. It loads the file with `import(url)` and the css with a `<link rel="stylesheet">`. The handler maps `/<plugin>/<relative path>` to `<app data>/ui-plugins/<plugin>/<relative path>` and answers 404 for: a plugin id that is not `[a-z0-9][a-z0-9_-]*`; an empty, `.`, `..`, backslash, `%` or `:` segment; any extension other than `.js` and `.css` (case-insensitive, so `ui.plugin.json` and `.status` are never served); a path that, once canonicalised, leaves the plugin folder; a symlink; a missing file; a file over 2 MB. It answers `content-type` `text/javascript` or `text/css`, `cache-control: no-store`, `x-content-type-options: nosniff`, and `access-control-allow-origin` only for the app's own origins (`http://tauri.localhost`, `tauri://localhost`, `http://localhost:1420`). Only the installed folder is served, never the plugin workspace.

**CSP.** The release policy gains `agh-ui: http://agh-ui.localhost` in `script-src` and `style-src`, and nothing else: no `unsafe-eval`, no `blob:`, no `unsafe-inline` in `script-src`, no wildcard host there. The dev policy gets the same two sources. `tests/app/Csp.test.ts` guards this (exact `script-src` and `style-src`, the other directives equal to the old text, the forbidden sources, the one wildcard that exists).

**Browser mode.** In `?api=URL&token=` mode a module script cannot send the token, so no modules are loaded and the page shows a notice that module plugins need the desktop app (open question 4 of the plan, settled for P4).

**The host object and the SDK.** Before the first plugin entry renders, the app installs `globalThis.__AGENT_HARNESS_UI__ = { contract, react, jsxRuntime, ui, api }`. `ui` holds the curated components of `@agent-harness/ui-sdk` (`UI_SDK_COMPONENTS`, only components that exist in `src/components/ui/`). The package also has the types `UiPluginApi`, `UiModuleFactory` and `UiModuleProps`, and `buildUiModule({ entry, outDir, css? })` (`@agent-harness/ui-sdk/Build`), which runs `Bun.build` (esm, browser target) with a plugin that rewrites `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` and `@agent-harness/ui-sdk` to reads of the host object, so a module has no second React. It writes `module.js` (and `module.css`) and returns the path, byte size and hash. The build refuses imports of `@agent-harness/client-sdk`, `@tauri-apps/*` and `react-dom` with a message that says what to use instead. The css is plain: a Tailwind scan for `module.css` is not built (open in the plan).

**Where it is built.** The build runs in the plugin's workspace, where Bun is. Install copies the built files and the manifest. The sidecar never compiles anything, so whether `Bun.build` works inside the compiled sidecar is not needed: decided, not tested ([COMPILED_BUILD.md](COMPILED_BUILD.md)).

**Crashes.** Each entry renders inside its own error boundary. A `window` `error` or `unhandledrejection` whose stack names a plugin's `agh-ui` URL is counted against that plugin. Three crashes turn the plugin off (status disabled) and the app shows the built-in surface again.

### Building a module

`ui_plugin_read` op `validate` builds in a **child process**: `bun <ui-sdk>/src/BuildCli.ts <folder>` run in the plugin folder with a 60 second timeout, never `Bun.build` inside the sidecar (it is not trusted when compiled). The script calls `buildUiModule` (so `module.js` and `module.css` land in the folder and install copies prebuilt files), then typechecks with the installed `typescript` compiler resolved locally from the SDK folder's `node_modules` and a generated tsconfig that maps `@agent-harness/ui-sdk` and React's types to the SDK (it never runs `bun x` or downloads a compiler; a missing local compiler is the problem `typescript compiler is missing`). Every problem is printed as a `problem: <sentence>` line and comes back as a validator sentence (`src/index.tsx:3 Could not resolve ...`, `typecheck src/index.tsx(5,1): error TS2322 ...`). The build also refuses a bundle that reads `window.__TAURI_INTERNALS__` (the forbidden imports are refused by `Build.ts`). If `bun` is not on the PATH, or the build passes 60 seconds, the answer is one problem sentence, not a crash. `has_module` of the result and of `ui_plugin_read` op `list` is true when the manifest has a `module` entry. The runner is injectable (`runner` option of `ui-tools`); tests use a fake.

The released `@agent-harness/ui-sdk` (`bun run build:sdks [--out <dir>]` -> `<dir>/sdks/ui-sdk`, docs/RELEASING.md
"SDK releases") ships the same compiled `lib/*.js` and `lib/*.d.ts` entries, templates, `src/BuildCli.ts` launcher and
README: building and typechecking a module from it needs only its installed `react` peer and `typescript` dependency,
offline.

### The scoped client

The served module descriptor is `module: { plugin, file, css?, hash, scope }`, where `scope` is the union of the `requires.scope` of the plugin's entries. The app gives the factory `api.client` built by `scopedClient(client, scope, plugin)` (`src/modules/ScopedClient.ts`) over the method catalogue (`METHOD_SCOPES`, generated from the protocol). The tree mirrors the app client (`api.client.sessions.list(...)`).

| Method's scope | Result |
|---|---|
| `public` or `*` | works, no declaring needed |
| listed in `requires.scope` | works |
| any other | the call throws `api.client.<path> needs scope <scope>; add it to requires.scope in ui.plugin.json` and logs one warning per method |

The token and the raw transport are never reachable from the object.

### Source preview (`ui_plugin_write` op `preview`)

Mode B, `target: "app"`, previews the app source of a worktree and a manifest plugin in a browser tab. It starts a Vite dev server on a free port (`AGENT_HARNESS_DEV_PORT`, strict), a second `agent-harness-api --port 0` engine with its own data folder (`<tmp>/agent-harness-preview-<id>`), a fresh token and a plugins file that mounts `folder`; the result gives `http://localhost:<port>/?api=<url>&token=<token>` and the log paths. The processes are named `agent-harness-preview-<id>`; they are killed (process tree) when the call fails, times out, or is stopped with `action: "stop"`, and every wait has a timeout that prints `STALE: <step>`. Nothing else is touched. Browser mode loads no modules, so a **module** is previewed in the desktop app with `ui_plugin_write` op `install` status `preview`; mode B proves the app source, manifest plugins and the data-folder isolation, and its result says so.

### Limits of code modules

A module is not sandboxed. It shares the page's realm: it can read the DOM, `localStorage` and the host object, and an infinite loop freezes the whole webview. The defences are the install gate (a person approves an install in every permission mode), the CSP (no remote scripts, no eval), the file filter of the scheme, and the crash counter. Error attribution of module scripts is not proven in WebView2; the scheme and the attribution are proven only by the WebView2 tests of phase P7.

## Plugin panes (contract 7)

`UI_CONTRACT = 7` (add-only: an entry at contract 6 or below stays valid). The slot `app.pane` (kinds `panel` and `module`) lets a plugin ship a pane of the dock, the tabbed layout the person turns on with `dock.enabled`. The entry's `title` and `icon` name the pane kind in the dock's "Open plugin pane" choices.

```json
{ "slot": "app.pane", "order": 10, "kind": "module", "title": "Notes", "icon": "pin", "entry": "module.js", "requires": { "contract": 7 } }
```

A module in `app.pane` gets `api.pane` (undefined elsewhere, and on a host below contract 7):

- `api.pane.id`: the id of this pane in the layout.
- `api.pane.state.get()` and `api.pane.state.set(value)`: JSON kept with the pane, per pane. It is size-capped (`PANE_STATE_MAX_CHARS` = 64000 characters of JSON): a larger value is refused with a console warning and not saved.
- `api.pane.setTitle(text)`: the tab title.
- `api.pane.close()`: closes this pane.
- `api.pane.open({ entry, placement? })`: opens a pane of one of this plugin's own `app.pane` entries (`entry` is its manifest id) against this pane; `placement` is `beside` (default, to the right), `below`, `tab` (a tab of this pane's group) or `new_group`. An unknown entry or placement is ignored, a pane that is already open is focused, and the 8-chat-pane cap holds. It is add-only inside contract 8 (no bump): a host built before it has no `open`, so call `api.pane.open?.(...)`.

A pane entry is crash-counted like any entry: three crashes turn the plugin off. When a plugin is disabled or uninstalled, its open panes show a placeholder and the layout keeps them, so enabling it again brings them back. With the dock off the slot draws nothing.

## Replacing a built-in pane (contract 8)

Pane replacement was added in contract 8. An `app.pane` entry may declare `replaces`, one of `chat`, `terminal`, `browser` or `tasks`, and then needs `requires.contract: 8`. It cannot be `hidden`. Ordinary pane entries from contract 7 stay valid.

```json
{ "slot": "app.pane", "order": 1, "kind": "module", "title": "My browser", "entry": "module.js", "replaces": "browser", "requires": { "contract": 8 } }
```

- **What is drawn.** The pane registry draws the plugin's component for every pane of that kind: new panes and panes restored from a saved layout. The layout keeps the kind id (`browser`) and what the pane holds (the session id, the terminal id, the address); only the component changes. The entry is not listed under "Open plugin pane": it is that kind.
- **The plugin gets the pane's context.** `api.pane` has `kind`, `sessionId`, `terminalId`, `url` and `setUrl(url)` (the address of a browser pane) besides `id`, `state`, `setTitle` and `close`. A replaced chat pane keeps its session feed open, so the stream does not stop while the plugin draws and the built-in resumes without a gap.
- **`setUrl` is the same rule as the address box.** The address goes through `normalizeAddress` (only `http://127.0.0.1` and `http://localhost`): an allowed address is saved in the layout (and shown by the built-in when it comes back), any other is refused and the pane shows the built-in's own alert text above the plugin.
- **`api.chat.items` is the pane's own.** A module drawn in a pane (a replaced `chat` or `tasks` pane, or any pane with a session) gets the stored lines of THAT pane's session, not of the focused chat; two panes of two sessions give their plugins their own lines. Outside a pane it is the composer's session, else the one the address names; a pane with no session has none. The lines follow the session's change feed (stored turns only: the text still streaming in is not in them).
- **The built-in comes back** with the pane's own state when the plugin is turned off, removed or in safe mode (the host serves no user plugin), and at once when the plugin's component throws (the crash is counted like any entry: three turn the plugin off; the pane shows the notice and the built-in meanwhile).
- **Several plugins for one kind.** The first entry wins: lowest `order`, then the entry id (the app has no install time to rank by). The others are ignored, and the plugin pages list them under "Pane replacements ignored".
- The send, stop and approval surfaces stay the host's: a replacement of `chat` draws the conversation pane, and a plugin has no member that answers an approval.

## The composer API (contract 6)

`UI_CONTRACT = 6` (add-only: a manifest or entry at contract 5 or below stays valid). It adds two members to the object a module's factory receives (types: `UiComposerApi` and `UiChatApi` in `sdks/agent-harness-ui-sdk/src/index.ts`; the shapes and rules: [specs/UI_SLOTS.md](specs/UI_SLOTS.md), "Contract 6").

| Contract | What it added for modules |
|---|---|
| 5 | The `module` kind; `api.client`, `api.store`, `api.toast`, `api.navigate`, `api.theme` |
| 6 | `api.composer` (only in `chat.composer`) and `api.chat` (any slot); the `composer` scaffold template |

- **`api.composer`** exists only for a module in `chat.composer`, and only on a host of contract 6 or higher: elsewhere it is `undefined`, so a module checks it. Members: `sessionId`, `projectId`, `send(text, { files? })` (the built-in send path; queues behind a running turn), `draft` and `setDraft(text)`, `busy`, `stop()`, `model` (read only), `attachments`, `addAttachments()` (the host's file picker) and `removeAttachment(index)`. The host re-renders the module when any of them changes.
- **`api.chat`** exists in any slot on contract 6 or higher: `items` (the stored conversation of the pane's session as `{ kind, id, text }`), `openSession(id)`, `back()`.
- **The draft is the host's.** It is kept per session in the app, not in the plugin: it survives the plugin being disabled or crashing, and the built-in composer shows it again.
- **Protected surfaces.** Neither API has a member that answers an approval or a question, and `app/send`, `app/stop` and `app/approval` are never replaced. A plugin cannot bypass an approval.
- A module that uses `api.composer` declares `requires.contract: 6` on its entry (modules that need only contract 5 keep 5). The scaffold template `composer` writes a working minimal composer (slot `chat.composer`, `priority: -10`, `replaces: "app/composer"`, contract 6); the skill reference is `config/skills/agha-ui-plugin/references/composer.md`.

## How to test

The three proofs on the real desktop app (composer replacement, draggable pomodoro, right-sidebar file explorer) and the loop checks are in [WEBVIEW2_TESTS.md](WEBVIEW2_TESTS.md) (`bun run test:webview2`).

`bun test tests/seams/UiTools.test.ts` (the tools: scaffold, validate with a broken manifest, install to preview then active, an incompatible plugin, disable and restore; modules with a fake build runner), `tests/seams/UiPreview.test.ts` (the preview runner with a fake spawner), `tests/app/ScopedClient.test.ts` (a method outside the scope throws), `tests/kernel/UiPlugins.test.ts` (the plugin and the store), `tests/api/Modules.test.ts` (the rows), `tests/app/Csp.test.ts` (the CSP of the module origins), and `cargo test --lib` in `apps/agent-harness-app/src-tauri` (the path rules of the `agh-ui` scheme).

## The plugin manager (Settings > Plugins)

The Plugins group in settings has two page buttons, **Core Plugins** (the rows that ship with the app) and **Community Plugins** (everything else), described in [APP.md](APP.md). Each page keeps its search and filters fixed above independently scrolling, feathered content. Every row has a switch with an immediate effect: for a plugin of yours it sets `active` or `disabled` (`ui.plugins.set_status`, the app's registry follows `ui_changed`); for an engine row it is `plugins.set_enabled`. **Remove** (after a confirmation) calls `ui.plugins.remove`, which records the plugin's state as a `ui_plugin` version before it deletes the folder, so the status line shows **Undo** and the agent can restore it later with `ui_plugin_write` op `restore`; a host with no history refuses a removal and the plugin is disabled instead. A shipped row you switched against what ships shows **Changed from default** and **Reset** (`plugins.reset`); the override lives in `AGENT_HARNESS_PLUGIN_OVERRIDES` (the app sets `<app data>/plugin-overrides.json`), only `enabled`, and a row that provides a seam (storage, secrets, ...) cannot be turned off. With no plugin of yours the Yours view tells you to ask the agent for one (for example "Make me a Pomodoro timer widget").

**The computer stop control and Settings > Computer are core app features, not plugin contributions.** A `module` entry needs a built `.js` file inside an installed UI plugin folder, and the `computer-tools` plugin is a bundled, host-only tool half whose row is `enabled: false` by default. A grant can still be active when that row is turned off, and the person must always be able to stop it, so the control cannot depend on a plugin mount. The tier rules for `contribute_ui` are not changed. The stop control (`features/computer/ComputerStopControl.tsx`) is mounted in the shell beside `FloatingLayer`; the tab is a built-in settings tab (`computer`, like Voice).
