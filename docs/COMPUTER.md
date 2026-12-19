# Computer use

## What it is

Computer use lets an agent look at and control one desktop window that the person grants. This page describes what exists after slices c0 to c8 of the plan (`docs/specs/2026-12-17-computer-use-plan.md`): the tool words, the wire contract, the target state machine, the host port, the action gate, the tool plugin, the native engine, the person's stop control and Settings > Computer, application profiles, and the skill, agent and tool group of c8. The model never names a coordinate or a script. It names an element ref of the last snapshot. Drive mode (click, type, key) is reachable, behind the gate and the stop control.

## Activation

Computer use is off until all of these are true:

- The plugin row `computer-tools` is `enabled: true`. It ships `enabled: false` in `config/plugins.yaml` and `config/plugins.desktop.yaml`, and it is not in the consumer config.
- The person grants one window. The approved `computer_attach` call is the grant (see Consent).
- The host runs on Windows and is not elevated, and the app has bound its native controller. `computer.status` and Settings > Computer name what is missing. The app binds the controller when the dock mounts and after each bus reconnect, in the window that owns the chats, with no action pending (`features/native/Halves.ts`). A failed bind retries after 1, 2, 4 and 8 s, then every 30 s, while the dock stays. When the dock goes or the app stops, the app unbinds its own controller instance only; the host offers no `computer_*` tool until then.

There is no `computer.enabled` setting: the plugin row plus the grant is the switch. Until a person sets the row to `enabled: true`, the tools are not offered.

## Tools

The plugin offers eight tools (`src/Tools.ts`, `src/Descriptions.ts`). Every input is a strict snake_case object. `target` below means `target_id` and `expected_target_epoch`; `element` means `target` plus `snapshot_id` and `element_ref`.

| Tool | Access | Arguments |
|---|---|---|
| `computer_apps` | read | none |
| `computer_attach` | write | `window_id`, `mode` (`observe` or `drive`) |
| `computer_snapshot` | read | `target` |
| `computer_click` | write | `element` |
| `computer_type` | write | `element`, `text` (1 to 4096 characters) |
| `computer_key` | write | `target`, `key` (1 to 64 characters) |
| `computer_screenshot` | read | `target` |
| `computer_close` | write | `target` |

## Consent

- **The attach call is the consent.** The person approves the `computer_attach` call; the host marks it as implicit consent (see "The host port"). The approved call mints the one grant. The window comes from the host (`resolveWindow`), never from the model.
- **One granted window.** One live grant per desktop. A second attach replaces the attached window. The grant lasts 10 minutes.
- **Observe or drive.** An `observe` grant reads (`apps`, `snapshot`, `screenshot`) and refuses click, type and key with `mode_observe_only`. A `drive` grant may also click, type and press keys, each one through the gate.
- **Screenshots.** The model gets a manifest only, unless the person turns on Settings > Computer > Send screenshots to the model. The flag is off by default (see Screenshots (c6)).
- **The person is above the agent.** See "The person's controls".

## The words

`packages/core/src/ComputerTools.ts` holds `COMPUTER_TOOL_NAMES` (the `computer_*` tool names), `COMPUTER_SKILL` and the skill-turn tool list `SKILL_TURN_TOOLS`, which now also lists `computer-use`. Core re-exports them from `packages/core/src/index.ts`.

## The wire contract

`packages/protocol/src/ComputerAutomation.ts` (entry `@agent-harness/protocol/ComputerAutomation`) holds the typed contract, in the style of `BrowserAutomation`. Wire keys are snake_case; the TypeScript types are camelCase.

- **Actions** (`ComputerActionKind`): `apps`, `attach`, `snapshot`, `click`, `type`, `key`, `screenshot`, `close`. The model never names a coordinate, a selector or a script. It names an element ref of the last snapshot. `apps` also reports connected `displays` (1..16 monitors, primary first then left-to-right, virtual-screen coordinates) and each window's `display_id` so multi-monitor desktops are explicit.
- **Grant mode** (`ComputerGrantMode`): `observe` or `drive`. An `observe` grant refuses `click`, `type`, `key` and an `attach` in `drive` mode. The grant flag `screenshots` is the person's consent for pixels to reach the model: a capture of the granted window is local and always allowed, and the flag only decides whether the picture is shown to the model.
- **Window identity** (`ComputerWindowIdentity`): window id, process id and process creation time. The window id alone is reused by the OS.
- **Receipts** (`ComputerReceiptKind`): `apps`, `attached`, `snapshot`, `acted`, `screenshot`, `closed`, `refused`, `uncertain`.
- **Refusal codes** (`ComputerRefusalCode`): `invalid_request`, `authority_unavailable`, `lease_revoked`, `expired`, `stale_target`, `stale_snapshot`, `stale_element`, `unsupported_target`, `cancelled_before_dispatch`, `native_unavailable`, `capture_unavailable`, `occluded`, `not_stable`, `not_actionable`, `busy`, `awaiting_person`, `elevated_window`, `secure_input`, `password_field`, `mode_observe_only`, `gate_denied`, `profile_refused`.
- **Uncertain codes** (`ComputerUncertainCode`): `mutation_outcome_unknown`, `cancelled_after_dispatch`. An uncertain action is never replayed.
- **Limits**: `COMPUTER_CONTROLLER_LIMITS` (snapshot size, text size, capture size, action time, lease of 10 minutes).

## The target state machine

`packages/sessions/src/computer/State.ts` holds the records (`ComputerGrant`, `ComputerTarget`, `ComputerActionRecord`, `ComputerCaptureRecord`) and the pure reducers. The service is `ComputerAutomation.ts` in `packages/sessions/src/services`.

The target phases are `ready`, `busy`, `uncertain`, `awaiting_person` and `closed` (`ComputerTargetPhase`). The reasons for waiting are `user_takeover` and `elevated_window`; `secure_input` and `login_wall` exist in `ComputerTargetReason`, but no event produces them yet.

| From | Event | To |
|---|---|---|
| ready | action_prepared | busy |
| busy | receipt_ok | ready (the snapshot is kept only by a snapshot receipt; any other receipt drops it, so a fresh snapshot is required) |
| busy | fault_after_dispatch | uncertain (never replayed) |
| ready, busy | takeover_detected | awaiting_person (user_takeover) |
| ready, busy | elevated_window_focused | awaiting_person (elevated_window) |
| awaiting_person | person_resumed | ready with the snapshot dropped (every ref is stale), or uncertain when there was no prior observation |
| awaiting_person | cancel | closed |
| any | closed | closed (absorbing) |

The service `reportComputerTakeover` (journal, `packages/sessions/src/services/ComputerAutomation.ts`) applies the two takeover events. It is a trusted controller path like claim and receipt: only the controller connected now, and only the one the target is bound to, may report; a report for a foreign controller, a closed target, a grant that is no longer live, or an older target epoch is inert and returns the target unchanged. Resume (`resumeComputerTarget`) and revoke (`revokeComputerGrant`) are person only: a service caller is refused with `forbidden_scope` by the journal, not by a binding.

Every other pair is inert: a duplicate takeover, a takeover or elevated report for an older target epoch, a resume that is not waiting, an action_prepared when not ready, a receipt when not busy, and any event but `closed` on uncertain.

The action reducer (`nextComputerAction`) goes queued, claimed, then terminal (or capture_pending, then terminal for a screenshot). The capture reducer (`nextComputerCapture`) goes awaiting_bytes, staged, stored, ready.

## Grant liveness

A grant stores its window, mode, screenshot consent flag and expiry. Liveness is derived at read by `computerGrantLiveness(grant, now, live)`, never stored as a flag. The first rule that matches wins:

| Result | When |
|---|---|
| `revoked` | the grant state is revoked |
| `expired` | `now` is at or after `expiresAt` |
| `window_gone` | the OS reports no window with the granted window id |
| `identity_changed` | the process id or the process creation time differs (a reused process id is another process) |
| `live` | none of the above |

A new grant gets `computerLeaseExpiresAt(now)`, which is 10 minutes. A lease is renewable only by a new call.

## The host port

`packages/host/src/computer/Port.ts` is the host side of `ctx.computerAutomation` (capability `computer_automation`), copied from the browser port. A plugin gets `begin`, `checkSecrets` and `redact`. A generation gives `check`, `restriction`, `prepare`, `await`, `capture`, `pixels` and `cancelAll`. It never gives `env`, the relay, the bus, a controller identity or a repository. Action and capture views carry ids and state only.

`begin` answers at once with no database wait. It returns `{ unavailable: true, reason }`, and the reasons are checked in this order:

| Reason | When |
|---|---|
| `os` | the host is not Windows (macOS and Linux have no engine) |
| `elevated_host` | the host runs elevated |
| `no_turn` | no turn id, no active turn for the session, or a turn id of another turn. The model reads: no active turn for this call |
| `no_controller` | no native controller is bound. The model reads: the desktop app has not connected its computer controller yet |

The first two rows are one pure function, `computerHostUnavailable` (`Port.ts`); `computer.status` reads the same facts through `computerStatusReason` (below).

**Late bind.** The app binds its controller at start and after a reconnect, so a turn can start before the bind. `port.beginWhenBound(sessionId, turnId, signal)` is `begin` with a bounded wait: when the only reason is `no_controller`, it waits up to `COMPUTER_BIND_WAIT_MS` (5000 ms; host option `computerBindWaitMs`) for `relay.waitForController`, then asks `begin` again. An abort of the tool call ends the wait. The tools use it. The tools do not keep a refusal for the turn: only a generation is kept, so a bind that comes later counts at the next call. Every refusal of `begin` writes one host log line (`computer begin refused: reason=<reason> session=<id>`); a bind and an unbind also write one (with the instance id; an unbind of an instance that is not the bound one says `ignored`).

**The window directory seam.** Only the native side knows the windows the person can see and whether the host runs elevated. The host option `computerWindows` (`ComputerWindowDirectory` in `Port.ts`: `resolveWindow`, `describeWindow`, `elevated`) carries them into the port and into `computer.status`. When `resolveWindow` or `describeWindow` is not overridden in `computerWindows`, the host reads the trusted window directory that `HostComputerAutomationRelay` populates from the bound controller's `apps` receipts (which carry `process_creation_time`, stripped from the model-facing view, and are cleared on unbind or controller switch). Before `apps` has run, an `attach` is refused by the journal (`the window to grant is not resolved`), a profile restriction refuses an attach (the window is unknown), and `elevated` reads false unless `computerWindows.elevated` is provided.

A generation captures the controller at `begin`. `check` throws when the controller or the tenant changed. The access profile restriction is read once, at the first `prepare` or `restriction()`, never in `begin`. The host reads the computer profile that the agent layer names (see "Application profiles (c7)"); with no profile it reads none and the window is open.

**`apps` is journaled without a grant.** `apps` lists windows before any grant exists. The journal admits it as an observe action with no target and no grant: it needs only the bound controller. The record has `targetId` null, goes queued, claimed, terminal like any action, and keeps the same request-id idempotence and the 200-action ceiling. The controller claims it and posts an `apps` receipt. With no bound controller, `prepare` refuses it as `native_unavailable`.

**One grant per desktop.** The journal refuses a second live grant on the same desktop as `busy`, from any session.

**Implicit consent is set by the host.** `prepare` passes `implicitConsent: true` to the journal inside the host. The plugin call type has no such field, and a field a caller adds is dropped. The call approval of the tool is the consent that mints the one grant of an `attach`. The window an `attach` names is resolved by the host (`resolveWindow`), never taken from the model. The call may carry a `targetId` for every action after the attach.

## Stop, takeover and status methods (c5)

REST methods on the host, routes in `COMPUTER_ROUTES` (`packages/protocol/src/methods/Computer.ts`). Wire fields are snake_case.

| Method | Route | Scope | What it does |
|---|---|---|---|
| `computer.status` | `GET /api/v1/harness/computer/status` (`session_id`, optional) | `computer:read`, and session view when a session is named | `{ available, reason?, grant, target }`. `reason` is `os`, `elevated_host` or `no_controller`. `grant` is the one live grant of the session (id, session_id, revision, mode, window_id, screenshots, expires_at, state), or `null`. `target` is `{ id, phase, reason? }` (reason only while it waits), or `null`. The state is derived at read; no flag is stored. With no `session_id` it answers the host-wide `available` and `reason`, and `grant` and `target` are `null` (Settings > Computer in its own window reads this). |
| `computer.grants.revoke` | `POST .../computer/grants/{grant_id}/revoke` (`expected_revision`) | `computer:authorize` and a person with session Admin | The grant is revoked, queued and claimed actions stop, the target closes, and the relay reconciles. A service caller is refused `forbidden_scope`. |
| `computer.resume` | `POST .../computer/targets/{target_id}/resume` | `computer:authorize` and a person | A target that waits for the person becomes ready with its snapshot dropped (every ref is stale). A target that does not wait is returned unchanged. |
| `computer.takeover.report` | `POST .../computer/targets/{target_id}/takeover` (`reason` is `user_takeover` or `elevated_window`, optional `target_epoch`) | `computer:control` | The app's native controller reports what the shell saw. Inert for a foreign, stale, closed or already waiting target. |
| `computer.consent.screenshots` | `POST .../computer/consent/screenshots` (`enabled`) | `computer:authorize` | The person's consent for screenshot pixels to reach the model. Kept in memory, default off, cleared on unbind. |
| `computer.captures.upload` | `POST .../computer/captures/{action_id}` (`artifact_id`, `data_base64`, controller reference) | `computer:control` | The bound controller uploads the PNG of a screenshot action; the host verifies it against the receipt before it keeps it. |

## The relay

`packages/host/src/computer/Relay.ts` (`HostComputerAutomationRelay`, on the host as `computerAutomationRelay`) is the private route of the native side. It receives detached controller references only. `bindController` binds one (none, active, closing, none). `authority()` gives the controller only while the binding is active. `claim`, `receipt` and `release` check the reference, then call the journal in one transaction. The relay keeps one retained target (quota 1) and the screenshot captures that the native side has not released yet; `waitForCleanup` waits for both, with a 30 s timeout. `reconcile` stops the actions of a lost controller, an expired grant or a past deadline. The person-side grant methods are in "Stop, takeover and status methods (c5)".

## The action gate (rules 1 and 2)

`packages/host/src/computer/Gate.ts` (`assessAction`) is a pure function. It runs in `prepare` for `click`, `type` and `key`, before the journal. It answers `allow`, `confirm` or `deny`, with a named rule (`GateRule`). The word tables are in one const, `GATE_WORDS`.

| Rule | Verdict | What |
|---|---|---|
| `hard_deny_shell_in_terminal` | deny | text that looks like a shell command (a command word first, or chain, pipe, redirect or substitution syntax) typed into a terminal-class window |
| `hard_deny_destructive_combo` | deny | Alt+F4, Ctrl+Alt+Delete, Win+R, Win+L, Ctrl+Shift+Esc |
| `confirm_key_combo` | confirm | a key with Ctrl, Alt or Win outside the safe list (Ctrl+A, C, V, X, Z, Y, F) |
| `confirm_line_break` | confirm | typed text with a line break, or the Enter key (it would send) |
| `confirm_name_floor` | confirm | a click on an element whose name has the whole word send, submit, delete, pay, purchase, confirm, buy, remove or transfer (case-insensitive) |

The first rule that matches wins. The gate reads the window title of the target, and the element from the last snapshot. The native side reports no process name yet, so a terminal is known by its title until it does.

The gate lives in the core port. The plugin declares no hooks, so a plugin cannot skip it. There is no screen for the person to approve one action (the approved `computer_attach` is the only consent). A `confirm` verdict therefore ends the call as a refusal (`gate_denied`) whose text names the rule, says the action was not done and says the person can do it in the window. A `deny` verdict ends the same way. The gate fails closed: an unknown value (no window title, no snapshot element) never lets an action pass a rule it would fail. Rule 3, the optional decider, is described in the next section.

The gate fails closed: if reading the action input or running the rules throws, the verdict is a `deny` (rule `deny_gate_error`). A `type` text may hold `{{secret:name}}`: the journal and the model see the placeholder; the relay resolves it only when it hands the request to the controller.

## The plugin (c2)

`packages/plugin-computer-tools` (module `@agent-harness/plugin-computer-tools/Tools`) is the tool half, copied from the browser tools plugin. Its only route to the host is `ctx.computerAutomation`. The plugin declares no hooks; the action gate runs inside the port.

- **Names.** `src/Names.ts` is the one home of its strings: the plugin name `computer-tools`, the turn-tools id `computer`, the tool names (taken from `COMPUTER_TOOL_NAMES` in core), the capability list and the fence label `UNTRUSTED_SCREEN_CONTENT`. The capability string itself is spelled only in `packages/kernel/src/Capabilities.ts`.
- **Tools offered.** Eight: `computer_apps`, `computer_attach`, `computer_snapshot`, `computer_click`, `computer_type`, `computer_key`, `computer_screenshot` and `computer_close`. `computer_screenshot` is a `read` tool (`computerToolAccess`). The descriptions in `src/Descriptions.ts` are provisional guarded texts: they still need a benchmark report and a row in `tests/guards/evidence-gate.json`. The new text of `computer_screenshot` needs a benchmark report and a row in the evidence gate. A words test keeps the described names equal to `COMPUTER_TOOL_NAMES` (all eight). Inputs are strict snake_case objects (`window_id`, `mode`, `target_id`, `expected_target_epoch`).
- **A call.** The tool checks the generation, `prepare`s one action through the port, then `await`s its terminal view. The view (`src/View.ts`) holds ids, epochs, outcomes and refusal codes, and never the controller identity, the typed text, the process id or a private path. Every string read from the screen (window title, element name, role, value, process name) is fenced as `UNTRUSTED_SCREEN_CONTENT` with a nonce, after the port redacts the registered secrets.
- **Port unavailable.** When the plugin has no port, the factory offers nothing. When the port is there but `begin` answers `{ unavailable: true, reason }` (`os`, `elevated_host`, `no_turn` or `no_controller`), the tools are still offered and every call is refused with a text that names the reason. Cleanup calls `cancelAll` of the generation.
- **Limits.** A tool call times out after 40 s. The output ceiling is 90000 characters.
- **Off by default.** The rows `computer-tools` in `config/plugins.yaml` and `config/plugins.desktop.yaml` are `enabled: false`. They are not in the consumer config. There is no `computer.enabled` setting: the row plus the person's grant is the switch.
- **The fake engine.** `tests/fixtures/computer-fake/Engine.ts` is an in-memory engine (window list, window tree, snapshot, close; one window at a time) and `fakeComputerPort` wraps it as an `IComputerAutomationPort`, so host tests can drive the plugin with no OS call.

The Rust side of the engine is described under its own heading below.

## Click, type and key

`computer_click` and `computer_type` name an element ref of the last snapshot. `computer_key` names a key or combo. Each call passes the gate (above), then the journal, then the native side. All three need a `drive` grant.

**Drive mode is reachable.** The stop control exists (the methods below), so an `attach` in `drive` mode reaches the journal. A grant made in `observe` mode still refuses the three write tools with `mode_observe_only`.

**`computer_type` text rules.**

- `{{secret:name}}` is a placeholder. The host resolves it at relay dispatch (`Relay.ts`). The model, the journal and the views never hold the value.
- `port.checkSecrets` runs early, in `prepare`, and refuses an unknown placeholder before anything is queued.
- The fence redacts registered secret values in what is read from the screen.
- Text is never typed into a password field (`password_field`).
- The text is at most 4096 characters.

**Native input (Windows).**

- First choice: a UI Automation pattern on the element.
- Second choice: `SendInput`, with every event tagged with an own-input marker, so takeover detection ignores the app's own input.
- Typing pace is 15 ms per character.
- Coordinates are a flagged fallback. The model never names a coordinate.
- Held keys and mouse buttons are released on every exit (done, error, cancel, reset).
- A fault after the input was dispatched gives an `uncertain` receipt (`mutation_outcome_unknown`). It is never replayed. The model takes a new snapshot and checks.
- The `windows` crate gets one more feature for this: `Win32_UI_Input_KeyboardAndMouse`.

## Screenshots (c6)

**The pixel rule.** The model gets a manifest only (`capture_id` `cc_<actionId>`, sha256, bytes, width, height, media_type) unless the person turns on Settings > Computer > Send screenshots to the model. The flag is off by default. The app tells the host through `computer.consent.screenshots` (`{ enabled }`, scope `computer:authorize`). The host keeps it in memory in the relay: it is cleared when the controller unbinds or another binds, and a restart sets it off. The port copies it into `grant.screenshots` when it mints the implicit grant, and `generation.pixels(captureId, caller)` returns the PNG bytes only while the flag holds for the grant of that capture. It fails closed: `null` when the flag is off, the capture is not ready, or the capture, session or grant is stale, expired or revoked.

**The tool.** `computer_screenshot` takes `target_id` and `expected_target_epoch`, awaits the terminal action like the others and returns the fenced manifest JSON. When `pixels` returns bytes, the result also carries one PNG file (`AiToolFiles`, which `HostedTool` now accepts). When `pixels` returns `null` or throws, the result is the manifest only. A refused or uncertain capture gives its receipt view and no file. The manifest holds only what the receipt and the journal give; the plugin names no path and no controller identity. Screen content is untrusted data.

**Custody.** The native side captures the granted window only, as a bounded PNG, posts the screenshot receipt, and uploads the bytes through `computer.captures.upload` (`POST .../computer/captures/{action_id}`, scope `computer:control`, fields `action_id`, controller reference, `artifact_id`, `data_base64`) before dropping its local buffer. The host checks the PNG signature, the size, the dimensions and the sha256 against the receipt, within `COMPUTER_CONTROLLER_LIMITS.captureBytes`, `captureWidth` and `captureHeight`, keeps the blob, commits the capture (`awaiting_bytes`, staged, stored, ready) and marks it released so the screenshot action settles to `terminal`. A late, foreign or mismatching upload is refused and the capture is discarded or abandoned. `ComputerCaptureService` in `packages/sessions/src/services/ComputerCaptures.ts` owns this.

**The decider (rule 3).** It is off unless the host option `computerDecider` names a `model` (optional `timeoutMs`, default 2000, at most 5000). Then a write action that rules 1 and 2 allow goes to one cheap model call (`packages/host/src/computer/Decider.ts`). The answer is one JSON object `{ risk, step_done }`, checked by a strict zod schema. Only `risk: low` with `step_done: true` allows the action. A malformed, late or missing answer, a client error or an unknown risk means ask the person. There is no approval screen yet, so ask ends as a `gate_denied` refusal. The prompt carries the action kind, the window title and the element role and name. It never carries typed text (only its length and whether it has a line break).

**Not in the manifest.** The window title and the capture time are not in the manifest: the receipt does not carry them.

## Platform state

| Target | State |
|---|---|
| Windows | UI Automation read (`apps`, `attach`, `snapshot`, `close`) and native input for `click`, `type` and `key`, reachable only with a drive grant. `screenshot` captures the granted window with Windows Graphics Capture (`can_screenshot` is true there). |
| macOS, Linux, any other target | Every command answers `native_unavailable` (a screenshot would answer `unsupported_target` from an engine without `can_screenshot`) (`NoneEngine`, `EngineCapabilities::NONE`). This code is behind `cfg` and is not compiled on Windows. |

A refusal is always a receipt. A Rust error happens only for a malformed operation or for a caller that is not the trusted main window.

## Native engine

The code is in `apps/agent-harness-app/src-tauri/src/computer/`.

| File | Content |
|---|---|
| `engine.rs` | The trait `ComputerEngine` (`capabilities`, `list_windows`, `attach`, `snapshot`, `close`), `EngineError` and its wire refusal code, the `refusal` words, the pure rules (`filter_windows`, `same_window`, `check_attach`, `strip_format_chars`, `clamp_chars`, `build_snapshot`) and the limits that mirror `COMPUTER_CONTROLLER_LIMITS`. |
| `windows.rs` | Window identity and listing. The decisions are pure. The Win32 calls only read facts. |
| `uia.rs` | The accessibility tree as plain data (`UiaNode`) and the pure rules that make a bounded snapshot with element refs. |
| `uia_win.rs` | The thin UI Automation layer (Windows only). It reads one window into a `UiaNode` tree and decides nothing. |
| `mod.rs` | `Controller` (attach state, target epoch, receipts), the worker thread that owns the engine, and the three Tauri commands. |
| `fixture-tree.json` | A fixed Notepad-like tree that the unit tests read. |
| `fake.rs` | `FakeEngine`, tests only. |

Rules that the code keeps:

- **Process identity.** A window is named by window id, process id and process creation time. A process id that the OS gave to a new process (same id, other creation time) is refused as `stale_target`.
- **Element refs and epochs.** A snapshot gives each node a ref `e<epoch>-<n>`. The target epoch starts at 1 and grows on every attach. A snapshot with another epoch than the attached one is refused. A ref of an older epoch is `stale_element`.
- **Password fields** are never read. `build_snapshot` skips them.
- **Format characters.** Unicode Cf characters are stripped from names and values. Names and the total text are clamped. `truncated` tells the model that the snapshot is cut.
- **Layer order.** An open menu or dialog is listed before the rest of the window, each part depth first. The walk has a hard cap on nodes and depth before any rule runs.
- **Elevated windows.** A window of an elevated process is refused as `elevated_window` when the app is not elevated.
- **One attached window.** `attach` replaces the window that was attached.

### The Windows crate

The `windows` crate (`=0.62.2`, `[target.'cfg(windows)'.dependencies]` in `Cargo.toml`) has these features: `Win32_System_Com`, `Win32_Foundation`, `Win32_Security`, `Win32_System_Threading`, `Win32_System_Ole`, `Win32_System_Variant`, `Win32_UI_Accessibility` and `Win32_UI_WindowsAndMessaging`. Slice c3 added all of them except `Win32_System_Com`.

### The Tauri commands

All three check that the caller is the trusted main window.

| Command | Arguments | Result |
|---|---|---|
| `computer_connect` | `adapter_id`, `facts` (a channel) | Sends one `connected` fact with the capability flags. |
| `computer_command` | `adapter_id`, `command` | `{kind:"release_all"}` drops the attached window. It is fine when nothing is attached. |
| `computer_control` | `operation` | `{kind:"capabilities"}` gives the capability flags. `{kind:"perform", request}` gives the receipt for a controller request. `{kind:"cancel", action_id}` cancels one action. `{kind:"reset"}` drops the attached window and any work in flight. |

The app names them in one place: `ComputerNativeCommand` in `apps/agent-harness-app/src/native/Computer.ts`.

## The drain (slice c3)

The app drains queued actions through the REST API. There is no native bridge. The scope is `computer:control`.

| Method | Route | Use |
|---|---|---|
| `computer.controller.bind` | `POST /api/v1/harness/computer/controller` | Bind the controller reference (`controller_instance_id`, `controller_epoch`). Queued actions go to this reference only. |
| `computer.controller.unbind` | `POST /api/v1/harness/computer/controller/unbind` | Unbind the controller of `controller_instance_id`. Later claims and receipts are refused. An instance that is not the bound one changes nothing (the call succeeds and the host logs `ignored`), so a late unbind of an old consumer cannot remove the binding of a new one. |
| `computer.actions.pending` | `GET /api/v1/harness/computer/actions/pending` | The queued action ids of one session. |
| `computer.actions.claim` | `POST /api/v1/harness/computer/actions/{action_id}/claim` | The request, or null when the action is not claimable. |
| `computer.actions.receipt` | `POST /api/v1/harness/computer/actions/{action_id}/receipt` | One receipt per action. |

`features/computer/Automation.ts` owns the drain (`createComputerActionConsumer`, `connectComputerActions`). `features/events/useBusInvalidation.ts` wires it next to the browser drain, in the Tauri build only. The steps for one action:

1. A `computer.action_changed` fact with state `queued` (deduped by revision), or the per-session pending read on connect, gap and reconnect, queues the action id once.
2. The consumer has bound the native channel and the controller already (at start, see above; a bind at the first action is the fallback). It claims the action. A null claim ends the action.
3. If the deadline is past, it posts a `refused` receipt `expired` and does not perform.
4. It calls `computer_control` `perform` and posts the receipt. An error from the shell becomes a `refused` receipt `native_unavailable`. Nothing is dispatched in this slice, so it is never `uncertain`.
5. A terminal `refused` or `uncertain` fact cancels the action. A disconnect, reset or stop aborts the queued actions. An action that was consumed is never replayed on reconnect.

Each action has one state: `queued`, `claimed`, `performing`, `reported` or `dropped`. One pure function (`nextComputerActionState`) owns the transitions. `reported` and `dropped` are final.

## How to test

- Skill, over a real server with the fake engine: `bun test tests/e2e/ComputerSkill.test.ts`.
- Fake live run: `bun run test:computer-live -- --fake` (`scripts/ComputerLive.ts`).
- Rust: `cargo test computer` in `apps/agent-harness-app/src-tauri`. The decisions run on the fake engine and on `fixture-tree.json`. No OS call is needed.
- App: `bun test tests/app/ComputerActionConsumer.test.ts`.
- App tier: the spec `tests/e2e/Computer.webview2.ts` is written and not run (see docs/WEBVIEW2_TESTS.md).
- Real Windows UI Automation and `SendInput` code cannot be proven in CI. The decisions are pure functions with unit tests. The OS calls are thin and are proven by hand.

### Manual Windows proof (not provable in CI, pending)

Run on Windows in the fixture app (a text box, a button named Save, a button named Send and a password box). Drive mode is reachable.

1. Attach the fixture window in `drive` mode, take a snapshot, click Save. The receipt is `acted`.
2. Type `hello` in the text box. It appears, at about 15 ms per character.
3. Type `{{secret:demo}}` with a registered secret. The value is typed. The transcript and the views show only the placeholder.
4. Type into the password box. It is refused (`password_field`).
5. Click Send. It is refused by `confirm_name_floor` and nothing is sent.
6. Press `Ctrl+C` in the text box. It is done. Press `Alt+F4`. It is refused by `hard_deny_destructive_combo`.
7. Move the mouse by hand during a type. The app's own input is not seen as a takeover.
8. Stop the run in the middle of a long type. No key stays held.
9. Close the fixture app after dispatch, before the receipt. The receipt is `uncertain` and the action is not repeated.

## Application profiles (c7)

A computer profile is a person's named list of applications. It narrows which window an agent may attach to. It follows `docs/BROWSER_PROFILES.md`.

**Model.** `id` (the slug of the name), `name` (1 to 80 characters), `description` (at most 300), `mode` (`allow_list` or `deny_list`, enum `ComputerAccessProfileMode`), `patterns` (at most 200, each at most 253 characters), `revision` (12 hex characters). A pattern is `process:<exact file name>` (for example `process:notepad.exe`) or `title:<glob>` (`*` matches any run; at least one other character). Matching is case-insensitive. Patterns are lowercased and de-duplicated.

**Evaluation.** The host port checks at `computer_attach`, in `prepare`, after it read the restriction (lazily at the first `prepare`, never in `begin`; the factory limit is 2 s). A window matches a profile when its process name or its title matches any pattern. The order:

| Step | Result |
|---|---|
| a deny list matches the window | refused |
| an allow list has no match | refused |
| no profile applies | open |
| the window facts (process name, title) are unknown while a profile applies | refused (fail closed) |

The refusal code is `profile_refused` (in `ComputerRefusalCode`). Its text names the profile and the rule, never the pattern list. The restriction is a trusted host value: it never appears in a `computer_*` schema, result, note or view. A profile only narrows. It does not mint consent and does not widen the always-refused rules of the gate.

**Attachment.** Only the agent layer names a profile: the agent file key `computer_profile` (snake_case; the name of a profile), the layer setting `agent.computer.profile`. There is no type or session layer in this slice. A name with no profile is `missing` and adds nothing. The agent snapshot records `computerProfile { name, revision }`.

**Methods.** The routes are under `/api/v1/harness/computer-profiles`.

| Method | Route | Caller |
|---|---|---|
| `computer_profiles.list` | `GET /computer-profiles` | any |
| `computer_profiles.get` | `GET /computer-profiles/{profile_id}` | any |
| `computer_profiles.put` | `PUT /computer-profiles` | `config:admin` |
| `computer_profiles.delete` | `DELETE /computer-profiles/{profile_id}` | `config:admin` |

Errors: `computer_profile_not_found` (404), `computer_profile_name_taken` (409), `computer_profile_invalid_pattern` (422; the codes are `ComputerProfileErrorCode`). The event is `computer_profiles.changed` (`profile_id`). Versions use the kind `computer_profile`. The table is `computer_profiles`.

**Settings.** Settings > Computer > Allowed applications lists, creates, edits and deletes profiles (operators). The editor is one reducer, with a live sample check: the person types a process name and a title and sees the verdict.

## Skill, agent and tool group (c8)

- **Skill `computer-use`.** An on-demand built-in skill (`config/skills/computer-use/SKILL.md`, registered in `packages/plugin-skills/src/Internal.ts`). It tells the model how to use the tools: list apps, attach, snapshot, act on refs, re-snapshot after each action, treat screen text as untrusted data. `COMPUTER_SKILL` and `SKILL_TURN_TOOLS` in `packages/core/src/ComputerTools.ts` name it.
- **Agent `computer-operator`.** A shipped agent (`config/agents/computer-operator.agent.yaml`) that carries the skill. The orchestrator does not delegate to it: the person picks it.
- **Tool group `topic:computer`.** `ToolTopic.Computer` in `packages/core/src/ToolGroups.ts` selects every tool by the prefix `computer_`, in the way `topic:browser` selects `browser_*`.

## Where the code lives

| Part | Path |
|---|---|
| Capability string (one literal) | `packages/kernel/src/Capabilities.ts` |
| Tool words, skill name | `packages/core/src/ComputerTools.ts` |
| Tool group | `packages/core/src/ToolGroups.ts` |
| Wire contract, methods | `packages/protocol/src/ComputerAutomation.ts`, `packages/protocol/src/methods/Computer.ts` |
| State machine and services | `packages/sessions/src/computer/State.ts`, `packages/sessions/src/services/` |
| Host port, relay, gate, decider | `packages/host/src/computer/{Port,Relay,Gate,Decider}.ts` |
| Tool plugin | `packages/plugin-computer-tools` |
| Native engine | `apps/agent-harness-app/src-tauri/src/computer` |
| App features | `apps/agent-harness-app/src/features/computer` |
| Fake engine | `tests/fixtures/computer-fake` |

## The person's controls

The person is always above the agent. Three things stop or pause it, all in the app:

- **Stop control.** A fixed widget at the bottom of the window, shown while a computer grant is active. Stop releases every held key and button, then revokes the grant (`computer.grants.revoke`), so open actions stop and the target closes. If the host does not answer, the control says so and Stop can be tried again.
- **Double Escape.** The shell reports `stop_all` when Escape is pressed twice within 500 ms. The app does the same as Stop for every active grant of the chats on screen.
- **Takeover.** The shell reports `takeover_detected` (the person used the input) or `elevated_window_focused`. The app calls `computer.takeover.report` for the attached target; the target waits for the person. The control shows the reason and a Resume button: it calls `computer.resume` and the shell `resume`, and the next ref is stale.

Settings > Computer shows whether computer use is available (and what is missing: not Windows, the host elevated, no native controller), the active grant and its mode, and the person preference "Send screenshots to the model" (off by default), and the section "Allowed applications" (the computer profiles, above). The code is in `apps/agent-harness-app/src/features/computer/`; see docs/APP.md and docs/UI_PLUGINS.md for why these are core app features.

## Pending for a person

- The benchmark report in `docs/specs/reports/` and the rows in `tests/guards/evidence-gate.json` for the tool descriptions, the skill text and the agent text (the evidence gate in AGENTS.md).
- Setting the plugin row `computer-tools` to `enabled: true`.
- The live Windows desktop proof (the manual list above).
