# Tool groups

A **tool group** is a name, a description and a list of **members**. A member is a tool name or a shell pattern over tool names (`browser_*`, `docs___*`; the same `fnmatch` the permission rules use: `*`, `?`, `[seq]`, case-sensitive). Members are resolved against the tools mounted **now**, on every read, and never copied: a pattern keeps matching tools that appear later, such as those of a newly connected MCP server. A tool may be in any number of groups: one derived and any number of custom ones.

This page says what is built: the groups, their storage, the three host methods, the CLI, the Tools tab and the references of a skill to tools and MCP servers.

## Derived and custom

| Kind | Made by | Members | Editable |
|---|---|---|---|
| `derived` | the host, from the registry | one group per topic a tool is for (`topic:<topic>`), and one per MCP server (`mcp:<server>`, named after the server) | no |
| `custom` | a person | their own names and patterns | yes: create, replace (a rename keeps the id), delete |

A derived group has no row anywhere: it is built from the tools' names and `tool.server` on every call, and a group with no tool is left out. A tool is in **one** derived group: the group of its MCP server when it has one (`docs___search` is in `mcp:docs`), else the topic its name has in the table below. Access (read or write) is no group: it is the `access` of each tool and stays the separate All, Read, Write filter of the Tools tab. The plugin that registered a tool is no group either (`tools.list` still says it in `plugin`). The ids of derived groups start with `topic:` or `mcp:`; a custom id is the slug of its name (lower case, other characters made one `-`), so the two cannot clash, and the host refuses to write or delete a derived id (`tool_group_derived`). The words (kinds, prefixes, topics and their table, the slug and the error codes) are in `packages/core/src/ToolGroups.ts`: `TOOL_TOPICS` is the one home of the mapping and `toolTopicOf(name)` its one function (an exact name first, then a prefix such as `browser_`, so a tool added to a family needs no row).

| Group (`topic:<id>`) | Tools |
|---|---|
| Files (`files`) | `file_read`, `file_write`, `move_file`, `grep`, `glob`, `attachment_list`, `attachment_read` |
| Shell (`shell`) | `bash`, `log_read`, `process_start`, `process_stop`, `process_list`, `process_status`, `terminal_open`, `terminal_list`, `terminal_read`, `terminal_send`, `terminal_wait`, `terminal_run` |
| Candidates (`candidates`) | `candidate_start`, `candidate_stop`, `candidate_status`, `candidate_logs`, `candidate_call`, `candidate_view` |
| Browser (`browser`) | `browser_*` (open, navigate, snapshot, click, type, screenshot, capture_get, close), `http_get` |
| Skills (`skills`) | `skills`, `skill_read`, `skill_write` |
| Agents (`agents`) | `agent_message`, `agent_session`, `agent_ask_parent`, `agent_stop` |
| Sessions (`sessions`) | `session` (ops `search`, `read`) |
| Memory (`memory`) | `memory` (ops `search`, `read`) |
| Issues (`issues`) | `issue_read`, `issue_write` |
| Models (`models`) | `model_catalogue`, `model_edit` |
| Prompts (`prompts`) | `prompt_get`, `prompt_edit` |
| UI plugins (`ui-plugins`) | `ui_plugin_read` (ops docs, list, validate), `ui_plugin_write` (ops scaffold, install, disable, restore, preview) |
| Script tools (`scripts`) | `tool_read`, `tool_write`, `tool_run` and every native `script___<name>` tool (docs/SCRIPT_TOOLS.md; the native tools are rows of the `list(query)` of the plugin's turn tools entry, not of a core source); the names are `SCRIPT_TOOL_NAMES` and `SCRIPT_TOOL_PREFIX` in `packages/core/src/ToolGroups.ts` |
| MCP setup (`mcp-setup`) | `mcp_install` |
| Automation (`automation`) | `automation_script_create`, `automation_script_update`, `automation_script_get`, `automation_script_list` |
| Questions (`questions`) | `ask_user_question` |
| Utilities (`utilities`) | `current_time` |
| Other (`other`) | a tool no row names (a plugin of the deployment's own, such as the tool of a sub-agent). A safety net: `tests/host/ToolTopics.test.ts` fails when a tool the product registers lands here |

The groups are listed in this order, then one per MCP server by name. Adding a tool: add its name (or prefix) to its row; the test names every registered tool.

`tools.list` lists each `script___<name>` tool (with `scope` and `linked_skill`; docs/SCRIPT_TOOLS.md). A group per scope (user, project) for the `script___` tools is not built: a derived group does not carry a scope, and adding one to `GroupedTool` is a wide change. The `scripts` group holds all of them. A tool written in a turn is in the group at the next turn: the group is built from the registry and the rows of the plugin's turn tools entry on each call (no restart). A narrow `tools.enabled` of a session hides the `script___` tools, and `tools.list` shows them with `enabled: false`. The app reads the group list again when a plugin changes: `PLUGIN_CHANGED_INVALIDATES` in `apps/agent-harness-app/src/features/events/useBusInvalidation.ts` includes the tool groups key.

Custom groups are **host-wide**: every person and project of the host sees the same ones. A name is unique (`tool_group_name_taken`).

## What a group resolves to

`tool_groups.list` answers each group with:

| Field | Meaning |
|---|---|
| `id`, `name`, `description`, `kind` | as above |
| `members` | as written |
| `member_count` | how many tools the members resolve to now. A name that is not mounted adds none; a pattern that matches nothing is zero; a tool two members both name counts once |
| `enabled_count` | how many of those are enabled: in the session's tool list when `session_id` is given, else all of them |
| `tokens` | a rough count of the tokens the resolved tools' definitions add to every request |
| `tools` | the resolved tool names, in the registry's order |

The pure functions are `deriveToolGroups`, `resolveGroupMembers` and `resolveToolGroup` in `packages/host/src/methods/ToolGroups.ts`.

## Wire methods

| Method | Route | Scope | Does |
|---|---|---|---|
| `tool_groups.list` | `GET /api/v1/harness/tool-groups` | any caller | derived groups, then custom ones by name; `session_id` is optional |
| `tool_groups.put` | `PUT /api/v1/harness/tool-groups` | `config:admin` | create or replace one custom group: `name`, `description`, `members`, and `group_id` to replace one (the id is the slug of `name` when it is left out) |
| `tool_groups.delete` | `DELETE /api/v1/harness/tool-groups/{group_id}` | `config:admin` | remove one custom group; the tools it named are untouched |

Errors: `tool_group_not_found` (404), `tool_group_name_taken` (409), `tool_group_derived` (422), `invalid_input` (a name of 1 to 80 characters with a letter or digit, a description of at most 300, at most 500 members of at most 200 characters). The catalogue is docs/specs/PROTOCOL_CATALOGUE.md, 4.29.

## Events and `tools.list`

A `put` or a `delete` that removed a row appends `tool_groups.changed` (`data`: `{ group_id }`) in the same transaction as the write (`packages/storage/src/orm/mikro/repositories/ToolGroups.ts`), so a rollback publishes nothing. The event has no session, so it carries no tenant; it is listed in the host-wide metadata types of `packages/host/src/methods/Events.ts` and reaches every caller. A client that shows tools or groups refreshes both on it.

`tools.list` and `tools.get` give each tool `groups`: the ids of the groups it belongs to, its one derived group and the custom ones, sorted and unique (`groupIdsByTool` in `packages/host/src/methods/ToolGroupResolve.ts`, which also holds the pure `deriveToolGroups` and `resolveGroupMembers`).

## CLI

```
agha tool-groups ls [--session <session-id>]
agha tool-groups put <name> [--member <name-or-pattern>]... [--description <text>] [--id <group-id>]
agha tool-groups rm <group-id> [--yes]
```

## Storage

One table `tool_groups` (`id`, `name`, `description`, `members` as a JSON array of strings, `created_at`, `updated_at`), unique on `name`, with no tenant or project column. Port `IToolGroupRepository` (`list`, `get`, `getByName`, `put`, `delete`), entity `ToolGroupEntity` (`packages/storage/src/orm/mikro/EntitiesToolGroups.ts`). A table of its own, so `createSchema` adds it to an existing store. See docs/STORAGE.md.

## Tools tab

Settings, Tools reads `tool_groups.list` and draws the tools as one section per group, with a **Group** switcher, a folding heading (`enabled / member`, tokens) and, for a custom group, Edit and Delete; **New group** and Edit open an editor with a tool picker and a pattern box with a live preview, whose lifecycle is one reducer (`features/settings/ToolGroupEditor.ts`). `tool_groups.changed` refreshes the lists and marks an open draft outdated. Derived groups are read-only. The details are in docs/APP.md ("Tools tab and tool groups").

## Skills and tools in sync

`skill_read` (plugin `skills-authored`, no approval) reads the person's own skills through the same loader and the same folders as `skill_write`: `op` is `list` (default; `name`, `description`, `when_to_use`, `loading`, `scope` of each, `scope` `user` or `project`, both when it is left out) or `get` (`name`, `scope`; the body and the `files` too; `user` first, then `project`, when `scope` is left out). `skill_write` is the write tool of the same plugin and a person approves every call.

`skill_write` (plugin `skills-authored`) takes `scope` (`user` by default, or `project`: `<workspace>/.agent-harness/skills`, refused when the session has no workspace; a name taken in either scope is refused), `files` (path to text, under the same caps as every skill folder; scripts go under `scripts/`) and, on create, `tools` (`{name, manifest, source}` each). With `tools`, the script tools are written first through the optional `script-tools` service (`createTools`), then the skill, whose front matter lists them (`tools: ["name"]`; `skillToolsOf` reads it) and whose tools carry `skill` in `tool.json`. When the skill half fails, `deleteTools` removes the tools again: all or nothing. `op: "delete"` removes an own skill, keeps its tools and clears their `skill` link (`unlinkSkill`). The other plugin reaches the skill side through the `skill-writer` service (`ISkillWriterService` in `@agent-harness/agent`: `create`, `remove`, `unlinkTool`, `has`); neither plugin imports the other, and each works alone. After every write the `skillsFiles` reread runs, so the next turn and the composer picker list the change; the skill is a normal registered skill, so the groups above apply unchanged.

## Skill references

`skills.get` says which tools and MCP servers a skill refers to, resolved against the live registry (never a grant). The skill inspector lists declared and linked tools under **Tools**, including tools configured by the runtime. **References** also shows advisory detections from the instructions. The pure resolver is `resolveSkillReferences` in `packages/plugin-skills/src/References.ts`; the words are in `packages/core/src/SkillReferences.ts` (`SkillReferenceStatus`, `SkillReferenceSource`).

| Source | A reference that is |
|---|---|
| `declared` | an `allowed-tools` entry: an exact tool id, a bare MCP tool name or a pattern |
| `detected` | a registry tool id or MCP server id written as a whole word of the body. Detection is exact, on word boundaries: prose is never guessed at |
| `own` | a script tool of the skill's own folder |

| Status | Meaning |
|---|---|
| `found` | mounted and on |
| `disabled` | mounted but switched off, or not on in the session given |
| `missing` | nothing answers to it |
| `ambiguous` | a bare name fits tools of more than one MCP server; `candidates` lists them |

`skills.list` rows carry `reference_count` and `broken_count` (every status but `found`); `skills.get` carries `references` (`tools`, `mcp_servers`). Both take an optional `session_id`: with it `found` and `disabled` mean on or off in that session, without it a mounted tool is `found`. `tools.get` carries `used_by_skills`, the skills that declare or mention the tool. The host keeps the resolved references in a cache that is dropped when the tool registry's revision changes (`packages/host/src/methods/Commands.ts`), so a connected or removed server shows at the next read. A broken reference adds no entry to `skills/warned`. A skill cannot name a tool group in `allowed-tools`: `allowed-tools` is recorded, never enforced as a grant; at run time a deferred tool it names is loaded for the turn and a tool that cannot be loaded gives a `skill.tools_checked` warning (docs/COMMANDS.md, "Skill mentions"). See config/skills/README.md.

## Skill references in the app

Settings, Skills marks a skill that has a reference that is not usable with a badge of the count; its inspect dialog has a References section that lists each tool and MCP server it refers to as a chip with its status and source, linking to the Tools tab (filtered to the name) or the MCP servers tab; a tool shows the skills that name it (**Used by skills**) in the Tools tab and its inspect dialog. See docs/APP.md.

## Not built

Enabling a whole group in a session is not built, by decision (plan, section 9): no `@group` in an agent's `tools.enabled`, no `tool_groups.set_enabled`, no toggle in the session picker. Groups organise and describe tools; they switch nothing on or off. See docs/specs/2026-12-15-tool-groups-and-skill-references-plan.md.
