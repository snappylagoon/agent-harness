Status: S0 feasibility completed with a negative release gate on 2026-12-13; dependency-free admission implemented; managed execution unavailable.

# Managed Playwright runtime candidate

This candidate implements only the safe boundary that can be verified before the platform gate. The [runner plan](2026-12-13-playwright-runner-plan.md) requires stopping at S0 when Windows isolation does not pass. The [evidence report](reports/2026-12-13-playwright-runtime-s0.md) records the positive Node containment/termination probes and the browser/Linux blockers. This is not a supported managed browser runner.

The [startup diagnostic follow-up](reports/2026-12-13-playwright-runtime-startup-diagnostics.md) identifies the first stall as AppContainer-denied libuv stdio pipe creation, tests a LOCAL-namespace correction, and records the browser exception exposed afterward. Admission remains unchanged.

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
