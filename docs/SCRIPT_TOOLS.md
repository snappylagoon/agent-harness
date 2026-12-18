# Script tools

Status: built (steps s0, s1, w2, w3, w4 and this page). The live proof is in [the report](specs/reports/2026-12-17-script-tools-descriptions.md).

Live proof: `bun scripts/ScriptToolsLive.ts --bundle-only` proves the compiled host mounts the plugin (passed); `bun scripts/ScriptToolsLive.ts` is the opt-in live scenario in Edge with `pc-aws-sso` / `root-dev` (not completed: the SSO token was expired; see the report).

Context: a workspace needs small tools that the model can write and reuse. This page says what a script tool is, where it lives, how it runs, who approves it and what it cannot promise. Sections after "Overview" describe each part in detail.

## Overview

A **script tool** is a script (bash, Python or TypeScript) with a manifest. The model writes it with `tool_write`. The person approves the write. After that, the tool runs with `tool_run`, and it is offered as the native tool `script___<name>` from the next turn. A script tool can be paired with a skill that explains when to use it (see "Skill link").

### Scopes

| Scope | Folder | Trust |
|---|---|---|
| `user` | `<app data>/tools` | Trusted by its creation |
| `project` (the workspace) | `<workspace>/.agent-harness/tools` | Untrusted on a new machine; the first run and each changed hash ask the person |

A project tool of the same name shadows the user tool.

### The manifest

`tool.json` is a wire object (snake_case keys). The fields are in "Manifest fields". The model gives `description`, `interpreter`, `args_schema`, `permissions` and optionally `entry`, `timeout_seconds`, `env` and `skill`. The plugin adds `name`, `version`, `sha256`, `created_by` and `created_at`. Limits: entry 256 KiB, manifest 64 KiB, description 1 024 characters, name 64 characters, timeout 1 to 600 seconds (30 by default).

### The run contract

The script reads one JSON object on stdin: the arguments, already checked against `args_schema`. It writes one JSON envelope on stdout: `{"ok": true, "text": "...", "files": []}` (`files` is optional). Other stdout is returned as raw text and marked unstructured. A non-zero exit is a failure with the tail of stderr. The working folder is the workspace when the session has one, else the tool folder. The script sees only the environment variables named in `env`, plus the minimal set of [the runner](SCRIPT_RUNNER.md).

Bash (`run.sh`):

```bash
#!/usr/bin/env bash
set -eu
input="$(cat)"
name="$(printf '%s' "$input" | sed -n 's/.*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
printf '{"ok":true,"text":"Hello, %s"}' "${name:-world}"
```

Python (`run.py`):

```python
import json, sys
args = json.load(sys.stdin)
name = args.get("name", "world")
print(json.dumps({"ok": True, "text": f"Hello, {name}"}))
```

TypeScript (the file `run` with the extension ts, run by Bun):

```ts
const args = JSON.parse(await Bun.stdin.text()) as { name?: string };
const name = args.name ?? "world";
console.log(JSON.stringify({ ok: true, text: `Hello, ${name}` }));
```

### Runtimes and what is promised per platform

| Interpreter | Linux and macOS | Windows |
|---|---|---|
| `typescript` | Bun: the app's own Bun, `bun` on the PATH, or the compiled host as Bun | the same |
| `bash` | `bash`, else `sh` | Git Bash only (Git for Windows); never PowerShell |
| `python` | `uv`, `python3`, `python` (Python 3 only) | `uv`, `python3`, `python`, `py -3` (the Microsoft Store stub is refused) |

TypeScript works on every platform with no install. Bash on Windows and Python anywhere need the interpreter installed. When it is missing, the run ends with `runtime_missing` and a message that says what to install. Nothing falls back to another interpreter. Details: [SCRIPT_RUNNER.md](SCRIPT_RUNNER.md).

### Approval and trust

`tool_write` asks the person on every call and shows the source. `tool_run` asks before every call. A project tool that is new to the machine, or whose hash changed, asks again. See "Approval" and "Trust" below.

### Hot reload and groups

No restart is needed. Create, update, disable, enable and delete show at the next turn ("Next-turn exposure"). The app lists update at once through the event `script_tools.changed`. In tool groups, every `script___<name>` tool is in the `scripts` group ([TOOL_GROUPS.md](TOOL_GROUPS.md)).

### The pair with skills

`tool_write create` can take a `skill` object and write the paired skill in the same call, all or nothing. `skill_write` can take `tools` and do the same from the other side. The internal skill `agha-add-tool` tells an agent how. See "Skill link".

### The shared runner

Script tools and automation use one engine, `@agent-harness/script-runner`: the same interpreter search, the same limits, the same environment allow-list, `windowsHide` on every child. See [SCRIPT_RUNNER.md](SCRIPT_RUNNER.md) and [AUTOMATION.md](AUTOMATION.md).

### Honest limits

- A script runs with the rights of the person who runs the app. It can read and write the files the person can, and use the network. The `permissions` field (`access`, `network`) is a label for the approval prompt and the group of the tool. It is not a sandbox.
- The environment allow-list and the timeout limit accidents. They do not stop a script that is written to cause harm.
- The protection is the person's approval, the hash of the files and the trust record. Read the source in the approval prompt.
- A project tool arrives with a repository. Treat it as code from that repository.
- Isolation of scripts (a sandbox) is not built.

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

Every `active` tool is also offered as the native tool `script___<name>`, with its own description, its `args_schema` as input schema and the access of its manifest. The plugin offers them through `registerTurnTools` (capability `turn_tools`, `TurnToolsEntry.ts`), and only while its gate hook is registered: no gate, no script tools. The factory reads both scopes from disk at every turn start, so create, update, disable, enable and delete show at the next turn.

Why the per-turn path: the host builds the plugin turn tools at each turn start (`pluginTurnTools` in `packages/host/src/PluginTurnTools.ts`), so no restart is needed. An agent with a narrow `tools.enabled` list does not get the `script___` tools (`tools.list` shows them with `enabled: false`). A name over 55 characters is not offered (the wire name is at most 64 with the prefix).

### Approval and trust

`tool_write` asks the person on every call and shows the source. `tool_run` asks before every call. A project tool that is new to the machine, or whose hash changed, asks again. See "Approval" and "Trust" below.

### Hot reload and groups

No restart is needed. Create, update, disable, enable and delete show at the next turn ("Next-turn exposure"). The app lists update at once through the event `script_tools.changed`. In tool groups, every `script___<name>` tool is in the `scripts` group ([TOOL_GROUPS.md](TOOL_GROUPS.md)).

### The pair with skills

`tool_write create` can take a `skill` object and write the paired skill in the same call, all or nothing. `skill_write` can take `tools` and do the same from the other side. The internal skill `agha-add-tool` tells an agent how. See "Skill link".

### The shared runner

Script tools and automation use one engine, `@agent-harness/script-runner`: the same interpreter search, the same limits, the same environment allow-list, `windowsHide` on every child. See [SCRIPT_RUNNER.md](SCRIPT_RUNNER.md) and [AUTOMATION.md](AUTOMATION.md).

### Honest limits

- A script runs with the rights of the person who runs the app. It can read and write the files the person can, and use the network. The `permissions` field (`access`, `network`) is a label for the approval prompt and the group of the tool. It is not a sandbox.
- The environment allow-list and the timeout limit accidents. They do not stop a script that is written to cause harm.
- The protection is the person's approval, the hash of the files and the trust record. Read the source in the approval prompt.
- A project tool arrives with a repository. Treat it as code from that repository.
- Isolation of scripts (a sandbox) is not built.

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

Why the per-turn path: the host unions the `script-tools` source after the registry runtime and builds it at each turn start (`registryAgentSource` in `packages/host/src/Host.ts`). So a narrow `tools.enabled` of an agent hides the `script___` tools (they pass the same filter as every plugged tool), and no restart is needed. A name over 55 characters is not offered (the wire name is at most 64 with the prefix).

### Approval

- `tool_write` asks every call. The gate hook `builtin:script_tool_gate` also asks for `create` and `update` in every permission mode and shows the source.
- `tool_run` is a read with approval `call`: it is asked before every call, for that call only. A write tool could be granted for a whole session by its tool name, and that grant would cover every script behind `tool_run`. A read with approval `call` offers only "once". (The registry entry field `approval: "call"` carries this.)
- A native `script___<name>` tool has its own name, so a session grant covers one script only. A change of the script changes its hash, and the gate asks again when the trust record does not know the hash.
- Trust (`Trust.ts`): `create` and `update` in the user scope record the new hash at once. The project scope is never pre-trusted: the first run on a machine and each changed hash give `needs_approval`. A run that passed the gate records the hash. `delete` revokes it. `trustOf(name, projectRoot)` of the service answers `trusted`, `needs_approval` or `unknown` (no such tool).

### Collisions

`create` and `update` refuse a name that equals the name of a registered tool (an underscore read as a hyphen: `file-read` for `file_read`) or of `tool_read`, `tool_write`, `tool_run`. A script name has no underscore, so it can never read as `<server>___<tool>` of an MCP server, and the prefix `script___` keeps the native names apart.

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

Context: the script tools are turn tools, not registry tools, so the lists read the `list(query)` of the plugin's `turn_tools` entry (see "Listing without a turn" in PLUGIN_CAPABILITIES.md); the host has no by-name read of the plugin. The query is `{ sessionId }` (the user scope plus the project of the session), or, when no session is given (the settings screens have none), `{ projectRoots }` (the user scope plus the project scope of every project the caller can list through `listProjects`; a failing project list asks `{ projectRoot: null }`). The rows are `script___<name>` with `description`, `access`, `scope`, `skill` and `state` for the tools that load; a disabled tool is listed with its state. A project tool shadows a user tool of the same name; for a name two projects share, the first project listed keeps it; rows are sorted by name. So the Tools tab shows project tools with the `workspace` badge. There is no wire change. A failing `list` gives no rows.

| Method | New fields |
|---|---|
| `tools.list` | One row per script tool, named `script___<name>`, plugin `script-tools`, no MCP server, in the `scripts` group (and in custom groups that match). `enabled` is false for a disabled tool and for a name that a narrow `tools.enabled` of the session leaves out. `scope` (`user` or `project`) and `linked_skill` are set for these rows and are `null` for every other tool. |
| `skills.list`, `skills.get` | `linked_tools`: the bare names (without the `script___` prefix) of the script tools whose manifest names the skill (empty for none). `scope`: the scope of the first linked tool, `null` for a skill with none. |

Bus: the event `script_tools.changed` (`EventType.ScriptToolsChanged`, host-wide, `data`: `name`, `scope`, `op`) is published when the plugin emits `script-tools/changed`, and when the `skills` registry changes (a skill written by `skill_write` links a tool; `name` and `scope` are then `null`, `op` is `skills`). Changes in one tick give one event. The app reads `tools.list` and `skills.list` again after it. Tests: `tests/host/ScriptToolsLists.test.ts`, `tests/plugins/ScriptToolsSkill.test.ts`.
