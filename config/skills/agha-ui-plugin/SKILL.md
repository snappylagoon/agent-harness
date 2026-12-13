---
name: agha-ui-plugin
description: "Builds a UI plugin for the agent-harness desktop app with the ui_plugin_* tools: scaffold a manifest or a code module in a workspace, validate (and build) it, install it as a preview, and make it active once the person approves."
when_to_use: "The person asks for a new nav item, panel, Settings tab, button or badge, a pane of the dock, or a replacement for a built-in pane (chat, terminal, browser, tasks), in the desktop app that must be installed live, without editing the app source, or to disable or roll back one you installed."
loading: on_demand
---
# Building a UI plugin (level 1: a manifest; level 2: a code module)

A plugin is a folder `<plugin_id>/` with `ui.plugin.json`: entries for slots. A manifest plugin is data only; a module plugin also has `src/index.tsx`, built to `module.js`. The host validates it and serves it; the app renders it. For a change to the app's own source use `agha-edit-ui` instead.

## Pick the level

| Need | Route |
|---|---|
| A link, button, badge, table, key/value, markdown or form in a slot | This skill (manifest) |
| Your own React screen, widget, sidebar tab or composer (logic, state, calls to the app's client) | This skill (module): `references/module.md`; a composer: `references/composer.md` |
| A pane of the dock, or one that replaces the built-in chat, terminal, browser or tasks pane | This skill (module): `references/pane.md` |
| A change to the app's own source | `agha-edit-ui` (preview it with `ui_plugin_preview`) |

Try the manifest first; use a module only when blocks cannot do it.

Slots you can use (the six committed): `app.nav.item` (link, panel), `chat.turn.assistant.actions` and `chat.turn.user.actions` (button), `chat.header.actions` (button, badge), `chat.turn.part.tool` (key_value, table, markdown; needs `key`: the tool name), `settings.tab` (panel). Module entries also take `app.floating` (a movable widget above every screen), `app.sidebar.right`, `chat.composer` and `chat.aside` (`references/module.md`, "Which slot"). A pane of the dock is `app.pane` (a module; `references/pane.md`), and it may replace a built-in pane kind. Others exist (see docs/specs/UI_SLOTS.md); the validator names the kinds a slot takes.

## The flow

1. **Ask** what the person wants and where it shows.
2. **Scaffold** in a workspace folder of your own (a worktree or a scratch folder, never the live plugins folder): `ui_plugin_scaffold { plugin_id, name, workspace, template }` with `template` `manifest` (default), `module` or `composer` (a replacement of the chat composer, contract 6: `references/composer.md`).
3. **Read the contract, then edit.** The scaffold folder holds `sdk.d.ts` (the SDK types) and `CONTRACT.md` (the slot's contract and a worked example): read them, never edit them. Before you guess a slot, kind, field, component or SDK member, call `ui_plugin_docs { topic }` (`slots`, `api`, `components`, `slot:<id>`, `example:<id>`). Then edit `ui.plugin.json` (and `CHANGELOG.md`). Every entry id starts with `<plugin_id>.`. Examples: `references/nav-item.md`, `references/panel.md`, `references/settings-tab.md`; the starting file is `templates/ui.plugin.json`.
4. **Validate**: `ui_plugin_validate { folder }`. For a module it also builds `module.js` and typechecks the source (needs `bun` on the PATH). Each problem is a sentence; fix it and call again until `ok` is true.
5. **Preview**: a module and a manifest plugin are previewed in the desktop app with install status `preview` (next step). `ui_plugin_preview` is for edits of the app source (it opens a browser tab; browser mode loads no modules).
   **Install as preview**: `ui_plugin_install { folder, status: "preview" }`. A person approves the call. Only `application: "applied"` in the answer means it is in effect; a log line or a written file does not. On `failed`, read `problems`.
6. **Person approves**: tell them to look at the preview; no refresh is needed (the app refetches on its own and `ui.watch` pushes the change). Ask whether to keep it.
7. **Install active**: the same call with `status: "active"`.
8. **Turn off or roll back**: three crashes of a module turn it off by itself. Otherwise `ui_plugin_disable { id }`; `ui_plugin_restore { id, version }` puts an earlier version back (history: `versions.list` kind `ui_plugin`). `ui_plugin_list` shows status, version and why one is refused.

An incompatible plugin (a contract, engine or scope this host lacks) is refused with `incompatible`; only a person may override it, with `accept_risk` for exactly that plugin, version and host.

## Rules

- Work only in your workspace; install is the one write to the live folder.
- Never ask the person to refresh the app; always say how to turn the plugin off.
- `bash` is not a sandbox: do not run anything the person did not ask for while building. A manifest is data and cannot run code; do not add files that pretend otherwise. A module is code that shares the page's realm, so write only what the person asked for and say so.
- Verify before you claim: `references/verification.md`.
- When a call to an API, tool or method you do not know fails twice, stop guessing: call the docs tool (ui_plugin_docs for UI plugins) or ask the parent. Never probe names.
