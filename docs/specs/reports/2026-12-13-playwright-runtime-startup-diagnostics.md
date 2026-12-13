Status: Diagnostic follow-up to acd7238 completed on 2026-12-13; first stall explained and a scoped transport correction tested; browser startup and production admission remain unavailable.

# AppContainer startup diagnosis

Base: `acd723806b2fbf70ea4597348434ff0f9c0facc5`. This follows the [S0 evidence report](2026-12-13-playwright-runtime-s0.md) and [candidate artifact index](../2026-12-13-playwright-runtime-s0-candidate.md). All observations use disposable synthetic fixtures on Windows 11 Home x64 build 26300 with the original pinned Node, Playwright and browser bundle. No production code, package metadata, root lockfile, tool or grant boundary was changed.

## First violated invariant

The original 15-second stall happens **before a Chromium process exists**. Playwright requests child stdio pipes, Node/libuv tries to create a named pipe outside AppContainer's local namespace, Windows denies it, and libuv retries the denial indefinitely as if each generated name collided. Node's event loop cannot deliver Playwright's own timeout while this synchronous native loop is spinning.

Evidence separates that cause from the browser failure exposed afterward:

| Controlled case under the same AppContainer/JobObject | Observation |
| --- | --- |
| Minimal Node child, ignored stdio | Spawn returned and child exited 0 |
| Minimal Node child, task-file stdout/stderr | Spawn returned and child exited 0 |
| Minimal Node child, piped stdout/stderr | No return from `spawn`; no child; root consumed about 14.7 seconds of CPU before the independent native 15-second stop |
| Native `CreateNamedPipeA` using libuv namespace and matching inbound/overlapped/first-instance/WRITE_DAC flags | Win32 error 5 (`ERROR_ACCESS_DENIED`) |
| Same native call with an AppContainer `LOCAL` pipe name | Success, Win32 error 0; handle closed immediately |
| Minimal Node child inheriting an already connected `LOCAL` socket handle | Child exited 0 and returned the exact `synthetic-child` marker |
| Original Playwright launch with new process diagnostics | Only Node and its `conhost.exe` were present throughout the stall; no browser child |

The native named-pipe test independently verified `TokenIsAppContainer=1`. The [pinned Node libuv source](https://raw.githubusercontent.com/nodejs/node/v24.24.0/deps/uv/src/win/pipe.c) constructs stdio names under `\\?\pipe\uv\` and retries both access denial and pipe-busy errors without a retry limit. [Microsoft's named-pipe documentation](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createnamedpipea) describes the AppContainer-local `\\.\pipe\LOCAL\` namespace. The source behavior, raw Win32 comparison and minimal stdio controls agree; this is not evidence of slow Chromium initialization. No longer cold-start budget was used.

The earlier report's job total of two processes was insufficient to identify Chromium startup. The added owned-job image metadata shows that pair was Node plus its console host. This follow-up corrects the interpretation without changing the historical gate result.

## Narrow correction and next failure

[LocalStdio.cjs](../../../scripts/spikes/playwright-runtime/LocalStdio.cjs) creates connected pipe pairs **inside the same AppContainer's LOCAL namespace**. An experimental fixture-only process-launch hook supplies their handles for Playwright's requested stdout/stderr and protocol descriptors. It accepts exactly one pinned executable and the expected five-descriptor launch shape, rejects shell/detached/unexpected launches and rejects `--no-sandbox`. It introduces no host pipe ACL, TCP listener, added capability, altered binary or trusted medium-integrity browser.

This correction passes the minimal output test and moves Playwright beyond `<launching>` to `<launched>`. It does **not** make browser execution work:

| Browser case | Result |
| --- | --- |
| Playwright with `chromiumSandbox:true`, task-local executable and LOCAL stdio | Browser child starts, then exits `2147483651` / `0x80000003` before a browser version/context/assertion is available |
| Direct child launch from isolated Node with task-file stdio and synthetic `data:` DOM target | Same exit; empty stdout and stderr even with startup logging enabled |
| Direct native broker launch, explicit AppContainer security capabilities, suspended creation, job assignment before resume | Browser token confirmed AppContainer; same exit; does not depend on Node child flags or the experimental Playwright hook |
| Full Chromium from the same revision, direct native broker, headless synthetic DOM | Same exception; stderr identifies a fatal Crashpad `CreateNamedPipe` access denial |
| Documented `--disable-crashpad-for-testing` diagnostic on corrected headless shell and native full Chromium | Does not avoid startup failure in these binaries; full Chromium still reports the same Crashpad denial |

The first corrected Playwright attempt encountered another instance of the Node pipe loop during Playwright's synchronous shell `taskkill` cleanup. The diagnostic hook now explicitly refuses synchronous subprocess cleanup; it logs that refusal and throws, while the trusted native JobObject retains sole stop/reap ownership. The original browser exit then becomes visible promptly rather than being hidden by the cleanup spin. This is diagnostic behavior, not a production cancellation adapter or a successful cleanup replacement inside Playwright.

The native direct-launch control records its complete task-local command shape and handles PowerShell's null-to-empty string conversion explicitly. It requests headless DOM output, synthetic scratch user data, disabled background/component updates and stderr logging; no sandbox-disabling switch is used. It still reproduces the browser exception. This rules out the original Node pipe creation as the cause of the second failure; it does not identify the browser's exact failed check.

A neighboring full-Chromium control from `chromium-1259` produces the missing startup diagnostic:

```text
FATAL:third_party\crashpad\crashpad\client\crashpad_client_win.cc:331
Check failed: . CreateNamedPipe: Access is denied. (0x5)
```

The upstream [Crashpad Windows client source](https://chromium.googlesource.com/crashpad/crashpad/+/master/client/crashpad_client_win.cc) creates its registration pipe and treats repeated failure as fatal. This source anchor is explanatory, not a symbol mapping of the bundled headless-shell offset. [Chromium documents](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/common/chrome_switches.h) the testing flag that suppresses Crashpad initialization; passing it was a narrowly justified additional diagnostic, not a sandbox relaxation. It did not prevent the observed check in full Chromium, and corrected headless shell still exited with the breakpoint exception. No additional speculative flags were tried.

## Exact remaining browser prerequisite

Application Error event 1000, filtered to this task's executable path and recent probe interval, records:

```text
faulting module: chrome-headless-shell.exe
exception:      0x80000003
module offset:  0x00000000028bab4a
```

[CrashIdentity.py](../../../scripts/spikes/playwright-runtime/CrashIdentity.py) reads only the known task binary's bounded PE metadata and reports:

```text
SHA-256: 6dc26b6f3aa42c81bfce522c9993ab18940b6f71ce6e69fb41c79b78a5fb1408
size: 230886400 bytes
PDB: headless_shell.exe.pdb
PDB GUID: e70f074a-e991-98cf-4c4c-44205044422e
PDB age: 1
```

For full Chromium, Crashpad pipe initialization is now a demonstrated external compatibility prerequisite. A stock minimal broker inside the same AppContainer fails there too. Progress requires a reviewed AppContainer-compatible Node/libuv **and Chromium/Crashpad** build, or supported process/initialization seams that preserve the current filesystem/network boundary. The bundled binaries were not rebuilt or patched.

Mapping the headless-shell exception to its exact check still needs matching symbols/source-supported diagnosis of that offset for Chromium `160.0.8195.19` x64 headless shell. Explicit HEAD checks at Chromium's public symbol server for symbol key `E70F074AE99198CF4C4C44205044422E1` returned 404 for the `.pdb`, compressed `.pd_` and `file.ptr` paths; the fixture contains no PDB, and no cdb/WinDbg/LLVM PDB tool was found on PATH. This does not claim that symbols are unavailable through every upstream channel; it identifies the exact missing artifact and local tooling prerequisite.

The headless-shell exception alone does not establish its exact failed check; its parity with full Chromium is corroborating evidence, not a substitute for symbols. No crash dump was requested or uploaded, no broader filesystem/profile grant was tried, and no unrelated flags were toggled speculatively. Automatic Windows event records were read only and were not cleared or reconfigured.

## Authority and diagnostics

- Binary ACL inspection prints only this probe's AppContainer SID rules: Node and browser have `ReadAndExecute, Synchronize`; scratch has `Modify, Synchronize`. No host ancestor/root/profile ACL was widened.
- Native process observations use the exact JobObject PID list, confirm membership before opening metadata handles, retain creation identity/handles, and record image, AppContainer token flag, exit code, CPU time and bounded thread-state summaries. They never use those PIDs as kill authority.
- Process metadata is emitted every two seconds with a 64KiB log ceiling; native stop remains independent of JavaScript. No arbitrary memory, user file or credential dump is collected.
- Every repeated script probe still denies the sibling synthetic file reads/writes. The task listener records only its broker positive-control connection; an unrelated synthetic Node process survives each probe.
- External cancel and the 1.5-second native deadline were rerun with diagnostics enabled: root/nested child ended, all retained job processes were confirmed exited, and profile/ACL teardown completed.

These are narrow synthetic observations, not the complete filesystem/network/page/frame/worker/resource acceptance matrix. Production `createManagedExecutor()` remains unchanged and refuses all valid targets with `isolation_unavailable`.

## Broker and runtime design gates

| Candidate | Boundary assessment / prerequisite |
| --- | --- |
| Upstream AppContainer-aware Node/libuv stdio | Preserves script isolation if pipe naming/retry handling is fixed without adding authority; requires a supported release or reviewed signed rebuild with a new pinned digest and maintenance proof |
| Supported native process/stdio seam inside the same isolated run | Can preserve grants and job ownership; requires supported Playwright launcher/stop integration and AppContainer-compatible browser/Crashpad initialization; the private process hook here is only a diagnostic |
| Minimal trusted host broker starting the browser inside the same AppContainer | Preserves the intended boundary but was tested directly and still crashes; moving launch ownership alone does not solve browser compatibility |
| Browser outside OS isolation, raw Playwright/CDP returned to isolated script | Rejected as a different, insufficient trust model; a more privileged browser can act on its filesystem/network even when Node is confined |
| Strict broker facade instead of raw Playwright/CDP | Requires an explicit API/design change: trusted bounded commands, origin/file-ID validation, no raw endpoint or browser/session handles, isolated capture/artifacts and transactional grants; not implemented or assumed compatible with the planned raw Page API |
| Per-run VM containing both Node and browser | Can retain the broad Playwright API while confining browser broker authority to the guest; requires an explicitly provisioned owned image/runtime, no host mounts/sockets/profile bridge, enforced origin egress broker, resource ceilings and stop/recovery proof |

The raw-CDP concern is concrete: [DOM.setFileInputFiles](https://chromedevtools.github.io/devtools-protocol/tot/DOM/#method-setFileInputFiles) accepts file paths, and [Browser.setDownloadBehavior](https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-setDownloadBehavior) includes a download path. A privileged browser endpoint is therefore not a grant-preserving file/origin facade. No privileged browser or external daemon was started to test such a bypass.

The task stops at the demonstrated runtime/Crashpad compatibility and matching-headless-symbol prerequisites above. Linux's previous negative containment gate is unchanged; this follow-up did not start or configure Docker, firewall rules, services, virtual machines or OS features.

## Reproduction and verification

After the existing explicit task-local Node/package and browser bootstrap, invoke `python scripts/spikes/playwright-runtime/ProbeWindows.py <mode>` under the existing bounded wrapper with a 45-second outer budget. Run serially; the fixture root is intentionally shared between modes.

| Mode / check | Expected and observed result |
| --- | --- |
| `spawn_ignore`, `spawn_files` | Exit 0; minimal child exit 0 |
| `spawn_pipe` | Exit 1 after native 15-second stale detection; zero active job processes |
| `native_pipe` | Exit 0; raw denial/local success comparison asserted |
| `spawn_local` | Exit 0; exact child marker asserted |
| `browser` | Exit 1 after native stale detection; Node/console host only |
| `browser_local` | Exit 1 promptly; actual browser exception retained; no success-shaped receipt |
| `browser_direct`, `browser_native` | Exit 1; same browser exception independently reproduced |
| `browser_native_full` | Exit 1; explicit Crashpad `CreateNamedPipe` denial |
| `browser_local_no_crashpad`, `browser_native_full_no_crashpad` | Exit 1; testing flag does not resolve startup; full Chromium still prints the fatal pipe denial |
| `cancel`, `deadline` | Exit 0; expected actual process-tree stop and zero active accounting |
| Admission test | 12 passed; both targets remain refused |
| Python syntax | All four fixture Python files parsed |
| `CrashIdentity.py --check-symbols` | Read-only PE identity and explicit public HEAD checks completed; all three symbol paths returned 404 |
| `bun run test:guards` | 45 passed, 0 failed; bounded run 39.2 seconds with progress/log growth |
| `bun run docs:check` | Passed; coordinator owns shared candidate/report index registration |

All actual probe-created profiles and ACL grants were removed, all jobs reported zero active processes, and positive-control processes/listener threads were stopped. The downloaded fixture and compiled native probe are removed after evidence collection; sanitized source and this report are committed, ignored bounded logs remain local. The stale steps were the baseline/stdout-pipe spin and the first diagnostic cleanup spin; native termination reaped both. There was no longer silent wait, authority relaxation, unrestricted fallback, user browser access, real account, production CDP, live DB or secret use.
