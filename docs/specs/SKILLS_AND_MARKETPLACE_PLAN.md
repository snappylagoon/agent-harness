# Skills and marketplace: Claude Code compatibility

Status: built on branch `feature/skills-s1-loader` (2026-12-04), except what is listed as not built below. Steps S1 (the compatible loader), S2 (invocation), S3 (roots, precedence, listing budget, hash), S4 (fork, paths), S5 (bundles), S6 (marketplace: docs/MARKETPLACE.md) and S7 (dynamic context, off unless allowed) are built on branch `feature/skills-s1-loader` (config/skills/README.md): a literal body, `allowed-tools` as a string, attached files, the fields `when_to_use`, `argument-hint`, `user-invocable`, `compatibility`, `metadata`, and a `skills/warned` event; the name rule is a warning for now, not a refusal. Not built: skill-scoped hooks (they need the command handlers of HOOKS_PLAN.md), `allowed-tools` as a grant (cannot be: the permission model only narrows), protocol methods and an app screen for the marketplace, npm sources, agents, hooks and MCP in a bundle. It compares the harness's skills with Claude Code's skill and plugin model, lists the gaps as facts of the current code (with the file), and proposes a build order. Read from the code, nothing run. The Claude Code side is from memory of its documentation: check each field against the current docs before building its step.

The rules of the repository apply: `AGENTS.md` (naming, short tests, shared constants, visible commands), `docs/PLUGINS.md`, `docs/COMMANDS.md`, `docs/HOOKS.md`.

## What the harness has

| Area | State |
|---|---|
| Loader | `plugin-skills/src/Directory.ts`: a folder of `SKILL.md` with YAML front matter. Reads `name`, `description`, `parameters`, `loading`, `disable-model-invocation`, `license`, `allowed-tools` |
| Reload | Live, with the last good set kept (`LastGoodSet`, event `skills/refused`) |
| Disclosure | `inline` (whole body in the system message) or `on_demand` (name and description listed; the `skills` tool returns the body) (`agent/src/SkillsTool.ts`, `records/Context.ts`) |
| User invocation | A `$name` mention appends the rendered body (`sessions/src/Commands.ts`), at most 5 skills and 20 000 characters (`SKILL_MENTION_LIMITS`) |
| Listing | `skills.list`, the `/skills` command, the composer's `$` picker |
| CLI export | `writeSkills` (`agent/src/harness/cli/Harness.ts`) copies `SKILL.md` plus `files` into the CLI's home |
| Command arguments | `plugin-commands` has `$ARGUMENTS`, `$1` to `$9` and `argument-hint`: the nearest thing to reuse |

## Gaps: skills

Each gap says what the code does now.

### Blockers (before any compatibility claim)

1. **A real Claude Code skill is refused.** The body goes through `renderPrompt` (`core/src/Prompt.ts`), which uses Python `string.Template` syntax: every `$name` must be a declared parameter, and `$1`, `$HOME` or a bare `$` is a malformed placeholder. A skill with a shell snippet fails to load. Sessions already escape `$` as `$$` for spec skills (`sessions/src/Spec.ts`). The body must become literal text with a fixed set of substitutions; declared `parameters` stay as an optional extension.
2. **`allowed-tools` as a string is dropped without a word.** The Agent Skills standard writes it as a space-separated string; the loader accepts only a YAML array (`Directory.ts`, the `Array.isArray` check). `compatibility` and `metadata` are in `AiSkillSchema` but the loader never reads them.

### Missing

3. **Attached files are never loaded.** The loader reads only `SKILL.md`: `files`, `tools` and `references` stay empty for folder skills. So `scripts/`, `references/` and `templates/` are invisible, the CLI export copies nothing but `SKILL.md`, and the "Files of this skill" listing (`SkillsTool.ts`) never appears for them.
4. **Front matter fields.** Not read: `when_to_use`, `argument-hint` (commands have it), `user-invocable`, `model`, `effort`, `context`, `agent`, `hooks`, `paths`, `shell`. `user-invocable` matters most: `disable-model-invocation` hides a skill from the model but nothing hides one from the person.
5. **Arguments and substitution.** Claude Code: `$ARGUMENTS`, `$0`/`$1`, `${CLAUDE_SKILL_DIR}`, `${CLAUDE_SESSION_ID}`. A `$skill` mention renders with no inputs (`renderedSkill` in `host/src/methods/Commands.ts`), and returns null for a skill that needs one, so the mention silently does nothing.
6. **Dynamic context.** `` !`command` `` (run before the body is sent) is not supported.
7. **`allowed-tools` is stored, not enforced, and cannot be enforced as Claude Code does.** In Claude Code it pre-approves tools while a skill runs (it widens); the permission model here only narrows a request (`agent/src/tools/Permissions.ts`; a skill "never bypasses the enabled list", `Skill.ts`). Decision: record and list it, never act on it. Narrowing while a skill runs would break skills written for Claude Code. Only the commands path reads an `allowedTools` (`host/src/methods/Commands.ts`). Skill `tools` are read by nothing outside `Skill.ts`.
8. **Forked skills** (`context: fork`) have no counterpart. Sub-agent sessions exist (`docs/JOBS_AND_SUBAGENT_SESSIONS.md`) and are the base.
9. **Slash invocation.** `/skill-name` is not a command. The harness has two registries (`skills`, `commands`) and a separate mention path for each; in Claude Code a skill is also a slash command.
10. **Locations and scope.** Only configured directories are read. No personal, project or `.claude/skills` root, no nested discovery, no precedence when two skills share a name, no `plugin:skill` namespace, no activation by file `paths`. Names are any non-empty string; the standard wants lowercase with hyphens, matching the folder.
11. **Description budget.** `availableSkills` (`Context.ts`) has no cap on a description or on the listing, and lists every on-demand skill. With many roots this grows without bound.
12. **Hooks scoped to a skill.** Hooks exist (`docs/HOOKS.md`); a skill cannot carry its own. To confirm before building: whether skills are already a hook source.
13. **Provenance.** The trace records that a skill loaded, with no version or hash of what was loaded.

## Gaps: marketplace and plugin bundles

The harness has no marketplace; the two mentions are non-goals in `HOOKS_PLAN.md` and `SDK_CLI_API_UI_PLAN.md`. Its "plugin" is a Cordis code plugin, not a Claude Code bundle.

1. **Bundle format.** Nothing like `.claude-plugin/plugin.json`: a name and version over skills, commands, agents, hooks and MCP config.
2. **Catalogue.** Nothing like `marketplace.json`, and nothing resolves a source (relative path, GitHub, git URL, npm).
3. **Install state.** Scopes (user, project, local), an enabled flag, a cache keyed by version.
4. **Commands and surface.** `/plugin marketplace add`, `install`, `update`, `uninstall`; protocol methods; an app screen. The Plugins list shows Cordis plugins only.
5. **Trust.** Trust prompts, pinning to a commit, a managed policy of allowed sources. A third-party skill with scripts is arbitrary code: approval, sandbox and protected paths all apply.
6. **Compatibility.** Existing Claude Code plugins need the same front matter and layout, or a documented subset.

## Decisions

| Decision | Proposal | Why |
|---|---|---|
| Compatibility target | Claude Code front matter and layout; `$name` kept as an alias for mentions and for declared `parameters` | Existing skills and plugins work as they are. A conformance set (real Claude Code skills that must load) keeps the two from drifting; gap 1 shows how easily they do |
| Skill locations | Harness folders (`config/skills`, a per-project folder) by default; `.claude/skills` an opt-in root | Reading it silently runs third-party skills nobody chose |
| Script execution | First: a code tool behind approval. Later: declared script tools with a sandbox. `` !`cmd` `` goes through the same approval and protected-path checks as the bash tool, and comes last | It runs before the model sees anything |
| Name grammar | Lowercase, digits, hyphens, matching the folder; refuse others (warn first for existing skills) | Namespacing and precedence need a grammar |
| Skills and commands | Register each invocable skill as a prompt command; one parser for `/` | Avoids a second invocation path |
| Where marketplace state lives | Files in the repository (git is the version), as `SELF_EDITING_AND_TRACES.md` proposes (open decision, line 194); close it there once | One decision, not two |
| Description budget | A per-description cap and a total cap for the listing, set with the discovery roots (S3), not after | The listing grows with every root |

## Build order

Each step is shippable and has its own short tests (`AGENTS.md`).

| Step | Content | Test |
|---|---|---|
| S1 compatible loader | Literal body with a fixed substitution set; `allowed-tools` as string or list; name rules; load `files` (size cap; refuse a symlink, an absolute path and `..`, as `relative()` does in `Harness.ts`); parse the missing fields, warn on one not supported (`skills/refused` is for refusals, add a warning event, not a log line) | A table of real Claude Code skills loads; a malformed one is refused with its path |
| S2 invoke (built) | `user-invocable` honoured, `allowed-tools` recorded only (see gap 7); `$ARGUMENTS`, `$0`/`$1`, `${CLAUDE_SKILL_DIR}`, `${CLAUDE_SESSION_ID}`; mention arguments; `/skill-name` as a prompt command | A skill that needs arguments no longer does nothing on a mention; `/name text` and `$name text` give the body its arguments; `user-invocable: false` is no command and no mention |
| S3 roots (built) | Personal, project and opt-in `.claude/skills` roots; precedence and `plugin:skill` names; description budget; a hash in the trace | Two skills with one name resolve by the table; the listing stays under the cap |
| S4 fork and paths (built; skill-scoped hooks not: they need the command handlers of HOOKS_PLAN.md) | `context: fork` on sub-agent sessions; skill-scoped hooks; `paths` activation | A forked skill's result returns to the parent turn |
| S5 bundles (built; agents, hooks, MCP in a bundle are named, not loaded) | `plugin.json` bundle loaded as skills, commands, agents, hooks, MCP; `plugin:skill` invocation | A Claude Code plugin loads from a folder |
| S6 marketplace (built as commands over files; then the protocol methods `marketplace.*`, skill repository imports and the app's Skills tab, docs/MARKETPLACE.md "The app") | `marketplace.json`, source resolution, install state and scopes, `/plugin` commands, protocol methods, app screen, trust (pinning, managed policy) | Add, install, update, uninstall round trip; an untrusted source is refused |
| S7 dynamic context (built) | `` !`cmd` `` behind approval and the sandbox | The command runs only when approved |

## Open points

- Which Claude Code fields to support exactly: confirm against the current documentation at S1, and list the unsupported ones in `docs/` when built.
- The protocol surface of S6 (a new section in `PROTOCOL_CATALOGUE.md`) is not designed here.
- A sandbox for scripts is not built; S6 cannot install a bundle with scripts safely until it is.
