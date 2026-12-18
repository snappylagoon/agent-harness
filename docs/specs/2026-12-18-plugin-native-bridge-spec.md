# Plugin native bridge: one command, a fixed allow-list

Status: Spec only, 2026-12-18. Nothing is built beyond the capability entry `native:<cap>` (parsed, in the tier table) and its tier refusal. No Tauri, Rust, protocol or worker code exists. Step w8 of the [plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md).

## Goal

A plugin sometimes needs a native action that only the desktop shell can do (for example, act on one window for computer use). The shell must stay the owner of every native action. A plugin must not get a raw `invoke`. This page says how a plugin asks, and how the shell refuses or allows.

## Rules

- There is one command: `plugin_native_call(plugin_id, capability, payload)`.
- The shell owns a FIXED allow-list of native capabilities. Each one has its own payload schema, its own consent and its own grant. Example: a `window` grant for computer use, scoped to one window.
- No UI module and no plugin gets the raw Tauri `invoke`. Only the one command is reachable.
- A plugin cannot widen a grant. The payload is checked against the schema of the granted capability and its scope. An extra field or a wider scope is refused.
- The allow-list changes only in a shell release. A plugin or a setting cannot add a row.
- Capability ids use the wire form `native:<cap>` (scope One). The parser already accepts it. Example: `native:window`.

## Allow-list (examples, not final)

| Capability id | Payload | Consent owner | Grant scope | Risk | Audit event |
|---|---|---|---|---|---|
| `native:window` | `{ window_id, action }` | shell dialog (pick the window) | one window | high | `native_window_used` |
| `native:screenshot` | `{ window_id }` | shell dialog | one window | high | `native_screenshot_taken` |
| `native:notify` | `{ title, body }` | none beyond the grant | whole plugin | low | `native_notify_sent` |
| `native:open_path` | `{ path }` | shell dialog (pick the path) | one path | medium | `native_path_opened` |

## Call flow

States of one call: `called`, `allow_listed`, `tier_ok`, `grant_ok`, `consented`, `ran`, `denied`, `failed`.

| From | Event | To | Note |
|---|---|---|---|
| `called` | capability is in the allow-list | `allow_listed` | else `denied` |
| `allow_listed` | payload fits the schema | (check tier) | else `denied` |
| `allow_listed` | tier rule is not refused now (`isRefusedNow`) | `tier_ok` | `marketplace` and `self_edited` are refused: `denied` |
| `tier_ok` | the host has an effective grant for the plugin and scope | `grant_ok` | no grant: `denied` (default closed) |
| `grant_ok` | shell consent is given (or the capability needs none) | `consented` | the shell asks, not the plugin |
| `consented` | the shell action runs | `ran` | error from the shell: `failed` |
| `ran`, `denied`, `failed` | the host writes the audit event | end | audit goes through the host bus path |

Every denial returns `capability_denied` (`AiErrorCode.CapabilityDenied`, `packages/core/src/ErrorCodes.ts`) with the plugin id and the capability. A failure that is not a denial returns the usual error code of the shell action.

## Stale or revoked grant, and cancellation

- The host checks the grant at call time, not at plugin load. A revoked or expired grant (`grantStep`) denies the next call.
- A grant revoked while a call runs cancels the call. The shell stops the action when it can, and the audit event says `cancelled`.
- A stale reply (the call ended or the plugin unmounted) is dropped. It does not change state.
- A plugin unmount cancels its open calls.

## Audit

The host, the only writer of the audit store, writes one event per call (allowed, denied, failed or cancelled) through the transactional bus path. A subscriber never sees a rolled-back event. The payload is not stored: only the capability, the scope and the outcome.

## Dependencies

- w4 (marketplace trust from the host) must exist before a marketplace plugin can ask at all.
- w9 (`isolation: worker`) must exist before `native` is allowed for marketplace. Until then the tier table keeps `native` at `worker_only` for marketplace (refused now) and `refused` for `self_edited`. In-process plugin code is not a sandbox, so a grant for `user` plugins is a promise and an audit line.

## What is built

- The `native` entry in the capability enum and the scoped form `native:<cap>`.
- The tier row: bundled auto, user ask (high risk), marketplace worker only, self_edited refused.
- `isRefusedNow`: `native:<cap>` is refused for marketplace and self_edited.
- `native` is not in `ENFORCED_CAPABILITIES`: no code path checks it for the other tiers.
- A pinning test: `tests/kernel/NativeCapability.test.ts`.

## Open questions

- Which capabilities go in the first allow-list? Computer use (the [computer use plan](2026-12-17-computer-use-plan.md)) needs `window`; the rest are open.
- Does a grant for `native:window` name the window by id or by process? An id can go stale; a process can be spoofed.
- Does the shell consent dialog show on every call, or once per grant?
- How does the worker (w9) reach `plugin_native_call`: through the host, or direct?
- Gaps found by the browser migration ([plan](2026-12-18-migrate-browser-tools-plan.md)): the bridge is one call and one reply. Should it get an inbound event channel from the shell to the host (facts, receipts, watchdog)?
- Can custody (pages, captures) outlive a call and the plugin? The spec says an unmount cancels open calls; that must not drop custody that still needs a confirmed release.
- How does a grant that is a page lease (ten minutes per session) fit a bridge grant that is per plugin and scope?
- Which `isolation: worker` (w9) rule must hold before a non-bundled plugin may hold these capabilities?
