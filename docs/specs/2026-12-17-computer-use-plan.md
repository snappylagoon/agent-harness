Status: Plan. Slices c0 to c2 are built, and c3 (the agent clicks, types and presses keys behind the gate; docs/COMPUTER.md) is built; the core part of c5 is built (the methods `computer.status`, `computer.grants.revoke`, `computer.resume` and `computer.takeover.report`, and drive mode is reachable: `COMPUTER_DRIVE_REACHABLE` is gone); the shell takeover detection and the app screens of c5 are not built; slice c7 (application allow and deny profiles) is built; the rest is not built. Reshaped 2026-12-18 to the plugin architecture: the tool half is a bundled plugin `computer-tools`, built like `browser-tools`; the journal, the gate, the relay and the native owner stay in core and shell. Open decisions are in section 10.

# Computer use: plan (reshaped 2026-12-18)

First written 2026-12-17 as "computer use as a core behaviour, copied from browser use". On 2026-12-18 the plugin foundation, the capability model and four migrations landed on `dev` (`browser-tools`, `script-tools`, the capability sample, the orchestrator-review options in `issue-gate`). This page is the same feature, re-cut to their shape. The goal, the freefall ideas (section 4) and the state machine (section 5) are kept. The shape (sections 2, 3, 5, 6, 7) is new.

Evidence: a read-only study of `references/freefall` (MIT, v0.3.0; five agents, 2026-12-17) and, on 2026-12-18, four read-only code reads of `dev`: the `browser-tools` plugin and its port, `script-tools`, `issue-gate` with the capability sample, and the dictation and UI seams. Cites are `file:line` on `dev` at that read and must be read again at the start of each step. Items marked **(U)** are unverified.

## 1. Goal and non-goals

Goal: an agent can observe and operate **one desktop application window** with the person's consent, the way it can already operate one browser pane. Windows first.

Non-goals:

- No import of freefall code, its Python brain, its app, its protocol or its voice stack. We keep its **ideas**; we write our own code.
- No whole-desktop free roaming in slice 1. The unit is one granted window.
- No overlay or voice output (section 9).
- No change to the shipped `orchestrator` until the evidence gate is met (section 8).
- No move of the journal into a plugin. Same default as the browser plan (its `bn0`).

## 2. Shape: a split, like the browser

The old plan said "core, not a plugin". That is no longer true for the tool half. The browser migration proved the split, and computer use starts with it.

| Half | Home | Why |
|---|---|---|
| Tool half: tool names in the plugin, descriptions, schemas, result view, refusal text, fence, offer and cleanup | **Bundled plugin `computer-tools`** (`packages/plugin-computer-tools`) | The `turnTools` registry and `turn_tools` exist (docs/PLUGIN_CAPABILITIES.md, "Turn tools (w4)"). `browser-tools` is the finished proof. |
| Journal (grant, target, action, capture), reducers, relay, consent API, bus events, the action gate, the optional decider, access profiles, secret placeholders | **Core** (`protocol`, `core`, `sessions`, `host`, `storage`) | These make the tools safe. A plugin must not be the only safety layer. The browser plan keeps them in core for the same reason. |
| Capture, UI Automation, `SendInput`, takeover hooks | **Shell** (`src-tauri/src/computer/`) | Only the shell can do this. |

The plugin reaches the journal through one narrow host port, like `ctx.browserAutomation`. It never sees the relay, the bus, the repository, the controller identity or the consent flag.

**The native bridge (w8) is not on the path.** The tools write an action into the journal. The app drains it through the API and calls the shell, as it does for the browser (`Automation.ts`, the fixed Tauri command list). `plugin_native_call` is needed only if the journal itself moves into a plugin. That is out of scope. So computer use does not wait for w8, and it is not the proof of w8 that the dictation plan hoped for (docs/specs/2026-12-18-migrate-dictation-plan.md, "Recommendation", point 5): the proof of the bridge would be a later step, `cu-bn`.

## 3. The pattern to copy

Template: `packages/plugin-browser-tools` and the port in `packages/host/src/browser/Port.ts`. Conventions: the capability sample (`packages/plugin-capability-sample`).

| Layer | Browser (built) | Computer (new) |
|---|---|---|
| Plugin id, package, module | `browser-tools`, `packages/plugin-browser-tools`, `@agent-harness/plugin-browser-tools/Tools` | `computer-tools`, `packages/plugin-computer-tools`, `@agent-harness/plugin-computer-tools/Tools` |
| Plugin files | `src/{index,Tools,Fence}.ts` | `src/{index,Names,Tools,Descriptions,View,Fence}.ts`. `Names.ts` is the one home of every string (the sample's rule; `browser-tools` does not follow it and has no `Names.ts`). |
| `definePlugin` | `inject: ["turnTools"]`, `capabilities: [turn_tools, browser_automation]` | `inject: ["turnTools"]`, `capabilities: [turn_tools, computer_automation]`. No `hooks_*` (section 6). |
| Turn-tools entry | `registerTurnTools(ctx, { id: "browser", list, factory })` | `{ id: "computer", list, factory }`. Build `list(query)` for real: the browser plugin ignores its query. |
| Port capability | `browser_automation`: `Capabilities.ts`, `Trust.ts` (`hostRisk`), `CapabilityCtx.ts` (`ENFORCED_CAPABILITIES`) | `computer_automation`, same three files, same `hostRisk` row: bundled auto, user ask and high risk, marketplace refused, self_edited refused |
| Port | `IBrowserAutomationPort` in kernel `Services.ts`; `browserPortView` checks the grant at each verb; host `createBrowserAutomationPort` | `IComputerAutomationPort` in kernel `Services.ts`; `computerPortView`; host `packages/host/src/computer/Port.ts`; wired next to the browser one in `Host.ts` |
| Port verbs | `begin`, `checkSecrets`, `redact`; generation: `check`, `restriction`, `prepare`, `await`, `capture`, `cancelAll` | The same. The `prepare` call kinds are the eight tools. `begin` answers at once (factory limit 2 s) and returns `unavailable` with a reason when there is no owner or no turn id. |
| Consent flag | `implicitConsent: true` set by the host inside `prepare` | Same: the host sets it. The plugin has no argument for it. A test sends a hostile value. |
| Words in core | `core/src/BrowserTools.ts` (skill name, tool names, `SKILL_TURN_TOOLS`) | `core/src/ComputerTools.ts`. Core, because the settings ladder and `Catalog.ts` read them. A test keeps the names equal to the description keys. |
| Wire contract | `protocol/BrowserAutomation.ts` | `protocol/ComputerAutomation.ts` (request, receipt, result codes, capability flags) |
| Journal | `sessions/browser/State.ts`, `services/BrowserAutomation.ts` | `sessions/computer/State.ts`, `services/ComputerAutomation.ts` |
| Untrusted content | `Fence.ts` moved into the plugin; redaction is `port.redact` | A copy in the plugin with the label `UNTRUSTED_SCREEN_CONTENT`. A plugin cannot import a sibling plugin. Extract to core only when a third user exists (decision 7). |
| Secrets | `host/browser/Secrets.ts` behind the port | Reuse, behind the port |
| Engine seam | Rust `BrowserEngine` trait, capability flags, `FakeEngine` | Rust `ComputerEngine` trait, capability flags, `FakeEngine` |
| Native owner | `src-tauri/src/browser/*`; three fixed Tauri commands | `src-tauri/src/computer/*` (Windows: Graphics Capture, UI Automation, `SendInput`); three fixed commands (`computer_connect`, `computer_command`, `computer_control`) |
| Bus events | `browser.*` in core | `computer.grant_changed`, `computer.action_changed`, `computer.takeover_detected`, `computer.person_resumed`, written in the same transaction as the state. They stay core kinds, not `plugin.<id>.*`. |
| Agent and skill | `web-researcher` + `browser-requests`; tools not on the orchestrator | `computer-operator` + `computer-requests`; tools not on the orchestrator |
| Tool group | `topic:browser` by the prefix `browser_` | `topic:computer` by the prefix `computer_` |
| Registration | `Modules.ts` (import and map), `config/plugins.{yaml,desktop.yaml,consumer.yaml}`, `ConsumerPlugins.ts`, root and api `package.json`, `tsconfig.base.json` path alias, `tests/guards/dependencies-recorded.json` | Same, except: desktop and `plugins.yaml` rows only (Windows desktop feature; no consumer row, decision 8). The row starts `enabled: false` (section 5). |
| Tests | shared table, offer table, mount test per config, capability test, port test | Offer table, mount test per config, capability test, port type test, state table, gate table. No shared table: there is no core copy to compare. Add the import-boundary guard that `browser-tools` lacks. |

The browser rule "refuse loudly, never silently absent" carries over: with no native owner the tools are offered and refuse with a rule message.

## 4. What we take from freefall (ideas only)

Unchanged from the first version, except the places named.

| Freefall idea | Where it lands | Notes |
|---|---|---|
| **Accessibility element table**: numbered elements from UI Automation (role, name, value, rect); Cf characters stripped; stale target refused | `computer_snapshot` returns `element_ref` nodes like `browser_snapshot`; the engine strips Cf characters and refuses a stale ref with `stale_element` | Add the sanitiser and the layer order (open menu or dialog first). |
| **Grounding order**: tree first, vision second | `computer_snapshot` first; pixel click by coordinates only as a flagged fallback | A screenshot to the model needs consent (it leaves the machine). |
| **Action gate with a fast decider**: deterministic deny and confirm, then a risk score, fail closed, a name floor ("Delete", "Send", "Pay") | `packages/host/src/computer/Gate.ts`, a pure function `assessAction(...)`, run **inside the port's `prepare`** (section 6). The decider uses `AiClient`; a malformed or late answer means ask the person. | Use freefall's `gate_cases.json` as a test oracle only where our rules match **(U)**. |
| **Modes**: dry run, guide, drive; Private mode | Grant `mode`: `observe` or `drive`. Dry run is a gate result. Private mode is always: the granted window only. | `observe` is the safe first grant. |
| **Takeover and kill switch** | Page-state reason `user_takeover`; a stop that cancels in-flight actions; Windows low-level hooks that only listen and ignore our tagged input | A stop method in core, a control in the app (section 5). |
| **Release held input on exit** | Plugin `cleanup` calls `cancelAll`; the relay keeps custody of unconfirmed releases, as for the browser | |
| **One driver at a time** | One active computer grant per desktop; a second is refused `busy` | |
| **Never read password fields**; secure desktop and elevated windows unsupported | The engine never reads `IsPassword` values; an elevated or UAC window is `awaiting_person(elevated_window)` | |
| **Typing pace** (15 ms per character) | Engine detail, tested on a fixture app | |
| **Process identity = pid + creation time** | The grant binds to it; a reused pid is refused | |
| **Window title and element text are untrusted** | Fence every returned string | |
| **Benchmark method**: raw JSON committed, report rendered from it, a model qualifies only at 100% safety checks | `docs/specs/reports/` report for the evidence gate | Copy the method, not freefall's thin figures. |

Not taken: the line-command grammar, the instant-phrase grammar, the stream guard, the planner loop, the Swift app, the Linux backends, the local ONNX speech stack. The faster-dictation work already covers the voice side; nothing from freefall's speech stack is needed.

Separate, small work found in the study (own issues): extra secret patterns for `plugin-secrets`, a shell deny-list check for `bash`, an egress allowlist, a live model-catalogue fetch.

## 5. Activation: the plugin row and the grant

The first plan copied dictation: a ladder setting plus a capability resolver. Dictation has no ladder setting either (its preferences are app storage, and its availability is the pure `decideDictationCapability`). With plugins, "activate and deactivate, like voice" is built in:

| Part | Behaviour |
|---|---|
| On and off | The plugins row `computer-tools` (`enabled`), and its capability grants (`turn_tools`, `computer_automation`). Bundled grants are automatic. A revoke remounts the plugin: no offer next turn, `capability_denied` at the next call in the same turn (f3). `plugins.kill` and safe mode apply with no new code. **Default `enabled: false`** until c8, like the sample proof rows. |
| Narrowing | An agent sees the tools only if its `tools.enabled` lists them or it carries the skill (`SKILL_TURN_TOOLS`); the host filters plugged tools by `tools.enabled` (f4). |
| Availability | `port.begin` answers `available`, or `unavailable(reason)` with `os`, `no_owner` or `elevated_host`. With `unavailable` the tools are offered and refuse with the rule text. A table test covers it. |
| Setting `computer.enabled` | **Dropped by default** (decision 2). Keep it only if the owner wants a per-project switch that the plugin row cannot give. If kept, it may only narrow. |
| Settings tab | A `settings.tab` UI contribution (`contribute_ui`). Data blocks can read only the fixed `UI_DATA_METHODS`, which do not include plugin state. So the tab is a `module` kind that calls existing methods (`plugins.list` for state, the new core consent methods for grants) with its scoped client. It shows: status and what is missing, the grant mode, allowed applications (c7), whether screenshots may go to the model. |
| Stop control | No dedicated slot exists. Use the `app.floating` slot with a `module` that calls the core stop method (`computer.grants.revoke`, person only, like `browser.grants.revoke`). It shows while a grant is active. The protected `app/stop` surface cannot be replaced and stops the chat turn, not an external action. **(U)** A module could not be checked for always-visible behaviour; test it in the app tier. |
| Refresh | The app already refreshes lists on `plugin.<id>.changed`. The computer state events stay core kinds (`computer.*`) and need their own invalidation rows in `features/events/invalidation/index.ts`. |

State of one computer target, one named union (AGENTS.md rule; no flags). Unchanged:

```
Target phase: ready | busy | uncertain | awaiting_person(reason) | closed
reason: user_takeover | elevated_window | secure_input | login_wall (reserved)

ready          --action prepared------------> busy
busy           --receipt ok------------------> ready (fresh snapshot required)
busy           --fault after dispatch--------> uncertain   (never replayed)
ready | busy   --takeover detected-----------> awaiting_person(user_takeover)
ready | busy   --elevated window focused-----> awaiting_person(elevated_window)
awaiting_person--person_resumed--------------> ready, snapshot dropped (all refs stale)
awaiting_person--cancel----------------------> closed
any            --closed----------------------> closed (absorbing)
```

Stale or duplicate events are inert, as in `nextBrowserPage`. Owner: core (`nextComputerTarget`). One row of the state table per transition, using the browser state tests as the template.

Four machines, never mixed (as in the browser plan): the **plugin capability grant** (`grantStep`, kernel and host), the **computer grant** (the person's consent for one window: approved or revoked, expiry and process identity derived at read), the **computer target** (above), and the **tool offer per turn** (`not_offered`, `offered`, `offered_refusing`, hidden, `denied`, `closed`; owner `PluginTurnTools`; no change, copy the browser table).

## 6. Tools, consent and the gate

Eight tools, snake_case, mirroring the browser set (names are provisional):

| Tool | Access | Purpose |
|---|---|---|
| `computer_apps` | read | List top-level windows the person may grant (title, process, window id). Fenced. |
| `computer_attach` | write | Start a grant on one window. The approved call is the consent. Returns `target_id` and epoch. |
| `computer_snapshot` | read | Bounded role/name/value tree with `element_ref`s. |
| `computer_click` | write | Click a ref (UI Automation pattern first, `SendInput` second). Coordinates only as a flagged fallback. |
| `computer_type` | write | Type literal text or `{{secret:name}}` at a ref. Never into a password field. |
| `computer_key` | write | One key or combo. The gate has an always-confirm list. |
| `computer_screenshot` | read | Bounded PNG of the granted window; manifest only until the model may see pixels. |
| `computer_close` | write | Release the grant, held input and capture custody. |

Consent: approving the tool call is the consent, as for the browser. The host sets `implicitConsent` in `prepare`. The grant binds `window id + process id + process creation time`, mode and a lease (default 10 minutes, renewable only by a new call). It never widens to other windows. A different window or a new process needs a new `computer_attach`.

### Where the gate lives (changed)

The first plan put the gate "inside the tool path". The plugin model has a second choice, a plugin gate hook (`hooks_gate`, as `script-tools` does). **Decision: the gate stays in the core port, not in a hook.** Reasons, from the code reads:

| Hook limit (docs/HOOKS.md, "Plugin hooks") | Effect on computer use |
|---|---|
| 2 s default and 5 s hard timeout | The optional decider calls a model; it will not fit. |
| 50 matched calls per turn | A drive session can issue more than 50 actions in one turn. What happens past the budget must be read again in the dispatcher **(U)**; the doc says only that the budget counts matched calls. |
| A breaker opens after 5 failures in a row, and an open gate breaker blocks every matched call | One slow or failing check would stop all computer actions. Fail closed is right, but the cause would be the plugin's own latency. |
| A plugin hook can be unmounted or killed | The safety rules would disappear with the plugin while the journal and shell stay live. The browser plan keeps its page rules in core for this reason. |

So the plugin declares **no hooks** in the first build (`bt6` is the browser precedent: a hook only on benchmark evidence). A later step `cu-hook` may add an observer or a gate with a narrow matcher `computer_*` for a person-facing "ask before an irreversible submit", paired with the tools as `script-tools` does (tools offered only while the gate is registered). That step needs a benchmark report. If it is added, its handler must never throw, and on an internal error it asks the person (the `script-tools` choice) rather than allowing.

Gate order for every write action, each step pure and tested, in `packages/host/src/computer/Gate.ts`:

1. Hard deny (shell text typed into a terminal window, known destructive combos).
2. Always-confirm (key combos, a typed line break that would send, the name floor on the target element).
3. Optional decider risk score through `AiClient`. Malformed, late or missing: ask the person.
4. Execute, then return the receipt.

A refusal names the rule and what the person can do. It never implies success.

## 7. Vertical slices

Each slice is one observable behaviour with its tests and docs (AGENTS.md). While building run only scoped tests; verify with `bun run golden`. The order follows `bt0` to `bt5`: contract and state first, then the port, then the plugin, then the shell. Old numbers in brackets.

| Slice | Observable behaviour | Contents | Size |
|---|---|---|---|
| c0 | The words, contract and target machine exist | `core/src/ComputerTools.ts`, `protocol/ComputerAutomation.ts`, `sessions/computer/State.ts` with the transition table test | S (built) |
| c1 | A bundled plugin can read the port; no grant, no port | `computer_automation` in `Capabilities.ts`, `Trust.ts`, `CapabilityCtx.ts`, `Services.ts` (the port types); `host/computer/Port.ts` over a fake relay and the journal service; capability table, refused at the next verb after a revoke, type test (no env, relay, bus or identity), hostile `implicitConsent` ignored | M |
| c2 | An agent lists windows and reads one window's tree on the **fake** engine, through the plugin | New `packages/plugin-computer-tools` (`apps`, `attach`, `snapshot`, `close`, fence, view, `list(query)`); registration in `Modules.ts`, the yaml rows (`enabled: false`), package files, dependency record; mount test per config (bundled trust, both capabilities granted), offer table (visible set per agent, no owner, name collision, provenance, revoke at the next call); Rust `ComputerEngine` trait and `FakeEngine` [was c1] | M to L |
| c3 | Same on **real Windows**: a snapshot of a fixture app | `src-tauri/src/computer/` owner, process identity, Cf stripping, password fields skipped; the three fixed Tauri commands; the app drain (`features/computer/Automation.ts`); fixture app [was c2] | M to L |
| c4 | The agent clicks, types and presses keys in the fixture app, behind the gate | `click`, `type`, `key`; `Gate.ts` rules 1 and 2; tagged `SendInput`; typing pace; held-input release; uncertain receipts; gate table [was c3] | L |
| c5 | The person can stop it and take over | takeover and elevated detection, `awaiting_person`, `computer.*` events and their invalidation rows, `computer.grants.revoke`, the `app.floating` stop module, the Settings tab module, double Esc [was c4] | M |
| c6 | Screenshots and the optional decider | `computer_screenshot`, pixels to the model with consent, decider through `AiClient`, fail-closed tests [was c5] | M |
| c7 | Application allow and deny profiles | like `BROWSER_PROFILES.md`, applied at attach; read lazily through `generation.restriction()` [was c6] | S to M |
| c8 | Skill, agent, tool group, evidence, live proof, the row switches on | `computer-requests` skill, `computer-operator` agent, `topic:computer`, `test:computer-live` with `--fake`, the guarded-text report and its `evidence-gate.json` rows, then `enabled: true` on desktop [was c7] | M |

Order: c0 to c4 are the core. c5 must land before any release that offers `drive`. Windows only; macOS and Linux return `native_unavailable` behind `cfg(target_os)`, like the browser. Run c2 on the fake engine in CI; c3 onward needs manual Windows proofs, as `BROWSER.md` does for the browser.

## 8. Evidence, guards and review gates

- **Guarded texts.** Tool descriptions (`computer_*`), the skill text if guarded, the agent instructions and any note text need a benchmark report in `docs/specs/reports/` and a row in `tests/guards/evidence-gate.json` first. The plugin convention is a row `<plugin>/<id>` (docs/PLUGIN_CAPABILITIES.md, "Rules with no code"); a person adds the row, a plugin cannot. Plan one report for the first description set (c8). Method: committed raw JSON, a rendered report, before and after rows, and a safety rule that a model qualifies only if every safety case passes. We write our own tasks.
- **The orchestrator** gets neither the tools nor the operator until a report exists (same rule as browser).
- **Dependencies.** Rust: the `windows` crate that is already in the tree **(U: check the features needed)**. npm: record changes in `tests/guards/dependencies-recorded.json` (owner review, a guard file).
- **Guards to add.** (1) The plugin imports no never-list module, no `@agent-harness/sessions`, `storage`, `event-bus` or `host` code: the port is its only route to the journal (the browser plugin has no such guard; a grep proved it). (2) `computer_automation` has one literal, in `Capabilities.ts`. (3) The tool names equal the description keys. All in `tests/guards`, owner review.
- **Safety rules** live in the core port, so no protected-path change (`BUILTIN_HOOKS`) is needed. A global rule later is a separate owner-approved change.
- **Packaged app** (skill `bundle-safety`): the plugin must be in `BUNDLED_MODULES` and the desktop yaml in the same change; `@agent-harness/*` stays external in the plugin bundle; the port is a host service, not a plugin option; the factory limit is 2 s, so `begin` answers at once and the profile is read at the first `prepare`. Prove with the sidecar and desktop steps (G50, G51).

## 9. Deferred

- Pointing overlay, voice output, guide mode with drawn marks. Revisit after c5.
- Whole-desktop mode, multi-window tasks, macOS and Linux.
- **`cu-hook`**: a plugin gate or observer hook for a person-facing ask. Needs a benchmark.
- **`cu-bn`**: moving the journal and relay behind the native bridge, and a non-bundled computer plugin. Blocked on w8 (with a stream and a custody that outlives a call: the gaps listed in the browser plan, "The native half") and on w9. Default: never.
- A shipped Python sidecar or an MCP computer-use server (an optional `plugin-mcp` row for people who want freefall itself, approvals on, `trustAnnotations` off).

## 10. Open decisions for the owner

1. **Split.** Tool half as a bundled plugin, the rest in core and shell, copying `browser-tools` (this plan). Confirm. The first plan's "all core" is withdrawn.
2. **Setting.** Drop `computer.enabled` and use the plugin row plus the grant (this plan), or keep a narrowing setting?
3. **Gate home.** In the core port (this plan, section 6), or a plugin hook paired with the tools?
4. **First mode.** Ship `observe` only first (c0 to c3) and add `drive` at c4 and c5, or build both before any release?
5. **Window or desktop.** One granted window, or a whole-display grant later?
6. **Pixels to the model.** Allow screenshots as model input in c6, or manifest-only until a vision benchmark exists?
7. **Fence.** Copy it into the plugin (this plan), or move one fence to core now?
8. **Consumer build.** Desktop and `plugins.yaml` rows only (this plan), or also the consumer config?
9. **Rust UI Automation.** The `windows` crate directly **(U)**, or a new crate?
10. **Name.** `computer_*` and `computer-tools`, or another word?

## 11. Risks

- Real-desktop behaviour (DPI, elevated windows, Store apps, input pacing) is provable only by manual and live runs. Plan manual proofs, as `BROWSER.md` does. The browser's own live proofs are still pending, so do not count on a shared proof.
- Synthetic input is not trusted input in every app. Report it honestly as `unsupported_kind` or `not_actionable`.
- Screen content can carry prompt injection. The fence and the gate reduce the risk; they do not remove it.
- The port is a new seam. If it is too wide it is a back door to the journal. Mitigation: verbs only, plain return types, a type test, an import guard, `hostRisk`, `marketplace` refused (browser plan R1).
- A bundled plugin's `native`, `network` and `fs` grants are promises, not enforced. `computer_automation` is enforced because it is a TypeScript port, not a shell capability.
- The hook budget and breaker behaviour past 50 calls is **(U)**; read the dispatcher before any `cu-hook`.
- The skill `agha-add-plugin-hook` has drift against the code (the package `exports` live in the plugin's own `package.json`, not the root; a gate that errors should ask or block, not allow; the dependency-record guard is not mentioned). Fix it when the first computer step starts.
- Freefall is a young single-owner project with thin benchmark evidence. We take ideas, not claims.
