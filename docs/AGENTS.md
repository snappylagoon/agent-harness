# Agents

An **agent** is a named definition: instructions, skills, MCP server names, tools, a model and limits. It is a file (`<slug>.agent.yaml`) that is easy to load and share. The plan, the scopes, binding and sharing are in [specs/AGENTS_PLAN.md](specs/AGENTS_PLAN.md).

What is built so far is the **definition**: a pure module (no I/O) in `packages/core/src/agents/`, exported from `@agent-harness/core`, and the **binding** of a session to an agent (below). The **catalog** (below) is the plugin `agents-directory`; the app's tab to manage them is described below, and the session side (the picker) in "The session side of the app". An agent is not an `AiAgent` (the engine's loop object): this page's `AgentDefinition` is the user-facing definition.

## The file

```yaml
# release-reviewer.agent.yaml
version: 1
agent: release-reviewer         # slug: lowercase words and hyphens
description: Reviews a diff for bugs; reports, never edits
instructions: |                 # or  instructionsFile: ./release-reviewer.md  (exactly one)
  You review code. Report each problem with file and line.
model: bedrock-eu:eu.anthropic.claude-sonnet-5-5        # optional
personality: analyst           # optional prompt ID from the personality library
reasoning: high                 # optional: off, minimal, low, medium, high, xhigh, max
skills:                         # optional; each entry is one of
  - review-checklist            #   a name, resolved on the host
  - { name: "bundle:style", hash: 0123456789ab }   # a name pinned to a hash
  - name: house-rules           #   an inline skill: it travels in the file
    description: Our house rules
    body: |
      ...
mcp: [github, docs]             # names of MCP servers the host already has
tools:
  enabled: [bash]    # narrowing only
  access: write                 # read, write or delete: the highest access a tool may have
limits: { maxSteps: 12 }        # narrowing only: maxSteps, maxTotalTokens, maxSeconds, maxCostUsd, maxOperationTokens
approvals: { autoApprove: read }  # narrowing only
delegates: [explorer, builder]  # optional: narrows the agents this agent may start (below)
deny_commands: ["git push*", "rm*"]   # optional: shell commands it never runs (fnmatch globs; a project or session adds more, never removes)
shell_profile: read_only        # optional: default, or read_only (a shell call runs only when every command in it only reads)
browser_profile: Work sites     # optional: the name of a browser access profile (docs/BROWSER_PROFILES.md); it applies together with the type's and the session's, never alone widening them
computer_profile: Office apps  # optional: the name of a computer profile (docs/COMPUTER.md, "Application profiles (c7)"); only the agent layer names it, and it only narrows which window may be attached
```

The keys `deny_commands`, `shell_profile`, `browser_profile` and `computer_profile` are snake_case, as wire strings are (the older keys such as `autoApprove` keep their spelling).

## Personality prompts

`personality` selects a prompt from the shared personality library. The host seeds
Analyst, Skeptic, Pragmatist, Researcher, Reviewer and Chair. These entries are
editable and copyable; built-in entries cannot be deleted. Personality text adds
a perspective to host instructions and does not change tools, skills, approvals,
permissions or limits.

The existing plugin data API exposes `personalities/prompts` in global scope,
with data `{ name, text }`, and `personalities/assignments` in user scope, keyed
by catalogue agent ID, with data `{ personality }`. Assignments work for shipped
agents too. Deleting an assignment restores the definition default; setting its
personality to `null` clears it. Existing sessions read the owner's assignment on
each subsequent turn. Global prompt writes require the configuration policy as
well as the API's plugin data write scope. Missing deleted custom prompts resolve
to no personality, leaving the saved selection visible for repair.

Council resolves each member and chair at run startup: explicit selection wins,
then the user's assignment, then the agent definition. An omitted Council field
inherits; `null` clears. Model members have no agent default. Runs retain the
resolved `{ id, name, text, version }` snapshot, so edits affect later runs.
Shared instructions reach every participant; synthesis instructions reach the
chair. Selected skill text uses host instruction channels, outside the question.

## Rules

- An unknown key is an error that names its path (`limits.maxStep`). `version` is `1`.
- A file is **references, not copies**: skills by name, servers by name. A skill may be inlined (within the skill caps: 200 files, 256 KiB each, 2 MiB).
- A file never carries: a stdio server (`command`, `args`, `env`, `cwd`), a server address or headers, a secret value (a key, a token, a private key), a folder path, `full` access, and, when it comes from a bundle (`AgentScope.Bundle`), any `approvals`. `parseAgentYaml` refuses it and the error names the key.
- `tools`, `limits` and `approvals` can only **narrow**: `agentWidenings(ceiling, definition)` lists the keys wider than what the session type and the host allow. A `null` limit (no limit) is not allowed.
- `requires` is computed from the file (`agentRequires`): the skills by reference, the servers and the tools it names. An inline skill requires nothing.
- The **revision** is the sha256 of the normalised definition, 12 characters. Normal form: a skill name is `{ name }`, sets are sorted without repeats, text has `\n` line ends and is trimmed. Key order, comments and spacing do not change it. `instructionsFile` is a name here: the file's text is not part of the revision.

## The module

| Name | What it does |
|---|---|
| `AgentDefinitionSchema` | the zod schema (`z.strictObject`) |
| `parseAgentYaml(text, scope?)` | text to `{ ok, definition, revision, requires }` or `{ ok: false, errors: [{ path, message }] }`; never throws |
| `checkAgent(raw, scope?)` | the same for an already parsed value |
| `normaliseAgent`, `agentRevision`, `agentRequires` | normal form, revision, requires |
| `agentRefusals(raw, scope?)` | what a file may not carry |
| `agentWidenings(ceiling, definition)` | the narrow-only check |
| `agentToYaml(definition)` | the file text; parsing it back keeps the meaning and the revision |
| `AgentScope` (`shipped`, `user`, `project`, `bundle`), `AgentRole` (`primary`, `subagent`) | wire strings, spelled once in `packages/core/src/agents/Names.ts` |

A bound agent whose skill, server or tool is missing fails with `AiErrorCode.AgentUnresolved` (`agent_unresolved`) in `packages/core/src/ErrorCodes.ts`, at bind and at each turn (below).

Tests: `tests/core/AgentDefinition.test.ts`.

## Where agents live: the catalog

The `agents-directory` plugin (`@agent-harness/plugin-agents/Directory`) reads `*.agent.yaml` files into the `agents` registry (a registry of the kernel, like `skills`; entry type `IAgentEntry`). One id per agent: the slug, or `<bundle>:<slug>` for a bundle's.

| Scope | Where | Option of the row | Editable |
|---|---|---|---|
| `shipped` | the Assistant definition in `config/agents/`, embedded in the program | `shipped: true` | no |
| `user` | the user's folder: `AGENT_HARNESS_AGENTS_DIR` (the desktop app sets it to `<app data>/agents`) | `user: <folder>` | yes |
| `project` | `<project>/.agent-harness/agents/` | `projects: [<project folder>]` | yes |
| `bundle` | a bundle's folder of `*.agent.yaml`, id `<bundle>:<slug>` | `bundles: { <name>: <folder> }`; an installed bundle's agents are registered by the `bundles-directory` plugin (see "Sharing") | no |

- **Shadowing.** A name taken in a higher scope shadows the lower: project over user over shipped. A bundle's id is namespaced, so it never shadows and is never shadowed. Within a scope the first folder wins. The loser is named in `agents/warned` and the console; same-name resolution is a replace, never a merge.
- **A bad file is refused.** The file is parsed with its scope's rules (`parseAgentYaml(text, scope)`: a bundle's file may not carry `approvals`). A refused file is named in `agents/refused` (path, then each key that is wrong) and the console, and the last good version of it keeps serving, as the other directory plugins do (`LastGoodSet`). A file that is deleted leaves the catalog.
- **A file name that is not its slug** (`copy.agent.yaml` declaring `alpha`) loads, with a warning: name it `alpha.agent.yaml`.
- **Live.** With the kernel watching, or with `watch: true` (the desktop engine), an added, edited or removed file is followed within a moment. `create: true` makes the user's folder.
- **The entry** (`IAgentEntry`): the normalised `definition`, `revision` (also its `version`), `origin` (`shipped`, `user`, `project`, `bundle:<name>`), `canEdit` (true for `user` and `project` only), the file `path` (never sent to a client) and `requires`.
- **`missing`** is computed per host by `agents.list` and `agents.get` (`missingOf` in `packages/host/src/methods/Agents.ts`): the skills of `requires` not in the `skills` registry, the tools not in the `tools` registry, and the MCP servers that are not **connected** (a declared but idle or failed server is missing, since a binding needs its tools).
- **Writing.** `writeAgent(directory, definition, { scope, replacing })` (`@agent-harness/plugin-agents/Write`) is what `agents.save` uses: it checks the definition with the loader's own rules, writes `<slug>.agent.yaml` atomically, refuses a slug another file of the folder holds (`AgentWriteError`, failure `exists`) unless that file is `replacing`, and removes the old file when the slug was changed. An invalid definition is an `AgentWriteError` with failure `invalid` and the errors by key.

Methods (docs/specs/PROTOCOL_CATALOGUE.md 4.16, scope `*`): `agents.list` (`GET /api/v1/harness/agents`) gives `{ id, name, description, origin, can_edit, revision, version, model, requires, missing }` for each agent (`version`: see "Version history"); `agents.get` (`GET /api/v1/harness/agents/{agent_id}`) adds `definition` (keys as the file spells them, `verbatim`) and `yaml`; an unknown id is `agent_not_found`. The writing methods are below ("Writing, importing and exporting").

### Assistant

Assistant is the only bundled agent. It starts with the `agha` skill index, bash, and the catalogue controls. It loads skills and tools as needed within the session's permissions. Use `agha-research` and `agha-code-review` for research and code review, `browser-requests` for the visible browser, and `computer-use` for desktop applications.

A default Assistant chat does its work directly and starts sub-agents when asked or when the work splits into independent parts. A Council can use the same Assistant definition in several child sessions with different models or roles. A user or project can add agent definitions and configure their delegate allowlists.

The catalogue ID is `assistant`. Existing sessions and Council rosters that reference the previous `agha` agent ID still resolve to Assistant.

### Personalities

In **Settings ? AI ? Prompts ? Personalities**, choose a seeded prompt such as Analyst, Skeptic, Pragmatist, Researcher, Reviewer, or Chair. You can copy a prompt or create your own. A configuration administrator can edit shared prompts. In **Settings ? AI ? Agents**, select a personality for an agent, including the bundled Assistant. This personal preference applies on subsequent turns. Portable agent definitions can also specify a default personality ID in YAML.

Council cards can inherit the agent’s personality, choose a different one, or clear it for that seat. The host resolves the instructions before execution and saves the resolved prompt and revision for each Council run. The instructions are separate from submitted chat text and do not change tools or permissions.

## Writing, importing and exporting

The plugin also provides a small service, `agentsFiles` (`AgentsFiles`, `@agent-harness/plugin-agents/Directory`): the user's folder, the projects' `.agent-harness/agents` folders and `refresh()`, which reads the folders again at once, so a write shows in the catalogue before any watcher fires. A host without the plugin has no such service and the writing methods answer `agents_not_configured` (501).

| Method | Scope | Does |
|---|---|---|
| `agents.save` | `config:admin` | writes `<slug>.agent.yaml` from `yaml` or `definition` (exactly one). Without `agent_id` it makes a new agent in the user's folder (or the first project's, with `scope: project`); a name that is taken is `agent_exists` (409). With `agent_id` it updates that agent in the folder it came from (a changed name renames the file). Optional `expected_revision` (the `revision` the caller read: a file that has another now is `version_conflict`, 409; left out, the last write wins) and `note` (kept with the version). Returns `{ agent, version, history? }`: `agent` as `agents.get` gives it, `version` the version this save recorded or found current (null when no history is kept), `history: "skipped_too_large"` when the save worked but the version was over the cap |
| `agents.delete` | `config:admin` | removes the file of a user or project agent, after the history recorded a tombstone. Returns `{ version }`: the tombstone version that makes the agent restorable, null on a host that keeps no history. If the history is kept and fails, the delete is refused with `version_record_failed` (503) and the file stays |
| `agents.import` | `config:admin` | reads YAML text: `{ valid, errors, preview, exists, saved }`. A file that does not read is `valid: false` with each key that is wrong, not an error. `preview` has the normalised `definition`, its `yaml`, `requires` and `missing` (what this host lacks). It writes only with `save: true`. It never creates an MCP server and never runs anything: an agent only names its servers, and the person connects them in Settings |
| `agents.export` | any caller | `{ yaml, file_name, inlined, omitted }`: the text of the file. With `include_skills` the skills it names by reference that this host has are written inline (`exportAgent`, `@agent-harness/plugin-agents/Export`), within the inline caps; one that does not fit, or is not on this host, stays a reference and is named in `omitted` |

Refusals (`AgentErrorCode`, `packages/core/src/agents/Names.ts`): `agent_invalid` (422; `detail.errors` lists each key), `agent_exists` (409), `agent_read_only` (403: a shipped or bundle agent cannot be saved over or deleted; the app offers "Duplicate to edit"), `agents_not_configured` (501), and `agent_not_found` (404). The history adds `version_conflict` (409), `version_record_failed` (503) and, on restore, `version_kind_unsupported` (422) and `version_not_found` (404).

Export is for sharing, so it holds nothing of this machine. A definition never carries a stdio server, a command, a server address, headers, a secret value or a folder path (the loader refuses them), so none can be in the text. What an inlined skill carries is checked too: its `secret:file:...` and `secret:db:...` references (they only mean something here) become `secret:env:NAME` placeholder names, with NAME taken from the end of the reference; `secret:env:...` stays.

Tests: `tests/agents/Catalogue.test.ts`, `tests/agents/Write.test.ts`, `tests/agents/Export.test.ts`, `tests/agents/History.test.ts`, `tests/host/Agents.test.ts`, `tests/conformance/Cases.ts`.

## Version history

Every user and project agent has a history in the store (`document_versions`, docs/STORAGE.md), beside the file: the file stays the source of truth and the history is append-only. Shipped and bundle agents are read-only and have none (`version: null`; "Duplicate to edit" makes a new agent with a history of its own).

- **The version** is the number of the agent's version in *this host's* history (`1`, `2`, ...), shown by `agents.list` and `agents.get` as `version` (null: shipped, bundle, or never recorded). It is not a portable identity: a wiped database or a clone of the folder starts again at 1, and project agents shared through git have their own numbers on each machine. The portable identity stays the `revision` (the hash of the normalised definition). `AgentDefinition.version` is the file format (always 1) and is a different thing.
- **The key** is `<scope>:<slug>` (`user:reviewer`, `project:reviewer`).
- **What a version holds** (`content`): `{ definition, yaml, origin, instructionsFileText? }`: the normalised definition, its YAML in the normalised spelling, and the text of the `instructionsFile` the definition names (read next to the agent file). The instructions file is in the version but not in the revision, so editing only that file makes a new version with the same `revision`. Text over 4 KiB is kept once by hash in `document_blobs`.
- **When one is written.** Only when the content hash changes: a save with nothing new, a reload of an unchanged file and a restore of the latest write nothing. A version is recorded after `agents.save` and `agents.import` (with `save`) have written the file (`source` `api` or `import`, `author` the caller's id); by the directory plugin when a file is reloaded after an edit made outside the API, a hand edit or a `git pull` (`source: file`, `author` null), only when the file read and the content differs from the latest version (a file that does not read keeps serving its last good version and records nothing); and by a restore (`source: restore`, `restored_from`). A change of slug writes a tombstone under the old key and version 1 under the new key with `renamed_from`, so the new history links to the old.
- **Best effort.** A save never fails because the history could not be written: `version` is null (and `history: "skipped_too_large"` when the content is over the 256 KiB cap) and the miss is logged. The destructive operation is the exception: `agents.delete` records the current content (if not recorded yet) and then a tombstone *before* it removes the file, and a failing store refuses the delete (`version_record_failed`).
- **`expected_revision`.** The app and the CLI pass the `revision` they read; a file that changed since is `version_conflict`. `parent_version` of the new version is the latest known version.
- **Reading and restoring.** `versions.keys`, `versions.list`, `versions.get`, `versions.diff`, `versions.restore` and `versions.purge` with `kind: agent` (docs/PROTOCOL.md), all `config:admin`: a version holds the instructions, so the history is read by the same people who read `prompts.list`. A restore re-applies the old definition through `writeAgent`, so the checks of a save run again (`agent_invalid`, `agent_exists` for a deleted agent whose name is taken now, `agent_read_only`); it writes a **new** version (history is never rewritten), refuses with `version_conflict` when `expected_version` is not the latest or the file on disk is not what the latest version recorded, and refuses a snapshot that holds a `<redacted>` value (`version_kind_unsupported`). A deleted agent is restored from its last content. `versions.purge` removes the content of one version (not the latest) for a secret saved by mistake.
- **Secrets.** A literal secret value in the text is replaced by `<redacted>` before it is stored, and the version is marked `redacted` (view and diff only). `secret:<scheme>:<name>` references are not values and stay as written.
- **No store.** A host with no history (`versions: false`) saves and deletes as before with `version` null, and `versions.*` answers `versions_not_configured` (503).
- **Turns and sessions are unaffected.** A turn and `session_agents.definition_snapshot` carry their own full copy of the definition; pruning the history only affects the number.

Code: `packages/host/src/methods/Agents.ts` (the save, delete, import and the applier), `packages/host/src/methods/Versions.ts` (the `versions` seam over the store and the `versions.*` methods), `packages/plugin-agents/src/Directory.ts` (the file-reload hook). Tests: `tests/host/Versions.test.ts`, `tests/agents/History.test.ts`.

## The Agents tab of the app

Settings, group Capabilities, **Agents** (`features/settings/AgentsTab.tsx`, pure part `features/settings/Agents.ts`; the demo world's own catalogue is `demo/Agents.ts`, which reads and writes the YAML subset of `demo/AgentYaml.ts`). The head is the collection's own: search, list or grid, refresh, **Import** and **New agent**. Each agent shows its name, its description, its model and its origin as a badge (`shipped`, `user`, `project`, `bundle <name>`), and "Missing on this machine" when its `missing` is not empty.

- **Editor** (a dialog). A form for the name, description, instructions, model, skills, MCP servers, tools, tool access and the step and time limits, and the YAML of the same document: switching between them asks `agents.import` (no save) to read the side being left, so the two always say the same, and a file that does not read keeps the person where they are and lists the keys. A field the form does not edit (inline skills, reasoning, approvals, other limits) is kept as it was. A shipped or bundle agent opens read-only with **Duplicate to edit**, which makes a copy under a free name. Save is `agents.save` (with `agent_id` for an edit).
- **Needs on this machine.** A panel in the editor and in Import lists the skills, MCP servers and tools the agent names that the host does not have.
- **Import.** A text box and **Choose a file** (the existing `pickFilesWithInput`; no drag and drop). **Check** is `agents.import` without `save`; **Save to my agents** is the same call with `save`, off when the name is taken.
- **Export.** The YAML in a box, with **Include skills**, **Copy YAML** and **Download** (`<slug>.agent.yaml`).
- **Delete** asks first (`agents.delete`).

Tests: `tests/app/AgentsSettingsUi.tsx`.

## Sharing

Two ways to give an agent to someone else (the plan: [specs/AGENTS_PLAN.md](specs/AGENTS_PLAN.md), section 8).

**A single file.** `agents.export` gives the text of `<slug>.agent.yaml`; with `include_skills` each skill it names by reference that this host has is written inline. A skill can also be exported on its own, `skills.export` (any caller): `format: zip` is `<name>.zip` with `<name>/SKILL.md` as written and the text files it attaches (`data`, base64), `format: inline` is the YAML list item an agent file carries under `skills:` (`text`; refused with `agent_invalid` when the skill does not fit the inline caps). Both go through `exportSkill` and `inlineSkillOf` of `@agent-harness/plugin-agents/Export`, the code `agents.export` uses, so the secret references of this machine become `secret:env:NAME` the same way. The recipient imports the file with `agents.import` (the Agents tab's Import, or choosing the `.agent.yaml` in the Skills tab's Add skills dialog, which sends it there).

**A bundle.** A plugin bundle ([MARKETPLACE.md](MARKETPLACE.md)) ships agents in `agents/*.agent.yaml` (the manifest's `agents` may list folders or files inside the bundle). They are read with `AgentScope.Bundle`: a file with `approvals`, a command, a path or a secret value is not loaded and `bundles/warned` names the file and the key. The rest are registered by the `bundles-directory` plugin as `<bundle>:<slug>` (`origin` `bundle:<name>`, `canEdit` false) for as long as the bundle is installed and on; uninstall, disable or removal takes them out. An agent of a bundle names the bundle's own skills as `<bundle>:<skill>`. The trust review (`needs_trust`, `marketplace.inspect`) lists each agent with its skills, its MCP servers (they arrive off) and the start of its instructions, which is model-facing text a person reads before it is enabled. A zip or folder with only `agents/` and no `SKILL.md` imports as a bundle of agents through the same path as a skills zip.

**What import reports.** A missing skill, server or tool is listed (`missing`), never silently dropped and never installed for the person. For a skill of a bundle (`<bundle>:<skill>`) the Agents tab adds a button to the Skills tab, where the bundle is added (or its zip imported). A skill that is refused later keeps the agent from binding with `agent_unresolved`.

Tests: `tests/marketplace/BundleAgents.test.ts` (load, refusals by key, the trust review), `tests/marketplace/Plugin.test.ts` (install, disable and uninstall move the agents), `tests/marketplace/Zip.test.ts` (a zip of only agents), `tests/agents/Export.test.ts` and `tests/host/Agents.test.ts` (skill export, the round trip and the missing report).

## Binding a session to an agent

The default `agha` agent starts with the `agha` index skill, bash, and the catalog controls. It can load additional skills and tools within the session's tool and approval policy. The `agha-orchestrator` skill explains when to use available delegates or a Council. Existing agent bindings keep their saved definitions.

Catalog edits apply to new bindings. Existing sessions retain their saved instruction snapshot after a restart. To use an updated definition in an existing idle session, call `sessions.agent.bind` again with the same agent id after the updated catalog loads. The prior binding remains in history, and the next turn uses the new revision. Project and user definitions still override shipped definitions.

The **Lead Agent** assigns work to subagents. For nested assignments, the agent that issued each assignment is the lead for that assignment. The session role `AgentRole.Lead` retains the stored and API value `primary`. `AgentRole.Primary` remains a compatibility alias.

A session does not hold an agent id. The **binding** is a row of the table `session_agents` (`SessionAgent`, `packages/sessions/src/records/SessionAgent.ts`): `session_id`, `agent_id` (the catalog id), `agent_revision` (the hash that was bound), `role` (`AgentRole`: `primary`, or `subagent` for the child session of a catalog assignment, below), `definition_snapshot` (the normalised definition, its instructions as text, and the skills by name with the hash they had), `bound_at`, `bound_by`, `ended_at`. A session has **at most one active primary row** (`ended_at` null): a partial unique index of the table holds it on libSQL, SQLite and PostgreSQL (docs/STORAGE.md). A session with no binding runs as the host's one agent, exactly as before.

| Method | Does |
|---|---|
| `sessions.agent.get` | the active lead agent binding, else the active subagent binding (a sub-agent's session), or `null` |
| `sessions.agent.bind` (`agent`) | ends the active row and inserts the new one, in one unit of work; takes effect from the **next turn** |
| `sessions.agent.unbind` | ends the active row; the session runs as the host's agent again |
| `sessions.agent.history` | every row, newest first; a replaced binding stays |
| `sessions.create` (`agent`) | binds the new session at once; a refusal means no session is made |

Host: `getSessionAgent`, `bindSessionAgent`, `unbindSessionAgent`, `listSessionAgentHistory` (`packages/host/src/methods/SessionAgents.ts`); services in `packages/sessions/src/services/SessionAgentBinding.ts`. Bind is refused with:

| Code | When |
|---|---|
| `turn_in_flight` (409) | a turn of the session is running or waiting (the existing in-flight rule) |
| `session_state` (409) | the session is closed |
| `agent_not_found` (404) | the catalog has no agent of that id, or there is no catalog |
| `agent_unresolved` (422) | the agent names a skill not in the `skills` registry, an MCP server that is not connected, or a tool that is not registered; `detail` lists them as `skills`, `mcp` and `tools` |
| `session_settings_forbidden` (403) | the agent would be wider than the session's type (tools, auto-approve level, a limit): an agent only narrows, an operator included |

**The catalog** is a port, `IAgentCatalog { get(id): { definition, revision, missing() } | null }` (`packages/sessions/src/AgentCatalog.ts`), on `SessionEnv.agentCatalog`. The host's (`hostAgentCatalog`, `packages/host/src/BoundAgent.ts`) reads the kernel's `agents` registry (an entry has `definition` and `revision`) and checks what the definition names against the `skills` and `tools` registries and the connected servers of the `mcp` service; with no entry it returns null.

**A turn.** `boundAgentSource` (`packages/host/src/Host.ts`, what the host uses for its `agent` option) is `registryAgentSource` with an overlay of the session's active binding; with none the overlay is null and nothing changes. The overlay lays over the host's agent, not instead of it:

- **instructions**: the system prompt, the host agent's own instructions, the agent's, then the session's `instructions.text` (only for a bound session);
- **skills**: a `skills` list selects registry skills by name (`skillNames` of `registrySkills`, `packages/plugin-agent/src/Host.ts`); an inline skill is added; with no `skills` key every skill stays. A name the registry no longer has refuses the turn (`agent_unresolved`), so a skill folder that was refused cannot silently drop a skill;
- **MCP servers**: a `mcp` list keeps the tools (`<server>___<tool>`) of those servers and drops the tools of the others, computed at each turn;
- **the turn** records `agentRevision` and the snapshot as `turn.snapshot.definition`, and `agent_revision` next to `type_settings_version`;
- **the settings ladder** gets a layer between the type's and the session's (docs/CONFIGURATION.md): `model`, `reasoning`, `limits` (`agent.budget`), `approvals.autoApprove` and `tools.enabled`. A key wider than the type is left out at each turn (`narrowedAgentLayer`, `agentLayerWidenings` in `SettingsGuard.ts`). `tools.access` is checked at bind only and is not applied by the loop yet. `sessions.settings.get` shows the layer as source `agent`.

## Assignments, and `agentRef` as a legacy label

An **Agent** is the configured definition. A **Subagent** is the child actor and its session (`SubagentSession`). An **AgentAssignment** is the work given to it; an **AgentRun** is one execution. The session runner is `SessionAssignmentRunner`, coordinated by `AssignmentLifecycle`. Results use `AssignmentResult` and `AssignmentResultStatus`. The `agent_*` tool names remain the same.

Compatibility entrypoints and saved data may still use the old delegate spelling. Existing agent YAML allow-lists (`delegates`), plugin IDs (`delegate-talk`, `tools-delegates`), and public module paths shown below remain compatibility names. Renaming work does not rewrite saved instruction snapshots, turn metadata or idempotency keys.

**Runtime compatibility.** `@agent-harness/agent` exports `AgentAssignment`, `AgentRun` and `IAgentAssignmentRunner`. Use `assignmentRunner` on the agent and `assignments` on tool/step execution; the legacy runner names remain aliases. Runtime metadata dual-writes `assignment` / `assigned_by_call` and `delegate` / `delegated_by_call` for the same work. Readers accept either pair, prefer canonical values when both exist, and count the assignment once; these aliases never request a second run.

**Offering the catalog.** A chat with a bound agent is offered `agent_list` (the agents it can start, each with its `description`) and `agent_start` (`{ agents: [{ agent, task, name?, harness?, model?, reasoning?, issue?, task_folder? }] }`, 1 to 10 entries, started together). A project chat is offered them too, and the host option `catalogAssignments: true` turns the offer on for a chat that is not bound. The agents are every agent in the catalog that this host can run, the lead itself included; a `delegates` list on the lead narrows them to those named. A session that is itself a delegate is offered neither tool, so sub-agents never start sub-agents. When one call starts several agents, each child's `parentCallId` is the call id with `#<entry>`. The host option `assignmentToolPerAgent: true` offers one `agent_<id>` tool for each agent in place of the two (the self-edit source worker uses it).

**Harness and model.** A catalog assignment inherits the lead’s harness unless the entry specifies `harness`. To switch harnesses, supply a model from the target harness. Use `agent-harness` for catalogue addresses such as `deepseek:deepseek-flash`. Native harnesses (`codex`, `claude_code`, `grok`, `antigravity`) accept the model ids listed by `harnesses.models` for that harness. A Codex lead that supplies a DeepSeek catalogue address without switching harnesses receives an input error. Changing harnesses clears inherited reasoning.

### Per-subagent reasoning overrides

An optional `name` sets the child’s display label. Use a single nonblank line of up to 80 characters. The agent ID still determines permissions and routing. A child keeps its name when parent labels change, and its own children do not inherit that name.

The public delegation tools expose optional per-child `harness`, `model` and `reasoning`, forwarded through `IAgentAssignmentRunner.run` and validated before child creation.

Each `agent_start` entry accepts its own optional `reasoning`: `{ agents: [{ agent, task, name?, harness?, model?, reasoning?, issue?, task_folder? }] }`. Each individual `agent_<id>` tool accepts the same optional field. It belongs to the entry, never to the batch envelope, and affects only that child. For example:

```json
{
  "agents": [
    {
      "agent": "explorer",
      "name": "API explorer",
      "task": "Find the relevant code",
      "reasoning": "low"
    },
    {
      "agent": "builder",
      "task": "Implement the agreed change",
      "harness": "agent-harness",
      "model": "deepseek:deepseek-flash",
      "reasoning": "medium"
    }
  ]
}
```

**Validation.** For native harnesses, choose an effort advertised by the selected model. A model without advertised levels accepts no explicit reasoning. For `agent-harness`, an explicit value must be a string from the shared `LOCAL_REASONING_CHOICES`: `off`, `low`, `medium`, `high` or `xhigh`. Omit the field for inheritance/defaults; `null`, an empty string, a number, a boolean and an unknown or differently cased string are invalid. Validate explicit input before starting that child, including when input bypasses JSON-schema validation. Report a field-specific `invalid_input` tool failure; never silently discard the value or retry at another effort. Model-address validation still applies first so capability checks use the selected offering.

For catalogue models a recognised effort is adapted to the selected model by the shared reasoning adapter before unsupported-effort validation. Preserve a natively supported value; otherwise choose the next supported enabled effort at or above its rank, saturating at the highest supported level. Refuse `off` when reasoning is mandatory, and refuse enabled reasoning when the model cannot support it. Unknown capabilities must not be treated as permission to guess. See [composer reasoning adaptation](MODELS.md#composer-reasoning-adaptation).

**Selection.** Resolve the child model first using the existing model precedence. Then select reasoning independently for each child:

| Input and resolved child model | Reasoning selection |
|---|---|
| Explicit valid `reasoning`, with or without `model` | Use that choice, adapted and validated for the child model |
| No `reasoning`; child uses the lead turn's model, including an explicit identical address | Inherit the lead turn's effective reasoning |
| No `reasoning`; explicit `model` switches to another offering | Use the selected child's normal settings/model defaults; do not copy the lead's effort |
| No `reasoning`; no lead model or reasoning is available | Use the normal child settings ladder |

For `deepseek:deepseek-flash`, an explicit `medium` resolves to native `high`: its enabled native levels are low/high/max. This is capability adaptation, not a change to the catalogue or a new default. Omitting reasoning on a model switch does not imply Medium or High; the effective child defaults decide (the shipped direct DeepSeek provider currently defaults to Off).

**Durability.** An explicit child harness, model or reasoning pins the pair in persisted child labels, including explicit `off` and cleared reasoning for target defaults. Parent label updates preserve pinned pairs; unpinned descendants follow their immediate parent. Follow-up turns read those labels, while explicit turn settings can override them without changing completed snapshots. The runner reads parent labels before the turn snapshot. A harness override clears inherited model and reasoning.

Each batch entry validates independently, so a failed entry does not block valid siblings. Bare in-memory delegates receive the override in request settings without changing agent defaults. [Execution details](JOBS_AND_SUBAGENT_SESSIONS.md#execution-details) distinguish launch provenance from resolved settings and result context. Provider-adapted request evidence and second-copy candidate verification remain follow-up work; recorded settings do not prove provider-observed execution.

**A catalog assignment.** An `AgentAssignment` (`@agent-harness/agent`) may name a catalog agent: `agentId`. When a session host runs it, the child session is made with a `subagent`-role row of `session_agents` (revision and snapshot as for a primary binding, `bound_by` the caller) and runs as that agent: `SessionAssignmentRunner` hands the child the host's own agent source, so the same overlay applies (the agent's instructions, skills, servers, and the agent layer of the settings ladder, which reads the active primary row, else the subagent row). The child's `agentRef` is the catalog id. A subagent with no `agentId` is as before: its own agent, no row, `agentRef` its name. An agent that is not in the catalog (`agent_not_found`) or that names what this host lacks (`agent_unresolved`) makes the subagent call fail before any child session is made; the lead's model reads the refusal as a tool error and goes on.

**Background, the optional cap, and the default.** Every catalog assignment call returns at once with the job handle and the child session id; the chat is never blocked. The result arrives by the engine's job delivery (docs/JOBS_AND_SUBAGENT_SESSIONS.md): steered into the running turn, or a continuation or a queued turn. Stopping the lead does not stop the job, and a subagent's ask stays pending at the root session. The number of subagents running for one chat is capped by the session limit `limits.maxRunningSubagents` (unset: the host uses 3, a process default that only a stress-test plugin raises with `setDefaultRunningSubagents`. When a person or a type sets a number, a session cannot raise it above its type's). A call over the cap is not refused: its child session is made at once and its turn waits `pending` until a place frees (first in, first out; stopping the lead ends the wait, `packages/agent/src/Slots.ts`). Only when `MAX_PENDING_DELEGATES` (20) already wait is a call refused as a tool failure with the code `delegate_cap_reached`, and its reason tells the lead to queue the issue instead of starting it. A second cap counts the live sub-agents of the whole task tree (the root session and all below it): at `maxLiveSubagentsPerTree` (16) a call is refused at once with the code `delegate_tree_full`, nothing waits, no child session is made, and the lead reads that no more can start until one finishes (`packages/agent/src/LaunchLimits.ts`). The host log (`job_start` / `job_end`, `what: delegate_slot`) records the wait and the running and waiting counts. `sessions.create` with no `agent` binds the shipped `agha` as primary for ordinary chats through `session_agents`, in a project or not (a catalogue with no available default leaves the session unbound); the chat is offered `agent_list` and `agent_start`. An assignment in a project chat may name an issue (an unknown or closed one is refused; the `issue` and `task_folder` arguments come from the `issue-gate` plugin); a chat with no project delegates freely.

**Queue admission diagnostics.** Every `AiSlots.acquire` settles with one info-level host-log record, `what: ai_slot`: `job_start` with `state: held` for a grant, or `job_end` with `state: canceled` for an abort before grant. `queued` distinguishes actual queue entry from immediate admission or an already-aborted signal. `waitedMs` uses monotonic elapsed time for queued requests, including canceled ones; immediate outcomes use zero. A granted slot returns the same duration in `AiSlot.waitedMs`. The record snapshots `limit`, `limitSource`, `running` and `waiting` after the grant or queue removal and before a cancellation pumps the next waiter. A changed default does not rewrite a pending request's limit. Late aborts after grant and repeated releases produce no extra admission record. FIFO and each waiter's own limit still govern admission.

Baseline consumers should read these records separately from the legacy `delegate_slot`, `model_stream_slot` and `launch_slot` summaries: those are caller-level logs, and the subagent summary currently reports a canceled acquisition as a zero-duration start. Filter `what: ai_slot` and split `held` from `canceled` before computing wait distributions; `queued: true` selects contention samples. The common host-log `pid` identifies the process. There is no per-acquisition correlation id or in-progress wait age, and logging depends on the existing host-log level and retention settings.

| Admission / consumption point | Pool | Limit source in diagnostic |
|---|---|---|
| Native stream and nonstream model calls: `packages/agent/src/engine/ModelCall.ts`, `makeCall`, before calling the generator | `model_streams` | `max_model_streams`: the value supplied by `maxModelStreams()`; does not distinguish an override from the built-in default |
| Subagent turn: `packages/sessions/src/services/SessionSubAgents.ts`, after child-turn commit and before execution | `delegates:<parentSessionId>` | `acquire_argument`: resolved `input.delegate.maxRunning`; session/type/default provenance is unavailable at the semaphore |
| Launch admission: `packages/agent/src/Slots.ts`, `acquireStart` | `starts` | `acquire_argument`: value supplied by `maxConcurrentStarts()` |

Native model completion already consumes the granted duration as `slotWaitMs` in `engine/ModelCall.ts`; queue cancellation returns before that completion path. Later runtime baseline integration can consume the host-log outcomes without a wire-schema change. Session-level limit provenance, cancellation/execution handling, and durable background-process ownership across desktop swaps remain integration work; these semaphores and their queues are process-local. Focused coverage: `tests/agent/Slots.test.ts`.

**`agentRef` is legacy.** The column `sessions.agent_ref` stays (it is required, and a column cannot be dropped without a migration), and a session made without a binding keeps it as its label. Its three readers read the binding instead, with `agentRef` as the fallback for a session with no active primary binding. The **effective ref** of a session is the `agent_id` of its active primary row, else `agentRef` (`effectiveAgentRef`, `packages/sessions/src/EffectiveAgent.ts`; in SQL, `effectiveAgent()` of `packages/storage/src/orm/mikro/repositories/Support.ts`, a correlated sub-select over `session_agents`):

| Reader | Reads |
|---|---|
| the sessions list filter by agent (`sessions.list`, `agent_ref`) | the effective ref |
| the usage and cost group `group_by: "agent"`, and its `agent_ref` filter | the effective ref |
| the memory scope `agent_refs` (search, the `memory` (op `search`) tool) and the sharing boundary | the `agentRef` a fact **carries**: a new fact copies the session's effective ref when it is written |

Binding still does not write `agentRef`. **Facts already stored keep the `agentRef` they were written with**: nothing is rewritten, so the facts a session wrote before it was bound are still found under its old ref, and the ones it writes after under the agent's id.

Tests: `tests/sessions/SessionAgents.test.ts` (the service and the ladder), `tests/host/SessionAgents.test.ts` (a bound session on the fake provider, the server filter), `tests/bdd/features/fake/storage_session_agents.feature` (the index on three databases).

## The session side of the app

(`apps/agent-harness-app`; `docs/APP.md` has the files.) Three places show the binding; none of them edits an agent (the Agents tab of Settings does).

- **No agent chip.** The composer and the new-session landing have only the model selector: new ordinary chats start as the shipped `agha` when its catalog requirements are available. An agent can still be bound by the API (`sessions.agent.bind`, or `agent` on `sessions.create`).
- **The session settings** (the Details side of the dialog) has an Agent section: the bound agent with its revision, and its history from `sessions.agent.history` (newest first: the current row and the replaced ones, with when and by whom). A setting the agent's layer supplies shows "From the bound agent" as its source; the explain view and the effective-settings sources name the layer "the bound agent".
- **Commands.** `/delegates` opens the sub-agents menu (client action `open_delegates`; it was `/agents`, which no longer exists; the menu still reads "Sub-agents").
- **The demo backend** (`demo/Agents.ts`, `demo/SessionAgents.ts`) answers the same methods, so the app's tests run on it.
