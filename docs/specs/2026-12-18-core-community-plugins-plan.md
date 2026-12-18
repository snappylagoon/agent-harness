# Core and community plugins: plan

Status: Plan, approved 2026-12-18 with the recommendations of section 6. Decision: the core plugins do NOT move to real git repos yet. Each one becomes a repo-shaped folder (a folder that emulates a repo; see step cc6). Steps cc0 to cc6 are built on `feature/core-community`; cc7 (pinned vendoring from real repos) is deferred.

## 1. Why

Settings > Extensions mixes two questions: who made a plugin, and did the person change its switch. The groups are Yours, Changed system plugins and Built-in. A row shows a module path and "Registers nothing". A plugin has no title and no description (`definePlugin` takes only `name`, `inject`, `data`, `capabilities`, `apply`).

Goal: a clear split like Obsidian's **Core plugins** and **Community plugins**, with a design that still works when each core plugin lives in its own GitHub repo.

## 2. How Obsidian does it

| Topic | Obsidian |
|---|---|
| Core plugins | Ship inside the app. One page, one switch per row, a short description, a gear if it has options. Cannot be removed, only switched off. Updated with the app. |
| Community plugins | A separate page. Off by default behind **Restricted mode**: the first use needs "Turn on community plugins" and a risk text. |
| Manifest | `manifest.json`: `id`, `name`, `version`, `minAppVersion`, `description`, `author`, `authorUrl`, `isDesktopOnly`. Same fields for core and community in the UI. |
| Catalogue | One public repo holds `community-plugins.json` (`id`, `name`, `author`, `description`, `repo`). The app lists it and shows downloads and the README. |
| Install | The app reads the latest GitHub **release** of `repo` and downloads three assets: `main.js`, `manifest.json`, `styles.css`. It writes them to `.obsidian/plugins/<id>/`. |
| Update | "Check for updates" compares the release tag with the installed `version`. |
| Safety | No sandbox. Trust is the review of the catalogue entry plus the person's choice. |
| Beta | Third-party tool (BRAT) installs from a repo that is not in the catalogue. |

What to copy: two clearly separated lists, a shared manifest, a restricted first-use gate, a repo plus release as the unit of distribution, a catalogue file.
What to do better: Obsidian has no permissions. We have capabilities and grants, so a community card can say what a plugin asks for.

## 3. What we have

- Trust tier from the source (`trustFromSource`: `bundled`, `user`, `marketplace`, `self_edited`). A plugin never sets it. This already tells core from community.
- `plugins.list` rows: `id`, `module`, `trust`, `origin` (`builtin` or `system_modified`), `can_disable`, `capabilities` with grant state. `ui.plugins.list` is a second list (plugins the person or an agent made).
- A marketplace for skill and plugin bundles (`plugin-marketplace`; methods `marketplace.*`; install scopes user, project, local; `source` as `github:owner/repo`, commit pin, trust prompt). It lists bundles of skills, commands, hooks, MCP and agents. We did not check that it can install an engine plugin (`definePlugin` code). Step cc0 checks it.
- The host code that builds a `marketplace` row from an install does not exist yet (`docs/PLUGIN_CAPABILITIES.md`, "row source").
- About 40 bundled packages `packages/plugin-*`, each with `package.json` `description` (for example "Clock seam plugins"): usable as a first source of text.

## 4. Options

### A. Where the core/community line is drawn

| Option | Meaning | Verdict |
|---|---|---|
| A1. By trust | Core = `bundled`. Community = all other tiers. | **Recommended.** The host derives it; no new data to keep true. |
| A2. By a flag in the manifest | The plugin says `core: true`. | Rejected: a plugin must never set its own tier. |
| A3. By repo owner | Core = repos in our org. | Rejected as the rule. Use it as a policy check on the catalogue, not as the line. |

### B. How the two lists look

| Option | Verdict |
|---|---|
| B1. Two sub-tabs in Settings > Extensions (Core, Community). The Plugins tab goes. | **Recommended.** Same as Obsidian, one place to search. |
| B2. One list with a filter chip (Core, Community, Yours). | Fine for search, but it hides the risk difference. Use it only inside Community (Installed, Yours, Browse). |
| B3. Keep three origin groups. | Rejected: it is the confusion we have now. |

### C. Core plugins in their own repos

The problem: a core plugin in its own repo is still core only if it ships with the app and is pinned. Three ways:

| Option | How | Verdict |
|---|---|---|
| C1. Vendored at build time | The app repo lists each core plugin as a pinned dependency (git tag and commit in a lock file, or a submodule). The build copies the sources in. Source `bundled`. | **Recommended.** Keeps trust `bundled`, offline start, one tested set. |
| C2. Fetched at first run | The app downloads core plugins from releases. | Rejected for now: first start needs a network, and the trust tier would be `marketplace`. |
| C3. Mono-repo with mirrors | Keep the monorepo, publish read-only mirrors. | Cheap start; good first step before C1 (step cc6). |

A core plugin in its own repo is **the same artefact** as a community plugin: same manifest, same release asset layout. Only the channel differs (build-time pin vs. install by the person). That lets a core plugin be moved to community, or promoted to core, without a code change.

### D. Where the catalogue lives

| Option | Verdict |
|---|---|
| D1. A catalogue file in a repo (`community-plugins.json`), as Obsidian does. | **Recommended.** Reuse the marketplace `kind: "git"` source if cc0 shows it fits. Pull requests are the review step. |
| D2. A hosted service. | Later, if there is a need for ratings or download counts. |
| D3. No catalogue, install by repo URL only. | Keep as "Add from GitHub URL" (like BRAT), behind a stronger warning. |

## 5. Design

### 5.1 Plugin manifest (one shape for core and community)

A `plugin.json` at the repo root, also copied into the release assets. Fields:

| Field | Note |
|---|---|
| `id` | kebab-case, equals `definePlugin` `name`; checked at load |
| `title`, `description` | one line each; the description is at most 120 characters |
| `version`, `min_host_version` | the host refuses a plugin that needs a newer host |
| `author`, `repo`, `homepage` | `repo` as `github:owner/repo` |
| `category` | `browser`, `computer`, `voice`, `review`, `data`, `models`, `integration`, `other` |
| `experimental` | boolean; shows a badge |
| `capabilities` | the same strings as in `definePlugin`; the host checks they match the code |
| `entry` | the module file (for example `dist/index.js`) |

Snake_case on the wire, as AGENTS.md requires. The kernel reads `plugin.json` when it loads a plugin. A bundled package without one falls back to `package.json` `name` and `description`, so nothing blocks the first steps.

### 5.2 Wire

`PluginView` gains `title`, `description`, `category`, `author`, `repo`, `experimental` and `kind` (`core` or `community`, derived from `trust` by one function in the kernel; `bundled` gives `core`). `plugins.list` and `ui.plugins.list` merge into one client-side model keyed by `id`. A `plugins.catalogue.list` method (step cc4) returns catalogue entries with `installed` and `update_available`.

### 5.3 State machines (AGENTS.md)

Community install, per plugin: `available` → `downloading` → `awaiting_approval` → `installed_disabled` → `enabled`; failure: `failed(reason)`; `update_available` from `enabled`/`installed_disabled`; `removing` → `available`. Events: `Install`, `Downloaded`, `Approved`, `Declined`, `Enable`, `Disable`, `UpdateFound`, `Update`, `Remove`, `Fail`, `Retry`. A stale event (for example `Downloaded` after `Remove`) is ignored. One pure reducer in the host; the app derives buttons from the state.

Community gate: `restricted` ↔ `allowed`, stored per person. In `restricted` no community plugin mounts and Browse is read-only. This pairs with the existing safe mode (`plugins.safe_mode.set`): safe mode wins.

### 5.4 UI

- **Core plugins:** rows with title, one-line description, switch, gear if the plugin has settings. Grouped by `category`. "Experimental" badge. "Changed from default" becomes a small badge with Reset (replaces the Changed group). A lock instead of a switch when `can_disable` is false.
- **Community plugins:** the gate screen first. Then three views: Installed, Yours (path and agent-made), Browse. Card: title, author, trust badge, "What it asks for" in plain words from the capabilities, version, repo link. Actions: Install, Enable/Disable, Update, Remove with Undo, capability approve and revoke (`plugins.grants.*`).
- One search box per tab. Reuse `CollectionToolbar`.
- Rows use the existing default mark for a changed or default switch.

### 5.5 Safety rules

- Community plugins keep the tier table: a `marketplace` plugin that asks for `native`, `fs` or `network` stays refused until worker isolation exists (specs `plugin-worker-isolation`, `plugin-native-bridge`). The card says so.
- Install pins the commit (marketplace pin) and shows the capabilities before the first enable.
- A release asset hash is stored; a changed hash needs a new approval (`ask_each_version` pattern).
- A plugin may not set its own `kind`, `trust` or `experimental` override of a grant.

## 6. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| 1 | Experimental core plugins (`computer-tools`): badge in Core, or own section? | Badge in Core |
| 2 | First build: split and better rows only, or also Browse and install? | Split first (cc1 to cc3); Browse after cc0 |
| 3 | Settings > Plugins tab disappears into Core? | Yes |
| 4 | Who writes the ~40 descriptions? | I draft from the code and `package.json`; you review in one pass |
| 5 | Core repos: C3 first (mirrors), then C1 (pinned vendoring)? | Yes |
| 6 | Catalogue repo owner and name, and who approves entries? | Your org, pull-request review |
| 7 | Should "Add from GitHub URL" exist at all? | Yes, behind the restricted gate and a second warning |

## 7. Steps

| Step | What | Depends |
|---|---|---|
| cc0 | Investigation (read only): can `plugin-marketplace` fetch and load an engine plugin from a GitHub release? What does the row source code need? Output: a short report | none |
| cc1 | Manifest: `plugin.json` type and parser in the kernel, `package.json` fallback, `kind` derived from `trust`, fields on `PluginView`; protocol, docs, tests | none |
| cc2 | Descriptions, titles and categories for the bundled plugins (data, reviewed by you) | cc1 |
| cc3 | App: Core and Community sub-tabs, new rows, one client model, remove the Plugins tab and the three groups; geometry per `--chrome-height` | cc1, cc2 |
| cc4 | Community install: catalogue method, install state machine, row source `marketplace`, gate, update check | cc0, cc1 |
| cc5 | Community cards: capability text, grant UI, Browse, Add from URL | cc3, cc4 |
| cc6 | Repo-shaped folders: every bundled `packages/plugin-*` gets the layout of a future repo (`plugin.json`, `README.md`, a `release/` layout rule of `plugin.json` + entry + optional `styles.css`), a script `scripts/PluginRelease.ts` that builds the release assets from the folder, and a guard that each folder is self-contained (it imports only public entrypoints of other packages). No git split, no new remote | cc1 |
| cc7 | DEFERRED: real repos and pinned vendoring (C1). Not built in this work | cc6 |

Rules for the steps: vertical slices; table-driven tests; scoped tests while developing; `bun run golden` to verify; no change to a system prompt or a tool description (evidence gate); docs updated with the code (`docs/PLUGINS.md`, `docs/PLUGIN_CAPABILITIES.md`, `docs/APP.md`).

### Status of cc4

cc4 is built: the engine installer and the install state machine (`plugin-marketplace`), and on the host the catalogue, the install calls, the gate and the mount of enabled community installs. Added methods: `plugins.catalogue.list`, `marketplace.community.inspect`, `.install`, `.update_check`, `.update`, `.uninstall`, `plugins.community_gate.get` and `.set`. `marketplace.set_enabled` handles `<id>@community`. New codes: `community_restricted` (403), `marketplace_release_failed` (502), `marketplace_hash_mismatch` and `marketplace_manifest_invalid`. Not built: `marketplace.community.add_url` (step cc5), and a default catalogue repository (open question 6): `createHost({ communityCatalogue })` names it, and the list is empty without it. A real network fetch is used only through the store's `FetchLike`; the tests use a table. How it works is in docs/PLUGINS.md, "Community plugins".

## 8. Not in this plan

Ratings and downloads, a hosted catalogue (D2), plugin sandboxing (own specs), moving the UI plugins (`ui.plugins.*`) to the manifest (they join the Community "Yours" view only).
