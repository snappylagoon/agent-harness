# UI plugin tools: `ui_plugin_read` and `ui_plugin_write`

Status: Built. No benchmark was run: only tool names changed.

## Context

The UI plugin tools were eight: `ui_plugin_scaffold`, `ui_plugin_docs`, `ui_plugin_validate`, `ui_plugin_install`, `ui_plugin_list`, `ui_plugin_disable`, `ui_plugin_restore` and `ui_plugin_preview`. They are now two, to shrink the tool names and descriptions in the model context:

- `ui_plugin_read` reads and asks no one. `op` is `docs`, `list` or `validate`.
- `ui_plugin_write` changes something and a person approves every call. `op` is `scaffold`, `install`, `disable`, `restore` or `preview`.

Approval is set per tool, not per operation. This is why reads and writes are two tools. Every op keeps the arguments it had.

## Decisions

- `validate` stays a read op: it had access `read` before. It builds `module.js` into the plugin's own workspace folder, and it never touches the live folder.
- All five write ops had access `write` before, so no approval level changed.
- The hook `builtin:ui_install_gate` now matches `ui_plugin_write` and asks only when `op` is `install`.
- The hook `builtin:ui_protected_paths` now matches `ui_plugin_write` and judges only `op` `scaffold`.
- The orchestrator had `ui_plugin_list`. It now has `ui_plugin_read`, which also gives it `docs` and `validate` (both read, no approval).

## Gated texts that changed

- `config/agents/orchestrator.agent.yaml`: the tool names in the instructions and in `tools.enabled`. The row `orchestrator_agent_instructions` has the new hash.
- `config/system_prompt.md` and `AGENTS.md` did not change.
