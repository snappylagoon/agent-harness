# Agents: shareable definitions of instructions, skills, tools and MCP servers, bound to sessions

Status: proposed (7 Dec 2026), nothing built. Decisions marked **decided** come from the user; the rest are recommendations with a default, listed in section 12.

The user asked for: an **Agent** is a definition that carries Instructions, Skills, Tools (and MCP servers, a model); it is created in the UI **or** as a YAML file that is easy to load and share, and sharing an agent means sharing what it needs (skills, MCP servers, tools). A session has an id and does not hold the agent id: an **associative entity** links sessions and agents. Product term: **Agent** (never "bot").

Facts below come from the code on the `feature/workspace-folders` branch, read on 7 Dec 2026, and from the research in section 2. Where a fact was not checked, it says **to verify**.

## 1. Words

| Word | Means | Not |
|---|---|---|
| **Agent** | A named definition: instructions, skills, tools, MCP servers, model, limits. A file or a UI record. | a running thing |
| **Session** | One conversation (`packages/sessions`), as today. | |
| **Binding** | The association row: this session runs as this agent (revision), since when. | |
| **Delegate** | A child session a session starts (today's "sub-agent"). It may run as an agent (role `delegate`). | |
| `AiAgent`, `AgentSpec` | The engine's loop object and its per-turn spec (`Spec.ts`). Unchanged. | the user-facing Agent |

In code the user-facing thing is `AgentDefinition` (camelCase fields, snake_case columns, per `AGENTS.md`), so it does not collide with `AiAgent` or `AgentSpec`. Visible text says "Agent".

## 2. What the products do (summary of the research)

Eleven products were read (Claude Code, Claude Managed Agents, Codex, the OpenAI Agents SDK, Grok Build, Grok Automations, Orca bots and automations, Copilot, Gemini CLI, opencode, Kiro, Roo, Goose, Letta, and the AGENTS.md and Agent Skills standards). What converges:

- A definition is a **small core**: identity, a `description` (the routing text), instructions, an optional model, a tool allowlist, and **references** to skills and MCP servers. Everything else is optional and inherits.
- The majority store it as **a Markdown or YAML file** at user and project scope, with the instructions as the file body or a field.
- A definition is **separate from the run**: the session records which agent and which version it started from (Managed Agents pin a version; Copilot uses a git SHA).
- A shared definition **cannot widen** the host's sandbox, approvals or MCP servers (Codex forbids it in the file; Claude ignores `hooks`, `mcpServers` and `permissionMode` in plugin agents).
- Skills, rules and MCP servers are **separate artefacts that an agent refers to**, never embedded by default.
- Memory, delegation limits and triggers vary widely: out of the first slice.

## 3. What exists in Agent Harness

| Piece | Today | Source |
|---|---|---|
| The per-turn definition | `AgentSpec`: identity, revision, model, instructions, settings, tools, skills (inline content), memory, harness | `packages/sessions/src/Spec.ts` |
| Source of the agent for a turn | `IAgentSource.agentFor(session, config, {runtime, commit})`. `registryAgentSource` **ignores** `session.agentRef` and builds the one host agent from the host options. | `Agents.ts`, `host/src/Host.ts:676-707` |
| `agentRef` | An opaque required string on the session (`Session.ts:103`, column `agent_ref`), used by the list filter, memory scope (`agentRefs`), cost grouping (`group_by: "agent"`) and `SessionAgents` (type to ref map, default `"agent"`) | see section 9 |
| Turn snapshot | `turn.agentRevision` and `turn.snapshot.definition` are written before the loop starts | `TurnExecute.ts:250,279-288` |
| Settings ladder | code default and agent, then session type, then session settings, then request; limits only narrow | `SettingsLadder.ts`, `docs/CONFIGURATION.md` |
| Skills | One global `skills` registry from folders (`SKILL.md`); `AgentSpec.skills` carries content inline; **no by-name selection per session**; no per-skill toggle; no export | `plugin-skills`, `Spec.ts:190` |
| MCP | Plugin `mcp-servers` (host-wide, http and stdio, tools `<id>___<tool>`, origin `config`, `user` or `bundle:<name>`) and the spec-level `tools.mcp[]` (http only, **unwired**: `IMcpEndpoints` has no implementation) | `plugin-mcp`, `Spec.ts:117` |
| Tools | `tools` registry; `agent.tools.enabled` narrows; a widening needs an operator | `plugin-agent/src/Tools.ts`, `SettingsGuard.ts` |
| Folders | One global list, not per agent | `workspaceFolderStore` |
| Bundles | Manifest `agents` key is parsed and **ignored with a warning** (`Bundle.ts:51,167`); install needs trust; zip, git, folder import with a trust dialog | `plugin-marketplace` |
| Directory loaders | commands, skills, prompts share `LastGoodSet`: a bad file is refused, the last good stays; `*/refused` events; `watch: true` for hot reload | `docs/PLUGINS.md`, `docs/RELOAD.md` |
| Schema changes | No migration framework: `schema.update` in safe mode adds **tables**, never **columns** | `docs/STORAGE.md:109-123` |

The last row decides one thing: the binding must be **a new table**, which is what the user asked for anyway.

## 4. The definition file

**Decided:** YAML, one file per agent, `<slug>.agent.yaml`. The UI edits the same document, so a UI-made agent is already a shareable file.

```yaml
# code-reviewer.agent.yaml
version: 1
agent: code-reviewer                 # slug: lowercase words and hyphens, unique in its scope
description: Reviews a diff for bugs; reports, never edits   # the routing text, shown in pickers
instructions: |                      # or  instructionsFile: ./code-reviewer.md  (relative, inside the bundle)
  You review code. Report each problem with file and line. Never edit a file.
model: bedrock-eu:eu.anthropic.claude-sonnet-5-5             # optional; left out: the session's own / the default
reasoning: high                      # optional
skills:                              # optional; each entry is one of
  - review-checklist                 #   a name, resolved on this machine (pinned by hash at bind time)
  - { name: bundle:style-guide }     #   a bundle skill (needs that bundle installed)
  - name: house-rules                #   inline: the skill travels in the file
    description: Our house rules
    body: |
      ...
mcp: [github, docs]                  # optional; names of MCP servers connected on this host
tools:
  enabled: [read_file, grep, github___get_pull_request]   # narrowing only; left out: all the session has
limits: { maxSteps: 12 }             # optional; narrowing only
approvals: { autoApprove: read }     # optional; narrowing only
```

Rules:

1. Required: `agent`, `description`, `instructions` (or `instructionsFile`). Everything else is optional and inherits; an unknown key is an error that names the path (`z.strictObject`, as `PluginsConfigSchema`).
2. **References, not copies**, by default. A skill may be **inlined** (name, description, body, text files within the existing caps: 200 files, 256 KiB each, 2 MiB), which is what makes a single file portable.
3. **No stdio MCP servers, no commands, no secret values, no folder paths, no `full` access** in a file. An MCP entry is a **name** of a server the host already has (section 7). Inline http servers (`url`, secret references) wait until `IMcpEndpoints` exists.
4. **Narrow only.** `tools`, `limits` and `approvals` can lower what the session type and the host allow, never raise it, through the existing guard (`SettingsGuard.ts`). Third-party agents (a bundle) never get `approvals` at all.
5. `requires` is **computed** (the skills, servers and tools the file names), never written by hand. It is shown on import and checked at bind.
6. The schema lives in `packages/core` (pure zod and the compile function, no I/O), with a `version` field so a later format can still read this one.

Later, an importer reads the other formats that are already in use (`.claude/agents/*.md`, `*.agent.md` of Copilot, Codex `.toml`) into this one. Not in the first slice.

## 5. Where agents live and how they coexist

Three scopes, one `agents` registry (a new `Registry<AgentDefinition>` added by augmenting `Context`, like `skills`):

| Scope | Where | Editable in the UI |
|---|---|---|
| shipped | read-only resources next to the app (a few examples) | no; "Duplicate to edit" |
| user | `agents/` in the app data folder, next to `skills/` and `commands/` | yes (the UI writes the YAML there) |
| project | `<project>/.agent-harness/agents/` | yes, when the folder is writable |
| bundle | `agents/*.agent.yaml` of an installed marketplace bundle, id `bundle:agent` | no; "Duplicate to edit" |

- **Id:** the slug for user, project and shipped; `<bundle>:<slug>` for a bundle (the skills' rule). A name taken in a higher scope **shadows** the lower (project over user over shipped; a bundle never shadows, it is namespaced), and the loser is announced in `agents/warned`, as `shadowSkills` does. Same-name resolution is **replace**, not merge (Roo and Copilot do the same).
- **Loader:** an `agents-directory` plugin on `LastGoodSet`: a refused file keeps its last good version and announces `agents/refused`; `watch: true` on the desktop engine, as `commands-directory` does.
- **Origin** is a field of the registry entry (`user`, `project`, `shipped`, `bundle:<name>`); the UI follows MCP's `canRemove` rule (only `user` and `project` can be edited or removed).
- **Revision:** the sha256 of the normalised definition (12 characters shown, as `skillHash`); it changes only when the content does.
- No database table for the catalog in the first slice: files are the source of truth, and the binding keeps a snapshot, so a deleted file still explains old sessions.

## 6. The association: sessions <> agents

**Decided:** an associative entity, not a column on the session. A new table `session_agents` (a new table, so `schema.update` creates it without a migration):

| Column (field) | Meaning |
|---|---|
| `id` | row id |
| `tenant` | as every table |
| `session_id` (`sessionId`) | the session; indexed, not a foreign key (the repo's lineage columns are not either) |
| `agent_id` (`agentId`) | the catalog id (`code-reviewer`, `bundle:agent`) |
| `agent_revision` (`agentRevision`) | the content hash that was bound |
| `role` | `primary` or `delegate` (wire values from one shared constant) |
| `definition_snapshot` (`definitionSnapshot`) | the resolved definition at bind time (JSON): skills with hashes, servers, tools, model; so the turn runs and is explained after the file changes or is deleted |
| `bound_at`, `bound_by` | who and when (the caller, as `createdBy` elsewhere) |
| `ended_at` (`endedAt`) | set when the binding is replaced or removed; rows are kept (history) |

Invariants, enforced in the service (a partial unique index is not portable across libSQL, SQLite and PostgreSQL through the ORM, **to verify**): a session has **at most one active `primary`** (`ended_at` null) at a time.

Semantics:

- **A session with no binding runs as it does today** (the host's one agent). This is the default and the migration: no existing session changes.
- **Binding** = end the active row (if any) and insert a new one, in one unit of work. **Switching mid-conversation is allowed** (open decision 1), takes effect from the **next turn**, and the turn snapshot already records which revision ran. A turn in flight is not changed; binding while a turn is `running` or `suspended` is refused with the existing in-flight rule.
- **Binding happens at create** (`sessions.create` takes an optional `agent`) or later (`sessions.agent.bind`). A new session with no agent picks the **default agent** if one is configured (a setting), else none.
- **Delegates:** when a delegate session is started from a catalog agent, a `delegate` row is written for the **child** session (role `delegate`). Today `DelegateAgentSource` ignores the catalog and `agentRef` is only the delegate's name (`SessionSubAgents.ts:61,111`), so this is the last phase and optional.
- **`agentRef` stays** as it is (required, opaque) in the first slice. It is a legacy label used by the list filter, memory `agentRefs` and "By agent" cost grouping. A later phase moves those three readers to join `session_agents` and deprecates the column; until then binding does **not** write it, and the cost label stays as it is. (A new column cannot be added to `sessions` without a migration anyway.)

## 7. How a binding runs a turn

`registryAgentSource` builds one `HostAgent` from the host options and ignores `agentRef`. The plan adds a **`BoundAgentSource`** in front of it:

1. Read the session's active `primary` binding. None: delegate to `registryAgentSource` (today's behaviour).
2. Take the **snapshot** (or, at bind, resolve the file now): instructions, skill selection, server selection, `tools.enabled`, model, limits.
3. Build the host agent as today, then apply the definition as **a layer over it**, not as a whole new `AgentSpec`:
   - **instructions:** the system prompt first (`config/system_prompt.md`), then the agent's instructions, then the session's own (what `docs/SYSTEM_PROMPT.md` already says for the host `agent` option);
   - **skills:** by-name entries select from the `skills` registry (the registry stays global; the session sees only the selection); inline entries register as session-scoped skills (the way `workspaceSkill` is appended at `Host.ts:692`);
   - **MCP servers:** the selection filters the plugin-registry servers, so the tools keep the `<id>___<tool>` names a person sees; a named server that is not connected is a bind error, not a silent loss;
   - **tools:** `tools.enabled` narrows (the existing guard);
   - **model, reasoning, limits, approvals:** into the settings ladder as a **new layer between the session type and the session settings**: code default < type < **agent** < session < request. Limits can only narrow the type's. The type still alone decides the graph and harness (`Runtime.ts:135` refuses a definition that sets them).
4. The turn writes `agentRevision` and the snapshot as today (`TurnExecute.ts:250,279`).

Why a layer over the registry path and not a full `AgentSpec`: the spec path mounts http-only MCP servers with raw tool names through an unwired `IMcpEndpoints`, so the same server would have two tool-name forms and the file could not name the servers a person already connected. **To verify** in the first spike (phase 0): that `registryAgentSource` can take a per-session instruction, skill selection and server filter without forking the host agent.

## 8. Sharing: skills, MCP servers and tools come with the agent

| Thing | In the file | On export | On import |
|---|---|---|---|
| Skill by name | the name (a bundle skill: `bundle:name`) | the name and the hash; **"Include skills"** inlines them | a missing name is listed; offer to install the bundle or continue without |
| Inline skill | name, description, body, files | as is | registered at bind; fields that do not travel (`paths`, `context: fork`, `allowed-tools`, `user-invocable`) are dropped and listed |
| MCP server | the name | the name only; the url and a **placeholder** secret name appear in the "requires" note, never a value, a path or a command | a missing server is listed; the user connects it in Settings; the file never creates one |
| Tools | names in `tools.enabled` | as is | a missing tool is listed (today a missing name is silently inert) |
| Model | an address | as is | a model that is not offered is a warning; the agent falls back to the default |
| Folders | not in v1 | | an agent never carries a path |

Two ways to share:

1. **A single file** (`.agent.yaml`), with skills inlined when the author chooses "Include skills". The recipient imports it by file input or paste (the app has `dragDropEnabled: false`, so a file input and a text box, no drag and drop).
2. **A bundle**: the marketplace manifest's `agents` key is read (today ignored): `agents/*.agent.yaml` next to the bundle's `skills/` and MCP declarations. `IBundleContents` gains an agent count; the trust dialog lists the agents with their skills and servers. A bundle agent references **its own** skills as `bundle:skill`. Bundle MCP servers still arrive **off** and a person connects them.

**A missing reference fails loudly at bind** with `agent_unresolved` and the list of what is missing (a new `AiErrorCode`; wire strings have one home). It is the same check the import shows as "requires". A skill folder that is refused later (`skills/refused`) therefore cannot silently remove a skill from a bound agent: the next turn refuses with the same error.

A new small piece is needed for skills: **export** (a folder to a zip, and a skill to inline form). There is none today.

## 9. Surfaces

**Protocol and host** (pattern of `MemoryLabels`: record, port, service, entity, repository, unit of work, host method, protocol method, API binding, generated OpenAPI, client SDK, tests, docs):

| Method | Does |
|---|---|
| `agents.list`, `agents.get` | the catalog (all scopes, with origin, revision, `canEdit`, and what each needs and what is missing here) |
| `agents.save` | create or update a user or project agent: writes the YAML file (UI path) |
| `agents.delete` | removes a user or project file |
| `agents.import`, `agents.export` | YAML text in and out; export takes `includeSkills` |
| `sessions.agent.get`, `sessions.agent.bind`, `sessions.agent.unbind`, `sessions.agent.history` | the binding of a session and its past rows |
| `sessions.create` | gains an optional `agent` |

Access: reading is for everyone who can see the session; writing agents that carry `approvals` or widen nothing is a normal scope; installing a bundle keeps its trust rule.

**The desktop app** (files named in the research): an **Agents** tab in Settings under "Capabilities" (list or grid, search, origin badges, an editor for the YAML with a form view, **Import**, **Export**, "Duplicate to edit"), an **agent picker** in the composer and on the new-session landing (a chip beside the model selector, a composer modal in the `COMPOSER_MODALS` registry), the session settings showing the bound agent and its history. The slash command `/agents` today opens the **delegates** menu: it is renamed `/delegates` in the same change, and `/agent` picks an agent. The demo backend (`demo/Admin.ts`) gets agents too, since the app's tests run on it.

**Docs:** a new `docs/AGENTS.md` (what an agent is, the file, the scopes, binding, sharing), indexed in `docs/README.md`; `docs/APP.md`, `docs/API_SERVER.md`, `docs/MARKETPLACE.md` (the `agents` key), `docs/CONFIGURATION.md` (the new ladder layer), `CHANGELOG.md`; this spec's status when built.

## 10. Security

- An agent can only **narrow**: tools, limits, approvals. Nothing in a file can raise access, so a shared file cannot do more than its reader's own session type allows.
- A file never carries a command, a secret value, a path, or `full` folder access; the loader refuses a file that has one (`agents/refused` names the key).
- Secrets stay references (`secret:env|file|db`); export turns machine-specific references (`file`, `db:user/...`) into placeholder names.
- A bundle's agents sit behind the existing trust step, which lists the agents, their skills and their servers; the host `policy` allow and block patterns apply.
- Text from an imported file is model-facing: the instructions of a third-party agent are shown in the trust dialog before they are enabled, and rendered as text (never markup).
- Binding is audited (`bound_by`, `bound_at`); an agent file change never edits a stored snapshot.

## 11. Phases

Each phase leaves `bun test`, `bun run test:guards` and `bun run docs:check` green and is run with logs, as `AGENTS.md` asks.

| # | Phase | Contents | Exit |
|---|---|---|---|
| 0 | Spike | Check section 7's open point (a per-session instruction, skill selection and server filter over `registryAgentSource`); check a partial unique index on the three backends; check `by-name` skill resolution at session build | a note in this spec: what held, what changed |
| 1 | Definition | The zod schema, `version`, normalisation, the revision hash, the compile to a layer; table-driven tests of valid and invalid files (every refused key); the constants (`AgentScope`, `AgentRole`, `agent_unresolved`) in their shared homes | pure package, no I/O |
| 2 | Catalog | The `agents` registry, `agents-directory` plugin (user, project, shipped), `LastGoodSet`, shadowing, `agents/refused` and `agents/warned`; `agents.list`, `agents.get`; the demo | a file dropped in the folder appears; a broken one is refused, the last good stays |
| 3 | Binding | `session_agents` (record, port, entity, repository, unit of work, all three backends), `BoundAgentSource`, the ladder layer, `sessions.agent.*`, `sessions.create` with `agent`, the `agent_unresolved` check at bind and at turn | a bound session answers with the agent's instructions, skills, servers and tools; no binding runs as today; BDD on libSQL, SQLite and PostgreSQL |
| 4 | UI | Agents tab, picker, landing, session settings, `/delegates` rename and `/agent`, `agents.save`, `agents.delete`; update and add UI tests | create in the UI, see the YAML, bind a session, switch |
| 5 | Sharing | `agents.import` and `agents.export` (with `includeSkills`), the skill export, the bundle `agents` key, the trust dialog, the requires and missing report | export on one machine, import on another with a missing server: a clear list, not a silent loss |
| 6 | Delegates and readers | `delegate` rows from catalog delegates; move the list filter, memory `agentRefs` and cost grouping to the binding; deprecate reading `agentRef` | |
| later | | Importers for Claude, Copilot and Codex formats; inline http MCP once `IMcpEndpoints` exists; per-agent folders by role; triggers and run history; per-agent memory | |

Tests follow `AGENTS.md`: one behaviour each, cases of a rule in a table, steps reused, no repeated assertions; guards for stray wire strings and a repeated step text; `ratchet-exceptions.json` only shrinks.

## 12. Open decisions

| # | Question | Default |
|---|---|---|
| 1 | May a user switch the agent of a session mid-conversation? | yes, from the next turn; the old row ends and stays |
| 2 | Is there a default agent for new sessions? | none; a setting names one |
| 3 | A project scope in the desktop app: which folder is "the project"? | the session's first granted folder with a `.agent-harness/` directory; **to verify** what the app knows as a project |
| 4 | Should `instructions` replace or append to the system prompt? | append (the system prompt first) |
| 5 | Do agents appear to the model as delegation targets (the `delegate` tool picks one by `description`)? | not in the first slice |
| 6 | `agentRef` removal | after phase 6, when the three readers use the binding; a column drop needs a deployed-database migration |

## 13. Risks

- The layer over the registry path may need changes inside `registryAgentSource` that the spike shows are bigger than a layer: then the fallback is the spec path with the server-naming mapped, which needs `IMcpEndpoints` first.
- Skill selection by name is new behaviour on a global registry; a name that means different text on two machines is only caught by the pinned hash (a warning, not a refusal, by default).
- The word "agent" now means two things in the UI (the definition and the delegate); the rename of `/agents` and the wording in section 1 are part of phase 4, not an afterthought.
- A partial unique index is not portable: the one-active-primary invariant lives in the service and is tested on all three backends.

## 14. Phase 0 findings (7 Dec 2026)

Read and run on the `feature/agents` worktree. A throwaway test (deleted) built agents through `registryAgentSource` on a booted kernel with the fake provider; a storage BDD subset was run with `FILTER=` (12 scenarios over libSQL, SQLite and PostgreSQL, all green).

### (a) The per-turn layer over `registryAgentSource`: it holds, with one change

| Piece | Verdict | Evidence |
|---|---|---|
| Per-session **instruction** | Holds with no change. The source already joins the system prompt and `agent.instructions`; a derived `HostAgent` with `instructions: host + agent` gave `"HOST\n\nAGENT"` | `Host.ts:683-686`, experiment |
| **MCP server filter** | Holds with no change. `HostAgent.tools` is the id allowlist of `RegistryToolRuntime` (`plugin-agent/src/Host.ts:196`, `Tools.ts:74-76`); the ids are computed from `ctx.tools.ids()`, keeping the `<server>___` prefixes of the selection; the agent then listed only `srv-a___x`. The list must be computed **inside `agentFor`** (every turn), since servers connect later | experiment |
| **Skill selection by name** | Does **not** hold. `registryAgent` always mounts every skill of the registry (`registrySkills`, `plugin-agent/src/Host.ts:42-53`, called at `:195`); `spec.skills` can only add (the experiment saw `alpha`, `beta` and `workspace`) | experiment |
| Inline skills | Holds: appended through `skills`, as `workspaceSkill` is (`Host.ts:692`) | code |

Changes for a `BoundAgentSource` (a decorator of `IAgentSource`, in `packages/host`, no fork):

1. `IRegistryAgentSpec` and `registrySkills` (`packages/plugin-agent/src/Host.ts`) gain a `skillNames?: readonly string[] | null` filter (null: all, as today). It applies before the `paths` check.
2. `registryAgentSource` (`Host.ts:676`) takes an optional per-session overlay `(session) => Promise<AgentOverlay | null>` (instructions, skill names, inline skills, MCP server names, tools) and merges it where it builds the spec (`:683-697`). `BoundAgentSource` supplies the overlay from the session's active `primary` row. No overlay: identical to today.
3. The overlay's snapshot becomes the `BuiltAgent.revision` and `definition` the source returns (`Agents.ts:20-27`); `TurnExecute.ts:250` and `:279-288` already store them. Nothing in the engine changes.
4. A server named but not connected, or a skill name not in `ctx.skills`, is checked in the same place and raises `agent_unresolved`.

**The ladder layer.** One function builds the run settings: `loadRunSettings` (`services/TurnStart.ts:27-36`, used by `TurnExecute`, `QueueDrain`, `SessionOperations`, `SessionQueue*`, `Commands.ts:57`), with one twin, `sessionConfigOf` (`services/SessionSettings.ts:151-155`). Both call `effectiveSessionConfig(type, session)` (`SettingsLadder.ts:238-254`), which is `sessionConfigOverriddenBy(type, own)`. The agent layer goes there: `effectiveSessionConfig(type, session, agentLayer?)` merges type, then agent, then session; `files` still narrows (`:248-253`). The agent layer is a sparse `SessionConfig` (model, reasoning, limits) read from the snapshot of the active binding through a new `uow.sessionAgents` port. The narrowing guard (`SettingsGuard.ts`, `widenings`) must also run on the agent layer at bind. `RunSettings` (`TurnTypes.ts:33`) gains the agent revision, written into `turn.snapshot` next to `type_settings_version` (`TurnExecute.ts:283`).

### (b) One active primary: use the repo's own `partialUnique`

The plan said a partial unique index might not be portable and that the service would hold the invariant. **Changed:** the repo already has `partialUnique(name, table, columns, where)` (`packages/storage/src/orm/mikro/Columns.ts:84-88`), in the one SQL form SQLite, libSQL and PostgreSQL read, naming the schema; it is used four times (`ux_sessions_idempotency` `EntitiesCore.ts:88`, `ux_session_turns_external_ref` `:164`, `ux_session_requests_key` `EntitiesAsks.ts:42`, `ix_session_memories_external_key` `EntitiesMemory.ts:46`). An index of a new table is made with it by `createSchema`, so no migration. So:

- Schema: `partialUnique("ux_session_agents_active_primary", "session_agents", "\"session_id\"", "role = 'primary' and ended_at is null")`, plus a plain index on `(tenant, session_id)`.
- Service: bind still ends the old row and inserts the new one in one unit; the index is the guard, the service gives the clear error (a unique violation maps to the in-flight rule error).
- **Not yet proven** by a run for this exact predicate: the phase 3 BDD scenario is the proof on all three backends.

How the storage BDD runs the backends: `tests/bdd/features/fake/storage_*.feature` are Scenario Outlines with `Examples: | database |` libsql, sqlite, postgres, each `Given a "<database>" store through the "mikro" ORM` (`tests/bdd/StorageSteps.ts:60-70`). That step imports `tests/bdd/storage/<database>.ts` `provision()` (a temp file for SQLite and libSQL; for PostgreSQL the `STORAGE_PG_URL` server or the embedded one, a database per scenario), opens `openStorage(url)` and calls `createSchema()`. Steps live in `tests/bdd/Storage*Steps.ts`, are imported by `tests/bdd/Fake.bdd.test.ts`, and run with `bun test tests/bdd/Fake.bdd.test.ts` (a subset: `FILTER=<regex>`, `Gherkin.ts:100`). Measured: 12 scenarios over the three databases in 22 s. The unit tests under `tests/sessions` run on `fresh()` (`tests/db/support.ts:73`), which follows `STORAGE_URL` (`libsql:`, `sqlite:`, a `postgres://` URL; see that file, lines 31-37).

### (c) A skill by name, and the hash

- By name: `ctx.skills.get(id)` (the `skills` registry; the id is the name, `bundle:skill` for a bundle, as `prefix` in `ISkillsDirectoryOptions` makes it). An entry from the folder loader is an `ISkillFolderEntry` with `.skill` (the `AiSkill`) and `.version`; `registrySkills` turns every entry into an on-demand `AiSkill`. Resolving one name is the same mapping for one id: extract it as `registrySkill(ctx, id)` and let `registrySkills` call it.
- Hash: `skillHash(skill)` at `packages/plugin-skills/src/Directory.ts:126-128` (sha256 of `JSON.stringify(skill)`, 12 characters); `entryOf` stores it as `version` (`:385`), and `commandOf` too (`:398`). The pin at bind compares the snapshot's hash with `ctx.skills.get(name).version`, so the host does not import `plugin-skills`; a changed hash is a warning, a missing name is `agent_unresolved`. Inline skills have no registry entry: hash them with the same function, which therefore moves out of `plugin-skills` (for example to `packages/agent/src/skills/`), or is computed in the phase 1 normalisation. To decide in phase 1.

### (d) What a small entity touches (the memory label as template)

| Layer | Files (label) | For `session_agents` |
|---|---|---|
| Shared constants | `core/src/MemoryLabels.ts`, `core/src/index.ts`, `protocol/src/wire/Errors.ts` (`MemoryLabelInUse`), `core/src/ErrorCodes.ts` | `AgentRole`, `AgentScope`, `agent_unresolved` (phase 1 is already adding `core/src/agents/`) |
| Record | `sessions/src/records/MemoryLabel.ts`, `records/index.ts` | `records/SessionAgent.ts` (`newSessionAgent`) |
| Port | `sessions/src/repositories/MemoryLabels.ts`, `repositories/index.ts`, `repositories/UnitOfWork.ts:50` | `repositories/SessionAgents.ts`, `uow.sessionAgents` |
| Service | `sessions/src/services/SessionMemoryLabels.ts`, `services/index.ts`, `src/index.ts` | `services/SessionAgentBinding.ts` (bind, unbind, read, history) |
| Ladder, turn | (labels touch) `SettingsLadder.ts`, `TurnExecute.ts`, `SettingsGuard.ts` | `TurnStart.ts:27`, `SessionSettings.ts:151`, `SettingsLadder.ts:238`, `TurnTypes.ts` |
| Storage | `storage/src/orm/mikro/EntitiesMemory.ts:88-103` (entity, `MEMORY_ENTITIES`, `MEMORY_ENTITY_OF_RECORD`), `mikro/repositories/MemoryLabels.ts`, `mikro/UnitOfWork.ts:73,129` | `EntitiesAgents.ts` registered in `Entities.ts`, `mikro/repositories/SessionAgents.ts`, `UnitOfWork.ts` |
| Host | `host/src/methods/MemoryLabels.ts`, `host/src/Host.ts` (import `:149`, interface `:443`, method `:1491`) | `host/src/methods/SessionAgents.ts`, `Host.ts`, `BoundAgentSource` in `host/src/` |
| Protocol, API | `protocol/src/methods/Memory.ts:157-`, `protocol/src/wire/Views.ts`, `protocol/generated/openapi.json` (`bun run protocol:generate`), `agent-harness-api/src/Bindings.ts:311-314` | `methods/Agents.ts`, `Views.ts`, regenerate, `Bindings.ts` |
| Client | `agent-harness-client-sdk/src` has no label hit, so it may be generic | verify in phase 3 |
| Demo, app | `app/src/demo/{Admin,Context,Memory}.ts`, `features/memory/{Labels.ts,LabelsManager.tsx}`, `features/settings/*`, `screens/memory/MemoryScreen.tsx` | `demo/Agents.ts`, `features/agents/*`, `screens/settings` |
| Tests | `tests/sessions/MemoryLabels.test.ts`, `tests/host/MemoryLabels.test.ts`, `tests/conformance/Cases.ts:156-159`, `tests/app/{LabelsUi.tsx,ScreensLogic.test.ts}` | the same set, plus `tests/bdd/features/fake/storage_session_agents.feature` and `tests/bdd/StorageSessionAgentsSteps.ts` (import it in `Fake.bdd.test.ts`) |
| Docs | `docs/{STORAGE,HOST,MEMORY,CONFIGURATION,APP}.md`, `docs/specs/PROTOCOL_CATALOGUE.md`, `CHANGELOG.md` | `docs/AGENTS.md`, `STORAGE.md`, `HOST.md`, `API_SERVER.md`, `CONFIGURATION.md`, `APP.md`, `CHANGELOG.md` |

Memory labels have **no** storage BDD scenario (their tests run through `fresh()` on whichever backend `STORAGE_URL` names); `session_agents` gets one because of the three-backend index.

### What held, what changed

Held: the layer over the registry path; instructions, MCP filter and inline skills need no change; no column migration; the binding is a new table; the ladder has one build point.

Changed:

1. Skill selection needs a small change inside `registryAgent` (`skillNames`), not only a wrapper (section 7 said a layer was enough).
2. The one-active-primary invariant is a **partial unique index** (`partialUnique`) plus the service, not the service alone.
3. The overlay is a parameter of `registryAgentSource`, so `BoundAgentSource` is thin and the host agent is not forked; the fallback of section 13 is not needed.
4. The agent layer is read through `loadRunSettings` **and** `sessionConfigOf` (two sites), and `files` still narrows.
5. Skill hash: compare against the registry entry's `version`; hashing an inline skill needs the helper moved out of `plugin-skills`.

### Files per later phase

- **1 Definition:** `packages/core/src/agents/*` (schema, normalise, revision hash, compile to the overlay), `core/src/ErrorCodes.ts`, `core/src/index.ts`; `tests/core/Agents*.test.ts`.
- **2 Catalog:** a new `agents-directory` plugin (own package or `plugin-agent`), the kernel `Context` augmentation and an agent entry type, the engine plugin lists, `host/src/methods/Agents.ts`, protocol `methods/Agents.ts` and `Views.ts`, `generated/openapi.json`, `api/Bindings.ts`, `demo/Admin.ts`; tests in `tests/plugins`, `tests/host`, `tests/conformance/Cases.ts`.
- **3 Binding:** record, port, `UnitOfWork` (port and mikro), `EntitiesAgents.ts`, the mikro repository, `SessionAgentBinding.ts`, the overlay and `skillNames` in `registryAgentSource` and `registrySkills`, `BoundAgentSource`, `TurnStart.ts`, `SessionSettings.ts`, `SettingsLadder.ts`, `SettingsGuard.ts`, `TurnTypes.ts`, `sessions.create`, host and protocol methods, the storage feature and steps, `tests/sessions`, `tests/host`.
- **4 UI:** `apps/agent-harness-app/src/{features,screens,demo}`, `COMPOSER_MODALS`, the `/agents` to `/delegates` rename, `tests/app`.
- **5 Sharing:** `plugin-marketplace/src/Bundle.ts:51,167`, `agents.import` and `agents.export`, a skill exporter in `plugin-skills`, `docs/MARKETPLACE.md`.
- **6 Delegates and readers:** `host/src/SessionSubAgents.ts:61,111`, the list filter, memory `agentRefs`, cost grouping.

Staleness: none. The commands run were the throwaway test and the BDD subset (log in the scratchpad, `p0-bdd.log`, 19 s).
