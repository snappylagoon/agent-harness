Status: Pending verification. All intended work is committed; main retains the usable baseline and dev holds the unaccepted integration checkpoint.

# Main and dev: what is built and what still needs proof

Checkpoint date: 2026-12-14. This report is the entry point for resuming the pending work. Component test passes and static reviews are recorded as component evidence; they do not establish that the consolidated dev application works.

## Branch policy

| Branch | Contents | Use |
| --- | --- | --- |
| `main` | Accepted baseline `03922a2c5114433443b964cc5069cbe68e6b1d23`, plus this checkpoint documentation | Usable code already accepted before the freeze. This checkpoint does not change its runtime code or restart the desktop. |
| `dev` | Main plus the complete pending browser, consent, native startup/provider, tenant/transaction, self-edit preparation/usage/Driver and discovery work, tests and reports | Development snapshot. Final build, type and installed-runtime acceptance remain incomplete. Do not deploy it or use live user data as a verification fixture. |

Only these two local branches remain. The 46 previous branch tips are preserved under `archive/2026-12-14/<old-branch-name>` tags. Their exact commits are in the [archive inventory](assets/2026-12-14-branch-archive.json). Existing worktree folders remain as clean detached snapshots; no worktree folder, private evidence directory or user data was deleted. Git history can recover any prior variant.

No remote is configured, and nothing was pushed. There was no new desktop launch, restart, model call or real credential read for this consolidation.

## What was committed

| Source | Frozen commit | Included work |
| --- | --- | --- |
| Self-edit lead | `e237791e055bd0c090fdc4df4d1450a2faa45634` | Source/Runtime/Driver adapters, exact usage, storage binding, prior-contract WIP and [Driver handoff](2026-12-14-self-edit-driver-dev-handoff.md) |
| Native owner | `a9df329958ee3a49d0b6d724ed927f4c812d6456` | Complete earlier browser source plus unverified private discovery bridge/contracts and [native handoff](2026-12-14-self-edit-native-dev-handoff.md) |
| Isolated browser extraction | `0c48f03650ee66876c4595a9a7aa563ef817d6e0` | Browser-only extraction, import mapping, build ownership corrections, failing tool-lookup control and [extraction handoff](2026-12-14-typed-browser-extraction-wip.md) |
| Preparation/usage owner | `16227db2780682da067cfbb8421b3e22bfa19210` | Preparation/recovery adapters, held-parent and terminal usage readers; retained through the lead history |

The dev working tree combines the fuller lead/native implementations with the extracted build corrections. Where extraction deliberately removed unfinished workflow dependencies, dev keeps the full pending workflow implementation. The separate browser-only candidate remains recoverable at its archive tag. Both source histories are retained; they are not interchangeable tested binaries.

Shared merge resolutions retain both handoff/index rows and required metadata exports. For overlapping process, swap, storage and Driver prerequisites, the fuller lead/native version is retained; the browser extraction supplies the newer build wrapper. Historical divergent browser/research histories are retained as ancestry, with unique investigation reports/probes copied into dev, rather than reinstalling superseded implementations over current code.

Source, tests, reviewed documentation and already-sanitized report assets are committed. Credentials, `.env`, databases, private raw exports, executable/build outputs, ignored logs and scratch directories are excluded. "Committed" does not mean these WIP implementations pass all checks.

## Evidence already obtained

| Requirement | Existing evidence | Limit |
| --- | --- | --- |
| Visible typed browser driven by DeepSeek | Genuine v2: 19 model calls, 20 tool calls, 15 native actions, explicit navigation, ordered FAIL to PASS, source correction, inspected real PNG and drained Host/native cleanup | Tested earlier feature source, not the final extracted or consolidated dev build; see [independent verification](2026-12-14-visible-deepseek-v2-verification.md) |
| Ordinary person consent | Grant/list/revoke API and translated UI, separate screenshot permission, controller/session/tenant binding; focused API, REST/UI, event and geometry evidence | Must remain correct in the final promoted composition; admitted input already in flight cannot be synchronously undone by revoke |
| Ordinary no-flag browser journey | Actual UI grants with screenshots off/on, denial, open/snapshot/capture/manifest/revoke; 9 registered calls, 6 native actions, real PNG, zero Host custody counts and exact parent/job cleanup | Synthetic registered-tool adapter, not model-driven; earlier normal test closure |
| Normal desktop lifecycle | Final earlier production source `37eacdeb`: two actual startup/SDK ACK/release/immediate Quit/reopen runs, retired registrations and four stopped jobs | Does not establish extracted/dev executable acceptance |
| Data backup and rollback | Old `03922a2` Host creates task data, new Host reads/writes, stopped-writer backup restored to a fresh directory, old Host reopens original transcript | Backup/restore proof on task data, not in-place schema downgrade or permission to mutate a user's live database |
| Browser extraction | Initial 300 focused tests / 916 assertions, 55 isolated UI cases / 166 assertions, workspace types and 61 guards; broader closure 97 / 284 | Receipts belong to specific earlier heads, not final WIP. Full `bun test` was not run. |
| Build timeout ownership | Six focused controls, actual Windows helper controls and static review through `ad1c279` resolve deadline false success, unbounded settlement and PID-only targeting | Later executable-lookup change and final matching build remain unproved |
| Self-edit accounting and orchestration | Exact decimal ledger readers and approval snapshot, lineage/settlement controls; scoped Source/Runtime/native receipt/release/publication reviews | Component and simulated-port evidence, not full installed self-edit acceptance |

See the [normal browser release source report](2026-12-14-normal-browser-release.md) for precise earlier source/artifact identities and historical failures.

## Work missing before browser promotion to main

1. **Fix the build's executable lookup.** `owned-release-build.log` at `ad1c279` failed because Tauri's `beforeBuildCommand` could not find `bun`. The fixed-PATHEXT attempt `7dec587` is unproven: the final `normal_tools` control still failed (6 passed, 1 failed). Diagnose command/environment propagation at its owner; keep child environments filtered and private STOP input separate.
2. **Verify the final build helper and source.** Review any post-`ad1c279` changes, pass normal/timeout/late-zero/tree-stop-failure/drain/tool-lookup controls, and run final root/workspace/app-test/app-script types, required guards, docs/generators and relevant isolated UI tests. Preserve exact commit-to-log mapping.
3. **Produce one matching build publication.** Prepare and compile from a clean immutable source commit; record the app and complete resource/runtime/helper/engine/controller/outer manifest hashes. Earlier failed builds may leave new resources beside an older executable. That combination is not a valid publication.
4. **Prove the extracted application lifecycle.** On fresh owned disposable data and synthetic credentials, run no-flag startup, actual native main profile/birth attestation, SDK ACK/release, immediate post-ACK Quit, retained process exit, exact registration retirement and reopen. Observe all exact recorded controller/engine jobs stopped. No fixture selector, forced kill or PID absence may substitute for successful normal shutdown.
5. **Verify browser consent/native capture on the promoted composition.** Reuse the actual person consent API/UI and same Host registered-tool path; prove screenshot denial/off, approved capture/on, manifest inspection, revoke refusal and complete Host/native cleanup. Keep synthetic and genuine-model evidence distinct. No further paid call is required merely to preserve this checkpoint.
6. **Promote only a complete feature.** Isolate the browser-only diff from main, preserving main's existing self-edit foundation and excluding unfinished installed Driver/Source execution. Review and verify that exact integrated tree before local merge. Signing, installer trust and other-platform availability remain separate from this Windows local/debug tier.

## Work missing before full self-edit can be called working

1. **Repair WIP type errors first.** Native discovery tests currently fail root TypeScript checking on nullable `env.redactor` and `Response.json()` values typed `unknown`. The native WIP's API types, final guards/build and independent composition review were not completed.
2. **Install actual native execution authority.** Bind the retained Driver role plus immutable configuration and complete Source/Runtime/storage manifests, runtime/entries/companions, Git/policy and actual directory/data identity. Normal startup remains explicitly `bootstrap_only`; do not activate jobs from a missing/legacy registration.
3. **Finish private discovery.** The Host metadata bridge exists, but native capability issuance, per-request/item current-owner assertions, scope revocation, engine registration/environment insertion and Driver transport are absent. Prove tenant/deployment-filtered fresh scans, raw cursor pagination, startup replay/gaps, cancellation/backpressure/cleanup and refusal of ordinary credentials using the existing transactional StoredBus.
4. **Fix the immutable policy/job-local path contradiction.** The installed config points at global policy bytes while Worker checks require job-local paths. Implement the agreed separate job-local policy reference with the same registered digest and exact byte copy, then update producers, Worker/history readers and tests. Do not rewrite installed config per job or loosen path checks.
5. **Complete prior-engine authority.** `PriorContract.ts` is structural WIP only. Native pre-BEGIN capture and post-BEGIN unchanged assertion must bind actual original engine birth/build/closure/offer/ACK/released-open, held directory/data identity and exact BEGIN2/controller/job/attempt facts. Missing/changed/stopped/ambiguous facts refuse. Do not reoffer or adopt historical generations to make cancelled unchanged admission pass.
6. **Finish real production composition and recovery.** Bind the Driver factory, canonical read, Source dispatch, swap/cancel, snapshot/rollback, catch-up and recovery to the actual registered/native ports. Prove crash/restart/retention-gap behavior, unknown-completion refusal and recovery across the supported owner lifecycle. Existing same-live-owner history tests do not establish cold installed recovery.
7. **Obtain positive desktop end-to-end proof.** Actual `commit_runtime`, all-consumer native stop, saved current desktop ACK, serialized admission release and final publication must succeed together. Current release/publication tests are metadata/decision proofs and negative native controls.
8. **Prove final exact lifetime cost.** Link the accepted settled canonical ledger result through the actual Runtime/native receipt chain, stop/close, release and terminal publication. Incomplete/unpriced/unavailable accounting must never become zero or a partial priced success.
9. **Run final feature acceptance and review.** Collect required checks and actual disposable installed happy/cancel/refuse/recovery/rollback cases on one immutable integrated source/closure. Only then promote the complete self-edit feature to main.

## Failures and cleanup retained

Consolidation checks on the final pending source were collected in `.tmp/dev-consolidation-checks/`: docs check passed for 61 files, while root types failed in 14 seconds on the known discovery-test null/unknown values and unresolved `@agent-harness/playwright-runner`. `EnsureWorkspace.ts` attempted `bun install` (exit 0) but still reported that new workspace package unlinked. Full workspace types, guards, build and runtime were not claimed for this consolidated tree. A duplicated import/function produced by automatic merging of `Lock.ts` was removed by restoring the exact lead-owned module at `e237791`; the repeat check has no remaining duplicate-definition errors. These checks did not go stale.

The original cold Rust stage exceeded its 240-second deadline and left Cargo descendants; that historical failure is preserved. Later helper controls exercise expected STALE branches. The final build still has the executable-lookup failure. Combined Happy DOM tests interfered with global registrations, so the recorded successful UI checks used isolated processes. Earlier genuine-model v1 omitted explicit navigate and remains failed even though genuine v2 passed.

All three active implementation owners froze their edits and collected their owned command results. No new application was launched for the freeze. This is not a global operating-system process absence claim.

One lead scratch directory, `.work-self-edit/tmp-380ec884-30016` in the old lead worktree, remains unconfirmed after EBUSY. Automatic approval review rejected its removal as "blocked by policy"; the action was not retried. The exact failure and subsequent successful, separate storage-fixture teardown are recorded in the Driver handoff. Do not delete unrelated scratch or infer safe shutdown from a missing PID.

## Resume sequence

Use `main` for the accepted baseline. Use `dev` to resume work. Read this report, the three frozen handoffs and their archive commits before changing authority or reconstructing a browser-only release candidate. Keep both branches committed; future pending work stays on dev until its complete observable feature has the proof listed above. No automatic application restart is part of this checkpoint.
