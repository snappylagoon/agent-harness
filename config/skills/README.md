# Skills

A skill is a folder with a `SKILL.md`: YAML front matter, then the body. The `skills-directory` plugin reads every folder under its directory.

```
config/skills/release-notes/
  SKILL.md
  scripts/changelog.sh
  references/style.md
```

## Front matter

| Field | Meaning |
|---|---|
| `name` | The skill's name; the folder's when unset. Lowercase words joined by hyphens, as the folder (a warning otherwise) |
| `description` | What it does; listed to the model for an `on_demand` skill |
| `when_to_use` | When the model should reach for it |
| `hidden_when_tools_loaded` | A list of tool names. While every one is loaded in the turn, the skill is left out of the on-demand listing and the catalogue check (the tools do its job). It still loads by name. Absent or empty: never hidden |
| `argument-hint` | The arguments it takes, shown to a person |
| `context`, `agent` | `context: fork` hands the skill to a sub-agent; `agent` names which |
| `paths` | Globs: the skill is offered only when the working folder holds a matching file |
| `loading` | `inline` (the body is in the system message) or `on_demand` (listed; the `skills` tool gives the body) |
| `disable-model-invocation` | `true` keeps it from the model |
| `user-invocable` | `false` marks a skill only the model calls: no `$name`, no `/name` |
| `allowed-tools` | Tool names, a string (`Read Grep`) or a list (recorded, listed) |
| `license`, `compatibility`, `metadata` | Recorded (`compatibility` is text in the standard; a mapping is accepted too) |
| `parameters` | A list of `{name, required, description}`: the body is then a template, `$name` placeholders and `$$` for a dollar |

Without `parameters` the body is literal text: a `$HOME` or a `$1` in it stays as written.

Not supported yet (named in a `skills/warned` event and ignored): `model`, `effort`, `hooks` (a skill-scoped hook needs the command and HTTP handlers of docs/specs/HOOKS_PLAN.md, not built), `shell`. Fields no tool here reads are named in one warning per skill. The fields skills of other ecosystems carry for themselves (`version`, `author`, `platforms`, `tags`, `dependencies`, `prerequisites` and the like) are not warned about.

## Skills the harness ships

`browser-requests` (how an agent makes requests in the visible in-app browser: consent, bounded snapshots, research and posting workflows; docs/BROWSER.md) is also built in, and so is `computer-use` (how an agent looks at and drives one granted window of the person's Windows desktop: consent, bounded snapshots, stop and ask; docs/COMPUTER.md). `agha-add-skill`, `agha-add-tool` (how an agent writes a script tool and its paired skill; docs/SCRIPT_TOOLS.md), `agha-add-mcp`, `agha-edit-core` (how an agent edits the core in its own worktree and proves it in a candidate), `agha-edit-ui`, `agha-edit-models`, `agha-edit-prompts`, `agha-worktrees` (how an agent creates, inspects, syncs, and cleans up project git worktrees with `worktree_read` and `worktree_write`), and `agha-shell-files` (how to list, read, write and edit files with the shell tool alone; one reference per platform: Linux, macOS, Windows PowerShell, and a mobile placeholder) explain how to configure the harness itself. They are the `agha-*` folders here; the `skills-internal` plugin embeds them in the program for the desktop engine (docs/MARKETPLACE.md, "Internal skills"). Do not also mount this folder with a `skills-directory` row in an engine that mounts `skills-internal`.

## Calling a skill

A person calls it with `$name text` (a mention, docs/COMMANDS.md) or `/name text`; the model calls it with the `skills` tool (optional `arguments`). The body is sent with these substituted, in one pass: `$ARGUMENTS` (the text), `$0`, `$1` and `$ARGUMENTS[N]` (its words, from 0; quote a word to keep spaces), `${CLAUDE_SKILL_DIR}` (the folder), `${CLAUDE_SESSION_ID}`. With `/name`, arguments no placeholder took are appended as `ARGUMENTS: <text>`. `user-invocable: false` keeps a skill from `$name` and `/name`.

`allowed-tools` is recorded and listed, never enforced: the permission settings only narrow what a turn may do (`docs/AGENT_LOOP.md`), so a skill cannot widen them the way Claude Code's pre-approval does.

## What a skill refers to

`skills.list` and `skills.get` rows say what a skill costs in context: `tokens` is `{ listing, body, files }`, an estimate (`tokens_method` is `estimate`, never exact; docs/PROTOCOL.md, "Token counts"). `skills.get` lists the tools and MCP servers a skill refers to, resolved against the live registry (never a grant). A reference is `declared` (an `allowed-tools` entry: an exact id, a bare MCP tool name or a pattern), `detected` (a registry tool id or MCP server id written as a whole word of the body, on word boundaries) or `own` (a script tool of the skill's own folder). Its status is `found` (mounted and on), `disabled` (mounted, switched off, or in a session that does not have it on), `missing` (nothing answers to it) or `ambiguous` (a bare name fits tools of more than one MCP server; `candidates` lists them). `skills.list` gives the `reference_count` and the `broken_count` (every status but `found`). Pass a `session_id` to judge them in that session; with none, a mounted tool is `found`. A skill cannot name a tool group in `allowed-tools`, and a broken reference raises no load-time warning (nothing is added to `skills/warned`).

## Where skills come from

`skills-directory` reads the folders of `directory` and `directories` in order. When two skills have one name, the first folder wins and the other is named in `skills/warned` (mount one row with `directories` to set the order; a second row with the same names fails on the registry). `prefix: "plugin:"` makes the names `plugin:skill`, and the `/plugin:skill` command.

Claude Code's folders are read only when asked for: `claude: { home, project, nested }` adds `<home>/.claude/skills`, `<project>/.claude/skills` and, with `nested`, every `.claude/skills` up to four folders below the project, after the configured ones (they lose to them). A folder that is not there is skipped.

### Skill roots

`external: { home, project, codexHome, nested, sources }` adds the skill folders of other harnesses, read-only: `skills.put` never writes there, they are not in `directory` or `directories`, and `skills.list` gives the harness as `origin` (`SkillOrigin` in `packages/core/src/SkillOrigin.ts`; the app shows it as a label in the Skills tab and the pickers). `sources` limits it to some of `dsh`, `agents`, `antigravity`, `claude`, `codex` (default all). A folder that is not there is skipped. `home: "~"` is the OS home (a config file cannot know it); `claude` keeps working.

| Origin | Project roots (from `project` up to the folder with `.git`) | Person roots |
|---|---|---|
| `dsh` | `.dsh/skills` | `<home>/.dsh/skills` |
| `agents` | `.agents/skills` | `<home>/.agents/skills` |
| `antigravity` | `.agent/skills` | `<home>/.gemini/config/skills`, `<home>/.gemini/antigravity/skills` |
| `claude` | `.claude/skills` (with `nested`, also below the project) | `<home>/.claude/skills` |
| `codex` | `.codex/skills` | `<codexHome>/skills` (default `<home>/.codex/skills`) |

Order of precedence (first wins): `directory` and `directories`, then the project roots, then the person roots; in each, the order of the table. The loser of a name is named in `skills/warned`, with the folder that won. The desktop app (`apps/agent-harness-api/resources/plugins.desktop.yaml`, row `skills-directory`) turns on the person roots; it has no `project` (a config file does not know the open project), so the project roots are read only where `project` is given.

The on-demand listing in the system message is capped: a description (with its `when_to_use`) at 1,536 characters, the listing at 8,000; past that the next skills are names only, and past twice that they are counted in one line. A skill is loadable by name whether it is listed or not (`SKILL_LISTING_LIMITS`). A skill with `hidden_when_tools_loaded` is also left out of the listing and the catalogue check while every tool it names is loaded; when one of them is not loaded, it is listed again.

A skill's entry has a `version`: a short hash of its text, files and fields. The trace records it with each call of the skill (a `$name` mention, the `skills` tool), so it names the exact text that was used.

`context: fork` asks the model to hand the skill's task to a subagent (`agent` names which). The assignment uses the available `agent_*` tools; `!delegate` is the shipped user-prompt example for asking for an assignment. `paths` (globs, a comma separated string or a list) offers the skill only in a session whose working folder holds a matching file.

## Dynamic context

`` !`command` `` in a body, or a fenced block that opens with three backticks and `!`, is replaced by the command's output when the skill is invoked. It is **off** unless the `skills-directory` row gives `dynamicContext: { allow: ["git status", "git log *"], timeoutMs, maxChars }`: then a command runs only if it matches one of `allow` (`*` is any run of characters, over the whole command as written). It is started directly, with no shell (no pipe, no `&&`, no redirect, no expansion), in the skill's folder, with a time limit (10 s) and a cap on its output (20,000 characters). Only `${CLAUDE_SKILL_DIR}` and `${CLAUDE_SESSION_ID}` are filled in inside a command, never an argument, so what a person types cannot reach it. A command that is off, not allowed, fails or runs too long leaves a line that says so (`[command not run: ...]`) in its place.

## Attached files

Every other file under the folder is attached: `skills` tool lists them, and a CLI harness gets them beside the `SKILL.md`. At most 200 files, 256 KiB each and 2 MiB in all; a symbolic link, a file that is not UTF-8 text and a file past a cap is left out, each named in `skills/warned`. `.git` and `node_modules` are not read. An edit to any of them reloads the skill while the kernel watches.

The plan for what is next (arguments, enforcement, `/skill-name`, more locations, bundles, a marketplace): docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md.

## How the model finds and reads a skill

An `on_demand` skill is listed to the model by name and description (cut by size at 8,000 and 16,000 characters) and loaded with the `skills` tool. The same tool reaches the rest with an `op`: `list` (`{ query?, offset?, limit? }`: name, description, resource counts by kind and `loaded`, sorted and paged; `query` finds a skill the listing cut; `loaded` is read from the conversation's transcript, so it is right after a resume), `file` (`{ skill_name, path?, offset? }`: the skill's files, or one as text, whether the skill is loaded or not; a script is returned and never run; a non-text asset is listed with its size) and, from the per-request check, a note "Skills that may fit this request" with the name and description of each pick, never a body (docs/AGENT_LOOP.md). A resource's kind is its first path segment: `references/`, `assets/`, `scripts/`, else `other`.
