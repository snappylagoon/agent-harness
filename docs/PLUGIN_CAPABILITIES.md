# Plugin capabilities

Status: Partly built. Step w0 is built: the capability enum and parser, the trust tiers, the grant reducer and the error code. Nothing is enforced yet. Steps w1 to w10 are planned. See `specs/2026-12-17-plugin-capabilities-plan.md`.

## Purpose

A plugin can reach the same seams as core code. Every elevated seam sits behind a **capability**. A plugin **declares** a capability. The host **derives a trust tier** from where the code came from. A person **grants** the capability.

The default is closed. A plugin with no grant gets no elevated capability. A `bundled` plugin gets its grants automatically.

## Capabilities

The enum is `PluginCapability` in `packages/kernel/src/Capabilities.ts`. The wire strings are snake_case. They have one home: that file.

| Group | Wire strings |
|---|---|
| Contribute | `contribute_tools`, `contribute_skills`, `contribute_agents`, `contribute_commands`, `contribute_ui`, `contribute_prompts` |
| Intercept | `hooks_observe`, `hooks_gate`, `turn_tools` |
| Data | `data`, `files`, `vectors` |
| Events | `events_publish`, `events_subscribe` |
| Host | `native`, `network`, `fs`, `secrets`, `mcp_servers` |
| Replace | `replace_prompt`, `replace_seam` |

A scoped capability has the form `name:argument`. The scoped forms are:

- `data:<collection>`
- `events_subscribe:<topic>`
- `native:<capability>`
- `network:<host>`
- `fs:<root>:read` or `fs:<root>:write`
- `secrets:<ref>`
- `replace_seam:<key>`

### Parser rules

`parseCapability` in `packages/kernel/src/Capabilities.ts` is the one parse function. It reads a string and returns a name and an optional argument. It refuses an unknown name. It refuses a scope on a name that takes none. It refuses an `fs` scope that does not end in `:read` or `:write`.

`approve_for_user` and `unmount_others` are never grantable. They are not in the enum, so the parser refuses them.

## Trust tiers

The enum is `PluginTrust` in `packages/kernel/src/Trust.ts`: `bundled`, `user`, `marketplace`, `self_edited`.

The host derives the tier from the source and the bundle hash with `trustFromSource`. The source is `bundled`, `path`, `marketplace` or `agent`. A plugin never sets its own tier.

| Capability | bundled | user | marketplace | self_edited |
|---|---|---|---|---|
| `contribute_*` | auto | ask once | ask once | ask each version |
| `hooks_observe`, `hooks_gate`, `turn_tools` | auto | ask | ask | ask |
| `data`, `files`, `vectors` | auto | ask | ask | ask |
| `events_*` | auto | ask | ask | ask |
| `network`, `fs` | auto | ask, with host or root | worker only (w9) | refused outside its worktree |
| `native`, `secrets`, `mcp_servers` | auto | ask, shown as high risk | worker only (w9), plus operator allow | refused |
| `replace_prompt` | auto | ask | operator allow | refused (evidence gate) |
| `replace_seam` | auto | ask, then a second confirmation | operator allow, plus a second confirmation | refused |

A `self_edited` plugin gets the narrower of the two rule sets. Its grant is keyed to the bundle hash. The grant ends when the hash changes. The agent can never grant itself anything.

### Effective set

The effective set is the intersection of three sets:

1. What the plugin declared.
2. What the tier allows.
3. What a person granted, or what the operator `allow` list names.

Anything else is denied.

## Grant lifecycle

`GrantState` is a discriminated union. Its statuses are `requested`, `granted`, `denied`, `revoked` and `expired`. `grantStep(record, event)` in `packages/kernel/src/Grants.ts` is the single owner of the transitions. It is a pure function.

| From | Event | To | Notes |
|---|---|---|---|
| (none) | `declared` | `requested` | `bundled` goes straight to `granted`. |
| `requested` | `approved` | `granted` | Records `granted_by`, `granted_at`, `expires_at`. |
| `requested` | `denied` | `denied` | The plugin mounts without it, or fails if it marked the capability `required`. |
| `granted` | `revoked` | `revoked` | Takes effect at once. Contributions made under it are removed. |
| `granted` | `expired` | `expired` | A clock event. |
| `granted` | `code_changed` | `requested` | A new bundle hash resets every non-bundled grant. |
| `denied`, `revoked`, `expired` | `declared` | `requested` | Only on a user action or a new version. |
| any | `declaration_dropped` | `revoked` | The new manifest no longer asks for it. |

A stale or duplicate event does nothing. Examples are an approval for a superseded request id, or for an old hash. `grantStep` returns the record unchanged. A cancelled ask stays `requested`.

Default expiry: `once` or `session` for high-risk capabilities, 30 days for the rest, none for `bundled`.

## Error code

`capability_denied` is `AiErrorCode.CapabilityDenied` in `packages/core/src/ErrorCodes.ts`. A use of a capability outside the effective set will throw it. Nothing throws it yet (see w1).

## Enforced and promised

In-process code cannot be sandboxed. Planned enforcement (w1 and later):

- **Enforced:** registry `register` calls, hooks, turn tools, events, `ctx.data`, `ctx.secrets` and seam replacement. Each plugin gets a capability-checked `ctx`.
- **Promise only**, until `isolation: worker` (w9): `network`, `fs` and `native` from plugin code. The grant is a promise and an audit line.
- **Native** goes through one host command with a fixed allow-list (w8, spec only).

## The never-list

No plugin reaches these, at any tier:

- Hook dispatcher internals: `unregister`, `builtin` minting, `BUILTIN_HOOKS`, order and budget.
- The answer to an approval or an ask.
- The permission core: `Scopes`, `Permissions`, `FilePaths`, `ShellRisk`, the main-checkout block, the self-edit policy.
- Secrets internals: only `resolve(ref)` for the plugin's own declared refs.
- Other plugins' lifecycle and services.
- The trust, grant and audit stores. The host is the only writer.
- `tests/guards/`, the evidence-gate file, golden manifests and `.github/`.
- Terminals and the pty, the WebSocket Origin check and the sidecar launch.
- The supervisor, promotion and swap code.

## Status

- w0 built: types, parser, `PluginTrust`, `GrantState`, `grantStep`, the tier table and `capability_denied`. No enforcement yet.
- w1 to w10 planned: see the plan.

See also [PLUGINS.md](PLUGINS.md), [HOOKS.md](HOOKS.md) and [PLUGIN_DATA.md](PLUGIN_DATA.md).
