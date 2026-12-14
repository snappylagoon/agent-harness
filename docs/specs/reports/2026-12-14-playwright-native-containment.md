Status: Diagnostic evidence on 2026-12-14; native browser execution and production admission remain unavailable; upstream compatibility investigation continues.

# Native Windows containment follow-up

This feature-branch follow-up to `5564dabcac36bbd7de6057474ef036083d02bdbc` tests two new native containment paths. It is not complete runner delivery. The user requires native Windows with no mandatory Docker installation. No browser sandbox was disabled, browser profile reused, privileged CDP exposed, production service restarted, global tool installed, firewall changed or unrelated daemon started. All executed sources were fixed synthetic fixtures, with filtered environments and task-local files.

## Measured results

| Boundary / experiment | Observation | Interpretation |
| --- | --- | --- |
| Strict read/write restricting SID, separate from an AppContainer package SID | `CreateRestrictedToken` succeeds with a dedicated NT trustee SID; private task desktop creation succeeds without changing the existing station ACL | Token construction alone is not execution proof |
| Strict primary token, private desktop and all JobObject UI limits | Pinned Node exits `0xC0000022` before JavaScript | Cold executable initialization is unavailable under this policy |
| Strict primary token, verified Win32k disable and all JobObject UI limits | Same `0xC0000022` | Changing desktop setup does not rescue cold startup |
| Fixed trusted `--version` initial-thread bootstrap control | `0xC00000A5`, including aligned low integrity | No working warmup seam; never used for script/page execution |
| Fixed synchronous trusted thread access test | Granted Node image opens; sibling synthetic canary and `kernel32.dll` opens return 5; Winsock provider creation returns 10106 | Missing system loader/provider access is observable; provider failure is explicitly **not** network enforcement proof |
| MXC BaseContainer, blanket Win32k disable | Pinned Node exits `0xC0000142` | This mitigation blocks executable initialization |
| MXC BaseContainer, isolated container UI namespace and explicit clipboard/input/system-control denies | Node `v24.24.0` cold launch and Playwright `1.66.0` import succeed | New positive native runtime control, independent of the legacy AppContainer pipe workaround |
| MXC default-deny network and task-only filesystem grants | Sibling canary read/write return EPERM; direct TCP connection to reachable task-owned loopback listener returns ETIMEDOUT; listener receives only host control | Positive narrow OS denial controls; not the full hostile browser proof suite |
| MXC owned cancellation | Retained root and descendant process handles both signal; unrelated synthetic Node remains alive; no SDK warnings | Real native tree termination, not a result-only cancellation flag |
| MXC 2-second deadline | Same identity checks, `timedOut: true`, root and child both terminated | Native owner remains outside worker event loop |
| MXC headless Chromium, `chromiumSandbox: true` | Missing redirected sandbox TEMP fixed by creating its own directory; launch then exits `0x80000003` before context | No browser/context/assertion/capture acceptance |
| MXC full Chromium, sandbox enabled | Crashpad `TransactNamedPipe` broken pipe `0x6D`; self-terminates `0xFFFF7001` | Different native startup failure, no full-browser rescue |
| Chromium-matching alternate station control | Both access masks succeed on host, both return Win32 5 inside BaseContainer | Reproduced incompatible native operation, with copied current station DACL; no existing station ACL mutation |
| Fixed-native-only `desktopSystemControl: true` omission control | Both masks still return 5 | Merely omitting that UI deny does not grant required native capability; this variant never launches browser or input source |

The legacy AppContainer Node, cancellation and deadline controls were rerun after the strict-token changes. All passed, active job processes reached zero, task identities/ACLs were removed, and the unrelated synthetic process survived. The prior global-pipe failure and Crashpad result were not treated as a supported transport contract.

## Exact new native candidate

Host observed: Windows 11 Home 26H2 x64, build `26300.10251`. The [Microsoft support matrix](https://github.com/microsoft/mxc/blob/3652daebf0194fde78fd308444bd769ca1fe83e3/docs/backends/process-container/os-version-support.md) was inspected; runtime request probing, not OS version alone, decides whether the requested backend is available.

Public API tested: `probe(request)` and `spawn(request, {telemetry:{enabled:false}})` from `@microsoft/mxc-sdk/v1`. The request explicitly selects `processcontainer`; rejects any non-`base-container` tier, warning, error or DACL augmentation; supplies no inherited default environment; uses readonly runtime and writable scratch grants; egress/ingress default deny including host loopback deny; and sets UI namespace `container`, `desktopSystemControl:false`, `systemSettings:none`, `ime:false`, clipboard none and input injection false. No VM, isolation-session, PTY, audit, permissive-learning or denial-capture backend is invoked. Probe-reported availability of other backends is not permission or compatibility evidence.

`MxcProcess.wait()`, `kill()` and `dispose()` are the tested lifecycle. Root/child IDs are correlated to the native root, then retained handles attest exact pinned image and creation FILETIME before cancellation. Exit is checked through those retained handles, not later PID lookup. A future adapter must preserve native ownership from creation and fail closed on cleanup debt; these disposable controls do not yet implement that production adapter.

Explicit synthetic packages, installed without lifecycle scripts:

| Package | Exact version | Downloaded archive SHA-256 |
| --- | --- | --- |
| `@microsoft/mxc-sdk` | `1.2.0` | `558cf66934a8f0c7f20f5dfd22821ce0f1f65dba0de169cba88defb77135e40d` |
| `koffi` | `3.2.1` | `9da0daf695cfdabcdcb36f3e4d1e26456522d6c4efb53f114f83474cd5d35373` |
| `@koromix/koffi-win32-x64` | `3.2.1` | `53254aaefc38c53013793d915f557883412d297112898cac29f0cf81089cdd27` |
| `semver` | `7.7.4` | `09267ad08cfe300e6790c9b8dc3db079103b4700cc465a67779b15662fe9418c` |

Their npm SHA-512 integrities are pinned in the explicit bootstrap. `mxc_ffi.dll` SHA-256 is `35f0f151b90c53b5a64bf250c7449b6691bcb3c77ccf879fba828f2a9aae65c8`; Windows Authenticode status was Valid with Microsoft Corporation signer. The packaged executor also had a valid Microsoft signature. SDK is MIT, ships prebuilt native code and requires Node 24+. `node-pty` is a declared dependency but its lazy PTY branch was neither installed nor invoked; optional NVX runtime is absent. This isolated proof is deliberately not a complete production package installation or deployment attestation. No workspace dependency or root lockfile was changed; no production dependency request is justified until compatibility is established.

Existing pinned Node/Playwright/browser distribution remains unchanged: Node `24.24.0`, Playwright `1.66.0`, Chromium revision `1259`, browser `160.0.8195.19`. Explicit bootstrap reverified Node/archive digests and manifest versions. No downloads occur through production run admission.

## Source evidence and external prerequisite

Matching [Chromium initialization](https://github.com/chromium/chromium/blob/160.0.8195.19/sandbox/policy/sandbox.cc#L45) requests an alternate window station/desktop before sandboxed children and CHECKs failure. [Window-station implementation](https://github.com/chromium/chromium/blob/160.0.8195.19/sandbox/win/src/window.cc#L16) first requests `0x80000008`, then `0xA` after access denied. The fixed native probe mirrors those operations with the current DACL copied into an absolute descriptor and closes any returned handle immediately. Neither call succeeds inside BaseContainer. **Correction from subsequent API review:** NULL station names are based on logon-session identity and may reopen an existing station; the successful host call did not prove fresh empty station creation or exclusive ownership. No existing station DACL or desktop was changed. This is strong independent operation-level evidence; it does not symbolize the exact local browser breakpoint or prove its instruction-level cause. Matching headless symbols remain unavailable from the checked symbol endpoints. [Independent upstream reproduction](https://github.com/openai/codex/issues/57505) reports the same nested-initialization incompatibility, and is corroboration rather than this machine's proof.

Inspected [MXC UI resolution](https://github.com/microsoft/mxc/blob/3652daebf0194fde78fd308444bd769ca1fe83e3/src/mxc-sdk/src/core/mxc_common/ui_policy.rs) and [native owner](https://github.com/microsoft/mxc/blob/3652daebf0194fde78fd308444bd769ca1fe83e3/src/mxc-sdk/src/backends/process_container/common/base_container_runner.rs) at source head `3652daebf0194fde78fd308444bd769ca1fe83e3`. That research head is not claimed to attest the npm binary build. The native source creates suspended, assigns the termination job before resume and retains the PSEC owner. Public SDK types expose no Chromium preinitialized-desktop/Crashpad bootstrap port. Omitting a restriction is not a documented grant for this native operation.

Required next supported capability: nested Chromium alternate-station/desktop and Crashpad initialization while the browser and untrusted worker remain under independently enforced filesystem/network/process boundaries. A supported OS/MXC release granting only owned nested UI creation, or a supported Chromium bootstrap API that achieves the same isolation, would unblock a new proof attempt. A raw privileged browser/CDP endpoint outside containment would change the trust model and is not an equivalent alternative. No runtime PE patch, custom browser build or global policy change was attempted.

[BaseContainer filesystem documentation](https://github.com/microsoft/mxc/blob/3652daebf0194fde78fd308444bd769ca1fe83e3/docs/backends/process-container/filesystem.md) also warns that applicable ALL_APPLICATION_PACKAGES ACLs can grant independent access. Thus a future adapter needs explicit scoped deny policy and alias/reparse/handle adversarial tests; this probe's single outside canary must not be generalized into universal exact allowlisting.

## Remaining acceptance and ownership

Production stays rejected with `isolation_unavailable`; no activated runtime bundle digest is claimed. The canonical pure protocol/artifact contract is owned on the sibling branch (`9974580`, compatibility/workspace edges `057c1da`), not duplicated here. Durable state, terminal choice, grant records and storage remain session-owned. An eventual activated `runtimeBundleSha256` must attest the immutable content manifest, target and native resources; diagnostic package metadata does not substitute for it.

One generated Playwright Test case, real browser/context/assertion, bounded captures/artifacts, quota enforcement, hostile script/page/frame/worker filesystem/network/DNS/redirect/WebSocket/metadata/app-origin/cleanup tests and full adapter integration remain unproved. Linux support remains unavailable from earlier evidence. Real DeepSeek catalogue interactions belong to the backend owner; model calls cannot establish unavailable execution. A reviewed owned-local-fixture listener lease is being designed there; it does not authorize direct loopback or broaden public-origin policy by itself.

## Reproduction, validation and cleanup

After explicit `Bootstrap.py`, `BootstrapBrowser.py`, `BootstrapMxc.py`, run `ProbeMxc.py` under the existing bounded launcher. Modes: `probe`, `version`, `native`, `native_control_omission`, `access`, `cancel`, `deadline`, `browser`, `browser_full`. Browser modes correctly exit nonzero here. All sources are fixed; none accepts user script input. Native probes heartbeat every two seconds, cap combined output at 64 KiB, use SDK deadlines up to 30 seconds, and are enclosed by a 40-second subprocess / 50-second tree deadline. Cancellation/deadline fixtures only idle or spin in their task-owned processes. The omission control is never a browser configuration.

Named admission cases: 12 passed. Runner TypeScript typecheck and six Python AST parses passed. Bun's unsupported `spec` reporter option was rejected before tests; rerun used Bun's default named output and passed. `bun run test:guards`: 45 passed, zero failed, 45.4 seconds. No native probe or verification step went stale or required a longer cold-start budget: browser failures were terminal in about one to three seconds after prerequisites were satisfied. Earlier strict-token ACL setup/cleanup printed bounded progress and took about 20–35 seconds total.

Final cleanup observed zero processes with executable images under either exact fixture root. Both `.tmp/playwright-runtime-fixture` and `.tmp/playwright-mxc-fixture` were resolved/validated inside this workspace, checked for unexpected reparse points, and removed. Generated Python cache was removed. Native wait/dispose completed without warnings; retained identity handles, task listeners, control processes, task UI handles, strict SID allocations, ACL grants and legacy AppContainer profiles were released by their probe owners. Ignored bounded logs remain for local audit; no raw user paths, environment dumps, account contents or crash memory are committed. The SDK installation and browser bundles are not left installed or activated.
