Status: Windows bridge-free Wry/WebView2 Browser implementation and native proofs recorded; see implementation report for actual supported scope, original G1 failure, accepted G1b and remaining limits.

# Full in-app Browser investigation — 2026-12-13

Follow-up: [native G0/G1 execution report](reports/2026-12-13-full-browser-native-gates.md). The initial investigation below records what was known before execution; its unexecuted-probe entries are historical, not the current gate status. Product integration remained blocked until the coordinator explicitly accepted revised G1b; the implementation report records the later authorized construction and proof.

Subsequent authorized proof: [G1b real API authority boundary](reports/2026-12-13-full-browser-g1b-authority.md). The coordinator explicitly revised zero network requests to no authenticated harness authority/private-data or bridge/storage/module/credential exposure, with residual unauthenticated reachability and public routes recorded for review. Original G1 remains failed; Tauri content bridge remains disallowed; bridge-free candidate only; later explicit coordinator approval authorized the implementation documented in [native implementation evidence](reports/2026-12-13-full-browser-native-implementation.md).

## Decision

Recommend a Windows-first native WebView2 content adapter inside the existing Tauri window, with the React dock retaining address controls and layout ownership. First prove Tauri child-webview isolation, dock geometry and native hooks in an isolated spike. Use Tauri children only if the security gate passes; use a bridge-free Wry/WebView2 child within the same adapter if Tauri's injected bridge cannot meet the boundary. Neither variant is implemented or proven here. The [implementation plan](2026-12-13-full-browser-plan.md) defines stop/go gates before product integration.

Brave is installed, but its executable is not a supported replacement for the WebView2 runtime. No supported desktop Brave embedding SDK was found in the official browser/core repositories and build documentation searched on this date. This is a bounded research finding, not proof that no private SDK exists. Brave's published build integrates patches into Chromium; it is not a drop-in Tauri rendering library. Rebuilding that stack would become a browser fork with its own packaging and security maintenance. [Brave browser](https://github.com/brave/brave-browser), [Brave core build architecture](https://github.com/brave/brave-core#development).

Opening a URL in an external Brave window is a useful explicitly labeled alternative, but does not satisfy the requested in-app browser. An external process, `--app` window, CDP session, or reparented executable window does not supply a supported embedded-browser lifecycle. Do not attach to an existing signed-in browser or automatically use its profile.

## Evidence boundary

| Class | Evidence / limit |
| --- | --- |
| Observed repository | Dedicated branch/worktree `full-browser-investigation`; starting HEAD and main both `8c945b9b56a2a138699aaaab9509f1f21d227281`; clean before documentation edits |
| Observed screenshot | Supplied attachment inspected: `google.pt`, disabled history, reload, external-open button and exact local-only rejection; screenshot does not prove a network attempt |
| Observed local metadata | Bun 1.4.5; Rust compiler 1.96.0; cached crate sources inspected without compiling; Brave executable exists at `C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe`, Windows file/product version `159.1.101.63` |
| Versioned online evidence | Official Tauri 2.13.0 docs match lockfile; `/latest` reported 2.13.1 on 2026-12-13, not the installed lock; Wry 0.58.2 docs; Microsoft Win32 reference resolved to WebView2 SDK documentation `1.0.4370.26` |
| Not observed | Running app's loaded runtime version, compiled feature graph, remote site compatibility, actual native child bounds, popup adoption, downloads, login, permission UI or crash recovery |
| Scope respected | No product/dependency/native feature edits, installs, live provider calls, desktop/sidecar launch, port 1420 access, real browser launch, profile access or OS default changes |

## Exact current owners

Paths below are relative to the repository; line references describe the base revision.

| Owner | Observed behavior |
| --- | --- |
| `apps/agent-harness-app/src/features/browser/Address.ts:24` | `normalizeAddress` calls shared `localUrl`; bare domains receive `http://`, bare ports map to localhost; no search handling; HTTPS is rejected even on localhost |
| `packages/protocol/src/LocalUrl.ts:26` | First restriction owner: only `http:`, exact localhost/127.0.0.1 or explicitly supplied extra hosts, no URL credentials; shared with agent `candidate_view` and therefore must stay restrictive |
| `apps/agent-harness-app/src/features/browser/Address.ts:48` | User-facing local-only error originates in `reasonText`; external HTTP(S) address can still be offered to opener |
| `apps/agent-harness-app/src/features/browser/BrowserPane.tsx:56` | `go` rejects before assigning iframe URL; per-pane typed-address history, 50-entry cap; reload replaces iframe via key; four-second no-load timer plus framing-header check; local-port quick links exclude sidecar port |
| `apps/agent-harness-app/src/features/browser/BrowserPane.tsx:204` | Sandboxed iframe: scripts/forms/same-origin/popups permitted, no-referrer; no native browser controller; page links/redirects/history/title/favicon not observed by toolbar |
| `apps/agent-harness-app/src-tauri/tauri.conf.json:31` | Second restriction owner: release and dev `frame-src` permit only loopback HTTP; separate script/connect directives protect shell and plugin module origins |
| `apps/agent-harness-app/src/features/browser/Framing.ts:1`; `src/native/Native.ts:23` | Pure framing rule; optional native header probe, null on failure/plain web build |
| `apps/agent-harness-app/src-tauri/src/lib.rs:203` | `loopback_target` independently restricts native probe; `frame_headers` at 234 uses std TCP GET, two-second I/O timeouts, 64 KiB header cap; not a remote browser or general network proxy |
| `apps/agent-harness-app/src/native/Tauri.ts:61,151` | Privileged launch overrides and sidecar setup, endpoint token held in client reference; `frame_headers` invokes Rust; external opener delegates to OS default through `openUrl`, not specifically Brave |
| `apps/agent-harness-app/src/features/layout/PaneHost.tsx:213,265,282` | Plugin `actions.setUrl` validates same local rule; browser renders from `PaneRef.url`, updates layout on toolbar navigation; tab label derived from URL host, not document title |
| `apps/agent-harness-app/src/features/layout/DockviewAdapter.ts:26` | Always-mounted panels, floating groups disabled, popout unused; hidden DOM preservation currently retains iframe state |
| `apps/agent-harness-app/src/features/layout/DockviewView.tsx:87`; `src/layout/MainSurface.tsx:6` | Panel content owns an inset, overflow-hidden surface; Dockview owns panel allocation and layout callbacks; no inspected app-level native content bounds/overlay allocator exists |
| `apps/agent-harness-app/src/screens/chat/WorkspaceScreen.tsx:7` | Validated route scope owns `PaneHost` identity; cross-scope route change replaces host; same-scope session navigation preserves panes |
| `apps/agent-harness-app/src/features/layout/Layout.ts:11,127,364` | `PaneRef` already has optional `url` and `profile` strings; parser preserves known text fields; `setPaneUrl` stores text rather than validating a native navigation |
| `apps/agent-harness-app/src/features/layout/Constants.ts:47,54`; `LayoutStore.ts:40` | Layout version 1; global/project scope keys; delayed writes through PluginState with active focus cleared on save |
| `apps/agent-harness-app/src/lib/PluginState.ts:1` | Shell localStorage plus IndexedDB durable copy; layout persistence is not browser cookies/history/profile persistence |
| `apps/agent-harness-app/src/features/navigation/Commands.ts:14` | Existing typed app-local MemoryBus command pattern, request deduplication and owner cleanup |
| `apps/agent-harness-app/src/features/events/useBusInvalidation.ts:12` | Single host-bus query invalidation path; resumes seq, handles gap/reconnection; no need for per-browser server polling |
| `apps/agent-harness-app/src-tauri/src/lib.rs:262,310` | Registers shell/dialog/notification/opener/updater, custom `agh-ui` protocol and custom invoke commands; closing shell hides to tray instead of exiting |

### Why relaxing validation cannot complete the request

Allowing remote addresses in `Address.ts` alone still hits the shell CSP. Widening both still leaves site-owned framing restrictions: `frame-ancestors` and `X-Frame-Options` can reject embedding. A native content webview navigates a top-level document and does not require the site to permit framing. Do not strip response protections or proxy pages to defeat them. [CSP frame ancestors](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors), [X-Frame-Options](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Frame-Options).

For cross-origin iframe content, shell JavaScript cannot read arbitrary document DOM, title, URL or native navigation stack; `allow-same-origin` does not grant cross-origin access. The current manually maintained history therefore cannot become real browsing history merely by accepting HTTPS. Framing headers read by a separate request also do not establish the final authenticated/redirected frame state. [Same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy).

The screenshot is explained by application validation; no claim is made that google.pt was tested or its current headers inspected. The browser has intentionally been a local development preview, consistent with `docs/APP.md` and `docs/specs/DOCK_WORKSPACE_PLAN.md:120`.

## Installed native stack and build ownership

| Inspected owner | Locked / configured fact |
| --- | --- |
| `apps/agent-harness-app/src-tauri/Cargo.toml:19` | Tauri `version = "2"`, feature `tray-icon`; default features retained; `unstable` absent; Rust minimum 1.94 |
| `apps/agent-harness-app/src-tauri/Cargo.lock` | tauri / tauri-runtime / tauri-runtime-wry 2.13.0; tauri-build 2.8.0; Wry 0.58.2; Tao 0.38.0; webview2-com and -sys 0.39.1; windows 0.62.2 |
| Same lockfile | dialog 2.9.0, notification 2.8.1, opener 2.7.3, shell 2.6.0, updater 2.14.1; fs 2.8.0 transitive, not a registered filesystem frontend plugin |
| `apps/agent-harness-app/package.json` | JS API/CLI 2.13.0; React 19.3.1; dockview-react 8.11.1; no CEF/Brave dependency |
| `apps/agent-harness-app/src-tauri/capabilities/default.json:5` | Capability scoped to window `main`, broad core defaults and selected plugin commands; no remote URL permissions configured; adding children requires re-auditing window-wide capability inheritance |
| `apps/agent-harness-app/src-tauri/build.rs` | `tauri_build::build()` owns generated native schemas/context; do not hand-edit `gen/schemas` |
| `apps/agent-harness-app/scripts/Tauri.ts` | CLI launch wrapper adds Cargo bin to PATH; does not synchronize browser code |
| `apps/agent-harness-app/scripts/PrepareSidecar.ts`; `scripts/BuildSidecar.ts` | Generated binaries/resources copied from source configuration and sidecar entry; do not edit bundled resource copies |
| Root `package.json` desktop scripts | Preparation includes `scripts/StopStaleDesktop.ts`; unsuitable for this investigation and must not run against user's current desktop |
| `scripts/GenerateProtocol.ts`; `scripts/GenerateUiMirror.ts` | Own checked-in wire schema and UI mirror respectively; change source contracts and regenerate only if a later slice changes their inputs |

Cached `tauri-2.13.0/src/webview/mod.rs` confirms methods and platform notes; `src/window/mod.rs:1235` gates `add_child` on desktop + `unstable`. This inspection does not substitute for compiling the feature combination. No Cargo resolution or lockfile regeneration was performed.

## Runtime comparison

| Option | In-app fit | Brave reuse | Cost / decision |
| --- | --- | --- | --- |
| Installed `brave.exe` embedded/reparented | No supported embedding contract found; HWND parenting is not a browser SDK | Full Brave only as its own application | Reject as product foundation: focus, menus, processes, DPI, lifecycle and updates lack an established integration contract |
| External Brave window | Separate OS window; no dock content | Its UI, extensions and security features remain in Brave; app-owned explicit profile possible only in separately designed launch path | Clearly marked escape hatch; current opener uses default browser; never silently change OS defaults or attach CDP |
| Tauri native child / Windows WebView2 | Top-level remote document inside existing window; promising least runtime disruption | Chromium-derived rendering, no Brave Shields/Rewards/Wallet/Sync/profile or Chrome/Brave UI | Recommended first spike; unstable child API, security and dock compositor gates |
| Bridge-free Wry/WebView2 child in same Tauri window | Native controller without shell initialization scripts; explicit HWND/event-loop integration | Same engine limitations | Conditional adapter fallback when Tauri bridge/protocol boundary cannot pass; more native lifetime ownership, still a spike |
| CEF | Purpose-built Chromium embedding with explicit browser integration | No automatic Brave features or user profile compatibility | Reconsider only after a recorded WebView2 gate failure or a requirement for shipping Chromium independently; new binaries/subprocesses, FFI/event loop, sandbox, licensing and rapid security updates |
| Electron/runtime replacement | Chromium browser surfaces with a different app runtime | No automatic Brave features | Deferred architectural alternative; replacing working Tauri/sidecar packaging unjustified before native spike |

WebView2 loads its supported runtime distribution, not an arbitrary Chromium browser executable. `BrowserExecutableFolder` points at a WebView2 runtime containing `msedgewebview2.exe` and related binaries; installed Brave cannot be selected as its engine. [Microsoft runtime policy](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-webview-policies#browserexecutablefolder).

CEF explicitly targets embedding Chromium into third-party applications. It is an alternative native integration project, not a Brave SDK. [CEF project](https://github.com/chromiumembedded/cef). Brave's published content browser client includes browser-specific Shields, profile, wallet and other integration; Chromium ancestry alone supplies none of that behavior. [Brave content browser client](https://github.com/brave/brave-core/blob/master/browser/brave_content_browser_client.cc).

| Platform | Native runtime / constraint | Rollout |
| --- | --- | --- |
| Windows | Wry uses WebView2; Chromium-derived engine; Tauri desktop child API requires `unstable` | First supported target after gates |
| macOS | Wry uses WKWebView, not Chromium; bounds/focus/popup/profile behavior needs separate native adapter proof | Deferred |
| Linux | Wry uses WebKitGTK, not Chromium; Windows COM hooks unavailable; profile_identifier unsupported | Deferred |
| Android / iOS | Tauri `Window::add_child` desktop gate; desktop dock browser design does not establish mobile embedding | Deferred with tablet/mobile UI |

Platform evidence checked 2026-12-13: [Wry 0.58.2 platform support](https://docs.rs/wry/0.58.2/wry/#platform-support), [Tauri 2.13.0 child API](https://docs.rs/tauri/2.13.0/tauri/window/struct.Window.html#method.add_child).

## Supported hooks versus unresolved integration

All online sources in this section were checked 2026-12-13. API existence is verified; runtime behavior in this app is unverified.

| Surface | Evidence and integration limit |
| --- | --- |
| Child creation | Tauri 2.13.0 `WebviewBuilder` + desktop `Window::add_child`, feature `unstable`; Windows docs warn of synchronous creation deadlocks: create asynchronously, marshal native work to proper thread. [Builder](https://docs.rs/tauri/2.13.0/tauri/webview/struct.WebviewBuilder.html) |
| Navigation/title/load | Builder hooks `on_navigation`, `on_document_title_changed`, `on_page_load`; request acceptance is not final commit, and page-load completion is not enough to classify HTTP/TLS errors. Same source; native completion event supplies status |
| Bounds/visibility/focus | `Webview::set_bounds`, show/hide, set_focus, reload, close and `with_webview`; latter accesses Windows controller/environment in cached source at 186/195. Back/forward/stop/history/error/favicon require platform adapter, not `eval("history.back()")`. [Tauri Webview](https://docs.rs/tauri/2.13.0/tauri/webview/struct.Webview.html#method.with_webview) |
| Actual browser history | WebView2 `GoBack`, `GoForward`, `Stop`, `Reload`, CanGoBack/Forward, HistoryChanged, SourceChanged, NavigationStarting/Completed and ProcessFailed support a native-authoritative snapshot. [ICoreWebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2) |
| Favicon | Native `FaviconChanged`, `FaviconUri`, `GetFavicon` API; sanitize/cap bytes and send image data to trusted toolbar, keeping shell `img-src` narrow. [ICoreWebView2_15](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_15) |
| Popups | Cached Tauri `NewWindowResponse::Create` carries `WebviewWindow`, not a dock child. Deny + manually navigate a new tab loses opener relationships. WebView2 NewWindowRequested supports NewWindow assignment and deferral; related views/environment compatibility and hook interaction require spike proof. [NewWindowRequested args](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2newwindowrequestedeventargs) |
| Downloads | Tauri start/finish hook exists; native DownloadStarting/DownloadOperation needed for progress/cancel/pause where exposed, destination UI and accurate interruption state. No completed download or safe destination flow proven. [ICoreWebView2_4](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_4) |
| Upload | Use page's native file input/system dialog, not harness attachment picker/filesystem bridge; dialog/focus/cancellation need a live proof |
| Permission prompts | Tauri callback receives webview + kind and synchronously returns response; no async prompt contract or requesting-frame origin in signature. WebView2 PermissionRequested args expose URI, state and deferral; required for origin-aware delayed decisions. [Permission args](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2permissionrequestedeventargs) |
| Credentials/login | Own cookies/storage and ordinary site login are feasible candidates, not universal promises; BasicAuthenticationRequested is a separate native hook. [ICoreWebView2_10](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_10) |
| OAuth | Providers may reject embedded user agents; Google documents `disallowed_useragent`. Offer user-directed external authentication where the provider supports it; cannot transfer external Brave cookies into this profile or promise all third-party login flows. [Google native-app OAuth guidance](https://developers.google.com/identity/protocols/oauth2/native-app#disallowed_useragent) |
| TLS | ServerCertificateErrorDetected exists; surface failure and retry, keep engine validation, no blanket certificate bypass. [ICoreWebView2_14](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_14) |
| External protocols | LaunchingExternalUriScheme permits cancellation/deferral; explicit user approval with scheme/origin, reject dangerous/internal schemes. [ICoreWebView2_18](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_18) |
| Menus/keys/devtools | ContextMenuRequested is native; host must route browser/dock chords across native focus and release handlers. Debug tools are optional trusted-shell actions. [ICoreWebView2_11](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_11) |
| Profiles | Tauri 2.13.0 adds Windows `profile_identifier`, runtime 101+ (older ignores it); `data_directory` chooses UDF. Require runtime detection and fail closed for isolation, never rely on an ignored identifier. Linux/Android profile_identifier unsupported; macOS 14+ uses named data store. [Builder profile API](https://docs.rs/tauri/2.13.0/tauri/webview/struct.WebviewBuilder.html#method.profile_identifier), [Microsoft profiles](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/multi-profile-support) |

## Security and native-surface gates

Tauri capability defaults are not an adequate proof for untrusted children: capabilities combine, window matches can include children, and app custom commands require an explicit permission/authentication design. Restrict shell grants to the exact shell webview, no remote grants, and authorize caller label plus origin for every privileged custom command, including existing updater/quit/launch metadata commands. [Tauri capabilities](https://v2.tauri.app/security/capabilities/), [Tauri permissions](https://v2.tauri.app/security/permissions/).

Tauri's own initialization bridge is rerun on navigation (cached `webview/mod.rs:2032`; [Tauri navigation documentation](https://docs.rs/tauri/2.13.0/tauri/webview/struct.Webview.html#method.navigate)). Do not claim that a child automatically has no IPC. G1 must demonstrate that content cannot invoke harness commands, receive shell events or access app-origin storage/assets after direct/redirect/popup navigation. If the requirement is absence of any bridge object rather than denied harness authority, select bridge-free content construction from the start. Wry exposes child construction and opt-in IPC handlers, but integration into this existing Tauri window is not yet demonstrated. [Wry 0.58.2 builder](https://docs.rs/wry/0.58.2/wry/struct.WebViewBuilder.html).

Remote content must have no harness initialization scripts, endpoint token, filesystem or provider-key objects, app-origin cookies/storage or `agh-ui` asset access. Block app schemes/hosts and the actual sidecar endpoint in main frames, redirects, subframes, popups and content resource requests. Do not consider CORS an authorization boundary; content may attempt network requests to local services. Native request filtering and sidecar authentication remain required, and full filtering behavior is part of G1. Local development pages remain usable except privileged shell/sidecar origins. [WebView2 security guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security).

Cached Tauri builder documentation at `webview/mod.rs:1132` notes Wry defaults include `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`. Rendering with WebView2 therefore does not imply Brave or even full Edge security/UI behavior. Audit content-controller defaults during G0; never disable certificates, sandbox or shell CSP globally. This investigation changes none of those settings.

Native child surfaces are not DOM descendants for CSS z-order/clipping. Measure the actual browser content placeholder below toolbar and notices, inside MainSurface's inset; convert CSS/window client coordinates with current scale exactly once. The trusted shell must hide affected content during dialogs, palette, context menus and dock drag overlays, restore after final overlay closes, and update geometry before show. Hidden tabs and maximized-away groups must not steal focus or intercept input. Multiple visible split panes remain independently visible. Controller bounds/visibility/focus are available, but this arrangement needs actual Windows screenshots and pointer/keyboard tests. [WebView2 controller](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller).

## Persistence, packaging and limits

Recommend one app-owned persistent browser profile per route workspace scope by default; panes in a scope share logins, separate scopes isolate them. Resolve a stable opaque profile UUID in a browser-owned registry under app data, with a browser UDF separate from the shell UDF. Do not interpret existing terminal `PaneRef.profile` as a browser profile; introduce browser-specific metadata only if needed. Store only last committed safe URL and optional safe title in layout; never cookie/password contents, download bytes or query secrets in bus events/logs. Full history/bookmarks/password management remain later scope.

Existing version-1 layouts should keep URL fields; revalidate saved input at adapter entry, preserve local preview compatibility and offer invalid-address recovery without deleting the layout. Optional new metadata can be backward compatible; if layout structure must change, introduce explicit version migration with source preservation until confirmed durable write. Profiles require explicit clear/delete UX later; close all associated controllers before deleting a UDF, and never delete shell or Brave folders. [WebView2 UDF ownership/lifetime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder).

Use Evergreen WebView2 initially, feature-detect the required interfaces and report runtime version/support in diagnostics. Microsoft recommends Evergreen for most apps; Fixed Version requires shipping and updating its runtime with the app. No installed WebView2 version was measured here. [Runtime distribution models](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version). Later implementation must verify Tauri Windows installer bootstrap/offline policy, package architecture and signed-update compatibility; no runtime installation is authorized by this report. [Tauri Windows installer](https://v2.tauri.app/distribute/windows-installer/).

MVP means useful remote browsing, native navigation, persistent isolated sessions, safe basic tabs/download/upload/permissions and dock lifecycle after gates pass. Extensions, Brave-specific features, ad blocking, password manager, developer automation, service-worker tooling, media/DRM compatibility and cross-platform parity are separate decisions. Tauri exposes extension-related builder options, but no extension compatibility, store installation or Brave feature reuse has been demonstrated. A web-only build keeps the labeled local iframe preview plus external-open alternative; do not show unsupported remote browsing as working. macOS/Linux need separate native adapter evidence; tablet/mobile remain deferred.

## Proof ledger

| Check | Result / scope |
| --- | --- |
| Repository, screenshot, lock/config/native source and official docs inspection | Completed; facts and uncertainties distinguished above |
| Native compile, embedding, site/login/download or geometry probe | Not run; G0–G5 in plan are hard implementation gates, not evidence already obtained |
| Existing tests inspected | `tests/app/BrowserAddress.test.ts`, `BrowserFraming.test.ts`, `Csp.test.ts`, `SplitUi.tsx:650–750`, `Layout.test.ts`, `SyncDock.test.ts`; `tests/protocol/LocalUrl.test.ts`; `tests/e2e/Browser.webview2.ts` and `Dock.webview2.ts` |
| Existing coverage limit | Local iframe acceptance/rejection/framing and layout behavior; does not prove remote native browsing, native overlay geometry or site compatibility |
| Documentation validation | See final check record below; no full suite needed for documentation-only changes |
| Staleness/resources | No stale step, server/container/browser/profile resource started; documentation checks bounded separately |

### Final check record

- `bun run docs:check`: passed, 58 scanned files, no problem, 3.5 seconds; task log in OS temp `agent-harness-full-browser-docs-check.log`; 90-second deadline, 120-second no-growth watchdog, no stale step.
- Explicit checks on both new specs: Status first line, balanced code fences, valid relative links, plan sections 1–5 and R1–R12 requirement rows passed. Necessary because `scripts/CheckDocs.ts` scans top-level documentation rather than these dated specs.
- `git diff --check`: passed; final staged inspection restricted to these two specs and their index. No full-suite or native test run; product behavior unchanged.
