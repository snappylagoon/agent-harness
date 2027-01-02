# Plugin capabilities

Status: Partly built. Steps w0 to w7 and w10 are built, except w8 (the native bridge, spec only) and w9 (worker isolation, spec only). The live run of w10 (s9) is written and not run. The foundation fixes f0 to f8 are built (`specs/2026-12-18-plugin-foundation-fixes-plan.md`). `network`, `fs`, `native` and `mcp_servers` are declared only: no code path checks them. See `specs/2026-12-17-plugin-capabilities-plan.md`.

## Purpose

A plugin can reach the same seams as core code. Every elevated seam sits behind a **capability**. A plugin **declares** a capability. The host **derives a trust tier** from where the code came from. A person **grants** the capability.

The default is closed. A plugin with no grant gets no elevated capability. A `bundled` plugin gets its grants automatically.

## Capabilities

The enum is `PluginCapability` in `packages/core/kernel/src/Capabilities.ts`. The wire strings are snake_case. They have one home: that file.

| Group | Wire strings |
|---|---|
| Contribute | `contribute_tools`, `contribute_skills`, `contribute_agents`, `contribute_commands`, `contribute_ui`, `contribute_prompts` |
| Intercept | `hooks_observe`, `hooks_gate`, `turn_tools`, `delegate_options` |
| Data | `data`, `files`, `vectors` |
| Events | `events_publish`, `events_subscribe` |
| Host | `native`, `network`, `fs`, `secrets`, `mcp_servers`, `browser_automation`, `computer_automation` |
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

`parseCapability` in `packages/core/kernel/src/Capabilities.ts` is the one parse function. It reads a string and returns a name and an optional argument. It refuses an unknown name. It refuses a scope on a name that takes none. It refuses an `fs` scope that does not end in `:read` or `:write`.

`approve_for_user` and `unmount_others` are never grantable. They are not in the enum, so the parser refuses them.

## Trust tiers

The enum is `PluginTrust` in `packages/core/kernel/src/Trust.ts`: `bundled`, `user`, `marketplace`, `self_edited`.

The kernel derives the tier from the row source with `trustFromSource`. The source is `bundled`, `path`, `marketplace` or `agent`. A plugin never sets its own tier.

| Capability | bundled | user | marketplace | self_edited |
|---|---|---|---|---|
| `contribute_*` | auto | ask once | ask once | ask each version |
| `hooks_observe`, `hooks_gate`, `turn_tools` | auto | ask | ask | ask |
| `delegate_options` | auto | ask | ask | ask |
| `data`, `files`, `vectors` | auto | ask | ask | ask |
| `events_*` | auto | ask | ask | ask |
| `network`, `fs` | auto | ask, with host or root | worker only (w9) | refused outside its worktree |
| `native`, `secrets`, `mcp_servers`, `browser_automation`, `computer_automation` | auto | ask, shown as high risk | worker only (w9), plus operator allow | refused |
| `invoke_models`, `spawn_delegates` | auto for Council | refused | refused | refused |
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

`GrantState` is a discriminated union. Its statuses are `requested`, `granted`, `denied`, `revoked` and `expired`. `grantStep(record, event)` in `packages/core/kernel/src/Grants.ts` is the single owner of the transitions. It is a pure function.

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

`capability_denied` is `AiErrorCode.CapabilityDenied` in `packages/core/src/ErrorCodes.ts`. A use of a capability outside the effective set throws it (w1: the registry gates and the guarded `ctx`). The kernel also tells the host through `onCapabilityDenied`. The host records each denial as a `plugin.audit` event (`config:admin` scope). A person reads the trail through the method `plugins.audit.list`: rows `{ plugin, capability, tier, kind, at }`, with no payload. See "Audit, safe mode and kill (w6)".

## Grants in the host (w1)

The kernel never imports storage. It reads grants through `IGrantSource`; the host supplies `PluginGrants` (`packages/host/src/PluginGrants.ts`), backed by the `plugin_grants` table (one row per plugin, bundle hash and capability wire string). It is the only caller of the repository writer `applyGrant`. It keeps the records in memory, because the kernel asks synchronously, and writes each change through, in order. A stale write (an old request id) is not applied.

- **A declared capability is a request.** A plugin's `capabilities` field and its `data` declaration give the wire strings. The first use of one is its `declared` event: a non-bundled plugin starts `requested`; a bundled plugin is granted by the host (`granted_by = bundled`, no expiry). A capability the tier refuses now (`isRefusedNow`, for example `network`, `fs` or `native` for a marketplace plugin) gets no record and has no way to be approved.
- **Default closed.** The effective set is declared, allowed for the tier, and granted or in the operator allow list. A plugin with no grant holds nothing elevated.
- **Operator allow.** The plugins file takes `allow: { <plugin id>: [capability, ...] }`. It is a ceiling and a pre-approval at once; the list shows its entries as `granted`.
- **A new bundle hash** (code changed, `code_changed`) returns the non-bundled grants of the old hash to `requested`. The old rows are purged. A bundled grant stays.
- **Expiry** uses `defaultExpiry` and the host clock. `once` and `session` are time boxes (1 hour and 12 hours) until the ask UI (w2) tracks use. `get` turns a grant past its expiry into `expired`.
- **Declaration dropped.** A recorded capability the plugin no longer declares is revoked.
- **At start** the host reads the stored records, then remounts the plugins that hold a grant (they mounted before the storage was read).
- **Second confirmation.** A `replace_seam` grant needs two approvals with two different `confirmation_id` values (`confirmStep`). After the first it stays `requested` with `needs_second`. The first id is kept in memory only: a restart loses it, which is the safe side. The same id twice counts once.

A person acts through three methods, scope `config:admin`: `plugins.grants.approve` (`id`, `capability`, optional `confirmation_id` and `expiry`), `plugins.grants.deny` and `plugins.grants.revoke`. They refuse a service caller (the agent is never a person) and are not part of the plugin `ctx`. After an approval or a revoke the plugin is remounted, so the change is in force. The ask UI that calls them is w2.

### `plugins.list`

A row of a plugin that declares `browser_automation` or `computer_automation` also has `native: { kind, available, reason? }`: the host derives it from the capability and from whether the controller of that kind is bound now (`reason` is `no_controller`, or for computer use `os` or `elevated_host`). A plugin never sets it. Settings > Extensions shows it as one line on the row (docs/specs/2026-12-18-native-half-plan.md).
Each row has the manifest facts: `title`, `description` (at most 120 characters), `category`, `author`, `repo` and `experimental`. The host reads `plugin.json` in the plugin package folder; without it, `package.json`; without both, it shows the id as `title`, an empty `description`, category `other`, no author, no repo and `experimental` false. Each row also has `kind`: `core` for the `bundled` tier, `community` for every other tier. The kernel derives it with `pluginKind(trust)`. A plugin never sets its kind.

Each row also has `trust` (`bundled`, `user`, `marketplace`, `self_edited`) and `capabilities`: one entry per declared capability, `{ capability, state, enforced, needs_second }`. `state` is `granted`, `requested`, `denied`, `revoked`, `expired` or `refused`; only `granted` is in force. `enforced` is false for `network`, `fs`, `native` and `mcp_servers` (`ENFORCED_CAPABILITIES` in the kernel): no code path checks them yet, so a grant of them changes nothing.

A plugins row has an optional `source` (`marketplace` or `agent`, `RowSource` in the kernel) that the host sets. The kernel derives the tier with `trustFromSource`: `marketplace` gives `marketplace`, `agent` gives `self_edited`. With no `source`, a module in the program map or a package is `bundled` and a path is `user`. A file row cannot claim `bundled`. The host builds the `marketplace` rows of enabled community installs (`marketplaceRows`, docs/PLUGINS.md, "Community plugins"): at boot, and live after an install, an enable, an update or a removal. They are mounted only while the community gate is `allowed` and neither safe mode nor the global kill is on. The host code that builds a row from an agent self-edit does not exist yet: the row field is the contract, and `plugins.list` shows the tier the kernel snapshot carries.

## Hooks (w2)

`hooks_observe` and `hooks_gate` are enforced. A plugin registers a hook with `registerHook` into the `hooks` registry; the registry gate needs `hooks_gate` for a gate and `hooks_observe` or `hooks_gate` for an observer, and throws `capability_denied` otherwise (default closed: no grant, nothing registered). A bundled plugin is granted a capability only when it declares it. The host runs plugin hooks after the built-ins with the limits of docs/HOOKS.md ("Plugin hooks"): the id prefix `plugin:<row>:`, allow counts as defer, fail closed, 2 s and 5 s timeouts, 50 invocations per turn, a breaker, removal on unmount. Only the host mints a built-in (`builtinHook`). `createHost({ pluginHooks: false })` is the global kill.

## Host lookups (w3)

A plugin hook may read the host through `call.lookups` (the second argument of its handler): `getIssue(number)`, `listIssues({ status?, limit? })`, `getSession()` and `getProject()`. The kernel contract is `packages/core/kernel/src/HookLookups.ts` (names in `HostLookup`), the host source is `packages/host/src/HookLookups.ts`. There is no capability of its own: a lookup is part of hooks, so each call needs `hooks_observe` or `hooks_gate` and throws `capability_denied` (audited through `onCapabilityDenied`) otherwise. The check runs at each call, so a revoke acts at once. A lookup names no tenant, session or project: the host takes the tenant and the session from the hook payload, answers only when the tenant is the host's own, and reads only the project bound to that session. Another tenant, an unknown session or an unbound session gives `null` or an empty list, never other rows. The answers are plain views (`id`, `number`, `title`, `status`, `body`; session `id`, `title`, `projectId`; project `id`, `name`), with no entity or storage handle. Writes are not offered: the object has no write method. A future write needs its own method and an explicit `access: write` grant. Tests: `tests/kernel/HookLookups.test.ts`, `tests/host/PluginHookLookups.test.ts`.

## Turn tools (w4)

`turn_tools` is enforced. A plugin registers per-turn tools with `registerTurnTools(ctx, { id, factory })` into the `turnTools` registry; the id is forced to `plugin:<row>:<id>` and the registry gate throws `capability_denied` without a `turn_tools` grant (default closed: `contribute_tools` does not suffice). The factory runs at the start of each turn with `(session, services, signal)` and returns `{ tools, cleanup? }` or nothing. `TurnServices` is the never-list boundary: `sessionId`, `turnId`, `signal` and `log(message)` only, no host, kernel root, dispatcher or approval answers. The entries go when the plugin unmounts.

In the host (`packages/host/src/PluginTurnTools.ts`, wired in `registryAgentSource`) the turn tools are one more source of the turn's tool union, built again at each turn start:

- **Per turn, in install order.** The factory of each `turnTools` row runs when the turn starts. The owner must be live, declare `turn_tools` and, under the global kill (`pluginHooks: false`), be bundled; otherwise the entry is skipped and the factory is not called. A grant revoked later remounts the plugin, so its entries leave the registry and the next turn does not offer them. The grant is also checked at each call: after a revoke, an unmount or an expiry, the next call of the same turn fails with `capability_denied` and does not reach the plugin runtime.
- **Narrow services.** The factory gets `TurnServices` only (session id, turn id, an abort signal, a log line), never the host or the kernel root.
- **Fail closed.** A factory that throws or takes longer than 2 s (hard maximum 5 s) offers nothing for that turn; the reason is logged as `plugin:<id>` and the turn does not fail.
- **Not allowed means not offered.** A tool with an empty name, or a name that a core tool, another source or an earlier plugin already has, is dropped before the union (it never shadows a core id and never makes the union throw).
- **Provenance.** The host keeps the owner of each plugin tool of a session's latest turn: `host.toolOwner(sessionId, toolName)` gives the plugin id.
- **Listing without a turn.** A turn-tools entry may give `list(query)` (`{ sessionId }`, `{ projectRoot }` or, for the settings screens, `{ projectRoots }`: the roots of the projects the caller can list) returning rows `{ name, description, access, scope?, skill?, state? }`. `tools.list` shows the rows of each live `turn_tools` owner (never twice, never shadowing a core or browser tool; a `state` other than `active` shows the tool off), and `skills.list` derives `linked_tools` from the `skill` of a row. A `list` that throws or rejects gives no rows and is logged; the call never fails. After the union, the plugged tools are filtered by the agent's `tools.enabled` (null: all): a name not in it is not offered and its call is refused as an unknown tool.
- **Cleanup once.** The plugin runtime's `aclose` aborts the services signal and runs every `cleanup` once (each guarded), then closes the plugin runtimes. Each cleanup and each runtime close is bounded at 5 s; a timeout is logged as `plugin:<id>` and never holds the end of the turn. The agent closes its turn tools at turn end, on cancel and on failure, and `registryAgentSource` closes them too when building the agent fails.

## Enforced and promised

In-process code cannot be sandboxed. Enforcement today:

- **Enforced:** registry `register` calls, hooks, turn tools, events, `ctx.data`, `ctx.secrets` and seam replacement. Each plugin gets a capability-checked `ctx`.
- **Promise only**, until `isolation: worker` (w9): `network`, `fs` and `native` from plugin code. The grant is a promise and an audit line.
- **Native** goes through one host command with a fixed allow-list (w8, spec only): see Native bridge below.

### Isolation: worker (not built, refused)

A plugins-file row may later say `isolation: worker`: the module runs in a Bun Worker and its `ctx` is an RPC proxy to the host, so `network`, `fs` and `native` are enforced. It is specified in [the spec](specs/2026-12-18-plugin-worker-isolation-spec.md) and not built. Today the plugins-file schema accepts `isolation: process` (the default) and `isolation: worker`, but the parser refuses a `worker` row with an error (`WORKER_ISOLATION_NOT_BUILT_MESSAGE` in `packages/core/kernel/src/Config.ts`) until w9 is built. The plugin never runs in a worker.

## Events (w5)

A plugin reaches the bus only through `ctx.pluginEvents` (docs/EVENT_BUS.md, "Plugin events service"). Default closed: with no grant, `publish` and `subscribe` throw `capability_denied`.

- **`events_publish`** is unscoped. The plugin publishes `plugin.<own id>.**` only, with source `plugin:<id>` and the host tenant stamped by the host. A wildcard, a reserved id and the shape of a plugin data wake are refused.
- **`events_subscribe:<topic>`** takes one topic per grant (`events_subscribe:turn.*` and `events_subscribe:session.*` are two grants). A requested topic must be equal to or narrower than one granted topic. A grant is never widened to "any topic".
- **Deny list.** Whatever the grant, a plugin is never told `external.*`, a per-person type (`notification.*`, `approval.*`, the self-edit approval pair) or an event of another tenant. Another plugin's `plugin.<other>.**` needs a topic that names it.
- **Read only.** The handler gets a frozen copy of the event, never a bus handle.
- **Tier.** `events_*` is auto for bundled and ask for the other tiers (the tier table).

## Foundation rules (f0 to f6, f10)

### Capability rule

| `capabilities` field | Effective declared set |
|---|---|
| absent | the legacy set: every `contribute_*`, nothing else (no `turn_tools`, no `hooks_*`) |
| present | exactly the listed capabilities, nothing implicit |

A bundled plugin that omits the field logs one warning that names the plugin. Every bundled plugin lists its capabilities explicitly.

### Gate rule

| Hook | Breaker | Result |
|---|---|---|
| gate | open | `block` (fail closed), with a reason that names the plugin |
| observer | open | skipped, no verdict |

The budget of 50 invocations per turn counts matched calls only. A built-in `block` runs before a plugin `ask` and wins. See [HOOKS.md](HOOKS.md).

### Revoke rule

A turn tool checks its grant at each call. A revoked or expired grant gives `capability_denied` from the next call in the same turn. `PluggedRuntime.aclose` bounds each cleanup at 5 s and logs `plugin:<id>` on a timeout.

### List and the enabled filter

A turn-tools entry may give `list(query)`, with `query` as `{ sessionId }`, `{ projectRoot }` or `{ projectRoots }`. Rows are `{ name, description, access, scope?, skill?, state? }`. They feed `tools.list` and the `linked_tools` of `skills.list`. A `list` that throws gives no rows and is logged. After the union, the host filters the plugged tools by the agent's `tools.enabled`.

### Plugin events in the app

The event `plugin.<id>.changed` refreshes the plugins list, the tool and skill lists and the tool groups in the app (the invalidation table in `apps/agent-harness-app/src/features/events/invalidation/index.ts`). `plugin.audit` has no screen: it is read on demand.

### Trust from the source

The host passes the row source (`marketplace`, `agent`, `bundled` or `path`) to the kernel. `trustFromSource` maps it to a tier. A `path` stays `user`. A `marketplace` plugin that asks for `native` is refused.

### Rules with no code

- **Names.** A plugin tool never shadows a core tool. A migration of a core tool into a plugin therefore switches at one point: remove the core tool and add the plugin tool in the same change. The parallel run is a test.
- **Evidence.** A guarded text of a bundled plugin needs a row `<plugin>/<id>` in `tests/guards/evidence-gate.json`, with a benchmark report in `docs/specs/reports/`. A plugin cannot add rows, and the file is on the never-list, so a person adds the row.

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

## Native bridge (spec only)

A plugin will reach the desktop shell through one command, `plugin_native_call(plugin_id, capability, payload)`, with a fixed allow-list in the shell: each capability has its own payload schema, consent and grant. The spec is [docs/specs/2026-12-18-plugin-native-bridge-spec.md](specs/2026-12-18-plugin-native-bridge-spec.md). No shell code exists.

Built now: `native:<cap>` parses, and the tier table refuses it for `marketplace` (worker only) and `self_edited`. `native` is not enforced for the other tiers: no code path checks it.

## Audit, safe mode and kill (w6)

### Audit

The host keeps an append-only trail of plugin facts. `PluginAudit` (`packages/host/src/PluginAudit.ts`) has one write, `record`, which publishes a `plugin.audit` event (`EventType.PluginAudit`) after the change it describes was committed. It has no update and no delete. Only the host writes it: the plugin `ctx` has no handle to it, and the kernel `CapabilityCtx` only calls the `onCapabilityDenied` hook it is given. `tests/guards/PluginAuditWritePath.test.ts` keeps this true.

| `data` field | Meaning |
|---|---|
| `kind` | `PluginAuditKind`: `grant_transition`, `capability_denied`, `sensitive_use`, `kill`, `safe_mode` |
| `plugin` | the plugin id |
| `capability` | the capability wire string; empty when the fact is about the whole plugin (a kill) |
| `tier` | the trust tier when the fact happened |
| `code_hash` | the bundle hash of the plugin code when the fact happened |
| `actor` | a person id, the bundled grantor or `system` |
| `at` | epoch milliseconds |
| `before_hash`, `after_hash` | for a grant change: a hash of the record before and after |

The payload holds small facts and hashes, never a secret, a prompt or an argument. `sensitive_use` is recorded for `secrets`, `native` and `network` only.

The read method is `plugins.audit.list { limit? }` (scope `config:admin`, `GET /plugins/audit`, 50 rows by default, at most 200). It answers the latest stored `plugin.audit` events, newest first, as rows of five fields: `plugin`, `capability`, `tier`, `kind` and `at`. It never shows the payload, the actor or a hash. A service caller with `config:admin` may read it. The `plugin.audit` events themselves need `config:admin` on the event log too.

### Safe mode

Safe mode means only bundled plugins mount. A plugin of any other tier is refused at mount with `capability_denied`. It starts with the environment variable `AGENT_HARNESS_SAFE_MODE=1` (`SAFE_MODE_ENV`, `safeModeFromEnv`, one home in `packages/core/kernel/src/Kill.ts`; the UI plugin store reads the same name). The operator method `plugins.safe_mode.set { enabled }` (scope `config:admin`) keeps the choice; it takes effect when the host restarts. Each change is recorded as a `safe_mode` audit fact.

### Kill

`plugins.kill { id }` (operator, `config:admin`) drops what one plugin put in the host, in a fixed order, then turns its row off so it stays off at the next boot. A stage that throws does not stop the next ones.

| Order | `KillStage` | Drops | Filled by |
|---|---|---|---|
| 1 | `hooks` | the hooks the plugin registered | the hook registry (w2) plugs in with `registerKillStage` |
| 2 | `turn_tools` | the turn tools the plugin registered | the turn-tools registry (w4) plugs in with `registerKillStage` |
| 3 | `services` | the plugin registrations and services (the unmount) | the kernel |

`KILL_ORDER` lists the stages. Until w2 and w4 land, the `hooks` and `turn_tools` stages have no handler and are skipped. The global kill flag, `plugins.kill_all.set { enabled }`, makes the kernel refuse a plugin that is not bundled at register and mount, and stops the hooks of the running ones once. Bundled plugins are not affected. Each kill is recorded as a `kill` audit fact.

## Assignment options (r1)

Assignable agent offers are exposed through `ctx.assignableAgents`. The legacy capability and registration spellings below are compatibility identifiers.

`delegate_options` lets a plugin say what the tool of a catalog assignment takes: the `issue` argument (`optional` or `required`) and the `task_folder` argument (`optional`). A plugin registers an entry with `registerDelegateOptions` into the `delegates` registry (`packages/core/kernel/src/Delegates.ts`). The capability has no scope (unscoped). The registry gate throws `capability_denied` when the plugin has no grant (default closed), so with no grant no entry exists.

- The registry id gets exactly one `plugin:<row>:` prefix. The host forces it: a given `plugin:` or `builtin:` prefix is stripped.
- The host asks each entry once per assignable agent at each turn start, not at each call (`packages/host/src/PluginDelegates.ts`). It folds the answers field by field in install order. No plugin can lower what another plugin set. A subagent that no plugin spoke for takes neither argument.
- An entry that throws, is too slow or returns junk adds nothing and never fails the turn. Unknown keys are dropped.
- The entries of a plugin leave when the plugin unmounts, is disabled or reloads.
- Under the global kill (`pluginHooks: false`) only bundled plugins contribute.

## Proof: issue-gate (w7)

The issue-first guard moved from the host core into the bundled plugin `issue-gate` (`plugins/issue-gate`). It declares `inject: ["hooks", "delegates"]` and two capabilities, `hooks_gate` and `delegate_options`. It registers one gate hook (``plugin:issue-gate:issue_before_delegation``, matcher `agent_*`) and decides from `call.lookups` (`getSession().projectId`, `getIssue(number)`), with the same rules and block texts as the former core guard. Its assignment options entry (``plugin:issue-gate:issue_delegate_options``) supplies the `issue` and `task_folder` arguments (both `optional`) to every catalog assignment of a chat that has a project; a chat with no project gets neither. The host core no longer adds them (`hostDefaultOptions` was deleted), so a host with no `issue-gate` row has no such argument. Bundled plugins get their grants automatically, so no approval is needed; with no grant nothing is registered (default closed). The table of cases is in `tests/host/IssueGatePlugin.test.ts`; the core entry (`issueBeforeDelegationHook`) and its test were deleted, and `builtin:secret_scrub` stays in core. Golden G62 runs the plugin in the live host.

## Proof: script-tools

The script-tools glue moved from the host core into the bundled plugin `script-tools` (`plugins/script-tools`). It declares `capabilities: ["contribute_tools", "hooks_gate", "turn_tools"]`. The list is explicit and nothing is implicit. The plugin is bundled, so the three grants are automatic.

- The gate is a plugin hook, ``plugin:script-tools:script_tool_gate``, registered with `registerHook`. Its matcher is narrow: `tool_write`, `tool_run` and the `script___` prefix. A narrow matcher keeps the budget of 50 gate calls per turn for the matched script calls only.
- The `script___<name>` tools reach the turn with `registerTurnTools`. The same entry gives `list(query)` for `tools.list` and `skills.list`.
- The gate and the tools are one unit. The plugin offers the tools only while its gate hook is registered. With no gate there are no tools.
- A revoke of a grant remounts the plugin, so the hook and the turn tools go with it.
- The `list` query gained the add-only member `{ projectRoots }`. With no session, the host passes the roots of the projects the caller can list, and the plugin returns the user and project rows.
- The host has no code that reads the service `script-tools` for the gate, the turn tools or the lists. The one exception is the forwarder of the bus event `script_tools.changed` (`Host.ts`). The rename of that event is not built.

The tests are `tests/plugins/ScriptToolsGate.test.ts`, `tests/plugins/ScriptToolsTurnTools.test.ts`, `tests/host/ScriptToolsLists.test.ts` and `tests/host/PluginTurnTools.test.ts`. The built-in gate `builtin:script_tool_gate` and the core script source were deleted. Golden G50 and G62 run the plugin. See [SCRIPT_TOOLS.md](SCRIPT_TOOLS.md).

## Proof: the capability sample (w10)

Two bundled proof plugins in `plugins/capability-sample` show what a plugin does with its declared capabilities and what it is refused. Both rows are in `apps/agent-harness-api/resources/plugins.desktop.yaml` and are `enabled: false`: experimental, proof only. Every name below is in `src/Names.ts`, the one home of the package strings.

**The sample** (`capability-sample`, `Sample.ts`) declares `inject: ["hooks", "data", "turnTools"]` and exactly four capabilities (`SAMPLE_CAPABILITIES`): `hooks_gate`, `turn_tools`, `events_publish` and `events_subscribe:plugin.capability-sample.*`. A bundled plugin with a `capabilities` field has exactly those and nothing implicit. The data grant comes from its `data` declaration (`data:sample-notes`).

- **Gate hook.** `plugin:capability-sample:acme_scrub` (`post_tool_use`, kind `gate`, matcher `sample_*`). The matcher is narrow on purpose: only calls of the sample's own tools count against the 50-per-turn plugin budget and the breaker. It scrubs the secret shape that core does not know (`acme_tok_` and 16 or more letters and digits, `Scrub.ts`) and answers `allow` with `modified_output`, each hit `[secret:plugin:capability-sample]`. The core `builtin:secret_scrub` still runs after it on the final output. The handler never throws; a bad payload answers nothing.
- **Turn tool.** The turn-tools entry `notes` offers the tool `sample_note` (access `write`, input `{ text }`, `@agent-harness/plugin-capability-sample/Tool`). A call stores one record in scope `session` and answers `{ ok, id }`; a bad input or a store failure is an error result. It is offered only when the agent's `tools.enabled` lists it.
- **Data collection.** `sample-notes` (document tier, `Manifest.ts`). Besides the notes, one counter record `scrub-stats` in scope `user` holds the number of scrubbed hits (a number only, never a token). The write is best effort and never awaited by the hook, so a slow or failing store changes no verdict. An unmount keeps the data and sets the ledger state to `disabled`.
- **Events.** The sample publishes `plugin.capability-sample.changed` (once, at mount or at the first tool call) and `plugin.capability-sample.note_added` (ids only, no text, after the write). It subscribes to its own pattern `plugin.capability-sample.*` to prove the read path. No sample-specific app code: the app already maps `plugin.<id>.changed`.

**The probe** (`capability-sample-probe`, `Probe.ts`) declares only `hooks_observe` and tries five things; the outcome of each is kept in `probe.result`: the observer registration is allowed; `registerTurnTools`, a publish of the sample's event type, `ctx.data.collection` and a gate registration are each refused with `capability_denied`. Each refused use leaves one audit fact (`plugin.audit`, `plugins.audit.list`).

| What | Test |
|---|---|
| Pure parts: scrub, manifest, tool, rows, names | `tests/plugin-capability-sample/Pure.test.ts` |
| Gate hook, core scrub order, breaker, narrow matcher, counter, data state, restart | `tests/host/CapabilitySampleHook.test.ts` |
| Turn tool: listing, enabled filter, one session record, revoke | `tests/host/CapabilitySampleTool.test.ts` |
| Events: `changed`, `note_added`, a subscriber's frozen copy | `tests/host/CapabilitySampleEvents.test.ts` |
| Probe denials, grants shown by the host, audit facts, a bundled plugin with no `capabilities` field | `tests/host/CapabilitySampleProbe.test.ts` |
| Safe mode, per-plugin kill, global kill, a kill stage that throws, a late hook answer | `tests/host/CapabilitySampleKill.test.ts` |
| What the app refreshes on the events | `tests/app/CapabilitySampleRefresh.test.ts` |
| The fake run over a real server (steps 1 to 7) | `tests/e2e/CapabilitySampleLive.test.ts`, `scripts/CapabilitySampleLive.ts --fake` |

The live run (s9: the live mode of `scripts/CapabilitySampleLive.ts` and a WebView2 spec) is **not built and not run**: without `--fake` the script prints `SKIP live mode is not built yet (s9)` and exits 0. There is no WebView2 spec for the sample yet.

## Proof: browser tools (bt)

The eight `browser_*` tools moved from the host core into the bundled plugin `browser-tools` (`plugins/browser-tools`). It declares `capabilities: ["turn_tools", "browser_automation"]` and registers one turn-tools entry. The port (`ctx.browserAutomation`, gated by `browser_automation`) is a host service, not a plugin option and not part of `TurnServices`. The journal, relay, grants and bus stay in core, and the native half stays in the shell. Facts the move relies on: the host filters the plugged tools by `tools.enabled` (f4); a revoke is enforced at each call (f3); the factory limit is 2 s, so the profile restriction is read lazily at the first action. The guarded descriptions keep their ids and hashes in `tests/guards/evidence-gate.json`. The plan is [specs/2026-12-18-migrate-browser-tools-plan.md](specs/2026-12-18-migrate-browser-tools-plan.md) (bt0 to bt5 built; bt6 and the native steps deferred).

## Proof: computer tools (cu)

The `computer_*` tools are a second plugin on the same pattern as the browser tools: the bundled plugin `computer-tools` (`plugins/computer-tools`). It declares `capabilities: ["turn_tools", "computer_automation"]` and registers one turn-tools entry. The port (`ctx.computerAutomation`, gated by `computer_automation`) is a host service. The capability string has one literal, in `packages/core/kernel/src/Capabilities.ts`; the plugin spells every other name in its own `Names.ts`, and the tool names come from core. The plugin declares no hooks: the action gate lives in the host port. A guard (`tests/guards/ComputerToolsBoundary.test.ts`) keeps the plugin free of sessions, storage, event-bus and host imports. The row in `config/plugins.yaml` and `apps/agent-harness-api/resources/plugins.desktop.yaml` is `enabled: false` (not in the consumer config): the row plus the person's grant is the switch. The plan is [specs/2026-12-17-computer-use-plan.md](specs/2026-12-17-computer-use-plan.md). Status: built through c8 (tools, gate, native engine, stop control, profiles, skill `computer-use`, agent `computer-operator`, tool group `topic:computer`); the row stays disabled until a person enables it. See [COMPUTER.md](COMPUTER.md).

## Status

- w0 built: types, parser, `PluginTrust`, `GrantState`, `grantStep`, the tier table and `capability_denied`.
- w1 built: declared capabilities, the registry and `ctx` gates, `plugin_grants`, the host grant service, the operator `allow` list, `plugins.grants.*` and the `plugins.list` fields. `network`, `fs`, `native` and `mcp_servers` are declared only.
- w8 spec only: the native bridge spec, `native:<cap>` refused for marketplace and self_edited, not enforced for the rest; no Tauri code.
- w5 built: the kernel `ctx.pluginEvents` gate (`events_publish`, `events_subscribe:<topic>`), the host service on the transactional bus, `mayPluginReceive` and its guards.
- w3 built: host lookups for hooks. w7 built: the bundled plugin `issue-gate`. The script-tools glue moved into the plugin `script-tools` (m0 to m4, m6 and m7 built; m5, the event rename, is deferred). w10 built: the capability sample and its probe (live run s9 not built, not run). w9 (worker isolation) and w10 are not built.
- w2 built: the `hooks` registry and `registerHook`, `hooks_observe` and `hooks_gate` enforced, plugin hooks in the host dispatcher (order, budget, breaker, fail closed, cancel, unmount, global kill), and `builtinHook` as the only mint of a built-in. w4 built: the `turnTools` registry and `registerTurnTools` (kernel), the per-turn union, owner and cleanup (host).
- w6 built: the host audit trail (`PluginAudit`, `plugin.audit`), safe mode for every non-bundled plugin, the per-plugin kill with its stage order, the global kill flag and the methods `plugins.kill`, `plugins.safe_mode.set` and `plugins.kill_all.set`. The `hooks` and `turn_tools` stages are filled by the w2 and w4 registries.
- f0 to f6 built (foundation fixes): the gate rule, `plugins.audit.list` and its scope, the capability rule, per-call revoke and bounded cleanup, `list` and the enabled filter, the plugin event pattern in the app, trust from the source. f7 built: the workspace link check compares real paths. f8: the combined-run failures were stale expectations, no code change (`specs/reports/2026-12-18-combined-run-test-failures.md`). f10: this page.
- bt0 to bt5 built: the `browser_automation` capability and port, the plugin `browser-tools`, the switch to the plugin copy, and the deletion of the core tools (the host `Tools.ts` and `Fence.ts` of the browser folder). bt6 and the native half are not built.
- r1 built: `delegate_options`, the `delegates` registry and `registerDelegateOptions` (kernel), the host fold (`PluginDelegates.ts`). r3 built: `issue-gate` supplies the `issue` and `task_folder` arguments. Plan: [2026-12-18-migrate-orchestrator-review-plan.md](specs/2026-12-18-migrate-orchestrator-review-plan.md).

See also [PLUGINS.md](PLUGINS.md), [HOOKS.md](HOOKS.md) and [PLUGIN_DATA.md](PLUGIN_DATA.md).
