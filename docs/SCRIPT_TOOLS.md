# Script tools

Status: in progress. This page describes what is built. Later steps add the runner, the tool plugin and the agent tools.

## Tool store (step s1, library only)

The package `packages/plugin-script-tools` is a library. It registers no plugin and no tool yet.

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
