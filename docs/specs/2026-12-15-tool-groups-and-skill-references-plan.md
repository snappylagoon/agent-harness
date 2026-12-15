Status: Built, waves 1 to 3 (G1, G2, G3, R1, R2, R3); G4 (@group in tools.enabled, tool_groups.set_enabled, session picker toggle) not built, by decision (section 9). Derived and custom tool groups with a grouped Tools tab and editor, and per-skill references to tools and MCP servers with the reverse view on a tool; how it works is in docs/TOOL_GROUPS.md.

# Tool groups and skill references: implementation plan

## 0. Summary

- **Tool groups.** Today tools are a flat list. The Tools tab is read-only (`features/settings/ToolsTab.tsx`), the only grouping is the implicit server column for MCP tools, and an agent enables tools by name in `tools.enabled` (`config/agents/*.agent.yaml`). The plan adds named groups: built-in ones derived from facts the registry already has (plugin, MCP server, read or write), and groups a person makes. Groups first organise the Tools tab (phase 1) and then become something an agent or a session can enable as a unit (phase 2).
- **Skill references.** A skill records `allowed-tools` and nothing else about what it touches (`SkillDetail.allowed_tools`, "recorded, never a grant"). The plan adds a derived list per skill of the tools and MCP servers it refers to, each resolved against the live registry as `found`, `disabled` or `missing`, plus the reverse view on a tool ("used by these skills"). Nothing is stored for it: it is computed from the skill and the registry, and cached by the skill's hash.
- 7 items in 3 waves. Sizes: S under a day, M one to three days. Nothing here changes the system prompt, an agent's instructions or a tool description, so the evidence gate does not apply (checked: section 8).
- Deliberately not done: a skill's references as a permission grant (the permission model only narrows, `agent/src/tools/Permissions.ts`; the decision in `SKILLS_AND_MARKETPLACE_PLAN.md` item 7 stands), groups of skills or of MCP servers, and per-project groups (section 9).

## 1. What exists (verified in the code)

| Fact | Where |
|---|---|
| A tool is listed with `name`, `description`, `access` (read or write), `enabled`, `workspace`, `plugin`, `server` (MCP server id or null), `tokens` | `ToolView`, `packages/protocol/src/methods/Commands.ts:88` |
| An MCP tool's registry id is `server___tool` | `packages/core/src/McpNames.ts:7`, `tools.get` |
| An agent enables tools by exact names in `tools.enabled` and an `access` ceiling; there is no pattern or group there | `config/agents/orchestrator.agent.yaml`, `packages/agent/src/Agent.ts:330` |
| Permission rules match tool names with shell patterns (`*`, `?`, `[seq]`) | `packages/agent/src/tools/Fnmatch.ts`, `Permissions.ts` |
| The Tools tab lists tools, filters by access and server, and shows token totals per server; it changes nothing | `ToolsTab.tsx`, `Collection.ts` (`toolServerTotals`) |
| A skill has `allowedTools` (an array of strings, may be null), its own `tools` (scripts), `references` (prompts) and a content hash | `packages/agent/src/skills/Skill.ts:43`, `plugin-skills/src/Directory.ts:134, 194` |
| `skills.list` returns `name, description, loading, plugin, inputs, origin, editable`; `skills.get` adds `body, user_invocable, allowed_tools` | `SkillView`, `SkillDetail` |
| Skills warn through the `skills/warned` event | `Directory.ts:21` |
| MCP servers: origin `config`, `user` or `bundle:<name>`, on or off, kept in `mcp-servers.json`; each server's tools are put in the `tools` registry | `docs/MCP.md`, `packages/plugin-mcp/src/Servers.ts` |

## 2. Design: tool groups

### 2.1 What a group is

A group is a name, a description and a list of **members**. A member is a tool name or a shell pattern over tool names (the existing fnmatch), so `browser_*` or `docs___*` keeps matching tools that appear later (a newly connected MCP server). Members are resolved against the live registry every time, never copied.

Two kinds:

| Kind | Made by | Members | Editable |
|---|---|---|---|
| `derived` | the host, from the registry | one group per plugin, one per MCP server (`server` field), and `read` and `write` by `access` | no |
| `custom` | a person | their own list of names and patterns | yes: create, rename, delete, edit members |

A tool may belong to several groups. A group id is a slug of its name; derived ids are prefixed (`plugin:`, `mcp:`, `access:`) so they cannot clash with a custom one.

> Changed after the build: the derived groups are now semantic (`topic:<what a tool is for>` and `mcp:<server>`); `plugin:` and `access:` are gone. See docs/TOOL_GROUPS.md.

### 2.2 Storage

One table `tool_groups` (`id`, `name`, `description`, `members` as a JSON array of strings, `created_at`, `updated_at`) in the existing SQL store, through a repository next to the other settings repositories, snake_case columns and camelCase entity fields (`AGENTS.md` naming rule). A table, not a file, so it works on libSQL and PostgreSQL and is visible to every client of the host. The `members` array is one column because a group is always read and written whole and has no member-level queries. Scope is the whole host in this plan (section 9, decision 1).

### 2.3 Host and wire

New methods, snake_case, scope `tools:read` for the reads and the existing settings write scope for writes (to confirm in the scope table when building):

| Method | Does |
|---|---|
| `tool_groups.list` | derived and custom groups, each with `member_count`, `enabled_count` (for a given `session_id` or none), `tokens` total, and its resolved `tools` names |
| `tool_groups.put` | create or replace one custom group (id from the name; refuses a derived id) |
| `tool_groups.delete` | delete a custom group |
| `tool_groups.set_enabled` (phase 2) | enable or disable every tool of a group in a session's tool list |

`tools.list` keeps its shape and gains `groups: string[]` per tool (the group ids it belongs to), so the app can group client-side without a second call. Wire strings and method names live in the existing shared constants and the catalogue (`AGENTS.md`, "Shared constants"); the registry counts, the OpenAPI file and the API catalogue are regenerated as the events work did.

### 2.4 Events

`tool_groups.changed` (an `EventType` constant, a fact: ids only, no payload) is published in the same unit as the write, through the existing transactional bus path. The app's invalidation table maps it to the tools and tool-groups queries (`features/events/invalidation/`). No polling.

### 2.5 State: the group editor

One reducer owns the editor's lifecycle: `Idle`, `Editing(draft)`, `Saving(draft)`, `Failed(draft, error)`; events `Open`, `Change`, `Save`, `Saved`, `Rejected`, `Cancel`. A stale `tool_groups.changed` while `Editing` marks the draft `outdated` (shown, never overwritten silently). A table test lists each transition including a refused derived id and a name clash.

### 2.6 Using groups to enable tools (phase 2)

- **Agents:** `tools.enabled` accepts `@<group id>` entries, expanded when the agent is built. A name that does not exist stays a startup warning, as today. The expansion is at one resolver (`resolveEnabledTools`), the one place that reads `configured.tools?.enabled`.
- **Sessions:** the session's tool picker gets a group toggle that calls `tool_groups.set_enabled`. It can only enable tools the agent's `access` ceiling and permission rules already allow; a group never widens (same rule as skills).
- A group that is empty, or only matches tools that are not mounted, enables nothing and says so.

## 3. Design: skill references

### 3.1 What counts as a reference

| Source | Rule | Marked |
|---|---|---|
| `declared` | each entry of the skill's `allowed-tools` | `declared` |
| `detected` | a token in the skill body (a backtick span or a bare word) that equals a tool registry id, or an MCP server id, **exactly**, on word boundaries. No fuzzy matching | `detected` |
| `own` | the skill's own `tools` (its scripts) | `own`, listed but not resolved against the registry |

`detected` is read from the body once per skill hash and is advisory: a person may see a false positive, so it is shown as lighter than `declared`. Nothing is inferred from prose.

### 3.2 Resolution

Each reference resolves against the live tool registry and the MCP server list to a status:

| Status | Meaning |
|---|---|
| `found` | the tool exists and is enabled for the context asked about |
| `disabled` | the tool exists but is off (its MCP server is disconnected, or the agent or session does not list it) |
| `missing` | no tool or server by that name is mounted |
| `ambiguous` | a bare name matches the tools of more than one server (lists the candidates; never guessed) |

An entry that is a pattern (`docs___*`) resolves to the count of matching tools; zero is `missing`.

### 3.3 Wire

- `skills.get` adds `references`: `{ tools: [{ name, source, status, server, plugin, candidates }], mcp_servers: [{ id, source, status }] }`. `allowed_tools` stays for compatibility.
- `skills.list` adds `reference_count` and `broken_count` (`disabled`, `missing` and `ambiguous`), so the list can show a warning without one call per skill.
- `tools.get` adds `used_by_skills: string[]` (the reverse index, built from the same resolution).
- A `skills.list` and `skills.get` take an optional `session_id`, so `found` and `disabled` mean "in this session". With none, a tool counts as `found` if it is mounted.

### 3.4 Where the computation lives

A pure function `resolveSkillReferences(skill, registry, servers, scope)` in `packages/plugin-skills` (no I/O, table-tested), called by the host method. The result is cached by the skill hash plus a registry revision number, so a new MCP connection or a changed skill recomputes it and nothing else does. The registry revision is read from what the tool registry already emits when it changes; if it has none, adding one is part of item R2 (a counter, no event).

### 3.5 Events

No new event for the references: they derive from the skill and the registry, whose changes already publish `skills/*` and the plugin and MCP events, and the app invalidates the skills queries on those. `skills/warned` is not extended in this plan (section 9, decision 4).

## 4. App

- **Tools tab:** a group switcher (All, then groups), the list grouped with collapsible headings showing `enabled_count / member_count` and the token total; a "Used by skills" line on a tool's detail; custom group editor in a dialog (name, description, members with a tool picker and a pattern box with a live preview of what the pattern matches). Layout follows the other collections (`CollectionToolbar`, `ScrollPages`, the chrome tokens; no new fixed sizes, `AGENTS.md` chrome rules).
- **Skills tab:** a skill row shows a small warning badge with `broken_count`; the skill detail gets a "References" section: tools and MCP servers as chips by status, each linking to the Tools tab (filtered to that tool) or the MCP servers page, `declared` and `detected` told apart.
- Chip and badge states are derived from the wire statuses, no booleans of their own.

## 5. Items, waves and file ownership

| Item | What | Size | Owns | Needs |
|---|---|---|---|---|
| G1 | `tool_groups` table, entity, repository, derived-group builder, `tool_groups.*` host methods, protocol, catalogue, OpenAPI, CLI `tool-groups` | M | `packages/storage` (entity and repository), `packages/host/src/methods/ToolGroups.ts`, `packages/protocol/src/methods/ToolGroups.ts`, CLI | wave 1 |
| G2 | `tool_groups.changed` event, invalidation mapping, `tools.list` `groups` field | S | `packages/core` (EventType), `apps/.../features/events/invalidation/` | G1 |
| G3 | Tools tab: grouped view, group switcher, editor reducer and dialog | M | `apps/.../features/settings/ToolsTab.tsx` and new `ToolGroups*.ts(x)` | G1, G2 |
| R1 | `resolveSkillReferences` (pure), the body scanner, statuses, tests | M | `packages/plugin-skills/src/References.ts` | wave 1 |
| R2 | `skills.list` and `skills.get` references, `tools.get.used_by_skills`, cache by skill hash and registry revision, protocol, catalogue, OpenAPI | M | `packages/host/src/methods/Commands.ts` (skills part), protocol | R1 |
| R3 | Skills tab: badge, References section, links; tool detail "Used by skills" | M | `features/settings/Skills*.tsx`, `ToolsTab.tsx` detail block only | R2, G3 |
| G4 | (phase 2) `@group` in agent `tools.enabled`, `resolveEnabledTools`, `tool_groups.set_enabled`, the session picker toggle | M | `packages/agent/src/Agent.ts`, host, `features/chat` tool picker | G1, G2 |

Waves: **1** G1 and R1 (no shared files); **2** G2, R2; **3** G3, R3 (both touch `ToolsTab.tsx`: G3 first, R3 only adds the detail block, so they are ordered, not parallel on that file); **later** G4 after the first use of the grouped Tools tab (section 9, decision 2).

## 6. Tests (short, one behaviour each, tables)

- `resolveSkillReferences`: a table of references against a fixed registry giving `found`, `disabled`, `missing`, `ambiguous`, a pattern with matches, a pattern with none, `declared` against `detected`, a token inside a longer word (not matched), a tool id inside a code fence.
- The group resolver: a table of member lists (name, pattern, name that does not exist, overlapping groups) against a fixed registry; derived groups of a registry with two plugins and two MCP servers.
- Group repository: create, replace, delete, a derived id refused, a duplicate name; on libSQL, and on PostgreSQL where the embedded server runs.
- Editor reducer transition table (section 2.5).
- Host: `tool_groups.*` and the `skills.*` additions through the conformance suite (the catalogue counts and the generated OpenAPI are guarded).
- App: the grouped list and the group switcher; the skill badge and the References chips with each status; the links.
- Geometry: no new chrome row sizes; check the Tools and Skills tabs with the existing geometry script, as DOM-only tests cannot prove layout.
- Guards: the wire strings (`tool_groups.*`, the statuses `found`/`disabled`/`missing`/`ambiguous`, the sources `declared`/`detected`/`own`) are defined once in the shared constants and imported; `test:guards` stays green.

## 7. Docs

`docs/MCP.md` (group by server), `docs/PROTOCOL.md` (new methods), `docs/APP.md` (Tools and Skills tabs), `config/skills/README.md` (what a skill's references mean and the `allowed-tools` field), a new page `docs/TOOL_GROUPS.md` indexed in `docs/README.md`. `bun run docs:check` must pass. When built, this spec's status says what was built.

## 8. Evidence gate

Not triggered: no system prompt, agent instructions, prompt file, tool description, meter line or note text changes. Phase 2's `@group` entries go in `tools.enabled`, which is configuration, not agent instructions. If an agent file's text is edited to use groups, that edit needs a benchmark report first.

## 9. Decisions on the open questions

Decided 2026-12-15 (the recommended option of each was taken):

1. **Scope of a custom group: host-wide.** No `project_id` column. Per-project or per-person groups are a later change that needs the project-role access of the events plan's I6.
2. **Groups organise first, enable later.** Waves 1 to 3 (G1 to G3, R1 to R3) are built now. G4 (`@group` in `tools.enabled`, `tool_groups.set_enabled`, the session picker toggle) is a follow-up, built after the grouped Tools tab has been used.
3. **Detection is exact.** Only a registry tool id or an MCP server id, on word boundaries, counts as a `detected` reference. No fuzzy matching and nothing inferred from prose.
4. **No warning at load.** A missing `declared` tool is shown in the Skills tab (badge and References section) and is not added to `skills/warned`.
5. **A skill cannot name a group** in `allowed-tools`. A skill written for Claude Code would read `@browser` as a literal tool name, so group names stay out of that field.

## 10. Risks

- **A group of MCP tools breaks silently** when a server renames a tool. Mitigation: patterns, and the resolved count shown with a "matches nothing" warning.
- **Detected references are noisy.** Mitigation: exact matching, `detected` shown as advisory, and one switch in the UI to hide them.
- **Recomputing on every list.** Mitigation: the cache key (skill hash plus registry revision); the cost is a regex pass per changed skill.
- **`ToolsTab.tsx` is touched by G3 and R3.** Mitigation: ordered waves, section 5.
