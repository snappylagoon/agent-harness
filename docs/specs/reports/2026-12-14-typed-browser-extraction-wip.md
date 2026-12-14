Status: WIP, frozen on coordinator instruction; intended for dev consolidation, not main or release activation.

# Isolated typed browser extraction handoff

The extraction branch is `typed-browser-release`, at `C:/Users/PC/orca/workspaces/agent-harness/typed-browser-release`. Its only base is main `03922a2c5114433443b964cc5069cbe68e6b1d23`; no mixed source ancestry was merged. Frozen product provenance is `37eacdeb8ec66b1d7054e23a57695dba21f57317`, with final source documentation at `5db29fe09dacd5b0fcaa17934f4a5e045abed372`. Later changes in C's source workspace were not followed.

The final handoff commit contains this report and the last intended test edit. Its immutable commit ID is the commit adding this report (`git log -1 --format=%H -- docs/specs/reports/2026-12-14-typed-browser-extraction-wip.md`), supplied separately to the coordinator. The preceding source checkpoint is `7dec587974403cfc1170c08c4685913f97ee32f8`. The [file inventory](assets/2026-12-14-typed-browser-extraction-wip.json) lists paths and hashes of the extracted product tree, excluding this report and its own inventory to avoid recursive hashes.

## Included boundary

The tree contains typed native browser controls, private Host broker/relay, captures and durable PNG handling, registered tools, ordinary person consent and translations, reviewed transaction/tenant corrections, and normal fixed-resource/profile/provider-reference startup and Quit/reopen source. Arbitrary source execution remains unavailable. Source-level lifecycle/consent/native invariants are preserved from the frozen owners; inherited runtime evidence is historical evidence for those source candidates, not acceptance of this extracted binary.

Main's existing self-edit foundation is preserved: Request/State, Host self-edit methods, session/storage job services and repositories, public self-edit protocol, project Git owner and legacy Swap behavior were not replaced with the experimental versions. New full DriverEntry/DriverRuntime/DriverDiscovery/DriverRegistration, Source/DriverSource/DriverSourceWorker/DriverRuntimeWorker, Integrate, full swap/S6 realPorts/SwapIoProcess/storage worker activation, scan/Git/job activation, and unrelated provenance/cost work are excluded. Shared native owner methods may remain dormant prerequisites; no Source/Driver workflow is imported or activated. No secrets, environment files, executables, user data or PNG binaries were copied from C.

## Integration changes and checkpoints

| Checkpoint | Change |
| --- | --- |
| `770cc62bd7fbde58643601c2ac698495cc9ff701` | 323-path extraction, directly over main; complete browser/backend/UI/normal source and source documentation |
| `7726ad84dd872971cd507640037cd0f7390d3df6` | Missing `playwright-runner` repository import mapping; broader public closure check then passed |
| `f6ff28aa2d20979f3584b122d2617b8c98e7a2aa` | Initial cold-build timeout adjustment; normal build passed, but independent review found deadline/cleanup blockers, so this is not an approved timeout implementation |
| `cc7e496814979d8f98350f9add17982880ae2348` | Deadline outcome latch and bounded cleanup; PowerShell build owner retains the process handle returned at launch and checks process birth before exact tree targeting |
| `db3873e161b94a63afe5b19620f4bf1cadb977ff` | Child stdin separated from private STOP control |
| `ad1c2790db75be35b4479a5f8a33b79c536f69bd` | Explicit bounded stdout/stderr forwarding; actual build failed at `bun` lookup |
| `7dec587974403cfc1170c08c4685913f97ee32f8` | Fixed build PATHEXT and added tool-lookup regression control; the new control still fails |

Common helpers are deliberately narrower than whole C modules. Existing SelfEditSwap retains its legacy implementation and adds only `SwapProcessOptions` and measured bounded `runSwapProcess` plus imports. Existing Lock adds only canonical path validation. New SwapFiles contains only path assertions and streaming digest. BuildSidecar has a build-local atomic manifest publisher rather than importing unfinished Swap publication code. The process entry exports OS birth identity without importing NativeProcess/Execution/Runs/Bindings; API index adds only deployment schemas/types and native browser bridge/lifecycle exports. Private tests import private implementation modules directly. Turn service borrowing omits the new self-edit scan member.

## Collected receipts

All log paths below are under ignored `work/typed-browser-release/`; statuses were collected before freezing. They are evidence for their stated checkpoint, not a claim that the final WIP tree passes all checks.

| Receipt | Exact result and applicable source |
| --- | --- |
| `typecheck.log` | Full root/packages/apps typecheck exit 0 for extraction source at `770cc62` |
| `final-typecheck.log` | Full root/packages/apps typecheck exit 0 at `f6ff28a` |
| `app-test-types.log`, `app-script-types.log` | Both exit 0 for initial extracted source |
| `focused.log` | 300 passed, 0 failed, 916 assertions across 19 files, including browser, consent, capture, tenant, transaction and preserved main self-edit regressions |
| Ten `app-<filename>.log` files | 55 passed, 0 failed, 166 assertions in isolated consumer/contract/consent/capture/Quit/native-pane/packaging/sidecar/automation UI/Host UI processes |
| `guards-staged.log` | 61 passed, 91 assertions for initial staged extraction |
| `closure-guards-fixed.log` | 97 passed, 284 assertions at `7726ad8`, including unfiltered evidence gate, public entries and workspace links |
| `docs-staged.log` | docs check exit 0 before this WIP handoff |
| `normal-build-final.log` | Approved normal prepare/frontend/Rust build exit 0 at `7726ad8` |
| `release-build.log` | Approved matching normal prepare/frontend/Rust build exit 0 at `f6ff28a`; no app launched |
| `deadline-root-types.log`, `deadline-types-final.log` | Root/app-script types exit 0 for the `cc7e496` correction; `fixed-build-types.log` app-script types exit 0 at `7dec587` |
| `deadline-guards-verified.log` | 61 passed, 91 assertions at `cc7e496` |
| `deadline-native-controls-verified.log`, `isolated-control-stdin.log`, `build-owner-streams.log` | 6 passed, 12 assertions at `cc7e496`, `db3873e` and `ad1c279` respectively, including late zero exit, taskkill failure, cleanup timeout and actual Windows normal/deadline helper controls |
| `fixed-build-environment-verified.log` | FINAL WIP control run: 6 passed, 1 failed, 12 assertions; tool lookup fails after the final test argv adjustment |

No full `bun test` was run. Existing source runtime proofs do not establish native browser acceptance on this extraction. The full final WIP type/guard/doc/build suite has not been rerun and is not claimed green.

## Preserved failures and remaining proof

The original cold build (`normal-build.log`) reported `STALE: embedded build` at its 240-second stage deadline. Its root exited while Cargo descendants continued; the retry observed a build-directory lock before those descendants finished. The original process tree was recorded, and its exact PID/creation-time identities were later checked: zero remained at freeze. This is a historical timeout/cleanup failure, not a safe-stop proof. The six passing deadline controls intentionally produce STALE markers for synthetic deadline cases; those expected markers are not stale app runs.

`guards.log` had two five-second scan timeouts during concurrent full typecheck; unchanged serial staged guards passed. `closure-guards.log` found the missing repository alias before `7726ad8`. `app-focused.log` failed because combined Happy DOM global registrations interfered; the ten isolated files passed. Early deadline-owner native controls failed before argument framing was corrected, and `deadline-guards.log` caught a test-path naming literal before its correction. Those negative receipts remain retained.

`corrected-release-build.log` remains FAILED. `owned-release-build.log` at `ad1c279` also remains FAILED: fixed preparation passed, but Tauri's beforeBuildCommand reported `'bun' is not recognized`. A narrow synthetic reproduction observed build PATH containing Bun while PowerShell-derived PATHEXT was `.CPL`; adding fixed PATHEXT has not yet been established as a working correction. Its final `normal_tools` control still fails. No further debugging or build was started after the freeze instruction.

Required next work on dev: resolve fixed tool lookup, finish independent review of deadline/retained-handle/STOP/output settlement, rerun meaningful controls and required checks on the final tree, and build a matching clean prepared closure plus app. The latest failed attempts may have changed prepared resources while leaving an older successfully compiled executable; do not treat the current resource/app combination as an accepted publication.

Only after that, Root must coordinate and authorize a fresh-owned-data, synthetic-only no-flag startup/SDK ACK/release/immediate Quit/reopen proof with retained process births and exact stopped jobs, then browser/consent/capture acceptance as needed. C's `run-normal-production-final.ts` depends on the extracted native supervisor/ManagedEngineProbe/ManagedLocalQuit and a small source-only retained-handle waiter, not unfinished Source/Driver modules. An unexecuted adaptation preparer is retained at `work/typed-browser-release/prepare-runtime-proof.py`; it is not a reviewed or executed final proof. No native desktop app, paid model, real provider reference, live user data, main merge, push or restart was used in this extraction task.

At freeze all command sessions started by this worker had settled. The original recorded build process identities had no surviving matches; no unrelated process was stopped. Root owns dev consolidation, remaining proof, main integration and any future restart.
