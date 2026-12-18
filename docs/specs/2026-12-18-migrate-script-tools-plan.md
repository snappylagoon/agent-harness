# Script tools: finish the move from core glue into the bundled plugin

Status: Proposed, 2026-12-18 (nothing built)

Context: the plugin `script-tools` already exists and is bundled (`packages/plugin-script-tools`). What is left in core is the host glue around it. This plan moves that glue onto the plugin seams of the [plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md): the `hooks` registry (w2), the `turnTools` registry (w4) and the plugin events service (w5). It is the second proof of those seams after `issue-gate` (w7). Each claim below names its file and line. Lines were read on `dev` on 2026-12-18. Each step starts by reading the code it names again.

## Goal

The host has no code that knows script tools. Today it reads the service `script-tools` by name in four places and owns one built-in gate for it. After the move, the plugin owns its gate, its per-turn tools, its list rows and its change event. The host and the kernel know only generic seams. If a seam is too weak for this real feature, this plan names the smallest addition and adds it, not a special case.

A second goal: the behaviour does not change. The same calls ask the person, the same tools appear at the same turn, the same texts show. The proof is one table of cases run against the core code and the plugin before the core code is deleted.

## What exists today

### The plugin (already bundled)

- The plugin is `definePlugin({ name: "script-tools", inject: ["tools"], apply })` (`packages/plugin-script-tools/src/Tools.ts:110-113`). It declares no `capabilities`. A bundled plugin with no `capabilities` field is treated as declaring every `contribute_*` (`packages/kernel/src/CapabilityCtx.ts:117-128`). This rule ends as soon as the plugin declares one capability (step m1).
- It registers three tools in the `tools` registry with `ctx.tools.register`: `tool_read`, `tool_write`, `tool_run` (`Tools.ts:368`, `Tools.ts:387`, `Tools.ts:416`).
- It mounts the service `script-tools` (`class ScriptToolsService extends Service` at `Tools.ts:72`, `super(ctx, "script-tools")` at `Tools.ts:84`). The service has `turnTools`, `trustOf`, `projectRootOf`, `list`, `createTools`, `deleteTools`, `unlinkSkill` (`Tools.ts:87-100`, contract in `packages/agent/src/tools/ScriptToolsService.ts:19-47`).
- It finds the folder of a session by asking the `workspace` of each registered tool (`Tools.ts:121-134`, `rootOf` at `Tools.ts:136`).
- It emits the cordis event `script-tools/changed` after each write op (`Tools.ts:166`).
- It keeps the per-machine trust record in `ToolTrust` (`packages/plugin-script-tools/src/Trust.ts:17-83`). A run that passes records the hash (`packages/plugin-script-tools/src/Execute.ts:100-101`).
- The module is in `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:61` and `:132`) and in `config/plugins.desktop.yaml:140-142`. The package is in `tests/guards/dependencies-recorded.json:204`.

### The core glue (what this plan removes)

| # | Core piece | File and line | What it does |
|---|---|---|---|
| 1 | Turn tool source | `packages/host/src/Host.ts:1440` | `root.get("script-tools")` then `turnTools(session)`: the `script___<name>` tools, built again at each turn start. |
| 2 | Debug print | `Host.ts:1441-1445` | Env `AGENT_HARNESS_DEBUG_SCRIPT_TOOLS` prints the offered names. |
| 3 | Union entries | `Host.ts:1449` and `Host.ts:1460` | `scripts` is in the reserved-name scan and in the `sources` list, ahead of plugin turn tools. |
| 4 | Gate wiring | `Host.ts:1723-1729` | Builds `scriptToolGateHook` with `trustOf` and `projectRootOf` over the service, and passes it to `dispatcherOf`. |
| 5 | Gate hook | `packages/host/src/BuiltinHooks.ts:117-137` | `scriptToolGateHook`, a built-in gate (`BUILTIN_HOOK_IDS.ScriptToolGate`, `BuiltinHooks.ts:31`), matcher `tool_write`, `tool_run`, `script___*` (`BuiltinHooks.ts:123`). |
| 6 | Gate decision | `BuiltinHooks.ts:79-115` | `scriptToolDecision`: pure rules and the ask texts. |
| 7 | Gate doc row | `BuiltinHooks.ts:21`, `docs/HOOKS.md:126` | The row for `builtin:script_tool_gate`. |
| 8 | Change forwarder | `Host.ts:3286-3316` | Turns `script-tools/changed` and a `skills` registry change into one bus event per tick, `EventType.ScriptToolsChanged` (`packages/event-bus/src/Types.ts:56`). Started at `Host.ts:1735`, stopped at `Host.ts:2456`. |
| 9 | Event consumers | `packages/host/src/methods/Events.ts:31`, `tests/host/EventVisibility.test.ts:16-17`, `apps/agent-harness-app/src/features/events/invalidation/sessions.ts:28`, `tests/app/BusRefresh.test.ts:131` | Visibility and the app refresh keys. |
| 10 | List reader | `packages/host/src/methods/Commands.ts:761-784` | `scriptToolsOf` reads the service by name (`Commands.ts:770`), with a session root or the roots of every project. `mergeScriptTools` is at `Commands.ts:786`. |
| 11 | List rows | `Commands.ts:798-815` (`listTools`), `Commands.ts:750-758` (`toolGroupIds`), `Commands.ts:467-516` (`linksOf`, `linked_tools` and `scope` of skills) | `tools.list`, `skills.list` and `skills.get` build rows from the listing. |
| 12 | Service contract | `packages/agent/src/tools/ScriptToolsService.ts:1-47` | `SCRIPT_TOOL_TRUST` and the service interface, in the `agent` package so the host does not import the plugin. |

What stays in core today and is not glue: the fixed names `SCRIPT_TOOL_NAMES` and `SCRIPT_TOOL_PREFIX` and the `Scripts` tool group (`packages/core/src/ToolGroups.ts:16-18`, `:67`). Shipped agents name the tools (`tests/agents/ShippedAgents.test.ts:89`).

### The seams it will use (built)

- `registerHook(ctx, spec)`: id forced to `plugin:<row>:<id>`, a gate always fails closed, timeout 2 s with a hard maximum of 5 s (`packages/kernel/src/Hooks.ts:21-35`). The matcher may be a string or a list (`packages/kernel/src/Services.ts:44`).
- Plugin hook rules: runs after the built-ins, `allow` is `defer`, `ask` is forced like a built-in `ask`, budget 50 per turn, breaker after 5 failures in a row (`docs/HOOKS.md:132-141`).
- `registerTurnTools(ctx, { id, factory })`: needs `turn_tools`; the factory gets the session, a narrow `TurnServices` and a signal (`packages/kernel/src/TurnTools.ts:19-23`; `docs/PLUGIN_CAPABILITIES.md:123-132`).
- The host side: `pluginTurnTools` runs the factories each turn, drops a tool whose name is empty or already served, times out at 2 s, and runs the cleanup once (`packages/host/src/PluginTurnTools.ts:160-193`). It already sits in the union (`Host.ts:1455-1461`).
- `ctx.pluginEvents`: `events_publish` publishes `plugin.<own id>.**` only (`docs/PLUGIN_CAPABILITIES.md:146-154`).
- The finished example: `packages/plugin-issue-gate` (`package.json`, `src/IssueGate.ts:51-70`): `inject: ["hooks"]`, `capabilities: [PluginCapability.HooksGate]`, one `registerHook` call, one exported pure function, one table test (`tests/host/IssueGatePlugin.test.ts`).

### Tests, docs and golden steps that touch script tools

- Core gate tests: `tests/host/ScriptToolGate.test.ts` (table of 11 cases at `:10-21`, hook shape at `:40-44`, lookup at `:52-60`). `tests/host/Hooks.test.ts:15` lists `BUILTIN_HOOK_IDS.ScriptToolGate` as a guard every host holds.
- Core list tests: `tests/host/ScriptToolsLists.test.ts`.
- Plugin tests (stay): `tests/plugins/ScriptTools.test.ts`, `ScriptToolsLifecycle`, `ScriptToolsManifest`, `ScriptToolsScopes`, `ScriptToolsSkill`, `ScriptToolsStore`, `ScriptToolsTrust`. Also `tests/skills/AuthoredPair.test.ts`, `tests/api/Modules.test.ts:46`, `tests/app/ScriptBadges.test.ts`.
- Docs: `docs/SCRIPT_TOOLS.md`, `docs/HOOKS.md:126`, `docs/PLUGINS.md:267`, `docs/EVENT_BUS.md:41` and `:142`, `docs/TOOL_GROUPS.md:39`, `docs/PLUGIN_CAPABILITIES.md`, `docs/specs/2026-12-17-script-tools-plan.md`.
- Golden: no golden id names script tools. G50 (compiled sidecar smoke) mounts the plugin from `BUNDLED_MODULES` (`docs/GOLDEN.md:15`). G62 proves a plugin hook in the live host. `scripts/golden/path-map.json` has no row for `packages/plugin-script-tools` or `packages/plugin-issue-gate`. The opt-in proof `bun scripts/ScriptToolsLive.ts --bundle-only` is described at `docs/SCRIPT_TOOLS.md:5` and is not a golden step.

## Design

### The plugin package

There is no new package. The plugin stays `@agent-harness/plugin-script-tools`, module `@agent-harness/plugin-script-tools/Tools`, row id `script-tools`. One plugin, one row, one `apply`. Splitting the gate into a second plugin would let a person grant the tools and refuse the gate. They must stay one unit (see "The gate and the tools are one unit").

New files in the package: `src/Gate.ts` (the pure decision and its texts) and `src/TurnToolsEntry.ts` (the factory). `Tools.ts` calls them from `apply`.

### Capabilities it declares

| Capability | Why | Step |
|---|---|---|
| `contribute_tools` | `tool_read`, `tool_write`, `tool_run` in the `tools` registry. It must be listed: a bundled plugin that declares any capability loses the implicit `contribute_*` set (`CapabilityCtx.ts:117-128`). | m1 |
| `hooks_gate` | The gate hook. | m1 |
| `turn_tools` | The `script___<name>` tools. `contribute_tools` does not suffice (`docs/PLUGIN_CAPABILITIES.md:123`). | m3 |
| `events_publish` | The change event. | m5 |

The plugin does not need `contribute_skills`. It talks to the skills plugin through the optional service `skill-writer` (`Tools.ts:219`), not through the registry. The plugin gets the `inject` list `["tools", "hooks", "turnTools"]` (the `inject` of `issue-gate` is `["hooks"]`).

All four are auto-granted for a `bundled` plugin (tier table, `docs/PLUGIN_CAPABILITIES.md:46-55`). With no grant source nothing elevated is registered (default closed).

### How each core piece maps to a seam

| Core piece | Becomes | Notes |
|---|---|---|
| 1, 2, 3 (turn source) | `registerTurnTools(ctx, { id: "script_tools", factory })` | The factory calls the same `buildScriptTurnTools(listTools(roots), deps, { projectRoot, cwd })` that the service method calls today (`Tools.ts:499-503`). It returns `{ tools }`. The debug print is dropped (open question 5). |
| 4, 5, 6 (gate) | `registerHook(ctx, { id: "script_tool_gate", event: "pre_tool_use", kind: "gate", matcher: [...] , handler })` | Id is `plugin:script-tools:script_tool_gate`. The handler calls `trustOf` and `rootOf` directly in the plugin closure: no service round trip, no host lookup. |
| 7 (doc row) | A row in the "Plugin hooks" section of `docs/HOOKS.md` | As was done for `issue-gate` (`docs/HOOKS.md:142`). |
| 8, 9 (event) | `ctx.pluginEvents.publish` of `plugin.script-tools.changed` | The plugin also listens to the `skills` registry change itself (open question 3). |
| 10, 11 (lists) | A `list` method on the turn-tools entry (new, see "What the seams still lack") | The host unions the listings of all turn-tool entries. |
| 12 (contract) | The contract keeps only what other plugins call | `createTools`, `deleteTools`, `unlinkSkill` (used by the skills plugin, `packages/plugin-skills/src/Authored.ts:287`). The host stops using the service. |

### What the seams still lack, and the smallest addition

| # | Gap | Blocks | Smallest addition |
|---|---|---|---|
| g1 | No way for a plugin to give list rows. `tools.list` and `skills.list` read the service by name (`Commands.ts:770`), and turn tools are not in the `tools` registry (`Commands.ts:812`). | Removing piece 10 and 11. Without it the host must keep `root.get("script-tools")`. | Add an optional `list(query)` to `ITurnToolsEntry` (kernel, add-only): `query` is `{ sessionId }` or `{ projectRoot }`; it returns plain rows `{ name, description, access, scope, skill, state }`. The host `tools.list` builds the rows of every live turn-tools entry that holds `turn_tools`. `skills.list` derives `linked_tools` from the `skill` field of the same rows. Same capability, no new one. |
| g2 | A plugin cannot publish a core event type. `pluginEvents` publishes `plugin.<id>.**` only (`docs/PLUGIN_CAPABILITIES.md:150`). The app listens to `script_tools.changed` (`sessions.ts:28`). | Removing piece 8 and 9 without a wire change. | No kernel addition. Rename the wire event to `plugin.script-tools.changed` and map it in the app invalidation table (step m5). This is a wire change: open question 2. |
| g3 | A gate that is a plugin hook can be skipped by the breaker (`docs/HOOKS.md:140`: "disabled (skipped, no verdict)"). For a trust gate a skipped gate means no forced ask. | Safety of m1, not the move itself. | No kernel change. The handler never throws and never rejects (every read is inside a `try` that answers `ask`), so it cannot add to the failure count. The factory also offers `script___` tools only while its gate entry is in the `hooks` registry (see below). |
| g4 | The budget of 50 hook invocations per turn blocks a gate call over the limit (`docs/HOOKS.md:139`). The gate matcher is narrow, so only script calls count. | A turn with more than 50 script calls would block, where today the built-in has the 200 cap only. | Accept and document (open question 4). A change to the budget is the foundation's, not this plan's. |
| g5 | The hook payload has no project root. `getProject()` gives `id` and `name` only (`docs/PLUGIN_CAPABILITIES.md:119`). | Nothing. | None. The gate needs the root of the session folder, and the plugin already computes it (`Tools.ts:136`). Lookups are not used. Do not add a path to the lookups: it would widen a read-only seam for one plugin. |
| g6 | Provenance. The host keeps the owner of each plugin tool (`host.toolOwner`, `docs/PLUGIN_CAPABILITIES.md:131`). | Nothing. | None. `script___` tools gain an owner, `script-tools`. This is an addition, not a break. |

No gap blocks the gate (m1, m2) or the turn tools (m3). Gap g1 blocks a full removal of the by-name read. Gap g2 is a wire decision.

### The gate and the tools are one unit

Today the gate is a core built-in. It is always there. As a plugin hook it exists only while the plugin holds `hooks_gate`. The native `script___<name>` tool has no approval of its own: only the gate asks for it (`docs/SCRIPT_TOOLS.md:174`). A run also records the hash itself (`Execute.ts:100-101`). So a plugin that offers the tools without the gate would run an unapproved project script silently.

Rule for the plugin: the factory returns nothing unless the gate entry `plugin:script-tools:script_tool_gate` is in the `hooks` registry (`ctx.hooks.has(...)`). A revoke of a grant remounts the plugin (`docs/PLUGIN_CAPABILITIES.md:105`), and both the hook and the tools leave together. A table test proves it (step m3).

`tool_write` and `tool_run` have their own approval in the registry (`docs/SCRIPT_TOOLS.md:148-149`), so they keep an ask if the gate is missing. The forced `ask` that no mode and no standing approval skips is the part that needs the gate.

### State machine: the gate and the trust of a script tool

The lifecycle of a tool (`draft`, `validated`, `active`, `disabled`, `failed`) is one pure reducer in the plugin (`packages/plugin-script-tools/src/Lifecycle.ts`, `docs/SCRIPT_TOOLS.md:110-125`). It does not change. This plan owns only the trust verdict that the gate reads.

The gate answers for one record, keyed by scope, project root, tool name and hash (`Trust.ts:52-59`). The verdict is derived by `trustOf` (`Tools.ts:504-510`):

| State of the record | Meaning |
|---|---|
| `unknown` | The tool does not load, or no tool has this name. The gate lets the call through. `executeTool` then refuses it with its own reason. |
| `needs_approval` | The tool loads, and its hash is not the recorded one. |
| `trusted` | The tool loads, and its hash is the recorded one. |

| From | Event | To | Where | Notes |
|---|---|---|---|---|
| (none) | `created`, scope `user` | `trusted` | `Tools.ts:266` | `recordCreated` records the hash at once. |
| (none) | `created`, scope `project` | `needs_approval` | `Trust.ts:68-72` | A project scope is never pre-trusted. |
| `trusted`, `needs_approval` | `updated`, scope `user` | `trusted` (new hash) | `Tools.ts:291` | |
| `trusted`, `needs_approval` | `updated`, scope `project` | `needs_approval` | `Tools.ts:291`, `Trust.ts:68-72` | The new hash is not recorded. |
| `trusted` | `hash_changed` (the files changed on disk) | `needs_approval` | `Trust.ts:57-59` | A new hash does not equal the record. |
| `needs_approval` | `run_passed` (a person said yes, the run starts) | `trusted` | `Execute.ts:100-101` | `approve` records the hash. |
| `trusted`, `needs_approval` | `skill_relinked` or `skill_unlinked`, scope `user` | `trusted` (new hash) | `Tools.ts:466`, `Tools.ts:494` | The manifest is sealed again. |
| `trusted`, `needs_approval` | `skill_relinked` or `skill_unlinked`, scope `project` | `needs_approval` | same | |
| any | `deleted` | (record removed) | `Tools.ts:313`, `Tools.ts:438` | `revoke`. |
| any | `loader_failed` (hash mismatch, bad manifest) | `unknown` | `Tools.ts:504-508` | The lifecycle state is `failed`. |

A stale or duplicate event changes nothing: `approve` writes the same hash twice with no effect. The gate has no state of its own: it is a pure function of the call and this verdict.

The decision of the gate (from `scriptToolDecision`, `BuiltinHooks.ts:100-115`):

| Tool called | Input | Verdict of trust | Gate answer |
|---|---|---|---|
| `tool_write` | op `create` or `update` | any | `ask` (reason names the tool, the scope, the summary) |
| `tool_write` | any other op | any | no opinion |
| `tool_read` | any | any | no opinion (not in the matcher) |
| `tool_run` | `name` | `needs_approval` | `ask` |
| `tool_run` | `name` | `trusted` or `unknown` | no opinion |
| `script___<name>` | any | `needs_approval` | `ask` |
| `script___<name>` | any | `trusted` or `unknown` | no opinion |

An `ask` from a plugin gate is forced in every permission mode: a plugin `ask` is an `ask`, forced like a built-in one (`docs/HOOKS.md:132`). The ask texts stay the same character for character.

### What stays in core, and why

| Stays | Why |
|---|---|
| `SCRIPT_TOOL_NAMES`, `SCRIPT_TOOL_PREFIX`, the `Scripts` group in `TOOL_TOPICS` (`packages/core/src/ToolGroups.ts:16-18`, `:67`) | Shipped agent files and the tool group table name the tools. `tests/host/ToolTopics.test.ts` needs a row for every tool. Names are data, not behaviour. |
| `builtin:secret_scrub` | It scrubs the result of a script tool. A plugin may add a scrubber and may never replace it (`docs/PLUGIN_CAPABILITIES.md`, plan "First build"). |
| The permission core (forced `ask`, the approval route) | It is on the never-list. The plugin only returns `ask`; it never answers one. |
| `@agent-harness/script-runner` | Shared with automation (`docs/AUTOMATION.md:44`). |
| The service contract for the skill link (`createTools`, `deleteTools`, `unlinkSkill`) in `@agent-harness/agent` | The skills plugin calls it. A service between two plugins is the right tool. It is not host glue. |
| The `Scripts` entries of `tools.list` rows (`scope`, `linked_skill`) on the wire | Protocol shape. Only their source moves. |

## Steps

Each step is one observable behaviour, with tests and docs. Prefix `m`. All of w2, w4 and w5 are built, so every step can start now.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| m0 | The decision table and the ask texts live in the plugin as pure code (`Gate.ts`: `scriptToolDecision`, `scriptSummary`). The core hook calls the plugin function. Same answers as before. | `plugin-script-tools`, `host` | The table of `tests/host/ScriptToolGate.test.ts:10-21` moves to `tests/plugins/ScriptToolsGate.test.ts` and runs the plugin function. The core hook test still passes. | S | none |
| m1 | The plugin registers the gate hook `plugin:script-tools:script_tool_gate`. It declares `contribute_tools` and `hooks_gate`. The core hook is still there. A call that asks in core asks once in the verdict (strictest wins, same reason text). | `plugin-script-tools` | One shared table (below) run against the core hook and the plugin hook. Forced-ask test: a plugin `ask` stops a `full_access` run (the case `PermissionSafety.test.ts` proves for the built-in). Handler never rejects test. | M | m0 |
| m2 | Delete the core gate: `scriptToolGateHook`, `BUILTIN_HOOK_IDS.ScriptToolGate`, the `dispatcherOf` wiring (`Host.ts:1723-1729`), the doc row. A host without the plugin has no gate and no script tools. | `host`, `docs` | Delete `tests/host/ScriptToolGate.test.ts`; drop `BUILTIN_HOOK_IDS.ScriptToolGate` from `tests/host/Hooks.test.ts:15`. `tests/guards` ratchet counts go down. | S | m1 |
| m3 | The plugin offers `script___<name>` through `registerTurnTools` with `turn_tools`, and only while its gate entry is registered. The core source is still there, so the plugin tools are dropped as duplicates; the table proves the two lists are equal. Then delete the core source: `Host.ts:1438-1445`, the `scripts` entries at `:1449` and `:1460`. | `plugin-script-tools`, `host` | Table: same names, descriptions, input schemas and access from the old service method and the factory, for user scope, project scope, a disabled tool and a name over 55 characters. Gate-missing test: no gate entry, no tools. Cancel and failure cleanup are covered by `tests/host/PluginTurnTools.test.ts`; add one script case. | M | m1 |
| m4 | `tools.list`, `skills.list` and `skills.get` take script rows from the turn-tools listing seam (gap g1). The host stops calling `root.get("script-tools")` in `Commands.ts`. | `kernel`, `host`, `plugin-script-tools` | `tests/host/ScriptToolsLists.test.ts` re-pointed: same rows for a session, for no session (settings), a project that shadows a user tool, a disabled tool, a refusing `list`. Kernel test for the add-only `list` field (refuses a plugin with no `turn_tools`). | M | m3 |
| m5 | The plugin publishes its change event. `script_tools.changed` is replaced by `plugin.script-tools.changed`; the forwarder is deleted; the app maps the new type. | `plugin-script-tools`, `host`, `event-bus`, `agent-harness-app` | `tests/host/EventVisibility.test.ts` rows move to the new type (own tenant yes, foreign no); `tests/app/BusRefresh.test.ts:131` row; one plugin test: a write op and a skills registry change in one tick give one event. Rolled-back publish leaves nothing (the w5 rule). | M | m4 (open question 2 answered) |
| m6 | Slim the service contract. Remove `turnTools`, `trustOf`, `projectRootOf`, `list` from `IScriptToolsService`. Remove `SCRIPT_TOOL_TRUST` from `@agent-harness/agent` if nothing else uses it (the plugin keeps its own `TrustVerdict`). Add a guard: no source under `packages/host/src` or `packages/kernel/src` contains the literal `script-tools`. | `agent`, `plugin-script-tools`, `host`, `tests/guards` | The new guard; typecheck of every package that imported the removed members. | S | m2, m3, m4, m5 |
| m7 | Docs, path-map rows, and the proof in the packaged app. | `docs`, `scripts` | G50 passes; `bun scripts/ScriptToolsLive.ts --bundle-only` passes (opt-in, not golden); `bun run docs:check`. | S | m6 |

Suggested order: m0, m1, m2, m3, m4, m5, m6, m7. m0 to m3 are the part that proves the seams. m4 and m5 are the part that adds a seam and a wire change. If the owner does not want m5, stop after m4 and keep the host forwarder: the plan still removes every by-name read except the event.

## Tests and guards

### The shared table (before any delete)

One table-driven test, `tests/plugins/ScriptToolsGate.test.ts`, with one case list and two runners: the core hook (`scriptToolGateHook`) and the plugin hook (handler taken from the registry entry). It runs both until m2. It holds:

- the 11 decision cases of `tests/host/ScriptToolGate.test.ts:10-21`;
- the ask text of `tests/host/ScriptToolGate.test.ts:27-34` (names the tool, says the script runs with the rights of the user);
- the matcher list (`tests/host/ScriptToolGate.test.ts:40-44`): `tool_write`, `tool_run`, `script___*`;
- no trust lookup: a run goes on, a write still asks (`:46-50`);
- the trust lookup gets the name and the session root (`:52-60`);
- new: the verdict `unknown` for a tool that does not load.

After m2 the table keeps the plugin runner only.

A second table, `tests/plugins/ScriptToolsTurnTools.test.ts` (m3), compares the old `turnTools` result with the factory result until the core source is deleted.

### Golden steps affected

| Id | Tier | Why | Action |
|---|---|---|---|
| G00-guards | fast | New guard; lowered ratchet counts | Run after m2, m6. |
| G62 | live | Proves a plugin hook still runs in the live host (a second plugin gate now shares the dispatcher) | Run once after m2. |
| G50 | app | The compiled sidecar mounts `script-tools` with the new capabilities | Run after m3 and m7. |
| G51 | app | Desktop starts clean | Run after m7. |

`scripts/golden/path-map.json` needs a row for `packages/plugin-script-tools/**` and `packages/plugin-issue-gate/**` (neither has one). Proposed ids: `G00-unit`, `G50`, and `G62` for the gate. Per AGENTS.md, run only golden tests to report a result. While a step is being written, run the scoped tests of the files it changes.

### Tests to delete (with the code, never skipped)

- `tests/host/ScriptToolGate.test.ts` (m2), after its cases moved.
- The `BUILTIN_HOOK_IDS.ScriptToolGate` entry in `tests/host/Hooks.test.ts:15` and the sentence in its doc comment (m2).
- The old `trustOf`, `projectRootOf` and `turnTools` cases of the service, if any test calls them (m6).
- `EventType.ScriptToolsChanged` rows in `tests/host/EventVisibility.test.ts:16-17` and `tests/app/BusRefresh.test.ts:131` (m5, replaced by the new type).

### Guards

- `tests/guards/BuiltinMint.test.ts` and `CapabilityDefaultClosed.test.ts` stay green: the plugin declares what it uses, and a plugin with no grant registers nothing.
- A new guard (m6): the literal `script-tools` does not appear in `packages/host/src` or `packages/kernel/src`. Use the existing literal guard pattern (`tests/guards/LiteralGuards.test.ts`) and add no ratchet exception.
- Check `tests/guards/ratchet-exceptions.json` for counts that fall when a site is removed. The list may only shrink: lower each count.
- `tests/guards/EventCoverage.test.ts` and `event-coverage.json`: remove the entry for `script_tools.changed` in m5 if it has one.
- Evidence gate: the three tool descriptions and the ask texts do not change, so no row and no report is needed (the descriptions report is `docs/specs/reports/2026-12-17-script-tools-descriptions.md`). If any text changes in a step, stop and write the benchmark report first.

## Packaged-app risks

Read `docs/BUNDLE_CONTRACT.md` and the `bundle-safety` skill before m1.

- **`BUNDLED_MODULES`.** The module specifier does not change, so `apps/agent-harness-api/src/Modules.ts:61` and `:132` stay. No new package, so no new row. If `Gate.ts` or `TurnToolsEntry.ts` were separate modules mounted by specifier, they would need rows. They are not: they are imported by `Tools.ts`.
- **`config/plugins.desktop.yaml`.** The row `script-tools` (`config/plugins.desktop.yaml:140-142`) stays as is. Its options are plain data (`userDir`, `trustFile`, `dataDir`). Add no option that holds a function or an instance. The `capabilities` list is code in the plugin, not an option, so no yaml change.
- **Order of rows.** The hook and the turn tools register at `apply`, so the row needs no new position. The row must stay after the file tools that report a `workspace`, because the plugin reads them lazily at call time (`Tools.ts:121-134`); this is unchanged.
- **Capabilities and the bundle.** A bundled plugin with a declared `capabilities` list gets exactly that list (`CapabilityCtx.ts:117-128`). If `contribute_tools` is missing from the list, the three fixed tools fail at `register` with `capability_denied` in the packaged app too, and the source tests pass only if they boot the plugin through the kernel. Test it through `bootHarness`, as `tests/host/IssueGatePlugin.test.ts` does.
- **One kernel instance.** The plugin imports `@agent-harness/kernel` by bare name and must not bundle its own copy (`docs/specs/2026-12-17-plugin-capabilities-plan.md`, "Packaged-app risks"). The package already depends on `@agent-harness/kernel` (`packages/plugin-script-tools/package.json`).
- **Child processes.** Unchanged: the runner already sets `windowsHide` and a minimal environment (`docs/SCRIPT_TOOLS.md:81`). The plan does not touch it.
- **Prove it.** After m3 and m7 run G50. Run `bun scripts/ScriptToolsLive.ts --bundle-only` into a temp folder (never the user's data folder). Then `bun run test:guards` and `bun run docs:check`.

## Docs to update

- `docs/SCRIPT_TOOLS.md`: "The plugin" (declared capabilities), "Next-turn exposure" (the per-turn source is now a plugin turn tool; drop the sentence that the host unions the `script-tools` source), "Approval" (the gate is a plugin hook, id `plugin:script-tools:script_tool_gate`), "In the lists of the app" (the listing seam), the bus event section (m5).
- `docs/HOOKS.md`: remove the `builtin:script_tool_gate` row (`:126`); add a bullet to "Plugin hooks" like the one for `issue-gate`.
- `packages/host/src/BuiltinHooks.ts:21`: the table in the file comment (code comment, changed with m2).
- `docs/PLUGINS.md:267`: the `script-tools` paragraph; add the capabilities.
- `docs/PLUGIN_CAPABILITIES.md`: a section "Proof: script-tools" next to "Proof: issue-gate (w7)"; the turn tools section gets the `list` field; the status list.
- `docs/EVENT_BUS.md:41` and `:142`: the event row (m5).
- `docs/TOOL_GROUPS.md:39`: the source of the `script___` rows.
- `docs/GOLDEN.md`: nothing, unless the path-map rows change the inventory text.
- `docs/specs/2026-12-17-plugin-capabilities-plan.md`: one status sentence "second proof: script-tools". `docs/specs/2026-12-17-script-tools-plan.md`: one status sentence that points here. `docs/specs/README.md`: the owner adds the index row for this file.

## Risks

1. **A gate that can be skipped.** The breaker can disable a plugin's hooks (`docs/HOOKS.md:140`). Mitigation: the handler cannot throw, the factory offers tools only with the gate registered, and a test proves both. Residual: repeated timeouts. A 2 s timeout on a file read is very unlikely.
2. **Order change.** Built-ins run first, then plugin hooks (`docs/HOOKS.md:131`). The script gate used to run among the built-ins, before `builtin:protected_paths` and `builtin:ui_protected_paths` in the list order (`BuiltinHooks.ts:27-34`). The first `block` wins, so a `block` from a built-in now hides the script `ask`. The end result for the person is the same: a block is stronger than an ask. The shared table must include a call that both blocks and asks.
3. **Plugin `modify` loops.** The gate returns no `modified_input`, so it never triggers the re-run of built-ins (`docs/HOOKS.md:133`). Keep it so.
4. **Dropped duplicates hide a mistake.** In m3 both sources exist, and the host drops the plugin copy by name. The table must compare the lists; a silent drop is not a pass.
5. **A wire rename (m5).** A client that listens to `script_tools.changed` breaks. The event is host-wide and used by the bundled app only (`apps/agent-harness-app/src/features/events/invalidation/sessions.ts:28`). Check the SDK and CLI before m5.
6. **A host with no script plugin.** Before: the gate was always registered and had nothing to gate. After: no gate and no tools. This is the intended coherence, but `tests/host/Hooks.test.ts` and any test that counts built-in ids must change in m2.
7. **The 50 budget (g4).** Described above.
8. **Public API.** The kernel addition (`list` on the turn-tools entry) is add-only, as the plan requires (`docs/specs/2026-12-17-plugin-capabilities-plan.md`, risk 4).

## Out of scope

- A sandbox for scripts. The honest limits stay as in `docs/SCRIPT_TOOLS.md:83-89`.
- The version history of a tool (`versions` kind `tool`, `docs/SCRIPT_TOOLS.md:183`).
- A group per scope for `script___` tools (`docs/TOOL_GROUPS.md:39`).
- Moving the browser turn tools (`browserTools`, `Host.ts:1437`) or the automation catalogue tools (`Host.ts:1431`). They are the same kind of one-off. The `list` seam of m4 would serve them; a later plan decides.
- Making `SCRIPT_TOOL_NAMES` and `TOOL_TOPICS` plugin data.
- Any change of the three tool descriptions or the ask texts.
- Isolation of the plugin in a worker (w9).

## Open questions

1. **Keep the by-name service read for the lists, and skip m4?** Recommended default: no. Add the add-only `list` field (gap g1). It removes the last by-name read and the browser tools can reuse it later. If the owner wants a smaller change, the fallback is to keep `root.get("script-tools")` in `Commands.ts` only, and make m6's guard exclude `Commands.ts`.
2. **Rename the bus event (m5)?** Recommended default: yes, to `plugin.script-tools.changed`, with the app map updated in the same step. The consumer set is one app. If a client outside the repo depends on `script_tools.changed`, keep the core event type and the forwarder, and record that as the one allowed exception.
3. **Who listens to the `skills` registry change?** Today the host does, so the app refreshes when a skill writes a link (`Host.ts:3307-3311`). Recommended default: the plugin listens with `ctx.on("registry/changed")` for its own reasons (it is in-process, the same event the host reads) and publishes the one event. Check that this needs no capability.
4. **The 50 per-turn budget for the gate.** Recommended default: accept it and document it in `docs/SCRIPT_TOOLS.md`. A turn with over 50 script calls is abnormal. Do not raise the budget for one plugin.
5. **Keep `AGENT_HARNESS_DEBUG_SCRIPT_TOOLS`?** Recommended default: drop it. The plugin turn tools log through `TurnServices.log`, and `host.toolOwner` shows the offered names. If someone uses it, port it to the factory (one line).
6. **One plugin or two (tools and gate)?** Recommended default: one, for the reason in "The gate and the tools are one unit".
7. **Should the plugin move `projectRootOf` to a lookup?** Recommended default: no (gap g5). The hook runs in the plugin and reads the folder itself.
8. **Path-map ids for the two plugin packages.** Recommended default: `G00-unit` for both, plus `G62` for the gate plugin and `G50` for the script plugin.
