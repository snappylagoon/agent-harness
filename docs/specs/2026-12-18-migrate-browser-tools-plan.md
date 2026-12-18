# Migrate the browser tools into a plugin: the tool half now, the native half later

Status: bt0 to bt5 built (the tools are the bundled plugin `browser-tools`; the core `browser/Tools` and `browser/Fence` are deleted); bt6 and the bn steps deferred. Updated 2026-12-18.

First written against `dev` at `7321a978`. Updated and every `file:line` cite read again against `dev` at `12d52752`, after [the plugin foundation fixes](2026-12-18-plugin-foundation-fixes-plan.md) (steps f0 to f10) were built. Each step still starts by reading again the code it names. This plan is the follow-up that [the computer use plan](2026-12-17-computer-use-plan.md) (section 2) and [the plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md) (out of scope list) left open. Section 2 of the computer use plan says a plugin cannot own per-turn tools and has no hook registry. That is not true now: the `turnTools` and `hooks` registries are built (docs/PLUGIN_CAPABILITIES.md:113-133). The native part of that plan still holds.

## Goal

Move the browser-use turn tools out of `packages/host` into one bundled plugin. Do it in two halves, and say which half is blocked.

- **Tool half (build now: bt0 to bt5).** The eight `browser_*` tools, their descriptions, schemas, result view, refusal text and the untrusted-content fence. They move onto the `turnTools` registry.
- **Native half (deferred, stays in core).** The Tauri browser pane controller, the consent and grant, and the journal that links them to the tools. They stay in core until the native bridge `plugin_native_call` exists. The bridge is a spec only today (docs/PLUGIN_CAPABILITIES.md:212-216).

Done means: the core file `packages/host/src/browser/Tools.ts` is deleted, one shared test table passed on both versions before the delete, and the tools behave the same in the app.

## What the foundation fixes changed

| Old gap in this plan | State now | How the steps use it |
|---|---|---|
| Plugin factory cannot see the agent's enabled tool list | **CLOSED by f4.** The host filters the plugged tools by `tools.enabled` after the union and refuses a call to a hidden one (`PluginTurnTools.ts:31-32`, `:112-114`; `Host.ts:1411`, `:1458`). | bt3 uses it. It adds no field to `TurnServices`. See the caveat in "Gaps still open". |
| `tools.list` and `topic:browser` read a static list from the host file | **CLOSED by f4.** `ITurnToolsEntry.list(query)` exists (`Services.ts:92-100`). `tools.list` and `skills.list` read it (`Commands.ts:495-510`, `:845-870`). The group row is built from the same plugged rows (`Commands.ts:792-794`), and the `topic:browser` group matches the prefix `browser_` (`packages/core/src/ToolGroups.ts:58`). So a plugin row named `browser_*` is in `topic:browser` with no more code. | bt1 gives the plugin a `list`. bt4 only deletes the two core blocks. No `catalogue()` is added. |
| A revoked grant does not stop calls already offered (R4) | **CLOSED by f3 for `turn_tools`.** Each call checks the grant (`PluginTurnTools.ts:60-66`, `:135-139`) and gives `capability_denied`. | The port still checks `browser_automation` at each verb (it is a second capability). |
| Cleanup has no timeout (R5) | **CLOSED by f3.** Each cleanup and each runtime close is bounded at 5 s and logged as `plugin:<id>` (`PluginTurnTools.ts:21`, `:147-170`). | The port keeps its per-action 5 s cancel. It adds no turn-level bound. |
| Capability rule: implicit set | **CLOSED by f2.** `capabilities` absent means `contribute_*` only. Present means exactly the list (`CapabilityCtx.ts:68`, docs/PLUGIN_CAPABILITIES.md:159-166). | The plugin must list `turn_tools` and `browser_automation` itself. |
| Hook breaker gate | **CLOSED by f0.** An open breaker makes a gate block. An observer is skipped (docs/PLUGIN_CAPABILITIES.md:168-175). | Only bt6 (deferred) is affected. See bt6. |
| Trust tier from the row | **CLOSED by f6** (`Boot.ts:334-349`, `Trust.ts:13-24`). | Row trust is checked in bt1 (R11). |
| `plugin.<id>.changed` in the app; `plugin.audit` scope and `plugins.audit.list` | **CLOSED by f5 and f1.** | Not used by the tools, except that a denied `browser_automation` call shows in the audit trail with no new code. |
| The union reserves names (switch, not parallel run) | **Documented by f10** (docs/PLUGIN_CAPABILITIES.md:195). | bt3 is one switch. The parallel run is the bt2 test. |

## What exists today

### The tool half

Built in bt5: the rows below that cite `packages/host/src/browser/Tools.ts` and `Fence.ts` describe the code as it was at `12d52752`. It now lives in `packages/plugin-browser-tools/src/Tools.ts`, `Fence.ts` and `index.ts`, and the files that imported the host paths import the plugin.

| Part | Where |
|---|---|
| Eight guarded descriptions, `browserToolDescriptions` | `packages/host/src/browser/Tools.ts:16-25` |
| Eight strict zod input schemas | `Tools.ts:26-33` |
| Canonical URL, so the model need not know WHATWG form | `Tools.ts:34-35` |
| The port the tools need: `relay`, optional `secrets`, `bus()` | `Tools.ts:36` |
| Result view without controller identity or typed text, then fenced | `Tools.ts:49-66` |
| Refusal text: names the rule and what the person can do | `Tools.ts:67-75` |
| Tool access: `read` for snapshot and capture read, else `write` | `Tools.ts:76-77` |
| Catalogue rows for `tools.list` and the `topic:browser` group | `Tools.ts:78-80`, used at `packages/host/src/methods/Commands.ts:790` and `:845` (import `:43`) |
| `browserTools(session, services, port, only, restriction)`: one private runtime per turn | `Tools.ts:81-148` |
| With no native controller the tools are still offered and refuse loudly | `Tools.ts:84-85` |
| Per-call check that the controller is the one seen at turn start | `Tools.ts:89-92` |
| Each call: parse, prepare an action in the journal with `implicitConsent: true`, wait on the bus, read the terminal record | `Tools.ts:105-134` |
| Tool timeout 40 s, bus wait 32 s, output ceiling 90000 characters | `Tools.ts:105`, `:122`, `:134` |
| Cleanup custody: `aclose` cancels the actions still active (5 s each), then disposes | `Tools.ts:93-96`, `:144-147` |
| Where the host builds the tools and joins the union | `packages/host/src/Host.ts:1436-1440` (restriction, `browserTools`), `:1452` (reserved names), `:1463` (the union); the port `{ relay, bus }` is built at `:1886`; the factory parameter is `:1390` |
| Words in core: skill name, eight tool names, `SKILL_TURN_TOOLS` | `packages/core/src/BrowserTools.ts:2-5`, exported at `packages/core/src/index.ts:15`; also read by `packages/agent/src/Catalog.ts:34`, `:241` |
| A skill brings its turn tools to an agent that lists tools by name | `packages/sessions/src/SettingsLadder.ts:269-277`, applied at `:299` |
| The skill text and its host registration | `config/skills/browser-requests/SKILL.md`, `packages/plugin-skills/src/Internal.ts:16` and `:52` |
| The shipped agent that is offered the tools | `config/agents/web-researcher.agent.yaml` (docs/BROWSER.md:88) |
| Descriptions are guarded: eight rows, report `2026-12-14-visible-browser-tools-benchmark.md` | `tests/guards/evidence-gate.json:20-27`; the producer imports the host file at `tests/guards/EvidenceGate.test.ts:18` and `:66` |
| Profile restriction resolved at turn build and handed in as a trusted value | `Host.ts:1435-1439`, docs/BROWSER_PROFILES.md:96 |
| Secret placeholders: the store, the early check and the redaction in the fence | `packages/host/src/browser/Secrets.ts`, `Fence.ts:29-39`, `Tools.ts:117`. **The host passes no store** (`Host.ts:1886` gives `{ relay, bus }`): the path is dormant in the app and live only in `tests/host/BrowserSecrets.test.ts`. |
| Files that import `browser/Tools` or `browser/Fence` (they change in bt5) | `tests/host/BrowserTools.test.ts:8`, `BrowserFence.test.ts:3-4`, `BrowserSecrets.test.ts:5`, `BrowserSkill.test.ts:9`, `BrowserDefaultAgent.test.ts:9`, `BrowserAcceptanceEvidence.test.ts:7`, `ToolTopics.test.ts:9`; `tests/api/BrowserImplicitConsent.test.ts:4`; `tests/sessions/BrowserProfileEvaluation.test.ts:4`; `tests/e2e/BrowserSkill.ts:3`; `tests/fixtures/browser-acceptance/Engine.ts:11`, `Evidence.ts:4`; `tests/fixtures/normal-browser/Engine.ts:13`; `tests/guards/EvidenceGate.test.ts:18` |

### The core journal and the native half

| Part | Where |
|---|---|
| Record types: grant, page, action, capture | `packages/sessions/src/browser/State.ts:7-28`, `:82-94` |
| Reducers: page `nextBrowserPage`, action `nextBrowserAction`, capture `nextBrowserCapture` | `State.ts:36-58`, `:110-121`, `:96-107` |
| Grant liveness: approved, not expired, same tenant, same controller | `packages/sessions/src/services/BrowserAutomation.ts:22-24` |
| Person-issued grant and implicit grant (ten minute lease, any public origin) | `BrowserAutomation.ts:43-60`, `:100-105`, `:134-137`; docs/BROWSER.md:48 |
| Revoke (person only; stops open actions, closes pages); login wall after a snapshot; resume (person only) | `BrowserAutomation.ts:275-289`; `:244-247`, `State.ts:68-81` (docs/BROWSER.md:113); `:323-329` |
| Host relay: controller binding, retained pages and captures, fixtures, cleanup wait | `packages/host/src/browser/Relay.ts:6-140` |
| Host methods for the consent UI and the API; the four bus kinds `browser.action_changed`, `browser.grant_changed`, `browser.login_wall_detected`, `browser.person_resumed` | `Host.ts:1621-1636`; `packages/protocol/src/methods/Browser.ts:17-19`; `packages/event-bus/src/Types.ts:8-13`; docs/EVENT_BUS.md:29 |
| The reconcile consumer and the host disposal that refuses while native custody remains | `Host.ts:1644-1651`, `:2437-2452` |
| The repository writes the records and publishes the events in one unit; the app drains pending actions through the API and calls the shell; the fixed Tauri list has three browser commands (`browser_connect`, `browser_command`, `browser_control`) | `packages/storage/src/orm/mikro/repositories/BrowserAutomation.ts:40`; `apps/agent-harness-app/src/features/browser/Automation.ts:31`, `:116-120`; `apps/agent-harness-app/src-tauri/src/lib.rs:324` |
| The native controller (WebView2 CDP on Windows, in-page engine) | `apps/agent-harness-app/src-tauri/src/browser/automation.rs` (1433 lines), `driver/cdp.rs`, `windows.rs` |
| Platform state | docs/BROWSER.md:29-32, `:164-169` |

### The seams the plugin can use

| Seam | Fact |
|---|---|
| `registerTurnTools(ctx, { id, factory, list? })`; id forced to `plugin:<row>:<id>`; gate needs `turn_tools` | `packages/kernel/src/TurnTools.ts:19-23` |
| The factory gets `TurnServices`: `sessionId`, optional `turnId`, `signal`, `log` only; the session is `{ id }` only | `packages/kernel/src/Services.ts:71-77`; `PluginTurnTools.ts:225-232` |
| Per turn, in install order; owner must be active and declare `turn_tools`; fail closed; 2 s factory limit, 5 s maximum | `PluginTurnTools.ts:18-19`, `:60-66`, `:210-246` |
| A tool name that a core tool or an earlier source has is dropped, never shadowed | `PluginTurnTools.ts:115-118`, `:215`; the host passes the names of its own sources at `Host.ts:1449-1458` |
| Cleanup runs once at turn end, cancel and failure, each step bounded at 5 s; `host.toolOwner(sessionId, tool)` gives provenance | `PluginTurnTools.ts:148-170`, docs/PLUGIN_CAPABILITIES.md:133; `Host.ts:1678-1684` |
| A capability-checked host service on `ctx`, checked at each call | the precedent is `ctx.pluginEvents`: `CapabilityCtx.ts:230-235`, provided at `Host.ts:1785-1793` |
| The finished proof to copy | `packages/plugin-issue-gate` (`package.json`, `src/index.ts`, `src/IssueGate.ts`: `definePlugin`, `inject`, `capabilities`); rows in `config/plugins.yaml:153-154`, `config/plugins.desktop.yaml:79-80`, `config/plugins.consumer.yaml:35-36`, `apps/agent-harness-api/src/ConsumerPlugins.ts:27`, `apps/agent-harness-api/src/Modules.ts:54` and `:125` (map starts `:73`) |

## Design

### The finding that shapes the plan

The browser tools are thin. The weight is in the core journal. Every tool call does four things (`Tools.ts:116-134`): it opens a sessions unit (`services.run(env => ...)`), it asks the relay for the controller authority, it subscribes to the bus, and it reads a record. The plugin `TurnServices` gives none of these (`Services.ts:71-77`). This is on purpose: it is the never-list boundary. The foundation plan kept it (gap 18, "decision only": the migration adds its own narrow port).

So the tool half cannot move as a pure copy. It needs a **narrow port** to the core journal. The port is the one new seam in this plan. Without it, step bt0 cannot start.

The native bridge is **not** on the path of the tool half. The plugin does not call Tauri. The tools write an action into the journal. The app reads the journal through the API and calls the shell (`Automation.ts:31`, `lib.rs:324`). The bridge matters only if the journal and the controller owner themselves become plugin code. This plan does not do that.

### Plugin name and capabilities

| Item | Value |
|---|---|
| Plugin id | `browser-tools` |
| Package | `packages/plugin-browser-tools` (copy `packages/plugin-issue-gate`: `package.json`, `src/index.ts`, `src/BrowserTools.ts`, `tsconfig.json`) |
| Module | `@agent-harness/plugin-browser-tools/BrowserTools` |
| Trust | `bundled`: grants are automatic (docs/PLUGIN_CAPABILITIES.md:9, `:46-55`). A path row in `config/plugins.yaml` is `user` unless the module is in the program map (`Boot.ts:349`): see R11. |
| `capabilities` | `turn_tools` and the new `browser_automation`, both listed (f2: nothing is implicit) |
| `inject` | `["turnTools", "browserAutomation"]` |
| Hooks | None in the first build. No hook exists in the browser path today (a search of `packages/host/src/browser` and `BrowserAutomation.ts` finds none). The page rules (login wall, origin rules, profile) are in the journal and stay there. See bt6. |

**The new capability `browser_automation`.** It is the wire string for the narrow port. It is unscoped. It is add-only to `PluginCapability` (`packages/kernel/src/Capabilities.ts`) and has one home there; `CAPABILITY_SCOPES` and `CAPABILITY_POLICY` are exhaustive records, so the compiler lists every place to add it. Tier row: the existing `hostRisk` row (`Trust.ts:41-77`): `bundled` auto, `user` ask and shown as high risk, `marketplace` worker only (refused now), `self_edited` refused. It is enforced from the first build: the port is not handed to a plugin without it. Add it to `ENFORCED_CAPABILITIES` (`CapabilityCtx.ts:33`). It is a TypeScript capability, not a shell one, so it is not `native:<cap>`.

**The port `IBrowserAutomationPort`.** A host-provided service `browserAutomation`, read through the capability-checked `ctx`, the way `ctx.pluginEvents` is (`CapabilityCtx.ts:230`). The guarded view checks the grant at each verb, so a revoke acts at once. It is one object, per turn, with small verbs. It never exposes `env`, the relay, the bus, the controller identity or the repository. Types in the port import only plain types from `@agent-harness/core`.

| Verb | Replaces | Notes |
|---|---|---|
| `begin(sessionId, turnId)` returns a generation handle | `browserTools` start: `port.relay.authority()` at `Tools.ts:84`, session check `:83` | Captures the controller identity. Answers at once; no database wait (the factory limit is 2 s). `turnId` is optional in `TurnServices`: with none, `begin` returns `unavailable`. With no controller it also returns `unavailable`; the tools are still offered and refuse (`Tools.ts:84-85`). |
| `generation.check()` | `check` at `Tools.ts:89-92` | Called before each step. |
| `generation.restriction()` | `sessionBrowserRestriction` at `Host.ts:1436-1439` | Read lazily at the first `prepare`, not in `begin`: it is a database read with a 5 s limit in core, longer than the factory limit. Trusted value; never in a schema, result or note (docs/BROWSER_PROFILES.md:96). |
| `generation.prepare(call)` returns an action id | `prepareBrowserAction` at `Tools.ts:119` | Sets `implicitConsent: true` inside the host, not in the plugin. The plugin cannot ask for a grant of its own choosing. |
| `generation.await(actionId, signal)` returns a terminal view | read and bus wait at `Tools.ts:97-102`, `:121-131` | The 32 s wait and the bus subscription stay in core. |
| `generation.capture(captureId)` | `getBrowserCapture` at `Tools.ts:112` | Session-checked. Returns a plain capture view. |
| `generation.cancelAll()` | `cancel` and `aclose` at `Tools.ts:93-96`, `:144-147` | Runs in the plugin cleanup. 5 s per action as today; the host bound of 5 s per cleanup also applies (`PluginTurnTools.ts:156`). |
| `checkSecrets(text)` and `redact(text)` | `port.secrets.resolve` at `Tools.ts:117`, `secrets.redact` in `Fence.ts:35` | Early refusal of an unknown placeholder, and redaction inside the fence. Both do nothing when the host has no store (today, in the app). The value is resolved only at relay dispatch (`Relay.ts:96`). |

The terminal view the port returns is a small plain type: action id, page id, `state` (`phase`, and the `receipt` type from `@agent-harness/core`) and the capture id (`bc_<action id>`, today `browserCaptureId`, `State.ts:95`). The plugin turns it into the model-facing JSON and fences it. It never gets a record, an `env` or a controller identity.

### What the plugin owns, what core keeps

| Concern | Plugin `browser-tools` | Core (stays) | Shell (stays) |
|---|---|---|---|
| Tool names, descriptions, schemas, canonical URL | yes | the names table `BROWSER_TOOL_NAMES` (words; see below) | none |
| Result view, fence, refusal text | yes (`Fence.ts` moves with it) | none | none |
| Tool access (`read` or `write`), the 40 s timeout, rows for `tools.list` (`list`) | yes | the permission core decides approval from `access`; the host reads the rows (f4) | none |
| Turn offer and cleanup | yes (`turnTools` factory and `cleanup`) | the union, the owner map, the kill stages | none |
| Skill text `browser-requests` | no, stays a core internal skill for now | yes | none |
| `SKILL_TURN_TOOLS` mapping | no | yes (`packages/core/src/BrowserTools.ts`) | none |
| Journal: grant, page, action, capture records and reducers | no | yes (`packages/sessions`) | none |
| Relay, controller binding, native custody, reconcile | no | yes (`packages/host`) | none |
| Consent API, REST scopes, consent UI, bus events | no | yes | the app reads them |
| Access profiles and origin rules | no | yes | none |
| Secret placeholders | calls `checkSecrets` and `redact` | yes (`Secrets.ts`, relay) | none |
| Pane, CDP driver, in-page engine, capture, profile custody | no | no | yes (`src-tauri/src/browser/*`) |

The words stay in core on purpose. `BROWSER_TOOL_NAMES` and `SKILL_TURN_TOOLS` are read by the settings ladder in `packages/sessions` and by `packages/agent/src/Catalog.ts`, which a plugin cannot be an input of. A test keeps the names equal to the description keys (`tests/host/BrowserDefaultAgent.test.ts:66-68`). After the move the test imports the descriptions from the plugin package. The test stays.

### State machines

Three machines are involved. Do not mix them. **The plugin capability grant is not the browser grant.** The first says whether the plugin may offer tools. The second says whether the person's session may drive a page.

**M1. Plugin capability grant** (built, `grantStep`, docs/PLUGIN_CAPABILITIES.md:71-86). The browser plugin is `bundled`, so it goes `(none) -> granted` at declare time. A revoke of `turn_tools` or `browser_automation` remounts the plugin. The next turn does not offer the tools, and a call already offered gets `capability_denied` (f3). Owner: kernel and host. No change.

**M2. Browser grant** (the person's consent for a session). Two records exist: a person-issued exact-origin grant, and an implicit `any_public` grant minted by an approved tool call. Both are `approved` or `revoked` in storage (`State.ts:16`). Expiry and controller change are derived at read time (`BrowserAutomation.ts:22-24`).

| From | Event | To | Owner | Notes |
|---|---|---|---|---|
| (none) | person creates a grant (`browser.grants.create`) | `approved` | core (`authorizeBrowser`) | Needs session Admin, at most ten minutes, public origins only (`BrowserAutomation.ts:46-54`). |
| (none) | an approved tool call with no matching grant | `approved` (implicit) | core (`mintImplicitGrant`) | The call being approved is the consent. The host sets `implicitConsent` (`:134`). The plugin sets nothing. |
| `approved` | time passes `expiresAt`, or the controller instance or epoch changes | not live (derived) | core | No write. The next call mints a new implicit grant, or fresh consent is needed (`BrowserAutomation.ts:23`). |
| `approved` | person revokes | `revoked` | core | Stops open actions, closes pages (`:275-289`). A service caller is refused (`:278`). |
| `revoked` | any event | `revoked` | core | Absorbing. A duplicate revoke returns the record. |

**M3. Browser page** (`nextBrowserPage`, `State.ts:41-58`). This is the table the plugin must never re-implement. The plugin sees only the effect: a refusal text.

| From | Event | To | Owner | Notes |
|---|---|---|---|---|
| `ready`, `busy` | login wall detected (same page epoch) | `awaiting_person(login_wall)` | core | An older epoch is inert (`State.ts:46`). |
| `awaiting_person` | person resumed | `ready` with no snapshot, or `uncertain` if no prior observation | core | Every element ref is stale (`State.ts:51-54`). Resume is person only. |
| `awaiting_person` (cancel), any state but `closed` (receipt, revoke, release) | cancel or closed | `closed` | core | No action is in flight on cancel. `closed` is absorbing. |
| `uncertain` | any page event | `uncertain` | core | Inert. A refusal receipt may move it (`BrowserAutomation.ts:235-239`). |
| `awaiting_person` | any action except close | refused, rule names `not_actionable` | core | The tool shows this as a refusal text through the plugin's `browserRefusalText`. |

**M4. Browser action** (`nextBrowserAction`, `State.ts:110-121`): `queued -> claimed -> terminal`, or `claimed -> capture_pending -> terminal`. Late and duplicate evidence is inert. Owner: core. The plugin tool waits for `terminal` through the port.

**M5. Controller binding** (relay, `Relay.ts:8`, `:30-40`, `:42`): `none -> active -> closing`; a changed instance or epoch with pages or captures retained is refused (`:37`). Owner: core and shell.

**M6. Tool offer per turn** (owner: host `PluginTurnTools`, built).

| State | Event | Next | Notes |
|---|---|---|---|
| `not_offered` | turn starts, plugin active, `turn_tools` granted | `offered` | `PluginTurnTools.ts:218-232`. |
| `not_offered` | factory throws or exceeds 2 s | `not_offered` | Logged as `plugin:browser-tools`; the turn does not fail (`:236-238`). |
| `offered` | the port reports `unavailable` (no controller, no turn id) | `offered_refusing` | Same as `Tools.ts:84-85`: tools listed, every call refused with a rule. Never silently absent. |
| `offered`, `offered_refusing` | the agent's `tools.enabled` has no such name | hidden | The host filter drops it and refuses a call (`PluginTurnTools.ts:112-114`). |
| `offered`, `offered_refusing` | `turn_tools` or `browser_automation` revoked, plugin unmounted or killed mid-turn | `denied` (this turn) | A call gives `capability_denied` (`:135-139`; the port per verb). Custody stays in the relay. The next turn is `not_offered`. |
| `offered`, `offered_refusing`, `denied` | turn ends, cancel or failure | `closed` | `aclose` runs the cleanup once, bounded at 5 s (`:148-170`). |

Failure, cancel, retry and stale events: a stale ref gives a refusal and needs a new snapshot; an uncertain action is never replayed (descriptions, `Tools.ts:18-24`); a cancelled turn aborts the wait through the signal (`Tools.ts:123`). All of this stays in core and in the tool text.

### Cleanup custody per turn

The rule: **no native custody is owned by the plugin.** The relay and the journal hold it (`Relay.ts:13-14`, `:93-94`, `:110-115`). This is why the tool half is safe to move.

At turn start the factory calls `port.begin`: no native effect, no database wait. A call in flight is `queued` or `claimed` in the journal (core). At turn end, cancel or failure, `cleanup` calls `generation.cancelAll()`: it cancels each active action (5 s each, `Tools.ts:94`), and the host bounds the whole cleanup at 5 s. If a cancel leaves native work unconfirmed, the relay keeps the page and capture in custody, and the host reconcile and the disposal wait finish it (`Host.ts:1644-1651`, `:2437-2452`). If the plugin is killed or unmounted mid-turn, the runtime of that turn runs until the turn ends but each call is refused (f3); the next turn offers nothing. A factory that is late (over 2 s) is cleaned up at once (`PluginTurnTools.ts:197-202`).

### Gaps still open

| Gap | Evidence | Fix (a step) |
|---|---|---|
| `TurnServices` has no journal, relay or bus (foundation gap 18, decision only). | `Services.ts:71-77`. | bt0: the narrow port above. This plan's own seam. |
| The restriction is resolved in `Host.ts` and passed as an argument. | `Host.ts:1435-1439`. | bt0: the port resolves it (`generation.restriction()`), lazily. |
| The input of the enabled filter changes. Core passes `tools` as `only`: the host agent's own list, or the registry ids of a bound agent with `mcp` (`Host.ts:1421`, `:1440`; `BoundAgent.ts:95-103`). The f4 filter reads the session's effective `tools.enabled` from the settings ladder, which adds the skill's tools (`Host.ts:1411`; `SettingsLadder.ts:299`). | The two lists can differ. | bt3: a table test of the visible set for four agents: unbound host agent, bound agent with a narrow list and the skill, `web-researcher` (no list), bound agent with `mcp`. The flip must not change who sees the tools. If a row differs, record the difference in the step report and ask the owner. |
| The union reserves names, so both copies cannot be offered. | `PluginTurnTools.ts:115-118`, `Host.ts:1449-1458`. | bt3 is a switch. The parallel run is a test (bt2): call the plugin entry's factory directly, outside the union. |
| `tools.list` rows show `plugin: null` for the browser tools today. A plugin row shows `plugin: "browser-tools"`, and sorts after the script rows. | `Commands.ts:845-870`. | bt4: accept this as the one visible change. Keep the other fields equal. Do not set `skill` on the rows, or `skills.list` gains `linked_tools` for `browser-requests` that it has not today. |

### The native half

**Decision: it stays in core. This plan does not move it.** The reasons:

1. The journal, the relay, the grants and the consent UI are TypeScript in `sessions`, `host`, `storage` and `protocol`. They are not shell code. They are the reason the tools are safe. Moving them is a second, much larger migration.
2. The plugin never calls the shell. The app does (`Automation.ts:31`, `lib.rs:324`). So the tool half does not need `plugin_native_call`.
3. The bridge as specified cannot carry a browser. It is request and response, one call, one audit event (docs/specs/2026-12-18-plugin-native-bridge-spec.md:27-48). The browser controller pushes facts (watchdog, receipts, page releases) and holds custody that outlives a call (docs/BROWSER.md:142; `Relay.ts:110-115`).

So the native half is **blocked on two things**: the bridge (w8, spec only: docs/PLUGIN_CAPABILITIES.md:212-216, nothing in `lib.rs`) **and** a decision to move the journal. If the owner never moves the journal, the bridge is never needed for the browser.

**What the bridge must offer if the native half ever moves.** Four `high` risk capabilities, each with its own payload schema, consent and grant scope (spec:9-16; names `native:<cap>`, spec:15): `native:browser_pane` (open, navigate, close, release; one page id), `native:browser_act` (click, type, snapshot; one page id; the shell resolves `{{secret:name}}`, the plugin never sees the value), `native:browser_capture` (only when screenshots were granted) and `native:browser_profile` (one site profile). Payloads are snake_case. Audit events are `native_browser_<pane|act|capture|profile>_used` (`_taken` for a capture). The tier rule is the same: bundled auto, user ask, marketplace and self_edited refused now (docs/PLUGIN_CAPABILITIES.md:53).

The bridge needs more than the spec has. Each is a gap to close in the bridge spec **before** any native step starts:

| Bridge gap | Why |
|---|---|
| An inbound event channel from shell to host (facts, receipts, watchdog, `browser_connect` stream) | The controller pushes; one call and one reply is not enough (docs/BROWSER.md:142). |
| Custody that outlives a call and the plugin | Pages and captures need confirmed release even if the plugin unmounts (`Relay.ts:110-115`, `Host.ts:2437-2452`). The spec says an unmount cancels open calls (spec:48): that must not drop custody. |
| A lease model for a grant that is a page, not a plugin | The browser grant lives ten minutes per session (docs/BROWSER.md:48). The bridge grant is per plugin and scope (spec:12-16). |
| The audit write must not store the payload | Page text and typed text are private (spec:50-52 already says so). |
| `isolation: worker` (w9) before any non-bundled plugin may hold these | In-process code is not a sandbox (docs/PLUGIN_CAPABILITIES.md:135-145). |

## Steps

Size is S (under a day), M (1 to 3 days), L (more). Prefix `bt` for the tool half, `bn` for the native half. Each step is one observable behaviour (AGENTS.md). While building, run only the scoped tests of the files you change. Verify with `bun run golden` (see "Scope for the implementation swarm").

| Step | Behaviour | Packages | Tests | Size | Depends on | Now? |
|---|---|---|---|---|---|---|
| bt0 | A bundled plugin can read the narrow port: `browser_automation` is in the enum, the tier table and `ENFORCED_CAPABILITIES`; `IBrowserAutomationPort` and the guarded `ctx.browserAutomation` view exist; the host implements the port over the relay, the sessions unit and the bus. No grant, no port. A revoke is refused at the next verb. | `kernel`, `host` | Capability table rows; port refused without the grant and after a revoke; port never returns `env`, relay, bus or controller identity (a type test); a hostile `implicitConsent` argument is ignored | M | none (w0 to w4 and f0 to f6 built) | **build** |
| bt1 | The plugin package exists and mounts with the eight tools built from the port, and a `list` for `tools.list`. It is **not offered**: the core copy wins the name. Descriptions, schemas, view, fence and refusal text are moved without a byte change. | `plugin-browser-tools`, `config`, `apps/agent-harness-api` | Mount test (bundled, both capabilities granted, entry present, `list` rows equal the descriptions); the evidence gate stays green | M | bt0 | **build** |
| bt2 | One shared table runs against the core `browserTools` and the plugin entry's factory and gives equal output | `tests/host`, `tests/fixtures` | The shared table (see "Tests and guards") | M | bt1 | **build** |
| bt3 | The flip: the host stops calling `browserTools`. The plugin offers the tools. The agent's `tools.enabled` filter applies (f4). With no controller the tools are still offered and refuse. | `host`, `plugin-browser-tools` | `tests/host/BrowserSkill.test.ts` and `BrowserDefaultAgent.test.ts` pass unchanged; one offer table (visible set for four agents, no-controller refusal, name collision, provenance, revoke at the next call) | M | bt2 | **build** |
| bt4 | `tools.list` and `topic:browser` show the plugin rows. The two core blocks and the `browserToolCatalogue` import are deleted from `Commands.ts`. | `host` | `tests/host/Commands.test.ts:375-382` passes unchanged (rows once, access, enabled, `topic:browser`); one new row: `plugin` is `browser-tools` | S | bt3 | **build** |
| bt5 | The core files `packages/host/src/browser/Tools.ts` and `Fence.ts` are deleted. The shared table drops its core column. The files that import them point at the plugin package. The evidence-gate producer imports the plugin path. Docs are updated. | `host`, `plugin-browser-tools`, `tests`, `docs` | Evidence gate: the eight hashes are equal; `bun run test:guards`; `docs:check`; typecheck | S | bt4, and one green run of bt2 | **build** |
| bt6 | Optional: a bundled plugin hook for the person's "ask before an irreversible submit", only if a benchmark shows the skill text is not enough. A gate with an open breaker blocks every browser call (f0): choose observer or gate on evidence. | `plugin-browser-tools` | Dispatch table on the fake agent | S | bt5; a benchmark report in `docs/specs/reports/` | **deferred** |
| bn0 | **Decision gate.** The owner decides if the journal ever moves. Default: no. | none | none | S | none | **deferred** |
| bn1 | **Blocked on the bridge (w8).** Close the bridge gaps above: inbound events, custody that outlives a call, lease model. Spec first. | `docs/specs`, `protocol` | Spec review | M | w8 spec, bn0 = yes | **deferred** |
| bn2 | **Blocked on bn1.** The shell allow-list has the four `native:browser_*` capabilities with payload schemas, consent and audit. | `protocol`, `src-tauri` | Capability and consent table in Rust and TypeScript; fake engine (`FakeEngine`, docs/BROWSER.md:54) | L | bn1 | **deferred** |
| bn3 | **Blocked on bn2.** The journal and relay move behind the bridge. The app stops being the relay. | `sessions`, `host`, `storage`, `app`, `src-tauri` | The shared table again; app tier; manual Windows proof | L | bn2 | **deferred** |
| bn4 | **Blocked on bn3 and w9.** A non-bundled plugin may hold the capabilities. | `kernel`, `host` | Worker proof in the packaged app | L | bn3, w9 | **deferred** |

**Order, short.** bt0, bt1, bt2, bt3, bt4, bt5, one after the other. Then stop. bt6 only on evidence. bn0 is a question, not work. bn1 to bn4 wait, and the default is that they never start. **bt0 to bt6 need nothing from the shell.** No Tauri change, no new command.

## Tests and guards

### The shared table (bt2)

One table in a new `tests/host/BrowserToolsShared.test.ts` runs every row against both builders: the core `browserTools` and the plugin entry's factory. The plugin side calls the factory taken from `kernel.root.turnTools.list()` directly, so the name rule of the union does not hide it. It uses the fixtures that exist (`tests/fixtures/normal-browser/Engine.ts`, the setup at `tests/host/BrowserTools.test.ts:17-21`, the cases at `:53` and `:81`). Delete the core column only in bt5. One behaviour per row (AGENTS.md).

| Row | Expect |
|---|---|
| each of the eight tools: valid input | the same JSON result, key by key |
| each tool: invalid input (strict schema, extra key) | refusal text names `invalid input <path>` |
| `browser_open` with `https://www.google.com` | the canonical URL reaches the journal |
| `browser_type` with an unknown `{{secret:x}}` (a test store) | refused early; no action written |
| snapshot of a login wall | the page is `awaiting_person`; the next action is refused with `not_actionable` |
| stale element or epoch | refusal; a fresh snapshot is asked for |
| uncertain receipt | outcome `uncertain`; no replay |
| no controller | the tools are listed; every call is refused with the rule |
| controller changed mid-turn | refusal "controller unavailable" |
| profile restriction set | `profile_refused`; the hint text equals `browserRefusalText` (`tests/sessions/BrowserProfileEvaluation.test.ts:113`) |
| output over 90000 characters | `invalid_input` ceiling refusal (`Tools.ts:134`) |
| turn end with an action in flight | the action is cancelled; custody retained until reconcile |
| abort signal during the wait | the wait ends; the action is cancelled |
| the same tool names, descriptions and access | equal to `browserToolDescriptions` and `browserToolAccess` |

### Plugin rows (new, in the bt3 offer table)

Rows: a plugin without `turn_tools` gets `capability_denied` and registers nothing; a plugin without `browser_automation` is refused the port; a revoke of either grant mid-turn gives `capability_denied` at the next call and no offer next turn; `plugins.kill` drops the entry and custody stays in the relay; a factory over 2 s offers nothing and the turn does not fail; an agent with a narrow `tools.enabled` is offered only the named tools and a hidden call is refused as unknown; `host.toolOwner(session, "browser_open")` is `browser-tools`.

### Existing tests that must stay green unchanged

`tests/host/BrowserSkill.test.ts` (its import of the descriptions is re-pointed in bt5, its cases are not), `tests/host/BrowserDefaultAgent.test.ts` (same), `tests/host/Commands.test.ts:375-382`, `tests/host/BrowserProfileAssociation.test.ts`, `tests/host/BrowserFixtureAuthority.test.ts`, `tests/sessions/BrowserHandoff.test.ts`, `tests/sessions/BrowserProfileEvaluation.test.ts`, `tests/api/BrowserAutomation.test.ts`, `tests/api/BrowserGrants.test.ts`, `tests/api/BrowserImplicitConsent.test.ts`, `tests/api/BrowserCaptures.test.ts`, `tests/app/AutomationHostUi.test.tsx`, `tests/app/BrowserActionConsumer.test.ts`, `tests/e2e/BrowserSkill.test.ts`. They prove the core did not change.

**Not unchanged.** `tests/host/BrowserTools.test.ts` calls `browserTools` directly (`:72`, `:88`). Its cases move into the shared table in bt2 and the file is deleted in bt5. `BrowserFence.test.ts` and `BrowserSecrets.test.ts` move with `Fence.ts` and the view. The other direct importers in the "What exists today" table change only an import path in bt5.

### Guards

- Evidence gate: the eight rows keep their ids and hashes (`tests/guards/evidence-gate.json:20-27`). The text does not change, so no new report is needed. Only the import in `tests/guards/EvidenceGate.test.ts:18` changes (a guard file: the owner reviews it). A changed word needs a benchmark report first (AGENTS.md).
- Ratchet guards: tool names and event kinds keep one home; `ratchet-exceptions.json` only shrinks. Run `bun run test:guards`. The wire string `browser_automation` has one home in `Capabilities.ts`.
- New dependency row in `tests/guards/dependencies-recorded.json` (like `plugin-issue-gate`, line 160; owner review).
- A new guard: the plugin source imports no never-list module and not `@agent-harness/sessions`, the relay, the event bus or the storage package. The port is its only route to the journal.

### Golden

There is no browser golden id today. G50 and G51 are the app tier (docs/GOLDEN.md:144-145); the live browser run `bun run test:browser-live` (docs/BROWSER.md:40) and `tests/e2e/Browser.webview2.ts` (docs/WEBVIEW2_TESTS.md:33) are not golden. **Fast tier:** the shared table and the plugin rows run in `G00-unit` (no new id). **Live tier:** one new step is proposed, in the style of G62 (`tests/golden/projects/OrchestratorIssueFlow.golden.test.ts`, docs/GOLDEN.md:150, `:185`): a bound `web-researcher` session on the fake engine opens a page, takes a snapshot and closes it, through the plugin tools. It needs the owner's id and a `docs/GOLDEN.md` entry; the swarm does not add it (question 9). **App tier:** G50 and G51 prove the sidecar starts with the new module; no new row.

## Packaged-app and Tauri risks

Use the checklist of the skill `bundle-safety` for each item.

| Risk | Evidence | Rule |
|---|---|---|
| The plugin does not mount in the packaged app unless it is in the bundled module map and the plugin lists | `apps/agent-harness-api/src/Modules.ts:54`, `:73`, `:125`; `config/plugins.desktop.yaml:79`; `config/plugins.consumer.yaml:35`; `apps/agent-harness-api/src/ConsumerPlugins.ts:27` | Add the row to all of them. Prove it with the compiled sidecar (G50) and a desktop start (G51). |
| `@agent-harness/*` must stay external in the plugin bundle, so there is one `Context` and one registry | docs/specs/2026-12-17-plugin-capabilities-plan.md:182 | Do not bundle the kernel into the plugin. |
| Plugin options are plain data. The port is a service, not an option | plan:181 | Provide the port as a host service on `ctx`, not as `{ instance }`. |
| The factory limit is 2 s, hard 5 s (`PluginTurnTools.ts:18-19`). The factory must not wait for the controller or the database. | `Tools.ts:84-85`, `Host.ts:1436-1439` | `port.begin` answers at once; the restriction is read at the first `prepare`. |
| The app has no Tauri change in bt steps. A second Windows build is still needed to prove the app. | docs/BROWSER.md:44 (build line) | The Windows desktop live run is a manual proof. It cannot run on macOS or Linux (docs/BROWSER.md:164-169). |
| The live pane is driven through UI Automation, not CDP. Pending proofs stay pending. | docs/WEBVIEW2_TESTS.md:7-8; docs/BROWSER.md:164-169 | Use `bun run test:browser-live` for the live proof. A move of the tools clears no pending proof. |
| Bundled plugin first mount runs before storage is read; grants remount the plugin | docs/PLUGIN_CAPABILITIES.md:102 | Test that the tools exist in the first turn after start. |

## Docs to update

Done in bt0 (capability, tier) and bt5 (the rest). A page changes with the code it describes. `docs/BROWSER.md` (sections at lines 80 and 88: the tools are offered by the bundled plugin `browser-tools`; add a "Where the code lives" table). `docs/PLUGIN_CAPABILITIES.md` (capability table `:15-22`, tier table `:46-55`, a section "Proof: browser tools (bt)" after `:255`, status `:259`). `docs/PLUGINS.md` (a section like `:313`). `docs/AGENTS.md:100` (`web-researcher`). `docs/BROWSER_PROFILES.md:96` (the port resolves the profile). `docs/specs/2026-12-17-computer-use-plan.md` (a note under section 2: the tool half can be a plugin, the native half cannot). `docs/specs/2026-12-18-plugin-native-bridge-spec.md` (the bridge gaps as open questions). `docs/GOLDEN.md` (the live row, if accepted). `CHANGELOG.md`. Do **not** edit `docs/README.md` or `docs/specs/README.md`: the owner adds the index rows.

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | The port is a new seam. If it is too wide, it becomes a back door to the journal and the relay. | Verbs only, plain return types, a type test, a guard on imports, `browser_automation` high risk, `marketplace` refused. |
| R2 | `implicitConsent: true` today is set by registered tools only (docs/BROWSER.md:48). A plugin could ask for it. | The host sets it inside `prepare`. The plugin has no argument for it. Test: a call with a hostile argument is ignored. |
| R3 | A guarded description changes by accident in the move (a trailing space, a quote). | A byte-for-byte copy, the eight hashes, and the existing evidence gate test. |
| R4, R5 | **Closed by f3**: a revoke or kill mid-turn refuses the next call (`turn_tools`), and a hung cleanup no longer holds the turn end (5 s). `browser_automation` is a second grant. | The guarded port view checks it at each verb. Custody is in core, so no native page is stranded. Test it (bt0). |
| R6 | Name drift: core and plugin both offer `browser_open` during bt1 and bt2. | The reserved-name rule keeps the core copy (`PluginTurnTools.ts:115-118`). The flip is one change in bt3. |
| R7 | `SKILL_TURN_TOOLS` still lives in core. A person who turns off the plugin still gets the skill but no tools. | The skill text says what to do when a tool is missing; add a test for a bound agent with the plugin off. |
| R8 | The move is large for a small gain, because the journal stays. | Say so. The gain is a proof that a turn-tools feature with cleanup custody can sit behind a port. Stop after bt5 if the port looks too costly. |
| R9 | An agent that lists tools by name and does not list the skill loses the tools after the move. | A test of `withSkillTurnTools` (`SettingsLadder.ts:273-277`) with the plugin as the offer source; part of the bt3 visible-set table. |
| R11 | A path row in `config/plugins.yaml` is trust `user` unless the module is in the program map (`Boot.ts:349`, `CapabilityCtx.ts:115-118`). The grants would then be "ask", and the tools silently not offered. | bt1 test: `plugins.list` shows `trust: bundled` and both capabilities `granted` for each of the three configs. Use the package specifier if the path row is `user`. |
| R12 | `TurnServices.turnId` is optional. Core uses it for the request id and the scope. | `begin` returns `unavailable` with none; a table row. |
| R13 | The fence redacts secrets, and the host passes no secret store today. A port without `redact` would drop the redaction in tests that use a store. | The port has `checkSecrets` and `redact`; the shared table has one row with a test store. |
| R14 | The view type: fixtures compare output to `browserActionToolView(record)` built from a journal record. | The plugin view takes the plain terminal view (record fields `id`, `pageId`, `state`, plus the capture id). bt5 re-points the fixtures and keeps the byte comparison. |

## Out of scope

Any change to the Tauri controller, the pane, `lib.rs:324`, the CDP driver or the in-page engine. Moving the journal, the relay, the grants, the consent API or the consent UI. Any change to the text of a guarded description, the skill or the agent file. Giving the orchestrator the browser tools (docs/BROWSER.md:88). The native bridge (w8) and worker isolation (w9): they have their own specs. Computer use: it follows the same split, in its own plan. A marketplace or `user` build of the browser plugin (the tier refuses it until w9). macOS and Linux behaviour (docs/BROWSER.md:126-169).

## Open questions

| # | Question | Recommended default |
|---|---|---|
| 1 | Is the port a new capability `browser_automation`, or a scoped `native:browser`? | `browser_automation`. The port is TypeScript, not shell. Keep `native:*` for the bridge only. |
| 2 | Does `TurnServices` stay unchanged? | Yes. The port is a separate host service read through the guarded `ctx`. The never-list boundary stays. |
| 3, 4 | The enabled list, and `tools.list` with `topic:browser`? | **Settled by f4.** The host filter and the entry's `list(query)`. No `catalogue()`. bt3 tests that the visible set does not change. |
| 5 | Do the words `BROWSER_TOOL_NAMES` and `SKILL_TURN_TOOLS` stay in core? | Yes. The settings ladder and `Catalog.ts` read them. A test keeps them equal to the plugin's keys. |
| 6 | Do the guarded rows rename to `browser-tools/<id>` (the evidence rule of docs/PLUGIN_CAPABILITIES.md:196), or keep their ids? | Keep the ids and hashes. A rename is a separate, owner-approved change to `tests/guards`. |
| 7 | Do the skill `browser-requests` and the agent `web-researcher` move into the plugin as contributions (`contribute_skills`, `contribute_agents`)? | Not in this plan. The skill is an embedded internal skill (`Internal.ts:16`); move it later, in one step, with its own test. |
| 8 | Does a browser hook have a use? | No in bt0 to bt5. Revisit in bt6 only with a benchmark. |
| 9 | Is a live golden step added? | Yes, one, fake engine, G62 style. The owner picks the id. Not part of the first swarm. |
| 10 | Does the journal ever move (bn0)? | No. Stop at bt5. Revisit only after the bridge (w8) and worker isolation (w9) are built and a second plugin needs the same pattern. |
| 11 | Is the `Fence.ts` file moved, or shared? | **Moved.** A search at `12d52752` shows only `Tools.ts` and `tests/host/BrowserFence.test.ts` import it. It needs `SecretPlaceholders` only as a type: the plugin uses the port's `redact`. |

## Scope for the implementation swarm

Context: this section tells the swarm what to build, in which order, and which files each step may edit. Build **bt0 to bt5, one step after the other**. Do not build bt6 or any bn step.

### Steps to build now

| Step | Owner of these files (no other step edits them in the same wave) |
|---|---|
| bt0 | Kernel: `packages/kernel/src/Capabilities.ts`, `Trust.ts`, `CapabilityCtx.ts`, `Services.ts`, `index.ts`. Host: new `packages/host/src/browser/Port.ts`; **`packages/host/src/Host.ts`** (one added provide next to `pluginEvents`, `:1785`). Docs: `docs/PLUGIN_CAPABILITIES.md` (capability and tier rows only). Tests: new `tests/kernel/BrowserAutomationCapability.test.ts`, `tests/host/BrowserPort.test.ts`. |
| bt1 | New `packages/plugin-browser-tools/` (all of it); `config/plugins.yaml`, `config/plugins.desktop.yaml`, `config/plugins.consumer.yaml`; `apps/agent-harness-api/src/ConsumerPlugins.ts`, `apps/agent-harness-api/src/Modules.ts`; new `tests/plugins/BrowserToolsMount.test.ts` (or the folder the other plugin mount tests use). Not `Host.ts`, not `Tools.ts`. Copy the text; do not move it yet. |
| bt2 | New `tests/host/BrowserToolsShared.test.ts` only. Fixtures under `tests/fixtures` are read, not changed. |
| bt3 | **`packages/host/src/Host.ts`** (remove the `browserTools` import `:7`, the `browser` parameter `:1390`, `restriction` and `visibleBrowser` `:1435-1440`, the entry in `:1452` and `:1463`, the port argument at `:1886`; keep `sessionBrowserRestriction` for the port). `packages/plugin-browser-tools/src/*` (fixes only). New `tests/host/BrowserToolsOffer.test.ts`. |
| bt4 | **`packages/host/src/methods/Commands.ts`** only (delete `:43`, `:790` with its `known` entry, `:845-848` and the `turnTools` use). Extend `tests/host/Commands.test.ts:375-382` by one row. |
| bt5 | Delete `packages/host/src/browser/Tools.ts` and `Fence.ts`; delete `tests/host/BrowserTools.test.ts`; re-point the importers listed in "What exists today" (tests, fixtures, `tests/guards/EvidenceGate.test.ts:18` and the `dependencies-recorded.json` row: **owner review**); move `BrowserFence.test.ts` and `BrowserSecrets.test.ts` beside the plugin; drop the core column of the shared table; docs listed in "Docs to update" (`docs/BROWSER.md`, `PLUGINS.md`, `AGENTS.md`, `BROWSER_PROFILES.md`, `PLUGIN_CAPABILITIES.md` proof section, the two spec notes, `CHANGELOG.md`). |

**Shared files, one editor at a time:** `Host.ts` (bt0, then bt3), `Commands.ts` (bt4), `Capabilities.ts`, `Trust.ts`, `CapabilityCtx.ts`, `Services.ts` and the kernel `index.ts` (bt0), `Modules.ts`, `ConsumerPlugins.ts` and the three `config/plugins*.yaml` (bt1), `docs/PLUGIN_CAPABILITIES.md` (bt0, then bt5), `tests/guards/*` (bt5, owner review). Steps run in series, so a file touched by two steps is edited in order, never in parallel. No step edits `packages/sessions`, `packages/storage`, `packages/protocol`, `apps/agent-harness-app` or `src-tauri`.

### Steps deferred, and why

| Step | Why deferred |
|---|---|
| bt6 | A change to model-read text or a new hook needs a benchmark report in `docs/specs/reports/` first (AGENTS.md, "Evidence gate"). No report exists. |
| bn0 | An owner decision, not work. Default: the journal stays in core. |
| bn1 to bn4 | They stay in core and are blocked on the native bridge (w8, spec only) and on worker isolation (w9, spec only). The bridge cannot carry the browser yet (see "The native half"). |

### Minimal tests

One focused test file per step (bt0 has two: kernel and host), one table in each, no full suite. While building, run only the file you wrote or changed.

| Step | The one test |
|---|---|
| bt0 | Table: parse of `browser_automation`; tier row per tier; refused without a grant; refused at the next verb after a revoke. Host file: type test (no `env`, relay, bus or controller identity); hostile `implicitConsent` ignored. |
| bt1 | Mount: `trust` bundled and both capabilities granted in each config; entry registered; `list` rows equal `browserToolDescriptions` and `browserToolAccess`; not in the turn union yet. |
| bt2 | The shared table, run against core and plugin. It must be green **before** bt3 starts. |
| bt3 | The offer table: visible set for four agents, no controller, name collision, provenance, revoke at the next call. `BrowserSkill.test.ts` and `BrowserDefaultAgent.test.ts` unchanged. |
| bt4 | `Commands.test.ts:375-382` unchanged, plus `plugin` is `browser-tools`. |
| bt5 | Shared table (plugin column only) and the moved fence and secrets tests. The final gate: `bun run golden --tier=fast --only=G00-guards,G00-docs,G00-typecheck`. Do not run `bun test` whole. |

### What a verifier checks by grep

Run from the repo root, after the step named.

| After | Check | Expect |
|---|---|---|
| bt0 | `grep -rn "browser_automation" packages --include=*.ts` | one literal, in `Capabilities.ts` (other files use `PluginCapability.BrowserAutomation`) |
| bt0 | `grep -n "implicitConsent" packages/host/src/browser/Port.ts` | one hit, set by the host; none in `packages/plugin-browser-tools` |
| bt1 | `grep -rn "@agent-harness/sessions\|@agent-harness/storage\|@agent-harness/event-bus\|browser/Relay" packages/plugin-browser-tools/src` | no hit |
| bt1 | `grep -rn "plugin-browser-tools" config apps/agent-harness-api/src` | the three plugin files, `ConsumerPlugins.ts`, `Modules.ts` (two lines) |
| bt3 | `grep -n "visibleBrowser\|browserTools(" packages/host/src/Host.ts` | no hit |
| bt4 | `grep -rn "browserToolCatalogue" packages` | no hit |
| bt5 | `ls packages/host/src/browser/Tools.ts packages/host/src/browser/Fence.ts` | both missing |
| bt5 | `grep -rn "browser/Tools\"\|browser/Fence\"" packages tests scripts` | no hit |
| bt1, bt5 | `git diff --stat -- tests/guards/evidence-gate.json` | empty (eight rows, same sha256) |
| all | `git diff --stat -- packages/sessions packages/storage packages/protocol apps/agent-harness-app` | empty; and `BROWSER_TOOL_NAMES`, `SKILL_TURN_TOOLS` still in `packages/core/src` |
