Status: Implementation in progress from reviewed main 074d04c on 2026-12-13; on dev the job reducer/API/CLI (S1), preparation (S2), session binding (S3), Source/integration/proof pipeline (S4), supervisor primitives with startup recovery, Driver composition, discovery transport, prior-engine ports and the per-job policy copy are built and tested with injected ports; managed execution stays disabled and native registration, capability issuance, Rust/Tauri compilation, real Windows crash/rollback proofs and installed acceptance remain pending gates.

# Complete local self-edit implementation plan

## 1. Problem Summary

- Scope: authorized local self-edit request → isolated workspace/env → builder commit → review/integration proof → local-base merge → surviving supervisor → restart continuity → verified health or safe rollback.
- Evidence: [owner investigation](investigations/2026-12-13-self-edit-lifecycle.md); existing [partial design](SELF_EDIT_CORE_PLAN.md).
- Decisions: one durable job reducer, one active deployment writer, captured local base, final-commit proof, supervisor-owned managed engine, separate source/runtime outcomes.
- Standing authorization: capture the authorized worktree, required env copy, local merge and restart scope once; preserve it across retries and checkpoints, and reuse applicable existing permission/policy decisions.
- Approval boundary: request human confirmation only when an actual existing policy requires it or the action expands beyond the authorized scope; review, evidence/currentness and supervisor gates run automatically within scope, without a new confirmation at every review, promotion or restart checkpoint.
- Full-shell updater: preserve its existing separate approval policy; local engine restart authorization does not widen that policy.
- Execution scope: capture a named `trusted_same_user` or `enforced_loopback` mode and exact bounded command manifest. Trusted repository build/test/candidate execution can use existing standing Full access authority, with explicit parent restrictions retained; it does not claim network/OS confinement. Enforced-loopback mode requires a proven boundary and remains unavailable without one. Preparation Git callbacks remain disallowed before either execution boundary.
- Exclusions: remote creation/push; user database mutation during this research; automatic irreversible schema migration; arbitrary shell sandbox guarantees; prompt changes in initial slices.

| Question / gate | Default / dependent slice |
| --- | --- |
| Exact required secret inputs | Explicit configured `.env` source plus permitted variable-name manifest; no wildcard `.env.*`; S2 refuses unresolved requirements |
| Supported storage backend | Local SQLite/libSQL file with proven cold snapshot and compatible schema; S6 blocks unsupported provider |
| Full shell replacement | T4 remains user-gated separate path; external signed installer/relaunch recovery proof before automation |
| Run budgets/toolchain/live credentials | Capture authorized command manifest, target, total deadline and cost cap at request; no guessed paid model runs |

## 2. Current Flow Graph

```mermaid
flowchart LR
  A[Project command] --> B[ProjectWorkspaceService / addWorktree]
  C[Delegate tool] --> D[Child inherits workspace / journaled turn]
  B -. manual binding .-> D
  D --> E[CandidateRegistry / targeted tests / local commit]
  E --> F[Proof / Policy / Approval helpers]
  F -. missing job and merge owner .-> G[Swap CLI / realPorts]
  G --> H[Drain / stop / versioned binary / health]
  H --> I[Endpoint file]
  I -. missing bridge .-> J[App Swap endpoint ref]
  K[App SidecarManager] --> L[Independent spawn path]
```

- Evidence anchors: investigation ownership table; no claim that dashed edges currently work.

## 3. Expected Behaviour & Flow Graph

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> preparing: request_validated
  preparing --> editing: workspace_ready
  editing --> verifying: candidate_committed
  verifying --> reviewing: gates_passed
  reviewing --> integrating: review_accepted
  integrating --> proving: integration_committed
  proving --> awaiting_promotion: final_proof_accepted
  awaiting_promotion --> integrating: base_advanced
  awaiting_promotion --> promoting: promotion_authorized
  promoting --> handoff: base_fast_forwarded
  handoff --> draining: supervisor_accepted
  draining --> activating: old_exit_and_snapshot_verified
  activating --> checking: new_engine_started
  checking --> completed: health_and_rebind_accepted
  checking --> rolling_back: failed_or_stale
  activating --> rolling_back: failed_or_cancelled
  draining --> rolling_back: failed_or_cancelled
  rolling_back --> rolled_back: old_health_and_rebind_accepted
  rolling_back --> recovery_required: rollback_failed
```

### Requirements

| ID | Rule | Observable acceptance proof |
| --- | --- | --- |
| R1 | Capture caller/session/issue, canonical common Git dir, base checkout/ref/SHA, deployed build/artifact, request ID and standing worktree/env/local merge/restart authorization scope once; reuse existing permission/policy decisions | Repeated request returns same job; in-scope review/promotion/restart needs no repeated human confirmation unless existing policy requires it; scope expansion requests approval; no remote required; detached/unknown target refused before effects |
| R2 | Create job-owned worktree/branch at captured SHA; secure-copy explicitly required `.env` through trusted adapter | Main checkout unchanged; destination ignored/untracked; ACL/no-follow and failure-cleanup proofs; no values in transcript/log/report |
| R3 | Execute bounded builder run in job workspace with narrowed tools and independent review | Child binding points to workspace before first tool; paths/permissions tested; stopped builder cannot promote |
| R4 | Build/review/test clean candidate and final integration commit; evidence pins exact base/candidate/merge/tree/artifact/attempt | Dirty or changed artifact/SHA invalidates proof; failed, skipped, expired or stale gates cannot authorize promotion |
| R5 | Serialize local promotion and check dirty/base identity immediately before FF of captured base | Two jobs cannot both commit from same lease generation; advanced base re-integrates/retests; conflict leaves base untouched |
| R6 | Persist supervisor acceptance outside engine lifetime before drain; supervisor solely owns managed replacement | Kill engine/session/page and prove supervisor survives; one engine owns data/endpoint; no ordinary process tool acts as supervisor |
| R7 | Freeze writers, verify exit, snapshot consistent storage, preflight final state, launch immutable versioned artifact | No concurrent old/new DB writers; backend/schema unsupported blocks; old EXE never overwritten; all steps bounded |
| R8 | Verify exact build, authenticated RPC, durable session continuity, endpoint generation and client replay/ACK before success | Wrong build/worker/generation rejected; same session and approval history readable; one durable result after reconnect and event replay |
| R9 | Reconcile every effect after crash; retry/cancel preserve single ownership and do not duplicate merge or tool effects | Crash table covers intent/result windows; duplicate requests/events and PID reuse cannot spawn/promote twice |
| R10 | Roll back runtime safely; retain source history and explicit source/runtime outcome | Old artifact health/auth/rebind verified; no destructive reset; restore DB only with compatible write boundary; failed rollback shows recovery_required |
| R11 | Publish committed lifecycle facts through existing transactional bus and existing UI invalidation | Rolled-back DB transaction emits no visible event; replay is deduplicated by event ID/job revision; UI resync after gap |
| R12 | Preserve tier-specific deployment/security gates | API engine, UI bundle and signed desktop shell each have real native acceptance evidence; changed guarded prompt text requires benchmark evidence before edit |

### State, Event and Transition Contract

- Proposed `SelfEditPhase` / `SelfEditEventKind`: existing `as const` pattern; snake_case wire values, camelCase record fields, PascalCase TypeScript types.
- Proposed `SelfEditJob` discriminated union: common identity/revision plus phase-specific payload; `nextSelfEditState(job, event)` exhaustively owns synchronous transitions.
- Common identity: `jobId`, `requestId`, `tenant`, `callerId`, `sessionId`, `issueId`, `repoIdentity`, `baseRef`, `capturedBaseSha`, `deploymentId`, `attempt`, `revision`, `deadline`.
- Phase payloads: preparing(workspace reservation); editing(workspace receipt + child ID); verifying(candidate SHA + gate run); integrating(base snapshot + candidate); proving(merge SHA/tree + artifact digest + proof); awaiting_promotion(proof + review + scoped authorization); handoff(source merge receipt + supervisor intent); draining/activating/checking(supervisor receipt + prior deployment + backup + owned process identity); terminal(sanitized source/runtime outcomes and retained recovery paths).
- Commands request effects; past-tense events record facts; effect runner consumes durable commands and returns typed event payloads.
- Event envelope: `eventId`, `jobId`, `attempt`, `expectedRevision`, `leaseGeneration`, `kind`, matching typed payload; mismatched attempt/revision/generation is rejected as stale without state change.

| From | Accepted event | Guard | Next / effect |
| --- | --- | --- | --- |
| requested | request_validated | Authorized local ref and deployment identity captured | preparing / reserve workspace |
| preparing | workspace_ready | Job marker, exact initial SHA, safe env receipt, isolated storage configuration | editing / persist child binding, run builder |
| editing | candidate_committed | Child finished successfully; clean pinned commit; no secret tracked | verifying / targeted gates and candidate |
| verifying | gates_passed | Required fresh gates all pass within budget | reviewing / read-only reviewer |
| reviewing | review_accepted | Findings resolved or accepted by authorized owner for exact candidate | integrating / detached merge trial |
| reviewing | changes_requested | Findings reference same attempt | editing / invalidate affected evidence |
| integrating | integration_committed | Merge is descendant of captured/current integration base; conflict-free | proving / final merge gates, review, build and digest |
| integrating | merge_conflicted | Trial merge only | blocked / keep conflict paths; base untouched |
| proving | final_proof_accepted | All R4 evidence exact, current and complete | awaiting_promotion / automatically evaluate standing authorization and existing policy; approval card only when required |
| awaiting_promotion | base_advanced | Same target ref; new SHA recorded | integrating / increment attempt, invalidate proof/review/artifact and any artifact-specific decision; retain standing scope authorization |
| awaiting_promotion | promotion_authorized | Proof unexpired, standing scope covers action, applicable policy decisions current; repo + deployment leases acquired | promoting / automatically check clean base, FF tested merge; no extra confirmation absent policy requirement or scope expansion |
| promoting | base_fast_forwarded | Observed ref/HEAD/index equals final merge; durable receipt | handoff / durable supervisor submission |
| handoff | supervisor_accepted | Matching job/attempt/artifact/lease and survival receipt | draining / publish restart, stop accepting new work |
| draining | old_exit_and_snapshot_verified | No old process/writers; final consistent snapshot/preflight | activating / atomic versioned activation intent |
| activating | new_engine_started | Verified artifact, owned PID + birth identity, listening generation | checking / bounded exact health and continuity |
| checking | health_and_rebind_accepted | Auth RPC, expected build/worker, session read, client ACK and bounded soak pass | completed / release lease, retain last-known-good |
| draining, activating, checking | failed_or_stale, cancel_requested | Supervisor owns recovery once drain begins | rolling_back / stop only owned new process; restore runtime |
| rolling_back | old_health_and_rebind_accepted | Old artifact/database policy and endpoint ACK verified | rolled_back / notify explicit source/runtime split |
| rolling_back | rollback_failed | Any safety/health proof unavailable | recovery_required / retain ownership fence and evidence |
| Pre-drain nonterminal | step_failed, deadline_expired | Step-specific failure with receipt | blocked / cancel owned effects, preserve work; sourceMerged recorded if applicable |
| Pre-drain nonterminal | cancel_requested | First cancel request ID wins | cancelling / stop owned child/candidate, wait confirmed exit, remove owned secrets |
| cancelling | cancellation_verified | No remaining owned writers/processes | cancelled / retain branch/evidence according to retention policy |
| blocked | retry_requested | Cause resolved, permitted budget, no unfenced old runner | Last safe checkpoint / increment attempt; invalidate downstream proof |
| Any nonterminal | recovery_requested | Durable owner reacquired; reconcile observed effects first | Reconciled phase or recovery_required; never blindly repeat effect |
| Terminal | duplicate result/cancel/request | Same request/effect ID | Same terminal result; explicit new work gets new job ID |

- All unlisted transitions: typed refusal; no side effects.
- Review rejection and gate failure remain visible; absence of findings, missing review result or timeout never counts as acceptance.
- Before drain cancellation may leave a committed source merge; terminal outcome includes `sourceMerged: true` and no runtime promotion.

### Invariants and Failure Policy

| Boundary | Invariant / recovery rule |
| --- | --- |
| Base capture | Explicit local `refs/heads/...`; clean index/tracked/untracked status; reject active merge/rebase/cherry-pick, detached target, ambiguous repo or changed checkout identity |
| Dirty base | Block initially and at promotion; never stash, clean, reset, auto-commit or discard user files; resume only after owner resolves dirt |
| Concurrent jobs | Parallel editing allowed; canonical common-dir repository lease plus deployment-data lease serialize promotion through restart/rollback; absolute golden lock excludes golden run; fixed lock order prevents deadlock |
| Lock safety | Owner identity includes job, process creation identity and generation; heartbeat timeout triggers stale status, not proof of death; release by matching owner; unknown liveness blocks takeover |
| Base advance | Refresh integration snapshot without changing target branch; merge trial in detached worktree, then fresh final-commit proof/review and automatic authorization/policy evaluation; preserve standing scope, refresh artifact-specific decisions only as existing policy requires; bounded retry budget |
| Base FF | Recheck captured branch checkout/cleanliness and expected SHA under lease; normal `git merge --ff-only <testedMergeSha>` in base checkout; verify resulting index/tree/ref; do not `update-ref` checked-out branch behind index |
| Uncooperative editor | Harness lease cannot stop arbitrary user/git writers; require checkout quiescence and detect changes; uncertain or partially applied Git result enters reconciliation, never retry/reset blindly |
| Conflicts | Trial conflicts retained for builder/human resolution in integration workspace; no real-base merge conflict; resolved commit receives fresh proof and review |
| Evidence | Proof includes gate command/exit/duration/toolchain, base/candidate/merge/tree SHA, artifact digest, candidate build ID, review findings, policy hash, expiry and attempt; edited gate manifest invalidates proof and affected artifact-specific decisions, not standing scope; reevaluate existing policy automatically and ask only when required |
| Staleness | Per-command and total deadlines, elapsed progress every ≤60s; unchanged log for 120s → `STALE: step`, cancel owned process tree, retain failure; no wait on absent file without finite deadline |
| Git history rollback | Runtime failure does not erase merged history; optional tested corrective revert atop current base, never force move/reset; report retained source SHA and failed deployment distinctly |
| Storage rollback | Freeze all writers through final snapshot, preflight and probation; new engine remains in maintenance/admission-gated mode until accepted; restoring snapshot after new user writes is forbidden without explicit recovery/data-loss decision |
| Native rollback | Stop and confirm new process exit before restore/start old; unique artifacts retained; exact old build and authenticated RPC checked; inability to confirm old or new exit → recovery_required |
| Event continuity | Publish state and bus fact in one existing UoW transaction; `EventType` constants own strings; no sibling feature mutation or per-component subscription |
| Restart continuity | Same session/project/workspace/child/approval IDs and bus cursor retained; old active turns settle via existing drain/recovery; job resumes from checkpoint, never promises resumption of killed JS stack |
| Previous worker | Only pass proven stopped worker identity to startup recovery; never sweep a live old worker; deliver cancelled/lost outcomes once |
| Cleanup | Only canonical job-owned paths/process identities; remove secret copy on success/cancel/failure once users stopped; failed cleanup is visible; no force-delete active worktree; keep unmerged branches, proof and rollback artifacts |

### Secret Provisioning Protocol

| Step | Trusted owner action | Acceptance |
| --- | --- | --- |
| 1 | Resolve explicit source `.env` and job destination under canonical roots; require regular file, reject symlink/junction/reparse traversal and tracked env | Names, source identity and permissions only in audit; no file content read by model/research tools |
| 2 | Create restricted job directory before secret content; Windows DACL for current authorized user and required system/service identity; POSIX directory 0700/file 0600 | Effective permissions checked; Windows ACL backend fails closed if unavailable |
| 3 | Open source without link-following, validate handle identity; create new destination exclusively; copy opaque bytes internally | No shell echo, argv values, JSON secret fields, values/hash/preview in report; existing destination reused only with trusted receipt, otherwise blocked |
| 4 | Verify exact copy internally and permission/ignore status; persist only names and copy receipt; atomic publish within restricted directory | Source unchanged; no Git blob/staged `.env`; injected crash leaves no public partial file |
| 5 | Run frozen dependency install/build with explicit sanitized environment and working directory; disable default Bun env loading with `--no-env-file` and use trusted allowlisted injection; separately control Vite/other loaders | Candidate uses temp storage/fake provider unless separately authorized; enforce the captured network mode, never label trusted same-user execution loopback-confined; test malicious live-storage settings using synthetic fixture |
| 6 | Permit only configured credential names to required child operations; route output through sensitive-output protection; never offer `.env` through read/log tools | Synthetic canary never appears in tool response/log/trace/errors; leaked output stops run and is quarantined |
| 7 | Stop consumers before unlinking owned copy; retry interrupted cleanup using receipt | No deletion of source; secure erasure on SSD/backups not claimed; synced folder exposure must be evaluated before enabling |

- Required `.env` authorizes necessary local exposure to the candidate process; same-user unrestricted code cannot be made unable to read it by chmod/DACL alone.
- Real confidentiality against hostile candidate code requires a separately scoped OS identity/sandbox and network policy; otherwise automation must explicitly disclose and gate that residual trust boundary.
- Never copy user databases, master-key files, cloud credential directories or signing keys as setup shortcuts.

### Supervisor and Crash-Reconciliation Contract

| Durable checkpoint | Reconciliation / idempotency proof |
| --- | --- |
| Request accepted, workspace not recorded | Discover only job-marked exact branch/path/initial SHA; complete or quarantine partial preparation |
| Commit exists, agent response lost | Match job-owned branch and exact candidate receipt; never rerun edit tool automatically |
| Integration/FF intent persisted, result missing | Read base ancestry/HEAD/index and tested merge SHA; already equals tested commit → record completion; different/dirty → block |
| Source merged, supervisor not accepted | Leave live engine running; retry same supervisor request ID after querying receipt; cancellation reports source merged/runtime unchanged |
| Supervisor accepted, engine dies | Recovery owned by external launcher/supervisor; restricted IPC receipt survives; one deployment fence remains authoritative |
| Drain requested, completion missing | Inspect old PID + creation identity + data lock; do not infer stopped from unreachable health or timed-out RPC |
| Snapshot or binary copy interrupted | Temp path + durable intent, digest/manifest verify and atomic publish; partial artifact never activated |
| New process spawned before endpoint journal | Process birth identity/job marker and supervisor process handle reconcile; journal command intent before spawn, receipt immediately after; unknown orphan → block second writer until fenced/stopped |
| Pointer changed, publication missing | Read validated generation/digest; health-check actual owner; finish or restore prior pointer, never independently spawn from app event |
| Checking ACK lost / duplicate event | Query same generation via IPC; idempotent ACK and publication; authenticate new token using IPC reference, never serialized job credentials |
| Supervisor or OS crashes | Startup trusted launcher acquires deployment lease and scans durable journal before app starts engine; resumes safe checkpoint/rollback; corrupt/torn journal quarantined and fails closed |
| Rollback interrupted | Stop any owned candidate, verify snapshot compatibility and prior artifact, restore once; persist rollback result before releasing fence |

- Stable supervisor installed outside candidate worktrees; add its source, launcher, journal/IPC permission policy and recovery executable to the existing protected-path owner; deployment code cannot modify supervisor/policy/recovery binary under automatic self-edit authority.
- Managed mode: supervisor is sole spawner and stdin owner; app existing `SidecarManager` delegates status/shutdown to supervisor and rebinds through `Swap.provide`; unmanaged path retains existing behavior.
- Durable external store: append/checksummed intent/result journal or atomic replaced versioned state with flush; ACL restricted; monotonic revision; no secret values; engine DB keeps sanitized projection/outbox only.
- IPC transports credential references via restricted channel; tokens refreshed per engine generation; no `--old-token` or plaintext endpoint-token log/result.

## 4. Key Changes

| Slice / owner (new files marked proposed) | Rules / responsibility | Proof required |
| --- | --- | --- |
| S1: proposed `packages/core/src/selfedit/State.ts`; `packages/sessions/src/records/SelfEditJob.ts`, `repositories/SelfEditJobs.ts`; storage entity/repository in existing Mikro ORM owner | R1, R9, R11; pure union/reducer, idempotency, job persistence, transactional events; `event-bus/src/Types.ts` owns new event names | Table-driven transition tests; invalid/stale transitions no writes; transaction rollback publishes nothing; duplicate request returns job |
| S1 entrypoint: proposed `packages/host/src/methods/SelfEdit.ts`; protocol `src/methods/SelfEdit.ts`, API Bindings and CLI command owners | R1, R11; authorized create/status/cancel/retry contract, snake_case wire; standing scope and existing decisions use existing permission owner | Access matrix and wire conversion tests; in-scope checkpoints/retry reuse authorization, actual policy requirement or scope expansion asks; explicit target/ref; no push capability; browser-safe contracts |
| S2: `ProjectWorkspaces.ts`, `plugin-projects/Worktrees.ts`, proposed `scripts/selfedit/Prepare.ts` trusted adapter | R2; base capture, owned workspace + env receipts, dependencies and isolation manifest | Temp repo fixture including no remotes, path/reparse/ACL/dirty cases; synthetic `.env` only; no live values |
| S3: `SessionSubAgents.ts`, host ProjectBinding/session permission owners, proposed `sessions/src/services/SelfEditRuns.ts` | R3; explicit workspace binding, builder issue/session ownership, cancellation and scoped reviewer | Existing `SubAgentProject`/`WorkspaceFolders` helpers; first tool uses job root; cancellation confirms child exit; narrowing and protected-path cases |
| S4: proposed `scripts/selfedit/Integrate.ts`; existing Proof/Policy/Approval/LogReview and BuildSidecar | R4, R5; merge trial, final evidence, local FF, common-dir locks | Temp Git graph fixtures: clean/no-remote, dirty, base advance, conflict, concurrent requests, interrupted FF; artifact tamper, stale proof, review rejection |
| S5: proposed `scripts/selfedit/Supervisor.ts` and trusted native launcher `apps/agent-harness-app/src-tauri/src/supervisor.rs`; existing Swap/SelfEditSwap | R6, R9; external lifetime, fenced ownership, secure IPC, durable effect journal | Compile native code; real Windows process tree test: engine kill/drain/page close do not kill supervisor; duplicate handoff yields one writer; torn journal and PID-reuse tests |
| S6: existing API Preflight and storage adapter owners; Swap realPorts; Binaries | R7, R10; consistent backup, bounded fetch/spawn/Git, immutable placement, maintenance startup and safe restore | Disposable DB with WAL/writes; integrity + last acknowledged commit proof; old/new writer exclusion; incompatible/non-file backend refused; real Windows crash and antivirus timing |
| S7: app native Tauri/sidecar Manager, connection Swap/Boot and existing bus invalidation owner | R8, R11; managed supervisor bridge, endpoint ACK, session resume/status | Existing `tests/app/Swap.test.ts`, `BusRefresh.test.ts`, `BootState.test.ts`, plus real WebView: same session ID, history/approval read, reconnect cursor and one result card |
| S8: WebBundle, ShellUpdate, native updater/capability owners; `docs/SELF_EDIT.md` | R12; tier classification, gated native updates, documentation after evidence | API-only restart gate; UI asset/reload/IPC gate; signed Windows shell N→N+1 and bad-signature gate; external installer crash/relaunch rollback proof |

## 5. Implementation Steps

- [ ] S1 — implement job contract/reducer, repository/UoW projection, create/status/cancel/retry vertical API/CLI slice; add table-driven transition/access/idempotency tests. Built on dev (core `selfedit/State.ts`, job repo/service, host methods, CLI; tests tests/core, tests/api, tests/cli SelfEdit*); left unticked until the final integrated run.
- [ ] S2 after S1 — implement trusted owned-workspace provisioning and synthetic-env copy/cleanup slice; prove no-remotes/dirty-base, NTFS ACL and storage isolation before enabling real secrets. Built in `packages/sessions/src/selfedit` (Prepare, SecretFiles, Windows tools); enabling real secrets and the final integrated run remain pending.
- [ ] S3 after S2 — bind builder/reviewer sessions to explicit job workspace through existing session owner; prove first-call placement, permissions, issue lifecycle and cancellation. Built (`Bindings.ts`, `Runs.ts`); integrated run pending.
- [ ] S4 after S3 — integrate final-commit verification and local promotion adapter; prove adversarial base advance, dirty/unknown writers, review invalidation, lease contention, conflict and interrupted FF; never touch a real base in acceptance fixtures. Built in `scripts/selfedit` (Source, Integrate, Review, Proof, Policy, Approval, Lock, SourceWorker with the per-job same-digest policy copy `DriverPolicyCopy.ts`); not run against a real base.
- [ ] S5 after S1 — implement external supervisor and trusted launcher behind managed-mode feature gate; prove survival, IPC secrecy, duplicate request and crash reconciliation on Windows before wiring drain. Partly built: Supervisor, journal, contract, launcher primitives, startup recovery (`SupervisorRecovery.ts`) and `Reconcile.ts`, tested with injected ports; gated by MANAGED_SUPERVISOR_ENABLED=false; Windows survival/IPC/crash proofs not done, Rust/Tauri not compiled.
- [ ] S6 after S4/S5 — harden Swap/realPorts and storage snapshots, maintenance/admission gate and rollback; use disposable data/programs only until all failure windows pass. Partly built: Swap, SwapFiles, DriverSwapIo, prior-engine ports (`runSwapWithPrior`); the actual BEGIN prior capture, installed rollback and failure-window proofs are pending.
- [ ] S7 after S5/S6 — wire app endpoint/ACK and durable result projection; verify real native session continuity and event replay; remove competing managed spawn path. Partly built: Driver, DriverDiscovery, `DriverTransport.ts` (loopback scan/replay), `DriverCapability.ts` contract, `DriverComposition.ts` (refuses without native adapters); native capability issuance, registration, endpoint ACK and real session continuity pending; the Host bridge is not installed by Serve.
- [ ] S8 after S7 — validate separate deployment tiers; require explicit authorized environment for real app activation and signing secrets; document built behavior and update spec status. Not done: no tier validation or real activation; `docs/SELF_EDIT.md` describes the built behavior.
- [ ] Integration — run focused Bun tests with supported default per-test named output through a bounded progress/log runner, `bun run test:guards`, relevant typechecks and `bun run docs:check`; only one full `bun test` at a time when required by integration scope.
- [ ] Verification execution — bounded runner preserves Bun's default per-test named output; all long commands background to job-named logs; internal deadlines, elapsed step progress, 30–60s tails, 120s no-growth stale detection; clean only owned temporary processes/containers/workspaces.
- [ ] Guarded text — before any later prompt/tool-description/meter/fixed-note edit, add benchmark report in `docs/specs/reports/`, update evidence-gate row with report/hash, then run guards; this proposal requires no such edit.
- [ ] Coordinator — index the two research specs; worker does not edit shared `docs/specs/README.md`.
- [ ] Limitations — no implemented flow or native/runtime acceptance yet; unsupported providers and irreversible data migrations remain blocked; arbitrary same-user shell isolation requires separate OS work; no remote push authorization.
