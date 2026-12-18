# Migrate the browser tools into a plugin: the tool half now, the native half later

Status: Proposed, 2026-12-18 (nothing built)

Written against `dev` at `7321a978`. Each step starts by reading again the code it names. This plan is the follow-up that [the computer use plan](2026-12-17-computer-use-plan.md) (section 2) and the [plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md) (out of scope list) left open. Section 2 of the computer use plan says a plugin cannot own per-turn tools and has no hook registry. That was true on 2026-12-17. It is not true now: the `turnTools` and `hooks` registries are built (docs/PLUGIN_CAPABILITIES.md:113-132). The native part of that plan still holds.

## Goal

Move the browser-use turn tools out of `packages/host` into one bundled plugin. Do it in two halves, and say which half is blocked.

- **Tool half (can start now).** The eight `browser_*` tools, their descriptions, schemas, result view, refusal text and the untrusted-content fence. They move onto the `turnTools` registry.
- **Native half (stays in core).** The Tauri browser pane controller, the consent and grant, and the journal that links them to the tools. They stay in core until the native bridge `plugin_native_call` exists. The bridge is a spec only today (docs/PLUGIN_CAPABILITIES.md:170-174).

Done means: the core file `packages/host/src/browser/Tools.ts` is deleted, one shared test table passed on both versions before the delete, and the tools behave the same in the app.

## What exists today

### The tool half

| Part | Where |
|---|---|
| Eight guarded descriptions, `browserToolDescriptions` | `packages/host/src/browser/Tools.ts:16-25` |
| Eight strict zod input schemas | `Tools.ts:26-33` |
| Canonical URL, so the model need not know WHATWG form | `Tools.ts:34-35` |
| The port the tools need: `relay`, optional `secrets`, `bus()` | `Tools.ts:36` |
| Result view without controller identity or typed text, then fenced | `Tools.ts:49-66` |
| Refusal text: names the rule and what the person can do | `Tools.ts:67-75` |
| Tool access: `read` for snapshot and capture read, else `write` | `Tools.ts:76-77` |
| Catalogue rows for `tools.list` and the `topic:browser` group | `Tools.ts:78-80`, used at `packages/host/src/methods/Commands.ts:755-758` and `:808-809` |
| `browserTools(session, services, port, only, restriction)`: one private runtime per turn | `Tools.ts:81-148` |
| With no native controller the tools are still offered and refuse loudly | `Tools.ts:84-85` |
| Per-call check that the controller is the one seen at turn start | `Tools.ts:89-92` |
| Each call: parse, prepare an action in the journal with `implicitConsent: true`, wait on the bus, read the terminal record | `Tools.ts:105-134` |
| Tool timeout 40 s, bus wait 32 s | `Tools.ts:105`, `Tools.ts:122` |
| Cleanup custody: `aclose` cancels the actions still active, then disposes | `Tools.ts:93-96`, `Tools.ts:144-147` |
| The turn union: where the host builds the tools and passes them in | `packages/host/src/Host.ts:1433-1437` (restriction, `browserTools`), `:1449` and `:1460` (the union), `:1883` (the port `{ relay, bus }`) |
| Words in core: skill name, eight tool names, `SKILL_TURN_TOOLS` | `packages/core/src/BrowserTools.ts:2-5`, exported at `packages/core/src/index.ts:15` |
| A skill brings its turn tools to an agent that lists tools by name | `packages/sessions/src/SettingsLadder.ts:270-277` |
| The skill text and its host registration | `config/skills/browser-requests/SKILL.md`, `packages/plugin-skills/src/Internal.ts:16` and `:52` |
| The shipped agent that is offered the tools | `config/agents/web-researcher.agent.yaml` (docs/BROWSER.md:88) |
| Descriptions are guarded: eight rows, report `2026-12-14-visible-browser-tools-benchmark.md` | `tests/guards/evidence-gate.json:20-27`; the producer imports the host file at `tests/guards/EvidenceGate.test.ts:18` and `:66` |
| Profile restriction resolved at turn build and handed in as a trusted value | `Host.ts:1432-1436`, docs/BROWSER_PROFILES.md:96 |

### The core journal and the native half

| Part | Where |
|---|---|
| Record types: grant, page, action, capture | `packages/sessions/src/browser/State.ts:7-28`, `:82-107` |
| Page reducer `nextBrowserPage` (login wall, resume, cancel, close) | `State.ts:36-58` |
| Action reducer `nextBrowserAction` | `State.ts:110-121` |
| Capture reducer `nextBrowserCapture` | `State.ts:96-107` |
| Grant liveness: approved, not expired, same tenant, same controller | `packages/sessions/src/services/BrowserAutomation.ts:22-24` |
| Person-issued grant and implicit grant (ten minute lease, any public origin) | `BrowserAutomation.ts:43-57`, `:100-103`; docs/BROWSER.md:48 |
| Revoke: person only; stops open actions, closes pages | `BrowserAutomation.ts:275-289` |
| Login wall detected after a snapshot, page to `awaiting_person` | `BrowserAutomation.ts:244-248`, `State.ts:68-81`; docs/BROWSER.md:113 |
| Resume (person only) | `BrowserAutomation.ts:327` |
| Host relay: controller binding, retained pages and captures, fixtures, cleanup wait | `packages/host/src/browser/Relay.ts:6-140` |
| Host methods for the consent UI and the API | `Host.ts:1618-1635`; `packages/protocol/src/methods/Browser.ts:17-19` |
| Bus kinds: `browser.action_changed`, `browser.grant_changed`, `browser.login_wall_detected`, `browser.person_resumed` | `packages/event-bus/src/Types.ts:8-10`; docs/EVENT_BUS.md:29 |
| The reconcile consumer and the host disposal that refuses while native custody remains | `Host.ts:1642-1643`, `Host.ts:2437-2449` |
| The repository that writes the records and publishes the events in one unit | `packages/storage/src/orm/mikro/repositories/BrowserAutomation.ts:40` |
| The app drains pending actions through the API and calls the shell | `apps/agent-harness-app/src/features/browser/Automation.ts:31` and `:119` |
| The fixed Tauri command list has three browser commands | `apps/agent-harness-app/src-tauri/src/lib.rs:324` (`browser_connect`, `browser_command`, `browser_control`) |
| The native controller (WebView2 CDP on Windows, in-page engine) | `apps/agent-harness-app/src-tauri/src/browser/automation.rs` (1433 lines), `driver/cdp.rs`, `windows.rs` |
| Platform state | docs/BROWSER.md:29-32, `:164-169` |

### The seams the plugin can use

| Seam | Fact |
|---|---|
| `registerTurnTools(ctx, { id, factory })`; id forced to `plugin:<row>:<id>`; gate needs `turn_tools` | `packages/kernel/src/TurnTools.ts:19-23` |
| The factory gets `TurnServices`: `sessionId`, `turnId`, `signal`, `log` only | `packages/kernel/src/Services.ts:71-76` |
| Per turn, in install order; owner must be active and declare `turn_tools`; fail closed; 2 s factory limit, 5 s maximum | `packages/host/src/PluginTurnTools.ts:16-17`, `:167-191` |
| A tool name that a core tool or an earlier source has is dropped, never shadowed | `PluginTurnTools.ts:78-81`, `:160-164`; the host passes the names of its own sources at `Host.ts:1447-1455` |
| Cleanup runs once at turn end, cancel and failure | `PluginTurnTools.ts:105-120`; docs/PLUGIN_CAPABILITIES.md:132 |
| `host.toolOwner(sessionId, tool)` gives provenance | docs/PLUGIN_CAPABILITIES.md:131, `Host.ts:1455-1459` |
| Hooks: `registerHook`, `hooks_observe` and `hooks_gate`, host runs them after built-ins | docs/PLUGIN_CAPABILITIES.md:113-115 |
| The finished proof to copy | `packages/plugin-issue-gate/src/IssueGate.ts` (`definePlugin`, `inject`, `capabilities`), `package.json`, rows in `config/plugins.yaml:153`, `config/plugins.desktop.yaml:79`, `config/plugins.consumer.yaml:35`, `apps/agent-harness-api/src/ConsumerPlugins.ts:27`, `apps/agent-harness-api/src/Modules.ts:54` and `:125` |

## Design

### The finding that shapes the plan

The browser tools are thin. The weight is in the core journal. Every tool call does four things (`Tools.ts:116-134`): it opens a sessions unit (`services.run(env => ...)`), it asks the relay for the controller authority, it subscribes to the bus, and it reads a record. The plugin `TurnServices` gives none of these (`Services.ts:71-76`). This is on purpose: it is the never-list boundary.

So the tool half cannot move as a pure copy. It needs a **narrow port** to the core journal. The port is the one new seam in this plan. Without it, step b0 below cannot start.

The native bridge is **not** on the path of the tool half. The plugin does not call Tauri today and will not call it after b-steps. The tools write an action into the journal. The app reads the journal through the API and calls the shell (`Automation.ts:31`, `lib.rs:324`). The bridge matters only if the journal and the controller owner themselves become plugin code. This plan does not do that. See "The native half".

### Plugin name and capabilities

| Item | Value |
|---|---|
| Plugin id | `browser-tools` |
| Package | `packages/plugin-browser-tools` (copy `packages/plugin-issue-gate`: `package.json`, `src/index.ts`, `src/BrowserTools.ts`, `tsconfig.json`) |
| Module | `@agent-harness/plugin-browser-tools/BrowserTools` |
| Trust | `bundled`: grants are automatic (docs/PLUGIN_CAPABILITIES.md:9, `:46-55`) |
| `capabilities` | `turn_tools`, and the new `browser_automation` (below) |
| `inject` | `["turnTools", "browserAutomation"]` |
| Hooks | None in the first build. No hook exists in the browser path today (a search of `packages/host/src/browser` and `BrowserAutomation.ts` finds none). The page rules (login wall, origin rules, profile) are in the journal and stay there. A later optional hook is in the open questions. |

**The new capability `browser_automation`.** It is the wire string for the narrow port. It is unscoped. It is add-only to `PluginCapability` (`packages/kernel/src/Capabilities.ts`) and has one home there. Tier row: `bundled` auto, `user` ask and shown as high risk, `marketplace` refused now (the same as `native`, docs/PLUGIN_CAPABILITIES.md:53), `self_edited` refused. It is enforced from the first build: the port is not handed to a plugin without it. It is a TypeScript capability, not a shell one, so it is not `native:<cap>`.

**The port `IBrowserAutomationPort`.** A host-provided kernel service `browserAutomation`, read by the plugin through its capability-checked `ctx` (precedent: `script-tools`, read by name at `Host.ts:1440`). It is one object, per turn, and it exposes small verbs. It never exposes `env`, the relay, the bus, the controller identity or the repository.

| Verb | Replaces | Notes |
|---|---|---|
| `begin(session, turn)` returns a generation handle | `browserTools` start: `port.relay.authority()` at `Tools.ts:84`, session check `:83` | Captures the controller identity. Returns `unavailable` when there is none; the tools are still offered and refuse (`Tools.ts:84-85`). |
| `generation.check()` | `check` at `Tools.ts:89-92` | Called before each step. |
| `generation.restriction()` | `sessionBrowserRestriction` at `Host.ts:1433-1436` | Trusted value; never in a schema, result or note (docs/BROWSER_PROFILES.md:96). |
| `generation.prepare(caller, call, action)` returns an action id | `prepareBrowserAction` at `Tools.ts:119` | Sets `implicitConsent: true` inside the host, not in the plugin. The plugin cannot ask for a grant of its own choosing. |
| `generation.await(actionId, caller, signal)` returns a terminal record view | read and bus wait at `Tools.ts:97-102`, `:121-131` | The 32 s wait and the bus subscription stay in core. |
| `generation.capture(captureId, caller)` | `getBrowserCapture` at `Tools.ts:112` | Session-checked. |
| `generation.cancelAll()` | `cancel` and `aclose` at `Tools.ts:93-96`, `:144-147` | Runs in the cleanup. Bounded by 5 s as today. |
| `resolveSecrets(text)` check | `port.secrets.resolve` at `Tools.ts:117` | Early refusal of an unknown placeholder. The value is resolved only at relay dispatch (`Relay.ts`, the `claim` method). |

The terminal record view the port returns is a small plain type (action id, page id, receipt kind and fields). The plugin turns it into the model-facing JSON and fences it. It never gets a record, an `env` or a controller identity.

### What the plugin owns, what core keeps

| Concern | Plugin `browser-tools` | Core (stays) | Shell (stays) |
|---|---|---|---|
| Tool names, descriptions, schemas, canonical URL | yes | the names table `BROWSER_TOOL_NAMES` (words; see below) | none |
| Result view, fence, refusal text | yes | none | none |
| Tool access (`read` or `write`) and the 40 s timeout | yes | the permission core decides approval from `access` | none |
| Turn offer and cleanup | yes (`turnTools` factory and `cleanup`) | the union, the owner map, the kill stages | none |
| Skill text `browser-requests` | no, stays a core internal skill for now | yes | none |
| `SKILL_TURN_TOOLS` mapping | no | yes (names stay in `packages/core/src/BrowserTools.ts`) | none |
| Journal: grant, page, action, capture records and reducers | no | yes (`packages/sessions`) | none |
| Relay, controller binding, native custody, reconcile | no | yes (`packages/host`) | none |
| Consent API, REST scopes, consent UI, bus events | no | yes | the app reads them |
| Access profiles and origin rules | no | yes | none |
| Secret placeholders (`{{secret:name}}`) | calls the early check only | yes (`Secrets.ts`, relay) | none |
| Pane, CDP driver, in-page engine, capture, profile custody | no | no | yes (`src-tauri/src/browser/*`) |

The words stay in core on purpose. `BROWSER_TOOL_NAMES` and `SKILL_TURN_TOOLS` are read by the settings ladder in `packages/sessions`, which a plugin cannot be an input of. A test already keeps the names equal to the description keys (`tests/host/BrowserDefaultAgent.test.ts:67`). After the move the test imports the descriptions from the plugin package. The test stays.

### State machines

Three machines are involved. Do not mix them. **The plugin capability grant is not the browser grant.** The first says whether the plugin may offer tools. The second says whether the person's session may drive a page.

**M1. Plugin capability grant** (built, `grantStep`, docs/PLUGIN_CAPABILITIES.md:71-86). The browser plugin is `bundled`, so it goes `(none) -> granted` at declare time. Revoke of `turn_tools` or `browser_automation` remounts the plugin, so the next turn does not offer the tools (docs/PLUGIN_CAPABILITIES.md:127). Owner: kernel and host. No change.

**M2. Browser grant** (the person's consent for a session). Two records exist: a person-issued exact-origin grant, and an implicit `any_public` grant minted by an approved tool call. Both are `approved` or `revoked` in storage (`State.ts:16`). Expiry and controller change are derived at read time (`BrowserAutomation.ts:22-24`).

| From | Event | To | Owner | Notes |
|---|---|---|---|---|
| (none) | person creates a grant (`browser.grants.create`) | `approved` | core (`authorizeBrowser`) | Needs session Admin, at most ten minutes, public origins only. |
| (none) | an approved tool call with no matching grant | `approved` (implicit) | core (`mintImplicitGrant`) | The call being approved is the consent. The plugin only sets nothing: the host sets `implicitConsent`. |
| `approved` | time passes `expiresAt` | not live (derived) | core | No write; the next call mints a new implicit grant. |
| `approved` | the controller instance or epoch changes | not live (derived) | core | Fresh consent is needed (docs/BROWSER.md:86). |
| `approved` | person revokes | `revoked` | core | Stops open actions, closes pages (`BrowserAutomation.ts:275-289`). A service caller is refused. |
| `revoked` | any event | `revoked` | core | Absorbing. A duplicate revoke returns the record. |

**M3. Browser page** (`nextBrowserPage`, `State.ts:41-58`). This is the table the plugin must never re-implement. The plugin sees only the effect: a refusal text.

| From | Event | To | Owner | Notes |
|---|---|---|---|---|
| `ready` | login wall detected (same page epoch) | `awaiting_person(login_wall)` | core | An older epoch is inert (`State.ts:46`). |
| `busy` | login wall detected | `awaiting_person(login_wall)` | core | Keeps the prior observation. |
| `awaiting_person` | person resumed | `ready` with no snapshot, or `uncertain` if no prior observation | core | Every element ref is stale (`State.ts:51-54`). Resume is person only. |
| `awaiting_person` | cancel | `closed` | core | No action is in flight, so no uncertain outcome. |
| any but `closed` | closed (receipt, revoke, release) | `closed` | core | Absorbing. |
| `uncertain` | any page event | `uncertain` | core | Inert. A refusal receipt may move it (`BrowserAutomation.ts:236-243`). |
| `awaiting_person` | any action except close | refused, rule names `not_actionable` | core | The tool shows this as a refusal text through the plugin's `browserRefusalText`. |

**M4. Browser action** (`nextBrowserAction`, `State.ts:110-121`): `queued -> claimed -> terminal`, or `claimed -> capture_pending -> terminal`. Late and duplicate evidence is inert. Owner: core. The plugin tool waits for `terminal` through the port.

**M5. Controller binding** (relay, `Relay.ts:25-38`, `:50`): `none -> active -> closing`; a changed instance or epoch with pages or captures retained is refused. Owner: core and shell.

**M6. Tool offer per turn** (the only new machine; owner: host `PluginTurnTools`, built).

| State | Event | Next | Notes |
|---|---|---|---|
| `not_offered` | turn starts, plugin active, `turn_tools` and `browser_automation` granted | `offered` | `PluginTurnTools.ts:167-175`. |
| `not_offered` | factory throws or exceeds 2 s | `not_offered` | Logged as `plugin:browser-tools`; the turn does not fail (`:188-190`). |
| `offered` | the port reports no controller | `offered_refusing` | Same as `Tools.ts:84-85`: tools listed, every call refused with a rule. Never silently absent. |
| `offered`, `offered_refusing` | turn ends, cancel or failure | `closed` | `aclose` runs the cleanup once (`PluginTurnTools.ts:105-120`). |
| `offered` | plugin revoked or killed mid-turn | `offered` (this turn) | See "Cleanup custody" and risk R4. The next turn is `not_offered`. |

Failure, cancel, retry and stale events: a stale ref gives a refusal and needs a new snapshot; an uncertain action is never replayed (descriptions, `Tools.ts:18-24`); a cancelled turn aborts the wait through the signal (`Tools.ts:123`). All of this stays in core and in the tool text.

### Cleanup custody per turn

The rule: **no native custody is owned by the plugin.** The relay and the journal hold it (`Relay.ts:11-12`, `:109-114`). This is why the tool half is safe to move.

| Moment | What runs | Owner |
|---|---|---|
| Turn start | factory: `port.begin`. No native effect. | plugin, then port |
| A call in flight | action is `queued` or `claimed` in the journal | core |
| Turn end, cancel, failure | `cleanup` calls `generation.cancelAll()`, which cancels each active action with a 5 s bound (`Tools.ts:93-96`) | plugin calls, core acts |
| Cancel leaves native work unconfirmed | the relay keeps the page and capture in custody; the host reconcile and the disposal wait finish it (`Host.ts:1642-1643`, `:2437-2449`) | core |
| Plugin killed or unmounted mid-turn | the runtime of that turn still runs until the turn ends; its cleanup is held by the turn (`PluginTurnTools.ts:37-41`). The registry entry leaves, so the next turn offers nothing | host |
| Factory late (over 2 s) | the late result is cleaned up at once (`PluginTurnTools.ts:146-152`) | host |

The cleanup has no timeout of its own in `PluggedRuntime.aclose` (`PluginTurnTools.ts:105-120`). The port must keep its own 5 s bound. A test must prove a hung cancel does not hold the turn end.

### Gaps in the turn-tools seam that this move exposes

| Gap | Evidence | Fix (a step) |
|---|---|---|
| The plugin factory does not see the agent's enabled tool list. Core passes it as `only` to `browserTools` (`Host.ts:1437`, `Tools.ts:103`). | `ITurnToolsEntry.factory` has `(session, services, signal)` (`Services.ts:79-85`). | b3: either the host filters the plugged tools by the agent's `tools.enabled` after the union, or `TurnServices` gains a read-only `enabledTools`. Recommended: the host filters. Test: a bound agent with a narrow list sees only its tools. |
| `tools.list` and `topic:browser` read a static list from the host file, because turn tools are not in the registry. | `Commands.ts:755-758`, `:808-809`. | b4: `ITurnToolsEntry` gets an add-only optional `catalogue()` that returns name, description and access rows. The host reads it for `tools.list`. |
| The restriction is resolved in `Host.ts` and passed as an argument. | `Host.ts:1432-1436`. | b0: the port resolves it (`generation.restriction()`). |
| The union reserves names so a plugin tool never shadows core. This forces a flip: both copies cannot be offered. | `PluginTurnTools.ts:78-81`, `Host.ts:1447-1455`. | b3 is a switch, not a parallel run. The parallel run is a test (b2). |
| A revoke mid-turn does not stop calls already offered. | docs/PLUGIN_CAPABILITIES.md:127 (next turn only). | b0: the port checks the plugin's grant at each `prepare` (`capability_denied`). Test it. |

### The native half

**Decision: it stays in core. This plan does not move it.** The reasons:

1. The journal, the relay, the grants and the consent UI are TypeScript in `sessions`, `host`, `storage` and `protocol`. They are not shell code. They are the reason the tools are safe. Moving them is a second, much larger migration.
2. The plugin never calls the shell. The app does (`Automation.ts:31`, `lib.rs:324`). So the tool half does not need `plugin_native_call`.
3. The bridge as specified cannot carry a browser. It is request and response, one call, one audit event (docs/specs/2026-12-18-plugin-native-bridge-spec.md:36-48). The browser controller pushes facts (watchdog, receipts, page releases) and holds custody that outlives a call (docs/BROWSER.md:142; `Relay.ts:109-114`).

So the native half is **blocked on two things**: the bridge (w8, spec only: docs/PLUGIN_CAPABILITIES.md:170-174, nothing in `lib.rs`) **and** a decision to move the journal. If the owner never moves the journal, the bridge is never needed for the browser.

**What the bridge must offer if the native half ever moves.** Named capabilities, each with its own payload schema, consent and grant scope, as the bridge spec requires (spec:9-16). Names follow `native:<cap>` (spec:15). All are `high` risk. The tier rule is the same: bundled auto, user ask, marketplace and self_edited refused now (docs/PLUGIN_CAPABILITIES.md:53).

| Capability | Payload (snake_case) | Consent owner | Grant scope | Audit event |
|---|---|---|---|---|
| `native:browser_pane` | `{ action: open, navigate, close, release, url, expected_page_epoch, engine, profile }` | The shell shows a dialog the first time per plugin and session. An approved tool call stays the person's consent as today. | one pane (one page id) | `native_browser_pane_used` |
| `native:browser_act` | `{ page_id, action: click, type, snapshot, document_id, snapshot_id, element_ref, text }` | The shell. Typed text may carry `{{secret:name}}`; the shell resolves it, the plugin never sees the value. | one page id; synthetic input only | `native_browser_act_used` |
| `native:browser_capture` | `{ page_id, document_id }` | The shell, and only when screenshots were granted | one page id | `native_browser_capture_taken` |
| `native:browser_profile` | `{ mode: fresh, site, registrable_host }` | The shell | one site profile | `native_browser_profile_used` |

The bridge needs more than the spec has. Each is a gap to close in the bridge spec **before** any native step starts:

| Bridge gap | Why |
|---|---|
| An inbound event channel from shell to host (facts, receipts, watchdog, `browser_connect` stream) | The controller pushes; one call and one reply is not enough (docs/BROWSER.md:142). |
| Custody that outlives a call and the plugin | Pages and captures need confirmed release even if the plugin unmounts (`Relay.ts:109-114`, `Host.ts:2437-2449`). The spec says an unmount cancels open calls (spec:43-48): that must not drop custody. |
| A lease model for a grant that is a page, not a plugin | The browser grant lives ten minutes per session (docs/BROWSER.md:48). The bridge grant is per plugin and scope (spec:24-27). |
| The audit write must not store the payload | Page text and typed text are private (spec:50-52 already says so). |
| `isolation: worker` (w9) before any non-bundled plugin may hold these | In-process code is not a sandbox (docs/PLUGIN_CAPABILITIES.md:136-144). |

## Steps

Size is S (under a day), M (1 to 3 days), L (more). Prefix `bt` for the tool half, `bn` for the native half. Each step is one observable behaviour (AGENTS.md). Run only the scoped tests of the files you change while building. Verify with `bun run golden`.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| bt0 | A bundled plugin can read the narrow port: `browser_automation` is in the enum and tier table, `IBrowserAutomationPort` and the kernel service exist, the host implements it over the relay, the sessions unit and the bus. It is enforced: no grant, no port. | `kernel`, `host`, `core` | Capability parse and tier table rows; port refuses without the grant; port never returns `env`, relay, bus or controller identity (a type test); a revoke mid-turn gives `capability_denied` at the next `prepare`; a hung `cancelAll` ends within 5 s | M | none (w0 to w4 built) |
| bt1 | The plugin package exists and mounts with the eight tools built from the port, still **not offered** (the core copy wins the name). Descriptions, schemas, view, fence and refusal text are moved without a byte change. | `plugin-browser-tools`, `config`, `apps/agent-harness-api` | Package typecheck; mount test; the `BrowserTools` description hash test stays green (`tests/guards/EvidenceGate.test.ts`) | M | bt0 |
| bt2 | One shared table runs against the core `browserTools` and the plugin tools and gives equal output | `tests/host`, `tests/fixtures` | Shared table (see "Tests and guards") | M | bt1 |
| bt3 | The flip: the host stops calling `browserTools`. The plugin offers the tools. The agent's `tools.enabled` filter still applies. With no controller the tools are still offered and refuse. | `host`, `plugin-browser-tools` | `tests/host/BrowserSkill.test.ts`, `BrowserDefaultAgent.test.ts` pass unchanged; filter test; no-controller refusal test; a name collision test | M | bt2 |
| bt4 | `tools.list` and `topic:browser` show the plugin tools with the same rows | `kernel` (add-only `catalogue()`), `host` | `tests/host/ToolGroups.test.ts`, `tests/app/ToolGroups.test.ts`, `tests/app/ToolIcons.test.ts`, `tests/cli/rows/ToolGroups.rows.ts` unchanged | S | bt3 |
| bt5 | The core file `packages/host/src/browser/Tools.ts` and its direct tests are deleted. `Fence.ts` moves with the plugin if only the tools use it. The evidence-gate producer imports the plugin path. Docs are updated. | `host`, `plugin-browser-tools`, `tests/guards`, `docs` | Evidence gate: the eight hashes are equal; ratchet guards (`bun run test:guards`) pass; `docs:check` | S | bt4, and one green run of bt2 |
| bt6 | Optional: a bundled plugin hook for the person's "ask before an irreversible submit". Only if a benchmark shows the skill text is not enough. | `plugin-browser-tools` | Dispatch table on the fake agent | S | bt5; a benchmark report |
| bn0 | **Decision gate.** The owner decides if the journal ever moves. Default: no. | none | none | S | none |
| bn1 | **Blocked on the bridge (w8).** Close the bridge gaps above: inbound events, custody that outlives a call, lease model. Spec first. | `docs/specs`, `protocol` | Spec review | M | w8 spec, bn0 = yes |
| bn2 | **Blocked on bn1.** The shell allow-list has the four `native:browser_*` capabilities with payload schemas, consent and audit. | `protocol`, `src-tauri` | Capability and consent table in Rust and TypeScript; fake engine (`FakeEngine`, docs/BROWSER.md:54) | L | bn1 |
| bn3 | **Blocked on bn2.** The journal and relay move behind the bridge. The app stops being the relay. | `sessions`, `host`, `storage`, `app`, `src-tauri` | The shared table again; app tier; manual Windows proof | L | bn2 |
| bn4 | **Blocked on bn3 and w9.** A non-bundled plugin may hold the capabilities. | `kernel`, `host` | Worker proof in the packaged app | L | bn3, w9 |

**Order, short.** bt0, bt1, bt2, bt3, bt4, bt5. Then stop. bt6 only on evidence. bn0 is a question, not work. bn1 to bn4 wait, and the default is that they never start.

What each step needs from the shell: **bt0 to bt6 need nothing from the shell.** No Tauri change, no new command. The shell and the app stay as they are. bn1 to bn4 need the whole bridge.

## Tests and guards

### The shared table (bt2)

One table in a new `tests/host/BrowserToolsShared.test.ts` runs every row against both builders: the core `browserTools` and the plugin tools. It uses the fixtures that exist (`tests/fixtures/normal-browser/Engine.ts`, `tests/host/BrowserTools.test.ts:19`, `:72`, `:88`). Delete the table's core column only in bt5. One behaviour per row (AGENTS.md).

| Row | Expect |
|---|---|
| each of the eight tools: valid input | the same JSON result, key by key |
| each tool: invalid input (strict schema, extra key) | refusal text names `invalid input <path>` |
| `browser_open` with `https://www.google.com` | the canonical URL reaches the journal |
| `browser_type` with an unknown `{{secret:x}}` | refused early; no action written |
| snapshot of a login wall | the page is `awaiting_person`; the next action is refused with `not_actionable` |
| stale element or epoch | refusal; a fresh snapshot is asked for |
| uncertain receipt | outcome `uncertain`; no replay |
| no controller | the tools are listed; every call is refused with the rule |
| controller changed mid-turn | refusal "controller unavailable" |
| profile restriction set | `profile_refused`; the hint text equals `browserRefusalText` (`tests/sessions/BrowserProfileEvaluation.test.ts:113`) |
| output over 90000 characters | `invalid_input` ceiling refusal (`Tools.ts:133-134`) |
| turn end with an action in flight | the action is cancelled; custody retained until reconcile (`tests/host/BrowserTools.test.ts:72`, `:88`) |
| abort signal during the wait | the wait ends; the action is cancelled |
| the same tool names, descriptions and access | equal to `browserToolDescriptions` and `browserToolAccess` |

### Plugin rows (new)

| Row | Expect |
|---|---|
| plugin without `turn_tools` | `capability_denied`; nothing registered |
| plugin without `browser_automation` | the port is refused |
| grant revoked | the next turn does not offer the tools (docs/PLUGIN_CAPABILITIES.md:127) |
| `plugins.kill` | the `turn_tools` stage drops the entry; custody stays in the relay |
| factory over 2 s | nothing offered; turn does not fail |
| agent with a narrow `tools.enabled` | only the named tools are offered |
| provenance | `host.toolOwner(session, "browser_open")` is `browser-tools` |

### Existing tests that must stay green unchanged

`tests/host/BrowserTools.test.ts`, `tests/host/BrowserSkill.test.ts`, `tests/host/BrowserDefaultAgent.test.ts`, `tests/host/BrowserProfileAssociation.test.ts`, `tests/host/BrowserFixtureAuthority.test.ts`, `tests/sessions/BrowserHandoff.test.ts`, `tests/sessions/BrowserProfileEvaluation.test.ts`, `tests/api/BrowserAutomation.test.ts`, `tests/api/BrowserGrants.test.ts`, `tests/api/BrowserImplicitConsent.test.ts`, `tests/api/BrowserCaptures.test.ts`, `tests/app/AutomationHostUi.test.tsx`, `tests/app/BrowserActionConsumer.test.ts`, `tests/e2e/BrowserSkill.test.ts`. They prove the core did not change.

### Guards

- Evidence gate: the eight rows keep their ids and hashes (`tests/guards/evidence-gate.json:20-27`). The text does not change, so no new report is needed. Only the import in `tests/guards/EvidenceGate.test.ts:18` changes. That is a guard file: the owner reviews it. If any word of a description changes, a benchmark report comes first (AGENTS.md, "Evidence gate").
- Ratchet guards: the eight tool names and the event kinds keep one home. `tests/guards/ratchet-exceptions.json` may only shrink. Run `bun run test:guards`.
- New dependency row for the package in `tests/guards/dependencies-recorded.json` (see the `plugin-issue-gate` row at line 160).
- A new guard: the plugin source imports no never-list module and not `@agent-harness/sessions/services`, the relay or the storage package. The port is its only route to the journal.
- The wire strings `browser_automation` has one home in `Capabilities.ts`.

### Golden

There is no browser golden id today. The golden list (docs/GOLDEN.md:108-152) has G50 and G51 for the app tier and nothing for the browser. The live browser run is `bun run test:browser-live` (docs/BROWSER.md:40), which is not a golden step. The WebView2 spec `tests/e2e/Browser.webview2.ts` is not golden either (docs/WEBVIEW2_TESTS.md:33, CDP route blocked, line 7).

Plan:

- **Fast tier:** the shared table and the plugin rows run in `G00-unit` (no new id).
- **Live tier:** add one step, in the style of G62 (`tests/golden/projects/OrchestratorIssueFlow.golden.test.ts`, which mounts the plugin through a plugins list). A bound `web-researcher` session on the fake engine opens a page, takes a snapshot and closes it, through the plugin tools. Needs the owner's id and an entry in `docs/GOLDEN.md`. See the open questions.
- **App tier:** G50 and G51 prove the sidecar starts with the new module. A new golden row is not needed.

## Packaged-app and Tauri risks

Use the checklist of the skill `bundle-safety` for each item.

| Risk | Evidence | Rule |
|---|---|---|
| The plugin does not mount in the packaged app unless it is in the bundled module map and the plugin lists | `apps/agent-harness-api/src/Modules.ts:54`, `:74`, `:125`; `config/plugins.desktop.yaml:79`; `config/plugins.consumer.yaml:35`; `apps/agent-harness-api/src/ConsumerPlugins.ts:27` | Add the row to all of them. Prove it with the compiled sidecar (G50) and a desktop start (G51). |
| `@agent-harness/*` must stay external in the plugin bundle, so there is one `Context` and one registry | docs/specs/2026-12-17-plugin-capabilities-plan.md:182 | Do not bundle the kernel into the plugin. |
| Plugin options are plain data. The port is a service, not an option | plan:181 | Provide the port as a kernel service, not as `{ instance }`. |
| The factory limit is 2 s, hard 5 s (`PluginTurnTools.ts:16-17`). The factory must not wait for the controller. | `Tools.ts:84-85` | `port.begin` answers at once. |
| The app has no Tauri change in bt steps. A second Windows build is still needed to prove the app. | docs/BROWSER.md:44 (build line) | The Windows desktop live run is a manual proof. It cannot run on macOS or Linux (docs/BROWSER.md:164-169). |
| The live pane is driven through UI Automation in the managed app, not through CDP | docs/WEBVIEW2_TESTS.md:7-8 | Use `bun run test:browser-live`, not a CDP spec, for the live proof. |
| Pending proofs of the browser stay pending | docs/BROWSER.md:164-169 | A move of the tools does not clear them. Do not claim they cleared. |
| `windowsHide: true` and a `WORKERS` row apply only to a worker or child process | plan:184 | Not used here. |
| Bundled plugin first mount runs before storage is read; grants remount the plugin | docs/PLUGIN_CAPABILITIES.md:102 | Test that the tools exist in the first turn after start. |

## Docs to update

- `docs/BROWSER.md`: section "Agent control of a visible page" (line 82) and "Skill for agents" (line 88): the tools are now offered by the bundled plugin `browser-tools`. Add a short "Where the code lives" table (plugin, journal, shell).
- `docs/PLUGIN_CAPABILITIES.md`: the capabilities table (line 15-22), the tier table (line 46-55), a new section "Proof: browser tools (bt)" next to "Proof: issue-gate" (line 211), and the status list.
- `docs/PLUGINS.md`: a section "The bundled plugin `browser-tools`" like the one at line 313.
- `docs/AGENTS.md`: the `web-researcher` paragraph (it says the agent "is offered the visible browser tools").
- `docs/BROWSER_PROFILES.md:96`: the profile is resolved by the port.
- `docs/specs/2026-12-17-computer-use-plan.md`: section 2 says "no plugin hook registry" and per-turn tools are not registry entries. Add a note: the tool half of a feature like this can now be a plugin; the native half still cannot.
- `docs/specs/2026-12-18-plugin-native-bridge-spec.md`: add the bridge gaps above to its open questions.
- `docs/GOLDEN.md`: the new live row, if the owner accepts it.
- `CHANGELOG.md`.
- Do **not** edit `docs/README.md` or `docs/specs/README.md` in this change. The owner adds the index rows.

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | The port is a new seam. If it is too wide, it becomes a back door to the journal and the relay. | Verbs only, plain return types, a type test, a guard on imports, `browser_automation` high risk, `marketplace` refused. |
| R2 | `implicitConsent: true` today is set by registered tools only (docs/BROWSER.md:48). A plugin could ask for it. | The host sets it inside `prepare`. The plugin has no argument for it. Test: a call with a hostile argument is ignored. |
| R3 | A guarded description changes by accident in the move (a trailing space, a quote). | A byte-for-byte copy, the eight hashes, and the existing evidence gate test. |
| R4 | A revoke or a kill mid-turn does not stop the calls already offered. | Grant check at each `prepare`; custody is in core, so no native page is stranded. State it in the docs. |
| R5 | A cleanup that hangs holds the end of the turn (no timeout in `PluggedRuntime.aclose`). | The port bounds `cancelAll` to 5 s. A test proves it. |
| R6 | Name drift: core and plugin both offer `browser_open` during bt1 and bt2. | The reserved-name rule keeps the core copy (`PluginTurnTools.ts:78-81`). The flip is one change in bt3. |
| R7 | `SKILL_TURN_TOOLS` still lives in core. A person who turns off the plugin still gets the skill but no tools. | The skill text says what to do when a tool is missing; add a test for a bound agent with the plugin off. |
| R8 | The move is large for a small gain, because the journal stays. | Say so. The gain is a proof that a turn-tools feature with cleanup custody can sit behind a port. Stop after bt5 if the port looks too costly. |
| R9 | An agent that lists tools by name and does not list the skill loses the tools after the move. | A test of `withSkillTurnTools` (`SettingsLadder.ts:270-277`) with the plugin as the offer source. |
| R10 | Cross-platform: the move touches no `cfg(target_os)` code. | Keep it so. Do not edit `src-tauri` in a bt step. |

## Out of scope

- Any change to the Tauri controller, the pane, `lib.rs:324`, the CDP driver or the in-page engine.
- Moving the journal, the relay, the grants, the consent API or the consent UI.
- Any change to the text of a guarded description, the skill or the agent file.
- Giving the orchestrator the browser tools (docs/BROWSER.md:88).
- Implementing the native bridge (w8) or worker isolation (w9). They have their own specs.
- Computer use. It follows the same split, in its own plan.
- A marketplace or `user` build of the browser plugin. The tier refuses it until w9.
- macOS and Linux behaviour (docs/BROWSER.md:126-169).

## Open questions

| # | Question | Recommended default |
|---|---|---|
| 1 | Is the port a new capability `browser_automation`, or a scoped `native:browser`? | `browser_automation`. The port is TypeScript, not shell. Keep `native:*` for the bridge only. |
| 2 | Does `TurnServices` stay unchanged? | Yes. The port is a separate kernel service read through the guarded `ctx`. The never-list boundary stays. |
| 3 | How does the plugin respect the agent's `tools.enabled`? | The host filters the plugged tools after the union. No new field in `TurnServices`. |
| 4 | How are the plugin tools listed in `tools.list` and `topic:browser`? | An add-only `catalogue()` on `ITurnToolsEntry`. |
| 5 | Do the words `BROWSER_TOOL_NAMES` and `SKILL_TURN_TOOLS` stay in core? | Yes. The settings ladder reads them. A test keeps them equal to the plugin's keys. |
| 6 | Do the guarded rows rename to `browser-tools/<id>` (plugin plan:116), or keep their ids? | Keep the ids and hashes. A rename is a separate, owner-approved change to `tests/guards`. |
| 7 | Does the skill `browser-requests` and the agent `web-researcher` move into the plugin as contributions (`contribute_skills`, `contribute_agents`)? | Not in this plan. The skill is an embedded internal skill (`Internal.ts:16`); move it later, in one step, with its own test. |
| 8 | Does a browser hook have a use? | No in bt0 to bt5. Revisit in bt6 only with a benchmark. |
| 9 | Is a live golden step added? | Yes: one, fake engine, G62 style (above). The owner picks the id. |
| 10 | Does the journal ever move (bn0)? | No. Stop at bt5. Revisit only after the bridge (w8) and worker isolation (w9) are built and a second plugin needs the same pattern. |
| 11 | Is the `Fence.ts` file moved, or shared? | Moved, if a search at bt1 shows only the tools import it. If anything else imports it, it stays in core and the plugin imports it by a public entry. |
