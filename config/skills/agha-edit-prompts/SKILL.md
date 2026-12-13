---
name: agha-edit-prompts
description: Explains how to read and edit the operation prompts, the texts the app uses for its own model calls (titles, summaries, memory), with the prompt_get and prompt_edit tools.
when_to_use: The person asks to change, tune, shorten or reset the prompt the app uses for a title, a summary, a memory step or another operation, or asks what that prompt says.
loading: on_demand
---
# Editing the operation prompts

Full reference: `config/prompts/README.md`. These are the prompts of the app's own operations, not your system prompt. Plugin: `prompts-directory` (`packages/plugin-prompts`). A prompt id is `op_` plus the operation (`op_title_generate`).

## Use your tools, not the files

**To read a prompt call `prompt_get`; to change or reset one call `prompt_edit`.** Do not write into the prompts folder yourself: the tools check the text with the same rules as the app's Prompts settings, and a bad text writes nothing.

1. `prompt_get` with no `id` lists the ids. With an `id` it returns the built-in prompt, the one that runs now, whether a file overrides it (`overridden`), the file text to start from (`fileText`) and why the file is refused (`refused`), if it is.
2. Edit the `fileText` (front matter with `description` and the `parameters` the operation fills, then the template) and keep every parameter the operation gives. Change only what the person asked for.
3. `prompt_edit` with the `id` and the whole file as `text`. The person is asked before every call and sees the id and the exact text. A refused text comes back as the error; fix it and call again.
4. `prompt_edit` with `reset: true` removes the override, so the built-in runs again.

The next operation call uses the new text at once; no restart. A refused file leaves the previous prompt running.

## Care

- Keep prompts short and plain; the shipped ones are terse on purpose.
- Say what you changed, and that `reset` undoes it.
- If `refused` is not null for a prompt you did not touch, tell the person; do not overwrite it unasked.
