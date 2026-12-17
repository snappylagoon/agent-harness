# Script tools

Status: in progress. This page describes what is built: the tool store, the lifecycle, the trust record, the plugin with its three tools and the next-turn exposure. Later steps add the editor UI and the skill link.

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
