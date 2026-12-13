---
name: agha-add-skill
description: Explains how to create or add a skill to the agent-harness, by writing a SKILL.md folder, installing a marketplace plugin, or importing a skill repository.
when_to_use: The person asks to create, write, add, install, import, edit or debug a skill, or asks why a skill is not listed or not loading.
loading: on_demand
---
# Adding a skill to the agent-harness

Full reference: `config/skills/README.md` (front matter, calling, dynamic context) and `docs/MARKETPLACE.md` (bundles, marketplaces, imports). Read them if this page is not enough.

## Pick the route

| Goal | Route |
|---|---|
| Write one yourself | A folder with a `SKILL.md` in a skills folder (below), or the `skill_create` tool when the engine mounts `skills-authored` (the desktop app does): it writes the folder and lists the skill at once, after the person approves |
| Take skills from a plugin catalogue | Settings > Skills > Add skills > a marketplace, then Install the plugin; or the `/plugin:*` commands |
| Take a repository that is only a tree of `SKILL.md` folders | Settings > Skills > Add skills > skill repository (`owner/repo`, a git URL or a folder); it is imported as a bundle |
| Ship skills and commands together under one name | A bundle: `.claude-plugin/plugin.json` with `skills` and `commands` folders |

Anything fetched from outside is shown first (source, commit, skills, script files, what is not loaded) and kept only after the person confirms. Never confirm for them.

## Write a skill

1. Make `<skills folder>/<name>/SKILL.md`. Folder name: lowercase words joined by hyphens (`release-notes`). `name` in the front matter matches it.
2. Front matter, then the body:

   ```markdown
   ---
   name: release-notes
   description: Writes release notes from the git log.
   when_to_use: The person asks for release notes or a changelog entry.
   loading: on_demand
   ---
   Run `git log` for the range, group by type, write one line per change.
   ```

3. Fields that matter:
   - `description` and `when_to_use`: what the model reads to choose the skill. Be specific; past 1,536 characters they are cut.
   - `loading`: `inline` puts the body in the system message; `on_demand` lists it and the `skills` tool gives the body. Prefer `on_demand`.
   - `disable-model-invocation`, `user-invocable`, `paths` (offer it only where a matching file exists), `context: fork` (hand it to a sub-agent), `parameters` (the body becomes a template with `$name`).
4. Put long text in `references/` and scripts in `scripts/` beside it. Name them in the body. Every other file under the folder is attached (200 files, 256 KiB each, 2 MiB in all; no symlinks, UTF-8 text only).
5. In the body use `$ARGUMENTS`, `$0`, `$1`, `${CLAUDE_SKILL_DIR}`. Without `parameters` a `$HOME` stays literal.
6. A command in backticks after `!` runs only if the `skills-directory` row sets `dynamicContext.allow` and the command matches it. Do not rely on it.
7. `allowed-tools` is recorded, never a grant; the permission settings decide.

## Where the folder goes

- The repository: `config/skills/` (the `skills` row of `config/plugins.yaml`). Edits are followed live while the kernel watches.
- Another folder: add it to `directory` or `directories` of the `skills-directory` row. The first folder wins on a name clash.
- Claude Code's folders: `claude: { home, project, nested }` on that row reads `.claude/skills`.

## Check it

- Settings > Skills > Skills in use, or `/skills`, lists it and its source.
- Not listed: look for a `skills/refused` event (bad SKILL.md; the last good set keeps serving) or `skills/warned` (an ignored field, a skipped file, a name off the grammar). `/doctor` and the trace show them.
- Call it with `$name text` or `/name text`; the model calls it with the `skills` tool.
- `model`, `effort`, `hooks` and `shell` in the front matter are not supported yet and are ignored.

## Tests

A loader change needs a test in `tests/seams/Skill*.test.ts`. A plain new skill file needs none. If you touched `docs/`, run `bun run docs:check`. For code changes, run `bun run test:guards`.
