---
name: agha-add-skill
description: Adds a skill to the running app so it shows in Settings > Skills. Never writes into the repository or a folder you can reach.
when_to_use: The person asks to create, write, add, install, import, edit or debug a skill, or asks why a skill is not listed.
loading: on_demand
---
Context: the person wants a skill in the app, not a file in a repository.

## Rule

Call `skill_write`. It writes the skill to the app's own skills folder. The skill is listed at once. The person approves the call.

To read your own skills before an edit, call `skill_read`: `op` `list` (default) lists them, `get` gives one with its body and files. It asks no one.

To load any skill to follow it, call `skills`: `op` `list` finds skills, `load` gives one, `file` reads a file of one.

Never write a `SKILL.md` into `config/skills/`, the workspace, or any folder you can reach. The app does not list those.

If `skill_write` is not in your tools, stop. Say so. Tell the person to use Settings > Skills > Add skills. Do not use another route.

## Input of `skill_write`

- `op`: `create` (default) or `edit`. An edit changes your own skill. Fields you leave out stay as they are.
- `name`: lowercase words with hyphens, such as `release-notes`.
- `description`: what the skill does. One or two sentences.
- `when_to_use`: what the person asks when it applies.
- `body`: the instructions, in markdown.
- `loading`: `on_demand` (default) or `inline`.
- `disable_model_invocation`: `true` when only the person calls it (`/name`).
- `user_invocable`: `false` when only you call it.

A taken name is refused on `create`. Nothing is replaced.

## Other routes (the person does these)

- Plugin catalogue: Settings > Skills > Add skills > a marketplace. Then Install.
- Repository of `SKILL.md` folders: Settings > Skills > Add skills > skill repository.
- Skills with commands: a bundle (`.claude-plugin/plugin.json`).

The app shows anything fetched first. Never confirm for the person.

## Write the body

- Open with one line of context: where the skill applies and why.
- Short sentences. One idea each. Active voice. Simple words.
- Steps as a numbered list. No long prose.
- Long text goes in `references/`. Scripts go in `scripts/`.

## Check

- Settings > Skills, or `/skills`, lists it.
- Not listed: look for a `skills/refused` or `skills/warned` event. `/doctor` shows them.
- Call it with `$name` or `/name`.
- `model`, `effort`, `hooks` and `shell` in the front matter are ignored.

Reference: `config/skills/README.md`, `docs/MARKETPLACE.md`.
