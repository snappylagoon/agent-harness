---
name: agha-ui-plugin
description: "Builds a UI plugin for the desktop app with the ui_plugin_* tools: scaffold, validate, install as a preview, and activate after the person approves."
when_to_use: "The person asks for a new nav item, panel, Settings tab, button, badge, dock pane, or a replacement for a built-in pane (chat, terminal, browser, tasks), installed live without editing app source. Also to disable or roll back one you installed."
loading: on_demand
---
Context: a plugin is a folder `<plugin_id>/` with `ui.plugin.json` (entries for slots). A manifest plugin is data only. A module plugin also has `src/index.tsx`, built to `module.js`. For the app's own source use `agha-edit-ui`.

## Level

| Need | Route |
|---|---|
| Link, button, badge, table, key/value, markdown, form in a slot | manifest |
| Own React screen, widget, sidebar tab, composer | module: `references/module.md`; composer: `references/composer.md` |
| Dock pane, or replace chat, terminal, browser, tasks | module: `references/pane.md` |
| Change app source | `agha-edit-ui` (`ui_plugin_write` op `preview`) |

Try the manifest first. Use a module only if blocks cannot do it.

Slots: `app.nav.item`, `chat.turn.assistant.actions`, `chat.turn.user.actions`, `chat.header.actions`, `chat.turn.part.tool` (needs `key`: the tool name), `settings.tab`. Modules also take `app.floating`, `app.sidebar.right`, `chat.composer`, `chat.aside` (`references/module.md`) and `app.pane`. See `docs/specs/UI_SLOTS.md`. The validator names the kinds a slot takes.

## Flow

1. Ask what the person wants and where it shows.
2. `ui_plugin_write { op: "scaffold", plugin_id, name, workspace, template }`. Template: `manifest` (default), `module`, `composer`. Use a workspace folder of your own, never the live plugins folder.
3. Read `sdk.d.ts` and `CONTRACT.md` in the scaffold. Never edit them. Before you guess a slot, kind, field or SDK member, call `ui_plugin_read { op: "docs", topic }` (`slots`, `api`, `components`, `slot:<id>`, `example:<id>`). Then edit `ui.plugin.json` and `CHANGELOG.md`. Every entry id starts with `<plugin_id>.`. Examples: `references/nav-item.md`, `references/panel.md`, `references/settings-tab.md`; start file: `templates/ui.plugin.json`.
4. `ui_plugin_read { op: "validate", folder }`. A module is also built and typechecked (needs `bun`). Fix each problem. Repeat until `ok` is true.
5. `ui_plugin_write { op: "install", folder, status: "preview" }`. The person approves. Only `application: "applied"` means it is in effect. On `failed`, read `problems`.
6. Tell the person to look at the preview. No refresh is needed. Ask if they keep it.
7. `ui_plugin_write` op `install` with `status: "active"`.
8. Off or rollback: three crashes turn a module off. Else `ui_plugin_write { op: "disable", id }`. `ui_plugin_write { op: "restore", id, version }` restores an earlier version. `ui_plugin_read` op `list` shows status and refusals.

An `incompatible` plugin is refused. Only a person may override it, with `accept_risk` for that plugin, version and host.

## Rules

- Work only in your workspace. Install is the one write to the live folder.
- Never ask the person to refresh. Always say how to turn the plugin off.
- `bash` is not a sandbox. Run only what the person asked for. A manifest cannot run code. A module shares the page's realm: write only what was asked, and say so.
- Verify before you claim: `references/verification.md`.
- When a call to an API, tool or method you do not know fails twice, stop guessing: call the docs tool (ui_plugin_read op docs for UI plugins) or ask the parent. Never probe names.
