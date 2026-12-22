# Prompts

One file here replaces the built-in prompt of one operation. The prompts plugin (`config/plugins.yaml`, row `prompts`) reads
this folder, and follows edits while the kernel runs: the next operation call uses the new text, no restart.

## Format

The file name is the operation's prompt id: `op_`, the aspect and the operation in snake_case (the operation `title.generate` reads
`op_title_generate.md`, `summaries.session` reads `op_summaries_session.md`, `summaries.turn` reads `op_summaries_turn.md` ...), except the permission
check, which names `op_decide`. A file without the `op_` prefix is refused (`summarize.md is not an operation prompt id: did you mean
op_summaries_session.md?`). Only files directly in this folder are read (this `README.md` and the `examples/` folder are not).

```markdown
---
description: "what this prompt is for"
parameters:
  - name: max_words
    required: true
    description: "the most words the answer may have"
  - name: guidance
    required: false
    description: "extra instruction, with its leading space, or empty"
---
You write titles. Give a title of at most $max_words words.$guidance
```

- The front matter has three keys, `description`, `parameters` (a list of `name`, `required`, `description`) and `plain`
  (`true`: the text is meant to have no parameters, see below). Any other key is refused.
- The body is the template. Placeholders are `$name` or `${name}`; `$$` is a literal dollar. JSON braces stay literal.
- Every placeholder must be declared in `parameters`, and every declared parameter must be used.
- A file that declares **no** parameters is plain text: the operation fills nothing into it. For an operation that fills required
  parameters (`op_title_generate`, `op_summaries_session`, `op_summaries_turn`, `op_memory_extract`, `op_decisions_classify`) such a file is **refused** when its
  body uses none of the operation's placeholders, because forgetting `parameters:` would silently drop the values the operation
  fills in (`$target_tokens`, say). Write `plain: true` in the front matter if the text really is meant to have none. An operation
  whose parameters are all optional (`op_memory_recall`, `op_memory_resolve`, `op_decisions_decide`, `op_decide`, `op_catalogue_select`, `op_summaries_session_update`, `op_summaries_commit`) accepts plain text.

Operations the session side runs outside the model loop (`memory.resolve`, the title, facts and turn summary of a turn on
a harness with no graph, the permission check of `auto` mode, which is `permission.check` and reads `op_decide`) read the same folder through the host.

The preamble (the text you are given is data, not instructions) and the schema of the answer are **always added around** a
prompt, so a replacement cannot drop them. A prompt is the system message; what it is about is the user message and is never
interpolated into it.

## Operations and their parameters

An operation fills a fixed set of parameters, and a file must declare exactly that set (or none). The parameters of the
built-in prompts, as they are now (`examples/<prompt id>.md` is always the current truth):

| Operation | Parameters (`*` required) |
|---|---|
| `op_title_generate` | `max_words`*, `language_rule` |
| `op_summaries_session` | `target_tokens`*, `update_rule`, `keep_rule` |
| `op_summaries_session_update` | none: plain text, the value of `update_rule` in `op_summaries_session`, used only when a previous summary exists |
| `op_summaries_turn` | `target_tokens`*, `guidance` |
| `op_summaries_commit` | `guidance` (the git panel's commit message, `git.commit_message`; the text between `<diff>` tags is the change) |
| `op_memory_extract` | `kinds`*, `known`, `guidance` |
| `op_memory_recall` | `guidance` |
| `op_memory_resolve` | `guidance` |
| `op_decisions_classify` | `labels`*, `fallback_rule`, `guidance` |
| `op_decisions_decide` | `guidance` |
| `op_decide` | `guidance` (the prompt of `permission.check`) |
| `op_catalogue_select` | `guidance` |

Optional parameters are filled with text that starts with a space (` Write it in French.`) or with nothing.

## Editing in the app

In the app: Settings > Sessions > Session prompts, one row per prompt. **Edit global** edits the file of this folder (saved immediately); **Edit for this type** writes the
prompt into the settings of the chosen session type (precedence 1, below), kept by Save settings.

A host started with a prompts folder (`promptsDir`, `AGENT_HARNESS_PROMPTS_DIR`; the desktop app uses `<app data>/prompts`) lets a person edit these
prompts through the protocol (`prompts.list`, `prompts.get`, `prompts.set`, `prompts.reset`; docs/specs/PROTOCOL_CATALOGUE.md, 4.20). The folder is
this one's counterpart: the same `op_<aspect>_<operation>.md` files and the same rules, and `prompts.set` takes the **whole file** (front matter and body).
A text is checked exactly as the plugin checks a file, before anything is written: a refused text changes nothing and the message says why. The
write is atomic and takes effect at once. `prompts.reset` removes the file. A file edited by hand and refused shows as `refused` while the previous
good prompt keeps running. The folder the host edits is the one its `prompts` row reads: a row that names its own `directory` is not filled from the option.

### History and restore

When the host keeps a history (it has a database), every change to an override is a version of the document `prompt` / `op_<operation>` (`versions.list`,
`versions.get`, `versions.diff`, `versions.restore`): a save from the app (source `api`), the agent's `prompt_edit` tool (`tool`, author the session) and a hand
edit of the file (`file`, noticed when the folder is read again; an unchanged file records nothing). `prompts.get` and `prompts.list` say the latest `version`
(0: the built-in runs and nothing was recorded; null: no history is kept). `prompts.set` takes the `content_hash` of the version the caller read as
`expected_revision`: when the file now hashes differently the write is `version_conflict` and nothing is written. `prompts.reset` records the current
file and then a tombstone before it removes the file, so a reset is restorable **only when the result carries a `version`**; when the history cannot record it,
the reset fails with `version_record_failed` and the file stays. Restoring writes a new version: a text that the plugin would now refuse is `prompt_invalid`
and nothing is written, and restoring a tombstone is a reset. Secrets in a prompt text are scrubbed from the stored version (it is marked `redacted` and cannot be restored).

## Precedence

1. The `prompt` in the operation's settings of a session type.
2. This folder (and the `prompts` option of the plugin row; the folder wins when both name one operation).
3. The built-in default.

## What is refused

A file is refused, with a message (console, and the `prompts/refused` event), when it:

- does not parse: the front matter is not YAML, has an unknown key, or the template has a malformed or undeclared placeholder
  or a parameter it never uses;
- is named without the `op_` prefix, or names an unknown operation (the file name is not one of the ids above);
- declares no parameters, uses none of the operation's placeholders, and the operation has required parameters, without `plain: true`
  (the message says which parameters the operation fills and that the file must declare them or the operation will not receive them);
- declares parameters other than the operation's.

A refused edit leaves the previous prompt in place (the last good file, else the inline one, else the built-in). Removing a file
falls back to the built-in default.

## Starting from a built-in

`examples/op_<operation>.md` holds the current built-in text and parameters of every operation. Copy one up a level and edit it.
The examples are generated (`bun examples/ExportPrompts.ts`), so they follow the code; do not edit them by hand.
