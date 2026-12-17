Status: Built as engine code and tests, not yet live for agents (slices 1 to 7): the protocol contract, the in-page bundle, the `BrowserEngine` trait with a fake engine, the WebView2 CDP adapter with observe-after-act, the in-page engine (nonce IPC, login handoff, per-site profile, secret placeholders, untrusted-content fence), the macOS and Linux surfaces behind `cfg(target_os)`, and the docs ([docs/BROWSER.md](../BROWSER.md) describes how it works). Pending: manual macOS and Linux proofs (never compiled or run there), live wiring of an `in_page` pane on Windows (still refuses `native_unavailable`), macOS hidden-window trusted input and Linux (Wayland) input, the CEF decision (not built), and a benchmark report before any tool-description or system-prompt change or any new agent-visible tool (login handoff, secrets, engine choice).

# Engine-neutral browser agent layer: plan — 2026-12-15

Builds on [Full in-app Browser plan](2026-12-13-full-browser-plan.md) and [investigation](2026-12-13-full-browser-investigation.md) (Brave/WebView2/CEF comparison). Evidence: a read-only research swarm on 2026-12-15 (open-source projects, the repo's browser seams, Wry 0.58.2 source, protocols, engines). Items marked **(U)** are unverified.

## 1. Problem

Agents browse far worse than a person, and only on Windows.

| Gap | Today (code) |
|---|---|
| Reading | `browser_snapshot` is a flat `{element_ref, role, name}` list, 100 nodes / 10k chars, no text, values, hrefs, states or hierarchy (`automation.rs`, `Tools.ts:39`) |
| Seeing | Screenshots return sha256 and size only; the model gets no pixels (`docs/BROWSER.md`) |
| Acting | Click only on `<button>`/`<a>`; type only into plain text inputs, never clears, no Enter; no scroll, keys, select, check, hover, wait, back/forward, tabs, iframes, dialogs, uploads |
| Cost | 4–5 opaque ids per call; any navigation stales every ref; a 6-field form is about 8–10 calls |
| Auth | Fresh throwaway profile per agent pane: no login handoff, no persistence |
| Platforms | `src/browser` is `#[cfg(windows)]`; macOS/Linux have nothing; `BrowserCustody.ts` throws unless `win32` |
| Privacy | WebView2 sends required diagnostics to Microsoft and cannot be fully disabled |

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | One shared TypeScript in-page bundle (`snapshot`, `act`) is the baseline on every engine | Only approach that runs inside our own pane on WebView2, WKWebView and WebKitGTK; WKWebView and WebKitGTK have no CDP |
| D2 | A `BrowserEngine` interface with capability flags; tools degrade to the in-page path or return `unsupported` | BiDi/CDP reach embedded views on only one engine; protocols are upgrades, not the base |
| D3 | The existing WebView2/CDP code becomes engine 1 with byte-identical behaviour | Zero regression, keeps the live benchmark valid |
| D4 | CEF (cef-rs) is the optional Google-free engine, decided after the in-page engine's measured limits | One Chromium on all OSes, CDP, trusted input; but ~200–300 MB per OS **(U)**, a Chromium update treadmill, and `tauri-runtime-cef` targets Tauri 3 alpha, not our 2.13 |
| D5 | Fork Playwright's injected package (Apache-2.0); do not copy axe-core (MPL-2.0) or BrowserOS (AGPL-3.0) | Roles, accessible names, visibility, states, hit-target checks already solved; re-implement BrowserOS/agent-browser/browser-use ideas from description |
| D6 | Existing `browser_*` tool descriptions stay unchanged until a benchmark report exists | Evidence gate: eight `browser_*_description` rows in `tests/guards/evidence-gate.json` |
| D7 | Every page-derived string is untrusted data | Prompt injection is unsolved; nonce-fenced boundary, domain policy, confirm gate (section 7) |

Rejected: adopting browser-use (Python, cloud default, arbitrary code), BrowserOS (AGPL, separate Chromium fork), agent-browser as a runtime (separate Rust binary, needs an open CDP port into WebView2), BiDi as the base layer (cannot reach embedded views; Safari/WebKitGTK support unconfirmed).

## 3. Reference ideas adopted

| Idea | Source | Slice |
|---|---|---|
| Indented text snapshot with `[ref=eN]`, interactive-only / scoped filters, topmost modal only, hints for unnamed controls | agent-browser, Playwright, BrowserOS | 1, 2 |
| Refs never recycled; stale ref fails with a specific error; fingerprint re-resolve | agent-browser | 2 |
| `diff` / observe-after-act: return changed lines and a network-settle report | agent-browser, BrowserOS | 4 |
| Loud actionability failures: occluded, disabled, off-viewport, not stable | Playwright, agent-browser | 2 |
| `read` (markdown) and `grep`; separate cheap `extract` call | BrowserOS, browser-use | 2 |
| Cursor-pointer detection for non-semantic clickables | BrowserOS, browser-use (old tags) | 2 |
| Settle before snapshot (DOM quiet, network quiet, animations) | ABP, Playwright | 2 |
| Event-driven watchdogs for dialogs, downloads, popups | browser-use | 6 |
| Login handoff as a state machine; audit trail | BrowserOS | 5 |
| Secret placeholders the model never sees | browser-use | 5 |

## 4. Architecture

```
Tool (browser_*) ─ Host relay ─ session services ─ Tauri command browser_control
                                                      │
                                   Rust BrowserEngine trait (ungated)
                          ┌──────────────┬────────────────┬──────────────┐
                    WebView2 CDP    In-page engine     CEF engine (opt.)
                    (engine 1)      (wry evaluate +    (CDP, trusted
                                     nonce IPC)         input)
                                       │
                         shared TS bundle: snapshot() / act()
```

Engine-neutral already (no change): `packages/protocol/src/BrowserAutomation.ts`, session reducers `nextBrowserAction` / `nextBrowserCapture`, Host relay and tools, `automation_contract.rs`, `automation_relay.rs`, `automation_capture.rs`.

Windows/CDP-specific (to abstract): `automation.rs` (the `Step` chain: `Ax`, `SnapshotDocument`, `InputDocument`, `World`, `Resolve`, `Atomic`, `Capture`), `automation_cleanup.rs`, `automation_profile.rs`, `windows.rs`, `BrowserCustody.ts`.

### 4.1 Rust boundary (new `browser/driver/`, not `cfg(windows)`)

```rust
pub(crate) trait BrowserEngine {
    fn capabilities(&self) -> EngineCapabilities;
    fn evaluate_script(&self, call: ScriptCall) -> Result<ScriptOutcome, EngineFault>;
    fn capture_viewport(&self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault>;
    fn current_document(&self) -> DocumentFact;
    fn interrupt(&self);
    fn close(&self) -> CleanupFact;
}
pub(crate) trait BrowserEngineFactory { fn open_page(&self, spec: PageSpec) -> Result<Box<dyn BrowserEngine>, EngineFault>; }
pub(crate) trait BrowserProfileGuard { fn preflight(&self) -> Result<(), String>; fn attest(&self, root: &Path) -> Result<(), String>; }
```

`EngineCapabilities` flags (snake_case on the wire): `trusted_input`, `ax_tree`, `cross_origin_frames`, `network_observe`, `dialogs`, `downloads`, `file_upload`, `screenshot`.

### 4.2 Shared script contract (new module in `packages/protocol`)

`snapshot({ maxNodes, maxTextChars, interactiveOnly, scopeRef })` and `act({ kind, ref, text, deadlineMs, interior })` return `{ status, code, mutated }`. Result codes map one-to-one to `BrowserRefusalCode` / `BrowserUncertainCode` (no new literals elsewhere). A page-owned ref table keyed by `snapshotId` replaces `backendNodeId`; navigation clears it and stale refs are refused as `stale_element`.

### 4.3 In-page bundle modules

| Module | Content | Source |
|---|---|---|
| `bootstrap` | idempotent per frame (`Symbol.for` guard), per-document id, top-frame detection (WebView2 always injects subframes) | new |
| `roles` | implicit roles, accessible name/description, open-shadow walking | fork of Playwright `roleUtils` (fallback: dom-accessibility-api) |
| `visibility` | computed style, rect, `checkVisibility()`, `elementsFromPoint` hit target through shadow roots, cursor-pointer / `onclick` heuristics | Playwright, browser-use heuristics |
| `states` | disabled (fieldset inheritance), checked, expanded, selected, readonly, required, value, invalid | Playwright |
| `snapshot` | indented tree, `[ref=fNeM]`, scroll containers, iframe stubs, hints, diff | new, format after agent-browser |
| `refs` | `Map<id, WeakRef<Element>>` + `WeakMap`, `FinalizationRegistry`, fingerprint re-resolve | new |
| `actions` | click, hover, type, fill, select, check, press, scroll, drag, upload, focus, each behind the actionability loop (attached, visible, stable over two frames, enabled, receives events, scrolled into view) | Playwright semantics |
| `settle` | DOM quiet 300 ms, in-flight fetch/XHR zero for 500 ms, no running animations, total cap about 3 s, returns a `settled` flag | new |
| `extract` | Readability and turndown on a cloned document | Apache-2.0 / MIT |
| `bridge` | command in, reply out, `frameId`, request id, per-view nonce | new |

Synthetic event fidelity: full pointer/mouse sequence with focus; native value setter plus `input`/`change` for controlled inputs; `execCommand('insertText')` for rich editors; `DataTransfer` for uploads (host passes bytes, size-capped).

### 4.4 Frames and isolation

- The bundle is injected in every frame; each frame snapshots itself; the host assembles. A parent iframe stub is matched to a child by a nonce handshake over `postMessage`. Actions route to the owning frame instead of translating coordinates.
- Wry 0.58.2 runs init scripts and IPC in the **page world** on all three engines, and the Linux IPC origin is the top-level URL. So every message is untrusted and authenticated by a per-view nonce held in Rust; the bundle must also tolerate prototype tampering. Windows keeps CDP isolated worlds through engine 1; macOS `WKContentWorld` would need our own objc2 code **(U)**.
- A popup sharing its opener's controller on macOS skips init scripts and the IPC handler (wry comment): popups need explicit handling or stay blocked.

### 4.5 Platform matrix (wry 0.58.2, read from source)

| Capability | WebView2 | WKWebView | WebKitGTK |
|---|---|---|---|
| Init script every frame | yes (always) | yes (`for_main_only=false`) | yes (`AllFrames`) |
| `evaluate_script_with_callback` | yes | yes (null result gives empty string) | yes |
| Trusted input without CDP | no (CDP gives it) | native `NSEvent` **(U)** | none public **(U)** |
| Screenshot | CDP or `CapturePreview` | `takeSnapshot` via `with_webview` | `get_snapshot` via `with_webview` |
| Download hooks | start/complete | complete path empty | via web context |
| Profile | user-data folder | data-store id, macOS 14+ | directory |

## 5. State machine

Existing states are kept (action `queued → claimed → terminal`, screenshot via `capture_pending`; page `ready | busy | uncertain | closed`; pane `Page = Loading | Ready | Revoked`, `Visibility`, `Disposal`, operation `Phase = Reserved | Dispatched | Done`; capture `awaiting_bytes → staged → stored → ready`).

Changes:

| Event | From | To | Note |
|---|---|---|---|
| `engine_fault` (new) | `Dispatched` | `uncertain` / `native_unavailable` | never replayed |
| `navigated` | `Ready(epoch)` | `Loading(epoch+1)` | clears the ref table |
| `stale_ref` | `Reserved` | `Done(refused: stale_element)` | agent re-snapshots |
| `login_wall_detected` (slice 5) | `busy` | `awaiting_person` | agent paused, person notified |
| `person_resumed` | `awaiting_person` | `ready` | events on the existing bus |

`awaiting_person` is a named member of the page-state union, not a flag. Cancellation before dispatch is `Done(cancelled)`; after dispatch it is `uncertain`. Terminal states stay absorbing.

## 6. Slices (each a vertical slice with tests)

| # | Slice | Tests |
|---|---|---|
| 1 | Protocol: script request/result types, golden fixture, result-code table | extend `tests/protocol/BrowserAutomation.test.ts`; table test result to refusal code |
| 2 | Shared bundle in jsdom/happy-dom: snapshot (text, values, hrefs, states, hierarchy, filters), refs, actionability, settle, `read`/`grep`, widened actions | new `tests/app/BrowserDriverScript.test.ts`; semantics of `automation_dom.js` ported as table cases |
| 3 | Rust `BrowserEngine` trait plus a fake engine; operation state moves onto the trait | Rust tables: stale-epoch, cancel-before-dispatch, cancel-after-dispatch; `automation_owner_*` stay green |
| 4 | WebView2 CDP adapter with identical output; `diff` / observe-after-act | `tests/e2e/BrowserSkill.ts`, `scripts/BrowserLive.ts` unchanged and green |
| 5 | In-page engine on the Windows pane; login handoff, per-site persistent profile, secret placeholders, untrusted-content fence | native fixtures; `tests/api/BrowserIsolation.test.ts`; handoff transition table |
| 6 | macOS and Linux surfaces: neutral `windows.rs`, platform-keyed `BrowserCustody` assertion, dialog/download/popup watchdogs | `BrowserCustody` and bridge tests with a per-OS fake owner; per-OS manual proof |
| 7 (done) | Docs: update `docs/BROWSER.md`, finalise this spec | `bun run docs:check` |

Built so far: slice 1 (the protocol contract `BrowserDriverScript.ts`, its golden fixture and result-code table) and slice 2 (the in-page driver script in `apps/agent-harness-app/src/features/browser/script/`, bundled by `driver:build` into `src-tauri/src/browser/driver/driver_script.js`; how it works is in `docs/BROWSER.md`, "In-page driver script"). The in-page engine (slice 5) now loads it. The constants the script imports live in `packages/protocol/src/BrowserDriverCodes.ts` so the bundle carries no zod.

Slice 5 (Rust side): `driver/inpage.rs` (`InPageEngine`, `ScriptHost`, `ChannelHost`), `driver/nonce.rs` (`NonceGuard`), the `engine` and `profile` fields of the Rust `open` request; an `in_page` pane still refuses `native_unavailable` until the Windows wiring is proven live. Needs a benchmark report before shipping: any tool-description wording, and any agent-visible tool for login handoff, secrets or engine choice.

Slice 3: `src-tauri/src/browser/driver/` (`engine.rs`: the `BrowserEngine` trait, capability flags, fault kinds; `state.rs`: the pure reducer `step` over `Page`, `Visibility`, `Disposal`, `Phase`; `fake.rs`: the test-only `FakeEngine`); the Windows controller in `automation.rs` imports these types and derives the uncertain receipt from the reducer, and the `automation_owner_*` tests stay green.

Slice 4: `driver/cdp.rs` (the WebView2 CDP adapter, engine 1, same output as before) and `driver/observe.rs` (line diff and network ledger reducer); the protocol side is `BrowserObserveRequest` and `BrowserObservation` in `BrowserDriverScript.ts`. Observe-after-act is internal and off by default; no tool text mentions it.

Slice 5 (TypeScript side): the login handoff state in `packages/sessions/src/browser/State.ts` (`awaiting_person`, events on the bus), the nonce-fenced untrusted page content in `packages/host/src/browser/Fence.ts`, secret placeholders in `packages/host/src/browser/Secrets.ts`, per-site profile custody, the task domain allowlist and the `engine` and `profile` wire fields of `open`.

Slice 6: the neutral surface `browser/surface/` (`SurfaceOwner`, `SurfacePlan`, wry owners for macOS and Linux, the Unix socket owner transport, watchdog facts on the existing facts channel), `driver/watchdog.rs` (dialog, download and popup reducer) and the platform-keyed `BrowserCustody` assertion in `apps/agent-harness-api/src/native/BrowserCustody.ts`. All macOS and Linux code sits behind `cfg(target_os)` and has never been compiled or run there; the agent claim, prepare and perform flow is not ported off Windows (see `docs/BROWSER.md`, "macOS and Linux surfaces").

Slice 7: `docs/BROWSER.md` describes how the layer works (this spec keeps plans and decisions); the status line above lists what is pending.

Built so far: slice 1 (the protocol contract `BrowserDriverScript.ts`, its golden fixture and result-code table) and slice 2 (the in-page driver script in `apps/agent-harness-app/src/features/browser/script/`, bundled by `driver:build` into `src-tauri/src/browser/driver/driver_script.js`; how it works is in `docs/BROWSER.md`, "In-page driver script"). Nothing loads the script yet; slices 3 onward are not started. The constants the script imports live in `packages/protocol/src/BrowserDriverCodes.ts` so the bundle carries no zod.

Slice 5 (Rust side): `driver/inpage.rs` (`InPageEngine`, `ScriptHost`, `ChannelHost`), `driver/nonce.rs` (`NonceGuard`), the `engine` and `profile` fields of the Rust `open` request; an `in_page` pane still refuses `native_unavailable` until the Windows wiring is proven live. Needs a benchmark report before shipping: any tool-description wording, and any agent-visible tool for login handoff, secrets or engine choice.

Slice 6: the neutral surface `browser/surface/` (`SurfaceOwner`, `SurfacePlan`, wry owners for macOS and Linux, the Unix socket owner transport, watchdog facts on the existing facts channel), with the watchdog reducer and the platform-keyed `BrowserCustody` assertion. Pending: every macOS and Linux behaviour is unproven (list in `docs/BROWSER.md`, "macOS and Linux surfaces"); the agent claim, prepare and perform flow is not ported off Windows; the `--owner-request` entry is not extended for Unix sockets.

Optional after slice 5 (own spec): CEF engine behind the same trait, only if measured limits justify it.

## 7. Safety

- Wrap every page-derived result in a per-call random-nonce boundary (`[UNTRUSTED_PAGE_CONTENT nonce=… origin=…]`); tool descriptions state results are data, not instructions.
- Keep the origin policy from `docs/BROWSER.md` (loopback, private, IP, credentialed URLs and non-http(s) refused); add a per-task domain allowlist.
- Confirm gate before irreversible submits (kept from `SKILL.md`).
- Secrets: placeholders the model never sees, typed host-side and redacted from output and logs.
- Fix the tool-description wording ("person-issued grant" versus the implicit grant in `docs/BROWSER.md:43`) only together with a benchmark report.

## 8. Privacy

| Engine | Posture |
|---|---|
| WebView2 | Required Microsoft diagnostics and minidumps cannot be disabled (Microsoft data-privacy doc); SmartScreen on by default; limit with policy and disclose |
| WKWebView / WebKitGTK | No Google-style telemetry **(U)** |
| CEF (optional) | Real Chromium, so harden: `--disable-field-trial-config`, `--disable-background-networking`, `--disable-component-update`, `--disable-sync`, `--disable-breakpad`, `--no-first-run`, `--disable-extensions`, `--password-store=basic`; `--disable-features=OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch,MediaRouter,LensOverlay`; `--enable-features=SkipListAccountsWithoutGaiaCookies`; no Google API keys; non-Google search engine; prefetch off; WebRTC IP-handling policy; CDP on 127.0.0.1 only; `--host-resolver-rules` blackholing `*.google.com`, `*.googleapis.com`, `*.gvt1.com`. Safe Browsing and DNS-prefetch prefs **(U)** on stock CEF. Verify with mitmproxy/Wireshark on a clean profile at first launch, 10 minutes idle and during a page load |

## 9. Guards and evidence

- Evidence gate: no tool-description change without a report in `docs/specs/reports/` and an updated hash row.
- New wire strings (result codes, capability flags) live in `BrowserRefusalCode` or the new protocol module and are imported; no literals (`bun run test:guards`).
- New crates or npm packages (Playwright fork, Readability, turndown) must be recorded under the no-new-dependency guard (`dependencies-recorded.json`); wry and webview2-com stay pinned.
- New files outside `src-tauri/src/browser/` and `BrowserCustody.ts` go into the protected-paths list (`packages/host/src/BuiltinHooks.ts`).
- Benchmark: extend beyond weather and Wikipedia to multi-step forms, login wall, iframe, SPA, cookie banner and dropdown tasks, per engine, before any agent-visible change.

## 10. Open questions

State as of slice 7 (original questions kept).

1. CEF: ship, or stay on system webviews until measured limits justify it? (size, update treadmill, Tauri 3 alpha). Still open: not built, no measurement taken; needs its own spec.
2. macOS trusted input in hidden windows and Linux input under Wayland **(U)**: native backends, or accept untrusted events there? Still open: the macOS and Linux code is unproven; no native input backend exists.
3. WebView2 `args.Source` for iframe IPC, WebKitGTK per-world scripts through wry, Linux file choosers **(U)**. Partly answered: the nonce IPC guard (`driver/nonce.rs`, `NonceGuard`) checks the view id and the origin of each message, with tests. The live WebView2 check, WebKitGTK per-world scripts and Linux file choosers are still open (manual proof).
4. Bundle size and licence NOTICE handling for the Playwright fork. Answered for licensing: `apps/agent-harness-app/src/features/browser/script/NOTICE.md` and `NOTICE-extract.md` keep the Apache-2.0 notices and mark modifications; no axe-core or BrowserOS code was copied. Bundle size is not measured here.
5. Which agents get the browser tools after the benchmark (today only `web-researcher`). Still open: it waits for the benchmark report (evidence gate).

## 11. Not covered

Vision or set-of-marks fallback, a `run` scripting tool (blocked by the failed Playwright isolation gate), stealth and captcha solving, tablet/mobile layout.
