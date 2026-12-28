# Plugin bundles and the marketplace

A **bundle** is a folder that ships skills and commands together, with a name and a version, in the layout of a Claude Code plugin. A **marketplace** is a catalogue of bundles: where each one is fetched from, and what is installed. Two plugins carry this (`plugins/marketplace`): `bundles-directory` loads bundles, `marketplace` installs them and answers the `/plugin:*` commands. The plan and its decisions: [specs/SKILLS_AND_MARKETPLACE_PLAN.md](specs/SKILLS_AND_MARKETPLACE_PLAN.md). Skills themselves: `config/skills/README.md`.

## A bundle

```
my-bundle/
  .claude-plugin/plugin.json     (or .codex-plugin/plugin.json, as Codex writes it) { "name": "my-bundle", "version": "1.0.0", "description": "...", "skills": "skills", "commands": "commands" }
  skills/review/SKILL.md          the skill my-bundle:review, and the command /my-bundle:review
  commands/deploy.md              the command /my-bundle:deploy
  agents/reviewer.agent.yaml      the agent my-bundle:reviewer (docs/AGENTS.md)
```

- `name` is required: lowercase words joined by hyphens. It prefixes everything the bundle ships (`my-bundle:review`), so two bundles never clash. A second bundle of a name already loaded is left out and named.
- `skills` and `commands` name folders inside the bundle (a string or a list; default `skills` and `commands` when they exist). A path that leaves the bundle is refused.
- Skills load as in `config/skills/README.md`; command files as in [COMMANDS.md](COMMANDS.md) (a subfolder is a namespace: inside the example bundle, `my-bundle/commands/git/status.md` is `/my-bundle:git:status`).
- **MCP servers** (`.mcp.json`, `mcpServers` of the manifest) are read and handed to the `mcp-servers` plugin, off until a person connects them ([MCP.md](MCP.md)).
- **Agents** (`agents/*.agent.yaml`; the manifest's `agents` may list folders or `.agent.yaml` files inside the bundle, and a path that leaves the bundle is refused) are read with the `bundle` scope of the agent definition ([AGENTS.md](AGENTS.md)): no `approvals`, nothing wider than the host allows, no command, path or secret. A file that breaks a rule is not loaded and a `bundles/warned` event names the file and the key. The rest register in the `agents` registry as `<bundle>:<slug>`, read-only (the app offers "Duplicate to edit"), and go when the bundle is uninstalled, turned off or removed. A bundle agent names its own skills as `<bundle>:<skill>`, and the bundle's MCP servers arrive off, as always: a person connects them.
- **Not loaded** (named in a `bundles/warned` event, never silently dropped): `hooks` in the manifest and the folder `hooks/`, Codex's `apps`, and a file of an agents folder that is not a `.agent.yaml` (Claude Code's `agents/*.md`).
- A bundle that cannot be read (no manifest, not JSON, a bad name) is refused by name (`bundles/refused`); the others still load.

`bundles-directory` options: `directory` / `directories` (a bundle folder, or a folder of them), `stateDir` and `project` (also load what the marketplace installed and enabled), `dynamicContext` (as for skills). It reads again when the marketplace changes something, and while the kernel watches, when a folder changes.

## The marketplace

A marketplace is a folder or a git repository with `.claude-plugin/marketplace.json` (or `.agents/plugins/marketplace.json`, as Codex writes it):

```json
{ "name": "team", "plugins": [
  { "name": "tools", "source": "./plugins/tools", "description": "Linting", "version": "1.0.0" },
  { "name": "remote", "source": { "source": "github", "repo": "acme/remote", "sha": "0123abc..." } }
] }
```

| Source | Meaning |
|---|---|
| `"./path"`, `{ "source": "local", "path": "./path" }` | A folder inside the marketplace (it may not leave it) |
| `{ "source": "github", "repo": "owner/repo", "ref"?, "sha"? }` | A GitHub repository |
| `{ "source": "url", "url", "ref"?, "sha"? }` | Any git URL |
| `{ "source": "git-subdir", "url", "path", "ref"?, "sha"? }` | One folder of a git repository |
| `{ "source": "npm", ... }` | Not supported (refused with `unsupported_source`) |

`marketplace` options: `stateDir` (required), `project` (for the `project` and `local` scopes), `policy`.

### Entries that are the plugin

A catalogue entry may be the plugin itself (Claude Code's `"strict": false`, as Anthropic's skills repository writes it): the folder has no manifest, and the entry lists the `skills` (and `commands`) it takes. The install writes the manifest the entry stands for into the cached copy. A Codex entry's `policy.installation` other than `AVAILABLE` refuses the install.

### State

Files, as the decision in the plan says: git is the version.

| What | Where |
|---|---|
| Marketplaces added | `<stateDir>/marketplaces.json` (a folder marketplace is read where it is; a git one is cloned to `<stateDir>/cache/marketplaces/<name>`) |
| Installed bundles | `<stateDir>/cache/plugins/<marketplace>/<plugin>/<version>[-<commit>]` |
| Skill repositories imported | `<stateDir>/imports/<name>/` (a bundle written around the clone, see below) |
| Scope `user` | `<stateDir>/installed.json` |
| Scope `project` | `<project>/.agent-harness/plugins.json` (kept in the repository: a teammate's machine sees the name and installs it on demand) |
| Scope `local` | `<project>/.agent-harness/plugins.local.json` (not kept) |

The most specific scope that names a plugin decides whether it is on (`local`, then `project`, then `user`). A plugin a project names that this machine has not installed is left out, not an error. A cached bundle is deleted when the last scope that used it lets go.

### Commands

| Command | Does |
|---|---|
| `/plugin:marketplace-add <source>` | Add a marketplace: a folder, `owner/repo`, or a git URL |
| `/plugin:marketplace-list`, `-update <name>`, `-remove <name>` | List; fetch again (git); remove (refused while something installed came from it) |
| `/plugin:list` | The plugins marketplaces offer, with where each is installed |
| `/plugin:inspect <plugin@marketplace>` | What it would install: source, commit, skills, commands, script files, the agents it ships with their skills and servers, and hooks, MCP or apps it ships that are not loaded |
| `/plugin:install <plugin@marketplace> [scope]` | Install (asks the person to confirm first) |
| `/plugin:update <plugin@marketplace> [scope]` | Fetch again; a source pinned with `sha` does not move (asks to confirm) |
| `/plugin:uninstall`, `/plugin:enable`, `/plugin:disable` | `<plugin@marketplace> [scope]` |

They are action commands: they need the right to administer the session, run through `commands.run` like any other, and answer a refusal as a message with its code (`[not_found]`, `[needs_trust]`, `[source_not_allowed]`, `[pin_mismatch]`, `[git_failed]`, `[invalid]`, `[unsupported_source]`, `[already]`, `[in_use]`).

### Trust and safety

A bundle can ship scripts that a skill tells the model to run, and its skills and commands are instructions the model follows. So:

- **Nothing installs untrusted.** `MarketplaceStore.install` and `update` refuse (`needs_trust`, with what the bundle ships) unless called with `trusted: true`. The commands set it only after the person confirms (`/plugin:inspect` shows what they are confirming).
- **Pinning.** A source with `sha` installs exactly that commit; an update never moves it; a clone that is not at the pin is refused. The install state records the commit of every git install.
- **Policy** (managed): `policy: { allowedSources: [...], blockedSources: [...] }` matches patterns (`*` is any run of characters) against `github:owner/repo`, `url:<url>` and `path:<absolute path>`. A source that is blocked, or not allowed when a list is given, is refused, for a marketplace when it is added and for a plugin when it is installed.
- **Scripts do not run on their own.** An installed bundle's skills can reach files, and a `` !`command` `` runs only when the deployment allows that command (`dynamicContext`, `config/skills/README.md`); the tools a model uses keep their own approvals and `allowed-tools` is never a grant.
- A bundle is copied into the cache without its `.git` folder; a symbolic link is not followed when its contents are listed.

### Skill repositories

A repository that is only a tree of `SKILL.md` folders (Hermes and OpenClaw publish theirs so) is not a marketplace and has nothing to install. **Importing** one clones it (shallow), or copies it when it is a folder, or unpacks it when it is a `.zip` file, and wraps it as a bundle, so it loads like any other:

```
<stateDir>/imports/<name>/.claude-plugin/plugin.json   written here: { name, version, description, skills: [the folders that hold skill folders] }
<stateDir>/imports/<name>/.import.json                 { source, id, commit, addedAt }
<stateDir>/imports/<name>/src/                         the clone, the copy or the unpacked zip, without .git
```

**Sources.** `owner/repo` (GitHub), a git URL, a folder, or a `.zip` file. A path is read **on the engine's machine**. For a zip or a folder on the machine the app is on (which may not be the engine's), the Skills tab has **A zip file…** and **A folder…**: the app sends the zip, or zips the folder itself (leaving out `.git` and `node_modules`, at most 5,000 files and 50 MB), with `marketplace.upload`, and the engine keeps it as a source (`<stateDir>/uploads/<id>/<name>.zip`) for the same review and trust as any other. The import is named after the zip (`team-skills.zip` is `team-skills`), is shown as `uploaded team-skills.zip`, and, having no path to read again, cannot be updated: remove it and upload the new zip. A kept zip that is never imported is removed after a day.

**A zip is untrusted bytes.** It is read (`plugins/marketplace/src/Zip.ts`) with limits and into a folder it cannot leave: a name that is absolute, has a drive letter or climbs with `..` refuses the whole zip before anything is written; the number of entries (20,000), one file (50 MB unpacked), the total (300 MB unpacked) and the zip itself (100 MB) are checked from its table before anything is inflated, so a zip bomb is refused; a link in a zip is only a file that holds its target's name; `__MACOSX/` and `.DS_Store` are dropped, and the one folder a download wraps everything in is taken off.

- `<name>` is the repository's name as a bundle name (`NousResearch/hermes-agent` is `hermes-agent`), so its skills are `hermes-agent:<skill>` and the commands `/hermes-agent:<skill>`. A `SKILL.md` is looked for up to five folders down; a folder that has one is a skill and is not searched further. A repository with none is refused, and one that is a marketplace is told to be added as one.
- The same rules as a plugin: nothing is imported untrusted (`needs_trust` says what it ships: skills, script files, what is not loaded), the deployment's policy decides which sources are allowed (`github:owner/repo`, `url:<url>`, `path:<folder or zip>`, and `upload:<name>.zip` for a zip the app sent: a policy that lists allowed sources must allow `upload:*` for the app's zip and folder choosers to work), and the import is the repository's default branch as cloned (no pin). An update clones again and replaces the copy.
- `bundles-directory` reads `<stateDir>/imports` beside what the marketplace installed, when it has `stateDir`. An import is on until it is removed (there is no enabled flag, and no scope: it is the host's).

### The app

The desktop app's **Settings, Skills** tab drives all of this through six protocol methods (docs/PROTOCOL.md, `marketplace.*`, scope `config:admin`; the tab is not there for a token that may not administer the host): `marketplace.list` (marketplaces, the plugins they list, what is installed in every scope, the imports, and the scopes an install may use), `marketplace.inspect`, `marketplace.add`, `marketplace.update`, `marketplace.remove` and `marketplace.set_enabled`. A `kind` says what an entry is: `marketplace`, `plugin` (`plugin@marketplace`) or `skills` (a repository, above). They are the `/plugin:*` commands with structured answers (`MarketplaceAdmin`, one facade over the store and the imports), and a store refusal leaves as `marketplace_<code>` (`marketplace_needs_trust`, `marketplace_not_found`, `marketplace_in_use` ...; `marketplace_not_configured` when the plugins file has no `marketplace` row).

- **Trust.** Adding a plugin or a skill repository, and updating one, is first refused or inspected: the app shows what it ships (the source and commit, the skills, the agents with the skills and MCP servers each names and the start of its instructions, the script files a skill could tell the model to run, the hooks, MCP servers and apps that are not loaded) and keeps it only after the person confirms (`trusted: true`).
- **Scopes.** The default is `user`. `project` and `local` are offered, in the confirmation, only when the host has a `project` (the `marketplace` row's option).
- **Where the app's engine gets them.** `apps/agent-harness-api/resources/plugins.desktop.yaml` has the `marketplace` and `bundles` rows with `stateDir: ./plugins` (the app data folder) and no `project`.
- **Refresh.** The toolbar of the tab has a Refresh button that reads the skills in use and the marketplace state from the engine again (`skills.list`, `marketplace.list`). It shows what the engine has now; it does not make the engine read a folder it is not watching.
- The demo world answers the same methods from memory (any `owner/repo` is a marketplace of two plugins; nothing is fetched).

### Sharing a skill or an agent

- **Export a skill.** The Skills tab has **Export** on each skill (`skills.export`, any caller). A **zip** holds `<name>/SKILL.md` as written and the text files the skill attaches; the **inline form** is the YAML an agent file carries under `skills:` (name, description, body, files), refused (`agent_invalid`) when the skill does not fit the inline caps (docs/AGENTS.md). Both turn the secret references that belong to this machine (`secret:file:...`, `secret:db:...`) into placeholder names (`secret:env:NAME`). The helper is `exportSkill` of `@agent-harness/plugin-agents/Export`, the same code `agents.export` uses for `include_skills`.
- **Import.** The zip or folder chooser of the Add skills dialog accepts a zip, a folder, or one `.agent.yaml`; the last goes to the agents import (check, then save), not to the skills. A zip or folder that has no `SKILL.md` but `*.agent.yaml` files (a zip of only `agents/`) is imported as a bundle of agents, with the same trust review.
- **A missing skill.** An agent that names a bundle's skill (`<bundle>:<skill>`) that this machine lacks is listed in the agent's "Missing on this machine" panel with a button to the Skills tab; nothing is installed for the person.

### Internal skills

**Skills the model writes.** `@agent-harness/plugin-skills/Authored` (plugin `skills-authored`, option `directory`: the desktop engine mounts it with `./skills` in the app data folder) gives the model `skill_read(op, name, scope)` (no approval; `op` is `list` or `get`) and `skill_write(op, name, description, when_to_use, body, loading, disable_model_invocation, user_invocable)`: `op` is `create` (default) or `edit`; an edit keeps every field it does not name, the other front matter keys and the attached files, and changes only a skill in this folder (the two flags write `disable-model-invocation: true` and `user-invocable: false`). It writes `<directory>/<name>/SKILL.md`, reads it back through the loader every skill goes through (a file that does not load is removed and the reason is the error), and registers the skill **live**: the next turn lists it, and `$name` and `/name` reach it, with no restart. It never replaces a skill (a name taken by a folder or by any other source is refused), the name is lowercase words joined by hyphens, and it is a write tool that asks every call (no folder access covers it; only the session's Full access, or Auto decide when its check allows, runs it unasked). The folder is read again when the engine starts.

**Your own skills: `skills.put`, origin, history.** The folder `skills-authored` reads (or a `skills-directory` row with `user: true`) is the person's own. `skills.list` and `skills.get` say where each skill comes from: `origin` is `user`, `bundle:<name>` (an id with a `<name>:` prefix), `internal` (`skills-internal`) or `shipped`, and `editable` is true only for `user`. Each row also carries `tokens` (`{ listing, body, files }`) and `tokens_method`: an estimate of what the skill occupies in context (docs/PROTOCOL.md, "Token counts"). `skills.put(name, skill_md, files, expected_revision?, note?, previous_name?)` (ConfigAdmin) writes a user skill the way `skill_write` does: the whole `SKILL.md` and the text files beside it (the same limits as the loader; files not named are removed), read back through the loader, and put back as it was when it does not load. It runs no script (a dynamic `!command` in the body stays under the deployment's `dynamicContext` allow list when the skill is used). A bundle, internal or shipped skill is read-only: it is refused with `invalid_input`, and you copy it to your own skills under a new name to change it. `expected_revision` is the `content_hash` of the last read (of the SKILL.md and files only): a skill that hashes otherwise is `version_conflict` and nothing is written.

`previous_name` renames one user-owned skill to `name`: `name` is the new folder name and must match the `name` in the `skill_md` front matter, the old skill must exist (`skill_not_found` otherwise), and a name already taken by a skill folder or any mounted skill is refused with `invalid_input`. The skill's existing supporting files are kept (the whole folder moves; files named in `files` are added or replaced), `expected_revision` is checked against the old skill, and the live registry drops the old name and lists the new one. A failed rename (for example a `skill_md` naming another skill, or an oversized file) leaves the old folder and its files as they were and records nothing. `previous_name` equal to `name` is an ordinary write.

Every write of a user skill is kept in the version history (kind `skill`, key the name): `skill_write` (source `tool`), `skills.put` (`api`), a hand edit found when the folder is read again (`file`) and a restore (`restore`). A rename records the old skill's snapshot (source `system`) and a tombstone (content null, source `api`) under the old name, and version 1 under the new name with `renamed_from` set to the old name; the old name's versions stay readable. `versions.restore` writes an old version back through the same writer as `skills.put` and appends a new version; it is `version_conflict` when the folder changed on disk since the latest version. The history never holds a secret: a key or token in the SKILL.md or an attached file is replaced by a marker, the version is flagged `redacted` and cannot be restored. A skill over 1 MiB with its files is written but not recorded (`history: skipped_too_large`). A skill has no delete method; a rename is the only tombstone under its old name.

`@agent-harness/plugin-skills/Internal` (plugin `skills-internal`) registers the skills that explain how to configure the harness itself: `agha-add-skill`, `agha-add-tool` (how to write a script tool and its paired skill with `tool_write`), `agha-add-mcp`, `agha-edit-ui`, `agha-edit-core`, `agha-edit-models`, `agha-edit-prompts`, `agha-shell-files` (how to list, read, write and edit files with the shell tool alone; one reference per platform) and `agha-ui-plugin` (the files `config/skills/agha-*/SKILL.md`). The same plugin embeds `browser-requests` (`config/skills/browser-requests/SKILL.md`), which is not about configuring the harness: it teaches an agent to make requests in the visible in-app browser (docs/BROWSER.md). They are embedded in the program as text, with the files they attach (`references/`, `templates/`: `INTERNAL_SKILL_FILES`), so `skills` (op `file`) returns them (`tests/agent/SkillFiles.test.ts` fails when a file is missing, `tests/guards/SkillReferences.test.ts` when a SKILL.md names a file its folder lacks), so the compiled sidecar has them with no folder to ship, and they are on-demand skills (a name and a description in the listing, the body from the `skills` tool). The desktop engine mounts the row (`apps/agent-harness-api/resources/plugins.desktop.yaml`); leave it out to have none. Do not mount it with a `skills-directory` row that reads `config/skills` (the repository's own `config/plugins.yaml` does): the names would be taken twice. A new `agha-*` folder, and each file it attaches, must be added to `INTERNAL_SKILLS` and `INTERNAL_SKILL_FILES` (`tests/seams/SkillInternal.test.ts` fails until it is).

### Not built

An npm source, hooks in a bundle, and skill-scoped hooks are not supported (the plan says why); the MCP servers of a bundle are [MCP.md](MCP.md). Automatic updates and a trust list per marketplace are not built. A skill repository cannot be pinned to a commit. The app does not edit the policy.

## Tested against the public marketplaces

On 2026-12-04 each of these was added or cloned and everything in it installed or loaded, with the code of that day (the probe was a script, not a test: the tests keep the shapes it found, `tests/marketplace/Ecosystems.test.ts`):

| Ecosystem | What | Result |
|---|---|---|
| Claude Code, `anthropics/claude-code` | git marketplace, 12 plugins | 12 installed, 9 skills and 15 commands loaded; 5 plugins ship hooks and 5 agents (named, not loaded) |
| Anthropic, `anthropics/skills` | folder marketplace of entries that are the plugin (`strict: false`), 5 plugins | 5 installed, 19 skills |
| Codex, `openai/plugins` | `.agents/plugins` catalogue, 65 plugins (62 local, 2 `url`, 1 `git-subdir`) | 65 installed, 533 skills and 40 commands loaded; 36 ship apps, 31 MCP servers, 12 agents, 3 hooks (named, not loaded) |
| Hermes, `NousResearch/hermes-agent` | skill folders (Hermes has no git catalogue: its hub is a service) | 185 of 185 skills load |
| Hermes, `Almured/hermeshub` | skill folders | 22 of 22 |
| OpenClaw, `openclaw/openclaw` | skill folders (ClawHub is a registry service, not a git catalogue) | 137 of 137 |

What that found and is fixed: a Codex-layout catalogue and manifest, `local` sources, entries that are the plugin, `compatibility` written as text (53 skills were refused), `argument-hint: [x]` read by YAML as a list, `_` documents in `commands/`, and git refusing to check out paths past 260 characters on Windows (the store clones with `core.longpaths=true`). Hermes and OpenClaw skills are plain `SKILL.md` folders: mount them with `skills-directory` (`directory`), there is nothing to install. What is not tested: the hubs themselves (agentskills.io, ClawHub) and any private marketplace.

## Configuration

```yaml
  - id: marketplace
    module: "@agent-harness/plugin-marketplace/Marketplace"
    options: { stateDir: ./data/plugins, project: ., policy: { allowedSources: ["github:acme/*", "path:*"] } }
  - id: bundles
    module: "@agent-harness/plugin-marketplace/Bundles"
    options: { stateDir: ./data/plugins, project: . }
```

Mount `bundles` after `skills-directory` and `commands-directory`. The same `stateDir` and `project` in both rows.

## Community plugins (engine installs)

A community plugin is a GitHub repository. Its release carries two files: `plugin.json` and one prebuilt JS file. The engine installer (`plugins/marketplace/src/Engine.ts`) fetches them, checks them and caches them. It does not mount the plugin. The kernel mounts it, and the kernel decides its trust from the row source. A `plugin.json` never sets a trust level or a kind: the parser refuses those keys.

**The network seam.** The store takes `fetch?: FetchLike`. The default is the global `fetch`. A test passes a table of url to body, so no test uses the network. The seam is a GET that returns `ok`, `status`, `arrayBuffer()` and `json()`.

**Install steps.**

1. `inspect(repo, version?)` reads `https://api.github.com/repos/<owner>/<repo>/releases/latest` (or `tags/<version>`). It reads `plugin.json` with the kernel parser. It returns the id, version, repo, capabilities, the sha256 of the entry file and the file list.
2. `install(repo, { trusted, expectedSha256, expectedId })` answers `needs_approval` until `trusted` is true. It refuses an entry file whose sha256 is not `expectedSha256` (`hash_mismatch`).
3. It writes `<stateDir>/cache/engine/<id>/<version>/` and records the install in `installed.json` as `<id>@community` with `type: "engine"`, the entry path, the sha256 and the approved capabilities. A new install is off.
4. `update(id)` fetches the newest release. A changed entry hash or a changed capability set answers `needs_approval` again. `checkUpdate(id)` only reports. `uninstall(id)` removes the record and the files.

The install state owns `enabled` (`setEnabled`). The overrides file does not hold it.

**Refusals.** The error codes are in `MarketplaceErrorCode`:

| Code | Meaning |
|---|---|
| `release_failed` | The release lookup or a download failed. A GitHub rate limit (60 requests an hour without a token) says so in the message. |
| `hash_mismatch` | The entry file is not the pinned one. |
| `manifest_invalid` | `plugin.json` is missing or invalid, the id or repo does not match, the entry is not one `.js` or `.mjs` file name, or the release has a `package.json`. |

**The catalogue file.** A community catalogue repository has `community-plugins.json` at its root: a list (or `{ "plugins": [...] }`) of `{ id, title, author, description, repo, category }`. `repo` is `owner/repo` or `github:owner/repo`. `EngineInstaller.catalogue(source)` reads it from a folder, or clones `owner/repo` or a git URL with the store's git runner. It refuses a duplicate id.

**The state of one plugin in the app.** `CommunityState.ts` holds a pure reducer: `reduceCommunity(state, event)`.

| State | Buttons (`communityActions`) |
|---|---|
| `available` | install |
| `downloading`, `removing` | none |
| `awaiting_approval` | approve, decline |
| `installed_disabled` | enable, remove |
| `enabled` | disable, remove |
| `update_available` | update, enable or disable, remove |
| `failed` | retry |

The events are `install`, `downloaded`, `approved`, `declined`, `enable`, `disable`, `update_found`, `update`, `remove`, `removed` and `fail`, `retry`. A stale or illegal event returns the same state. `declined` goes back to `available` after an install and to `update_available` after an update. `fail` keeps the state it left, and `retry` returns to it.
