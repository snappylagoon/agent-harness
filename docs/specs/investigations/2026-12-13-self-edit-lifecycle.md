Status: Investigated at main 074d04cbbdbbc07930cb19e4006827a6c39a7c3e; proposal only; no runtime validation or activation.

# Local self-edit lifecycle investigation

## Problem Summary

- Scope: local worktree creation, required `.env` provisioning, agent edit/test/commit, review, captured-base merge, surviving restart supervisor, health, recovery and rollback.
- Placement: this Windows machine; coordinator requested local placement.
- Evidence boundary: source and Git metadata; no secret values, user database, runtime changes, merge, restart or feature implementation.
- Deliverables: this investigation; [implementation plan](../SELF_EDIT_LIFECYCLE_PLAN.md); ignored `work/self-edit-design/report.md`.
- Supersession: complements `SELF_EDIT_CORE_PLAN.md`; identifies missing integration and safety seams in the existing partial implementation.

| Observation | Evidence / implication |
| --- | --- |
| Research branch `self-edit-design` starts at requested commit | `git rev-parse HEAD`: 074d04cbbdbbc07930cb19e4006827a6c39a7c3e before research commits |
| Local base `refs/heads/main` has a checked-out working tree | `git worktree list --porcelain`: `C:/Users/PC/Documents/GitHub/agent-harness`; clean tracked/untracked status at inspection time only |
| No remotes | `git remote -v`: empty; `origin` is not a base alias, and remote authorization is absent |
| `.env` and `work/` are ignored | root `.gitignore:3`, `.gitignore:15`; `git check-ignore` confirms both target names |
| Worker `.env` not present in metadata probe | `Get-Item .env` returned no item; no inference about the main checkout's credentials |
| Existing docs describe incomplete and unverified promotion | `docs/SELF_EDIT.md`, “Unverified” and “Not built”; source inspection below is authoritative for implementation gaps |

## Current Flow Graph

```mermaid
flowchart TD
  A[Project workspace command] --> B[host methods/Projects: admin project access]
  B --> C[sessions ProjectWorkspaceService.create]
  C --> D[plugin-projects addWorktree: optional base]
  D --> E[workspaces/name/repo; optional setup hook]
  F[Delegate tool] --> G[AiDelegateRuntime background job]
  G --> H[SessionDelegateRunner child session]
  H --> I[Inherits parent project AND workspace]
  I --> J[ProjectBindings session folders and checkout guard]
  J --> K[Agent edits and invokes tools]
  K --> L[CandidateRegistry: temp DB/token/key, local endpoint]
  L --> M[Candidate tests and local commit by agent]
  M --> N[SelfEditProof; Policy; Approval; Lock helpers]
  N -. missing durable job and merge owner .-> O[SelfEditSwap CLI]
  O --> P[Swap: tag, file-copy backup, preflight, drain, stop, place, spawn, health]
  P --> Q[sidecar-endpoint.json]
  Q -. missing native bridge .-> R[App endpoint ref]
  S[Tauri page SidecarManager] --> T[Owns another spawn/restart path]
```

## Reusable Owners and Missing Seams

| Area | Observed owner and anchor | Reuse | Missing seam / risk |
| --- | --- | --- | --- |
| Projects/workspaces | `packages/host/src/methods/Projects.ts:110`; `packages/sessions/src/services/ProjectWorkspaces.ts`, `ProjectWorkspaceService.create/createWorktree` | Project authorization, task folder containment, worktree registration and setup-hook refusal | No self-edit job, captured immutable base, secure setup transaction or durable receipt for partial creation |
| Git primitives | `packages/plugin-projects/src/Worktrees.ts:131`, `addWorktree`; `Git.ts:27`, `runGit` | Git argv runner, 120s default timeout, worktree list/status and branch sanitation | Existing branch/path match can resume without HEAD validation; no compare-base merge/review/ref lease; cleanup's `--remotes` reachability is unsuitable as local promotion proof |
| Delegation | `packages/agent/src/Delegates.ts:296`, `startJob`; `packages/sessions/src/services/SessionSubAgents.ts:110`, `SessionDelegateRunner` | Persisted child history, budgets, issue linkage, approval escalation, cancellation | Child inherits parent's workspace (`:186`); self-edit requires an explicit job-owned workspace binding before tool execution; core-builder is not an orchestrator delegate |
| Session context | `packages/host/src/ProjectBinding.ts:69`, `loadBinding`; `:172`, `sessionCheckouts` | Resolves task worktree and denies direct linked-checkout use in bash | Context/deny matching is not filesystem/process isolation; computed shell paths and build scripts can bypass text checks |
| Permissions | `packages/agent/src/tools/Permissions.ts:111`, narrowing; `packages/host/src/BuiltinHooks.ts:179`, `MAIN_CHECKOUT_ENV`, protected paths | Existing approval pipeline, permission narrowing and protected-path ownership | Worktree is a convenience boundary, not a sandbox; existing core-builder instructions prohibit merge/push, so trusted promotion adapter must own merge |
| Secret/process environment | `packages/agent/src/tools/Processes.ts:29`, process contract; `Shell.ts`, `scrubbedEnvironment`; `ShellRules.ts`, `SECRET_ENV_NAMES` | Scrub inherited credentials; host-only env injection | No trusted `.env` copy/ACL/no-follow owner; Bun loading a copied file can reintroduce secrets and live DB destinations; log tail can expose arbitrary child output |
| Candidate | `packages/agent/src/tools/Candidates.ts:223`, `CandidateRegistry.start` | Refuses live root; own temporary data, token, key, storage URL; bounded start/health; session cleanup | Requires dependencies; accepts build SHA after stripping `-dirty`; promotion needs exact clean commit and artifact digest; process belongs to session and dies on runtime shutdown |
| Proof/review | `scripts/SelfEditProof.ts`; `scripts/selfedit/Proof.ts`, `buildProof/proofOk`; `LogReview.ts`, `reviewCandidate`; `Policy.ts`, `evaluate`; `Approval.ts`, `requestApproval` | Gate aggregation, protected path detection, cost policy, existing approval card | No binding across base SHA, merge SHA/tree, review decision, artifact digest and approval; no expiry/attempt fencing across revalidation |
| Promotion lock | `scripts/selfedit/Lock.ts:20`, `withPromotionLock`; `scripts/Golden.ts:568`, `LOCK_FILE` | Golden-run exclusion primitive | Default relative path differs per worktree; PID-only liveness lacks process birth/owner identity; no repository/base/deployment lease surviving process replacement |
| Build | `scripts/BuildSidecar.ts:50`; root package `app:sidecar`, `app:build`, `app:desktop:build`; app package scripts | Build ID injection, native addon packaging and existing build entrypoints | Build from final integration commit; pin target/toolchain/dependencies; supervisor must not execute mutable worktree code after approval |
| Drain | `packages/host/src/methods/HostDrain.ts:59`, `DrainGate`; `:80`, `hostDrain` | Idempotent result, rejects new turns, bounded running-turn wait, cancels jobs/terminals, persists restart notification | In-memory gate is not durable orchestration; cancelled host-owned process tools cannot supervise replacement; drain errors must block until writer exit confirmed |
| Persisted turns/jobs | `packages/sessions/src/SessionJournal.ts:171`; `services/SessionRecovery.ts:161`; `packages/host/src/Host.ts`, `previousWorker`; API `Serve.ts:179` | Transactional turn journaling, lost-worker recovery, awaiting approvals and child links | In-flight agent instruction pointer/process does not resume automatically; replaying non-idempotent tools can duplicate effects; new owner must resume by durable job phase |
| Bus/client continuity | `packages/event-bus/src/Bus.ts:37`; `Types.ts:45`; `packages/storage/src/StoredBus.ts:142`; app `src/connection/Swap.ts`, `src/features/events/useBusInvalidation.ts` | Transactional bus publication, replay cursor, endpoint ref, pending boot phase and existing invalidation owner | No durable lifecycle event family/job projection; no native endpoint-file delivery bridge; replay effects need event/job/attempt deduplication |
| Swap pure protocol | `scripts/selfedit/Swap.ts:361`, `swap`; `:461`, `recoverSwap` | Injected ports, phases, versioned binaries, old build health and rollback concepts | Records journal before step; state after side effect can be lost; file writes not atomic; unreconciled PID/endpoint before crash; no global single-writer process fence |
| Swap real ports | `scripts/SelfEditSwap.ts:90`, `call`; `:101`, `realPorts`; `:159`, publish | Existing CLI adapter boundary | Token in CLI options and journal (`SwapJournal.opts.oldEndpoint`); JSON result includes endpoint token; HTTP calls and spawn-run/git lack own deadlines; default file writes lack explicit ACL/durable replace |
| Database | API `Preflight.ts:69`, `copyOf`; `:78`, `preflight`; `Swap.ts:384`, backup | Schema report, `old_build_tolerates`, downgrade refusal | Copies DB/WAL/SHM sequentially before drain; not a consistent snapshot; preflight can report “nothing checked” for non-file DB with tolerates=true; storage target needs explicit provider capability |
| Engine ownership | app `src/sidecar/Manager.ts:150`, `SidecarManager`; `TauriSpawner.ts:31`; native `Tauri.ts:110` | Existing engine lifecycle and rebind UI | Supervisor and manager can both spawn; processGroup kill on Windows can kill descendants; `pagehide` stops manager child; no survival proof for an engine-spawned supervisor |
| Binaries/native pointer | app `src/sidecar/Binaries.ts:43`; native Rust `lib.rs:131`, `active_sidecar` | Unique binary paths, previous pointer and pure plans | Pointer parsing/path trust needs canonical containment/digest validation; versioned spawn not allowed by current capability; no compiled proof of dynamic spawn |
| UI bundle | API `WebBundle.ts`; app `sidecar/WebBundle.ts`, `checkBundle` | Active version pointer and fallback markers | Real WebView reload/asset base/remote IPC remain unverified; UI-only promotion is a separate deployment tier |
| Shell updater | `scripts/selfedit/ShellUpdate.ts:167`, `runShellUpdate`; Rust `lib.rs:181`; `tauri.conf.json` | Explicit user decision, signature verification configuration | Placeholder signing endpoint/key; not local Git promotion; Windows installer may exit app, so in-app continuation is insufficient |

## Expected Behaviour & Flow Graph

```mermaid
flowchart TD
  A[Authorized local self-edit request] --> B[Persist job and captured local branch/ref/SHA]
  B --> C[Validate clean base; provision owned worktree and required env]
  C --> D[Bound builder session edits, tests, commits]
  D --> E[Independent read-only review of pinned candidate]
  E --> F[Detached integration worktree merges captured base + candidate]
  F --> G[Verify/review final merge commit; build exact artifact]
  G --> H{Base/approval/proof current?}
  H -- no --> I[Refresh base and repeat integration, gates and approval]
  H -- yes --> J[Promotion lease; clean base FF to tested merge commit]
  J --> K[Supervisor durable acceptance before drain]
  K --> L[Drain; prove old exit; consistent backup and final preflight]
  L --> M[Stage unique artifact; launch exactly one engine]
  M --> N{Exact health, auth RPC, session read and rebind ACK?}
  N -- yes --> O[Healthy soak; durable completed; sanitized bus projection]
  N -- no --> P[Stop new; restore known-good runtime and compatible DB]
  P --> Q{Old runtime health and rebind verified?}
  Q -- yes --> R[Rolled back; source merge retained with corrective-revert option]
  Q -- no --> S[Recovery required; refuse success and destructive cleanup]
```

## External Platform Evidence

| Fact | Authoritative source | Design consequence |
| --- | --- | --- |
| Linked worktrees share ordinary refs, but keep separate HEAD/index; checked-out branches constrain creation | [Git worktree](https://git-scm.com/docs/git-worktree) | Capture common Git identity and exact base ref; never check out same branch in two worktrees or treat worktree lock as repository mutation lock |
| Updating a ref can verify its expected old object ID | [Git update-ref](https://git-scm.com/docs/git-update-ref) | CAS for detached refs; checked-out base uses normal Git fast-forward/index update, never raw ref movement behind its checkout |
| Online backup makes a consistent database snapshot | [SQLite backup API](https://www.sqlite.org/backup.html) | Provider-owned snapshot or confirmed shutdown of all DB writers before cold copy |
| Copying while a transaction changes database/journal can corrupt a copy | [SQLite corruption guidance](https://www.sqlite.org/howtocorrupt.html) | Sequential DB/WAL/SHM copy before drain is insufficient; rollback snapshot must include all acknowledged writes up to final freeze |
| Windows sharing restrictions can reject incompatible file opens | [CreateFileW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew) | Never overwrite/delete the running binary; unique versioned artifact and verified activation pointer |
| Windows file authorization uses security descriptors; `icacls` manages DACLs | [File security](https://learn.microsoft.com/en-us/windows/win32/fileio/file-security-and-access-rights), [icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls) | Restrict destination directory before secret bytes are created, then verify effective ACL |
| Node Windows mode support does not distinguish owner/group/other | [Node filesystem permissions](https://nodejs.org/api/fs.html#fschmodpath-mode-callback) | POSIX `0600` is insufficient as a Windows security proof; Bun/NTFS adapter needs a real ACL test |
| Bun automatically loads `.env` files; explicit `--no-env-file` disables defaults | [Bun environment variables](https://bun.sh/docs/runtime/environment-variables) | Trusted launch uses explicit env-loading policy for install/build/test/runtime; copied credentials cannot implicitly select live storage |
| Job membership can propagate to child processes; job termination affects grouped processes | [Windows job objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) | Spawn supervisor from trusted shell/launcher outside engine process tree; test actual job membership and independent lifetime |
| Windows updater install exits the app after launching installer | [Tauri updater API](https://v2.tauri.app/reference/javascript/updater/), [updater guide](https://v2.tauri.app/plugin/updater/) | Full shell replacement requires external restart/verification ownership; source comment “does not restart” cannot prove continuation |

## Decisions and Open Gates

| Decision / gate | Disposition |
| --- | --- |
| Local base versus remote | Default self-edit target explicitly captured local branch; never infer `origin/main`, fetch, publish or push |
| Runtime owner | Proposed supervisor owns replacement process and stdin; app becomes endpoint client in managed mode; preserve existing manager path when unmanaged |
| Merge strategy | Reviewed candidate + captured base create a local merge commit in detached integration worktree; verify that final commit; fast-forward clean captured base to it |
| Base advance | Re-integrate with new base snapshot under same branch identity; invalidate final proof/review/approval and artifact; never silently change target branch |
| Source rollback | Preserve merged commit and history; report runtime reverted/source still promoted; optional corrective revert requires current-base review/tests and authorization; no reset-hard |
| Database rollback | Initial automation supports compatible local-file migration only; incompatible migration or unsupported backend blocks promotion pending provider restore proof and explicit data-loss policy |
| Source/live mismatch | Capture base SHA and deployed build ID independently; rollback targets prior deployed artifact/data, not an assumed base SHA |
| Secret exposure | Copy by trusted setup adapter only; source `.env` is an explicit capability; same-user shell can read allowed filesystem, so deny rules alone cannot hide copied values from malicious candidate code |
| Supervisor transport | Local authenticated restricted IPC with monotonic generation; no credential in CLI/log/report/job row; actual Windows transport/ACL and launcher survival are S5 acceptance gates |
| External editors | Job lease serializes harness jobs only; base checkout requires exclusive cooperative ownership during FF; detected foreign writer/dirty state blocks; arbitrary uncooperative filesystem writers remain an OS isolation limitation |
| Unverified platform gates | Real Windows handoff/crash/reboot recovery, antivirus delay, file ACL, job-object survival, native compilation and UI endpoint ACK; no assertion that these already work |

## Implementation Steps

- [ ] Execute the separately owned slices and proof matrix in [SELF_EDIT_LIFECYCLE_PLAN.md](../SELF_EDIT_LIFECYCLE_PLAN.md).
- [ ] Coordinator adds both specs to the shared specs index; worker intentionally leaves index unchanged.
- [ ] Move built behavior into `docs/SELF_EDIT.md` only with implementation evidence; retain this investigation as dated evidence.
