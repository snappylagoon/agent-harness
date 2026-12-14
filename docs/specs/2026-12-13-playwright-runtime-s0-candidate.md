Status: Native Windows compatibility work continuing on 2026-12-14; diagnostic milestones only; managed execution unavailable pending complete runtime and adversarial acceptance.

# Managed Playwright runtime candidate

## Native Windows requirement

The user requires native Windows desktop execution with **no Docker installation dependency**. Docker, WSL, virtual machines, an unrestricted trusted mode and disabling Chromium's sandbox are not desktop fallbacks. No main integration or restart is authorized until the complete runner feature passes acceptance. A diagnostic milestone is not delivery of browser execution.

Implementation may use supported Windows primitives other than the incompatible outer AppContainer only if it proves equivalent filesystem, network, process and private-resource boundaries against executable script and hostile web content. Dropped privileges, low integrity, a JobObject or application-level origin checks alone cannot establish that equivalence. Strict restricting-SID primary-token Node startup failed before JavaScript. Microsoft MXC BaseContainer now provides positive disposable Node/file/network/termination controls on this host, but Chromium still fails before context creation. The [native compatibility evidence](reports/2026-12-14-playwright-native-containment.md) records those distinct results and the nested window-station prerequisite; a weaker token is not an implicit alternative.

The canonical policy/artifact contract is coordinated with the durable execution owner as a pure protocol `AutomationExecution` leaf, with core and runner compatibility re-exports. Immutable exact-origin/file/capture/limit policy, opaque upload/artifact byte ports and durable grant correlation must be explicit before any started receipt. Required API changes are reviewed before implementation; this branch's diagnostic work does not grant run authority.

This candidate implements only the safe boundary that can be verified before the platform gate. The [runner plan](2026-12-13-playwright-runner-plan.md) requires stopping at S0 when Windows isolation does not pass. The [evidence report](reports/2026-12-13-playwright-runtime-s0.md) records the positive Node containment/termination probes and the browser/Linux blockers. This is not a supported managed browser runner.

The [startup diagnostic follow-up](reports/2026-12-13-playwright-runtime-startup-diagnostics.md) identifies the first stall as AppContainer-denied libuv stdio pipe creation, tests a LOCAL-namespace correction, and records the browser exception exposed afterward. Admission remains unchanged.

The [native bootstrap design gate](reports/2026-12-14-playwright-native-bootstrap-design-gate.md) compares supported APIs, ranks native alternatives and describes the trust, build, distribution and signing prerequisites for any custom bootstrap proposal. No custom build or broker redesign has started.

The user's visible in-app browser target is now a separate approved typed-control slice. The [deployment comparison and native control proof](reports/2026-12-14-visible-browser-native-control-proof.md) records actual installed WebView2 accessibility/text/click/result/screenshot execution in a fresh visible disposable surface. Product/DeepSeek integration is pending; this does not change the arbitrary-source execution gate.

## Artifact index

| Artifact | Owner / implemented behavior |
| --- | --- |
| [Runtime manifest](../../packages/playwright-runner/runtime-manifest.json) | Exact Node/package/browser pins and authoritative distribution digests |
| [Executor contract](../../packages/playwright-runner/src/Contract.ts) | Server-only immutable request, fenced identity, candidate result, stop and start receipts |
| [Admission](../../packages/playwright-runner/src/Admission.ts) | Validates bounded request/hash/deadline; refuses every target; never spawns or downloads |
| [Admission tests](../../packages/playwright-runner/tests/Admission.test.ts) | Table of malformed requests and refusal on both intended platforms |
| [Explicit bootstrap](../../scripts/spikes/playwright-runtime/Bootstrap.py) | Task-local pinned Node/npm extraction with digest and manifest checks |
| [Explicit browser bootstrap](../../scripts/spikes/playwright-runtime/BootstrapBrowser.py) | Separate synthetic Chromium download; does not activate execution |
| [Windows probe controls](../../scripts/spikes/playwright-runtime/ProbeWindows.py) | Synthetic loopback positive control, external cancellation, unrelated owned process survival |
| [Windows probe](../../scripts/spikes/playwright-runtime/ProbeWindows.ps1) / [native harness](../../scripts/spikes/playwright-runtime/AppContainer.cs) | Disposable AppContainer/JobObject startup, filesystem denial and native process-tree stop |
| [Linux probe](../../scripts/spikes/playwright-runtime/ProbeLinux.sh) | Namespace negative control and resource prerequisites; no runner launch |
| [Process diagnostics](../../scripts/spikes/playwright-runtime/ProcessDiagnostics.cs) | Bounded read-only metadata for processes proved to belong to the probe job |
| [Native pipe comparison](../../scripts/spikes/playwright-runtime/NamedPipeProbe.cs) / [LOCAL stdio fixture](../../scripts/spikes/playwright-runtime/LocalStdio.cjs) | Raw namespace denial/local success and narrowly scoped transport experiment |
| [Crash identity](../../scripts/spikes/playwright-runtime/CrashIdentity.py) | Known browser binary digest and bounded PE/PDB identity extraction |
| [Strict-token experiment](../../scripts/spikes/playwright-runtime/RestrictedToken.cs) | Separate restricting SID, private desktop/Win32k controls and explicit failed primary-token startup |
| [Explicit MXC bootstrap](../../scripts/spikes/playwright-runtime/BootstrapMxc.py) | Exact task-local SDK/FFI packages, archive hashes and Microsoft native signature; no lifecycle scripts |
| [MXC probe](../../scripts/spikes/playwright-runtime/ProbeMxc.py) / [native owner](../../scripts/spikes/playwright-runtime/ProbeMxc.mjs) / [fixed worker](../../scripts/spikes/playwright-runtime/MxcWorker.cjs) | BaseContainer-only disposable native cold launch, denial controls, retained process-identity cancellation and failed browser startup |

## Adapter ownership

`ManagedExecutor.start(ExecutorRequest)` returns a `StartReceipt`. Requests pin session/run/attempt/lease epoch, script/revision/source hash, input object, grant hash, runtime bundle hash, target and UTC deadline. A started receipt would carry an identity-bound handle with `result` and `cancel(reason)`; cancellation must return `exited` or `cleanup_unconfirmed`. Results are untrusted execution evidence. They cannot choose persisted storage keys or mutate durable run state. The catalogue/session owner retains authority, leases, transition ordering and terminal outcomes.

The current factory has no injected backend, capability flag, proof file or unrestricted fallback. Valid requests receive `isolation_unavailable`, including after synthetic bootstrap. No host, shared protocol, EventType, storage, native app, tool description or prompt is changed.

## Probe transitions and invariants

| State | Event | Next / invariant |
| --- | --- | --- |
| absent | explicit bootstrap | prepared; trusted distribution downloads only into the task fixture |
| prepared | create profile and suspended child | suspended; verified AppContainer token, allowlisted environment, no inherited application authority |
| suspended | assign owned JobObject, then resume | running; no script before assignment; kill-on-close plus process/memory ceilings |
| running | root exit / external cancel / native deadline | stopping; supervisor is outside the script event loop |
| stopping | terminate job, query active processes zero | exited; only exact owned native handles are used |
| stopping | exit cannot be confirmed | cleanup failure; no successful cancellation receipt |
| exited | release handles, remove task ACLs and profile | disposed; unrelated synthetic process must survive |

These are disposable probe states, not a second durable job system. No worker can be started through the public adapter. A single generated Playwright Test case, bounded trusted reporter/artifact finalization, real browser context ownership, protected origins/broker, packaged runtime validation and production cancel/result delivery remain unimplemented behind the failed S0 gate. No API support is inferred from the contract alone.

## Integration boundary

The coordinator owns shared documentation/spec indexes and delivery status. The sole lockfile owner must generate the dependency-free workspace registration after integration; no root lockfile changes were made here. No production `@playwright/test` dependency is required while execution is unavailable. The explicit proof install does not become an activated application bundle.
