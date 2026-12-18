# Computer use

Computer use lets an agent look at and control one desktop window that the person grants. This page describes what exists after slices c0 and c1 of the plan (`docs/specs/2026-12-17-computer-use-plan.md`): the tool words, the wire contract and the target state machine. Nothing here touches the screen yet.

## The words

`packages/core/src/ComputerTools.ts` holds `COMPUTER_TOOL_NAMES` (the `computer_*` tool names), `COMPUTER_SKILL` and the skill-turn tool list `SKILL_TURN_TOOLS`, which now also lists `computer-requests`. Core re-exports them from `packages/core/src/index.ts`.

## The wire contract

`packages/protocol/src/ComputerAutomation.ts` (entry `@agent-harness/protocol/ComputerAutomation`) holds the typed contract, in the style of `BrowserAutomation`. Wire keys are snake_case; the TypeScript types are camelCase.

- **Actions** (`ComputerActionKind`): `apps`, `attach`, `snapshot`, `click`, `type`, `key`, `screenshot`, `close`. The model never names a coordinate, a selector or a script. It names an element ref of the last snapshot.
- **Grant mode** (`ComputerGrantMode`): `observe` or `drive`. An `observe` grant refuses `click`, `type`, `key` and an `attach` in `drive` mode. A `screenshot` needs the grant flag `screenshots`.
- **Window identity** (`ComputerWindowIdentity`): window id, process id and process creation time. The window id alone is reused by the OS.
- **Receipts** (`ComputerReceiptKind`): `apps`, `attached`, `snapshot`, `acted`, `screenshot`, `closed`, `refused`, `uncertain`.
- **Refusal codes** (`ComputerRefusalCode`): `invalid_request`, `authority_unavailable`, `lease_revoked`, `expired`, `stale_target`, `stale_snapshot`, `stale_element`, `unsupported_target`, `cancelled_before_dispatch`, `native_unavailable`, `capture_unavailable`, `occluded`, `not_stable`, `not_actionable`, `busy`, `awaiting_person`, `elevated_window`, `secure_input`, `password_field`, `mode_observe_only`, `gate_denied`, `profile_refused`.
- **Uncertain codes** (`ComputerUncertainCode`): `mutation_outcome_unknown`, `cancelled_after_dispatch`. An uncertain action is never replayed.
- **Limits**: `COMPUTER_CONTROLLER_LIMITS` (snapshot size, text size, capture size, action time, lease of 10 minutes).

## The target state machine

`packages/sessions/src/computer/State.ts` holds the records (`ComputerGrant`, `ComputerTarget`, `ComputerActionRecord`, `ComputerCaptureRecord`) and the pure reducers. There is no repository or service yet.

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

`packages/host/src/computer/Port.ts` is the host side of `ctx.computerAutomation` (capability `computer_automation`), copied from the browser port. A plugin gets `begin`, `checkSecrets` and `redact`. A generation gives `check`, `restriction`, `prepare`, `await`, `capture` and `cancelAll`. It never gives `env`, the relay, the bus, a controller identity or a repository. Action and capture views carry ids and state only.

`begin` answers at once with no database wait. It returns `{ unavailable: true, reason }`, and the reasons are checked in this order:

| Reason | When |
|---|---|
| `os` | the host is not Windows (macOS and Linux have no engine) |
| `elevated_host` | the host runs elevated |
| `no_owner` | no turn id, no active turn for the session, a turn id of another turn, or no native controller bound |

A generation captures the controller at `begin`. `check` throws when the controller or the tenant changed. The access profile restriction is read once, at the first `prepare` or `restriction()`, never in `begin`. In this slice the host reads none (profiles for computer use are a later slice).

**One grant per desktop.** The journal refuses a second live grant on the same desktop as `busy`, from any session.

**Implicit consent is set by the host.** `prepare` passes `implicitConsent: true` to the journal inside the host. The plugin call type has no such field, and a field a caller adds is dropped. The call approval of the tool is the consent that mints the one grant of an `attach`. The window an `attach` names is resolved by the host (`resolveWindow`), never taken from the model. The call may carry a `targetId` for every action after the attach.

## The relay

`packages/host/src/computer/Relay.ts` (`HostComputerAutomationRelay`, on the host as `computerAutomationRelay`) is the private route of the native side. It receives detached controller references only. `bindController` binds one (none, active, closing, none). `authority()` gives the controller only while the binding is active. `claim`, `receipt` and `release` check the reference, then call the journal in one transaction. The relay keeps one retained target (quota 1) and the screenshot captures that the native side has not released yet; `waitForCleanup` waits for both, with a 30 s timeout. `reconcile` stops the actions of a lost controller, an expired grant or a past deadline. There are no public grant methods yet.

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

In this slice there is no screen for the person to approve one action. A `confirm` verdict therefore ends the call as a refusal (`gate_denied`) that names the rule, says the action was not done and says the person can do it in the window. A `deny` verdict ends the same way. The decider (rule 3) is not built.

## Not built

The plugin `computer-tools`, the decider of the gate (rule 3), the consent methods and screens, the native Windows engine (`src-tauri`), the plugin rows in `config/` and the app screens are not built. No tool runs and no window is read or controlled. The journal and the port exist (slice c1), but nothing binds a native controller yet.

## Native engine seam

This section covers the native side as built in slice c2. It holds the seam only. No OS call exists yet.

The code is in `apps/agent-harness-app/src-tauri/src/computer/`. The trait `ComputerEngine` (`engine.rs`) has five calls: `capabilities`, `list_windows`, `attach` (by window identity: window id, process id and process creation time), `snapshot` (bounded nodes with `element_ref`, `role` and `name`, and a `truncated` flag) and `close`. A failed call returns an `EngineError`. Its `code()` is the wire refusal code (`native_unavailable`, `stale_target`, `stale_element`, `elevated_window`, `unsupported_target`). These strings have one home on the native side, the `refusal` module.

`EngineCapabilities` has the flags `can_observe`, `can_drive`, `can_screenshot` and `reports_elevated`. A target without native code (macOS, Linux) uses `EngineCapabilities::NONE` and answers `native_unavailable`.

Every decision is a pure function with a unit test: `filter_windows` (drops the own process and invisible windows, caps the list), `same_window` and `check_attach` (stale or elevated), `strip_format_chars` (Unicode Cf characters), `clamp_chars` and `build_snapshot` (skips password fields, caps nodes and name text, sets `truncated`). The limits mirror `COMPUTER_CONTROLLER_LIMITS`.

`FakeEngine` (`fake.rs`, tests only) has a scripted window list and tree, deterministic ids and one-shot failure injection (`Unavailable`, `StaleTarget`).

The real engine, built on Windows UI Automation with the `windows` crate, comes in slice c3.
