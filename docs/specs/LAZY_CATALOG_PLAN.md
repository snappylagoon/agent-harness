# Lazy catalog plan: load only the skills, MCP servers and tools a request needs

Status: (names as of 2026-12-07; P1a, UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md, renamed `op_catalog_select` to `op_catalogue_select`, `catalogSelect` to the operation `catalogue.select` and `graph.catalogCheck` to `operations.catalogue.enabled`) built except trimming the loaded set at compaction, the L0 report and plugin tools (2026-12-07, branch `feature/lazy-catalog`, written against `feature/workspace-folders`). How it works now is in docs/MCP.md (Loading), docs/AGENT_LOOP.md (section 2, `CatalogCheck`), docs/CACHING.md (the loaded set and the prefix) and config/skills/README.md (`list_skills`, `skill_resource`). Built: L0 per-server token rollup (`tools.list` `server` and `tokens`, the strip of the Tools tab and modal, the context meter); L1 catalog, per-server `loading`, `load_tools`, loaded set read from the transcript, sorted merge in `resolveTools`, the toggle in Settings and the tools modal, `mcp.servers.set_loading`; L2 `op_catalog_select` and `CatalogCheck`; L3 `list_skills`, `list_mcps`, `skill_resource` and the skills note. Where it departs from the plan: (1) the check has no cheap-model default of its own: `operations.catalogSelect.model`, else `operations.model`; (2) the mode is the scalar `graph.catalogCheck` (`always` | `off`), not a nested setting; (3) the catalog holds only the tools of MCP servers, never a plugin tool or a skill (a plugin tool is always on, a skill is found by `list_skills`); (4) the catalog message lists only the on-demand servers' tools, and the loaded set also counts every tool the history calls, so a tool whose record was cut stays declared; (5) a stored catalog or skills note whose anchor message a summary hid or a window cut is stored again; (6) the loaded set is not trimmed at compaction (decision 4 below stays open work: it only grows); (7) the L0 dated report in `docs/specs/reports/` was not written; (8) `skill_resource` lists a non-text asset with its size and no content, and the kind comes from the first path segment (open decisions 1 and 2, as planned). Read from the code, not measured.

## Why

Every enabled tool goes to the model with its full description and `inputSchema` on every pass (`Turn.ts:361`, `Generate.ts:82`). MCP tools dominate the cost: `McpServers.connect` registers each one in full (`plugin-mcp/src/Manager.ts:240`), and with no `agent.tools.enabled` list every connected server is sent. [references/deepseek-harness](../../references/deepseek-harness) measured one server (Notion) at 46 tools and about 214k characters, and fixed it by showing a catalog and letting the model load what it wants.

Skills are already half-way: registry skills are forced to `on_demand` (`plugin-agent/src/Host.ts:50`), the prompt lists only name and description, and the `skills` tool returns the body (`SkillsTool.ts:54-116`). What is missing is selection: the list is every skill (cut by size at 8,000 and 16,000 characters), the model cannot find a skill that was cut, and nothing checks the request against the catalog.

Goal: the model sees a small catalog of everything it could load, and each request is checked against it so the right skills, servers and tools are loaded before the model answers.

## What exists today

| Piece | Where | Use here |
|---|---|---|
| Skill listing and `skills` tool | `agent/src/SkillsTool.ts`, `agent/src/Agent.ts:332-336` | the pattern to copy for tools |
| Schema-free index of servers and tools | `McpServers.list()` (`Manager.ts:339`), `tools.list` (`host/src/methods/Commands.ts:411`) | the catalog source; nothing shows it to the model yet |
| Schema on demand | `tools.get` (`Commands.ts:381-398`) | what a load returns |
| Late reveal | `AiToolUnion.invoke` re-lists with `[...enabled, call.tool]` (`agent/src/tools/Union.ts:98`) | a loaded name joins the enabled set |
| Per-turn tool resolve | `resolveTools` (`agent/src/tools/Toolset.ts:51-88`) | where the loaded set is merged in |
| Operation node with a side call | `agent/src/default/nodes/OperationNode.ts`, `Classify.ts`, `core/src/operations/Classify.ts` | the model of the per-request check |
| Step record read by the request builder | `MemoryRecall` and `withRecall` (`records/Context.ts:517-526`) | how the check's result reaches `Generate` |
| Per-tool size estimate | `ContextComposition.ts:123` (`ToolDefinition` components) | a per-server token figure |

Not present: any tool search, `defer_loading` or on-demand tool; a way for the model to see the server and tool index; a check of a request against the catalog.

## What DeepSeek does

- Per server, `toolLoading: 'on-demand'` replaces the server's tools with one `mcp__<server>__load_tools` tool; the system prompt gets a section of `name: first-line description` lines (sorted, 160 characters). The model calls `load_tools({tools})`; names are validated all-or-nothing; the tools show in the next request, not the same step.
- Skills: an append-only catalog message, re-emitted only when its digest changes, with the text saying the newest replaces the earlier ones; the `skill` tool returns the body as a tool result.
- Cache: added tools are logged as `tool-addition` events and, where the route allows, declared with `defer_loading`, so the declaration prefix stays byte-identical. Routes without that pay one miss per change.
- It has no per-request check. Selection is always the model's own call.
- Its pitfalls, which this plan avoids: loaded tools are forgotten on resume, fork or subagent; the loader bypasses per-tool restrictions; skill catalog messages pile up.

## Design

Two layers. The first is what lets the model load; the second is the check you asked for on every request.

### 1. The catalog

- One entry per loadable thing: a skill, an MCP server with its tools, a plugin tool. An entry is `kind`, `server` (for tools), `name`, first line of the description (capped, 160 characters for tools, 500 for skills), and `loaded`.
- Sorted by code-unit name, so the bytes are deterministic.
- Built from `McpServers.list()`, the tool registry and the skill registry, after the same filters a turn applies today: the enabled list, permission `deny` rules, `needs_approval` and `paths`. An entry the model could not call is not listed.
- Carried as a stored step message that is appended only when its digest changes, saying it replaces any earlier catalog. It is not part of the system text, so a connected server does not move the prefix (cache plan row 5 to 7). A resumed session re-derives it from the same sources.

### 2. Loadable and always-on

- Per MCP server a `loading` setting, `always` or `on_demand`. Built-in tools, the agent's own tools (`AiOwnTools`), `ask_user_question` and the catalog tools (`skills`, `skill_resource`, `list_skills`, `list_mcps`, `load_tools`) are always on.
- An `on_demand` server's tools are left out of `context.tools` until loaded. Its catalog entries stay.
- The default is `on_demand` for every MCP server; a person switches one to `always` in the tools modal.

### 3. The loader: `load_tools`

- Wire name `load_tools`, arguments `{ server?: string, tools: string[] }` (snake_case, one home in `core/src/McpNames.ts`' neighbour constant). One tool for every server, so the always-on tool list never changes.
- All-or-nothing: every name is checked against the catalog, the enabled list and the permission verdicts before any is added. A refusal says which name and why.
- Result: `Loaded: ...` or `Already loaded: ...`. The tools appear in the next pass of the turn, because a step captures its tool list up front (`step.toolset`).
- Skills load through the existing `skills` tool; no change.

### 4. The per-request check

The requirement: on every request, verify whether it needs anything from the catalog that is not loaded.

- A new operation, `op_catalog_select` (`AiOperationKey` `catalogSelect`), run by a node `CatalogCheck` added with `graph.prepend`, so it runs once per turn before the first `generate`, and not after each tool batch.
- Input: the incoming user message, the last few messages for context, the catalog entries that are not yet loaded, and the loaded set. Output, structured (`structured(...)` as `Classify` does): `{ skills: string[], tools: [{ server, name }], reason }`. A name not in the catalog is dropped.
- It is skipped (`skips()` in `OperationNode.ts`) when nothing is unloaded, so a session with no `on_demand` entries pays nothing.
- It uses the operation's own model setting, a small and cheap model by default (`AiOperationsSettingsSchema`, `agent/src/records/Settings.ts:68-77`). A failure becomes `operation.failed` and does not end the turn (`required: false`): the model still has `load_tools` and `skills`.
- Mode setting: `catalogCheck: "always" | "off"`. Default `always`, per the requirement. `off` leaves loading to the model.
- Effect:
  - Selected tools join the session's loaded set (below).
  - Selected skills are only shown, never loaded: the turn gets a short stored note, "Skills that may fit this request", with one `name: description` line per pick (same caps as the catalog) and a line telling the model to call `skills` for the one it wants. The body is never put in the turn by the check. This differs from a person's `$name` mention (`sessions/src/Commands.ts:111-197`), which stays eager because a person chose it.
  - The note is appended once per turn, after the incoming message, so it does not move the cached prefix of earlier turns. It is not repeated when the picks are the same as the last turn's.
- The check never removes anything and never loads a name the model could not have loaded itself, so it cannot widen access.
- The model's own `load_tools` and `skills` calls cover what the check missed and what a later step needs, so the check does not have to be perfect.

### 5. The loaded set

- Per session, grow-only, stored as a record, so it survives resume. A tool revealed in one turn is still there in the next; the cache prefix then stays stable between turns.
- `resolveTools` merges `always-on ∪ loaded`, sorted by name with `ask_user_question` in a fixed slot (this is cache plan phase C1).
- The invoke-time check (`RunTools.ts:94`, `AiToolRouter.invoke`) uses the same set, so an unloaded tool cannot be called, as it cannot today.
- Grow-only keeps the provider rule that a `tool_use` in history needs its tool declared (`Converse.ts:166-172`, `Generate.ts:150-161`). Dropping tools is left to compaction (open).
- Sub-agents and forks start with the always-on set and run their own check; nothing is inherited silently.

### 6. Cache

- Tools come first in the request, so a changed tool list misses from the start. The check runs before the first `generate` of a turn, so a change costs one miss at the start of that turn and none within it.
- A mid-turn `load_tools` costs one more miss. Converse has no `defer_loading`, so that stays until a route offers it. DeepSeek's `toolUpdate` projection is the model if one does.
- Hits rise after the first turns, because the loaded set stops changing. This depends on cache plan C0 (measure) and C1 (sorted order).

### 7. Skill and MCP tools

Four small always-on tools, so the model can look things up and reach a skill's files without loading the skill first. All are read-only (`access: read`), take snake_case arguments, and have their wire names in one shared constant (the `AGENTS.md` rule).

**`list_skills`** `{ query?: string, offset?: number, limit?: number }`
- Lists skills as `name`, `description` (with `when_to_use`), `resources` (a count by kind) and `loaded`, sorted by name, paged.
- `query` matches the name and description (case-insensitive, substring). It is the way to reach a skill the `<available_skills>` block cut at its size caps (`SKILL_LISTING_LIMITS`), which today the model can only guess by name.
- Same filters as the listing: `paths`, `disable-model-invocation`, permissions. A skill the model could not load is not listed.

**`list_mcps`** `{ server?: string }`
- Without `server`: one row per MCP server: `id`, `status`, `loading` (`always` or `on_demand`), tool count, loaded tool count. Servers that are off or failed show their status and no tools.
- With `server`: that server's tools as `name`, first line of the description, `access`, `loaded`. It is the catalog entry for that server on demand, with no schemas. The schema of a tool arrives only when `load_tools` loads it.
- Built from `McpServers.list()`; the same enabled and permission filters as the catalog.

**`skill_resource`** `{ skill: string, path?: string }`
- Without `path`: lists the skill's resources, each as `path`, `kind`, `size`.
- With `path`: returns that file's text.
- Works for any skill the model may see, loaded or not, selected by the check or not: a resource is often wanted without the skill body, and the model learns of it from `list_skills` (the count) or from the `skills` result.
- `kind` comes from the first path segment: `references/` is a reference, `assets/` an asset, `scripts/` a script, anything else `other`. This follows the common skill layout; `Skill.files` is a flat path-to-content map (`agent/src/skills/Skill.ts:63`), so the kind is derived, not stored.
- A script is returned as text. The tool never runs it; running stays with the code tools, which already find the files under `skills/<name>/` (the "Files of this skill" lines `SkillsTool.ts:107-111` add today stay, and name this tool).
- Limits: the reading limits that apply to a skill's files today (256 KB per file, `plugin-skills/src/Directory.ts:28`); a longer file is returned in a page with `offset` and a "more" note. An asset that is not text is listed with its size and no content.
- Errors name the skill or path and say what exists (unknown skill, unknown path with the nearest paths, a path that leaves the skill's directory is refused).
- Resources are read from the stored skill, so a hot-reload of the skill folder is seen at the next call. They never enter the system text, so they do not touch the cached prefix.

**Interaction with the rest**
- `load_tools` loads MCP tools; `skills` loads a skill body; `skill_resource` reads a file. None of them widens access: the same enabled list and permission verdicts apply.
- The `skills` result gets one added line pointing at `skill_resource` next to the file list, so the model knows how to read a resource without a code tool.
- The catalog message and the check's note mention `list_mcps` and `list_skills` once, so the model knows where to look when an entry was cut.

## Phases

Each ships on its own.

### L0. Measure

- Per-server rollup of the `ToolDefinition` estimate (split on `___`), shown in the tools modal and the context meter.
- A dated report in `docs/specs/reports/`: a session with the usual MCP servers, the tool-definition share of the request, per server.

### L1. The catalog and the loader

- Catalog builder, the `loading` setting per server, `load_tools`, the loaded-set record, the merge in `resolveTools`, sorting.
- Tools modal: the toggle per server and the token figure.

### L2. The per-request check

- `op_catalog_select`: constant in `core/src/operations/Names.ts`, text in `Prompts.ts`, `EXPORTS` entry in `plugin-prompts/src/Defaults.ts`, `config/prompts/examples/op_catalog_select.md`, the settings key, the `core/src/operations/` call, the `CatalogCheck` node, and the `prepend` in `sessions/src/graphs/Chat.ts`.

### L3. Skill and MCP tools

- `list_skills`, `list_mcps` and `skill_resource` (section 7), with their wire names in the shared constants.
- Sort the skill listing and add the resource count to each entry.
- The check's "may fit" note for skills (name and description only).

### L4. Guards and docs

- Guard tests, a page in `docs/` describing what is built, `docs/APP.md` for the modal, the index entries.

## Tests

- Catalog: table-driven, one row per filter (denied, not enabled, `needs_approval`, `paths`): listed or not, and sorted.
- `load_tools`: a table of valid, unknown, already loaded, denied, and a mixed list that loads nothing.
- Loaded set: grows, survives a resume, is the same set at invoke time.
- Check: skipped when nothing is unloaded; a name outside the catalog is dropped; a failing call does not end the turn; `off` makes no call; a picked skill adds a name and description line and never its body; the note is not repeated for the same picks.
- `list_skills`: a table of query hits and misses, paging, a skill cut from the prompt listing found by query, a `disable-model-invocation` skill and a skill filtered by `paths` not listed.
- `list_mcps`: without and with `server`; an off or failed server; `loaded` follows the loaded set.
- `skill_resource`: a table of listing, a reference, a script (text, not run), a non-text asset (size only), an unknown skill, an unknown path, a path that leaves the directory, a long file paged; and the same call on a skill that was neither loaded nor picked.
- A prefix test that turn N+1's tools start with turn N's (cache plan C6).
- Per AGENTS.md: one behaviour per test, cases of one rule in a table, no repeated assertions.

## Risks

- The check is one more model call per turn. It is skipped when there is nothing to load and uses the cheapest model, but it still adds latency and cost where there are many on-demand entries.
- A wrong selection costs either tokens (too much loaded) or a round trip (too little). Too little is covered by `load_tools`; too much is bounded by the grow-only set only growing as the work needs.
- A loaded set that only grows can drift back to "everything". Trimming at compaction is not built.
- Every `load_tools` costs one cache miss (the tool list is the start of the request and Converse has no `defer_loading`); by design, as section 6 says. A review also noted that the loaded set and the stored messages are read from the transcript the agent is given, so a `window` history that cuts a turn can drop a record: the tools the remaining history calls are kept, the others wait for the next pick or `load_tools`.
- A stale catalog message after an MCP disconnect: the digest change appends a replacement, and a call to a gone tool fails as unknown today.
- `load_tools` does not bypass permissions, unlike DeepSeek's: the checks in section 3 run at load and at invoke.

## Decided

1. **MCP `loading` default**: `on_demand` for every server; a person switches one to `always`.
2. **Skills picked by the check**: shown by name and description, never the body. The model calls `skills` for the one it wants.
3. **Check model**: the operation's own setting, a small and cheap model by default.
4. **Trimming the loaded set**: at compaction, never within a turn, so the prefix stays stable between compactions (compaction already rewrites the prefix). Decided, not built.
5. **Always-on set**: the built-in tool groups, the agent's own tools, `ask_user_question` and the catalog tools of section 7. Only MCP and plugin tools are on demand.

## Open decisions

1. **Non-text assets in `skill_resource`**: listed with a size and no content (planned), or returned as base64 for small ones. `Skill.files` holds text, so base64 needs a change to how skill files are read.
2. **Resource kind**: derived from the first path segment (planned), or declared in the skill's frontmatter.
3. **Plugin tools**: on demand like MCP tools, or always on until a plugin marks them. Plugins register through `ctx.tools.register`, with no `loading` field yet.
