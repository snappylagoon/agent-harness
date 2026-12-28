---
name: agha-edit-prompts
description: Reads and edits the operation prompts (titles, summaries, memory) with the prompt_get and prompt_edit tools.
when_to_use: The person asks to change, tune, shorten or reset the prompt the app uses for a title, a summary, a memory step or another operation, or asks what it says.
loading: on_demand
---
Context: these are the prompts of the app's own operations, not your system prompt. A prompt id is `op_` plus the operation (`op_title_generate`). Reference: `config/prompts/README.md`.

Do not write into the prompts folder. The tools check the text.

1. `prompt_get` without `id`: lists the ids.
2. `prompt_get` with `id`: gives the built-in text, `overridden`, `fileText` and `refused`.
3. Edit `fileText`. Keep every parameter the operation gives. Change only what was asked.
4. `prompt_edit` with `id` and the whole file as `text`. The person approves. A refused text comes back as an error: fix it and call again.
5. `prompt_edit` with `reset: true` removes the override.

The next operation uses the new text. No restart.

## Care

- Keep prompts short and plain.
- Say what you changed. Say that `reset` undoes it.
- If `refused` is set for a prompt you did not touch, tell the person. Do not overwrite it.
