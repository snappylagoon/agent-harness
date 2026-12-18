Status: Plan (nothing built). Redesign of the first freefall extraction idea: computer use as a core behaviour of agha, built on the browser-use pattern, with ideas (not code) taken from freefall. Open decisions are in section 10.

# Computer use: plan — 2026-12-17

Evidence: a read-only study of `references/freefall` (MIT, v0.3.0, one squashed commit; five agents, 2026-12-17) and a read of the browser-use code and docs (`docs/BROWSER.md`, `packages/host/src/browser/Tools.ts`, `packages/sessions/src/browser/State.ts`, `packages/core/src/BrowserTools.ts`, `Host.ts:1386`). Items marked **(U)** are unverified.

## 1. Goal and non-goals

Goal: an agent can observe and operate **one desktop application window** with the person's consent, the way it can already operate one browser pane. Windows first.

Non-goals:

- No import of freefall code, its Python brain, its app, its protocol or its voice stack. We keep its **ideas**; we write our own code.
- No whole-desktop free roaming in slice 1. The unit is one granted window.
- No overlay or voice output in this plan (section 9).
- No change to the shipped `orchestrator` until the evidence gate is met (section 8).

## 2. Why core, not a kernel plugin

The browser feature is a **core behaviour**: contract in `packages/protocol`, words in `packages/core`, state machines in `packages/sessions`, turn tools in `packages/host`, native controller in `src-tauri`. A kernel plugin (`definePlugin`) cannot do three things this feature needs:

| Need | Why a plugin cannot |
|---|---|
| Native OS control (capture, UI Automation, input) | Plugins are TypeScript on Bun. Native control lives in the Tauri shell, as for the browser pane. |
| Per-turn tools bound to a session, with consent and cleanup custody | Browser tools are **turn tools** built in `Host.ts` each turn, not registry entries. |
| New safety hooks | Hooks are `BUILTIN_HOOKS` (`packages/host/src/BuiltinHooks.ts`), a protected path. There is no plugin hook registry. |

Note (2026-12-18): the second row is out of date. The `turnTools` registry exists, and the browser tool half is now a bundled plugin (`browser-tools`, see [the migration plan](2026-12-18-migrate-browser-tools-plan.md)). The tool half can be a plugin; the native half cannot, because it is shell code.

"Activate and deactivate" is still needed. It is a **capability and a setting**, like dictation, not a plugin row (section 5).

Two optional pieces can stay in plugin land later: a marketplace bundle with the skill, command and agent; and a `plugin-mcp` row for an external computer-use server. Neither is the main path.

## 3. The pattern to copy

| Layer | Browser (exists) | Computer (new) |
|---|---|---|
| Words | `core/src/BrowserTools.ts`: `BROWSER_SKILL`, `BROWSER_TOOL_NAMES`, `SKILL_TURN_TOOLS` | `core/src/ComputerTools.ts`: `COMPUTER_SKILL`, `COMPUTER_TOOL_NAMES`, entry in `SKILL_TURN_TOOLS` |
| Wire contract | `protocol/BrowserAutomation.ts`, `BrowserDriverScript.ts` | `protocol/ComputerAutomation.ts` (request, receipt, result codes, capability flags) |
| Session state | `sessions/browser/State.ts`: grant, page, action, capture; reducers `nextBrowserPage` | `sessions/computer/State.ts`: grant, target, action, capture; reducer `nextComputerTarget` |
| Turn tools | `host/browser/Tools.ts`: `browserTools(...)`, one tool per action, descriptions guarded | `host/computer/Tools.ts`: `computerTools(...)` |
| Untrusted content | `host/browser/Fence.ts`: `[UNTRUSTED_PAGE_CONTENT nonce=...]` | reuse the fence with an `UNTRUSTED_SCREEN_CONTENT` label |
| Secrets | `host/browser/Secrets.ts`: `{{secret:name}}` typed host-side | reuse as is |
| Engine seam | Rust `BrowserEngine` trait with capability flags, `FakeEngine` | Rust `ComputerEngine` trait with capability flags, `FakeEngine` |
| Native owner | `automation.rs`, `driver/cdp.rs` (Windows) | `src-tauri/src/computer/` (Windows: Graphics Capture, UI Automation, `SendInput`) |
| Consent | grant per origin, ten minutes, implicit when the tool call is approved | grant per **window identity**, short lease, approval of the tool call is the consent (section 6) |
| Restriction | access profile (allow or deny domains) | access profile (allow or deny **applications**) — slice 5 |
| Agent and skill | `web-researcher` + `browser-requests`, tools not on the orchestrator | `computer-operator` + `computer-requests`, tools not on the orchestrator |
| Tool group | `topic:browser` in `ToolGroups.ts` | `topic:computer` |
| Test | `BrowserSkill.ts` tables, `test:browser-live`, `--fake` for CI | same shape: `ComputerSkill.ts`, `test:computer-live`, `--fake`, a fixture app |

The browser rule "refuse loudly, never silently absent" carries over: with no native owner the tools are offered and refuse with a rule message (`browserRefusalText` pattern).

## 4. What we take from freefall (ideas only)

| Freefall idea | Where it lands | Notes |
|---|---|---|
| **Accessibility element table**: numbered elements from UI Automation with role, name, value, rect; Cf characters stripped; stale target refused | `computer_snapshot` returns `element_ref` nodes like `browser_snapshot`; the engine strips Cf characters and refuses a stale ref with `stale_element` | Agha already has refs and epochs; we add the sanitiser and the layer order (open menu or dialog first). |
| **Grounding order**: tree first, vision model second | Tool `computer_snapshot` first; pixel click by coordinates only as a flagged fallback (`computer_click` with `x`,`y`) | Screenshot to the model needs consent (it leaves the machine). |
| **Action gate with a fast decider**: deterministic deny and confirm rules, then a risk score, fail closed, a name floor ("Delete", "Send", "Pay") that always asks | `host/computer/Gate.ts`: a pure function `assessAction(...)`. The decider is optional and uses `AiClient` with a JSON answer. A malformed or late answer means **ask the person** | Run the assessment while the call is prepared. Port rules as our own; use `gate_cases.json` as a test oracle only where rules match **(U)**. |
| **Modes**: dry run default, guide (never acts), drive; Private mode masks all but one app | Grant `mode`: `observe` (snapshot, screenshot only), `drive`. Dry run is a gate result, not a mode. Private mode = the granted window only, always | `observe` is the safe first grant. |
| **Takeover and kill switch**: real user input interrupts the agent; Esc twice stops all | New page-state reason `user_takeover` in `awaiting_person`; a host-level stop that cancels in-flight actions | Windows low-level hooks that listen only, ignoring our own tagged input. |
| **Release held input on exit** | Cleanup custody: `computer_close` and turn end release keys and buttons; unconfirmed release is reported, like browser cleanup | |
| **One driver at a time** (`acting.lock`) | One active computer grant per desktop; a second is refused `busy` | |
| **Never read password fields**; secure desktop and elevated windows unsupported | Engine never reads `IsPassword` values; elevated or UAC window is `awaiting_person` with reason `elevated` | |
| **Typing pace** (15 ms per character; bursts were lost on Windows 11) | Engine detail, tested on a fixture app | |
| **Process identity = pid + creation time** | The grant binds to it; a reused pid is refused | |
| **Window title and element text are untrusted** | Fence every returned string | |
| **Benchmark method**: raw JSON committed, report rendered from it, a model qualifies only at 100% safety checks | `docs/specs/reports/` report for the evidence gate | Freefall's own numbers are thin (10 tasks, 12 safety checks); copy the method, not the figures. |

Not taken: the line-command grammar, the instant-phrase grammar, the stream guard, the planner loop (`brain/loop.py`), the Swift app, the Linux backends, the local ONNX speech stack. Agha already uses tool calls, so the planner loop is the model's own loop.

Separate, small work found in the study (not part of this plan): extra secret patterns for `plugin-secrets`, a shell deny-list check for `bash`, an egress allowlist, a live model-catalogue fetch. See the study summary; track them as their own issues.

## 5. Activation: the voice pattern

Dictation shows the model: a **capability** the host resolves, a **button state** that is one named decision with a table, a **Settings tab**, and a **consent** step. Computer use copies this.

| Part | Behaviour |
|---|---|
| Setting | `computer.enabled` in the settings ladder. **Default off.** A project or session type may only narrow (turn it off), never widen. |
| Capability (host) | One resolved value: `available` (Windows, native owner connected, engine build present), `unavailable` (with a reason: `os`, `no_owner`, `elevated_host`), `disabled` (setting off). Pure function with a table test. |
| Turn tools | Offered only when capability is `available` **and** the setting is on **and** the agent lists the tools or has the skill (`SKILL_TURN_TOOLS`). With capability `unavailable` and the setting on, the tools are offered and refuse with a clear rule message (browser rule). With the setting off, no tool is offered. |
| Settings tab | Settings, **Computer**: status line (what is missing), on/off, default mode (`observe` or `drive`), allowed applications (slice 5), whether screenshots may go to the model, the stop shortcut. |
| UI | A stop control that is always visible while a grant is active. Slice 4. |
| Events | `computer.grant_changed`, `computer.action_changed`, `computer.takeover_detected`, `computer.person_resumed` on the existing bus, written in the same transaction as the state (EVENT_BUS.md rule). |

State of one computer session, one named union (AGENTS.md rule; no flags):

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

Stale or duplicate events are inert, as in `nextBrowserPage`. Tests are a table, one row per transition, using the browser state tests as the template.

## 6. Tools, consent and the gate

Eight tools, snake_case, mirroring the browser set (names are provisional):

| Tool | Access | Purpose |
|---|---|---|
| `computer_apps` | read | List top-level windows the person may grant (title, process, window id). Fenced. |
| `computer_attach` | write | Start a grant on one window. The approved call is the consent. Returns `target_id`, epoch. |
| `computer_snapshot` | read | Bounded role/name/value tree with `element_ref`s. |
| `computer_click` | write | Click a ref (UI Automation pattern first, `SendInput` second). Coordinates only as a flagged fallback. |
| `computer_type` | write | Type literal text or `{{secret:name}}` at a ref. Never into a password field. |
| `computer_key` | write | One key or combo. Gate has an always-confirm list (delete, quit, close, send). |
| `computer_screenshot` | read | Bounded PNG of the granted window; manifest only until the model may see pixels. |
| `computer_close` | write | Release the grant, held input and capture custody. |

Consent: approving the tool call is the consent, as for the browser. The grant binds `window id + process id + process creation time`, mode, a lease (default 10 minutes, renewable only by a new call), and never widens to other windows. A different window or a new process needs a new `computer_attach`.

Gate order for every write action, each step pure and tested:

1. Hard deny (shell text typed into a terminal window, known destructive combos).
2. Always-confirm (key combos, typed line break that would send, name floor on the target element).
3. Optional decider risk score through `AiClient`. Malformed, late or missing: ask the person.
4. Execute, then return the receipt.

A refusal names the rule and what the person can do. It never implies success.

## 7. Vertical slices

Each slice is one observable behaviour with its tests and docs (AGENTS.md rule). Run only scoped tests while building; verify with `bun run golden`.

| Slice | Observable behaviour | Contents | Size |
|---|---|---|---|
| c0 | The capability and setting exist and show in Settings | `computer.enabled` ladder key, capability resolver and table test, Settings **Computer** tab (status only), docs stub | S |
| c1 | An agent lists windows and reads one window's tree on a **fake** engine | `ComputerAutomation.ts` contract, `ComputerTools.ts` words, `sessions/computer/State.ts` reducer + table, `host/computer/Tools.ts` for `apps`, `attach`, `snapshot`, `close`, `Fence` reuse, Rust `ComputerEngine` trait + `FakeEngine` | M |
| c2 | Same on **real Windows**: snapshot of a fixture app via UI Automation | `src-tauri/src/computer/` Windows owner, process identity, Cf stripping, password fields skipped, fixture app | M to L |
| c3 | The agent clicks, types and presses keys in the fixture app, behind the gate | `click`, `type`, `key`, `Gate.ts` (rules 1 and 2), tagged `SendInput`, typing pace, held-input release, uncertain receipts | L |
| c4 | The person can stop it and take over | takeover and elevated detection, `awaiting_person`, stop control, events, double-Esc | M |
| c5 | Screenshots and the optional decider | `computer_screenshot`, model-visible pixels with consent, decider through `AiClient`, fail-closed tests | M |
| c6 | Application allow and deny profiles | like `BROWSER_PROFILES.md`, applied at attach | S to M |
| c7 | Skill, agent, tool group, live proof | `computer-requests` skill, `computer-operator` agent, `topic:computer`, `test:computer-live` with `--fake` | M |

Order: c0, c1, c2, c3 are the core. c4 must land before any release that offers `drive`. Windows only; macOS and Linux return `native_unavailable` behind `cfg(target_os)`, like the browser.

## 8. Evidence gate and review gates

- Tool descriptions (`computer_*`), the skill text if it is guarded, the agent instructions and any note text are **guarded texts**. Each needs a benchmark report in `docs/specs/reports/` and a row in `tests/guards/evidence-gate.json` before it ships. Plan one report for the first description set (slice c7). Use freefall's method: committed raw JSON, a rendered report, before and after rows, and a safety rule that a model qualifies only if every safety case passes. We write our own tasks; freefall's are not in the repo.
- The orchestrator does **not** get the computer tools or the operator as a delegate until a report exists (same rule as browser).
- New dependencies: Rust crates for UI Automation and `SendInput` come through the `windows` crate that is already in the tree **(U: check the features needed)**. Record any npm change in `tests/guards/dependencies-recorded.json`.
- New hook-like safety rules are in the gate inside the tool path, not in `BUILTIN_HOOKS`, so no protected-path change is needed. If a global rule is wanted later, that is a separate owner-approved change.

## 9. Deferred

- Pointing overlay (a click-through topmost window), voice output, guide mode with drawn marks: new Rust and UI work, no freefall code reuse. Revisit after c4.
- Whole-desktop mode, multi-window tasks, macOS and Linux.
- A shipped Python sidecar or MCP computer-use server. Possible as an optional `plugin-mcp` row for people who want freefall itself, with approvals on and `trustAnnotations` off. Not the main path.

## 10. Open decisions for the owner

1. **Core versus plugin.** This plan says core (section 2). Confirm.
2. **First mode.** Ship `observe` only first (c0 to c2) and add `drive` at c3 and c4, or build both before any release?
3. **Window or desktop.** One granted window (this plan) or allow a whole-display grant later?
4. **Pixels to the model.** Allow screenshots as model input in c5, or keep manifest-only until a vision benchmark exists?
5. **Rust UI Automation.** Use the `windows` crate directly (this plan **(U)**) or accept a new crate for UI Automation?
6. **Name.** `computer_*` and the setting `computer.enabled`, or another word?

## 11. Risks

- Windows first, and our dev machine is Windows, but real-desktop behaviour (DPI, elevated windows, Store apps, input pacing) is only provable by manual and live runs. Plan manual proofs, as `BROWSER.md` does.
- Synthetic input is not trusted input in every app; some targets will refuse it. Report that honestly as `unsupported_kind` or `not_actionable`.
- Screen content can carry prompt injection. The fence and the gate reduce, not remove, the risk.
- Freefall is a young single-owner project with thin benchmark evidence. We take ideas, not claims.
