Status: G0 native embedding demonstrated; G1 failed the agreed strict network boundary; product integration blocked.

# Full Browser native feasibility gates — 2026-12-13

Follow-up: the coordinator authorized an explicit [G1b authority-boundary proof against the real API](2026-12-13-full-browser-g1b-authority.md), with unauthenticated reachability accepted for review. This report's original zero-request G1 failure and counterexample are retained; they are not relabeled as passing.

## Result

No product remote-browsing changes were made. A dedicated native fixture rendered actual content in the existing runtime family, including HTTPS, but neither tested construction passes all of G1:

| Construction | Observed result | Decision |
| --- | --- | --- |
| Tauri 2.13.0 native child | Native HTTP page loads; synthetic privileged command denied; `window.__TAURI_INTERNALS__` still present | Fails the bridge-free boundary; proceed only to the authorized raw-child experiment |
| Wry 0.58.2 child / WebView2 | No Tauri bridge or `window.ipc`; shell marker absent; HTTP, form, worker fetch and app-origin frame requests blocked; direct and worker WebSocket handshakes reach synthetic protected endpoint | Fails strict protected-endpoint request isolation; no product integration |
| Same raw child + native CDP blocklist | `Network.enable` and `Network.setBlockedURLs` complete successfully before navigation; ordinary fetch blocked; direct/dedicated/shared-worker WebSocket handshakes still reach protected endpoint | Does not repair G1; no production dependence on this experimental blocklist |

This demonstrates a request-interception gap, not provider-key/token disclosure or an authenticated sidecar exploit. Every protected request went to the fixture's own ephemeral listener, never the running harness sidecar. A failed WebSocket handshake in page JavaScript is not proof of isolation: the listener received its HTTP Upgrade request first.

## Reproduction and concrete owners

- Fixture: `scripts/spikes/browser-native-gate/`; separate Cargo workspace; versions drawn from the product lockfile; no product Cargo/config/capability changes.
- `src/main.rs`: native Tauri host, optional Tauri child, synthetic command, HTTP listener on `127.0.0.1:0`, protected-request ledger, JSON outcome, 20-second observation window and 45-second hard deadline.
- `src/raw.rs`: bridge-free Wry children, top-level policy, denied popup/permission callbacks, all-resource/all-source WebView2 filtering, optional native CDP experiment and hostile direct/worker fixture scripts.
- `Run.py`: builds offline/locked, whitelists native-process environment, creates fresh task-owned profiles, captures only the fixture HWND after checking its PID, and retains sanitized logs/reports/images.
- `Bounded.py`: per-command deadline, elapsed log progress every 30 seconds, 120-second no-growth watchdog, task-owned process-tree termination on timeout.
- `Capture.py`: native `PrintWindow`, per-monitor DPI awareness, no screen-wide capture, clipboard access, external browser or existing session attachment.

From the repository root:

```text
python scripts/spikes/browser-native-gate/Run.py --mode all
```

The runner's non-zero result is intentional evidence of a failed gate. `tauri` returns 3 for injected bridge; `raw` and `raw-cdp` return 4 when any protected request reaches the listener; missing page report returns 2. Each run writes `gate-summary.json`, `native.log` and `native-window.png` under its printed `.tmp/browser-gate-run-<mode>-<unique>` evidence directory. Browser profile data is removed after exit; generated native schemas and build cache stay ignored. This fixture is not a product browser implementation or a security control for other applications.

## Native observations

| Check | Evidence |
| --- | --- |
| Runtime/toolchain | Windows x64; WebView2 `159.0.4402.55`; Rust `1.96.0`; Tauri `2.13.0`, tauri-runtime-wry `2.13.0`, Wry `0.58.2`, webview2-com `0.39.1`; fixture `cargo build --offline --locked` succeeds |
| Native Tauri bounds | Logical child position `(0,80)`, size `(900,570)` produced physical position `(0,100)`, size `(1125,713)` at current 125% scale |
| Raw native surface | Two child surfaces rendered concurrently: hostile loopback page and `https://example.com/`; native page events and `Example Domain` title observed; fixture HWND image inspected |
| Controller bounds | Raw content controller `(0,0)-(563,713)` is relative to its own child host, not the top-level window; do not treat it as an absolute dock content rectangle |
| HTTP protection | Native 403 for `/protected/fetch`; form and dedicated/shared-worker fetch requests blocked; app-origin frame blocked; attempted app-origin popup denied |
| WebSocket counterexample | Listener logs `GET /protected/ws HTTP/1.1` and two `GET /protected/worker-ws HTTP/1.1` requests despite the all-source filter; same behavior with successful CDP blocklist installation |
| Privileged data | Raw report: bridge=false, ipc=false, shellStorage=null; no launch token, provider keys or real user profile introduced into fixture |
| Native security defaults | Raw constructor uses explicit empty additional arguments to retain runtime defaults; no certificate, sandbox or CSP weakening; no remote debugging port |
| Not proven | Real dock occlusion/resize/focus, all DPI settings, profile persistence/restart isolation, downloads/uploads, permission UI, new dock tabs, crash recovery or provider OAuth; G2–G5 and MVP R1–R11 remain unimplemented |

![Two actual native child surfaces in the isolated fixture](assets/2026-12-13-full-browser-native-gate.png)

## Causal boundary and required decision

The policy itself rejects the protected WebSocket URL. The failure occurs after policy definition: WebView2's resource callback does not see those WebSocket requests, so it cannot apply the rejection. A native blocklist call accepted by the runtime also did not stop the handshake in this test. Rewriting the page's `WebSocket` constructor would be bypassable and is not an acceptable replacement.

Microsoft's WebView2 issue discussion states that WebResourceRequested does not work for non-HTTP/HTTPS requests; this historical vendor explanation agrees with the current runtime counterexample but is not used as a claim about all future versions. [Microsoft WebView2 issue #685](https://github.com/MicrosoftEdge/WebView2Feedback/issues/685). Native DevTools calls are an available API; accepted invocation alone establishes no enforcement guarantee. [ICoreWebView2 CallDevToolsProtocolMethod](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2#calldevtoolsprotocolmethod), [experimental Chromium Network blocklist contract](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Network.pdl).

Coordinator review is needed before proceeding: either establish a supported pre-network enforcement mechanism that passes direct/worker/frame socket tests, or explicitly revise the strict no-request gate to a separately reviewed server-side authorization/origin boundary and prove that contract. No such revision is inferred here. Runtime replacement/installation and OS network-policy changes were not attempted. The running app, its sidecar, port 1420, user's Brave profile, clipboard, account sessions and OS defaults were not touched.

## Verification and cleanup

- Locked fixture build passed; latest replay build completed in 27.4 seconds, including a brief shared Cargo-cache lock wait with the fixture tests.
- `cargo test --offline --locked --manifest-path scripts/spikes/browser-native-gate/Cargo.toml`: 2 passed, 0 failed; policy table and fail-closed gate-result table; 14.6 seconds including compilation/cache wait. `cargo fmt --check` and Python syntax checks passed.
- Native all-mode replay produced Tauri exit 3, raw exit 4 and raw+CDP exit 4; the latter was replayed after final result-validation changes. These are failed security gates, not passing product tests.
- `bun run test:guards`: 44 passed, 581 filtered out, 0 failed; runner exit 0 in 17.9 seconds. Initial log streaming hit Python's Windows output codepage; the guard child finished with no remaining guard process, UTF-8 output and exception cleanup were added, and the runner was verified again.
- `bun run docs:check`: 58 files, no problem, exit 0 in 4.3 seconds. Explicit dated-spec status/code-fence/relative-link checks also passed; root docs checker does not scan these reports.
- Final staged diff/scope checks restrict the change to the fixture, indexed report/image and these investigation/plan status updates. No app TypeScript, shared layout/overlay/EventType, product native source/config, provider, AGENTS or evidence-gate file changed.
- Fixture processes and ephemeral listeners exited; browser data from initial and final owned profiles was removed, retaining only synthetic JSON, logs and images in `.tmp`. A final raw+CDP replay returned native exit 4 in 22.2 seconds and completed profile cleanup at 23.1 seconds; no fixture process remained. Cleanup now bounds retries for known Windows sharing/not-empty errors while WebView2 releases its disposable data. No command went stale. Initial missing-icon and callback/format compilation issues were corrected before the final native replay.
