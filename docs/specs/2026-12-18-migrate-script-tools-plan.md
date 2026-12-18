# Script tools: finish the move from core glue into the bundled plugin

Status: Built in part, updated 2026-12-18. m0, m1, m2, m3, m4, m6 and m7 are built on `feature/plugin-script-tools`. m5 (the event rename, the forwarder delete and the literal guard) is deferred until owner question 2 is answered; the host still publishes `script_tools.changed`. Gap g7 is closed (the `list` query has the add-only member `{ projectRoots }`). Gap g8 is closed (a narrow `tools.enabled` hides `script___` tools, as `tools.list` shows them). Gap g9 is closed (`PLUGIN_CHANGED_INVALIDATES` in the app has the `toolGroups` key).

Context: the plugin `script-tools` already exists and is bundled (`packages/plugin-script-tools`). What is left in core is the host glue around it. This plan moves that glue onto the plugin seams of the [plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md): the `hooks` registry, the `turnTools` registry and the plugin events service. It is the second proof of those seams after `issue-gate`. The [plugin foundation fixes](2026-12-18-plugin-foundation-fixes-plan.md) (steps f0 to f6) are built on `dev`; this update re-reads every cite against that code (2026-12-18) and closes the gaps they closed. Each step starts by reading the code it names again.

## Goal

The host has no code that knows script tools. Today it reads the service `script-tools` by name in four places and owns one built-in gate for it. After the move, the plugin owns its gate, its per-turn tools, its list rows and its change event. The host and the kernel know only generic seams. If a seam is too weak, this plan names the smallest addition and adds it, not a special case.

A second goal: the behaviour does not change. The same calls ask the person, the same tools appear at the same turn, the same texts show. The proof is one table of cases run against the core code and the plugin before the core code is deleted. Two known exceptions need an owner answer: gaps g7 and g8.

## What the foundation fixes changed for this plan

| Foundation step | Effect here |
|---|---|
| f0 gate rule | An open breaker makes a plugin gate **block**; an observer is skipped (`docs/HOOKS.md`, "Breaker"). The budget of 50 counts matched calls only. Gap g3 is closed; g4 is smaller. |
| f1 audit | `plugin.audit` needs `config:admin`; `plugins.audit.list` reads it. No effect on the steps. |
| f2 capability rule | `capabilities` absent means the legacy `contribute_*` set only. Present means exactly the list. The plugin already declares `[contribute_tools]` (`Tools.ts:113`), so it must add `hooks_gate`, `turn_tools` and `events_publish` itself. The trap is closed in the kernel; the plugin must still list each one. |
| f3 revoke | A revoked `turn_tools` grant is enforced at each call. Cleanup is bounded at 5 s. The plugin needs no extra code. |
| f4 list seam | `ITurnToolsEntry.list(query)` exists (`packages/kernel/src/Services.ts:78-94`). The host reads it (`pluginTurnToolRows`, `Commands.ts:496`) for `tools.list` and `skills.list`. Gap g1 is closed; step m4 uses the seam. The host also filters plugged tools by the agent's `tools.enabled` (gap g8). |
| f5 app map | The app maps `plugin.<id>.changed` to `plugins`, `skills` and `toolsAll` (`useBusInvalidation.ts`, `PLUGIN_CHANGED_INVALIDATES`). Gap g2 is closed, except for one missing key (g9). |
| f6 trust | The kernel derives trust from the row source. No effect here: the row is `bundled`. |

## What exists today

### The plugin (already bundled)

- `definePlugin({ name: "script-tools", inject: ["tools"], capabilities: [PluginCapability.ContributeTools], apply })` (`packages/plugin-script-tools/src/Tools.ts:110-114`). Since f2 the list is explicit, so the plugin holds `contribute_tools` and nothing else. `effectiveSetOf` is at `packages/kernel/src/CapabilityCtx.ts:140`.
- It registers three tools with `ctx.tools.register`: `tool_read`, `tool_write`, `tool_run` (`Tools.ts:369`, `:388`, `:417`).
- It mounts the service `script-tools` (`class ScriptToolsService extends Service`, `Tools.ts:72`; `super(ctx, "script-tools")`, `:85`). The service has `turnTools`, `trustOf`, `projectRootOf`, `list`, `createTools`, `deleteTools`, `unlinkSkill` (`:87-106`; contract in `packages/agent/src/tools/ScriptToolsService.ts:19-47`). The implementation object is at `Tools.ts:454-512`.
- It finds the folder of a session by asking the `workspace` of each registered tool (`sessionFolder`, `Tools.ts:117-135`; `rootOf` `:137`).
- It emits the cordis event `script-tools/changed` after each write op (`changed`, `Tools.ts:167`).
- It keeps the per-machine trust record in `ToolTrust` (`Trust.ts`: key `:52-55`, `trustOf` `:57-59`, `recordCreated` `:69-73`). A run that passes records the hash (`Execute.ts:100-101`).
- The module is in `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:61` and `:132`) and in `config/plugins.desktop.yaml:140-142`. The package is in `tests/guards/dependencies-recorded.json:204`.
- The skills plugin calls the service for the skill link (`packages/plugin-skills/src/Authored.ts:288`). The plugin calls `skill-writer` optionally (`Tools.ts:220`).

### The core glue (what this plan removes)

| # | Core piece | File and line | What it does |
|---|---|---|---|
| 1 | Turn tool source | `packages/host/src/Host.ts:1443` | `root.get("script-tools")` then `turnTools(session)`: the `script___<name>` tools, built again at each turn start. |
| 2 | Debug print | `Host.ts:1444-1448` | Env `AGENT_HARNESS_DEBUG_SCRIPT_TOOLS` prints the offered names. |
| 3 | Union entries | `Host.ts:1452` (reserved-name scan) and `:1463` (`sources`) | `scripts` is ahead of the plugged source. |
| 4 | Gate wiring | `Host.ts:1726-1732` (and the imports at `:8-9`, `:101`) | Builds `scriptToolGateHook` with `trustOf` and `projectRootOf` over the service, and passes it to `dispatcherOf`. |
| 5 | Gate hook | `packages/host/src/BuiltinHooks.ts:118-136` | `scriptToolGateHook`, id `BUILTIN_HOOK_IDS.ScriptToolGate` (`:31`), matcher `tool_write`, `tool_run`, `script___*` (`:123`). |
| 6 | Gate decision | `BuiltinHooks.ts:80-115` | `scriptToolDecision`: pure rules and the ask texts. |
| 7 | Gate doc row | `BuiltinHooks.ts:21` (file comment), `docs/HOOKS.md:126` | The row for `builtin:script_tool_gate`. |
| 8 | Change forwarder | `Host.ts:3289-3319` | Turns `script-tools/changed` and a `skills` registry change into one bus event per tick, `EventType.ScriptToolsChanged` (`packages/event-bus/src/Types.ts:56`). Field `:1687`, started `:1738`, stopped `:2459`. |
| 9 | Event consumers | `packages/host/src/methods/Events.ts:31`, `tests/host/EventVisibility.test.ts:16-17`, `apps/agent-harness-app/src/features/events/invalidation/sessions.ts:28`, `tests/app/BusRefresh.test.ts:133`, `tests/host/ScriptToolsLists.test.ts:65-75` | Visibility and the app refresh keys. |
| 10 | List reader | `packages/host/src/methods/Commands.ts:804-819` (`scriptToolsOf`; the by-name read is `:805`), `:821` (`mergeScriptTools`) | Reads the service with a session root, or the roots of every project. |
| 11 | List rows | `Commands.ts:833-883` (`listTools`, rows `scriptTurnTools` at `:849`), `:783-794` (`toolGroupIds`), `:469-487` (`linksOf`), `:513-549` (`listSkills`, `getSkill`) | `tools.list`, `skills.list` and `skills.get` build rows from the listing. f4 already added the plugged rows next to them. |
| 12 | Service contract | `packages/agent/src/tools/ScriptToolsService.ts:1-47` | `SCRIPT_TOOL_TRUST` and the service interface, in the `agent` package so the host does not import the plugin. The host has no dependency on the plugin package. |

What stays in core and is not glue: `SCRIPT_TOOL_NAMES` (`packages/core/src/ToolGroups.ts:16`), `SCRIPT_TOOL_PREFIX` (`:18`), the `Scripts` topic (`:34`, row `:67`). Shipped agents name the tools (`tests/agents/ShippedAgents.test.ts:87-90`).

### The seams it will use (built)

- `registerHook(ctx, spec)`: id forced to `plugin:<row>:<id>`, a gate always fails closed, timeout 2 s with a hard maximum of 5 s (`packages/kernel/src/Hooks.ts:21-40`). The matcher may be a string or a list (`Services.ts:44`).
- Plugin hook rules (`docs/HOOKS.md`, "Plugin hooks", `:138-144`): runs after the built-ins; `allow` is `defer`; a plugin `ask` is forced; budget 50 matched calls per turn, over it a gate blocks; breaker after 5 failures in a row, then a gate blocks.
- `registerTurnTools(ctx, { id, factory, list? })`: needs `turn_tools` (`packages/kernel/src/TurnTools.ts:15-22`). The factory gets the session, a narrow `TurnServices` and a signal.
- The host side (`packages/host/src/PluginTurnTools.ts`): runs the factories each turn, drops a tool whose name is empty or already served, times out at 2 s (max 5 s), checks the grant at each call (f3), filters by `tools.enabled` (`:112`, f4), runs the cleanup once, bounded at 5 s. It sits in the union at `Host.ts:1456-1463`.
- `ctx.pluginEvents`: `events_publish` publishes `plugin.<own id>.**` only (`docs/PLUGIN_CAPABILITIES.md`, "Events (w5)").
- The finished example: `packages/plugin-issue-gate/src/IssueGate.ts:51-67`: `inject: ["hooks"]`, `capabilities: [HooksGate]`, one `registerHook`, one exported pure function, one table test (`tests/host/IssueGatePlugin.test.ts`, booted with `bootHarness`).

### Tests, docs and golden steps that touch script tools

- Core gate tests: `tests/host/ScriptToolGate.test.ts` (11 cases `:11-21`, ask text `:27-33`, hook shape `:40-44`, no lookup `:46-50`, lookup `:52-62`). `tests/host/Hooks.test.ts:15` adds `BUILTIN_HOOK_IDS.ScriptToolGate` to the guards every host holds.
- Core list tests: `tests/host/ScriptToolsLists.test.ts`.
- Plugin tests (stay): `tests/plugins/ScriptTools.test.ts`, `ScriptToolsLifecycle`, `ScriptToolsManifest`, `ScriptToolsScopes`, `ScriptToolsSkill`, `ScriptToolsStore`, `ScriptToolsTrust`. Also `tests/skills/AuthoredPair.test.ts`, `tests/api/Modules.test.ts:46`, `tests/app/ScriptBadges.test.ts`.
- Docs: `docs/SCRIPT_TOOLS.md` (sections "The plugin `script-tools`", "Next-turn exposure", "Approval", "In the lists of the app"), `docs/HOOKS.md:126`, `docs/PLUGINS.md:267`, `docs/EVENT_BUS.md:41` and `:142`, `docs/TOOL_GROUPS.md:39`, `docs/PLUGIN_CAPABILITIES.md`, `docs/specs/2026-12-17-script-tools-plan.md`.
- Golden: no golden id names script tools. G50 mounts the plugin from `BUNDLED_MODULES` (`docs/GOLDEN.md:15`). G62 proves a plugin hook in the live host. `scripts/golden/path-map.json` has no row for `packages/plugin-script-tools` or `packages/plugin-issue-gate`. `bun scripts/ScriptToolsLive.ts --bundle-only` (`docs/SCRIPT_TOOLS.md:5`) is not a golden step. `tests/guards/ratchet-exceptions.json` and `event-coverage.json` hold no script row.

## Design

### The plugin package

No new package. The plugin stays `@agent-harness/plugin-script-tools`, module `@agent-harness/plugin-script-tools/Tools`, row id `script-tools`. One plugin, one row, one `apply`. Two plugins would let a person grant the tools and refuse the gate (see "The gate and the tools are one unit").

New files in the package: `src/Gate.ts` (the pure decision and its texts), `src/TurnToolsEntry.ts` (the factory and its `list`), `src/Changes.ts` (the change publisher, m5). `Tools.ts` calls each with one line from `apply`, so each step edits its own file.

### Capabilities it declares

| Capability | Why | Step |
|---|---|---|
| `contribute_tools` | `tool_read`, `tool_write`, `tool_run`. Already declared. | built |
| `hooks_gate` | The gate hook. Add to the list and `inject: ["hooks"]`. | m1 |
| `turn_tools` | The `script___<name>` tools. `contribute_tools` does not suffice. Add `inject: ["turnTools"]`. | m3 |
| `events_publish` | The change event. | m5 |

No `contribute_skills`: the plugin uses the optional service `skill-writer`. All are auto-granted for a `bundled` plugin (tier table, `docs/PLUGIN_CAPABILITIES.md`, "Trust tiers"). With no grant nothing elevated is registered.

### How each core piece maps to a seam

| Core piece | Becomes | Notes |
|---|---|---|
| 1, 2, 3 | `registerTurnTools(ctx, { id: "script_tools", factory, list })` | The factory calls `buildScriptTurnTools(listTools(roots), deps, { projectRoot, cwd })` as the service does today (`Tools.ts:500-504`). The debug print is dropped (question 5). |
| 4, 5, 6 | `registerHook(ctx, { id: "script_tool_gate", event: "pre_tool_use", kind: "gate", matcher: [...], handler })` | Id `plugin:script-tools:script_tool_gate`. The handler calls `trustOf` and `rootOf` in the plugin closure: no service round trip. |
| 7 | A bullet in "Plugin hooks" of `docs/HOOKS.md` | Like `issue-gate` (`docs/HOOKS.md:149`). |
| 8, 9 | `ctx.pluginEvents.publish` of `plugin.script-tools.changed` | The plugin also listens to the `skills` registry change (question 3). |
| 10, 11 | The `list(query)` of the turn-tools entry (built by f4) | The host already unions the rows. m4 gives the plugin its `list` and deletes the host reads. |
| 12 | The contract keeps only what other plugins call | `createTools`, `deleteTools`, `unlinkSkill` (`Authored.ts:288`). |

### Gaps: closed and open

| # | Gap | Status |
|---|---|---|
| g1 | No way for a plugin to give list rows. | **CLOSED by f4.** `list` exists, add-only, behind `turn_tools`. m4 adapts to it. |
| g2 | A plugin cannot publish a core event type; the app has no map for a plugin event. | **CLOSED by f5** for the app map. The wire rename stays a decision (question 2). |
| g3 | A breaker skips a plugin gate, so no forced ask. | **CLOSED by f0.** An open breaker blocks the call. The handler still never throws, so a block from the breaker is rare. |
| g4 | The budget of 50 hook calls per turn blocks a gate over the limit. | **Reduced by f0.** It counts matched calls only: here, script calls. Accept; document in `docs/SCRIPT_TOOLS.md` (question 4). |
| g5 | The hook payload has no project root. | Not a gap. The plugin computes the root itself. Do not widen the lookups. |
| g6 | Provenance of `script___` tools. | Not a gap. `host.toolOwner` names `script-tools`. Add-only. |
| g7 | **OPEN.** The `list` query is `{ sessionId }` or `{ projectRoot: null }` (`Services.ts:78`). With no session the plugin can give the user scope only. Today `tools.list` with no session shows the user scope plus the project scope of every project (`scriptToolsOf`, `Commands.ts:810-815`). | m4 must close it. Smallest addition: a third add-only member `{ projectRoots: readonly string[] }`. The host (`pluginTurnToolRows`) passes the roots of the projects the caller can list. The plugin returns user plus project rows; a project row shadows a user row of the same name (the logic of `mergeScriptTools`, moved). Fallback: accept the loss (question 9). |
| g8 | **OPEN.** The host filters plugged tools by `tools.enabled` (f4). Today the script source is unfiltered: "`tools.enabled` of an agent does not hide a script tool" (`docs/SCRIPT_TOOLS.md`, "Next-turn exposure"). After m3 an agent with a narrow list no longer gets `script___<name>`. `tools.list` already shows such a tool as `enabled: false`. | Owner decision in m3 (question 8). Default: accept the narrowing, change the doc sentence, add one test. |
| g9 | **OPEN, small.** The old event refreshed `toolsAll`, `toolGroups` and `skills`. `PLUGIN_CHANGED_INVALIDATES` has `plugins`, `skills` and `toolsAll` only. The `scripts` group row may go stale. | m5: check whether `toolsAll` covers the group keys; if not, add the key to the family row in the app (one line, one test row). |

### The gate and the tools are one unit

Today the gate is a core built-in. It is always there. As a plugin hook it exists only while the plugin holds `hooks_gate`. The native `script___<name>` tool has no approval of its own: only the gate asks for it (`docs/SCRIPT_TOOLS.md`, "Approval"). A run also records the hash itself (`Execute.ts:100-101`). So a plugin that offers the tools without the gate would run an unapproved project script silently.

Rule for the plugin: wrap `registerHook` in a flag. The factory returns nothing unless the flag says the gate is registered. A revoke remounts the plugin (`docs/PLUGIN_CAPABILITIES.md`, "Grants in the host"), so the hook and the tools leave together. An open breaker now blocks the gate call (f0), so a tripped breaker blocks the script call too: the tools stay safe. A table test proves both (m3).

`tool_write` and `tool_run` have their own approval in the registry, so they keep an ask if the gate is missing. The forced `ask` that no mode and no standing approval skips is the part that needs the gate.

### State machine: the gate and the trust of a script tool

The lifecycle of a tool (`draft`, `validated`, `active`, `disabled`, `failed`) is one pure reducer in the plugin (`Lifecycle.ts`, `docs/SCRIPT_TOOLS.md`, "Lifecycle"). It does not change. This plan owns only the trust verdict that the gate reads, derived by `trustOf` (`Tools.ts:505-511`):

| State of the record | Meaning |
|---|---|
| `unknown` | The tool does not load, or no tool has this name. The gate lets the call through. `executeTool` then refuses it. |
| `needs_approval` | The tool loads, and its hash is not the recorded one. |
| `trusted` | The tool loads, and its hash is the recorded one. |

| From | Event | To | Where |
|---|---|---|---|
| (none) | `created`, scope `user` | `trusted` | `Tools.ts:266-267`, `Trust.ts:69-73` |
| (none) | `created`, scope `project` | `needs_approval` | `Trust.ts:69-73` (a project scope is never pre-trusted) |
| `trusted`, `needs_approval` | `updated`, scope `user` | `trusted` (new hash) | `Tools.ts:291-292` |
| `trusted`, `needs_approval` | `updated`, scope `project` | `needs_approval` | same |
| `trusted` | `hash_changed` (files changed on disk) | `needs_approval` | `Trust.ts:57-59` |
| `needs_approval` | `run_passed` (a person said yes) | `trusted` | `Execute.ts:100-101` |
| `trusted`, `needs_approval` | `skill_relinked` or `skill_unlinked`, scope `user` | `trusted` (new hash) | `Tools.ts:467`, `:494-495`; scope `project` gives `needs_approval` |
| any | `deleted` | (record removed) | `Tools.ts:313-314`, `:438-439` |
| any | `loader_failed` | `unknown` | `Tools.ts:507-509` |

A stale or duplicate event changes nothing: `approve` writes the same hash twice with no effect. The gate has no state of its own: it is a pure function of the call and this verdict.

The decision of the gate (`scriptToolDecision`, `BuiltinHooks.ts:100-115`):

| Tool called | Input | Verdict of trust | Gate answer |
|---|---|---|---|
| `tool_write` | op `create` or `update` | any | `ask` (reason names the tool, the scope, the summary) |
| `tool_write` | any other op | any | no opinion |
| `tool_read` | any | any | no opinion (not in the matcher) |
| `tool_run` or `script___<name>` | `name` | `needs_approval` | `ask` |
| `tool_run` or `script___<name>` | `name` | `trusted` or `unknown` | no opinion |

An `ask` from a plugin gate is forced in every permission mode (`docs/HOOKS.md:139`). The ask texts stay the same character for character.

### What stays in core, and why

| Stays | Why |
|---|---|
| `SCRIPT_TOOL_NAMES`, `SCRIPT_TOOL_PREFIX`, the `Scripts` topic (`ToolGroups.ts:16`, `:18`, `:34`, `:67`) | Shipped agent files and the group table name the tools. Names are data, not behaviour. |
| `builtin:secret_scrub` | It scrubs the result of a script tool. A plugin may add a scrubber and never replace it. |
| The permission core (forced `ask`, the approval route) | It is on the never-list. The plugin only returns `ask`. |
| `@agent-harness/script-runner` | Shared with automation (`docs/AUTOMATION.md`, line 46). |
| The service contract for the skill link in `@agent-harness/agent` | The skills plugin calls it. A service between two plugins is the right tool. |
| The `scope` and `linked_skill` fields on the wire | Protocol shape. Only their source moves. |

## Steps

Each step is one observable behaviour, with its test and docs. Prefix `m`. The seams are built, so m0 can start now.

| Step | Behaviour | Packages | Test | Size | Depends on |
|---|---|---|---|---|---|
| m0 | The decision table and the ask texts live in the plugin as pure code (`Gate.ts`: `scriptToolDecision`, `scriptSummary`), a copy of the core one. A shared table runs both. The host does not import the plugin. | `plugin-script-tools`, `tests` | `tests/plugins/ScriptToolsGate.test.ts`: the 11 cases, ask text and matcher list, against core and plugin. | S | none |
| m1 | The plugin registers the gate hook `plugin:script-tools:script_tool_gate`. It adds `hooks_gate` to `capabilities` and `hooks` to `inject`. The core hook is still there: strictest wins, same reason text. | `plugin-script-tools` | Same file: boot through `bootHarness` (as `IssueGatePlugin.test.ts`); forced ask stops a `full_access` run; a call that a built-in blocks and the plugin asks gives the block; the handler never rejects. | M | m0 |
| m2 | Delete the core gate: `scriptToolGateHook`, `BUILTIN_HOOK_IDS.ScriptToolGate`, the wiring (`Host.ts:1726-1732`), the imports, the doc row and the file comment. A host without the plugin has no gate and no script tools. | `host`, `docs` | Delete `tests/host/ScriptToolGate.test.ts`; drop the id from `tests/host/Hooks.test.ts:15`; the shared table keeps the plugin runner only. | S | m1 |
| m3 | The plugin offers `script___<name>` through `registerTurnTools` (`TurnToolsEntry.ts`) with `turn_tools`, and only while its gate is registered. While the core source exists the host drops the plugin copy as a duplicate, so the table compares the two lists first. Then delete the core source (`Host.ts:1443-1448`, the `scripts` entries at `:1452` and `:1463`). | `plugin-script-tools`, `host` | `tests/plugins/ScriptToolsTurnTools.test.ts`: same names, descriptions, schemas and access, old method against factory, for user scope, project scope, a disabled tool and a name over 55 characters; no gate, no tools; a narrow `tools.enabled` hides them (g8). | M | m1 |
| m4 | The plugin gives `list(query)` on its entry. The host deletes `scriptToolsOf`, `mergeScriptTools`, `scriptTurnTools` and the script rows of `toolGroupIds` and `linksOf`. The query gets the `{ projectRoots }` member (g7). | `kernel`, `host`, `plugin-script-tools` | `tests/host/ScriptToolsLists.test.ts` re-pointed: same rows for a session, for no session, a project that shadows a user tool, a disabled tool, a refusing `list`. | M | m3 |
| m5 | The plugin publishes `plugin.script-tools.changed` (`Changes.ts`; it listens to its own event and the `skills` registry change, one event per tick). Delete the forwarder, `EventType.ScriptToolsChanged`, its consumers and the old app row. Add the group key if g9 needs it. Add the guard: the literal `script-tools` is not in `packages/host/src` or `packages/kernel/src`. | `plugin-script-tools`, `host`, `event-bus`, `agent-harness-app`, `tests/guards` | `EventVisibility` row moves to the new type (own tenant yes, foreign no); a plugin test: a write op and a skills change in one tick give one event; the guard. | M | m4, question 2 answered |
| m6 | Slim the contract: remove `turnTools`, `trustOf`, `projectRootOf`, `list` from `IScriptToolsService`; remove `SCRIPT_TOOL_TRUST` from `@agent-harness/agent` if nothing else uses it (the plugin keeps its own `TrustVerdict`). | `agent`, `plugin-script-tools`, `host` | Typecheck of every package that imported the removed members. | S | m2, m3, m4 |
| m7 | Docs and path-map rows. Proof in the packaged app. | `docs`, `scripts` | G50; `bun scripts/ScriptToolsLive.ts --bundle-only` (opt-in); `bun run docs:check`. | S | m6 (and m5 for its doc rows) |

Suggested order: m0, m1, m2, m3, m4, m6, m7, then m5. m0 to m4 prove the seams. m5 is a wire rename with an owner question; if the owner declines, keep the host forwarder and record that one exception.

## Tests and guards

### The shared table (before any delete)

One table-driven test, `tests/plugins/ScriptToolsGate.test.ts`, one case list, two runners: the core function and hook, and the plugin function and hook (the handler taken from the registry entry). It runs both until m2, then the plugin only. It holds:

- the 11 decision cases of `tests/host/ScriptToolGate.test.ts:11-21`;
- the ask text (`:27-33`): names the tool, says the script runs with the rights of the user;
- the matcher list (`:40-44`): `tool_write`, `tool_run`, `script___*`;
- no trust lookup: a run goes on, a write still asks (`:46-50`);
- the lookup gets the name and the session root (`:52-62`);
- new: the verdict `unknown` for a tool that does not load.

A second table, `tests/plugins/ScriptToolsTurnTools.test.ts` (m3), compares the old `turnTools` result with the factory result until the core source is deleted. A silent drop of a duplicate is not a pass.

### Golden steps affected

| Id | Tier | Why | Action |
|---|---|---|---|
| G00-guards | fast | A new guard (m5), lowered counts | Run after m2 and m5. |
| G62 | live | A plugin hook runs in the live host; a second plugin gate shares the dispatcher | Once after m2. |
| G50 | app | The compiled sidecar mounts `script-tools` with new capabilities | After m3 and m7. |
| G51 | app | Desktop starts clean | After m7. |

`scripts/golden/path-map.json` needs a row for `packages/plugin-script-tools/**` and `packages/plugin-issue-gate/**`: `G00-unit` for both, `G62` for the gate plugin and `G50` for the script plugin. Per AGENTS.md, run only golden tests to report a result. While writing a step, run the scoped tests of the files it changes.

### Tests to delete (with the code, never skipped)

- `tests/host/ScriptToolGate.test.ts` (m2), after its cases moved.
- The `BUILTIN_HOOK_IDS.ScriptToolGate` entry in `tests/host/Hooks.test.ts:15` (m2).
- Cases that call the removed service members `trustOf`, `projectRootOf`, `turnTools`, `list` (m6).
- `EventType.ScriptToolsChanged` rows in `tests/host/EventVisibility.test.ts:16-17` and `tests/app/BusRefresh.test.ts:133` (m5; the `plugin.notes.changed` row of f5 already covers the family).

### Guards

- `tests/guards/BuiltinMint.test.ts` and `CapabilityDefaultClosed.test.ts` stay green.
- The new guard (m5): no `script-tools` literal in `packages/host/src` or `packages/kernel/src`. Use the pattern of `tests/guards/LiteralGuards.test.ts`; add no ratchet exception.
- Evidence gate: the three tool descriptions and the ask texts do not change, so no row and no report is needed (`docs/specs/reports/2026-12-17-script-tools-descriptions.md` exists). If any text changes, stop and write the benchmark report first.

## Packaged-app risks

Read `docs/BUNDLE_CONTRACT.md` and the `bundle-safety` skill before m1.

- **`BUNDLED_MODULES`.** The specifier does not change, so `Modules.ts:61` and `:132` stay. The new files are imported by `Tools.ts`, not mounted by specifier, so they need no row.
- **`config/plugins.desktop.yaml`.** The row `script-tools` (`:140-142`) stays. Its options are plain data. No function or instance option. The `capabilities` list is code, so no yaml change.
- **Order of rows.** The hook and the turn tools register at `apply`. The row must stay after the file tools that report a `workspace`, because the plugin reads them lazily at call time.
- **Capabilities and the bundle.** A bundled plugin with a `capabilities` list gets exactly that list (f2). A missing `hooks_gate` or `turn_tools` fails at `register` with `capability_denied` in the packaged app. Test through `bootHarness`.
- **One kernel instance.** The plugin imports `@agent-harness/kernel` by bare name (already a dependency, `package.json`).
- **Child processes.** Unchanged: the shared runner sets `windowsHide` (`packages/script-runner/src/Resolve.ts:58`).
- **Prove it.** After m3 and m7 run G50. Run `bun scripts/ScriptToolsLive.ts --bundle-only` into a temp folder. Then `bun run test:guards` and `bun run docs:check`.

## Docs to update

- `docs/SCRIPT_TOOLS.md`: "The plugin" (capabilities), "Next-turn exposure" (a plugin turn tool; replace the sentence that `tools.enabled` does not hide a script tool, g8), "Approval" (the gate is a plugin hook), "In the lists of the app" (the list seam), the bus event (m5).
- `docs/HOOKS.md`: remove the `builtin:script_tool_gate` row (`:126`); add a bullet to "Plugin hooks".
- `packages/host/src/BuiltinHooks.ts:21`: the table in the file comment (m2).
- `docs/PLUGINS.md:267`; `docs/TOOL_GROUPS.md:39`; `docs/EVENT_BUS.md:41` and `:142` (m5).
- `docs/PLUGIN_CAPABILITIES.md`: a section "Proof: script-tools" next to "Proof: issue-gate".
- `docs/specs/2026-12-17-plugin-capabilities-plan.md` and `2026-12-17-script-tools-plan.md`: one status sentence each. `docs/specs/README.md`: the owner adds the index row.

## Risks

1. **A gate that can be skipped.** Closed by f0: an open breaker blocks. Residual: a stuck breaker blocks every script call until a person re-enables the plugin. The handler cannot throw, and a test proves it.
2. **Order change.** Built-ins run first, then plugin hooks. A built-in `block` hides the script `ask`. The end result is the same: a block is stronger. The table includes a call that both blocks and asks (f0 tests the rule).
3. **Plugin `modify` loops.** The gate returns no `modified_input`. Keep it so.
4. **Dropped duplicates hide a mistake.** In m3 both sources exist. The table compares the lists.
5. **A wire rename (m5).** A client that listens to `script_tools.changed` breaks. Check the SDK and CLI first.
6. **A host with no script plugin.** Before: a gate with nothing to gate. After: no gate and no tools. Intended. Any test that counts built-in ids changes in m2.
7. **The 50 budget (g4).** Only script calls count; over 50 in one turn the gate blocks. Document it.
8. **Behaviour change for narrow agents (g8)** and **the settings list (g7).** Both need an owner answer or the defaults below.

## Out of scope

- A sandbox for scripts (`docs/SCRIPT_TOOLS.md`, "Honest limits"). The version history of a tool. A group per scope for `script___` tools.
- Moving the browser turn tools (`browserTools`, `Host.ts:1440`) or the catalogue tools. The `list` seam would serve them; a later plan decides.
- Making `SCRIPT_TOOL_NAMES` and `TOOL_TOPICS` plugin data. Any change of the three tool descriptions or the ask texts. Worker isolation (w9).

## Open questions

1. **Skip m4 and keep the by-name list read?** Default: no. The seam is built (f4). Fallback: keep `root.get("script-tools")` in `Commands.ts` only.
2. **Rename the bus event (m5)?** Default: yes, to `plugin.script-tools.changed`. If a client outside the repo uses `script_tools.changed`, keep the core type and the forwarder as the one allowed exception.
3. **Who listens to the `skills` registry change?** Default: the plugin, with `ctx.on("registry/changed")`. Check that this needs no capability.
4. **The 50 budget.** Default: accept, document.
5. **Keep `AGENT_HARNESS_DEBUG_SCRIPT_TOOLS`?** Default: drop it; `host.toolOwner` shows the names.
6. **One plugin or two?** Default: one.
7. **Move `projectRootOf` to a lookup?** Default: no (g5).
8. **g8: should a narrow `tools.enabled` hide `script___` tools?** Default: yes, accept the f4 filter. It matches `tools.list`. Change the doc sentence and add a test.
9. **g7: add `{ projectRoots }` to the query?** Default: yes, add-only, in m4. Fallback: the settings list shows the user scope only.
10. **Path-map ids.** Default: as in "Golden steps affected".

## Scope for the implementation swarm

### Steps to build now

m0, m1, m2, m3, m4, m6, m7. Waves (a wave starts when the one before is merged):

| Wave | Steps | Reason |
|---|---|---|
| A | m0 | No dependency. |
| B | m1 | Needs `Gate.ts`. |
| C | m2 and m3 in parallel | They touch different regions of `Host.ts` and different packages. Merge m2 first. |
| D | m4 | Needs the entry of m3. |
| E | m6, then m7 | m6 needs m2, m3, m4. m7 needs m6. |

### Steps to defer

- **m5** (event rename, forwarder delete, the literal guard). Reason: it is a wire change that needs the owner's answer to question 2, and a check of the SDK and CLI. It also needs the g9 check. Nothing else depends on it; the host keeps `script-tools/changed` until then, so the literal guard also waits.
- **Nothing else.** The doc rows for m5 (`EVENT_BUS.md`, the event bullet in `SCRIPT_TOOLS.md`) wait with it.

### Files each step owns

A file named under one step is edited by that step only. The shared files are marked.

| Step | Owns (edit) |
|---|---|
| m0 | `packages/plugin-script-tools/src/Gate.ts` (new), `src/index.ts` (export, if needed), `tests/plugins/ScriptToolsGate.test.ts` (new) |
| m1 | `packages/plugin-script-tools/src/Tools.ts` (**shared**: m1, m3, m6 edit it in turn; one line in `apply`, `capabilities`, `inject`), `tests/plugins/ScriptToolsGate.test.ts` |
| m2 | `packages/host/src/BuiltinHooks.ts`, `packages/host/src/Host.ts` (**shared with m3 and m6**: m2 edits only the imports at `:8-9`, `:101` and the constructor block `:1726-1732`), `tests/host/Hooks.test.ts`, delete `tests/host/ScriptToolGate.test.ts`, `docs/HOOKS.md` |
| m3 | `packages/plugin-script-tools/src/TurnToolsEntry.ts` (new), `Tools.ts` (one line, `inject`, `capabilities`), `Host.ts` (**shared**: only the union block `:1440-1463`), `tests/plugins/ScriptToolsTurnTools.test.ts` (new) |
| m4 | `packages/kernel/src/Services.ts` and `index.ts` (the query member), `packages/host/src/methods/Commands.ts`, `TurnToolsEntry.ts` (the `list`; m3 does not touch it after wave C), `tests/host/ScriptToolsLists.test.ts` |
| m6 | `packages/agent/src/tools/ScriptToolsService.ts`, `packages/agent/src/index.ts`, `Tools.ts` (the service implementation), `Host.ts` (only leftover imports) |
| m7 | All shared docs: `docs/SCRIPT_TOOLS.md`, `docs/PLUGINS.md`, `docs/TOOL_GROUPS.md`, `docs/PLUGIN_CAPABILITIES.md`, the two older specs, `scripts/golden/path-map.json`. Steps m0 to m6 do not edit docs except `HOOKS.md` (m2); they put the doc text in their report. |

Files nobody edits: `docs/specs/README.md`, `tests/guards/evidence-gate.json`, `tests/guards/ratchet-exceptions.json`, `config/plugins.desktop.yaml`, `Modules.ts`.

### Minimal tests (one focused test file per step, no full suite)

| Step | Run |
|---|---|
| m0 | `bun test tests/plugins/ScriptToolsGate.test.ts tests/host/ScriptToolGate.test.ts` |
| m1 | `bun test tests/plugins/ScriptToolsGate.test.ts` |
| m2 | `bun test tests/host/Hooks.test.ts tests/plugins/ScriptToolsGate.test.ts` |
| m3 | `bun test tests/plugins/ScriptToolsTurnTools.test.ts tests/host/PluginTurnTools.test.ts` |
| m4 | `bun test tests/host/ScriptToolsLists.test.ts tests/host/PluginTurnTools.test.ts` |
| m6 | typecheck of `agent`, `plugin-script-tools`, `host`; `bun test tests/plugins/ScriptTools.test.ts` |
| m7 | `bun run docs:check`; then the golden ids G00-guards, G62, G50 (the integrator, not the step agents) |

### What a verifier checks by grep

- m0: `Gate.ts` exports `scriptToolDecision`; `rg "plugin-script-tools" packages/host` finds nothing (the host does not import the plugin).
- m1: `rg "PluginCapability.HooksGate" packages/plugin-script-tools/src`; `rg "registerHook" packages/plugin-script-tools/src` gives one call; the handler has no unguarded `await`.
- m2: `rg "scriptToolGateHook|ScriptToolGate|builtin:script_tool_gate" packages tests docs/HOOKS.md` finds nothing; `rg "script-tools" packages/host/src/Host.ts` shows no `scriptTools()` helper.
- m3: `rg "PluginCapability.TurnTools" packages/plugin-script-tools/src`; `rg "AGENT_HARNESS_DEBUG_SCRIPT_TOOLS" packages` finds nothing; the `Host.ts` union has no `scripts` entry; `rg "root.get\(\"script-tools\"\)" packages/host/src/Host.ts` finds nothing.
- m4: `rg "scriptToolsOf|mergeScriptTools|scriptTurnTools|SCRIPT_TOOLS_PLUGIN" packages/host/src` finds nothing; `rg "script-tools" packages/host/src` finds only the forwarder in `Host.ts` (until m5).
- m6: `rg "turnTools|trustOf|projectRootOf" packages/agent/src/tools/ScriptToolsService.ts` finds nothing; `rg "SCRIPT_TOOL_TRUST" packages` finds no use outside the plugin (or the type is gone).
- All: `git diff --stat` shows only the files the step owns; no edit to a tool description or an ask text (the evidence gate hash rows do not move).
