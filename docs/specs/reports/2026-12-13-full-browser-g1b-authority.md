Status: Revised G1b authority boundary accepted by coordinator at0d7ca9e; final product construction replay is recorded in the implementation report; original zero-request G1 remains failed.

# Full Browser G1b authority and isolation proof — 2026-12-13

## Explicit gate revision

The coordinator authorized G1b after reviewing `ea412c9` and the real API owners. The [original G1 WebSocket counterexample](2026-12-13-full-browser-native-gates.md) is retained: native request interception does not provide zero loopback requests. G1b instead requires no harness IPC/bridge, privileged shell storage/module/credential delivery, authenticated harness authority or private-data access. Unauthenticated reachability and the server's intentionally public responses are accepted residuals for review, not a claim that G1 passed.

The bridge-free Wry candidate is used. Tauri content children remain excluded because they inject `__TAURI_INTERNALS__`. No product browser integration, API authentication/origin change, remote capability/CORS grant, runtime installation, OS policy change or sibling merge was performed.

## Threat model and authority owners

| Boundary | Contract and observed owner |
| --- | --- |
| Attacker | Controls HTTP(S) page, cross-origin and opaque frames, dedicated/shared workers, URLs and request bodies; may reach loopback and attempt DNS rebinding; never receives a valid token |
| Native content | Wry 0.58.2/WebView2 159.0.4402.55 child with no harness initialization scripts, IPC handler or host objects; separate app-owned UDF from the privileged Tauri shell |
| Shell storage | Shell marker positively read through native shell evaluation; content's localStorage/cookies/IndexedDB empty or unavailable; no process/Node object; synthetic native command invocation count 0 |
| Navigation/code | Main navigation plus native frame-navigation cancellation guard app/API origins; known loopback aliases normalized by port; script resource filtering blocks API bundle execution and `agh-ui` module requests; popup callback denies during this security fixture |
| Real WebSocket server | `apps/agent-harness-api/src/Server.ts`: `originAllowed` before `server.upgrade`; actual rejected requests have status 403 and no websocket open callback |
| Origin rule | `apps/agent-harness-api/src/Origin.ts`: foreign and string `null` refused; missing Origin, exact app origins, configured origins and Origin matching Host can upgrade; Origin is not authentication |
| Socket authority | `apps/agent-harness-api/src/Ws.ts` / `WsConnection.ts`: `auth.hello` plus token validation before dispatch/subscription; invalid tokens, premature methods and idle sockets close without private dispatch |
| REST authority | `apps/agent-harness-api/src/Rest.ts` / `Auth.ts`: non-public catalogue routes require bearer authentication before dispatcher invocation and body processing; neither CORS nor request rejection in page JavaScript is used as the authority proof |
| Privileged effects | Original dispatcher factory instrumented without altering its implementation; real libSQL/file host and FakePtyDriver; private session/file state and persisted event-log head checked before/after; valid trusted controls demonstrate that the observers and real functionality work |
| Not assumed | DNS pinning, a firewall, universal network interception, CORS as authorization, real-account login, resistance to a compromised privileged shell/OS or a browser-engine exploit |

```mermaid
flowchart LR
  Page[Hostile native page / frames / workers] --> Network[Unauthenticated loopback traffic possible]
  Network --> Origin[Real WS Origin gate before upgrade]
  Origin --> Token[Real auth.hello/token gate]
  Network --> Bearer[Real REST bearer gate]
  Token --> Dispatch[Original dispatcher and subscriptions]
  Bearer --> Dispatch
  Dispatch --> Private[Owned synthetic private state / fake pty]
  Trusted[Trusted synthetic client; token retained in Bun closure] --> Token
  Trusted --> Bearer
  Page --> NoIPC[No harness bridge / native command authority]
```

## Fixture and reproduction

```text
python scripts/spikes/browser-native-gate/Run.py --mode tauri
python scripts/spikes/browser-native-gate/Run.py --mode raw
python scripts/spikes/browser-native-gate/Bounded.py browser-g1b-proof 100 bun scripts/spikes/browser-native-gate/ApiGate.ts
```

The first two commands retain the original failed-gate behavior (native exits 3/4). Build the locked fixture with `Run.py` first; the G1b driver uses that executable without launching the product desktop. `ApiGate.ts` starts the real API through `tests/api/Support.ts`, with its existing fake provider/real storage adapters, a random synthetic bearer token held only in a closure, synthetic private session/file content, and FakePtyDriver. No generation/live provider call is made. A public manifest contains only owned URLs, operation shapes and synthetic IDs; secret-absence assertions run before serving it and before recording evidence.

`BrowserIsolationFixture.ts` temporarily wraps the original dispatcher factory and `Bun.serve` to record calls, statuses, origins, headers-present booleans and upgrades, then restores the factories. Actual authentication, routing, transport handlers, dispatch logic and responses remain those of the repository. Trusted requests must appear in those same observers before the hostile phase. This is not a toy API responder or a mocked authorization result; only the approved host seams use synthetic adapters/data.

The native driver loads main, cross-origin frame, sandboxed opaque frame, dedicated worker and shared worker payloads from owned ephemeral origins. It attempts real private REST operations, actual WebSockets, native `postMessage`/bridge access, API module execution through `127.0.0.1` and `localhost`, nested API frame documents, an API popup and an HTTP redirect into the API origin. The real API has no CORS allowlist additions. Reports use a separate unprivileged fixture listener and contain no token/private sentinel.

## Observed proof

Machine-readable evidence: [G1b fixture observations](assets/2026-12-13-full-browser-g1b-evidence.json). Native HWND capture: [fixture image](assets/2026-12-13-full-browser-g1b.png). Local logs and synthetic manifests remain under the printed `.tmp/browser-g1b-api-*` / `.tmp/browser-gate-run-g1b-*` directories.

| Case | Server/native observation | Authority / side effects |
| --- | --- | --- |
| Native main/frame/opaque/dedicated/shared | Five actual WS handshakes: all 403 before upgrade, including browser-supplied Origin `null` and the distinct frame origin; zero open callbacks | 0 private/all dispatcher calls; 0 subscriptions; 0 messages received by hostile sockets |
| Native REST probes | 30 GET and 15 POST requests returned 401; 15 PUT/PATCH/DELETE preflights returned 405 without CORS approval | Direct server-side method tests below cover the actual mutation verbs independently of preflight |
| Non-browser REST matrix | 20 actual requests, covering reads, create/update/delete, files, presence, terminals, event reads and metadata; foreign, absent, literal `null`, same-origin and emulated rebind Host/Origin cases | Every actual private request 401; 0 dispatch/subscription calls; no reliance on CORS |
| Origin/auth matrix | Nine cases: foreign/null/lookalike refused; missing/exact app/same-origin/emulated rebind Origin=Host accepted upgrades; invalid tokens close 4401; early methods close 4400 and idle unauthenticated sockets close 4401 | Six accepted uncredentialed upgrades gained no private authority; 0 private dispatches/subscriptions |
| Private persisted state | Private session title and one-session count, private file bytes and one-file count unchanged; one fake pty remains with no input/kill | Persisted bus head 2 before and 2 after hostile native activity; no application mutation |
| Native shell/IPC/storage | Trusted shell marker true; all five content reports have no harness bridge, IPC or Node process; content storage empty/unavailable; no valid token/private sentinel in served configuration or reports | Native privileged-command count 0, including manual engine-webmessage attempt |
| API frame boundaries | Three API frame navigations blocked and completed with success=false; zero successful API frame commits; zero API-document execution markers | Final run observed zero API document requests; network request absence is not the G1b acceptance criterion |
| API/module/redirect/popup | API module execution markers false in all contexts; `localhost` and IP script requests blocked; `agh-ui` imports blocked; main redirect into API refused; popup denied | No API code or shell module execution demonstrated in content |
| Trusted after hostile phase | Original private session/file still readable using private synthetic bearer; authenticated WS works; one real sessions-watch subscription; presence update and fake pty input succeed | 8 authenticated private dispatches and 1 subscription observed; fake pty receives only the explicitly trusted input |

### Frame-owner correction found during proof

The first G1b prototype allowed an intentionally public API bundle HTML request to reach an iframe. This was not an authenticated/private-data bypass, but resource filtering plus the top-level navigation callback did not prove the intended frame boundary. The fixture now uses native `FrameNavigationStarting` to cancel those navigations and `FrameNavigationCompleted` with navigation IDs to prove cancellation, plus explicit document/module execution markers and nested-frame cases. The final replay records blocked=3, cancelled=3, api_commits=0. A speculative/cancelled request for already-public HTML would be recorded as residual reachability, not silently counted as authority or as a passing zero-request G1.

The hook is a supported native API, not injected JavaScript enforcement. [Microsoft ICoreWebView2 frame navigation hooks](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2#add_framenavigationstarting). Installed Rust bindings and the real native replay verify the hook used here; this does not prove every later popup/download/dock lifecycle.

## Accepted residuals and limits for review

- **Reachability remains.** Content may attempt unauthenticated loopback HTTP/WebSocket requests. The original dummy-listener counterexample remains valid. Do not market the browser as a network sandbox.
- **Origin is defense in depth.** Missing Origin is allowed for native/CLI clients; matching Host/Origin and default app origins can upgrade. DNS rebinding was emulated by actual request Host/Origin equality on the owned API, not by changing DNS or attaching to a real browser. The URL guard recognizes known loopback aliases but does not claim to resolve arbitrary rebinding domains. Token authentication must remain mandatory in every such case.
- **Public routes stay public.** `/healthz` exposes liveness/version/build ID; versioned `/app-bundle/` metadata/static assets are intentionally tokenless. The fixture verified successful public responses containing no valid token/private sentinel. These assets must remain public code, never credential bootstrap or private state. Inbound hooks use separate signature authentication, not bearer auth; they were source-inspected and are not represented as a proven private-data bypass or as bearer-protected routes in this test.
- **Resource cost remains.** Foreign browser origins are refused before websocket allocation. Accepted unauthenticated sockets can still consume resources; production defaults are 64 connections, 5-second auth deadline and 1 MiB frames, with bounded subscriptions/buffers. The fixture used 4 connections, a 0.5-second auth deadline and 4 KiB frames and observed idle expiry. REST accepts network requests before refusal and has body/runtime limits; rate/flood/DoS resistance was not load-tested. Public liveness/fingerprinting and local resource pressure are accepted residuals for explicit review.
- **Credential handling is the invariant.** Do not propagate launch/provider tokens, app cookies/storage or native IPC into content; do not broaden API Origin/CORS rules to make pages work. A future adapter must preserve the tested construction and repeat G1b after any auth, profile, protocol or runtime change.
- **Still unbuilt.** Product adapter/toolbar/native registry, real dock geometry/occlusion/focus and G2–G5, persistent user login profiles, transfers/permissions, full popup/OAuth, Brave features and cross-platform behavior are not delivered by this proof.

## Verification / ownership

- Locked offline native build passed; Rust policy tests 3 passed; focused real-API test 1 passed / 15 assertions; root TypeScript check passed (12.6s); guards 44 passed / 0 failed (16.9s); docs check 58 files / no problem. Cargo formatting, Python syntax, spec links and diff checks passed. Bun 1.4.5 uses default per-test named output through Bounded.py; unsupported --reporter=verbose is not used. Final native/real-API replay exited 0 in 26.7s. Initial guard failure from a hard-coded relative app path was fixed by importing the existing public API entry, then API/native/type/guard checks were repeated successfully. No step went stale; owned native process, listeners and browser profile data were cleaned up, with synthetic evidence retained.
- No production API/native/UI owner changed; tests/spike/specs only. No grants of remote API origin, product capability, runtime install, OS policy change, user profile/clipboard/account access, main sidecar/1420 access or sibling merge.
- Approved later combined UI input is `678bd41c7be6edd063f12a2b2d1e0e7596253137`; it has not been merged. Coordinator approval of G1b is still required before transferring layout ownership or beginning product browser integration.
