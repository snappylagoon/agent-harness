Status: Built Windows basic native Browser with recorded G1b/G2-G6 proofs and combined verification; original zero-request G1 remains failed; R12, packaged install/update and physical multi-monitor proof remain deferred.

# Full in-app Browser implementation plan — 2026-12-13

## 1. Problem Summary

| Item | Decision / boundary |
| --- | --- |
| Scope | Windows desktop full remote browsing in existing Browser dock panes; React/Tauri shell preserved; desktop >=1024px; tablet/mobile deferred |
| Evidence | [Investigation and official versioned sources](2026-12-13-full-browser-investigation.md); base `8c945b9`; Tauri 2.13.0 / Wry 0.58.2 / webview2-com 0.39.1 |
| Recommendation | Bridge-free Wry/WebView2 content controller; Tauri content child rejected by observed bridge injection; real API Origin/auth gates remain authority boundary |
| Brave preference | No supported desktop embedding SDK found; installed Brave cannot replace WebView2 runtime; full Brave UI/security/extensions not inherited |
| Fallback | Explicit external-browser action; optional separately designed external Brave launch; separate window is not in-app success |
| Preserve | Route-owned project/global layouts, dock tabs, terminal/chat state, shared 40px chrome /32px controls, existing typed EventBus and transactional persisted-event path |
| No shortcut | Do not widen shared `LocalUrl`, strip site protections, proxy remote pages, relax shell CSP globally, disable TLS/sandbox, copy Brave data or inject harness bridge into content |
| Product defaults | One persistent app-owned browser profile per workspace scope; same-scope tabs share session; separate scopes isolate; search provider default recommended Brave Search with visible setting |
| Questions | Coordinator accepted G1b; unauthenticated reachability/resource residuals accepted explicitly; original zero-request G1 remains failed |
| Later integration input | Combined UI/Projects/clipboard head `678bd41c7be6edd063f12a2b2d1e0e7596253137`, only after G1b approval; preserve route scope, Tasks/projectSetup policy and header/close styles; no composer/send overlap |

## 2. Current Flow Graph

Baseline at8c945b9; implemented native flow is described in the expected graph and actual-contract table below.

```mermaid
flowchart TD
  Route[WorkspaceScreen validated route scope] --> Host[PaneHost + LayoutStore scoped document]
  Host --> Pane[BrowserPane React toolbar]
  Plugin[PaneContext actions.setUrl] --> Address[normalizeAddress]
  Pane --> Address
  Address --> Local[protocol localUrl: loopback HTTP only]
  Local -->|reject| Alert[Local-only alert + external action]
  Local -->|accept| History[Typed-address history + onNavigate]
  History --> Store[LayoutStore -> PluginState shell storage]
  History --> Frame[Sandboxed iframe]
  Frame --> CSP[Shell frame-src loopback only]
  CSP --> Site[Site XFO/frame-ancestors + cross-origin boundary]
  Pane --> Probe[Native.frameHeaders -> Tauri frame_headers -> loopback TCP]
  Probe --> Notice[Framing refusal or no-load timer]
  Alert --> Open[Native.openExternal -> opener OS default]
  Host --> Dock[Dockview always-mounted allocation / MainSurface inset]
```

| Boundary | Code evidence / observed limitation |
| --- | --- |
| Route / pane | `apps/agent-harness-app/src/screens/chat/WorkspaceScreen.tsx:7`; `src/features/layout/PaneHost.tsx:213,265,282` |
| Validation / frame | `apps/agent-harness-app/src/features/browser/Address.ts:24`; `packages/protocol/src/LocalUrl.ts:26`; `BrowserPane.tsx:204`; `src-tauri/tauri.conf.json:31` |
| Native | `apps/agent-harness-app/src/native/Native.ts:23`; `Tauri.ts:151`; `src-tauri/src/lib.rs:203,234,269`; no native browser content controller |
| Dock / persistence | `apps/agent-harness-app/src/features/layout/DockviewAdapter.ts:26`; `DockviewView.tsx:87`; `LayoutStore.ts:40`; `src/lib/PluginState.ts:1` |
| Unknown | Loaded WebView2 runtime, native child overlay allocation and popup/controller compatibility; resolve G0–G5 |

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart TD
  Input[Address / browser chord / trusted plugin intent] -->|R1| Policy[Browser-only URL policy]
  Policy -->|reject / external protocol| Decision[Visible refusal or origin-aware confirmation R7]
  Policy -->|HTTP or HTTPS| Owner[Scoped browser owner + pure reducer R2 R10]
  Dock[Route + Dockview measured content + overlay owners] -->|R3 geometry/visibility| Owner
  Owner -->|typed commands R4| Adapter[Trusted Native browser port]
  Adapter --> Runtime[Isolated native content controller R5 R6]
  Runtime --> Site[Top-level untrusted website; no harness authority]
  Runtime -->|native facts + epoch/nav id/seq| Adapter
  Adapter -->|R2 committed snapshot/error/cancel| Owner
  Owner --> Chrome[React address/title/favicon/history/loading/error R2]
  Owner -->|R6 safe committed URL| Layout[Existing scoped LayoutStore]
  Runtime -->|R8 popup/download/upload| Request[Correlated native request]
  Request --> SafeUI[Trusted shell decision; reject stale requests R7]
  SafeUI --> Runtime
  Runtime -->|process failed| Failure[Crashed R10]
  Failure -->|explicit retry / fresh epoch| Adapter
  Owner -->|close/scope teardown R3 R10| Dispose[Hide -> cancel requests -> release hooks -> close]
```

| ID | Rule | Observable proof / release |
| --- | --- | --- |
| R1 | Browser-specific normalization: `google.pt` -> `https://google.pt/`; words -> encoded configured search URL; keep `3000`, `:3000`, localhost:port HTTP shortcuts; explicit HTTP/HTTPS retained | Table covers whitespace, IDN, paths, query/fragment, port bounds, malformed URL, URL credentials; no insecure remote HTTP fallback from HTTPS failure; MVP |
| R2 | Native authority for committed URL/title/favicon, redirect and same-document changes, back/forward, reload/stop, loading/error; draft address separate from committed page | Click links then Back/Forward, redirect, pushState/hash, dynamic title, stop/retry/error; controls reflect native stack; old typed-only history removed for native path; MVP |
| R3 | Multiple Browser panes independently follow scoped dock lifecycle: visible split panes, hidden tab, resize/move/maximize, route teardown, tray hide, close | No content leaks into another group/scope, modal or toolbar; scale/focus correct at 100/125/150/200%; 40px/32px token overrides measured; G2/MVP |
| R4 | Typed command/fact adapter; unique scope+pane+instance identity; no direct UI imports of Tauri/COM or new polling/emitter architecture | Browser fake runs in DOM tests; native ownership checked; duplicate/stale facts ignored; MVP |
| R5 | Untrusted main/subframe/popup content has no harness IPC authority, filesystem, provider keys, launch token, app-origin storage or shell module access | Adversarial fixture fails invoke/read/event/subresource/app-origin/sidecar attempts; shell remains functional; no global CSP/TLS/sandbox weakening; G1/MVP |
| R6 | App-owned persisted profiles; same-scope cookies/login survive restart; different scope and shell storage isolated | Disposable session fixture survives restart; second scope cannot read cookie/localStorage/IndexedDB; no Brave or shell profile touched; G3/MVP |
| R7 | Origin-aware permission decisions; TLS fails safely; external protocols require user action/confirmation; dangerous/internal schemes rejected | Allow/deny/cancel/timeout/navigation-away/close tested; no stale grants, auto launch or certificate bypass; G1/G5/MVP |
| R8 | Ordinary target-blank/middle-click links open a dock Browser tab; downloads show safe destination/status/cancel; page uploads use native picker | Correct scope/profile, no duplicate tab; save/cancel/interruption and upload cancellation work; G4/G5/MVP |
| R9 | Browser keyboard, native context menu and devtools focus routing | Ctrl+L, Alt+Left/Right, Ctrl+R/F5, Escape stop, find/copy/paste/zoom; Ctrl+K/dock reserved chords hand off to shell; page text editing preserved; MVP basic, extended customization later |
| R10 | Cleanup/crash/retry has one owner; cancellation and stale events cannot revive closed panes | Close during create/navigation/download prompt, crash fixture and retry; no orphan controller/listener or infinite reload; fresh generation; MVP |
| R11 | Unsupported builds/runtime report truthful capability and retain local preview/external action | Plain web build and missing native interface render supported alternative; packaged Windows runtime diagnostic; MVP |
| R12 | Advanced browser parity independently scoped | Opener-preserving scripted popups/OAuth proven before claim; extensions, Brave extras, bookmarks/global history/password manager, media/DRM and macOS/Linux each need later gates; no universal login promise |

| Input class | Recommended native-browser policy R1/R5/R7 |
| --- | --- |
| Empty | Keep current page; address hint; no implicit search |
| Scheme without `://` | Recognize before domain/search parsing; reject javascript/data/file/tauri/agh-ui/chrome/brave/about except host-created blank page |
| mailto/tel/custom protocol | Explicit trusted-shell confirmation; deny unsupported/unsafe schemes; never send to shell command string |
| Public HTTP(S) | Parse with URL; reject credentials/control characters; HTTPS default for bare remote domain; preserve explicit HTTP warning semantics |
| Local development HTTP(S) | Allow ordinary dev pages; deny shell origin/code access and known API document/script navigation including frames/redirects/aliases; reachable API HTTP/WS traffic must gain no authority without a bearer token; preserve existing server Origin/auth rules |
| Existing candidate preview / agent tools | Keep protocol `localUrl`, native frame probe and `candidate_view` restrictive; no remote agent-automation authority added |

## 4. Key Changes

| Disjoint owner | Rules / responsibility | Proof required |
| --- | --- | --- |
| A: browser feature — existing `apps/agent-harness-app/src/features/browser/Address.ts`, `BrowserPane.tsx`; proposed State/Controller/Contracts files beside them | R1/R2/R4/R7/R9/R10; pure reducers, commands/facts, toolbar/draft/search/diagnostics; fake native port | Normalization/transition tables; native navigation snapshot assertions; no duplicated browser stack |
| B: native runtime — existing `apps/agent-harness-app/src/native/Native.ts`, `Tauri.ts`, `src-tauri/src/lib.rs`; proposed browser native modules | R4/R5/R6/R7/R8/R10/R11; registry, Windows COM thread, runtime version, native hooks, disposable profile root | G0/G1/G3/G4/G5; scoped ACL, callback cleanup, native status and crash proofs |
| B: native security/build — `src-tauri/Cargo.toml`, `Cargo.lock`, `build.rs`, `capabilities/default.json`, `tauri.conf.json` | R5/R11; explicit shell-only webview grants/custom-command caller validation; locked feature change only after G0; no remote capability grant | Compile locked feature set, adversarial content; inspect generated schema diff through build owner; shell CSP retained |
| C: dock/navigation — `apps/agent-harness-app/src/features/layout/PaneHost.tsx`, `DockviewView.tsx`, `DockviewAdapter.ts`, `Layout.ts`, `LayoutStore.ts`, `useDockKeys.ts`, `KeyRouting.ts`; `src/screens/chat/WorkspaceScreen.tsx` | R3/R6/R9/R10; measured placeholder, explicit group visibility, renderer replacement/scope disposal, browser tab creation, geometry adapter; no route ownership rewrite | G2; existing navigation/layout regression tests; route and fallback renderer compatibility |
| C: overlay integration — existing `src/layout/ShellFrame.tsx`, UI dialog/alert-dialog/sheet owners, `src/screens/chat/Overlay.ts`, command palette and Dockview drag/menu owners | R3/R7; single shell-owned native-surface occlusion lease registry; hide before overlay opens, restore after all leases end | G2 modal/palette/nested overlay/drag/menu screenshots and pointer proof; no MutationObserver polling as lifecycle owner |
| D: integration/contracts — `packages/event-bus/src/Types.ts`, existing `src/features/events/useBusInvalidation.ts`, public package entrypoints | R4; shared EventType entries only for necessary app cross-feature facts; native transport feeds owning reducer once; persistent host data uses established transaction/outbox/invalidation | Duplicate/order/reconnect snapshots; no new event emitter, cookie/key payload or per-pane host subscription |
| D: packaging/docs/tests — `apps/agent-harness-app/scripts/PrepareSidecar.ts`, `scripts/Tauri.ts`, `scripts/GenerateProtocol.ts`, `GenerateUiMirror.ts`, existing test owners; `docs/APP.md`, `docs/TESTING.md` | R11/R12; inspect source before generated changes; runtime bootstrap/minimum interfaces, honest support matrix and staged documentation | Packaged clean-profile Windows install/update proof; source-generated diffs only; no edit to protected prompt text |

- Ownership scheduling: A/B/C may proceed independently only after D freezes adapter contract and G0/G1 result; D integrates shared contracts and final evidence; each file has one writer.
- Browser profile/path resolution stays native; scope identity selects a collision-free hex-encoded native directory, never a UI path/cookie/token; no storage/ORM additions for MVP.
- Existing `PaneRef.profile` remains terminal-compatible; resolve browser profile by workspace scope in native registry; browser-specific override metadata only in later slice.

### Typed boundary and state ownership

| Implemented source of truth | Actual contract |
| --- | --- |
| `Contract.ts` / `browserTransition` | creating, live with loading/ready/error snapshot, failed, closed; stale instance/sequence rejected |
| `native/Browser.ts` / `browser/mod.rs` | one `browser_connect(adapterId, Channel)` per session, typed `browser_command`; scope/pane/instance identity; no remote transport |
| `browser/windows.rs` / `requests.rs` | UI-thread Creating/Live registry; native nav IDs, bounded favicon, one pending decision and active transfer; timers/deferrals cancel on teardown |
| `BrowserRuntime.tsx` / `BrowserSurface.tsx` | one existing workspace endpoint-metadata subscription; native / paused / explicit local-preview capability; scoped persisted Brave/Google search choice |
| `Surface.ts` / overlay hooks | acknowledged global/rectangular occlusion leases; nested/late mounts/stale cleanup; affected native surface hidden as a whole; focus after dock placement |
| `ShellCommands.ts` / existing action owners | existing typed EventBus live-only commands, generation/sequence deduplication and cancellation on owner disposal; no replay |

The following design vocabulary is retained for comparison; actual exported names and unions above govern implementation.

| Contract | Proposed shape / owner |
| --- | --- |
| Enum pattern | Named `as const` BrowserPhase, BrowserNavigationPhase, BrowserCommandKind, BrowserEventKind; discriminated unions; exhaustive reducer in browser feature |
| Lifecycle union | `absent`; `creating {instanceId}`; `attached {instanceId, presentation, navigation}`; `crashed {instanceId, lastSafeUrl, error}`; `closing {instanceId}`; `closed`; state-specific data only |
| Presentation union | `hidden {reason}` or `visible {boundsRevision, rect, scale}`; focused pane derived from dock/native focus facts; do not conflate active group with all visible panes |
| Navigation union | `empty`; `loading {navigationId, requestedUrl, previousCommit}`; `ready {commit}`; `failed {navigationId, error, previousCommit}`; engine history flags in committed snapshot |
| Request/transfer unions | Prompt: pending -> answered/denied/expired; download: choosing_destination -> downloading -> completed/interrupted/cancelled; cancel invalidates request id; MVP pane close cancels owned transfers and records cancellation; background continuation/resume deferred until G5 proves lifecycle |
| Commands | create, navigate, back, forward, reload, stop, set_bounds, set_presentation, focus, respond_permission, respond_popup, respond_download, close; internal camelCase fields, snake_case native wire args/kinds |
| Facts | created, navigation_started/committed/completed/failed/cancelled, metadata_changed, history_changed, focus_changed, permission_requested, popup_requested, download_changed, process_failed, closed |
| Correlation | Scope key + pane id + instance generation; native navigation id and monotonic instance seq; correlated request id/expiry for permission/popup/download decisions; avoid invented navigation IDs from page scripts |
| Invariants | At most one controller per scoped pane instance; one native navigation history; no show until bounds applied; hidden never focuses; closed instance accepts no facts; URL/title change never overwrites editing draft |
| Bus boundary | Local toolbar/reducer transitions direct; native facts through one typed trusted adapter subscription; necessary cross-feature notifications use existing EventBus/EventType; durable host writes publish only after commit through existing bus path |
| Reconnect | One retained ordered Channel per adapter session; ignore duplicate seq/stale generations; shell reload retires native session/controllers before replacements. Arbitrary transport reconnect/gap recovery is not advertised; failed connection requires browser retry/reload |

| Current state | Event / command result | Legal next state / stale behavior |
| --- | --- | --- |
| absent | create | creating with fresh generation |
| creating | created / create_failed | attached hidden with empty navigation / crashed |
| creating | close | closing; late created controller immediately disposed |
| attached | navigate/back/forward/reload accepted | native navigation_started -> loading; never synthesize successful commit |
| loading | newer navigation / stop | supersede previous id / cancel that id; native snapshot settles history; stale completion ignored |
| loading | commit + completion / failure | ready / failed with previous commit preserved; HTTP error page distinct from transport/TLS failure |
| attached | visible/hidden/bounds/overlay changed | attached with updated presentation; apply bounds revision before show; no navigation restart |
| attached | process_failed | crashed; pending decision deferrals cancelled; controller released |
| crashed | retry | creating fresh generation + last safe URL; no automatic retry loop |
| any live state | close / route host teardown | closing -> closed; hide first, cancel requests, detach callbacks, close controller |
| closing/closed | duplicate/late callback | ignore; release any late-created native resource |

### Hard feasibility gates - G0 and revised G1b accepted; G2-G6 native proofs recorded

- Original execution evidence: [native fixture and strict G1 counterexample](reports/2026-12-13-full-browser-native-gates.md); failure preserved; coordinator explicitly approved revised G1b and scoped product integration.
- Explicit coordinator-authorized revision: [G1b real API authority proof and residual reachability](reports/2026-12-13-full-browser-g1b-authority.md); no claim that original G1 passed; authority boundary accepted explicitly by coordinator; no zero-network claim.

| Gate | Bounded proof / representative target | Pass / failure action |
| --- | --- | --- |
| G0 runtime | Isolated throwaway fixture using locked Tauri 2.13.0, Windows child creation, thread marshalling and interface queries; read actual runtime version; audit native arguments/default security; no second live desktop | Compile and display top-level HTTPS; missing interface fails closed; document exact feature pin; failure -> evaluate bridge-free WebView2 adapter, then CEF only if justified |
| G1 privilege separation | Disposable hostile origin attempts existing/custom invoke commands, shell event subscriptions, app/agh-ui schemes, app-origin storage, redirects, subframes, fetch/forms/websocket to actual sidecar endpoint; shell retains necessary operations | Zero harness authority/token/storage/module disclosure; verify label+origin policy even after navigation to local hosts; failed isolation blocks all remote product integration |
| G1b authority revision | Owned real API/fake host with random synthetic token withheld from native main/frame/opaque/dedicated/shared contexts; observe Origin refusal, auth before real dispatch, private state/event log and trusted controls | Accepted revision: no bridge/IPC/storage/module/credential delivery or authenticated private operation; unauthenticated reachability, public routes and bounded resource pressure explicitly accepted residuals; original G1 failure retained |
| G2 dock composition | Two split browsers + hidden tabs; actual screenshot/pointer bounds, sash drag, move group, maximize/restore, sidebars, token overrides, modal/palette/menu/drag overlay, tray hide/restore; DPI 100/125/150/200% | Content never paints/captures over shell overlay/chrome; no focus theft; no duplicate/lost controller; unsupported native stacking blocks rollout |
| G3 profiles/login | Disposable local HTTPS cookie/login fixture, two scoped profiles + shell, close/restart, redirect + same-document history; later user-authorized test account on representative supported login site | Persist same-scope session; isolate scopes/shell; no Brave data reuse; record provider-specific failure rather than bypassing restrictions |
| G4 popups | Fixture target-blank/middle-click + synchronous window.open/about:blank/document-write/opener postMessage/window.close; related profile/environment native adoption; GitHub login navigation and Google account flow only with later test-account authorization | Basic links dock correctly for MVP; full scripted popup/OAuth only after opener relationship demonstrated; Tauri separate-window return is not proof; failure -> defer scripted parity with explicit support limitation |
| G5 transfers/security | Fixture attachment/blob/redirect download, destination collision/cancel/interruption, file input upload/cancel; geolocation/camera deny/allow with no device capture by default, TLS-invalid fixture, mailto cancellation, process-failure fixture | Basic download/upload and safe request handling gate MVP; progress/resume capability advertised only when verified; no universal OAuth/media promise |

- Public navigation targets for later smoke: `https://google.pt/`, `https://example.com/`, `https://github.com/`; capture final URL/title/back behavior, never assume header/site stability.
- Native popup/permission design evidence: [NewWindowRequested deferral/adoption](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2newwindowrequestedeventargs), [PermissionRequested URI/deferral](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2permissionrequestedeventargs).
- Runtime evidence: [Tauri 2.13.0 unstable child builder](https://docs.rs/tauri/2.13.0/tauri/webview/struct.WebviewBuilder.html), [WebView2 controller bounds/visibility](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller).

## 5. Implementation Steps

- [x] S0 / R4-R5,R11: accepted G0/revised G1b; preserve original G1 failure and accepted reachability/DNS/resource residuals; bridge-free Wry selected after observed Tauri bridge injection.
- [x] S1 / R1-R2,R4-R6: native Browser vertical slice; HTTPS/search normalization, native committed metadata/history/stop/error, trusted adapter and explicit preview alternative.
- [x] S2 / R3,R9-R10: scoped multiple dock/fallback controllers, actual content bounds/scale/visibility/focus, acknowledged overlay leases, route/parent hide/rebind/close lifecycle; G2/G6 recorded.
- [x] S3 / R6,R10: deterministic native app-owned v1 scope profiles without a second registry; same-scope synthetic login/storage restart and scope/shell isolation; G3 recorded. No prior native profile metadata exists to migrate; filesystem errors fail closed.
- [x] S4 / R7-R8: ordinary user-initiated HTTP new tabs; correlated permission/Save As/download/cancel/upload; TLS refusal, external-protocol refusal, stale cancellation/crash/retry/expiry; G4/G5 recorded.
- [x] S5 basic / R9,R11: native-focused shell shortcuts through existing action owners/EventBus, duplicate/remount cleanup; truthful unsupported native/local-preview paths. Native editing/context-menu defaults retained.
- [x] Integration: exact approved UI/Projects/clipboard/localization,4a90877 chat correction and b851eb9 transcript checkpoint merged only into worker branch; App.tsx locale wrapper, composer/send and production navigation preserved.
- [x] Compatibility: existing v1 layout URL/pane metadata and restrictive protocol LocalUrl/candidate_view unchanged; scoped search choice uses existing PluginState; browser profile is never Brave/user data.
- [x] Source/build ownership: supported Cargo dependencies/features only after gate evidence; generated schemas/locks through native source owners; no global CSP, remote capability or API-auth weakening; no runtime installation.
- [x] Verification: actual product G1b/G2-G6 native proofs, fake adapter/reducer/bus tests, App workspace/dock and clipboard regressions, root types/app build/Cargo/guards/docs/diff; see implementation report and verification artifact for exact results and classified pre-existing failures.
- [x] Documentation handoff: own specs/index/evidence updated; coordinator-owned APP/FILES notes supplied in `.tmp/full-browser-implementation.md`.
- [ ] Packaging / R11: full clean packaged install/update and missing-runtime bootstrap smoke; no installer/runtime/OS policy change is authorized or claimed by this implementation.
- [ ] Extended R9: release devtools UI and customized native context-menu/keyboard support; no implication from debug defaults.
- [ ] Later / R12: opener-preserving scripted popup/OAuth, representative authorized real-account login, background/resumable transfer/history, profile management/private mode/clear-data UI, bookmarks/password manager, Brave extras/extensions, DRM/media and cross-platform adapters.
- [ ] Physical platform follow-up: multi-monitor DPI transition and physical pointer/tray interaction; current proof uses actual Windows scale1.25, controlled native zoom ratios, owned parent hide/restore and native fixture input.

| Verified command family | Bounded execution / evidence |
| --- | --- |
| `bun run typecheck` |240s internal deadline, elapsed log progress; root/packages/apps |
| `bun run app:build` |120s; existing build owner, no desktop startup/StopStaleDesktop |
| `cargo check --offline --locked --manifest-path apps/agent-harness-app/src-tauri/Cargo.toml` |180s; build-only TAURI_CONFIG bundle externalBin/resources override because checkout has no packaged sidecar executable; existing product target |
| `bun test tests/app/BrowserContract.test.ts tests/app/BrowserSurface.test.ts tests/app/BrowserShellCommands.test.ts tests/app/NativeBrowserPane.test.tsx` |60s; default per-test named Bun1.4.5 output; installed Bun rejects `--reporter=verbose` |
| Existing layout/navigation/composer/LocalUrl/preview/CSP tests |407 focused cases; exact19-file command and log in verification artifact; no full suite/provider benchmark |
| Workspace/dock and filtered clipboard UI | Synthetic local-port probe preload prevents legacy preview probes to1420;16 workspace/dock pass;47 clipboard/overlay pass,3 previously classified baseline failures |
| `Run.py --mode product-dock`, `ProfileGate.ts`, `BehaviorGate.ts`, `SecurityGate.ts`, `IntegrationGate.ts`, product `ApiGate.ts` | Owned isolated raw native fixture/profile/ports; actual HWND/COM facts and captured windows; mandatory cleanup; no main desktop/provider/user data |
| `bun run test:guards`, `bun run docs:check`, `git diff --check` |70s/60s/bounded Git command; exact final results in artifact |

- Execution discipline: `python scripts/spikes/browser-native-gate/Bounded.py <owned-label> <seconds> <command...>` retains logs, reports elapsed progress every30s, stops only its process tree on deadline/120s no-growth; no concurrent full `bun test`.
- Release scope: Windows basic in-app browser, not Brave UI/Shields/extensions or universal browser/login parity; R9/R11 limits above remain explicit; original zero-request G1 did not pass.
