# Script tools

Status: in progress. This page describes what is built: the tool store, the lifecycle, the trust record, the plugin with its three tools and the next-turn exposure. The skill link (a tool and a skill written and kept in sync) is built. Later steps add the editor UI.

## Tool store (step s1, library only)

The package `packages/plugin-script-tools` holds the store (this section) and the plugin `script-tools` (next sections).

### Folder layout

A tool is one folder with a manifest and an entry script:

```
<tools dir>/<name>/tool.json    the manifest
<tools dir>/<name>/<entry>      the entry script
```

The user scope uses the `tools` folder in the app data folder. The project scope uses `<project root>/.agent-harness/tools`. The project root is plain data from the caller. A project tool of the same name shadows the user tool, and a warning names the shadowed tool.

### Manifest fields

`name` (lowercase words joined by hyphens, same rule as a skill), `description`, `interpreter` (`bash`, `python` or `typescript`), `entry`, `args_schema` (a JSON Schema object), `timeout_seconds`, `env` (variable names), `permissions` (`access` read or write, `network`), `version`, `sha256`, `skill` (optional), `created_by`, `created_at`. The hash covers the manifest and the entry text. A tool whose hash does not match does not load.

### Lifecycle

One pure reducer, `reduceTool(state, event)`, in `Lifecycle.ts`. The table `TRANSITIONS` lists the events each state accepts.

| State | Accepts |
|---|---|
| `draft` | `validated`, `hash_mismatch`, `deleted` |
| `validated` | `activated`, `disabled`, `hash_mismatch`, `deleted` |
| `active` | `disabled`, `hash_mismatch`, `update_started`, `update_validated`, `update_failed`, `deleted` |
| `disabled` | `enabled`, `hash_mismatch`, `deleted` |
| `failed` | `validated`, `hash_mismatch`, `deleted` |

- A `hash_mismatch` moves any state to `failed` and carries the reason.
- An update keeps the previous version `active` and offered. `update_started` records the pending version. `update_validated` swaps to it. `update_failed` keeps the previous version and records the reason.
- An illegal or stale event (a version older than the state, or older than the pending version) returns the same state object.
- `deleted` gives `null`. `isRunnable` and `isOffered` are derived from the state, not stored.

### Trust

`Trust.ts` keeps a per-machine record in `<data dir>/tool-trust.json`. A missing or corrupt file reads as empty.

- A user-scope tool is trusted by its creation.
- A project-scope tool is untrusted on a new machine. The first run and each changed hash give `needs_approval` until `approve` records the hash.
- Trust is keyed by project root plus tool name, so two projects do not share it. `revoke` removes it.

### Disabled

A tool is disabled by the marker file `.disabled` in its folder. The marker is not part of the hash. `lifecycleOf` (`State.ts`) gives the state of a listed tool through the reducer: a folder that loads is `active`, with the marker it is `disabled`, a folder that does not load is `failed` with the reason of the loader.

## The plugin `script-tools` (step w2)

`packages/plugin-script-tools/src/Tools.ts`, mounted in `config/plugins.desktop.yaml` and `BUNDLED_MODULES`. Options are plain data: `userDir`, `trustFile`, optional `dataDir` (default `tool-runs` beside the trust file), optional `projectRoot` and an injected `runner` for tests. The project root of a call is the working folder of its session (what a file tool reports as its `workspace`), unless `projectRoot` is set.

### The fixed tools

| Tool | Access | Approval | Ops |
|---|---|---|---|
| `tool_read` | read | none | `list`, `get` |
| `tool_write` | write | asked every call | `create`, `update`, `disable`, `enable`, `delete` |
| `tool_run` | read | `call`: asked before every call | none (`name`, `args`) |

They are ordinary registry tools, so a tool written in a turn can be run in the same turn with `tool_run`. `create` and `update` take `name`, `scope` (`user` by default, or `project`), `manifest` and `source` (the entry text). The descriptions are in [the report](specs/reports/2026-12-17-script-tools-descriptions.md). Every write op emits the cordis event `script-tools/changed` (`op`, `name`, `scope`). It is not a bus `EventType`.

### One run path

`tool_run` and the native tools run through `executeTool` (`Execute.ts`):

1. The lifecycle state must be `active`. A disabled or failed tool is refused with the reason.
2. `verifyHash` of the manifest and the entry text. A mismatch is the event `hash_mismatch`: the tool is `failed` and nothing runs.
3. The arguments are checked against `args_schema` with ajv. A bad argument is refused before the run. `create` and `update` refuse an `args_schema` that ajv cannot compile.
4. The script runs through [the shared runner](SCRIPT_RUNNER.md): `windowsHide`, the minimal environment, the timeout of the manifest.

The secret scrub of the result is the existing `builtin:secret_scrub` hook; the plugin does not repeat it.

### Next-turn exposure

Every `active` tool is also offered as the native tool `script___<name>`, with its own description, its `args_schema` as input schema and the access of its manifest. The plugin mounts the service `script-tools` (`IScriptToolsService`). Its `turnTools(session)` reads both scopes from disk at every call, so create, update, disable, enable and delete show at the next turn.

Why the per-turn path: the host unions the `script-tools` source after the registry runtime and builds it at each turn start (`registryAgentSource` in `packages/host/src/Host.ts`). So `tools.enabled` of an agent does not hide a script tool, and no restart is needed. A name over 55 characters is not offered (the wire name is at most 64 with the prefix).

### Approval

- `tool_write` asks every call. The gate hook `builtin:script_tool_gate` also asks for `create` and `update` in every permission mode and shows the source.
- `tool_run` is a read with approval `call`: it is asked before every call, for that call only. A write tool could be granted for a whole session by its tool name, and that grant would cover every script behind `tool_run`. A read with approval `call` offers only "once". (The registry entry field `approval: "call"` carries this.)
- A native `script___<name>` tool has its own name, so a session grant covers one script only. A change of the script changes its hash, and the gate asks again when the trust record does not know the hash.
- Trust (`Trust.ts`): `create` and `update` in the user scope record the new hash at once. The project scope is never pre-trusted: the first run on a machine and each changed hash give `needs_approval`. A run that passed the gate records the hash. `delete` revokes it. `trustOf(name, projectRoot)` of the service answers `trusted`, `needs_approval` or `unknown` (no such tool).

### Collisions

`create` and `update` refuse a name that equals the name of a registered tool (an underscore read as a hyphen: `read-file` for `read_file`) or of `tool_read`, `tool_write`, `tool_run`. A script name has no underscore, so it can never read as `<server>___<tool>` of an MCP server, and the prefix `script___` keeps the native names apart.

### Not done here

The version history of a tool (`versions` kind `tool`) is not recorded: no kind is registered yet. The `Scripts` group lists `script___*` as one group; a subgroup by scope is not built.

## Skill link

A script tool and a skill can point at each other. The link is stored on both sides: `skill` in the `tool.json` of the tool, and a `tools:` list in the SKILL.md front matter. The two plugins do not import each other. They talk through two optional services: `script-tools` (`IScriptToolsService`: `createTools`, `deleteTools`, `unlinkSkill`) and `skill-writer` (`ISkillWriterService`: `create`, `remove`, `unlinkTool`, `has`). Both contracts are in `@agent-harness/agent`. Each plugin works alone when the other is not mounted.

| Action | What happens |
|---|---|
| `tool_write create` with a `skill` object (`name`, `description`, `body`, `when_to_use`) | The tool and the skill are checked first (tool input, name rules, the skill does not exist yet). The tool is written with `skill` set. Then `skill-writer.create` writes the skill with `tools: [<tool>]`. The result adds `skill: {name, scope}`. |
| The skill half fails | The tool just written is deleted and its trust revoked. The error says the tool was removed again. Nothing is left. |
| The skills plugin is not mounted | A create with `skill` (or with `manifest.skill`) is refused before anything is written. |
| `manifest.skill` as a plain string on create | It links to an existing skill of the same scope. An unknown skill is refused. The skill's own list is not changed. |
| `update` | The sealed manifest keeps the previous `skill` when the model leaves it out. |
| `delete` of a tool | The tool is removed, then `skill-writer.unlinkTool` drops it from the skill's `tools:` list. The result has a `warnings` entry that names the skill. The skill stays. |
| `skill_write` `delete` of a skill | The tools stay. `unlinkSkill` clears `skill` on each of them: the manifest is sealed again (the hash covers it), the version goes up by one and the trust is recorded again, as for an update. |
| `createTools` (called by `skill_write` with `tools`) | Creates every tool with the `skill` field set; all or nothing: when one fails, the ones made before are deleted and their trust revoked. |

The scope of the skill is the scope of the tool. A project pair is written under `<project>/.agent-harness/tools` and `<project>/.agent-harness/skills`. Each write emits `script-tools/changed`, and the skills plugin reads its folders again, so the tool is offered as `script___<name>` and the skill is listed from the next turn.

## In the lists of the app (step w4)

Context: the script tools are turn tools, not registry tools, so the app needs its own read path. The service `script-tools` has one more optional method, `list(projectRoot)`. It returns `ScriptToolListing` rows (`name`, `description`, `access`, `scope`, `skill`, `state`) for the tools that load. A project tool shadows a user tool of the same name. The host reads it with the project root of the session (`projectRootOf`), or the user scope alone when no session is given. No service, or a failing read, gives no rows.

| Method | New fields |
|---|---|
| `tools.list` | One row per script tool, named `script___<name>`, plugin `script-tools`, no MCP server, in the `scripts` group (and in custom groups that match). `enabled` is false for a disabled tool. `scope` (`user` or `project`) and `linked_skill` are set for these rows and are `null` for every other tool. |
| `skills.list`, `skills.get` | `linked_tools`: the names of the script tools whose manifest names the skill (empty for none). `scope`: the scope of the first linked tool, `null` for a skill with none. |

Bus: the event `script_tools.changed` (`EventType.ScriptToolsChanged`, host-wide, `data`: `name`, `scope`, `op`) is published when the plugin emits `script-tools/changed`, and when the `skills` registry changes (a skill written by `skill_write` links a tool; `name` and `scope` are then `null`, `op` is `skills`). Changes in one tick give one event. The app reads `tools.list` and `skills.list` again after it. Tests: `tests/host/ScriptToolsLists.test.ts`, `tests/plugins/ScriptToolsSkill.test.ts`.
