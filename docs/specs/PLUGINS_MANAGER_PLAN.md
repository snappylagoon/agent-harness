# Plugins manager: built-in, yours and changed system plugins

Status: built on `feature/plugins-manager` (2026-12-10). The Extensions tab lists plugins in three groups by origin, every row has a switch, a plugin of yours can be removed (with Undo) and a changed system plugin can be reset. Not built: overriding a plugin's options (only `enabled`), the app's own slot entries as rows (see "Left out"). Not run in the real desktop app or a browser: the UI was exercised only in happy-dom (tests/app) on the demo backend, and the host side over a real API server.

## What was there

- `Settings > Extensions` (`features/settings/ExtensionsTab.tsx`) listed only `ui.plugins.list`: the UI plugins installed in `AGENT_HARNESS_UI_PLUGINS_DIR`, each with a Disable/Enable button (`ui.plugins.set_status`) and Restore (the `ui_plugin` history). Nothing could be removed.
- The shipped engine plugins (the rows of `config/plugins.*.yaml`) were only in `Settings > Plugins`, read-only (`plugins.list`: id, module, registries, status). There was no way to turn one off, and no store for the person's choice.
- The slot registry already syncs by owner (`replaceOwner`), so a status change of a UI plugin shows at once (the app refetches on `ui_changed`).
- The app's own built-in slot entries (owner `app`) are not plugins: a plugin replaces one with `replaces` or `hidden`.

## The three origins

| Origin (wire, snake_case) | Meaning | Source | Switch | Other actions |
|---|---|---|---|---|
| `builtin` | ships with the app, as shipped | `plugins.list` rows with no override | `plugins.set_enabled` | none |
| `user` | made by the person or by an agent (`ui_plugin_*` tools) | `ui.plugins.list` | `ui.plugins.set_status` | Restore (history), Remove (`ui.plugins.remove`, Undo) |
| `system_modified` | ships with the app and the person's `enabled` differs from what ships | `plugins.list` rows with an override | `plugins.set_enabled` | Reset to default (`plugins.reset`) |

The rule is one function, `pluginOriginOf` (`packages/protocol/src/wire/PluginOrigin.ts`), used by the host. An override equal to the shipped value is dropped, so a plugin switched off and on again is `builtin` again.

## Host

- `PluginOverrides` (`packages/host/src/methods/PluginOverrides.ts`): `AGENT_HARNESS_PLUGIN_OVERRIDES` (the app sets `<app data>/plugin-overrides.json`; `HostOptions.pluginOverrides`) holds `{ version: 1, plugins: { <id>: { enabled } } }`. The host applies it to the rows before it boots the kernel and remembers what each row ships with.
- `plugins.set_enabled { id, enabled }` and `plugins.reset { id }` (scope `config:admin`) write the file and `kernel.replace(id, { enabled })`; the answer is the row. A row that provides a seam (`SEAM_KEYS`: storage, secrets, ...) cannot be turned off (`invalid_input`; `can_disable: false` on the row).
- `plugins.list` rows gain `origin`, `enabled`, `can_disable`; `ui.plugins.list` rows gain `origin` (always `user`).
- `ui.plugins.remove { id }`: records the plugin's state as a `ui_plugin` version, deletes the folder, then records a tombstone, so `ui.plugins.restore` with the returned `document_version` puts it back (restoring the current version is a no-op, hence the tombstone). A host that keeps no history refuses: the person disables instead.
- 3 methods added (189 to 192): the binding table, the conformance cases, the generated OpenAPI, the SDK (generated from the catalogue).

## App

Sections: Yours, Changed system plugins (only when there are any), Built-in. Yours first because it is what a person acts on; the built-in list is long. Every row has a switch (`Enable <name>`), applied at once. A user row also has Restore and Remove (confirmation; then a status line with Undo). A changed row has a `Modified` badge, a line saying how it ships and Reset to default. A row that cannot be turned off has a disabled switch and says why. Empty Yours: how to ask the agent ("Make me a Pomodoro timer widget"). The demo backend answers the same methods.

## Left out, on purpose

- Overriding a plugin's options (the plugins file keeps those, and they may hold secrets): only `enabled` is a user override.
- Listing the app's own slot entries as rows.
- A CLI command (`agha plugins enable`): the SDK has the methods; the CLI is a later step.

## Tests

`tests/protocol/PluginOrigin.test.ts` (the rule, a table), `tests/app/PluginManager.test.ts` (grouping, a table), `tests/api/PluginsManage.test.ts` (override, reset, seam refusal, boot with an override file, remove and restore), `tests/app/ExtensionsUi.tsx` (grouping, switch, remove and Undo, empty state, change and reset, locked row), an axe row for the Extensions screen.
