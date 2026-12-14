# Normal Windows typed browser local release

Status: Implemented and measured source candidate at `37eacdeb8ec66b1d7054e23a57695dba21f57317`; coordinator extraction/integration precedes main merge or running user app restart. Full SelfEdit Source/Driver execution remains excluded.

## Measured boundaries

| Proof | Actual result | Retained evidence |
| --- | --- | --- |
| Fixed production engine, ordinary noflag outer/app | Two fresh synthetic credential intents, embedded main UI, authenticated SDK ACK/release, normal File/Quit, retained exact app exits, registration retirement and reopen; four recorded controller/engine jobs STOPPED | [Production receipts](assets/2026-12-14-normal-production.json) |
| Ordinary person consent, test-owned same-Host adapter | UI selected Chat and approved exact public `https://example.com`, screenshots off; registered open/snapshot succeeded, screenshot refused before admission, close cleanup confirmed. UI revoked it, approved screenshots separately, and real native PNG/manifest reads succeeded. Final UI revoke prevented a new open from entering the action journal | [Nine tool/six native joins](assets/2026-12-14-normal-browser-journal.json), actual PNG (retained source asset `assets/2026-12-14-normal-browser.png`; binary excluded from extraction) |
| Host and native parent cleanup | Both page cleanup operations confirmed with `fixture:null`; capture native release `released`; final Host listener/page/native-page/native-capture counts all zero; retained parent confirmed app exit, registration retirement and two exact jobs STOPPED | Same journal export, plus task-private `normal-browser-normal-v7/evidence.json` |
| Bounded old-data restore | Old main `03922a2c5114433443b964cc5069cbe68e6b1d23` created a session/transcript; new normal Host read and changed its title, then quit normally. A verified 150-file backup, including WAL/SHM, was copied to a fresh directory; old Host reopened with original title and exact transcript hash | [Restore receipts](assets/2026-12-14-normal-data-restore.json) |

The ordinary consent proof used production frontend/native code with `acceptance:null`, no debug selector, no fixture grant and no injected native receipt. Its pinned test Engine uses actual `serve`, desktop plugins, registered tools, transactional journal/broker and native controls. It made 36 bounded synthetic adapter invocations and zero paid calls. It is **not the production Engine or a new model proof**. The production Engine was rebuilt afterward and independently passed the first row. The separately verified [genuine DeepSeek v2](2026-12-14-visible-deepseek-v2-verification.md) remains the real-model evidence; no additional paid calls were made.

PNG: 60,971 bytes, 636×760, SHA256 `4782efa09d31e7d4bf060d1c4c539ae7a860480d2dc1b20ffefd0df38c80f77b`. The stored manifest was read through `browser_capture_get`, and actual bytes/signature/hash were checked. No pixel-vision claim is made.

The sanitized journal export was recomputed from the closed task-only `normal-data-rollback/new-data-v7/agent.db`, opened read-only. It joins `session_tool_calls` to `browser_automation_records` using the trusted turn/call request hash and checks byte-exact `browserActionToolView` projections. Screenshot permission refusal, capture manifest read and revoked-open refusal each have no native action, for different explicit reasons. The earlier export accidentally serialized raw rows rather than its computed projection; that task-private file is not a sanitized asset and is not published here.

## Fixed production publication

`normal-production-final/publication.json`, `evidence.json`, `verified-app.exe` and its complete ten-file `closure/` are retained under the task work directory. App SHA256: `9f1a9686d739f9d1bec56a88a13c543ea5efed10c316852839de4f80985ce9a7`. Manifest and engine build identity are the source head above. The ordinary journey separately retains its test app/ten-file closure at `normal-browser-normal-v7/publication.json`.

The fixed supply prepares only `DesktopControllerEntry` and `ManagedDesktopEntry`, measured Bun/helper and their complete relative assets. `build.rs` embeds the descriptor; the default resource loader verifies retained files, native identities, ancestors and directory scope. Missing/replaced/reparse artifacts refuse. No runtime record, environment manifest, packed tier or arbitrary entry option supplies authority.

Normal provider custody has a separate closed role from acceptance. Only the fixed DeepSeek/OpenRouter environment references are looked up by the measured Rust outer after install proof; all downstream desktop/helper/controller/query environments are scrubbed. Only the exact verified engine receives available values after one-shot consumption. Missing references mean those models are unavailable, never a fake fallback. The mounted env-only secrets resolver/redactor has a separate actual Host canary; production startup receipts do not pretend to inspect resolved engine values. No real reference was read for these final normal proofs. Outer/engine OS environment memory remains live until exit; perfect erasure or same-user OS secrecy is not claimed.

## Quit correction and checks

The first restored production run at `3ca403e` passed its first Quit but lost the second immediate post-ACK Quit. `Tauri.ts` installed the request listener after awaiting the managed connection. Its retained wait expired and exact owned resources were force-stopped; that attempt remains failed, not a safe-stop proof.

`0250a069374e929454973df3e2807af814efc2f5`, followed by the shared-helper correction at the final source head, registers the listener before startup begins. A pending request waits for the actual connection, closes it, then invokes the existing authoritative native shutdown. Duplicate requests share one operation. Startup failure detaches its listener; native cleanup refusal remains rejected and leaves the listener available for an explicit retry. Public disposal detaches its listener. No forced timer manufactures success.

| State/event | Transition |
| --- | --- |
| Idle + Quit while starting | Quitting; await typed connected/failed startup result |
| Quitting + duplicate Quit | Return the same pending operation |
| Connection ready + successful native shutdown | Closed; detach once |
| Native refusal | Idle; retain listener and propagate refusal |
| Startup failure | Reject waiting request and startup; detach |

Five focused cases/13 assertions cover those boundaries. Root, app, app-test and app-script types pass; final guards pass 61 cases/91 assertions. The ordinary UI proof and production embedded builds passed. The first guard run caught duplicate `Promise.withResolvers`; it was replaced with existing `core/Async.deferred`, without an exception. An initial test fixture deadlocked by awaiting its rejection matcher before issuing the rejection; its exact process was stopped, ordering corrected, and the passing rerun used an external timeout. Earlier v1–v6 ordinary attempts remain recorded, including UIA selection/visibility/duplicate-label mistakes and the synthetic 30-call ceiling; the successful test uses a bounded 60-call ceiling. No failure is relabeled success. No command remains stale.

## Release extraction boundary

[Exact file and symbol inventory](assets/2026-12-14-normal-browser-source-inventory.json) supplies 50 tested file hashes and nine common primitive text/hashes. These are review anchors, **not permission to import whole mixed files or branch ancestry**. The extracted tree must rebuild and verify independently.

Baseline controller dependencies are native lifetime, current directory/lease proof, immutable pins, engine/controller query, actual desktop ACK and private observe/release. It imports no full Driver entry and performs no job dispatch. Shared `NativeManagedOwner` methods remain private native APIs, not registration of a Source workflow.

- Add only `SwapProcessOptions`/`runSwapProcess` plus their minimal imports to main's existing `SelfEditSwap.ts`; preserve its existing remainder. Do not copy current `realPorts`, `SwapIoProcess` or snapshot/placement workflow imports.
- `Lock.ts` needs `canonicalSelfEditPath` and its filesystem/path imports; preserve existing main lock behavior. New promotion/Source orchestration is not a browser prerequisite.
- `SwapFiles.ts` baseline needs only `assertSwapPath`, `assertSwapFile`, `assertSwapDirectory`, `swapDigest` and their minimal imports.
- API index needs exact private control schema/type and browser-bridge exports; no unrelated Source/job exports. Core needs the strict directory-derived deployment formatter and its public export.
- Keep full `DriverEntry`/Runtime/Discovery/Registration, Source/Runtime/storage manifests, execution/scan registration, Git/job effects and automatic source execution outside this release. Debug acceptance sources may remain compile support; they are not staged as normal entries or enabled by the default loader.

Backend consent `486033a` plus `9cd8ab0`/`14de353`, browser/native prerequisites and the shared Host/storage contracts remain required. Their owners' complete browser inventories complement this retained-parent inventory; selecting only the final C commits is insufficient.

## Local commands and eventual data handoff

From the repository root on Windows x64:

```text
bun run app:desktop:local:prepare
bun run app:desktop:local:build
bun run app:desktop:local:run
```

Build already runs fixed preparation. The run command uses the measured Rust outer, with no fixture selector or caller-provided installation record. Normal data ownership remains the existing app data directory; disposable tests used the existing explicit `AGENT_HARNESS_DATA_DIR` override. Session Admins approve origins/expiry and the separate screenshot checkbox in **Automation scripts → Browser consent**. Revocation prevents new admission; already-dispatched input cannot be undone and cleanup can remain pending.

Before a future authorized real-data replacement, confirm exact writers stopped and registration retired, retain the previous app and full resources, copy the complete data directory including SQLite WAL/SHM, and verify the stopped-writer copy before new writes. Unknown custody/integrity blocks upgrade. Rollback restores that verified snapshot with the prior approved Host into a fresh directory. R7 proves that bounded procedure, not old-Host compatibility with the modified new database, WebView profile rollback, a general migration matrix or live user-data acceptance.

No main merge, live user app restart/data inspection, installer/signing tier, security bypass, full SelfEdit workflow or additional paid model run occurred. Native actions use synthetic DOM events, do not provide trusted user activation or comprehensive network isolation, and arbitrary saved source execution remains unavailable.
