# Version history and entity pickers: implementation plan

Status: built (2026-12-09, steps v0 to v8 merged on `feature/version-history`; planned 2026-12-08 from `main` at `edde7689`, revised after the skeptic review). The how-it-works text now lives in docs/STORAGE.md (tables, dedupe, caps, retention, secrets), docs/PROTOCOL.md (methods, keys, errors), docs/AGENTS.md, docs/MCP.md, docs/MARKETPLACE.md, docs/CONFIGURATION.md, docs/CLI.md and docs/APP.md (pickers and history UI). MCP restore stays limited (decision 16): `enabled`/`loading` and a removed user http server only, stdio and redacted snapshots are view and diff only, and the owner question (is that acceptable, or add `mcp.servers.update`) is still open. Scope: a VERSION on agents, and a list / compare / restore history for agents, session type settings, session settings, operation prompts, skills and MCP server edits; plus a reusable provider:model picker in the agent form and generic pickers for sessions, agents, prompts, skills, MCP servers and tools. Swarm steps with file ownership, so parallel agents never edit the same file (same method as [CLI_IMPLEMENTATION_PLAN.md](CLI_IMPLEMENTATION_PLAN.md)). Naming follows AGENTS.md: snake_case in the database and on the wire, camelCase in TypeScript.

**Precondition (branch order).** `feature/decision-plain-json` touches files this plan also touches (`packages/protocol/generated/openapi.json`, `docs/specs/PROTOCOL_CATALOGUE.md`, `packages/protocol/src/wire/Views.ts`, `packages/host/src/methods/Models.ts`, CLI `commands/{Mcp,History,Info}.ts`, `tests/cli/rows/{History,Info}.rows.ts`, `tests/cli/DocTable.ts`, `tests/cli/{Parse,CompletionShells,Ai}.test.ts`). Merge it to `main` first and branch the swarm from the new `main`. Generated files (`openapi.json`, `ws.schema.json`, the CLI table in `docs/CLI.md`) are never hand-merged: regenerate after a rebase. The model picker may read the wire field `ModelOffering.decision` that branch adds (optional `filter` prop over it); this plan does not depend on it.

## 1. Decisions (open questions, answered)

1. **One generic store, not six.** A table `document_versions` (record `DocumentVersion`, port `IDocumentVersionRepository`) holds the history of the four file-backed kinds (agent, prompt, skill, mcp_server), plus a content table `document_blobs` (decision 21). Files stay the source of truth; the table is an append-only history beside them.
2. **Session type settings and session settings keep their own tables** (`session_type_settings`, `session_settings`). They are already versioned, append-only, and tied to `turn.type_settings_version`. Folding them is a large blast radius for no user gain. They get the same wire verbs (`versions`, `diff`, `restore`) as thin methods over the existing services. Not built: migrating them.
3. **One method family for the file-backed kinds**: `versions.list|get|diff|restore|keys|purge` with `kind` in the path. The settings kinds expose the same verbs on their existing routes. The SDK and CLI present all six kinds uniformly. `session_types.settings.versions` already exists in the protocol (`protocol/src/methods/Config.ts:114`): for types the gap is the CLI and the app, plus `restore` and `diff`.
4. **The agent VERSION is `document_versions.version` for kind `agent`**: an integer per agent, monotonic, local to this host's history. It means "revision number in this host's history", not a portable identity; the portable identity stays `revision` (12-hex content hash). `AgentDefinition.version` stays the file format version (always 1). No author-set version field in the YAML (documented; a label could be added later). A wiped database or a clone starts again at 1; docs say so. `agents.list` / `agents.get` gain `version` (int or null: null for shipped and bundle agents and for agents never recorded). `session_agents` gains no column (R3).
5. **A version is created only when the content hash changes.** A no-op save, an unchanged reload or a restore equal to latest writes nothing (`changed: false`). The dedupe is atomic with the append (decision 20).
6. **Restore never rewrites history.** It re-applies the old content through the kind's normal write path (validation, guards, approvals re-run) and the result is a NEW version with `restored_from = N`, `source = restore`. A restore that no longer validates fails with the kind's own error code and writes nothing. A restore whose live file changed since the displayed latest is refused with `version_conflict` (the applier compares the file's current hash with the latest recorded hash).
7. **Full content per version, not patches**, with large text held once by hash in `document_blobs` (decision 21). Diff is computed on read; pruning never breaks a chain.
8. **Diff is computed in one pure function in `packages/protocol/src/Diff.ts`** (`diffDocuments`: structural JSON diff plus `lineDiff` for text leaves; the protocol package is the one the app, SDK and core all already depend on; core depends on protocol, the app only on `@agent-harness/client-sdk`, which depends on protocol, not core). The SDK re-exports `lineDiff` and `diffDocuments`; the app imports them from `@agent-harness/client-sdk`. The app's `lineDiff` in `features/settings/PromptDiff.ts` moves there with its test `tests/app/PromptDiff.test.ts` (AGENTS.md forbids a second definition); `OperationPromptEditor.tsx` (v6) imports from the SDK. The server `versions.diff` returns structured `changes` plus text hunks; the app renders those hunks and uses `lineDiff` only for unsaved-draft comparison (no server involved).
9. **Capture of edits made outside the API** (hand edit, git pull, watcher): each directory plugin calls `record(..., source: "file")` after a successful reload, only when the hash differs from latest, and only after validation passed (LastGoodSet not refusing).
10. **Authors**: `author` is the caller id (person, token, or the session id for a tool call); `source` is one of `app | cli | api | import | restore | file | tool | system`. File-sourced versions have no caller: `author` null, `source: file`.
11. **Shipped, bundle and internal items are never versioned** (read-only). Their rows show `version: null`. "Duplicate to my own" creates a new key with its own history.
12. **Key and scope of a file-backed document.** Files and plugins are host-wide (no tenant in `plugin-agents`, `plugin-prompts`, `plugin-skills`, `host/src/methods/Agents.ts`), so the four file-backed kinds are **host-scoped: `document_versions` has no `tenant` column**; the key is `(kind, key, version)`. Who may read: see decision 22. Keys: agent `<scope>:<slug>` (scope user|project), prompt `op_<operation>`, skill `<name>` (user-owned only), mcp_server `<id>` (user origin only). A slug rename of an agent writes a final tombstone under the old key and version 1 under the new key with the nullable column `renamed_from` (outside the hashed content, so dedupe is unaffected); the new key's history links to the old one.
13. **Delete keeps history.** `agents.delete`, `prompts.reset` and `mcp.servers.remove` record a tombstone (`content: null`) so a deleted item can be restored. For these destructive operations the record is part of the operation (decision 23).
14. **Skill hashing**: versioning hashes the SKILL.md text plus the attached files map, NOT `JSON.stringify(AiSkill)` (it includes the absolute `directory`). The existing `skillHash` (agent skill pins, provenance) is unchanged; a snapshot stores both (`content_hash` for dedupe, `legacyHash` in content for pin lookup).
15. **Agent `instructionsFile` text** is included in the agent snapshot (blob ref `instructionsFileText`) but NOT in `agentRevision` (changing it would invalidate every `session_agents.agent_revision`). A change of only the referenced file creates a version (content hash differs) with the same `revision`. Documented.
16. **MCP: history yes, restore limited, and the owner is told.** Only the spec of a user-origin server and its overlay (`enabled`, `loading`) are snapshotted (section 2.6). No `mcp.servers.update` is built (an edit method is a protocol change outside this request). Consequences, stated plainly: the MCP "edits" that exist are connect/re-declare, enable/loading and remove, and those are versioned; restore applies `enabled`/`loading` for every origin and re-declares a REMOVED user http server from its last snapshot; stdio keeps the `mcp_install` human-approval rule (view and diff only); a snapshot with a redacted value is view and diff only. Open question for the owner, kept in the final report: is MCP history without a general restore acceptable, or add `mcp.servers.update` (v1 protocol row plus `Scopes` row, v4 implementation)?
17. **Pickers**: extract a controlled `ModelPicker` from `ModelSelector` (the refactor list is in 4.1) and add one generic `EntityPicker` from the existing Popover + Command (no new dependency). The model picker is not built on EntityPicker (keeps the tested keyboard contract).
18. **Retention**: per `(kind, key)` keep the newest 100 and anything younger than 90 days, never prune the latest nor a version referenced by `restored_from` of a survivor; a key whose latest is a tombstone older than the max age is dropped entirely (no abandoned key blocks pruning forever). Inline after append; not itself a version. Config keys `versions.keep`, `versions.max_age_days`. Session type and session settings are not pruned (existing behaviour).
19. **Decision eligibility**: the picker has an optional `filter` prop; it may use `ModelOffering.decision` once the precondition branch is merged. Nothing in the plan requires it.
20. **Atomic append and dedupe.** `append` runs the read of the latest and the insert in ONE transaction: next version = max + 1; a conditional insert that does nothing when the latest hash equals the new hash (so A, B, A across two processes appends three rows, while a duplicate of the same latest is a no-op); a unique violation on `(kind, key, version)` is retried (bounded). A plain composite unique helper `uniqueIndex` is added next to `partialUnique` in `storage/src/orm/mikro/Columns.ts` (owned by v0).
21. **Content storage and size.** `document_blobs (hash PK, text, created_at)` holds every text over 4 KiB (skill files, `skillMd`, prompt `fileText`, agent `yaml`, `instructionsFileText`); a version's content holds the hash instead of the text, so an unchanged file is stored once and a skill edit costs only the changed files. Cap: 256 KiB per version content plus 1 MiB per skill total; beyond it the version is refused with `version_content_too_large`, the live save still succeeds and the save result carries `version: null` plus `history: "skipped_too_large"`; the app shows "history not recorded: too large". List and key queries select columns explicitly (never `content`). `prune` removes blobs no version references.
22. **Access.** Every `versions.*` read (`keys`, `list`, `get`, `diff`) is **ConfigAdmin** because content carries instructions, skill bodies and MCP specs (this is the strictest of the live reads: `prompts.list` is ConfigAdmin). Session settings history uses SessionsRead (same as the latest read, R12). `versions.purge` (ConfigAdmin: hard-deletes the content of one version, leaving a row with `purged: true`; refuses the latest; for an accidental secret) is added. Docs state that history endpoints return stored content to ConfigAdmin callers.
23. **Destructive operations record first, and must succeed.** For `agents.delete`, `prompts.reset`, `mcp.servers.remove` and a skill delete: the host awaits `record` (tombstone preceded by the current content if not yet recorded) BEFORE the file operation. If the store is configured and the record fails, the operation is refused with `version_record_failed` (503) and nothing is deleted. If no store is configured (no-op recorder), the operation proceeds and its result carries `version: null`; the UI says "restorable" only when the result has a version. Non-destructive saves stay best effort (R2). Plugin `Edit.ts` stays synchronous; the awaited record lives in the async host method / tool wrapper before it calls `removeOverride`.
24. **Optimistic concurrency on file-backed writes.** `agents.save`, `prompts.set` and `skills.put` gain optional `expected_revision` (the content hash the caller read: the existing `revision` for agents, `content_hash` otherwise); if the file on disk now hashes differently, refuse with `version_conflict` (409). `parent_version` of a new version is the version matching what was read, not "latest". The app and CLI always pass it; omitting it keeps today's last-write-wins (documented).

## 2. Version history

### 2.1 Data model (generic store)

Tables `document_versions` and `document_blobs`, entities in `packages/storage/src/orm/mikro/EntitiesVersions.ts` (group `VERSIONS_ENTITIES` and `VERSIONS_ENTITY_OF_RECORD`, spread into `Entities.ts`). `createSchema` adds them on libSQL, SQLite and PostgreSQL; no migration.

| Column | Type | Meaning |
|---|---|---|
| `id` | text PK | `newId` |
| `kind` | text | `DocumentKind`: `agent`, `prompt`, `skill`, `mcp_server` (one home in `protocol/src`, imported everywhere) |
| `key` | text | see decision 12 |
| `version` | integer | 1.. per (kind, key) |
| `content` | typedJson, nullable | normalised document with blob hashes; null = tombstone or purged |
| `content_hash` | text | sha256 of the canonical JSON of the fully inlined content, 12+ hex; dedupe |
| `parent_version` | integer, nullable | version this was edited from |
| `restored_from` | integer, nullable | version copied by a restore |
| `renamed_from` | text, nullable | old key after a slug rename |
| `redacted` | boolean | content has a `<redacted>` value; restore refused |
| `purged` | boolean | content hard-deleted |
| `author` | text, nullable | caller id |
| `source` | text | `VersionSource` const |
| `note` | text, nullable | free text, 500 chars max |
| `created_at` | epoch | |

Indexes: `uniqueIndex ux_document_versions_key (kind, key, version)`; `ix_document_versions_latest (kind, key, created_at)`.

Content shape per kind (JSON, camelCase in TS, snake_case on the wire; text over 4 KiB is a blob hash):

| Kind | Content |
|---|---|
| agent | `{definition, yaml, origin, instructionsFileText?}` |
| prompt | `{fileText, template, description, parameters}`; tombstone = reset to built-in |
| skill | `{name, skillMd, files: {path: text-or-hash}, legacyHash}` |
| mcp_server | `{kind, target, headerNames, envNames, secretRefs, enabled, loading, trustAnnotations, timeoutSeconds, origin}`, scrubbed (2.6) |

Port `IDocumentVersionRepository` in `packages/sessions/src/repositories/DocumentVersions.ts`: `append(v)` (single transaction, decision 20; returns null on equal hash), `latest`, `get`, `list(kind, key, {limit, cursor})` newest first without content, `keys(kind, {prefix, limit})`, `purgeContent`, `prune`. Blob methods `putBlob`, `getBlobs`. Wired in `UnitOfWork.ts` as `documentVersions`.

Service `packages/sessions/src/services/DocumentVersions.ts` (`recordVersion`, `listVersions`, `getVersion`, `diffVersions`, `restoreVersion`, `purgeVersion`, `pruneVersions`, `versionKeys`). `restoreVersion` takes the per-kind `Applier` from the kernel registry (2.2), so it stays free of plugin imports.

### 2.2 Recording hooks and the kernel seam

Kernel seam `versions` (a ctx service, owned by v0, provided in `host/src/Host.ts` by v1): `record(kind, key, content, {author, source, note, parentVersion, renamedFrom})` and `register(kind, {applier, scrub?, hashOf})`. Each plugin registers its own applier at init, so no central table in `Host.ts` and no parallel step edits it; `restoreVersion` looks the kind up and returns `version_kind_unsupported` when none is registered. The agents applier lives in `host/src/methods/Agents.ts` (v1). A host without the database provides a no-op recorder (saves work, `versions.*` returns `versions_not_configured`).

| Kind | Write path hooked | File reload hook |
|---|---|---|
| agent | host `saveAgent`, `deleteAgent`, `importAgent` (save flag), after `writeAgent` succeeds | `AgentsFiles.refresh()` in `plugin-agents/src/Directory.ts`: compare revision plus file text hash with latest |
| prompt | host `setPrompt`/`resetPrompt` and tool `prompt_edit` (async wrappers record, then call the sync `writeOverride` / `removeOverride` in `plugin-prompts/src/Edit.ts`; reset records first, decision 23) | `PromptsFiles` watcher in `Directory.ts` |
| skill | new `skills.put` path and `skill_create` in `plugin-skills/src/Authored.ts` | `skills-directory` after a successful `readAll()` + `registerSkill`, user-owned folders only |
| mcp_server | `McpService.connect`, `connectCommand`, `disconnect`/`choose`, `setLoading`, `remove` in `plugin-mcp/src/Servers.ts`, from the service (not the `mcp/changed` event) | none |

### 2.3 Protocol (add rows to `docs/specs/PROTOCOL_CATALOGUE.md` first, then `bun run protocol:generate`)

| Method | Route (under `HARNESS_PREFIX`) | Scope | Result |
|---|---|---|---|
| `versions.keys` | GET `/versions/{kind}` | ConfigAdmin | `{items: [{key, latest_version, deleted, updated_at}], next_cursor}` |
| `versions.list` | GET `/versions/{kind}/{key}` | ConfigAdmin | `{items: [{kind, key, version, content_hash, parent_version, restored_from, renamed_from, author, source, note, redacted, purged, created_at}], next_cursor}` no content |
| `versions.get` | GET `/versions/{kind}/{key}/{version}` (`latest` allowed) | ConfigAdmin | summary + `content` |
| `versions.diff` | GET `/versions/{kind}/{key}/diff?from=&to=` | ConfigAdmin | `{from, to, identical, changes: [{path, op: add|remove|replace, before, after}], text: [{path, hunks: [{old_start, old_lines, new_start, new_lines, lines}]}]}` |
| `versions.restore` | POST `/versions/{kind}/{key}/{version}/restore` | ConfigAdmin | `{restored_from, version: summary, changed}`; params `expected_version?`, `note?` |
| `versions.purge` | DELETE `/versions/{kind}/{key}/{version}` | ConfigAdmin | `{purged}` |
| `sessions.settings.versions` | GET `/sessions/{session_id}/settings/versions` | SessionsRead | `{items: SessionSettings[]}` newest first |
| `sessions.settings.get` | add optional `version` (a changed param of an existing method) | SessionsRead | as today |
| `sessions.settings.restore` | PUT `/sessions/{session_id}/settings/restore` | SessionsWrite | `{settings, changed}` (params `version`, `expected_version?`) |
| `session_types.settings.restore` | PUT `.../settings/restore` | ConfigAdmin | `{settings, changed}` |
| `session_types.settings.diff`, `sessions.settings.diff` | GET `.../settings/diff?from=&to=` | as the reads | same shape as `versions.diff` |

Changes to existing methods: `AgentView` / `AgentDetail` (in `protocol/src/wire/Views.ts`) get `version` (int|null); `agents.save` gets `note?` and `expected_revision?`; `PromptDetail` and `PromptListed` get `version` (0 = built-in) and `prompts.set` gets `expected_revision?` and `note?`; the delete/reset/remove results get `version` (int|null); `skills.list` rows get `origin` and `editable`; `skills.put` (new, ConfigAdmin, `expected_revision?`, `note?`) writes SKILL.md plus files of a user-owned skill and `skill_create` calls the same function. Shared constants (no literals; ratchet guards): `DocumentKind` and `VersionSource` in `protocol/src/Versions.ts` (core re-exports them in `core/src/versions/Names.ts`); errors in `core/src/ErrorCodes.ts`: `version_not_found` (404), `version_kind_unsupported` (422), `versions_not_configured` (503), `version_conflict` (409), `version_content_too_large` (422), `version_record_failed` (503). `settings_version_not_found` and `settings_version_conflict` stay for the settings kinds. Restore of a read-only agent returns the existing `agent_read_only`.

### 2.4 Settings kinds (session types and sessions): no new table

- Service `listSessionSettingsVersions(env, {caller, sessionId})` over the existing `ISessionSettingsRepository.versions()` (`sessions/src/repositories/SessionSettings.ts:9`, implemented, unused today); a type-settings equivalent over `session_types.settings.versions`' repository is added if absent. `getSessionSettings` takes an optional `version`.
- `restoreSessionTypeSettings` calls `updateSessionTypeSettings({config: old.config, runtime: old.runtime, replace: true, expectedVersion})` (`services/SessionTypeSettings.ts` around 109-155); `restoreSessionSettings` calls `updateSessionSettings({config: old.config, replace: true, expectedVersion})` (`services/SessionSettings.ts` around 68-89, `settings_version_conflict`). Restore is a thin wrapper: it cannot bypass a guard. Step v2 must first list, with file and line, every guard the update path runs (`canConfigureTypes`, `session_graph_fixed`, `requireGraphSettings`, `requireHarness`, the widening guard, model-switch hooks, `ConfigChange`, the no-op rule) and add one test per guard through restore.
- Keys that no longer exist or are no longer valid in the schema: the update path rejects them with its own error and nothing is written (tested). Restoring `runtime` on a type that has sessions is refused by `session_graph_fixed` (tested).
- Diff: `diffConfigs(a, b)` in `packages/sessions/src/SettingsLadder.ts` over flattened dotted keys plus `runtime` for types, returning the common diff shape.
- Restore marker: no column. The `ConfigChange` event payload carries `restoredFrom` (explicit, not inferred); the history list shows "restored from vN" from that event when present and nothing otherwise (no equality guess).
- Optional, last: `sessionSettingsVersion` next to `typeSettingsVersion` in `turn.prepared` (`Events.ts`, `ws/Feed.ts`); separate small change because it touches the event wire.
- Per-session-type prompt text lives inside the type settings; `TypePromptEditor` reuses the compare view.

### 2.5 Per kind: what is snapshotted

- **Agents**: normalised definition plus YAML at save time (exact text; references like `secret:db:x` are NOT rewritten). Not snapshotted: shipped and bundle agents. Restore: `writeAgent` with the old definition (re-runs `checkAgent`; refuses `agent_read_only`; may name a missing skill/MCP/tool, shown as `missing`); a deleted agent is recreated, `agent_exists` if the slug exists now.
- **Prompts**: the override file text. Reset records a tombstone first. Restore: `refusalOf` check then `writeOverride`; a text that no longer matches the built-in parameters returns `prompt_invalid`; restoring a tombstone equals reset. v0 is the implicit built-in, addressable in diff as `builtin`.
- **Skills**: SKILL.md plus attached files of user-owned skills. Restore writes the snapshot to the folder; `skills-directory` reloads by watcher; `skills-authored` (not watched) re-registers explicitly. A restore never runs a script; `!command` dynamic context stays governed by the existing approval policy and `skills.put` is gated like `skill_create`.
- **MCP servers**: the scrubbed spec; restore as decision 16.

### 2.6 What is never stored (secrets)

- **Text kinds (agent YAML, instructions file, skill text, prompt text).** The exact text is stored (secret references are not values, so they are kept as written). Before storing, a literal-secret detector runs on the text (the `SECRET_NAME`/value heuristic of `plugin-mcp` plus a high-entropy token check, one shared helper in core); on a hit the matching values are replaced by `<redacted>` and the row is flagged `redacted: true` (view and diff only, restore refused with `version_kind_unsupported` and a message to re-enter the value). `Export.ts` `redactSecretReferences` is NOT used (it only rewrites `secret:file:`/`secret:db:` and would make the stored YAML unfaithful).
- **MCP.** Header and env VALUES are stored only when they are `secret:<scheme>:<name>` references (`REFERENCE` in `plugin-mcp/src/Manager.ts`) or the header name is on a short non-secret allowlist (`Accept`, `Content-Type`, `User-Agent`, `Accept-Language`, `MCP-Protocol-Version`); every other value is `"<redacted>"` and the row is `redacted: true`. URL userinfo and query strings are stripped (`target` as in `McpServerView`). Whitelist, not the `SECRET_NAME` name heuristic. This makes servers with other literal header values view-only in history; that is the intended trade (decision 16).
- A guard test (tests/seams) writes an MCP server with a literal token in a non-matching header, in env and in a URL query, and a skill and a prompt with a literal key, and asserts none reaches `document_versions.content` or `document_blobs`.
- `versions.purge` removes an accidental secret after the fact.

### 2.7 Retention

Decision 18. `prune` runs inline after `append`. Turn snapshots and `session_agents.definition_snapshot` carry their own full copy, so pruning affects only the numeric label; docs say so.

## 3. Compare

- **Shape**: `versions.diff` (2.3). `changes` are structural per JSON-pointer `path` for objects; `text` carries unified hunks for text leaves (agent `instructions`, prompt template, skill body and each text file). `from`/`to` accept a version number, `latest`, or for prompts `builtin`; `to` defaults to latest, `from` to `to - 1`. Either direction. Binary or over-cap files diff by hash only.
- **CLI** (groups as the real command paths, e.g. `session-types settings`, not `types settings`): `agha <group> history <key>`, `agha <group> diff <key> [<from> [<to>]]` (unified text, `--json` returns `changes`), `agha <group> restore <key> <version> [--yes] [--note] [--expected-version]` (declining the confirm is a usage error and no call). Groups: `agents`, `prompts`, `skills`, `mcp`, `sessions settings`, `session-types settings`. `agents save --note`, `--expected-revision`. `agents versions` aliases `history`. For session types `history` is `session_types.settings.versions` (exists), `diff` and `restore` are new.
- **App**: one shared component set in `features/history/`: `VersionList`, `VersionCompare` (structured key table plus text hunks rendered from the server response; toggle side by side or unified; one selected = "vs current"), `RestoreDialog` (AlertDialog with the compare, note, passes `expected_version`, shows the kind's own error inline). Hosts: Agents editor (History panel; `v N` beside the revision; "Deleted" filter from `versions.keys`), `GlobalPromptEditor`/`OperationPromptEditor` (Diff toggle becomes diff(`builtin`, `latest`); Reset text says "restorable" only when the result carried a `version`), Skills tab (user-owned rows; bundle and internal rows read-only with "Copy to my skills"), MCP tab (history drawer; restore disabled with a reason for redacted or stdio snapshots), `TypeSettingsEditor`, `SettingsScreen` type view and `SessionSettingsBody`. Query keys in `client/Query.ts`: `keys.versions.keys(kind)`, `.list(kind, key)`, `.get(kind, key, v)`; mutations invalidate the list and the owning entity's key. Pickers get no new Query keys (they reuse existing ones).
- Demo client (`demo/*`) gets stubs for every new method.

## 4. Pickers

### 4.1 `ModelPicker` (provider:model)

The real `Picker` in `features/chat/ModelSelector.tsx` is coupled to `ModelChoice {model, reasoning}`, an unconditional `ReasoningControl` footer, a hardcoded "Default model" row, and favourites and chip state read/written in localStorage inside `Picker` (`loadChip`/`saveChip`/`loadFavorites`/`saveFavorites`). The extraction is therefore a real refactor, listed here:

1. `Picker` returns an address (`onChoose(address)`); the wrapper `ModelSelector` composes `{model, reasoning: carryEffort(...)}` itself.
2. The reasoning footer renders only when a `reasoning` prop is passed (the agent form omits it, so `reasoning` is untouched).
3. The empty row label is the `emptyLabel` prop (composer: "Default model").
4. A `storageKey` prop namespaces favourites and the chip row: composer keeps today's key; the agent form and operations use `models.field`, so the form neither overwrites nor adopts the composer's remembered chip (favourites are shared by design: one star list; decision recorded, tested).
5. Rows show the human name; the muted `provider:model` address is added only for `variant="field"` (composer rows unchanged, so existing tests keep their text). Search already matches the address (`filterEntries` in `Models.ts`).
6. An address not in the enabled offerings renders as raw `<provider>:<model>` with a "not offered" hint and stays savable (never blank, never reset).
7. `variant="field"` gives a full-width form trigger. Because layout is not testable on happy-dom (`tests/app/AxeUi.tsx` says so), the field variant renders the list **inline inside the Dialog** (Select-style, no nested floating popover, `side` unused); the composer keeps its popover. R6 is thereby removed rather than manually checked. Tests: pure descriptor/filter table, happy-dom focus-and-Escape for the inline list.
8. `useOfferings` and `DraftModel` move to `features/models/`; query key `keys.models` unchanged. Pure key logic stays in `ModelKeys.ts`.

Props: `{value: string, onChange(address), emptyLabel, filter?, reasoning?, disabled?, ariaLabel?, id?, variant?, storageKey?}`. `ModelSelector` stays a thin wrapper (trigger, popover, `ModelPicker`, `sessions.update` optimistic save in `ModelPick.ts`); aria labels ("Choose model", "Search models"), `data-row`/`data-star`/`data-chip` and Ctrl+1..4 stay.

Used in: agent form `model` (replaces the TEXT_FIELDS entry in `AgentsTab.tsx`; empty "The session's own model" = key omitted), `ExecutorChain.tsx` executor model (INHERIT = undefined, `emptyLabel` "The session's model") and `OperationsView.tsx` `DefaultModel`, `SettingsSections.tsx` Default model, composer and session dialog through the wrapper. Of the old code only `useModelChoices` (and `modelChoices` when unused) is deleted; **`PickOne` stays** (used for the endpoint selector in `ExecutorChain.tsx` and enum fields in `OperationCard.tsx`).

### 4.2 `EntityPicker`

`components/ui/entity-picker.tsx` (Popover + Command, no new dependency; inside a Dialog it uses the same inline-list rendering as the model field) plus per-kind descriptors in `features/pickers/Kinds.ts`.

- Props: `kind` (`sessions | agents | prompts | skills | mcp | tools | session_types`), `value: string | null` or `string[]` with `multiple`, `onChange`, `disabled`, `placeholder`, `trigger?`, `allowUnknown`, `filter?(item)`.
- Single mode: pick closes. Multi mode: toggle with a check mark, list stays open, trigger shows chips (Badge) with remove buttons or "N selected". The toggle and `allowUnknown` merge are a pure helper `features/pickers/Select.ts` (like `ModelKeys.ts`) with a table test; Space/Enter toggles and Backspace removes the last chip (one happy-dom case); `aria-multiselectable`, `aria-selected`.
- `allowUnknown`: names in the value that the list lacks render as warning chips and are kept on save.
- Descriptor: `{useItems(): {data, status}, id, label, description?, group?, disabledReason?, searchText, badge?}`. Search is client-side cmdk over `searchText`, with a result cap of 100 rendered rows and a "type to search" hint beyond it (no virtualization dependency).
- Data sources (existing queries only; v5 first records in a code comment the real size and pagination of each): sessions `sessions.list` limit 200 (no server text search); agents `agents.list` (`missing` becomes `disabledReason`); prompts `prompts.list` (ConfigAdmin: hide on 403 / `prompts_not_configured`); skills `skills.list` via `useSkillList` (no limit param: capped by the render cap); mcp `mcp.servers.list`; tools `tools.list` via `useToolList(null, true)` (no limit; MCP tool names `<server>___<tool>`). v5 must verify in `Menus.ts`/`host/src/methods` that `tools.list` without a session returns the same names an agent definition's `tools` field uses (built-in names plus `<server>___<tool>`); if it omits MCP tools, the picker merges `mcp.servers.list` tool names or the tools picker is dropped from the agent form (reported). Session types `session_types.list`.
- Hooks `useAgentList`, `usePromptList`, `useMcpServerList`, `useSessionTypeList` in `features/pickers/Hooks.ts`, reused by `AgentChip`, `AgentsTab`, `SettingsScreen`.

Call sites, one per kind (pickers with no call site are not built): agent form `skills`, `mcp`, `tools` (multi, `allowUnknown`; comma strings kept through `words()` adapters so `formOf`/`definitionOf`, inline skills and the `referenced` map are untouched); `SessionSelect`/`SessionPicker` (sessions); `SettingsScreen` type select (session_types); history screens choose entity (agents, prompts, skills, mcp); operations prompt library (prompts); the agent form's agent reference, if any, is not invented. Not built: agent picker in the session type form (no engine key).

## 5. Steps

Lockstep files (protocol rows, `PROTOCOL_CATALOGUE.md`, generated `openapi.json`/`ws.schema.json`, `Registry.test.ts` counts, `tests/conformance/{Cases,Codes}.ts` and `Conformance.test.ts`, `Scopes.ts`, `wire/Views.ts`, `wire/Errors.ts`, SDK `Types.ts`, `app/src/demo/*`, `client/Query.ts`, `docs/PROTOCOL.md`) are edited by v1 first and by v2 (settings rows) second, never in parallel, and by no other step. The wire never lands as a stub: v0 has no wire at all, v1 lands real methods over the real service, and every method has a conformance case that asserts the real outcome (v2 adds cases for its own methods). CLI work (commands, rows, `Table.ts`, `scripts/CliDocTable.ts`, `docs/CLI.md`) lands entirely in v5, so `tests/cli/Docs.test.ts` stays green in every earlier step. Each step updates the docs page of the behaviour it changes (so `docs:check` stays green per step); shared pages are edited only by the owner named below.

| Id | Title | Owns files | Depends on |
|---|---|---|---|
| v0 | Mechanism: store, service, diff, seam (no wire) | `protocol/src/{Diff,Versions}.ts` + export (`DocumentKind`, `VersionSource`, `diffDocuments`, `lineDiff` moved from the app with its tests), `core/src/versions/{Names,Secrets,index}.ts` and `core/src/ErrorCodes.ts` (new codes + `ERROR_TABLE`), `storage/src/orm/mikro/Columns.ts` (`uniqueIndex`), `EntitiesVersions.ts` + `Entities.ts`, `storage/.../repositories/DocumentVersions.ts`, `sessions/src/records/Version.ts`, `repositories/DocumentVersions.ts`, `services/DocumentVersions.ts`, `UnitOfWork.ts`, kernel `versions` seam types (record + register), `tests/bdd/features/fake/storage_document_versions.feature` + steps (all three backends, incl. two concurrent appenders and A,B,A), `tests/sessions/DocumentVersions.test.ts`, `tests/protocol/Diff.test.ts`, `tests/guards/ratchet-exceptions.json` (only to lower), `docs/specs/README.md` and `docs/README.md` entries | none |
| v1 | Wire, host and agents | protocol rows and views for `versions.*`, agent/prompt/skill/mcp view changes, `expected_revision`, `skills.put` (`protocol/src/methods/{Versions,Agents,Prompts,Commands}.ts`, `wire/{Views,Errors}.ts`, `Scopes.ts`, `methods/index.ts`), `PROTOCOL_CATALOGUE.md`, generated files, `tests/protocol/Registry.test.ts`, `tests/conformance/{Cases,Codes}.ts`, `host/src/Host.ts` (recorder provider), `host/src/methods/{Versions,Agents}.ts` (incl. the agents applier and `expected_revision`), `plugin-agents/src/{Write,Directory,Resolve}.ts` (hook, instructions file text, `version` in views), `api/src/Bindings.ts`, SDK `Types.ts` + re-export of `diffDocuments`/`lineDiff`, `app/src/client/Query.ts`, `app/src/demo/*`, `docs/PROTOCOL.md`, `docs/AGENTS.md`, `docs/STORAGE.md`, `tests/host/Agents.test.ts`, `tests/agents/*`, `tests/host/Versions.test.ts` | v0 |
| v2 | Settings kinds (types and sessions) | `sessions/src/services/{SessionSettings,SessionTypeSettings,Support}.ts`, `sessions/src/{Operations,index,SettingsLadder}.ts`, `host/src/methods/{Config,SessionSettings}.ts`, settings protocol rows (`protocol/src/methods/{Config,Sessions}.ts`, `sessions.settings.get` `version` param) plus the lockstep files above for those rows (after v1), optional `Events.ts` + `ws/Feed.ts`, `tests/sessions/*SettingsVersions*.test.ts` | v1 |
| v3 | Prompts and skills history | `plugin-prompts/src/{Edit,Tools,Directory,index}.ts`, `host/src/methods/Prompts.ts`, `plugin-skills/src/{Directory,Authored}.ts`, `host/src/methods/Commands.ts` (`skills.put`, origin, editable), registration of prompt and skill appliers, `docs/{MARKETPLACE,PLUGINS}.md`, `config/prompts/README.md`, `tests/host/Prompts.test.ts`, `tests/seams/PromptTools.test.ts`, `tests/seams/Skills*.test.ts`, `tests/bdd/plugins/Prompts/*` | v1 |
| v4 | MCP history and scrub | `plugin-mcp/src/{Servers,Manager}.ts`, `host/src/methods/Mcp.ts`, MCP applier, `docs/MCP.md`, `tests/seams/Mcp*.test.ts` incl. the secret-leak guard | v1 |
| v5 | CLI surface | `apps/agent-harness-cli/src/commands/{Versions,Agents,Prompts,Skills,Mcp,Sessions,Types}.ts` (types group is `session-types settings`), `scripts/CliDocTable.ts`, `docs/CLI.md` (regenerated), `tests/cli/rows/{Agents,Prompts,Skills,Mcp,Sessions,Types,Versions}.rows.ts`, `tests/cli/DocTable.ts` | v1, v2, v3, v4 |
| v6 | App: pickers | `features/models/*` (`ModelPicker.tsx`, `useOfferings`, `DraftModel`), `features/chat/{ModelSelector,Models,ModelKeys}.ts(x)` (thin wrapper), `features/settings/{ExecutorChain,OperationsView,SettingsSections,OperationPromptEditor}.tsx` and `PromptDiff.ts` (import from the SDK), the agent form file(s) `features/settings/{AgentsTab,Agents}.ts(x)` (`AgentForm`, `formOf`, `definitionOf`, `TEXT_FIELDS`, `words()`), `components/ui/entity-picker.tsx`, `features/pickers/*`, `features/chat/{AgentChip,Menus}.ts(x)`, `features/sessions/{SessionSelect,SessionPicker}.tsx`, `screens/settings/SettingsScreen.tsx` (type select only), tests `tests/app/{ModelSelectorUi,Ui,ComposerUi,AgentsSettingsUi,PickersUi,AxeUi}.tsx`, `tests/app/{ModelSelectorLogic,ModelPick,PromptDiff}.test.ts` (regression gate for the composer; imports updated for moved hooks), `docs/APP.md` pickers section | v1 |
| v7 | App: history UI | `features/history/*`, history panels in `OperationPromptEditor.tsx`, `TypeSettingsEditor.tsx`, `SettingsScreen.tsx` (type view), `screens/settings/SkillsTab.tsx`, `McpServers.tsx`, `SessionSettingsBody.tsx`, the History panel and `v N` in `AgentsTab.tsx`; these shared files are edited after v6 finishes, never in parallel; `tests/app/History*.tsx`, `docs/APP.md` history section | v1, v2, v3, v4, v6 |
| v8 | Docs, changelog and final gates | `docs/{HOST,CONFIGURATION,AGENT_SESSIONS}.md` cross-references, `CHANGELOG.md`, the spec `Status:` line, then runs `bun run test:guards`, `docs:check`, `protocol:generate` (no diff), typecheck | v5, v7 |

Waves: 0 = v0; 1 = v1; 2 = v2, v3, v4, v6 (v2 edits lockstep files after v1; v3/v4/v6 do not); 3 = v5, v7 (after their deps); 4 = v8.

## 6. Acceptance and tests

Acceptance (each item is a test or a gate):

1. Saving an agent twice with different content gives versions 1 and 2; unchanged content gives no new version; `agents.get` returns `version`; shipped and bundle agents return `version: null`.
2. A hand edit of a user agent file (and of a prompt or skill file) appears as `source: file` after reload; an unchanged reload writes nothing.
3. `versions.diff` of two agent versions shows changed keys and an instructions line diff; of a prompt shows template hunks; `from=builtin` works.
4. `versions.restore` appends N+1 with `restored_from = N`; restoring latest is `changed: false`; stale `expected_version` is `version_conflict`; a file changed on disk since is `version_conflict`; read-only agent `agent_read_only`; an invalid old prompt `prompt_invalid` with nothing written; a deleted agent can be restored.
5. Prompt reset, agent delete and MCP remove record before deleting; if recording fails the operation is refused (`version_record_failed`) and nothing is deleted; with no store the result has `version: null` and the UI does not say "restorable"; restoring a prompt tombstone equals reset.
6. No literal secret (MCP header/env/URL query; literal key in a skill, prompt or agent text) is in `document_versions` or `document_blobs`; a redacted snapshot cannot be restored; `versions.purge` removes content.
7. Session type and session settings: `versions`, `get --version`, `diff`, `restore` work; restore appends a new version and re-runs every guard (non-operator widening, `session_graph_fixed`, stale `expected_version`, schema-invalid keys).
8. Retention keeps the latest, the newest 100 and referenced rows; abandoned tombstoned keys are dropped after the max age; a renamed agent's history links to its old key (`renamed_from`).
9. The agent form shows the provider:model picker, keeps an unknown address, does not alter `reasoning`; skills, mcp and tools use multi pickers that keep unknown names as warning chips; the YAML round trip is unchanged.
10. The chat composer picker passes the existing selector tests unchanged (`ModelSelectorUi.tsx`, `ModelSelectorLogic.test.ts`, `ModelPick.test.ts`, `ComposerUi.tsx`, `Ui.test.tsx`: labels, Ctrl+1..4, Enter picks first, "Default model", "Search models", Reasoning level); only imports of moved hooks may change.
11. Every `versions.*` read requires ConfigAdmin; a non-admin is refused.
12. Concurrent appends: two appenders racing on the same key produce consecutive versions and no duplicate-hash neighbours, on all three backends.
13. `bun run test:guards` passes with `ratchet-exceptions.json` not grown; `bun run docs:check` passes; `bun run protocol:generate` leaves no diff; typecheck is clean.

Tests (short, one behaviour each, table-driven; delete tests of removed code such as `useModelChoices`):

- `protocol` `Diff` unit table: add, remove, replace, nested path, text hunks, identical, over-cap by hash; the moved `lineDiff` tests.
- Storage BDD `storage_document_versions.feature` (Scenario Outline, three backends): append next version, hash dedupe, concurrent appenders, A,B,A, unique conflict retried, list newest first, blob dedupe, prune keeps latest and referenced.
- Service/host: one table over kinds for save, save again, no-op, restore, restore-fails-validation, `expected_revision` conflict, destructive record failure.
- One seam test each for `prompt_edit` (`source: tool`, author = session) and `skill_create`.
- One secret table (value, location, kind, expected stored text) plus the guard test.
- Settings kinds: one table (restore v1 appends v3; latest `changed: false`; widening refused; stale expected version; `session_graph_fixed`; invalid key; version not found).
- Protocol `Registry.test.ts` counts, generated-file test, one conformance case per new method (`Cases.ts`: v1 for its methods, v2 for its own), CLI `ROWS` per group (history, diff, restore with confirm declined = no call).
- App: `ModelPicker` table (value present/absent/empty label, unknown address kept, field vs composer rows, Ctrl+1, Enter), `EntityPicker` table (search text and disabled reason per kind), `Select.ts` table (toggle, `allowUnknown`), one happy-dom case for Space toggle and Backspace chip removal, `AgentsSettingsUi` picks a model, `HistoryUi` (select two, diff shown, restore passes `expected_version`, error inline), axe check on the field picker and the multi chips.

Running rules (AGENTS.md): long commands run in the background with a log and a timeout, one full `bun test` at a time, the final report names any stale step. Every step: scoped tests only, no live calls, no whole-app run.

## 7. Risks and what is not built

Risks (with the mitigation chosen):

- **R1 divergence between files and history.** Files are the source of truth and can change outside the API. Mitigation: record on reload with atomic hash dedupe (decision 20), `expected_revision` on saves (decision 24), restore compares the file's current hash and refuses on drift, restore always writes through the file writer. Residual: an edit between two watcher ticks is recorded as one version.
- **R2 history never blocks a non-destructive write.** If the store is down or content is over cap, the save succeeds, the result says `version: null` and why, and the miss is logged and evented. Destructive operations are the exception (decision 23).
- **R3 `session_agents` stores the hash only.** The numeric label for a bound session is looked up by `(agent_id, revision)`; two versions with the same revision (instructions file edit only) map to the latest. An `agent_version` column would need a migration and is not built.
- **R4 versions are local.** Project agents shared through git have divergent numbers across machines; `revision` is the portable id. Documented.
- **R5 secrets**: exact-text storage plus detector for text kinds, whitelist for MCP, purge, guard test (2.6).
- **R6 nested popover in Dialog**: removed by design (inline list for the field variant, 4.1 point 7); no layout-dependent behaviour left to verify.
- **R7 `ModelSelector` regression risk**: wrapper keeps the contract; the selector tests in acceptance 10 gate it.
- **R8 restore can fail later** (removed model, harness, graph, missing skill): the UI shows the kind's error; restore is never forced.
- **R9 volume**: unchanged reloads write nothing; MCP overlay rewrites that are not spec or `enabled`/`loading` edits are not versions; blob dedupe; content cap and retention.
- **R10 lockstep changes**: single owner sequence v1 then v2 (section 5); generated files regenerated, never hand-merged.
- **R11 branched sessions** copy only the latest settings layer as v1, so history does not follow a branch; documented. Session history is deleted with the session.
- **R12 access**: file-backed history is ConfigAdmin (decision 22); session settings history uses SessionsRead.
- **R13 host-wide history**: with no tenant column, any ConfigAdmin of the host sees all history; consistent with the files being host-wide; documented.
- **R14 branch collision** with `feature/decision-plain-json`: see the precondition.

Not built, with the reason:

- Folding `session_type_settings` and `session_settings` into the generic table.
- `mcp.servers.update` and any edit of url, headers, env or command of an existing server (decision 16: owner to confirm); stdio restore.
- Versioning of shipped, bundle and internal items (read-only; duplicate to edit).
- An agent self-editing tool; an author-set version label in the YAML; branching, merging, patch storage.
- An agent binding field in the session type form (no engine key).
- Server-side text search for sessions in the picker (cap 200, client search); picker virtualization (render cap plus hint instead).
- Recording `agent_version` in `session_agents` (R3).

## Skeptic review

Accepted (resolved above): tenant for host-wide kinds (decision 12, R13); source-of-truth and concurrent saves (decision 24, R1); atomic append, `uniqueIndex` helper and `Columns.ts` ownership (decisions 20, v0); secret handling for text kinds and MCP literal values (2.6); history scope vs live read scope, purge (decision 22); recording before destructive operations (decision 23); size and growth, blob table (decision 21); settings restore semantics and explicit `restoredFrom` (2.4); agent VERSION meaning (decision 4, stated plainly); rename and tombstone handling (decisions 12, 18); `lineDiff` route (decision 8, verified: the app depends only on `@agent-harness/client-sdk`, which depends on `protocol` and not `core`); ModelPicker refactor list, row address only in the field variant, correct gating tests, nested popover removed by design (4.1); EntityPicker sizes and the tools-list check (4.2); `PickOne` stays; multi-select pure helper; v0 as stub cannot pass conformance (verified in `tests/conformance`: restructured so no stub ever lands, one owner for `Cases.ts`); CLI doc table (verified `tests/cli/Docs.test.ts` compares with `renderTable(COMMANDS)`: all CLI work in v5); branch conflicts with `feature/decision-plain-json` (verified by `git diff --stat`; precondition); applier wiring (kernel `register` seam, no central table); nonexistent `Parse.ts` (verified, replaced by `Resolve.ts`) and unowned app tests (added to v6); settings step naming (`session_types.settings.versions` verified to exist; `session-types settings` verified in `Types.ts`; host files named); v7 size (split into v7 and v8, docs moved to the step that changes behaviour); one call site per picker kind.

Accepted in part: MCP restore (decision 16: kept limited and flagged to the owner rather than building `mcp.servers.update`, which is a scope decision); sessions history scope (kept at SessionsRead, deliberately, R12); Scope row for the file-backed history is ConfigAdmin for all kinds, simpler and stricter than "same as live read".

Dropped: none outright; the claim that the unique index "alone" makes duplicates a no-op was accepted as correct and the plan no longer says it.
