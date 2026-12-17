# File tools: `file_read` and `file_write`

Status: Built. No benchmark was run: only tool names and the shape of the input changed.

## Context

The working-folder file tools were five: `list_files`, `read_file`, `view_image`, `write_file` and `edit_file`. They are now two, to shrink the tool names and descriptions in the model context:

- `file_read` reads and asks no one. `op` is `list`, `read` or `image` (`view_image` is now an op).
- `file_write` changes a file and the permission engine decides approval as before. `op` is `write` or `edit`.

Approval is set per tool, not per op. This is why reads and writes are two tools. `file_write` keeps the access `delete` and the approval `call` that both `write_file` and `edit_file` had. `file_read` keeps the access `read`.

Each op keeps its own argument names, its result and its error codes:

| Tool | `op` | Arguments |
|---|---|---|
| `file_read` | `list` | `path` (default `.`), `pattern`, `recursive`, `limit` |
| `file_read` | `read` | `path`, `offset`, `max_characters` |
| `file_read` | `image` | `path` (PNG, JPEG, GIF or WebP, at most 5 MB) |
| `file_write` | `write` | `path`, `content`, `overwrite` |
| `file_write` | `edit` | `path`, `old_text`, `new_text`, `replace_all` |

The model is shown one flat shape (`op` and the fields of all its ops). The strict schema of the op refuses a field of another op as `invalid_input`. `move_file`, `grep` and `glob` are unchanged.

## Decisions

- `op` is required on both tools (neither has a natural default).
- The names of the tools and of the ops have one home: `BuiltinTool.FileRead`, `BuiltinTool.FileWrite`, `FileReadOp` and `FileWriteOp` in `packages/agent/src/tools/BuiltinNames.ts`.
- The hooks `builtin:protected_paths` and `builtin:ui_protected_paths` match `file_write` (every op writes) and `move_file`. The full-access folder rule (`inFullFolder`) reads `path`, which both write ops take.
- Three messages named an old tool and now name the new one: the `not_a_file` hint of `read` (`use file_read op list`), the `not_found` message of `edit` (`use file_write op write to create it`) and the `too_large` message of `edit`. No error code changed.
- The `[object Object]` in the messages of op `image` is an old defect and was kept: this change does not change behaviour.
- Name clash resolved: the plugin `tools-files` (the attached files of a session, off by default, `packages/plugin-tools/src/Files.ts`) used to register `file_list` and `file_read` too. Its tools are now `attachment_list` and `attachment_read` (`ATTACHMENT_LIST`, `ATTACHMENT_READ` in `packages/sessions/src/FileTools.ts`). A rename only: no behaviour change and no description rewording beyond the name; no benchmark was run, and no row of `tests/guards/evidence-gate.json` changed. `tests/host/FileToolNames.test.ts` mounts both in one host.
- Stored sessions: no mapping of the old names was added, as in the earlier merges. A stored call to `read_file` or another old name is shown by its stored name.

## Gated texts that changed

- The tool descriptions `write_file` and `edit_file` are replaced by the description of `file_write`. The row `file_write_description` is new. The rows `write_file_description` and `edit_file_description` stay with their old hash and report, because rows are never deleted: their text source is gone.
- The description of `file_write` is 70 words, the two it replaces are 80. The description of `file_read` is 92 words, the three it replaces are about 93. The words are the old ones, with the `op` names added.
- `config/system_prompt.md`, `AGENTS.md`, `config/agents/orchestrator.agent.yaml` and the notes did not change. The builder and the core builder list `file_read` and `file_write` in `tools.enabled`; their instructions did not change.

## Not measured

How well a model picks the right `op`, and whether it keeps giving the arguments of an op after the merge, was not measured. The descriptions name every op and its arguments. A benchmark of the file tools against the old five should replace this report in the row `file_write_description`.
