Status: Negative S0 platform acceptance on 2026-12-13; execution remains unavailable; partial containment proofs are experimental only.

# Managed Playwright S0 evidence

Base: `f4c482d` (`Record parallel Playwright runner delivery and shared ownership`). Candidate: [runtime boundary and artifact index](../2026-12-13-playwright-runtime-s0-candidate.md). This report contains synthetic evidence only; local usernames, absolute workspace paths, ephemeral ports and generated profile IDs are omitted.

Follow-up: [startup diagnosis](2026-12-13-playwright-runtime-startup-diagnostics.md) establishes that the initial stall precedes Chromium creation: Node/libuv spins after AppContainer denies its stdio pipe namespace. A fixture-local correction reaches actual browser creation, which then exposes a separate breakpoint exception. The original S0 release gate remains negative.

## Reverified distribution baseline

| Component | Exact pin | Authority and observation |
| --- | --- | --- |
| Node | 24.24.0, Krypton, security release | [Node distribution index](https://nodejs.org/dist/index.json); latest v24 entry retrieved directly on this machine; [checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) |
| Windows Node executable | SHA-256 `48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e` | Explicit download verified, executable returned `v24.24.0`; no system Node substitution |
| Linux x64 Node archive | SHA-256 `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17` | Distribution checksum recorded; not installed/launched for Linux acceptance |
| Playwright Test | 1.66.0 | [npm metadata](https://registry.npmjs.org/@playwright/test/1.66.0), exact dependency on playwright 1.66.0 |
| Playwright/core | Both 1.66.0 | [playwright metadata](https://registry.npmjs.org/playwright/1.66.0), exact core dependency; [core metadata](https://registry.npmjs.org/playwright-core/1.66.0) |
| Chromium/headless shell | Revision 1259, 160.0.8195.19 | [tagged upstream manifest](https://raw.githubusercontent.com/microsoft/playwright/v1.66.0/packages/playwright-core/browsers.json); installed core manifest matched both entries |

The committed runtime manifest records npm SHA-512 integrity values. All three downloaded package archives matched those digests. The proof bootstrap rejected links/special archive members and checked extraction quotas. The separate browser bootstrap downloaded Chromium, headless shell, FFmpeg and Winldd into the task cache. Browser executable digests/signatures and offline packaged-bundle attestation remain release gates; a version manifest alone is insufficient.

## Windows observations

Machine: Windows 11 Home x64, version 10.0.26300. No global firewall, OS isolation or browser-profile settings were changed.

| Probe | Actual observation | Scope of conclusion |
| --- | --- | --- |
| Native isolated startup | `CreateAppContainerProfile` with zero capabilities; suspended `CreateProcessW` with `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`; `TokenIsAppContainer=1`; assigned owned JobObject before resume | Pinned Node can start in this disposable AppContainer |
| Environment | Only APPDATA, DEBUG, LOCALAPPDATA, PLAYWRIGHT_BROWSERS_PATH, SystemDrive, SystemRoot, TEMP, TMP, USERPROFILE names | AppData/profile variables point into synthetic scratch; no engine/provider/database secrets inherited |
| Filesystem | Reading existing sibling synthetic canary and creating sibling synthetic file both returned `EPERM` | These two paths denied; not a complete filesystem/reparse-point attack matrix |
| Package cold import | `@playwright/test` loaded successfully after introducing fixture-local package.json and Node preserve-symlinks flags | No repository access was granted to repair module resolution |
| Loopback | Direct Node socket to the task-owned listener returned `ETIMEDOUT`; listener recorded only the broker's successful positive-control connection | This controlled connection did not reach the listener; no broader IPv4/IPv6/DNS/egress-broker proof |
| External cancellation | Broker waited for the nested child fixture, then wrote its owned cancellation signal; native supervisor stopped the job while root/child JS loops could not cooperate | Job accounting `active_processes=0`, `total_processes=3`; unrelated synthetic Node survived; complete probe about 6.6 seconds |
| Hard deadline | Independent native 1,500ms execution budget stopped the looping root/child; successful zero-process accounting | Deadline affects execution, not just an awaiting Promise; whole setup/probe about 9.7 seconds |
| Browser cold launch | `chromium.launch({ headless:true, chromiumSandbox:true, timeout:10000 })`; diagnostic reached `<launching>` using task-local headless-shell1259 and fresh owned scratch profile | Did not return a browser/version/context/assertion; native 15,000ms budget expired and reaped job; no `--no-sandbox` fallback |
| Browser cleanup | Job accounting after the stale cold-launch attempt: `active_processes=0`, `total_processes=2`; post-probe process scan found no fixture Node/Chromium processes | Owned process tree stopped; no claim that browser sandbox initialization succeeded |

Startup corrections were local to the fixture: an initially incomplete environment caused Win32 error 203; supplying only synthetic AppData/profile locations enabled process creation. Node initially attempted `lstat C:\`; preserve-symlinks flags avoided that ancestor traversal. Package scope lookup then attempted repository package.json; a fixture-local package.json fixed it. Missing redirected scratch Temp was created under the owned fixture. Host ancestor ACLs were never widened.

The native harness uses a named JobObject with kill-on-close, 32-process limit and 1GiB aggregate memory limit, selective standard-handle inheritance, and a five-second exit-confirmation budget. Those configured ceilings are not CPU/disk/resource-exhaustion acceptance. AppContainer supplies the probed filesystem/network boundary; JobObject is ownership/cleanup and resource control, not a filesystem/network sandbox.

## Linux observations

Docker CLI is installed but `docker info` failed because the desktop-linux engine named pipe does not exist. No daemon was started, restarted or reconfigured. The available local Linux environment is WSL Ubuntu 24.04.2 on kernel `5.15.167.4-microsoft-standard-WSL2`, not a separately verified server deployment.

Fresh user/mount/PID/network namespaces could be created. A negative-control script inside them still read its deliberately staged outside canary: `OUTSIDE_CANARY_READ=ALLOWED`. The probe inspected cgroup mounts and found no writable root unified cgroup control at its checked location. This does not establish that delegation can never be configured; it means no bounded, verified resource-owning backend was available in this task. No Node/browser launch was attempted through those insufficient namespaces.

## Reproduction and bounded execution

Run the explicit fixture install first; downloads happen only in these bootstrap commands:

```text
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-bootstrap 210 python scripts/spikes/playwright-runtime/Bootstrap.py
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-browser-bootstrap 200 python scripts/spikes/playwright-runtime/BootstrapBrowser.py
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-node-deny 45 python scripts/spikes/playwright-runtime/ProbeWindows.py node
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-cancel 45 python scripts/spikes/playwright-runtime/ProbeWindows.py cancel
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-deadline 30 python scripts/spikes/playwright-runtime/ProbeWindows.py deadline
python scripts/spikes/browser-native-gate/Bounded.py playwright-runtime-appcontainer 45 python scripts/spikes/playwright-runtime/ProbeWindows.py browser
```

Browser probe is expected to remain a failing gate on this machine. Linux probe is invoked with `wsl -d Ubuntu --exec sh <workspace-mounted-path>/scripts/spikes/playwright-runtime/ProbeLinux.sh` under the same 30-second bounded wrapper; expected exit 2 records unavailable containment. Logs live under ignored `.tmp/` and are not release attestations. Synthetic probes must run serially because they intentionally reuse one fixture root.

## Remaining S0 gates and alternatives

- Windows Chromium cold launch with its own sandbox, nested process capture, headed compatibility and browser context cleanup have not passed. A native broker that addresses child startup without broadening host access, or a separately owned per-run VM, needs further investigation and proof.
- A Linux container/VM needs a nonroot pinned Node/browser bundle, working Chromium kernel sandbox, read-only isolated filesystem, delegated memory/CPU/process/disk quotas, no host sockets and an enforced origin egress broker. A stock Playwright image alone is insufficient; [upstream Docker guidance](https://playwright.dev/docs/docker) also distinguishes root/sandbox and untrusted-site concerns.
- Hostile page/frame/web-worker probes were not run because isolated browser launch failed. Redirect/rebinding/private IPv4/IPv6, WebSocket/WebRTC/QUIC, path traversal/reparse links, storage-cross-run and protected app-origin probes remain unproven.
- One generated Playwright Test case, bounded assertions/result/capture, process/context ownership in a production backend, typed started/result/cancel delivery and offline clean-machine packaging remain gated, not silently implemented with an unrestricted launcher.
- Existing session/catalogue durable state remains its owner's responsibility. No new framework, runtime tools, prompt descriptions, host attachment, EventType or storage changes were introduced.

## Code validation

| Check | Result |
| --- | --- |
| `bun test ./packages/playwright-runner/tests/Admission.test.ts` | 12 passed, 0 failed; includes valid refusals for Windows/Linux and bounded malformed-request table |
| `bunx --no-install tsc --noEmit -p packages/playwright-runner/tsconfig.json` | Passed |
| `bun build ./packages/playwright-runner/src/index.ts --target=bun --outdir=.tmp/playwright-runtime-build` | Passed; three modules, no browser runtime dependency |
| `bun run test:guards` | 45 passed, 0 failed; bounded run 46.7 seconds with progress/log growth |
| `bun run docs:check` | Passed; existing built-doc set 60 files; coordinator still owns candidate spec/report index registration |

No full `bun test` was launched, and no concurrent PostgreSQL test server was created. Root workspace-lock registration is deferred to the sole owner after the package commit is integrated.

All AppContainer profiles created by completed probes were deleted and their task ACL grants removed. Owned JobObjects confirmed zero active processes before release; positive-control Node processes and listener threads were stopped. The local task bundle is disposable and removed after evidence collection; only ignored bounded logs remain. No user browser profiles, real accounts, production shell CDP, live DB or app/provider secrets were accessed. The actual stale step was sandboxed browser startup at 15 seconds; it was stopped by native job termination and no unrestricted retry was made. Deliberate 1.5-second loop termination is the deadline acceptance case, not an unexplained stale command.
