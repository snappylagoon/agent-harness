# The command line

`apps/agent-harness-cli` (`@agent-harness/cli`) is the command line: one program with two names, `agent-harness` and `agha` (two `bin` entries, one file). It is written against the client SDK ([CLIENT_SDK.md](CLIENT_SDK.md)), so a command does not know whether it talks to a server or to a host in the same process. The plan is [specs/SDK_CLI_API_UI_PLAN.md](specs/SDK_CLI_API_UI_PLAN.md) ("The CLI").

```
agha run "summarise the attached report" --attach report.pdf --url http://127.0.0.1:8787     # token in AGENT_HARNESS_TOKEN
agha --local --plugins config/plugins.yaml --agent-model fake:scripted chat                    # no server: the host runs in this process
```

It imports the SDK and the protocol package, and the API app and the host in exactly two places: `serve` and `--local`. `acp` imports the ACP packages (`@agent-harness/acp`, `@agent-harness/acp-agent`), `ui plugins` imports the offline UI plugin scaffold and check helpers (`@agent-harness/plugin-ui/Scaffold`, `@agent-harness/plugin-ui/Check`), `plugin create`/`plugin validate` import the plugin boundary checker root (`@agent-harness/plugin-lint`) from `apps/agent-harness-cli/src/commands/Plugin.ts` only, and `plugin test`/`plugin dev`/`plugin install`/`plugin uninstall` import the kernel root (`@agent-harness/kernel`) only from `apps/agent-harness-cli/src/commands/PluginRuntime.ts` (no subpaths); `plugin build`/`plugin test`/`plugin dev`/`plugin install` reuse the plugin release implementation, manifest parser and disposable kernel (`tests/cli/Guards.test.ts`). The SDK stays browser-safe.

## Connecting

| Setting | Flag | Environment | Profile field |
|---|---|---|---|
| Server | `--url` | `AGENT_HARNESS_URL` | `url` |
| Token | `--token` (a command line is visible to other processes: prefer the variable, `--token-file FILE` or `--token-stdin`) | `AGENT_HARNESS_TOKEN` | `token`, or `tokenEnv` (the name of a variable) |
| Profile | `--profile` | `AGENT_HARNESS_PROFILE` | `defaultProfile` of the file |
| In process | `--local` | `AGENT_HARNESS_LOCAL=1` | a `local` object, and no `url` |
| Plugins file, agent model, file store, tenant (in process) | `--plugins`, `--agent-model`, `--files`, `--tenant` | `AGENT_HARNESS_PLUGINS`, `AGENT_HARNESS_AGENT_MODEL`, `AGENT_HARNESS_FILES_DIR`, `AGENT_HARNESS_TENANT` | `local.plugins`, `agentModel`, `files`, `tenant` |

A flag beats the environment, which beats the profile. For the token the order is `--token`, `--token-stdin`, `--token-file`, `AGENT_HARNESS_TOKEN`, the profile's `tokenEnv`, the profile's `token`; `--token-file` reads the first line of the file (trimmed) and `--token-stdin` the first line of standard input, and an unreadable or empty file is a usage error that names the file, never its content. The config file is JSON at `AGENT_HARNESS_CONFIG`, else in the OS config folder: `%APPDATA%\agent-harness\config.json` on Windows, `~/Library/Application Support/agent-harness/config.json` on macOS, `$XDG_CONFIG_HOME` (default `~/.config`) `/agent-harness/config.json` elsewhere. `agha profile set <name> --url ... --token-env VAR`, `profile use`, `profile ls` and `profile rm` edit it (a stored `--token` is written with mode 0600 and never shown again); `agha profile show` prints what the command line resolves to and where the token comes from.

`--local` builds the host from the plugins file the way `agha serve` does, runs `host.start()`, answers calls through the API app's `createDispatcher(host)` as a caller the access policy treats as the local user, and disposes the host at the end. Only the methods the API app binds answer ([API_SERVER.md](API_SERVER.md)); the others are `not_implemented`, exit 8.

## Commands

`agha --help` lists them from the command table (`src/Table.ts`) and `agha <command> --help` shows one with its flags and examples. Both are generated from the same rows as the completion scripts, so none can drift. `agha --help` groups the commands under a heading per first word (single commands under General); `agha <group>` (for example `agha sessions` or `agha memory tombstones`) lists the commands of that group with their summaries; `agha <command> --help` also prints the command's `Examples:`, from the `examples` of its row.

**Aliases.** In a command path `list` is `ls`, `delete` is `rm` and `get` is `show` (`agha sessions list` is `agha sessions ls`); a word that is itself a command word stays as it is. `sessions rename`, `close`, `reopen` and `use-timeline` are commands of their own, and `follow <session-id>` is `turns follow`.

**`@last`.** The CLI remembers, per profile, the last session and turn it used or created (a file `last-<profile>.json` next to the config file, mode 0600; a failure to write it is ignored). `@last` stands for that session id and `@last-turn` for that turn id in any argument or string flag: `agha run "hi"` then `agha sessions show @last`. With nothing stored it is a usage error. A command that deletes (`rm`) does not store the ids it names.

<!-- commands-table:start -->

| Command | Does |
|---|---|
| `serve [flags]` | Start the API server (the same program as agent-harness-api; `agha serve --help` for its flags) |
| `acp` | Run agha as an ACP agent on standard input and output (for editors) |
| `run [prompt \| -]` | One turn: send a prompt, stream the answer, ask approvals in the terminal |
| `chat` | An interactive session: type a line, read the streamed answer; /exit or the end of input leaves |
| `sessions ls` | List your sessions, newest activity first |
| `sessions new` | Create a session and print its id |
| `sessions show <session-id>` | One session: its state, labels, owner, turn count, last turn and (with --transcript) the conversation |
| `sessions transcript <session-id>` | The turns of a timeline with their messages, paged by whole turns |
| `sessions update <session-id>` | Change a session: its title, active timeline or labels |
| `sessions rename <session-id> <title>` | Set the title of a session (an empty title clears it) |
| `sessions close <session-id>` | Close a session: it takes no new turns until it is reopened |
| `sessions reopen <session-id>` | Make a closed session active again |
| `sessions use-timeline <session-id> <timeline-id>` | Make a timeline the active one (see `sessions timelines`) |
| `sessions settings show <session-id>` | A session's own settings, or with --effective what it runs with and where each setting comes from |
| `sessions settings set <session-id>` | Write a new version of a session's own settings: merged over the latest, or replacing it with --replace |
| `sessions settings versions <session-id>` | Every version of a session's own settings, newest first |
| `sessions settings history <session-id>` | Every version of a session's own settings, newest first |
| `sessions settings diff <session-id> [<from> [<to>]]` | What changed between two versions of a session's own settings (the latest against the one before when no version is given) |
| `sessions settings restore <session-id> <version>` | Put an old version of a session's own settings back as a new version |
| `sessions agent show <session-id>` | The catalogue agent a session is bound to |
| `sessions agent bind <session-id> <agent>` | Bind a session to a catalogue agent from its next turn (the agent is its slug, or <bundle>:<slug>) |
| `sessions agent unbind <session-id>` | End the binding: the session runs as the host's agent from its next turn |
| `sessions project unbind <session-id>` | Clear the task folder of a session: it stays in its project and works in the project root from its next turn |
| `sessions agent history <session-id>` | Every agent binding of a session, newest first |
| `sessions children <session-id>` | The sub-agent sessions a session started, oldest first, with the state of their work |
| `sessions subagents [<session-id>]` | The subagents of a chat or of a whole project, oldest first, with the state of their work and their assignment |
| `sessions delegates [<session-id>]` | The subagents of a chat or of a whole project, oldest first, with the state of their work and their assignment |
| `sessions attention` | The attention tier of each session (needs_input, recently_done, working, stale, idle), as Smart sort orders them |
| `sessions seen <session-id>` | Mark a session as seen by you now (a subagent that is done becomes idle for you) |
| `sessions summaries <session-id>` | The summaries of a timeline, newest revision first |
| `sessions context <session-id>` | How much of the model's window the context of a timeline takes now, part by part (an estimate) |
| `sessions usage <session-id>` | Turns, tokens and cost over every turn on every branch of a session |
| `sessions workspace <session-id>` | The working folder of a session: where its file tools work |
| `sessions project <session-id>` | The project a session works in and its task folder |
| `sessions timelines <session-id>` | The root timeline and each branch of a session, oldest first; * marks the active one |
| `sessions regenerate <session-id> [turn-id]` | Run a turn again on a new timeline (the last turn by default) and follow it |
| `sessions edit <session-id> <turn-id> <message\|->` | Replace the user message of a turn and run it again on a new timeline (the message is - for standard input) |
| `sessions rm <session-id>` | Delete a session with its sub-agent sessions, facts and files |
| `sessions branch <session-id> <message-id>` | A new session branched from the final answer of a turn (find message ids with `sessions show --transcript`) |
| `sessions export <session-id>` | Write the transcript of a session into its working folder (never over a file that is there) |
| `sessions operations list <session-id>` | The runs of the operations of a session (title, memory, decisions, permission, summaries), newest first |
| `sessions operations get <session-id> <run-id>` | One run of an operation with its attempts, in the order the executor chain tried them |
| `sessions operations run <session-id> <operation>` | Run an operation now, by its id from `operations catalogue` (a title redo and a compaction are runs too); the server checks the id |
| `attach <file>` | Upload a file into a session (a new session when --session is not given) |
| `files ls <session-id>` | List the files of a session with their ingest state |
| `files show <file-id>` | One file's record: size, hash, ingest state and error |
| `files read <file-id>` | Print a file's bytes (or save them with --out), or its extracted units with --units |
| `files rm <file-id>` | Delete a file |
| `memory ls <session-id>` | The facts remembered in a session |
| `memory get <memory-id>` | One fact |
| `memory add <session-id> <statement...\|->` | Remember a fact in a session (the statement from the arguments, or - for standard input) |
| `memory edit <memory-id>` | Change a fact (it is replaced by a new one that keeps the history) |
| `memory rm <session-id> <memory-id>` | Forget a fact |
| `memory history <memory-id>` | A fact's history: what it replaced and its cluster |
| `memory members <memory-id>` | The facts `memory rm --everywhere` would take |
| `memory import <session-id> <file\|->` | Import facts into a session from a JSON array, JSON lines or `memory export --all` output (idempotent on the key) |
| `memory tag [<session-id>...]` | Admin: add tags to every fact of some sessions (--tag, or a JSON map session id -> tags from --from) |
| `memory export` | Admin: export facts (one page as JSON; with --all every page as JSON lines) |
| `memory embeddings` | Admin: how many facts, edges, summaries and file units wait for an embedding |
| `memory tombstones ls` | Admin: the tombstones left by `memory rm --everywhere` |
| `memory tombstones lift <tombstone-id>` | Admin: lift a tombstone so the fact may be remembered again |
| `memory labels ls` | The memory labels (tags and categories) with how many facts carry each |
| `memory labels add <name>` | Admin: add a label |
| `memory labels edit <label-id>` | Admin: rename, re-purpose or describe a label (a rename rewrites the facts that carry it) |
| `memory labels rm <label-id>` | Admin: remove a label (while facts carry it, name --reassign-to another or --strip it) |
| `approvals ls [session-id]` | What waits for a person: every turn you can see that asks (or, with a session id, the asks below that session) |
| `approvals inbox` | The pending asks you may answer, with who has claimed them |
| `approvals claim <approval-id>` | Tell the other approvers you are on a pending ask (advisory, five minutes) |
| `approvals release <approval-id>` | Drop your claim on a pending ask |
| `approvals answer <session-id> <ask-id>` | Answer an ask: --approve or --deny. With --turn the ask belongs to that turn, otherwise it is a sub-agent's stored ask |
| `commands ls [session-id]` | The commands (/name) and whether each is on; with a session id, what that session offers and you may run |
| `commands run <session-id> </name> [arguments...]` | Run a command in a session: an action runs with your rights, a client command is only named |
| `admin drain` | Extract attached documents and embed what is queued, once, now (needs admin:operator) |
| `admin files collect` | Delete the file blobs no live file references, once, now (needs admin:operator) |
| `host drain` | Get the host ready to stop: refuse new turns, let running ones end or wait, cancel the rest after the timeout (needs admin:operator) |
| `agents ls` | The agents of the catalogue (shipped, user, project, bundle) with what each requires and what this host lacks |
| `agents show <name>` | One agent in full: what it requires, what is missing here, and its YAML |
| `agents save --in <file\|->` | Write a user or project agent from YAML (or a JSON definition); with --id, update that agent |
| `agents rm <name>` | Remove the file of a user or project agent (sessions bound to it keep their snapshot) |
| `agents import --in <file\|->` | Check an agent file and say what it requires and lacks here; it is written only with --save |
| `agents export <name>` | The YAML of an agent, to share (secrets become placeholders; no command, address or path) |
| `agents history <agent>` | The versions of one agent, newest first (who, when, where from, note) |
| `agents versions <agent>` | The versions of one agent, newest first (who, when, where from, note) |
| `agents diff <agent> [<from> [<to>]]` | What changed between two versions of a agent: text hunks and a list of changes (to defaults to latest, from to the one before) |
| `agents restore <agent> <version>` | Write an old version of a agent back as a new version (the document's own checks run again) |
| `folders ls` | The extra folders the model's file tools can reach, with their access |
| `folders add <absolute-path>` | Give the file tools a folder, or change its access (full needs an operator) |
| `folders rm <path>` | Take a folder away from the file tools |
| `sessions read <session-id \| hit-path>` | Read turns of a session as a model reads them (a session id, or a hit path from `agha search`) |
| `jobs ls <session-id>` | List the background tool calls (jobs) of a session, newest first |
| `jobs show <job-id>` | One job: tool, state, times, delivery, output and error |
| `jobs cancel <job-id>` | Cancel a running job (says so when it had ended already) |
| `timer create <session-id>` | Set a timer that wakes a session with a message, a tool list and an access level |
| `timer ls <session-id>` | List the timers of a session, oldest first |
| `timer show <timer-id>` | One timer: schedule, state, times, tools, access and error |
| `timer pause <timer-id>` | Pause an active timer |
| `timer resume <timer-id>` | Resume a paused timer (from now; it does not catch up) |
| `timer cancel <timer-id>` | Cancel a timer for good |
| `issues create <title>` | Make an issue on a project's board; with --session it is also on that chat's board |
| `issues get <issue>` | One issue with its labels and links (the turns that made, worked on and reviewed it) |
| `issues list` | A board: the issues of a project, or only those of one chat |
| `issues update <issue>` | Change an issue (reads it first unless --expected-updated-at is given, so a write over a newer copy is issue_conflict); --label sets the whole label set |
| `issues comment <issue> <text>` | Add a comment to the log of an issue |
| `issues events <issue>` | The log of an issue (changes and comments), oldest first |
| `self-edit create` | Request scoped local self-edit work from a JSON request |
| `self-edit status <job-id>` | Read durable self-edit status |
| `self-edit cancel <job-id>` | Request self-edit cancel |
| `self-edit retry <job-id>` | Request self-edit retry |
| `projects create <name>` | Make a project (a named folder under the projects base), with the given folders as its repos |
| `projects add <path>` | Make a project named for a folder, with that folder as its one repo |
| `projects ls` | The projects you may view, oldest first |
| `projects show <project>` | One project (id or slug) with its repos |
| `projects update <project>` | Rename a project or pin its kind (reads the project first, so a write over a newer copy is project_conflict) |
| `projects rm <project>` | Remove a project and the folder the engine made for it (linked repos stay where they are) |
| `projects repos ls <project>` | The repos of a project, in order |
| `projects folders shared [--exclude <project>]` | Folders that two or more projects share |
| `projects repos add <project> [path-or-url]` | Add a repo to a project: link a folder, or clone a url (https://, ssh://, user@host:path, or --clone) into the project's repos folder |
| `projects repos rm <project> <repo>` | Take a repo out of a project (a linked folder is never touched; a clone the engine made is deleted, a dirty one only with --force) |
| `projects repos redetect <project> <repo>` | Probe a repo again (a folder that became a git working tree is git now) |
| `projects people ls <project>` | The people with a role on a project (the owner is implicit and not listed) |
| `projects people add <project> <person>` | Give a person a role on a project, or change theirs (owner, editor, viewer; default viewer) |
| `projects people rm <project> <person>` | Take a person off a project (the owner cannot be removed) |
| `projects workspaces create <project> <name>` | Make a task folder: a git worktree per git repo (on a branch of the task's name) and a link to each folder repo |
| `projects workspaces setup approve <project> <repo> <command...>` | Approve a setup command for one repo of a project: its hash is stored, and a create with the same text reports it approved |
| `projects workspaces recreate <project> <name>` | Bring back a task folder whose folder is gone: its worktrees are added again on their recorded branches |
| `projects workspaces ls <project>` | The task folders of a project, with their repos and whether they are dirty, then the other worktrees git lists |
| `projects workspaces lineage <project>` | The lineage rows of a project: which parent made which task folder, how, and who asked |
| `projects workspaces log <project>` | Per-session worktree log: every task folder created by each session with its branch and live status (merged_clean, unmerged, dirty, in_use, removed) |
| `projects workspaces status <project> [name]` | The git state of the task folders of a project: branch, head, dirty count, and commits ahead of and behind the base |
| `projects workspaces rm <project> <name>` | Remove a task folder and its worktrees (a dirty or unmerged one only with --force; one a session works in never) |
| `projects workspaces prune <project>` | Clean up all merged, clean, inactive task folders in one call (preserving unmerged, dirty, and active ones) |
| `marketplace ls` | The marketplaces added, their plugins, what is installed and the skill repositories imported |
| `marketplace inspect <ref>` | What a plugin or skill repository would bring in, without bringing it in |
| `marketplace add <ref>` | Add a marketplace, install a plugin (plugin@marketplace), or import a skill repository |
| `marketplace update <name>` | Fetch again: a git marketplace, an installed plugin, or an imported skill repository |
| `marketplace rm <name>` | Remove a marketplace, uninstall a plugin, or delete an imported skill repository |
| `marketplace enable <plugin@marketplace>` | Turn an installed plugin on in a scope |
| `marketplace disable <plugin@marketplace>` | Turn an installed plugin off in a scope |
| `marketplace upload <zip-file\|->` | Keep a zip of skills as a source; the ref that comes back goes to `marketplace inspect` and `add` with --kind skills |
| `mcp ls` | The MCP servers declared (plugins file, connected by a person, a bundle) with their state |
| `mcp connect <server-id>` | Connect an MCP server: a declared one by id, or a new http server with --server-url |
| `mcp disconnect <server-id>` | Disconnect an MCP server: its tools leave the registry; it stays declared |
| `mcp rm <server-id>` | Forget an MCP server a person connected (a declared one is only disconnected) |
| `mcp loading <server-id> <always\|on_demand>` | How a server's tools reach the model: always in every request, or on_demand (loaded with load_tools) |
| `mcp history <server-id>` | The versions of one server-id, newest first (who, when, where from, note) |
| `mcp diff <server-id> [<from> [<to>]]` | What changed between two versions of a server-id: text hunks and a list of changes (to defaults to latest, from to the one before) |
| `mcp restore <server-id> <version>` | Write an old version of a server-id back as a new version (the document's own checks run again) |
| `models catalogue show` | The model catalogue: labs, models, providers and links, where each row comes from and why one is refused |
| `models catalogue apply` | Edit the catalogue's user layer with a batch of ops (upsert, unset, hide, reset), all or none; a JSON array from --in or standard input |
| `models catalogue test` | Test a provider's or a link's connection (reachable, credentials, model listed): no model is called, no tokens spent |
| `plugins ls` | The plugins mounted: module, the registries they fill, version and status |
| `plugin create <folder>` | Scaffold a minimal external SDK plugin in an empty destination, offline (no installs, no overwrites) |
| `plugin validate [<folder>]` | Validate a plugin folder offline with the existing plugin lint: manifest, imports, exports and config |
| `plugin build [<folder>]` | Validate then build a plugin release folder from an external project folder with the existing release implementation |
| `plugin test [<folder>]` | Validate a plugin, then mount it in a disposable kernel and dispose it cleanly (runs local code; capabilities default closed) |
| `plugin dev [<folder>]` | Watch a plugin and reload it in a disposable kernel (runs local code; capabilities default closed; Ctrl+C stops) |
| `plugin install <package> --dest <dir>` | Install a built local plugin release folder into an explicit destination, offline (no config, grants or trust change) |
| `plugin uninstall <id> --dest <dir>` | Remove a locally installed plugin package from its explicit destination after checking its install marker and manifest |
| `plugin-data collections [plugin]` | The collections the public API serves, of every plugin or of one |
| `plugin-data schema <plugin> <collection>` | The manifest of one collection: scopes, version, JSON Schema and fields |
| `plugin-data list <plugin> <collection>` | The records of a collection, filtered and ordered, one page |
| `plugin-data get <plugin> <collection> <id>` | One record |
| `plugin-data create <plugin> <collection>` | Make a record, version 1; the data is JSON from --data or standard input |
| `plugin-data update <plugin> <collection> <id>` | Replace the data of a record (--merge: its top-level keys); --version is the version you read, a stale one is version_conflict |
| `plugin-data delete <plugin> <collection> <id>` | Delete a record (soft: the id is free again) |
| `plugin-data batch <plugin> <collection> <file\|->` | Up to 100 writes in one transaction from a JSON file (an array of operations, or {"ops":[...]}); - is standard input |
| `plugin-data file put <plugin> <collection> <id> <field> <path>` | Store a local file in the file field of a record (a single-file field replaces its file); the bytes go raw |
| `plugin-data file get <plugin> <collection> <id> <field>` | Print the newest file of a field (or save it with --out) |
| `plugin-data file rm <plugin> <collection> <id> <field>` | Remove the files of a field of a record |
| `plugin-data search <plugin> <collection>` | Search the vector field of a collection by words, by a vector or both (the closest first) |
| `prompts ls` | The operation prompts you may replace, and whether a file replaces each (or is refused) |
| `prompts show <name>` | One prompt: what runs now and the file text; with --text or --out only the file text, to edit and send back with `prompts set` |
| `prompts set <name>` | Replace a prompt with a file (the whole text, front matter and body); a refused text writes nothing and says why |
| `prompts reset <name>` | Remove the override file of a prompt, so the built-in runs again |
| `prompts history <prompt>` | The versions of one prompt, newest first (who, when, where from, note) |
| `prompts diff <prompt> [<from> [<to>]]` | What changed between two versions of a prompt: text hunks and a list of changes (to defaults to latest, from to the one before) |
| `prompts restore <prompt> <version>` | Write an old version of a prompt back as a new version (the document's own checks run again) |
| `user-prompts ls [session-id]` | The reusable user prompts (!name), where each comes from, and whether each is on |
| `user-prompts show <name>` | One reusable user prompt in full: its arguments, its template and whether you may edit it |
| `user-prompts save --in <file\|->` | Write a reusable user prompt from its whole file (front matter and template); with --id, update that prompt |
| `user-prompts rm <name>` | Remove the file of a prompt of your user folder |
| `user-prompts import --in <file\|->` | Check a prompt file and say whether its name is taken; it is written only with --save |
| `user-prompts export <name>` | The file text of a reusable user prompt, to share |
| `queue ls <session-id>` | The messages waiting behind the turn in flight, in order (--all: every request and what became of it) |
| `queue rm <session-id> <request-id>` | Take a queued message back |
| `queue promote <session-id> <request-id>` | Make a queued message a steer of the turn in flight |
| `queue edit <session-id> <request-id> [message\|-]` | Replace the text of a queued message (the message, or - for standard input); --release frees a lease left behind |
| `search <query>` | Search the history of your sessions and their files (or, with --memory, the facts) |
| `skills ls` | The skills mounted: name, loading, the plugin and the inputs |
| `skills show <name>` | One skill in full: how it is called, its inputs, the tools it names and its instructions |
| `skills export <name>` | A skill to share: a zip of its folder (use --out, a zip never goes to a terminal) or the inline YAML for an agent file |
| `skills history <skill>` | The versions of one skill, newest first (who, when, where from, note) |
| `skills diff <skill> [<from> [<to>]]` | What changed between two versions of a skill: text hunks and a list of changes (to defaults to latest, from to the one before) |
| `skills restore <skill> <version>` | Write an old version of a skill back as a new version (the document's own checks run again) |
| `tools ls` | The tools mounted, and with --session which are enabled there |
| `tools show <name>` | One tool in full: its access and the JSON Schemas of its input and result |
| `tool-groups ls` | The tool groups (derived: by what a tool is for and one per MCP server; and your own) with how many tools each resolves to now |
| `tool-groups put <name>` | Admin: create or replace a custom group of tools (members are tool names or patterns such as browser_*) |
| `tool-groups rm <group-id>` | Admin: remove a custom group (the tools it named are untouched) |
| `browser-profiles ls` | The browser access profiles (named allow and deny lists of sites), by name |
| `browser-profiles get <profile-id>` | One browser access profile by id or name: its mode, description, revision and patterns |
| `browser-profiles put <name>` | Admin: create or replace a browser access profile (hosts or *.host patterns; deny wins) |
| `browser-profiles delete <profile-id>` | Admin: remove a browser access profile |
| `trace read <session-id> <turn-id>` | A turn's trace lines, one JSON per line as stored (to standard output, or --out) |
| `trace show <session-id> <turn-id>` | The spans of a turn's trace: attempt, events, size, whether closed |
| `trace session <session-id>` | A session explained from stored data: the tree of steps and the problems found (exit 1 when there are problems) |
| `turns ls <session-id>` | The turns of a session by depth, with their state, tokens and cost |
| `turns show <session-id> <turn-id>` | One turn with its messages (and with --tools its tool calls); --wait lets it end first |
| `turns follow <session-id> <turn-id>` | Attach to a turn and stream it to its end (the answer on standard output) |
| `follow <session-id>` | Attach to the turn of a session that has not ended |
| `turns wait <session-id> <turn-id>` | Block until a turn ends and print its state; exit 0 on a final answer, else 9 |
| `turns cancel <session-id> [turn-id]` | Cancel a turn (the one in flight when no turn id is given) |
| `turns steer <session-id> <message\|->` | Change the turn in flight: inject a message before its next model call, or redirect it |
| `turns calls <session-id> <turn-id>` | The model calls a turn made, with category, tokens and cost |
| `feedback rate <session-id> <turn-id> <up\|down>` | Rate an ended turn or one of its messages up or down (an empty --comment clears the comment) |
| `feedback show <session-id> <turn-id>` | Your rating of a turn or message, and the tally |
| `feedback rm <session-id> <turn-id>` | Remove your rating of a turn or message |
| `sessions turn-changes ls <session-id>` | What each turn changed in the session's working folder (files, lines added and removed) |
| `sessions turn-changes diff <session-id> <turn-id>` | The unified diff of one turn, of one file or all of them |
| `sessions turn-changes undo <session-id> <turn-id>` | Put the files of a turn back (all or nothing; refused when a file changed since) |
| `sessions branch-changes <session-id>` | What the branch of each repo of the session's task folder changed since its base (files, lines added and removed) |
| `sessions branch-changes diff <session-id> <path>` | The unified diff of one file of the branch against its base |
| `session-types ls` | The session types (configuration shared by every tenant) |
| `session-types show <code>` | One session type |
| `session-types settings show <code>` | The stored settings of a type, the latest or one version |
| `session-types settings set <code>` | Write a new version of a type's settings from a JSON body { config?, runtime? }, merged over the latest or replacing it |
| `session-types settings versions <code>` | Every version of a type's settings, newest first |
| `session-types settings history <code>` | Every version of a type's settings, newest first |
| `session-types settings diff <code> [<from> [<to>]]` | What changed between two versions of a type's settings (the latest against the one before when no version is given) |
| `session-types settings restore <code> <version>` | Put an old version of a type's settings back as a new version |
| `ui plugins ls` | The installed UI plugins: status, version, entries and the last error |
| `ui plugins new <folder>` | Scaffold a UI plugin folder atomically (offline by default; --install or --active also builds and installs it) |
| `ui plugins check [<folder>]` | Build module source (if present), typecheck and validate a plugin folder locally without a server |
| `ui plugins validate <folder>` | Check a plugin folder against the running host without installing it (builds src/index.tsx first when present) |
| `ui plugins install <folder>` | Install a plugin folder (builds module source if present; as a preview unless --active); an incompatible plugin is refused before anything is written |
| `ui plugins apply [<folder>]` | Build, validate and install or update a plugin folder on the running host (keeps active status on re-apply) |
| `ui plugins watch [<folder>]` | Watch ui.plugin.json and src/ in a plugin folder, rebuilding and applying edits live until stopped |
| `ui plugins enable <id>` | Serve an installed plugin to every window (status active) |
| `ui plugins disable <id>` | Stop serving an installed plugin (status disabled); its files stay |
| `ui plugins restore <id> <version>` | Put an older version of a plugin back (a new version, through every check of an install) |
| `usage` | Turns, tokens and cost over the sessions you may view, optionally grouped |
| `usage active` | The turns not ended yet, by state |
| `approvals watch [session-id]` | Follow asks as they are raised and settled (the current ones first, then live) |
| `approvals wait [session-id]` | Wait until asks are waiting for a person (--count, default 1), polling every --interval seconds. Exit 0 when done, 124 when --timeout ran out, 130 on Ctrl+C. |
| `sessions watch [session-id]` | Follow changes to one session, or to every session you can see. --after resumes from a cursor of an earlier run (--json prints it on every line) |
| `sessions tail <session-id>` | Follow a session's turns as they run: the turn running now (with --from-start every turn from the first) and each turn that starts later. Ends on Ctrl+C |
| `jobs watch <session-id>` | Follow the background jobs of a session as they start and settle (the running ones first) |
| `jobs wait <session-id>` | Wait until the jobs of a session that are running now have settled (exit 0 at once when none runs). Exit 0 when done, 124 when --timeout ran out, 130 on Ctrl+C. |
| `memory watch` | Follow memory changes of a session, or of every session of the tenant (a tenant admin). It has no --after: a reconnect can lose events |
| `host events` | Follow the host's loop ticks (needs the admin.operator scope; the inventory also calls it `admin events`) |
| `events tail` | Follow the stored events of the host by type pattern (seq, time, type, subject); --once or --limit reads one page and ends. Needs the scope events:read |
| `notifications list` | The inbox: unseen notifications of the sessions you can view (--all adds the seen ones), newest first, with the unseen count |
| `notifications seen [id...]` | Mark notifications seen: the ids given, or --all (every window clears its badge) |
| `notifications dismiss <id...>` | Dismiss notifications: they leave the inbox |
| `notifications settings` | Show the preferences per kind and channel; --set <kind>.<channel>=on\|off (repeatable) changes them |
| `speech status` | Whether this device has the local engine (platform, engine, why not), the local models with quality, size, languages, licence and download state, and where the audio of a model goes |
| `speech download [<model-id>]` | Download a local speech model (default parakeet-tdt-v3; needs --consent: it is fetched from the source `speech status` shows); a repeat answers the current state |
| `speech download-cancel [<model-id>]` | Cancel a running model download (default parakeet-tdt-v3; the partial file is removed) |
| `speech remove <model-id>` | Delete a downloaded local speech model (a running download of it is cancelled instead) |
| `speech consent <address>` | Agree (or with --revoke no longer agree) to send dictation audio to a remote transcription model; a local address always answers granted |
| `webhooks ls` | The webhook subscriptions (id, url, patterns, state). Needs the scope webhooks:read |
| `webhooks add <url>` | Subscribe a URL to the events whose type matches a pattern; the signing secret is shown once. Needs the scope webhooks:write |
| `webhooks rm <id>` | Remove a subscription with its secret and delivery history. Needs the scope webhooks:write |
| `webhooks test <id>` | Send a signed webhook.test ping and show the delivery. Needs the scope webhooks:write |
| `webhooks deliveries <id>` | The delivery attempts of a subscription, newest first. Needs the scope webhooks:read |
| `webhooks inbound ls` | The inbound hooks (name, event type, state). Needs the scope webhooks:read |
| `webhooks inbound add <name>` | Open an inbound hook: POST /api/v1/hooks/<name> with a signed body publishes external.<name>.received; the signing secret is shown once. Needs the scope webhooks:write |
| `webhooks inbound rm <name>` | Close an inbound hook with its secret and remembered delivery ids. Needs the scope webhooks:write |
| `models [address]` | The models on offer with their prices per million tokens (or one model by its address) |
| `operations catalogue` | The aspects and their operations: ids, prompt ids and the endpoint kinds each runs on |
| `health` | Is the server up: liveness only, no token needed |
| `info` | The server's protocol range, version and features, with the doctor summary |
| `version` | This program's version; with --server also the server's |
| `doctor` | Check the host: seams, embedding, storage, files, models, prompts; exits 1 when something required is missing |
| `explain <key>` | Where a setting's value comes from: code, the config file, the session type, or the call |
| `config` | How the host is set up: storage, embedding, tenant, files, loops (see `profile show` for this program's own settings) |
| `config keys` | The setting keys `explain` understands |
| `whoami` | Who the token says you are, and which server (or in-process host) answered |
| `ai models` | The models of the model API: id, name, context length |
| `ai models endpoints <author/slug>` | The provider endpoints of one model |
| `ai capabilities` | The kinds of the model API: category, path, whether implemented and why not |
| `ai chat [message...]` | One chat completion: prints the text; the generation id goes to standard error |
| `ai responses [input...]` | One Responses API call: prints the output text |
| `ai messages [text...]` | One Messages API call: prints the text blocks |
| `ai embed [text...]` | Embeddings of a text (words: one text; --in or a pipe: one text per line): index and dimensions |
| `ai rerank <query...>` | Rank documents against a query: rank, index, score |
| `ai decide` | A judgement: one or more questions answered about a state (noul, choice, score) |
| `ai extract` | Extract fields from a state: the body is JSON; --schema supplies the fields |
| `ai image [prompt...]` | Generate images: urls are printed, inline images are written to --out |
| `ai video [prompt...]` | Generate a video (a job): --wait polls it and --out downloads it; also `video get <id>` and `video content <id>` |
| `ai video get <id>` | The state of a video job (--wait: until it ends) |
| `ai video content <id>` | Download the finished video of a job |
| `ai speech [text...]` | Text to speech: the audio goes to --out (never to a terminal) |
| `ai transcribe <audio-file>` | Speech to text of an audio file (sent as base64 in the JSON form of the route: the SDK sends JSON only) |
| `ai call <kind>` | Call any implemented kind of `ai capabilities` with a JSON body |
| `ai generation <id>` | The record of one generation by its id (--content: what it was given and answered) |
| `profile ls` | The profiles of the config file (a token is never shown, only where it comes from) |
| `profile show` | The settings this command line resolves to: profile, server or in-process host, where the token comes from |
| `profile set <name>` | Create or change a profile from --url, --token (stored; prefer --token-env), --plugins, --agent-model, --files, --tenant; the first profile becomes the default |
| `profile use <name>` | Make a profile the default |
| `profile rm <name>` | Remove a profile |
| `completion <bash\|zsh\|fish\|pwsh>` | Print a shell completion script: bash, zsh, fish or pwsh |
| `help [command...]` | Show help for a command: agha help sessions ls |

<!-- commands-table:end -->

**`ui plugins`.** Authoring and managing the UI plugins of the engine's own machine (docs/PLUGINS.md "UI contributions", docs/UI_PLUGINS.md, docs/specs/UI_PLUGINS_PLAN.md). `new <folder> [--id <id>] [--name <title>] [--template manifest|module|composer] [--install] [--active]` scaffolds a plugin folder atomically (staging in `.agh-ui-new-*` and renaming onto `<folder>`, refusing an existing folder or a path inside `AGENT_HARNESS_UI_PLUGINS_DIR`); it works offline by default, and with `--install` or `--active` also builds and installs the folder on the running server. `check [<folder>]` (default `.`) builds `src/index.tsx` / `src/index.ts` (if present) into `module.js` and `module.css`, typechecks against `@agent-harness/ui-sdk`, and validates the manifest and files offline without a running server, printing structured findings (or `--json`). `validate <folder>`, `install <folder>`, `apply [<folder>]` and `watch [<folder>]` talk to `ui.plugins.*` on the engine (and work with the engine alone, with no app, so a person who cannot open the app can still `ui plugins disable <id>`); each builds `src/index.tsx` / `src/index.ts` first when present (`--no-build` skips the build). A `<folder>` is read by the engine, so it must be reachable from where the engine runs (the CLI makes it absolute). `install` makes a preview unless `--active`; `apply` defaults `<folder>` to `.` and preserves `active` status when the plugin is already installed and active (`--preview` or `--active` overrides it). `watch` watches `ui.plugin.json` and `src/` (ignoring generated `module.js` and `module.css` outputs), debounces edits (~150 ms), and rebuilds and applies live until Ctrl+C. An incompatible plugin (a contract above the host's, an `engines.harness` range that excludes it, an unknown scope) is refused before anything is written, exit 1 with the reasons; `--accept-risk <host-version>` installs it anyway for exactly this plugin version on that host version, and not for a later one. `restore <id> <version>` copies an old `ui_plugin` version back as a new one and runs every check of an install again. Any `failed` answer exits 1; `--json` prints the typed answer.

**`plugin`.** The first external plugin authoring slice (docs/PLUGINS.md, docs/specs/2026-12-28-sdk-plugin-consolidation.md Wave 6). `plugin create <folder> [--title <title>]` scaffolds a minimal external SDK plugin in an empty destination (a new folder, or a folder that exists and is empty) offline: `package.json` (package name `plugin-<id>`, `@agent-harness/plugin-sdk` and Cordis peers), `plugin.json` (`id` = folder name), `src/index.ts` and a self-contained `tsconfig.json`. It refuses a non-empty, file or symlinked destination, an invalid kebab-case id and a missing parent folder; it never installs dependencies, contacts a server or overwrites a file. The minimal entry exports the plugin definition directly, so the scaffold validates without installed packages; after installing `@agent-harness/plugin-sdk`, wrap it with `definePlugin`. `plugin validate [<folder>] [--host-version <version>] [--sdk-version <version>]` (default folder `.`) runs the existing plugin boundary checker offline — `lintManifest` and `lintPlugin` from `@agent-harness/plugin-lint`, no second policy — and prints every finding as `file:line rule specifier [owner] fix` (or the typed result with `--json`). The version flags default to this CLI's version (`0.1.0`, coordinated with the SDK release). It exits 0 with no findings, 1 with findings, and 2 for a usage error (for example a folder that does not exist). `plugin build [<folder>] [--out <dir>] [--timeout <n>] [--host-version <version>] [--sdk-version <version>]` validates first and then reuses the existing release implementation to write `<out>/<id>` (default `<folder>/dist/plugins`): `plugin.json` with `entry: "index.js"`, the bundled entries and optional `styles.css`, printing one `sha256  <file>` line each (or a typed result with `--json`). It builds in a staging folder under `<out>`, swaps the finished release into place so a failed build keeps the previous release, removes staging, refuses an output that would be or contain the plugin source folder and refuses symlinked or non-folder output; exit 1 on a lint or build failure, 2 on a usage error. `plugin test [<folder>] [--grant <capability>] [--host-version <version>] [--sdk-version <version>]` validates first, then mounts the plugin entry in a disposable kernel (`bootHarness` with only that row) and disposes it in a `finally` even when apply fails; it reports `status`, `provides`, `grants` and `disposed`, suppresses plugin stdout, stderr and console output and bounds error text without control characters. **Running `plugin test` or `plugin dev` executes the plugin's local code in this CLI process**: validation runs before execution and is not a sandbox, so only run plugins you trust. Capabilities are default-closed: the disposable kernel grants nothing unless `--grant <capability>` (repeatable) explicitly consents to a capability that the plugin itself declares in `plugin.json`; consent is in memory for that run only, never persisted and never changes plugin trust (a tier refused for user plugins stays refused). An unconsented capability is refused by the kernel and the plugin fails; an unknown or undeclared `--grant` is a usage error (exit 2) before the plugin runs. Exit 0 only when the plugin is `active` and disposal left no mounted plugins. `plugin dev [<folder>] [--grant <capability>] [--host-version <version>] [--sdk-version <version>]` watches the plugin folder in a disposable kernel and reloads it with `kernel.reload`: each file change is validated with the same lint before reload, a validation refusal keeps the running version, a failed reload is reported (`rolled-back` or `failed`) and keeps the old code, a valid change reports `applied` or `unchanged` (one JSON line per event with `--json`), and ignored paths are `node_modules`, `.git`, `dist`, `build`, `out`, `coverage` and `.agh-*`. Ctrl+C closes the watchers, disposes the kernel (running its cleanup effects) and exits 130. `plugin install <package> --dest <dir> [--host-version <version>]` installs a built local release folder (the output of `plugin build`: `plugin.json` plus its single entry and other regular files, without `package.json`) offline into the explicit destination `<dest>/<id>`. It validates before writing or activating anything: `plugin.json` through the kernel manifest parser, `min_host_version` against the host version, the entry path (relative, inside the package and a regular file), no symlinks or unsafe paths anywhere in the package, and that the package is a built single-entry release (a multi-entry manifest is refused as `multi-entry-unsupported` for now). It stages under `<dest>/.agh-plugin-install-*`, copies regular files byte for byte, writes `.agh-install.json` (`schema`, `id`, `version`, `entry`, and `files` with byte counts and sha256), and renames the staging folder to `<dest>/<id>`; it refuses an existing destination folder (no overwrite), a destination inside or containing the package, symlinked or non-folder destinations, and removes staging on failure. It never reads or writes a user plugins file, `AGENT_HARNESS_CONFIG`, grants or trust: the installed package has no grants and no trust or kind field, and the plugin is still loaded from a path as a user plugin. **Exact activation:** add a row to your own plugins file pointing at the installed entry, then start or reload the host yourself, for example `plugins:` / `  - id: fixture` / `    module: "/abs/dest/fixture/index.js"` (the absolute path is the `module` printed and returned by `plugin install`); the host loads that path row as a user (community) plugin, so capabilities stay default-closed and any `contribute_*` or other capability must be approved separately through the existing grants flow. **Exact removal:** remove that row from your plugins file (the CLI never edits it), then run `plugin uninstall <id> --dest <dir>`; uninstall refuses a bad id or destination path escape, a folder without `.agh-install.json`, an invalid or tampered marker, or a manifest whose id does not match, and otherwise deletes only `<dest>/<id>`. `agha plugins ls` remains the server-backed list of mounted plugins; there is no host discovery of an install destination, so a host needs the user plugins row and its reload or restart to activate an installed package.

**`acp`.** agha as an ACP agent (Agent Client Protocol) for an editor, on standard input and output: newline-delimited JSON-RPC frames, and nothing else on standard output (notes go to standard error). It takes no arguments. It needs `--local --plugins <file>` or `--url` (the token comes from `AGENT_HARNESS_TOKEN`, `--token-file` or the profile, never from the editor's argument list). It runs until the editor closes standard input or Ctrl+C, and exits 0; it exits 1 when `AGENT_HARNESS_ACP_DEPTH` is above 2 (exit codes: 0 after a normal close, 1 for the depth refusal or a start failure). Editor snippets for Zed (`agent_servers`) and JetBrains (`~/.jetbrains/acp.json`) are in "Starting it from an editor" of ACP.md. The protocol, the call behind each ACP message and the editor settings are in [ACP.md](ACP.md).

**`serve`.** The rest of the line goes to the API program's own `serve` (`--plugins`, `--port`, `--host`, `--exit-on-stdin-close`, ...). It prints `{"event":"listening",...}` and runs until Ctrl+C, `POST /api/v1/harness/shutdown`, or (with `--exit-on-stdin-close`) the closing of standard input: Windows has no signal to stop a child with.

**`run` and `chat`.** `run` creates a session (or uses `--session ID`), uploads each `--attach FILE`, sends the prompt and streams the answer to standard output; tool calls and approvals go to standard error, and `-` reads the prompt from standard input. `chat` is a line-by-line session with the same flags: `/exit` or the end of input leaves, `/session` shows the id. `agha run` sets `expand_commands`, so a prompt command typed there (`agha run "/review src"`) expands ([COMMANDS.md](COMMANDS.md)).

Both take the settings of one turn: `--timeline ID` (send on that branch), `--model ADDRESS` and `--reasoning LEVEL` (the turn's `settings.generation.text.model` and `.reasoning`), `--set KEY=VALUE` (repeatable; the value is read as a number, a boolean, null or JSON when it is one, else as text, and a dotted key nests: `--set generation.text.temperature=0.2`; it is laid under `--model` and `--reasoning`), `--instructions TEXT`, `--idempotency-key KEY` (a retried command sends the message once) and `--metadata KEY=VALUE` (repeatable). A new session takes `--type`, `--title`, `--project ID_OR_SLUG` (the project it works in) and `--workspace FOLDER` (the workspace inside it; a usage error without `--project`), `--agent SLUG` (the catalogue binding) and `--agent-ref REF` (the legacy reference). `--continue` uses your most recent active session (`sessions.list`, one item; a usage error when there is none, and it conflicts with `--session`). `run` also takes `--detach` (start the turn, print its id and return: `--json` prints the `turns.start` result), `--output FILE` (the final answer text is also written to the file) and `--attach`. `--timeout SECONDS` cancels a turn that has not ended by then (exit 9).

**Approvals.** `--on-approval ask|yes|no|fail|wait` says what happens when a turn asks for a yes: `ask` prompts in the terminal; `yes` approves once (`--yes` is the shorthand); `no` denies with a reason and the turn goes on; `fail` denies, cancels the turn and exits with code 10; `wait` prints the id of the ask and keeps following until someone answers it elsewhere (bounded by `--timeout`). The default is `ask` when standard input is a terminal and `--no-input` is not given, else `fail`, so a script never hangs on a prompt nobody reads. A question of the agent can only be answered by a person: it is asked under `ask`, left to someone else under `wait`, and under `yes`, `no` or `fail` the turn is canceled and exits 10.

**`chat` lines and Ctrl+C.** A line that starts with `/` and is not `/exit`, `/quit` or `/session` goes to the server as a command (`commands.run`, [COMMANDS.md](COMMANDS.md)), after the session is created when there is none: an action prints its message, a prompt command streams the turn it started, a command that only the app can do prints `done by the app: NAME has no effect in the CLI`, and a refused or unknown one prints the error and the loop goes on (`/stop` is such a command). Ctrl+C during a turn cancels that turn only (`canceled`) and returns to the prompt; at the prompt it leaves with 130, and a second Ctrl+C in a row exits at once.

**Other notes.** `sessions branch` needs a message id, which `sessions show --transcript` prints. `attach --wait` polls until the extractor has finished. `doctor` exits 1 when something required is missing; `models` shows prices per million tokens. `approvals answer` answers a turn's own ask (`--turn`) or a sub-agent's stored ask. `commands run` with `--confirm` runs a command that asks for it. `completion bash|zsh|fish|pwsh` prints a completion script built from the command table (command words and flags; values such as ids are not completed): `eval "$(agha completion bash)"`, `agha completion fish | source`, or in PowerShell `agha completion pwsh | Out-String | Invoke-Expression`. The `ai` commands are described [below](#the-ai-commands).

## Flags and conventions

Every command takes the global flags (`agha --help` lists them):

| Flag | Does |
|---|---|
| `--json` | Machine output (see [Output](#output)) |
| `--token-file FILE`, `--token-stdin` | Read the bearer token from a file or from standard input (see [Connecting](#connecting)) |
| `--verbose` | Logs each request on standard error (tokens are hidden) |
| `--quiet`, `-q` | Hides progress notes on standard error (ids of new things, `more: --cursor X`, tool calls); errors still print |
| `--no-input` | Never asks: a prompt (an approval, a confirmation) is a usage error, exit 2, instead of a read from standard input; pass `--yes` or the missing value |
| `--version`, `-V` | Prints the version. Works anywhere on the line, also after a command word (`agha sessions --version`) |
| `--help`, `-h` | Help for the command |

**Paged lists.** A list command that the server pages takes `--limit N` (a whole number, 1 or more), `--cursor C` and `--all`. When more is available the page is followed by the note `more: --cursor X` on standard error (not with `--json`, which carries `nextCursor`); `--all` follows the cursor to the end and prints every item as one result with `nextCursor: null`.

**Input and output files.** A command that takes a body or a file reads it from `--in FILE`, or `--in -` for standard input; an upload names its file with `--from`; a command that writes a result takes `--out FILE` and otherwise prints to standard output. Binary data is never written to a terminal: pass `--out` or redirect. A body flag is never `--file`, because `--files` is a global flag. A file that cannot be read, or a body that is not valid JSON, is a usage error naming the file.

**Destructive commands** (`rm`, `cancel`, `reset` and the like) ask `[y/N]` on standard error and take `--yes` to skip the question. Anything but `y` (a `n`, an empty line, the end of input, `--no-input`) is a usage error, exit 2, and nothing is sent.

**Version history.** `agents`, `prompts`, `skills` and `mcp` take `history <name>` (the versions, newest first: who, when, where from, note), `diff <name> [<from> [<to>]]` and `restore <name> <version>`. `session-types settings` and `sessions settings` take `versions` (`sessions settings` also `history`), `diff <code-or-session-id> [<from> [<to>]]` and `restore <code-or-session-id> <version>`. `agents versions` is an alias of `agents history`. `diff` with no version compares the latest with the one before; `latest` and `builtin` are accepted as versions. `restore` asks `[y/N]` or takes `--yes`; declining is a usage error, exit 2, with no call. It always creates a new version (history is never rewritten) and takes `--note TEXT` and `--expected-version N` (refused with `version_conflict` when the latest version is no longer N). A snapshot with redacted secret values cannot be restored. `agents save` and `prompts set` take `--note TEXT` and `--expected-revision HASH` to record a note and to refuse a save over a changed revision.

**Webhooks.** `webhooks ls`, `add <url> --type <pattern>...` (repeatable; the signing secret is printed once and never again), `rm <id>` (asks, or `--yes`), `test <id>` (a signed `webhook.test` ping and its delivery row) and `deliveries <id> [--limit n] [--after cursor]` (status, code, duration, next attempt). They need `webhooks:read` (`ls`, `deliveries`) or `webhooks:write`; see [EVENT_BUS.md](EVENT_BUS.md).

**Following a stream.** `turns follow` (and `follow`), `sessions watch`, `sessions tail`, `approvals watch`, `jobs watch`, `memory watch`, `host events` and `events tail` watch a feed; `approvals wait` and `jobs wait` return when their condition holds. They print one readable line per event, or with `--json` one `{"cursor":...,"event":...}` line per event (JSON lines). They take `--reconnect-attempts N` to reopen the stream from the last cursor when the connection drops, and `--no-reconnect` to end with exit 3 instead. Ctrl+C ends them with 130. `events tail` follows the stored event log by `--type` pattern (repeatable, default `**`), resumes after the last seq on a reconnect and prints a clear line for a gap; `--once` or `--limit` reads one page with `events.read` instead (needs the scope `events:read`). `memory watch` has no cursor, so a reconnect can lose events; `approvals watch` and `jobs watch` send the current items again after a reconnect.

**Not built.** `agha tokens`: the protocol catalogue has no `tokens.*` method (the host has the calls, the API does not expose them). `admin shutdown`: `POST /api/v1/harness/shutdown` is a route outside the method catalogue and the SDK has no method for it (`agha serve` ends with Ctrl+C or `--exit-on-stdin-close`). `run` and `chat` with `--local` (see the end of this page). Completion of values (ids, names) is not built either. The gaps and the plan are in [specs/CLI_GAP_INVENTORY.md](specs/CLI_GAP_INVENTORY.md) and [specs/CLI_IMPLEMENTATION_PLAN.md](specs/CLI_IMPLEMENTATION_PLAN.md).

## The ai commands

`agha ai ...` calls the OpenRouter-shaped model API through the SDK's `createAiClient` (same `--url`, token and `--verbose` as every command). It needs a server: with `--local` there is no in-process transport and the command exits 2 with "needs a server".

| Command | Does |
|---|---|
| `ai models [--kind KIND] [--output-modalities LIST]` | A table of id, name and context length; `--modality` is the same flag as `--output-modalities` (comma separated: `text,image`). `--kind` is one of `text`, `other`, `embedding`, `rerank`, `image`, `video`, `speech`, `transcription`: the per-kind list for the last six, an unknown kind is a usage error |
| `ai models endpoints AUTHOR/SLUG` | The provider endpoints of one model, as JSON |
| `ai capabilities` | The kinds table of the server: kind, category, path, implemented, blocker. A reserved kind shows `no` and its blocker; its path answers 501 `kind_not_implemented` |
| `ai chat [MESSAGE...] [--model ID] [--system TEXT] [--in FILE\|-] [--stream=false]` | One chat completion. The message is the words, else `--in`, else piped standard input (words and `--in` together is a usage error). The text streams to standard output (default); the generation id goes to standard error as `generation ID` |
| `ai responses [INPUT...]`, `ai messages [TEXT...]` | The Responses and Messages APIs with the same input rules, `--model`, `--system` and `--stream` as `ai chat`; `messages` also takes `--max-tokens` (default 1024). They print the output text |
| `ai embed [TEXT...] --model ID [--dimensions N]` | Embeddings: a table of index and dimensions. Words are one text; `--in` or a pipe gives one text per line |
| `ai rerank QUERY... --documents FILE\|- --model ID [--top-n N]` | Ranks documents (a JSON array of strings or objects, or one document per line): rank, index, score |
| `ai decide --model ID --question TEXT --state TEXT [--type noul\|choice\|score] [--choices a,b,c] [--dialect systemone]` | One question about a state; `choice` needs `--choices`, `score` takes them as its criteria. `--in FILE\|-` gives the whole request body instead (then the question flags are refused). `--dialect systemone` uses the systemone route |
| `ai extract --in FILE\|- [--schema FILE] [--model ID]` | Extraction: the body is JSON; `--schema` is a JSON object of fields merged into the body's `fields` |
| `ai image [PROMPT...] --model ID [--n N] [--size WxH] [--out FILE\|DIR] [--job [--wait]]` | Images: urls are printed; inline images are decoded to `--out` (a file for one image, `NAME-1.png`, `NAME-2.png` for several, or a folder, which is an existing folder or a path ending with `/`). `--job` creates an image job; `--wait` polls it |
| `ai video [PROMPT...] --model ID [--wait] [--interval S] [--timeout S] [--out FILE]` | Creates a video job and prints it. `--wait` polls it with one progress line per poll on standard error (status, elapsed seconds); `--out` (needs `--wait`) then downloads the video. A job that ends `failed`, `cancelled` or `expired` exits 1; a wait that runs out is `poll_timeout` (exit 1). A prompt that starts with the word `get` or `content` is taken as the subcommands below: pass the prompt with `--in` |
| `ai video get ID [--wait]`, `ai video content ID --out FILE` | The state of a video job, and the bytes of a finished one |
| `ai speech [TEXT...] --model ID [--voice V] [--format F] --out FILE` | Text to speech. Without `--out` and with a terminal as standard output it is refused (binary data never goes to a terminal); `--json` prints `{contentType, bytes, out}`, not the bytes |
| `ai transcribe AUDIO-FILE --model ID [--language L] [--format EXT]` | Speech to text, prints the text. The file is sent as base64 in the JSON form of the route (`input_audio {data, format}`, the format from the file extension or `--format`): the SDK sends JSON only, and the route accepts both JSON and multipart |
| `ai call KIND [--in FILE\|-] [--stream] [--out FILE]` | Any implemented kind of `ai capabilities` with a JSON body, for what has no command of its own: the kind must be known and implemented, else a usage error names the blocker. `--stream` prints one JSON line per chunk; bytes (speech) go to `--out` |
| `ai generation ID [--content]` | The record of a generation, as JSON; `--content` is the stored prompt and answer |

**Streaming and JSON.** `chat`, `responses` and `messages` stream by default. With `--json` they do not stream unless `--stream` is also given, and then standard output is one compact JSON line per chunk (nothing else); without `--stream`, `--json` prints the one raw answer. Every command passes Ctrl+C to the call, so an interrupt ends it with 130.

```
agha ai models --modality image
agha ai chat --model acme/big --system "be brief" "what is a monad?"
cat question.txt | agha ai chat --json --stream
agha ai video --model acme/film --wait --out clip.mp4 "a cat on a wall"
agha ai generation gen-123 --json
```

## Output

Human output is plain text (aligned columns, no colour). The data goes to standard output; notes (the id of a new session, `more: --cursor X`, tool calls, the end state of a turn) go to standard error, and `--quiet` hides them. `--json` prints the SDK's result as one document in camelCase; for `run` and `chat` it prints each feed line (`{ v, c, e }`) as one JSON line, in order, and nothing else. A failure is `error: message (code)` on standard error, or with `--json` one `{ "error": { code, message, details, status, requestId, exit } }` document there.

## Exit codes

| Code | Class | Examples |
|---|---|---|
| 0 | ok | |
| 1 | failure | `internal_error`, an unknown code, `doctor` with something missing |
| 2 | usage | an unknown command or flag, a missing argument, no server named, an unreadable config file |
| 3 | network | `network_error`, `heartbeat_timeout`, HTTP 408, 503 and 504 (the server did not answer in time or is not ready: retry) |
| 4 | auth | `unauthenticated`, `auth_*`, `token_*` |
| 5 | not found | `session_not_found` and every `*_not_found` |
| 6 | refused | forbidden, wrong state, conflict, limit, HTTP 429 rate limited (by the protocol's HTTP status) |
| 7 | invalid | `invalid_input`, `invalid_params`, `unknown_setting` |
| 8 | unsupported | `not_implemented`, `method_not_found`, `protocol_version_unsupported` |
| 9 | turn failed | a turn that ended `failed`, `canceled`, `exhausted` or `timed_out` |
| 10 | approval unanswered | a turn asked for an approval or an answer nobody could give (`--on-approval fail`, the default without a terminal): denied, and the turn canceled |
| 130 | interrupted | Ctrl+C |

The class comes from the SDK's own codes first, then the shape of the server's code, then the HTTP status (the response's, or the protocol's error table for an in-process call).

## Approvals in the terminal

When the feed raises a tool approval the turn waits, and the CLI asks on standard error: `allow? [y]es once / [t]his turn / [s]ession / [N]o`, read from standard input. Anything else, an empty line or the end of input is a refusal (the reason is sent with it). `--yes` approves every tool call without asking. Questions of the turn (`ask.requested`) are asked the same way: a number picks an option (`1,3` for several), any other text is the person's own answer. An ask raised twice on the feed is asked once. The answers are `turns.answer` calls; `approvals answer` does the same later, from another terminal. Ctrl+C aborts the stream and cancels the turn; a second one exits.

## Secrets

A token is never printed. Every line the program writes goes through a redactor that replaces the token with `***`, so a server that echoes the credential in an error does not leak it either. `--verbose` logs the method, URL, status and time of each request and never a header or a body. `profile ls`, `profile show` and `config` say where a token comes from, not what it is (`tests/cli/Secrets.test.ts`).

## Building the binary

```
bun scripts/BuildSidecar.ts apps/agent-harness-cli/src/bin.ts apps/agent-harness-cli/dist/agent-harness --minify
```

The `build` script of the package (`bun run --cwd apps/agent-harness-cli build`) runs the same. It produces `dist/agent-harness.exe`, about 118 MB on Windows x64 because the host and libSQL are in it. Copy or link it as `agha` for the short name, since one executable cannot have two names. The first start of a new executable can take several seconds (antivirus); later ones start at once. The recipe and its limits are in [COMPILED_BUILD.md](COMPILED_BUILD.md).

**`serve` and `--local` in the compiled binary.** They hand the host the module map of the API app (`@agent-harness/api/Modules`, [COMPILED_BUILD.md](COMPILED_BUILD.md)), so a plugins file of the shipped set (`config/plugins.consumer.yaml`) mounts in the compiled executable as it does from the sources. A module outside the map still loads by name, which a bundle cannot do. `tests/host/SidecarBuild.test.ts` (opt in with `COMPILED_BUILD=1`) runs the compiled `--local`. `run` and `chat` with `--local` still need a feed the in-process host does not keep (`no_live_feed`): use `serve` and `--url` for them.

## Tests

`tests/cli`, run with `bun test tests/cli`: the parser and the command table (a table of command lines, the `--help` pages generated from the rows, the completion scripts); each command's request and output, with `--json`, through the SDK's `createFakeLocal`; exit codes per error class; the order of a streamed turn and the approval flow with injected standard input; profiles and the precedence of settings; a token never printed (against a real local HTTP server that echoes it); the import rules; and one real in-process run (`--local` with the fake provider and a libSQL file) over the methods the API app binds.
