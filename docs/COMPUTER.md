# Computer use

Computer use lets an agent look at and control one desktop window that the person grants. This page describes what exists after slice c0 of the plan (`docs/specs/2026-12-17-computer-use-plan.md`): the tool words, the wire contract and the target state machine. Nothing here touches the screen yet.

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

## Not built

The plugin `computer-tools`, the port, the gate, the journal and the relay, the consent methods, the native Windows engine (`src-tauri`), the plugin rows in `config/` and the app screens are not built. No tool runs and no window is read or controlled.
