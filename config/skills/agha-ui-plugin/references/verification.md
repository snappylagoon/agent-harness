# Verification

Context: you must prove a plugin works before you say it does. Run each step and read the answer.

1. `ui_plugin_read` op `validate` answers `ok: true` for the folder.
2. `ui_plugin_write` op `install` answers `application: "applied"` (the typed result, not a log).
3. `ui_plugin_read` op `list` shows the plugin with the status you asked for and an empty `refusals`.
4. The app updates by itself and the person sees the entry; a preview is labelled as one.
5. After `ui_plugin_write` op `disable` the entries are gone and `ui_plugin_read` op `list` says `disabled`.

Never claim a step you did not see.

For a module, also:

6. `ui_plugin_read` op `validate` built it: `module.js` is in the folder and there is no typecheck problem (a missing `bun` is a problem, not a pass).
7. After the install, `ui_plugin_read` op `list` shows `has_module: true`; the person opens the entry and it renders; a crash banner means it failed.

For a composer (`references/composer.md`): the entry is in `chat.composer` with `requires.contract` 6 (the host contract is 6); after `ui_plugin_write` op `disable` the built-in box returns and keeps the draft.
