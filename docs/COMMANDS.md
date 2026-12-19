# Commands

A **command** is something a person starts by name, `/name`, in the chat: `/rename Quarterly review`, `/review src/a.ts`, `/queue`. It is never
called by the model. Commands sit on the kernel's plugin system: a `commands` registry that plugins register entries in, a directory
plugin that reads command files, and one built-in plugin per domain. The engine side (the registry, the resolver, the methods, the message gate)
is described here; the composer's `/` and `$` pickers are the app's ([APP.md](APP.md)). The plan and its phases are in
[specs/CHAT_COMPOSER_PLAN.md](specs/CHAT_COMPOSER_PLAN.md).

## Three kinds

| Kind | What it is | What `commands.run` does | Example |
|---|---|---|---|
| `prompt` | a template (a markdown file, or code) that expands into the message sent to the model | sends the expansion as a message, as `turns.start` does (queued when a turn is running) | `/review`, `/delegate` |
| `action` | host code that does something with no model call, with the caller's rights | runs it, answers `{ ok, message, effects }` | `/rename`, `/archive`, `/pwd` |
| `client` | something the app does (opens a view, changes a view setting) | answers `{ client_action, arguments }` for the app to perform | `/queue`, `/theme`, `/settings` |

The composer classifies command syntax before sending a message. Typed commands,
Enter, Send and picker selections share `commands.run`; a fresh tab and staged
attachments cannot make a command fall through to `turns.start`. Unknown,
disabled, invalid and failed commands keep the draft and show feedback. A command
with attachments asks to remove them first, retaining both draft and files.
Non-command text and paths such as `/etc/hosts` follow the normal message path.

`commands.run` uses `POST /api/v1/harness/commands/run` with optional `session_id`.
The existing `POST /api/v1/harness/sessions/{session_id}/commands` URL remains an
alternate route. Without a session, the same server resolver validates app
commands (including arguments, permissions and confirmation); actions and prompt
commands answer "Open a chat before running?" with no session or turn creation.
Session-specific app actions may still say that their UI is unavailable until a
chat is open. In a session, prompt commands expand and start through the command
runner; only then does the host create their model request.

`/test-chat-messages` uses this ordinary command route, including in a fresh tab.
It displays removable local Markdown/rich-block samples without saving
conversation messages or making a model request. See
[Streaming Markdown](STREAMING_MARKDOWN.md).

## The registry entry

The kernel has a `commands` registry (`ctx.commands`, `Registry<ICommandEntry>`) mounted like `skills` and `tools`; a plugin that `inject`s it
registers with `ctx.commands.register(id, entry, ctx)`, the entry is removed when the plugin goes, and `kernel.provenance.of("commands", id)` names
the plugins row, module and version that provides it. The id is the name a person types; a plugin may namespace it (`git:status`).
`ICommandEntry` (`packages/kernel/src/Entries.ts`, no application imports):

| Field | Meaning |
|---|---|
| `kind` | `prompt`, `action` or `client` (`CommandKind`) |
| `description`, `arguments` | what it does; the arguments, each `{ name, description, required, type, choices? }`, `type` one of `string`, `number`, `boolean`, `enum`, `session`, `file` |
| `argumentHint` | the one-line form (`[title]`); left out: made from the arguments |
| `access` | `read`, `write` or `admin` (`CommandAccess`): what the command may change |
| `requires` | what the caller must be allowed to do to the session: `view`, `run` or `admin` (the access policy's actions); left out: from `access` |
| `confirm` | the client asks "are you sure" first; the engine refuses the run until the request says `confirmed` |
| `modelInvocable` | only `false` has a meaning: no command is offered to the model |
| `template` | a `prompt` command's text, with `$ARGUMENTS`, `$1` to `$9` and `$name` |
| `handler(values, context)` | an `action` command's code; `context` is `{ sessionId, caller, host }` and returns `{ ok, message, effects }` |
| `clientAction` | a `client` command's id, which the app maps (the table below) |
| `origin`, `override`, `name` | where it came from (`builtin`, `user`, `workspace`, `plugin`); whether a file replaces a built-in; the name when it is not the id |

## Resolution is a state machine

`resolveCommand` (`packages/plugin-commands/src/Resolve.ts`) is pure: from the catalogue, the policy of the session, what the caller may do and the
arguments it returns one `Resolution`, a discriminated union (`ResolutionKind`). It moves through fixed steps and stops at the first that refuses:

```
lookup --none--> unknown { suggestions }
   |
standing/policy --off--> disabled { not_enabled | disabled | workspace_off | colliding | shadowed | malformed }
   |
permission --no--> forbidden { requires }
   |
arguments --bad--> invalid_arguments { problems with the hint }
   |
confirmation --missing--> needs_confirmation
   |
plan --> resolved { prompt: the expanded text | action: values and handler | client: the action id }
```

The host carries the result out with one exhaustive `switch` (`assertNever` from `@agent-harness/core`): the five refusals become the errors
`command_not_found` (with `details.suggestions`), `command_disabled`, `command_forbidden`, `command_invalid_arguments` (with `details.hint` and
`details.problems`) and `command_needs_confirmation`; a resolved command is sent, run or handed back. The same resolver serves `commands.run`, `commands.list`
and the message gate.

**Arguments** (`packages/plugin-commands/src/Arguments.ts`). Positional words fill the declared arguments in order; `name=value` fills one by name (the value may be quoted); a
word may be quoted (`"two words"`), and a quote only starts a word, so an apostrophe inside stays text. The last declared argument, when it is a string, takes
the rest of the line (`/rename My new title`). Numbers, booleans (`true`, `yes`, `on`, `1`) and enums are checked; every problem is listed with the usage hint
(`<file> [note]`). A prompt command that declares nothing takes free text for `$ARGUMENTS`; an action or client command that declares nothing takes none.

**Templates** (`packages/plugin-commands/src/Template.ts`). `$ARGUMENTS` is the text after the name as typed, `$1` to `$9` its words (unquoted), `$name` a declared argument (empty when
it was left out), `$$` a dollar sign. One pass: what a value holds is never expanded again, so an argument cannot smuggle a placeholder in. A `$word` that
is no argument stays as written.

**Names and collisions.** A name is lower case letters, digits, `-` and `_`, joined by `:` for a namespace. When two commands have one name the catalogue says
which answers: an `override: true` file (never one of a working folder) first, then a built-in, then another plugin, then the user's files, then a working
folder. The others are listed (`standing`: `shadowed` by an override, or `colliding`) and cannot run, so nothing is resolved silently. A built-in cannot be
shadowed unless the file says `override: true`; the app shows the badge.

## Command files

`@agent-harness/plugin-commands/Directory` (plugin `commands-directory`) reads a folder of markdown files. The file name is the command name, a subfolder is a
namespace (`git/status.md` is `/git:status`), `README.md` is not a command. Front matter: `name`, `description`, `arguments` (a list of names, or tables with `name`,
`description`, `required`, `type`, `choices`), `argument-hint`, `model`, `allowed-tools` (both recorded and shown, not applied to the turn in this phase),
`confirm`, `override`. The body is the template. The examples are in `config/commands/` (`/review`, `/explain-file`, `/summarize`, `/commit-message`,
`/test-plan`; the built-in `/explain <key>` explains a setting, so the file takes another name); `config/commands/README.md` shows the format.

Plugin options: `directory` and `directories`, `prefix` (`team-` makes `/team-review`), `create` (make the folder when it is not there), `watch` (follow the folder even when the kernel does not watch: the desktop app's engine never does, and its row sets it, so a file dropped into the folder is a command at once), `workspace` (below). A folder
that is not there has no commands and is not an error. While the kernel watches (or the row says `watch`), an edit, an addition or a removal is followed in place; a file that cannot be
read is refused by name (`CommandRefused`, the event `commands/refused`, the console) and the last good version of it keeps serving; unmounting removes the
commands. `createHost({ commands })`, `agha serve --commands <dir>` and `AGENT_HARNESS_COMMANDS_DIR` fill the `directory` of every row that names none: the desktop app sets
it to `<app data>/commands`, and the row has `create: true`.

`@agent-harness/plugin-commands/Examples` (plugin `commands-examples`) registers the same five example files, embedded in the program, so the compiled sidecar has them
with no folder to ship. Leave the row out to have none.

### The working folder's commands (untrusted)

With `workspace: true` the directory plugin also provides the `commandsWorkspace` seam, which reads `<working folder>/.commands` of a session (the folder the file
tools work in). That content can hold prompt-injection text, so it is off twice over: the plugin option is false by default, and a session reads it only when its
settings say `commands.workspace: true` (a session type's, which a session cannot turn on itself). Such commands are `origin: workspace` and the app must show
it. They are read at each list or run, never registered, never override anything.

## The built-in commands

One plugin per domain, so a deployment can leave a domain out of its plugins file. Each action calls the host's public methods with the **caller's** identity and
nothing else, so it never gains a right; what the engine refuses (a widening of a session's settings by a plain caller) it refuses here too.

| Plugin | Commands |
|---|---|
| `Sessions` | actions `/rename [title]` (a title is a person's own rename, with none the automatic title now: both are `sessions.operations.run` of the title operation), `/export [md\|json] [name]` (the transcript into the working folder, `sessions.export`), `/archive` (confirm), `/restore`, `/delete` (confirm), `/branch`, `/label key=value`, `/regenerate`, `/retry`; client `/new [model]`, `/edit`, `/resume <session>` |
| `Turns` | actions `/stop`, `/steer <text>`, `/approve`, `/deny`, `/compact [instructions]` (summarise the history now, `sessions.operations.run` of the session summary, answers `Compacted: 12.4k -> 3.1k tokens`); client `/queue`, `/context`, `/cost`, `/usage`; prompt `/delegate <task>` |
| `Models` | actions `/model <name>`, `/reasoning <level>` (the session labels `model` and `reasoning`), `/limits steps <n\|off>`, `/approvals <ask\|read\|write\|delete>` (the session settings layer); client `/settings` |
| `Memory` | actions `/remember <text>`, `/forget <text>` (confirm); client `/memory`, `/labels` |
| `Files` | action `/pwd`; client `/attach`, `/files`, `/workspace` |
| `Debug` | client `/delegates`, `/agent`, `/skills`, `/tools`, `/plugins`, `/trace`, `/doctor`, `/explain <key>` |
| `Client` | client `/help [name]`, `/theme [mode]`, `/sidebar`, `/version`, `/search [query]`, `/test-chat-messages` |

The three that run the engine on demand (`/compact`, `/export`, `/rename` with no title) call `sessions.operations.run` (the summary and the title) and `sessions.export` with the caller's identity ([AGENT_SESSIONS.md](AGENT_SESSIONS.md), "Operations by hand"; [HOST.md](HOST.md), "Exporting a session"). A refusal that only says what to do first (`session_busy`, `unknown_operation`, `operation_not_runnable`, `nothing_to_run`, `operation_failed`, `no_workspace`, `invalid_export_name`) is answered as `{ ok: false, message }`, not as an error; any other error goes on. `/export` takes one free-text argument: a first word `md`, `markdown` or `json` picks the format, the rest of the line is the file name.

### What a client command asks of the app

`client_action` is one of these (`ClientAction`, `packages/plugin-commands/src/ClientActions.ts`); `arguments` carries the parsed values.

| `client_action` | Commands | The app |
|---|---|---|
| `new_session`, `open_session` | `/new [model]`, `/resume <session>` | a new conversation, optionally with the model; open that session |
| `edit_last_message` | `/edit` | the composer in editing mode for the last user message |
| `open_queue`, `open_context`, `open_cost`, `open_usage` | `/queue`, `/context`, `/cost`, `/usage` | the queue menu; the meter card, cost and usage |
| `open_settings`, `open_memory`, `open_labels` | `/settings`, `/memory`, `/labels` | the session settings dialog, the Memory screen, the labels manager |
| `attach_files`, `open_files`, `open_workspace` | `/attach`, `/files`, `/workspace` | the file picker, the attachments dialog, the working folder |
| `open_delegates`, `open_skills`, `open_tools`, `open_plugins` | `/delegates`, `/skills`, `/tools`, `/plugins` | the sub-agent menu, the skills list of the "+" menu, and the Tools tab of Settings and the plugins modal (`tools.list`, `plugins.list`) |
| `open_trace`, `open_doctor`, `explain_setting` | `/trace`, `/doctor`, `/explain <key>` | the last turn's trace, Settings > Doctor, the explanation of `key` |
| `show_help`, `set_theme`, `toggle_sidebar`, `show_version`, `open_search` | `/help [name]`, `/theme [mode]`, `/sidebar`, `/version`, `/search [query]`, `/test-chat-messages` | the list of commands, `light`, `dark` or `system`, the sidebar, the versions, the history search |

### The app's side

The composer ([APP.md](APP.md), "The pickers, the command runner and the "+" menu's lists") opens a picker on `/` (commands and skills), `$` (skills) and `@` (files and folders; see "Composer triggers" below), runs a command line with `commands.run` when Enter is pressed on a message that starts with a command name, and performs each `client_action` from a table with one handler per id above. The lists come from `commands.list` (with the session), `skills.list`, `tools.list` and `plugins.list`; a `workspace` command carries an "untrusted" badge, one that is off is greyed with its `disabled_reason`, and a `confirm` command asks in a dialog before it runs again with `confirmed: true`. The app sets `expand_commands` on every message it sends.

## The protocol

| Method | What |
|---|---|
| `commands.list` `{ session_id? }` | every command with `id`, `name`, `namespace`, `description`, `kind`, `arguments`, `argument_hint`, `plugin` (the plugins row), `origin`, `enabled` and `disabled_reason`, `allowed` (the caller may run it), `requires`, `access`, `confirm`, `override`, `standing`, `client_action`, `model`, `allowed_tools`, `can_edit` (a file of the user's commands folder: `commands.save` and `commands.delete` may change it). With a session: the session's settings and what its owner may do there |
| `commands.get` `{ command_id }` | `{ command }`: a command of the list with `template` and `file_text` (below) |
| `commands.save` `{ text, command_id? }` (`config:admin`) | write a user prompt command: `{ command }` |
| `commands.delete` `{ command_id }` (`config:admin`) | remove the file of a user command: `{}` |
| `commands.import` `{ text, save? }` (`config:admin`) | check a file text: `{ valid, errors, preview, exists, saved }` |
| `commands.export` `{ command_id }` | `{ text, file_name }` |
| `commands.run` `{ session_id, command, arguments?, confirmed? }` | resolve and run; `arguments` is the text after the name, or an object by argument name. The result is `{ kind: "prompt", command, text, request, turn, queued, waiting_on, created }`, `{ kind: "action", command, ok, message, effects }` or `{ kind: "client", command, client_action, arguments }` |
| `skills.list` | `{ name, description, loading, plugin, inputs, origin, editable, reference_count, broken_count, tokens, tokens_method }`. `origin` is `user` (the only editable one), `bundle:<name>`, `internal`, `shipped`, or the harness folder the skill was read from, read-only: `claude`, `dsh`, `agents`, `codex`, `antigravity` (the `external` roots of `skills-directory`, `config/skills/README.md`, "Skill roots"). `tokens` is `{ listing, body, files }`, an estimate (`tokens_method` is `estimate`) of the skill's listing line (always in context), its instructions and its attached text files |
| `tools.list` `{ session_id? }` | `{ name, description, access, enabled, workspace, plugin, server, tokens }`; `server` is the MCP server of a `server___tool` name (null otherwise) and `tokens` an estimate (`tokens_method` is `estimate`) of the tokens the tool's definition adds to every request; `enabled` is the session's `agent.tools.enabled` (unset: every tool); `workspace` only for the session's owner |
| `plugins.list` | `{ id, module, registries, version, status }`; never the row's options, which may hold secrets |

Unknown command: the error `command_not_found` carries `details.suggestions`; the app then sends the text as an ordinary message, like a typo of a slash. A command
with `confirm` is refused (`command_needs_confirmation`) until the request says `confirmed: true`. The token must hold the scope of what the command needs
(view `sessions:read`, run `turns:run`, admin `sessions:write`), besides `turns:run` for the method. Every list is read-only. Errors and scopes:
[PROTOCOL.md](PROTOCOL.md), [specs/PROTOCOL_CATALOGUE.md](specs/PROTOCOL_CATALOGUE.md) (4.16).

## Writing, importing and exporting

A person adds, edits, removes, imports and exports their own prompt commands through the host: one `<name>.md` per command, flat, in the folder `createHost({ commands })`
names (`commandsDir`; the desktop app's `<app data>/commands`). A host with no such folder answers `commands_not_configured` (501) to every write. The folder is the one the
`commands-directory` plugin reads, and a write or a removal re-reads it at once (the `commandsFiles` service of the plugin: `directory` and `refresh()`), so the command is
listed and runnable straight away, with no watcher in between.

| Method | Scope | What |
|---|---|---|
| `commands.get` `{ command_id }` | `*` | the list view and `template` (the body; empty for an action or a client command) and `file_text`: the file as written for a command with `can_edit`, else the file a prompt command would be saved as (what to copy into a new command). `command_id` is the `id` of `commands.list` (a name, with or without the slash, is also taken) |
| `commands.save` `{ text, command_id? }` | `config:admin` | `text` is the whole file. With `command_id` a command of the folder is updated (a changed `name` renames the file); without it a new one is made and `name` is needed in its front matter. Result `{ command }` as `commands.get` |
| `commands.delete` `{ command_id }` | `config:admin` | removes the file; `{}` |
| `commands.import` `{ text, save? }` | `config:admin` | `{ valid, errors: [{ path, message }], preview, exists, saved }`: `preview` is `{ name, description, arguments, argument_hint, template, file_text }`; `exists` says a command of that name is listed; `saved` is the command when `save: true` and it was valid. A text that does not read is `valid: false` with why, not an error. It writes only with `save` and runs nothing |
| `commands.export` `{ command_id }` | `*` | `{ text, file_name }`: the file as written for a command of the folder that names itself, else the file it would be saved as (`name`, `description`, `argument-hint`, `arguments`, body); `file_name` is `<name>.md` |

`can_edit` is true only for a file directly in the folder (origin `user`); a built-in, a plugin's example, a working folder's command and a file in a subfolder (a namespace) are
read-only: `commands.save` with their id and `commands.delete` answer `command_read_only` (403), and the way to change one is to copy its `file_text` into a new command.

**What a save checks, on the server.** The text goes through the same `parseCommandFile` the plugin reads a file with, before anything is written (so what is written is a
file the plugin accepts), and then through the rules of a saved file:

- the name matches `COMMAND_NAME` and is flat: a `:` (a namespace) is refused;
- `override: true` is refused: it could shadow a built-in such as `/approve` or `/delete`;
- `confirm: true`, `model` and `allowed-tools` are refused (the last two are recorded but never applied; a saved file should not claim what it does not do);
- a new command whose name any command has (a user file, a built-in, an example) is `command_exists` (409).

A text that fails any of these is `command_invalid` (422) with the reason as its message, and nothing is written. The write is atomic (a temporary file the plugin does not read, then
a rename). Errors: `command_invalid` 422, `command_exists` 409, `command_read_only` 403, `command_not_found` 404, `commands_not_configured` 501 (`CommandFileErrorCode`, `@agent-harness/core`).

The app's **Prompts** tab in the settings (`/settings?tab=prompts`, [APP.md](APP.md), "Prompts") is the library of the user's own prompt commands over these methods: write, import, export, duplicate a shipped one, delete.

Tests: `tests/host/CommandFiles.test.ts` (the host methods), `tests/commands/Directory.test.ts` (`commandsFiles`).

## The message gate

`turns.start` and `turns.steer` take `expand_commands` (default false; the app sets it). A message that starts with `/name` then goes through the same resolver
(`ICommandGate`, a port of the session layer that the host fills): a prompt command's expansion is stored in place of what the model reads (and the typed line stays for the person: "How a prompt command is stored" below); a name no command has is
the message as typed; a command that is off, forbidden or wrongly called refuses the send with its `command_*` code; an action or a client command is refused with
`command_not_expandable` (a send has no one to confirm and no app to hand it to: run it with `commands.run`). `commands.run` for a prompt command sends through the same
path. The expansion is recorded with the prompt-expansion hook event (`user_prompt_expansion`, `kind: command`, the name of the command and the names of the arguments,
never their values, [HOOKS.md](HOOKS.md)); an action's changes appear in the session trace like any other call, and `kernel.provenance` records a `command` use. The
CLI's `agha run` sets `expand_commands`, so `/review src` typed there works.

### How a prompt command is stored

The model must read the expansion, and the person must keep seeing what they typed. So a prompt command is stored as two text parts of the user message, in this order (`withCommandParts`, `commandParts` in `packages/sessions/src/Commands.ts`; the same for the gate and for `commands.run`, which passes the typed line as `SendMessageInput.commandLine`):

| Part | `source` | The person | The model |
|---|---|---|---|
| the line typed (`/review src/a.ts`) | `{ kind: "command_line", name }` | reads it (bubble, queue, edit box, copy, search, export) | never reads it |
| the expansion (`Review the changes. src/a.ts`) | `{ kind: "command", name }` | never sees it | reads it, as before |

The kinds are `TextSourceKind` (`packages/protocol/src/TextSourceKind.ts`: `skill`, `command`, `command_line`); the wire text part (`AiMessagePart`) carries them. The two parts replace the first text part in place, so files and a skill's blocks keep their order, and what the model reads of a message is exactly what it read when the expansion replaced the text: the turn notes, then the expansion, then the files and the skill blocks.

- **The model never reads the typed line.** `aiAgentContextSentMessages` (`aiMessageForModel`) drops it before any request is built, so the cache prefix, the token estimates, the meter (`partTokens` counts it as 0), the recovery trimming, the side calls and the CLI harness prompt see the expansion only; the chat converter (`converters/Chat.ts`) and `history.read` skip it too. `aiMessageSkills` returns skill parts only (a command's expansion is not a skill).
- **Two readers of the text.** `aiMessageText` is what a person reads: the typed line, never the expansion. `aiMessageModelText` is what an operation reads: the expansion in the line's place, as before (the title, the memory recall, a classification, a summary's kept messages, the `user_prompt_submit` gate and the prompt of a hook all see the expansion, as they did). `aiMessageSentText` is the model text plus the skill blocks.
- **The app.** `textOf` shows the typed line and hides the expansion (`isHiddenContextPart`: a skill body or a command expansion); the queue panel and the edit box (`textOfEntry`), copy and edit use the typed line. No badge: the typed `/name args` already reads in the bubble, so a badge would show the same thing twice. The demo backend stores the same two parts (`userContent`).
- **Edit.** A queued command that is edited (`turns.queue.edit.commit`) is expanded again from the new line (a refusal of the gate refuses the edit); its skill parts are kept as before. An edit of a sent command message (`sessions.edit_and_regenerate`) is expanded again too; a message that was not a command is not. A regenerate or a branch copies both parts.
- **The search index and the session export** hold the typed line (`EmbeddingSkipReason.CommandExpansion` skips the expansion); the transcript an operation reads (facts, summary) has the expansion once.
- **Old messages.** A message stored before this (one plain text part holding the template text) is not migrated: it reads and shows as it did, the template in the bubble. Nothing converts it.
- **Proof.** `tests/agent/CommandModelInput.test.ts` builds the model input of a command message in the old and in the new representation (arguments, none, a `$skill` in the line, an attachment, notes, an unknown name) and asserts the provider-bound messages and the token estimate are equal.

## Composer triggers

| Typed | Trigger | Filter | Inserts on choice |
|---|---|---|---|
| `/` + query | Slash (draft start, or after whitespace when the query is empty or starts a known name) | commands and skills, in groups | command: `/name ` (runs when it needs no arguments); skill: `$name ` |
| `/skill:q` | Slash | skills only, query `q` | `$name ` |
| `/cmd:q`, `/command:q`, `/commands:q` | Slash | commands only | as above |
| `$q` | Skills | skills | `$name ` |
| `@q` | Mention (a word start, anywhere) | files and folders | `@path ` |
| `@file:q` / `@folder:q` | Mention | files / folders | `@path ` |

In the open picker Enter picks the highlighted row and never sends it; while the list loads Enter is held; with no row it sends the text as typed. `$HOME` and `$1` (all upper-case, digits or `_`) are shell text and open nothing. A skill chosen from `/` leaves `$name ` in the box, so the expansion below still works. An unknown prefix (`/foo:bar`) is an ordinary query. A path is inserted absolute, in quotes when it has a space; an email (`a@b`) never opens the picker. `@path` is not expanded on the server: it stays text, and the agent's file tools reach the same folders. The `@` list is `files.find` ([FILES.md](FILES.md), "Finding files by name"): in a chat it searches the session's workspace and shared folders, in a project its own folder and repos, and a project never shows another's files.

## Skill mentions

A `$name` in a message sent with `expand_commands` (the composer's `$` picker inserts `$skill-name ` and the app sets the flag) adds that skill's body to the message as its own record. The stored message stays exactly as typed: each body is a separate text part right after the typed text, with a typed source `{ kind: "skill", name }` (`AiText.source` in core; no source on typed text). The model sees the same text as before, after the typed text:

```
[Skill: name]
<the skill's body, rendered with no inputs>
[/Skill]
```

- **What is a mention.** A `$` at the start of a word followed by a letter and then letters, digits, `-` or `_`, whose name is a **registered** skill (the `skills` registry). `$5`, `a$b` (a word's end), `$$name` (the escape: it is sent as typed and nothing is appended) and a name no skill has stay literal. Each distinct skill is appended once, in the order first mentioned.
- **Which text is read.** What the person typed: for a command line (`/delegate fix it with $alpha`) the typed line, never the command's own template, so a command file cannot pull skills in. `commands.run` of a prompt command reads its arguments the same way, so both the typed path and the runner expand `/name $skill`: the skill block follows the command's expansion.
- **Explicit means allowed.** A skill kept from the model (`disable-model-invocation`) is still appended when a person mentions it. A skill that cannot be rendered without inputs stays a plain word. The commands settings (`commands.enabled`, `commands.disabled`) do not gate skills: they are the commands'; a setting for skills is not part of this phase.
- **Arguments.** The text after a mention, up to the next mention or the end, is the skill's `$ARGUMENTS` (`skillMentionsWithArguments` in core; `$0`, `$1`, `$ARGUMENTS[N]` are its words, counted from 0; `${CLAUDE_SKILL_DIR}` and `${CLAUDE_SESSION_ID}` are filled in). A mention appends nothing for arguments the body does not use. A skill with `user-invocable: false` is not a mention: it stays a plain word.
- **`/skill-name`.** Each skill a person may call is also a prompt command of its name (registered by `skills-directory`, never offered to the model; a `prefix` makes `plugin:skill`). `/name some text` sends the skill's body with the text as `$ARGUMENTS`, and appends `ARGUMENTS: some text` when the body has no placeholder for it. A built-in command of the same name wins (the skill is listed as colliding).
- **Limits** (constants, `SKILL_MENTION_LIMITS` in core): 5 skills and 20,000 characters of blocks in all. A skill that does not fit is cut and marked (`[... cut: the skill is longer than the room left]`), one that finds no room, or the sixth, is left out, and a last line says so: `[Skill mentions were limited (left out: zeta; cut: big)]`.
- **A state machine.** `expandSkillMentions` (`packages/sessions/src/Commands.ts`) answers a `SkillExpansion`: `unchanged` (no mention names a skill), `expanded` (`appendix`, `blocks`, `skills`) or `truncated` (also `omitted` and `cut`; the limit line ends the last block); the gate carries it out with one exhaustive `switch` (`assertNever`).
- **A separate record.** `aiMessageText` skips a text part that has a skill or command `source` (like a turn note), so every reader of "what the person said" (history search, titles, memory, hooks, the `user_prompt_submit` gate) sees the typed text only; `aiMessageSkills` returns the skill parts and `aiMessageSentText` the typed text plus the bodies (the CLI harness's prompt uses it). A prompt command stores its own two parts: "How a prompt command is stored" above. The wire keeps it: the text part of a message in `sessions.transcript`, `turns.get` and `turns.queue.list` carries `source` `{ kind, name }` (`AiMessagePart` in the protocol; `kind` is a `TextSourceKind`), and the app hides a part that has it and shows a `$name` badge (`textOf`, `skillsOf`; `textOfEntry` for a queued message). Provider converters send every text part and never the `source`, so the model reads the same characters as before. The search index skips a sourced part (`EmbeddingSkipReason.SkillBody`, `skill_body`), and the transcript an operation reads (facts, summary) names it as `(loaded the skill name)` and does not repeat the body. A queued message that is edited keeps its skill parts (the new text is not read for skills again). The session export names a skill part `[Skill: name]` and does not repeat the body. A hook that rewrites the prompt keeps the skill parts.
- **Tools a skill names.** A loaded skill (mentioned, or typed as a reference) that names tools in `allowed-tools` has them checked on the first model pass of the turn. A tool that is enabled but deferred (it waits in the lazy catalog) is loaded for the turn, with an `AiToolsLoaded` record by `skill`; a tool already offered needs nothing. A tool that is disabled, missing, denied (or refused by the catalog) gives the agent event `skill.tools_checked` (`loaded`, `unavailable` with `name` and `why`) and the turn runs. This is never a grant: nothing is enabled, and approvals and deny rules stay above it. The app shows the event as a line under the `skill.loaded` row (docs/APP.md).
- **Typed references.** `turns.start` and `turns.steer` take `references: [{ kind, id, label? }]` next to the text. A `skill` reference is loaded like a mention, even when `expand_commands` is off (a reference is an explicit request): the typed names come first, then the text's mentions, each name once, within the same limits (the merged list is capped at 5). A typed skill the host cannot resolve (unknown, or not user-invocable) is `unresolved`: nothing is appended, the turn runs, and the warning is carried by the session event `skill.loaded` (no model-visible text). A `$word` of the text with no reference stays silent as before. `file`, `folder` and `image` are only recorded; a kind the host does not know is returned in `ignored_references` of the result. The references, the loaded skills and the unresolved names are stored with the queued request (`options.references`, `skills_loaded`, `unresolved`) and the turn tells them once on its first run (`skill.loaded`: `skills` [{ name, size }], `unresolved`, `tools` [], after the separators; nothing when there is nothing to say).
- **Compaction.** A summary keeps the newest body of each skill of the messages it covers, as sourced parts after its text ([COMPACTION.md](COMPACTION.md)).
- **Recorded.** Each appended skill is recorded with the prompt-expansion hook event (`user_prompt_expansion`, `kind: skill`, `source: skills`, `name`, `size` of the block, `argument_keys: []`, [HOOKS.md](HOOKS.md)); the `command` kind stays the commands'.

## Settings

The shared base settings layer (`SessionConfig`, a session type's and a session's, `packages/sessions/src/records/Settings.ts`):

| Key | Meaning | Default |
|---|---|---|
| `commands.enabled` | names or patterns (`*`: any run of characters, `git:*`) that are on | `["*"]` |
| `commands.disabled` | names or patterns that are off; they win over `enabled` | `[]` |
| `commands.workspace` | a session reads `<working folder>/.commands` | `false` |

**The widening rule** (`SettingsGuard.ts`): a session may not enable what its type disabled unless the caller configures types (an operator). Naming a disabled
command in `enabled`, dropping a type's `disabled` entry, an `enabled` entry its type's `enabled` does not cover, and `commands.workspace: true` when the type did not
allow it are refused `session_settings_forbidden`; disabling more is free. `explain` shows the layer each value comes from ([CONFIGURATION.md](CONFIGURATION.md)).

## The CLI

`agha commands ls [session-id]` lists the commands and whether each is on; `agha commands run <session-id> </name> [arguments...] [--confirm]` runs one.

## The demo backend

`apps/agent-harness-app/src/demo/Commands.ts` scripts `commands.list`, `commands.run`, `skills.list`, `tools.list` and `plugins.list` for the app's demo mode, with realistic
data (the built-ins of every kind, the example prompt commands, a user file and a namespaced one, a command of a working folder that is off, a file that collides with a
built-in, three skills, the tools with the working folder of the file tools, the plugins with one that failed). `/rename`, `/archive`, `/restore`, `/delete`, `/label`, `/model`,
`/stop`, `/pwd` act on the demo world; a prompt command goes through the demo's `turns.start`, so a running turn queues it; the resolution order and the errors are the engine's.
`demo/CommandFiles.ts` adds `commands.get`, `commands.save`, `commands.delete`, `commands.import` and `commands.export` for the Prompts tab: the user's prompts live in memory (`/release-notes` is one), checked by the app's own rules (`features/settings/PromptCommands.ts`), and a save shows in the next `commands.list`. It does not read folders and does not apply the session type's `commands.*` settings. `/compact`, `/export` and `/rename` with no title are scripted through `sessions.operations.run` and `sessions.export` (a made-up path), which refuse as the engine does (`session_busy`, `nothing_to_run`, `invalid_export_name`); the demo's `turns.start` appends the bodies of the two demo skills without inputs when `expand_commands` is set.

## Writing a command in a plugin

```ts
import { CommandAccess, CommandKind, definePlugin } from "@agent-harness/kernel";

export default definePlugin({
  name: "my-commands",
  inject: ["commands"],
  apply(ctx) {
    ctx.commands.register(
      "ping",
      { kind: CommandKind.Action, description: "Answer pong", access: CommandAccess.Read, handler: () => ({ ok: true, message: "pong", effects: [] }) },
      ctx,
    );
  },
});
```

Mount it from a plugins row. A handler that needs the session calls `context.host`'s public methods with `context.caller`; it must not do what the caller may not.
