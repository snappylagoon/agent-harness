# Tool groups

A **tool group** is a name, a description and a list of **members**. A member is a tool name or a shell pattern over tool names (`browser_*`, `docs___*`; the same `fnmatch` the permission rules use: `*`, `?`, `[seq]`, case-sensitive). Members are resolved against the tools mounted **now**, on every read, and never copied: a pattern keeps matching tools that appear later, such as those of a newly connected MCP server. A tool may be in any number of groups.

This page says what is built: the groups, their storage, the three host methods and the CLI. How the skills of the plan use them (references) is described where it is built.

## Derived and custom

| Kind | Made by | Members | Editable |
|---|---|---|---|
| `derived` | the host, from the registry | one group per plugin (`plugin:<id>`), one per MCP server (`mcp:<server>`), and `access:read` and `access:write` | no |
| `custom` | a person | their own names and patterns | yes: create, replace (a rename keeps the id), delete |

A derived group has no row anywhere: it is built from `tool.plugin`, `tool.server` and `tool.access` on every call, and a group with no tool is left out. A tool of an MCP server is in its plugin's group and in `mcp:<server>` too. The ids of derived groups start with `plugin:`, `mcp:` or `access:`; a custom id is the slug of its name (lower case, other characters made one `-`), so the two cannot clash, and the host refuses to write or delete a derived id (`tool_group_derived`). The words (kinds, prefixes, `access:read` and `access:write`, the slug and the error codes) are in `packages/core/src/ToolGroups.ts`.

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

`tools.list` and `tools.get` give each tool `groups`: the ids of the groups it belongs to, the derived ones and the custom ones, sorted and unique (`groupIdsByTool` in `packages/host/src/methods/ToolGroupResolve.ts`, which also holds the pure `deriveToolGroups` and `resolveGroupMembers`).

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

## Skill references in the app

Settings, Skills marks a skill that has a reference that is not usable with a badge of the count; its inspect dialog lists each tool and MCP server it refers to as a chip with its status and source, linking to the Tools tab (filtered to the name) or the MCP servers tab; a tool shows the skills that name it (**Used by skills**) in the Tools tab and its inspect dialog. See docs/APP.md.

## Not built

Enabling a whole group in a session (`@group` in an agent's `tools.enabled`, `tool_groups.set_enabled`) and skill references. See docs/specs/2026-12-15-tool-groups-and-skill-references-plan.md.
