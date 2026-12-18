# Plugin capabilities: the same seams as core, behind declared and granted gates

<<<<<<< HEAD
Status: Proposed, 2026-12-17 (written against `dev` at `d02c217c`). w0 built: capability enum, parser, PluginTrust, GrantState and grantStep, tier table, capability_denied (docs/PLUGIN_CAPABILITIES.md). w1 built: declared capabilities and `definePlugin.capabilities`, the plugins-file `allow` list, the registry and `ctx` gates with the kernel hash-reset hook, the `plugin_grants` table with its one-writer guard, the host grant service (`PluginGrants`, second confirmation for `replace_seam`), `plugins.grants.approve|deny|revoke` and `trust` and `capabilities` on `plugins.list`; `network`, `fs`, `native` and `mcp_servers` are declared but not enforced. w2 built: the `hooks` registry and `registerHook` (kernel), `builtinHook` as the only mint of a built-in and plugin hooks on the dispatcher with order, allow as defer, fail closed, 2 s and 5 s timeouts, a budget of 50, a breaker, cancel and unmount (agent), the host wiring (`PluginHooks.ts`, `pluginHooks: false` global kill) and `hooks_observe` and `hooks_gate` enforced for hooks. w3 built: read-only host lookups for hooks (`call.lookups`: issue, issues, session, project; kernel `HookLookups.ts`, host `HookLookups.ts`; needs `hooks_observe` or `hooks_gate`, pinned to the payload's tenant and bound project, no write method; docs/PLUGIN_CAPABILITIES.md, "Host lookups"). w5 built: the kernel `ctx.pluginEvents` contract and per-plugin gate (`events_publish` unscoped, `events_subscribe:<topic>` equal-or-narrower), the host service on the transactional bus (`PluginEvents`, publish rules, host-stamped source and tenant, read-only copies), the `mayPluginReceive` table (`PluginEventAccess`) and the guard `tests/guards/PluginEventsOnlyService.test.ts`. w4 built: turnTools registry (kernel), per-turn union, owner and cleanup (host). w7 built: the bundled plugin `plugin-issue-gate` (hook `plugin:issue-gate:issue_before_delegation`, `hooks_gate` plus read lookups) with one shared table; the core entry `issueBeforeDelegationHook`, its ids, types and test were deleted, `secret_scrub` stays in core, docs and golden G62 updated (G62 is run in the final stage). The later steps are not built. Four read-only investigations fed this plan (gap analysis, trust model, safety gates, implementation path). Their file and line references were not re-checked one by one: each step starts by re-reading the code it names. The four open decisions were closed with the defaults in "Decisions" (the owner chose "use the defaults"). w8 spec only: docs/specs/2026-12-18-plugin-native-bridge-spec.md, native:<cap> refused for marketplace and self_edited, not enforced for the rest; no Tauri code. w9 specified, not built: docs/specs/2026-12-18-plugin-worker-isolation-spec.md; the plugins-file option isolation is add-only schema and `worker` is rejected until built. The host glue then moved into the plugin: see [2026-12-18-migrate-script-tools-plan.md](2026-12-18-migrate-script-tools-plan.md) (m0 to m4, m6 and m7 built; m5 deferred).
=======
Status: Proposed, 2026-12-17 (the `delegate_options` capability is built by [2026-12-18-migrate-orchestrator-review-plan.md](2026-12-18-migrate-orchestrator-review-plan.md)) (written against `dev` at `d02c217c`). w0 built: capability enum, parser, PluginTrust, GrantState and grantStep, tier table, capability_denied (docs/PLUGIN_CAPABILITIES.md). w1 built: declared capabilities and `definePlugin.capabilities`, the plugins-file `allow` list, the registry and `ctx` gates with the kernel hash-reset hook, the `plugin_grants` table with its one-writer guard, the host grant service (`PluginGrants`, second confirmation for `replace_seam`), `plugins.grants.approve|deny|revoke` and `trust` and `capabilities` on `plugins.list`; `network`, `fs`, `native` and `mcp_servers` are declared but not enforced. w2 built: the `hooks` registry and `registerHook` (kernel), `builtinHook` as the only mint of a built-in and plugin hooks on the dispatcher with order, allow as defer, fail closed, 2 s and 5 s timeouts, a budget of 50, a breaker, cancel and unmount (agent), the host wiring (`PluginHooks.ts`, `pluginHooks: false` global kill) and `hooks_observe` and `hooks_gate` enforced for hooks. w3 built: read-only host lookups for hooks (`call.lookups`: issue, issues, session, project; kernel `HookLookups.ts`, host `HookLookups.ts`; needs `hooks_observe` or `hooks_gate`, pinned to the payload's tenant and bound project, no write method; docs/PLUGIN_CAPABILITIES.md, "Host lookups"). w5 built: the kernel `ctx.pluginEvents` contract and per-plugin gate (`events_publish` unscoped, `events_subscribe:<topic>` equal-or-narrower), the host service on the transactional bus (`PluginEvents`, publish rules, host-stamped source and tenant, read-only copies), the `mayPluginReceive` table (`PluginEventAccess`) and the guard `tests/guards/PluginEventsOnlyService.test.ts`. w4 built: turnTools registry (kernel), per-turn union, owner and cleanup (host). w7 built: the bundled plugin `plugin-issue-gate` (hook `plugin:issue-gate:issue_before_delegation`, `hooks_gate` plus read lookups) with one shared table; the core entry `issueBeforeDelegationHook`, its ids, types and test were deleted, `secret_scrub` stays in core, docs and golden G62 updated (G62 is run in the final stage). The later steps are not built. Four read-only investigations fed this plan (gap analysis, trust model, safety gates, implementation path). Their file and line references were not re-checked one by one: each step starts by re-reading the code it names. The four open decisions were closed with the defaults in "Decisions" (the owner chose "use the defaults"). w8 spec only: docs/specs/2026-12-18-plugin-native-bridge-spec.md, native:<cap> refused for marketplace and self_edited, not enforced for the rest; no Tauri code. w9 specified, not built: docs/specs/2026-12-18-plugin-worker-isolation-spec.md; the plugins-file option isolation is add-only schema and `worker` is rejected until built.
>>>>>>> dev
 w6 built: the host audit trail (`PluginAudit`, `plugin.audit`), host-wide safe mode (bundled only), `plugins.kill` with the ordered kill stages, the global kill flag, `plugins.safe_mode.set` and `plugins.kill_all.set`; the hooks and turn_tools kill stages wait for w2 and w4.
## Goal

A plugin can do what core code does, through the same seams, without a special case for one feature. Every elevated seam sits behind a **capability**. A plugin **declares** the capability. The host **derives a trust tier** from where the code came from. A person **grants** the capability. The default is closed. Core keeps what it must never share (the never-list).

This plan is generic. Computer use, the code review plugin and the issue gate are users of it, not the reason for it.

## Decisions (closed with defaults)

1. **Isolation.** A `marketplace` plugin that asks for `network`, `fs` or `native` must run with `isolation: worker`. Until the worker mode exists (step w9), those capabilities are refused for `marketplace` and `self_edited` code. `bundled` and `user` code may hold them in process, and the plugin list shows "not enforced" beside each.
2. **Where grants live.** A new table `plugin_grants`, written by the host only. It is not the plugins file (that file is hand-edited and shared). One row per `(plugin_id, bundle_hash, capability)`.
3. **Second approver.** `replace_seam` (provide `storage`, `clock`, `files` and the like) needs a second, separate confirmation after the first grant, because it changes what every other plugin sees.
4. **Headless builds.** With no UI to ask, the plugins file may carry an operator `allow` list (a ceiling and a pre-approval). It is the only part of that file that touches grants. Without it, a non-bundled plugin gets no elevated capability.

## What exists today

- `definePlugin` has `name`, `inject`, `data`, `apply` (`packages/kernel/src/Plugin.ts`). It has no capability field. `data` is a declared-only statement with an ask-once rule (`needsAsk`, docs/PLUGIN_DATA.md): the model to copy.
- Ten registries (`REGISTRY_KEYS`, `packages/kernel/src/Services.ts`): `models`, `providers`, `harnesses`, `tools`, `skills`, `prompts`, `commands`, `ui`, `agents`, `projectTypes`. There is no `hooks`, `turnTools`, `notes` or `events` entry.
- Plugins are full-trust in-process code (docs/PLUGINS.md). Nothing stops one plugin from unmounting another's service.
- Hooks: `BUILTIN_HOOKS` (`packages/host/src/BuiltinHooks.ts`) is a fixed list, registered by the host. `Dispatcher.register` (`packages/agent/src/hooks/Dispatcher.ts`, near line 259) reads `builtin` from the caller's own input. Any caller can claim `builtin: true`, which skips the per-turn cap and runs first. **This is a live gap and step w2 fixes it.**
- Turn tools: browser tools and others are built in `Host.ts` each turn. `script-tools` is read by name through `root.get` (a one-off). `IToolEntry` is static and session-blind.
- Events: `host.bus()` is not a kernel service. A plugin only sees its own `ctx.data` change events (`plugin.<plugin>.<collection>.<op>`).
- Native: the Tauri command list is fixed (`src-tauri/src/lib.rs`, `generate_handler!`). A UI module has no native call.
- Trust precedents: `builtin:ui_install_gate` (a forced `ask`), marketplace `needs_trust`, the pin mismatch rule, `agentWidenings` (narrow only) and `AGENT_HARNESS_SAFE_MODE` (UI plugins only).
- Guards: `tests/guards` (ratchet, evidence gate), `PluginWritePath.test.ts` (one writer for plugin data).

## Design

### Capabilities

One `as const` object, `PluginCapability`, in `packages/kernel`, with the wire strings in snake_case. A scoped capability is `name:argument`, parsed by one function.

| Group | Capabilities |
|---|---|
| Contribute | `contribute_tools`, `contribute_skills`, `contribute_agents`, `contribute_commands`, `contribute_ui`, `contribute_prompts` |
| Intercept | `hooks_observe`, `hooks_gate` (tighten only), `turn_tools` |
| Data | `data:<collection>` (the existing `data` statement maps here), `files`, `vectors` |
| Events | `events_publish` (only `plugin.<id>.**`), `events_subscribe:<topic>` (core topics, read only) |
| Host | `native:<capability>`, `network:<host>`, `fs:<root>:read` or `:write`, `secrets:<ref>`, `mcp_servers` |
| Replace | `replace_prompt`, `replace_seam:<key>` |

Never grantable to a plugin: `approve_for_user`, `unmount_others`. They are not in the enum.

### Trust tiers

One enum, `PluginTrust`: `bundled`, `user`, `marketplace`, `self_edited`. The host derives it from the source (`bundled`, `path`, `marketplace`, `agent`) and the bundle hash. A plugin never sets it.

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

A `self_edited` plugin gets the narrower of the two rule sets. A grant for it is keyed to the bundle hash and dies when the hash changes. The agent can never grant itself anything.

The effective set is the intersection of: declared, allowed for the tier, granted (or in the operator `allow` list). Anything else is denied.

### Grant lifecycle

One discriminated union, `GrantState`, and one pure function, `grantStep(record, event)`, own the transitions.

| From | Event | To | Notes |
|---|---|---|---|
| (none) | `declared` | `requested` | `bundled` goes straight to `granted`. |
| `requested` | `approved` | `granted` | Records `granted_by`, `granted_at`, `expires_at`. |
| `requested` | `denied` | `denied` | The plugin mounts without it, or fails if it marked the capability `required`. |
| `granted` | `revoked` | `revoked` | Takes effect at once. Contributions made under it are removed. |
| `granted` | `expired` | `expired` | A clock event (the clock seam). |
| `granted` | `code_changed` | `requested` | A new bundle hash resets every non-bundled grant. |
| `denied`, `revoked`, `expired` | `declared` | `requested` | Only on a user action or a new version. |
| any | `declaration_dropped` | `revoked` | The new manifest no longer asks for it. |

A stale or duplicate event (an approval for a superseded request id, or for an old hash) does nothing. A cancelled ask stays `requested`. Defaults for expiry: `once` or `session` for high-risk capabilities, 30 days for the rest, none for `bundled`.

### Enforcement: what is a wall and what is a promise

In-process code cannot be sandboxed. The plan says so in the docs and in the plugin list.

- **Enforced** (the kernel owns the path): registry `register` calls, hooks, turn tools, events, `ctx.data`, `ctx.secrets` and seam replacement. Each plugin gets a **capability-checked `ctx`**: per-plugin proxies bound to the row id and the granted set. A use outside it throws `capability_denied` (a new `AiErrorCode`) and publishes an audit event.
- **Declared only** (until `isolation: worker`): `network`, `fs`, `native` from plugin code. The grant is a promise and an audit line. The plugin list shows "not enforced".
- **Native is different.** The plugin never calls Tauri. It calls one command, `plugin_native_call(plugin_id, capability, payload)`. The shell owns a fixed allow-list of capabilities. Each has its own consent and grant (for example a window grant for computer use). The plugin cannot widen a grant. No raw `invoke` is exposed.

### Hooks: ordering and limits

1. Only the host mints `builtin`. Plugins call `registerHook(ctx, spec)`. It strips `builtin`, forces the id prefix `plugin:<row>:` and needs `hooks_observe` or `hooks_gate`.
2. Order: built-ins, then plugin hooks in install order, then agent hooks, then run hooks.
3. A plugin gate may return `block`, `ask` or `modify`. A plugin `allow` counts as `defer`. A plugin can never turn a built-in `ask` or `block` into permission. A plugin `ask` is forced, like the install gate.
4. After a plugin `modify`, the built-in hooks run again on the new input. `builtin:secret_scrub` runs last on any output.
5. A plugin gate fails closed: a throw, timeout (2 s, hard maximum 5 s) or malformed result blocks, and the reason names the plugin. A plugin may not set `failure: open` on a guardrail event.
6. A per-plugin budget per turn (default 50), separate from the global cap (200). A plugin never uses the builtin exemption.
7. A circuit breaker disables a plugin's hooks after N consecutive failures, until a person re-enables them.
8. A cancelled turn aborts the handler and discards its verdict. A late verdict from an unmounted plugin is dropped. A retried call runs the gate again and counts again.

Hook event types and their `hook.*` records stay as in docs/HOOKS.md.

### Turn tools

A `turnTools` registry. An entry is a factory `(session, services) => tools` plus a cleanup. `Host.ts` unions the entries with the existing sources each turn, records the owner for provenance and calls the cleanup when the turn ends, is cancelled or fails. `services` is a narrow `TurnServices` facade, not the raw host. A tool not allowed for the plugin is not offered, not asked. The evidence gate covers each description (below).

### Events

A kernel `events` service on the existing transactional bus path. `publish` accepts only `plugin.<id>.**`. `subscribe` reads core topics and is limited by `mayReceive`. No second emitter and no direct state change in a sibling feature.

### Plugin text and the evidence gate

- Text a plugin adds (a prompt, a tool description, a note) is hashed at install and stored with the grant. A changed hash returns the grant to `requested`.
- A plugin may add tools. It may not replace or shadow a guarded core id (`bash_description`, `system_prompt`). Registration fails.
- Rows in `tests/guards/evidence-gate.json` stay core only, and a bundled plugin's guarded text gets a row keyed `<plugin>/<id>` with a report path, like any core text. For third-party text the benchmark rule is a project rule, not a machine check.
- Plugin text is labelled by origin. It can never grant authority or answer an ask.

### The never-list

No plugin reaches these, at any tier. The `ctx` proxy exposes no handle to them, and the guard test fails if a plugin source touches them.

- Hook dispatcher internals: `unregister`, `builtin` minting, `BUILTIN_HOOKS`, order and budget.
- The answer to an approval or an ask.
- The permission core: `Scopes`, `Permissions`, `FilePaths`, `ShellRisk`, the main-checkout block, the self-edit policy.
- Secrets internals: only `resolve(ref)` for the plugin's own declared refs.
- Other plugins' lifecycle and services.
- The trust, grant and audit stores (the host is the only writer).
- `tests/guards/`, the evidence-gate file, golden manifests, `.github/`.
- Terminals and the pty, the WebSocket Origin check, the sidecar launch.
- The supervisor, promotion and swap code.

### Safe mode, kill switch, audit

- **Safe mode.** Generalise `AGENT_HARNESS_SAFE_MODE` (today UI plugins only). With it set, or after a crash-loop flag, only `bundled` plugins mount. A CLI flag and an operator protocol method set it.
- **Per-plugin kill.** `enabled=false` on the row. Order: hooks, then turn tools, then services (`pluginStep` already serialises unmount per id).
- **Global kill.** A host flag stops all non-bundled hooks and refuses new registrations without a restart.
- **Audit.** Each grant transition, each `capability_denied` and each use of a sensitive capability (`secrets`, `native`, `network`) is an event on the bus with `{plugin, capability, tier, code_hash, actor}`. The host writes it. It is append-only and goes through the transactional path. A plugin never writes its own trail. Original and modified values are stored by hash, after the secret scrub.

### Threats this plan covers

| Threat | Control |
|---|---|
| Buggy plugin (slow or throwing gate) | Timeout, per-plugin budget, fail closed, circuit breaker |
| Plugin widening its own power | Tier set by the host, hash-keyed grants, `builtin` minted by the host, never-list |
| Agent writes a plugin | `self_edited` tier, ask on every version, `native`, `secrets` and `replace_*` refused |
| Prompt text steering the model | Origin label, no authority, evidence gate for guarded ids |
| Supply chain (unsigned marketplace) | `needs_trust`, pin and hash, trust reset on any change, worker mode for host access |
| Hostile in-process code | **Not stopped** in process. Worker mode (w9) is the only real boundary. |

## Steps

Each step is one observable behaviour, with tests and docs. Prefix `w`.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| w0 | Capability enum, parser, `PluginTrust`, `GrantState` reducer and its transition table, the spec page `docs/PLUGIN_CAPABILITIES.md` | `core`, `kernel` | Table tests for the reducer and the parser | S | none |
| w1 | Allow-list: `definePlugin({ capabilities })`, the `plugin_grants` table (host only writer), `plugins.list` shows declared, granted and "not enforced", the closed default, the install `ask`, the operator `allow` list | `kernel`, `storage`, `protocol`, `host` | Refusal table, default-closed guard, grant reset on a new hash, stale event no-op | M | w0 |
| w2 | `hooks` registry and the `builtin` fix: `registerHook`, ordering, tighten-only, fail closed, budget, breaker, removal on unmount | `kernel`, `agent`, `host`, `core` | Dispatch table on the fake agent, unmount test, protected-id test, a guard against `builtin: true` outside the host | M | w1 |
| w3 | Read-only host lookups for hooks (issues, session, project) through the `ctx` proxy | `host`, `kernel` | Refuses-undeclared test, tenant scope test | S | w2 |
| w4 | `turnTools` registry with offer, withdraw and cleanup | `host`, `kernel`, `core` | Per-turn table, cancel and failure cleanup, not-allowed means not offered | L | w1, w2 |
| w5 | `events` service: scoped publish, read-only subscribe | `event-bus`, `kernel`, `host` | `mayReceive` table, `EventCoverage`, rolled-back publish leaves nothing | M | w1 |
| w6 | Audit events and the safe mode and kill switches | `host`, `kernel`, `protocol` | Safe mode mounts bundled only, kill order, audit written by the host only | M | w1 |
| w7 | Proof: move `issue_before_delegation` into a bundled plugin on w1 to w3, run one table against both, then delete the core entry and its test lines | `host`, `plugin-*`, `config` | G62 golden stays green | M | w2, w3 |
| w8 | Native bridge: `plugin_native_call` over a fixed allow-list. Spec first. | `protocol`, `src-tauri` | Spec review, then a capability and consent table | L | w1, w4 |
| w9 | `isolation: worker`: the plugin runs behind an RPC `ctx`. Unlocks `network`, `fs`, `native` for `marketplace`. | `kernel`, `host` | Worker proof in the packaged app (`BUNDLED_MODULES`, `WORKERS`) | L | w1 |
| w10 | Docs, the skill `agha-add-plugin-hook`, golden step, a sample plugin on hook, turn tool and data together | `docs`, `scripts` | Fake mode in `tests/e2e`, live step | M | w2 to w5 |

First build: w0 to w2, then w7 as the proof. `secret_scrub` stays in core as a second proof only: a plugin may add a second scrubber and may never replace it.

## Tests and guards

- Fast tier: tables for the parser, the grant reducer, the dispatch order, fail closed, budget and breaker, the default-closed rule.
- Live tier: G62 after w7, and the sample plugin in w10.
- App tier: a plugin hook runs from `BUNDLED_MODULES` in the packaged sidecar (G50 and G51 style).
- New guards in `tests/guards`: no `builtin:` id or `builtin: true` outside the host; a plugin cannot unregister a core hook; the capability default is closed; a plugin source cannot import the never-list modules; every shipped plugin is in `BUNDLED_MODULES`; `capability_denied` and the capability strings have one home.

## Packaged-app risks

- A plugin module needs a row in `BUNDLED_MODULES` and in `config/plugins.desktop.yaml`, or it does not mount.
- Plugin options are plain data. Pass an instance as `{ source: () => value }`.
- Keep `@agent-harness/*` external in plugin bundles, so there is one shared instance.
- User-installed plugin code on file rows uses the loader path, which differs in the bundle. Prove it with a temp-folder proof, as for `BundledGrepProof`.
- A worker or child process needs a `WORKERS` row and `windowsHide: true`.

## Risks the build must keep visible

1. A grant is a control, not a sandbox, until w9. The docs and the plugin list must say so.
2. A hook seam weakens a fail-closed path if the order rules are wrong. Test that a plugin `allow` never beats a built-in `ask`.
3. The `plugin_grants` table is a new trust store. Only the host writes it. Add a one-writer guard like `PluginWritePath.test.ts`.
4. A public plugin API must stay stable. Mark each seam add-only.

## Out of scope

- Tablet and mobile UI for the grant screens.
- Signing for the marketplace (a separate item; this plan only resets trust on a change).
- Making computer use a plugin. It becomes possible after w4 and w8. Its own plan decides core or plugin.

## Open questions

1. Does a plugin that imports a sibling plugin package inherit its capabilities? This plan says no: capabilities are checked at the `ctx` boundary, not by import.
2. Can a benchmark report unlock `replace_prompt` for a `self_edited` plugin? This plan says no for now.
3. What is the grammar of `fs:<root>`? Reuse the `FilePaths` guard and its `outside_root` logic, or write a new one?
4. How long does a `session`-scoped grant live when a session is archived?
