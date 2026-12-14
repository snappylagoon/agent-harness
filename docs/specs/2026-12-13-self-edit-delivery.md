Status: Implementation in progress on 2026-12-13; durable job API/CLI, preparation adapter and gated supervisor primitives verified; automatic runner, promotion and actual managed activation remain pending.

# Self-edit lifecycle delivery

## 1. Problem Summary

- Scope: implement [SELF_EDIT_LIFECYCLE_PLAN.md](SELF_EDIT_LIFECYCLE_PLAN.md) with Codex workers and reviewed milestone integration.
- Authorization: requested implementation; existing local merge/restart authorization persists; no remote push.
- Current behavior: manual candidate loop and partial swap helpers; automatic job-to-restart flow remains incomplete.

## 2. Current Flow Graph

```text
Delegate inherits current workspace -> manual candidate/proof helpers
Missing durable job/explicit worktree binding -> partial swap helpers -> missing surviving ownership/ACK
```

## 3. Expected Behaviour & Flow Graph

```text
S1 durable job/API -> S2 owned worktree/env -> S3 bound builder/reviewer
-> S4 exact integration proof/local merge -> S5 supervisor acceptance
-> S6 consistent drain/snapshot/activation/rollback -> S7 native ACK/continuity
-> S8 independently proven deployment tiers
```

- State/event/invariant contract: canonical plan R1–R12; do not duplicate lifecycle owners.
- Progress means passing committed vertical behavior; scaffolding and unverified gates do not count as completion.

## 4. Key Changes

| Initial owner | Scope | Boundaries / proof |
| --- | --- | --- |
| A: self-edit-jobs | S1 durable reducer, records/repository, transactional events, authorized API/SDK/CLI | Own core state contract, storage, EventType, protocol generation, shared host wiring and dependency/lockfile changes; publish tested API milestone early |
| B: self-edit-prepare | S2 trusted worktree/env provisioning and cleanup | Own preparation adapter and focused ProjectWorkspaces/Worktrees changes; synthetic env/temp Git/NTFS proof; consume A contract after review |
| C: self-edit-supervisor | S5 durable external supervision and restricted transport | Own supervisor modules/disposable process proofs; no swap/native wiring or Cargo/lib.rs edits until reviewed owner agreement; survive engine exit without duplicate writer |
| Coordinator | Review contracts, resolve shared ownership, integration docs and next slices | No competing implementation in worker-owned files; existing Browser-corner worker keeps browser/native geometry ownership |

## 5. Implementation Steps

- [ ] Start A/B/C independently; B/C publish narrow adapter receipts without inventing another job state machine.
- [ ] Review A contract and wire B; implement S3 through existing session/delegation owner.
- [ ] Implement S4 proof/promotion after S3 contract is verified.
- [ ] Integrate C, then S6/S7 with disposable native handoff, snapshot and recovery gates.
- [ ] Implement/test S8 tier classification; preserve actual separate signing/updater requirements and report unavailable external proofs.
- [ ] Validate combined source, merge locally and activate only the proven paths; leave unsupported paths explicitly unavailable.
- [ ] Keep SELF_EDIT.md and canonical plan status truthful at each integrated milestone.
- [ ] Checks: focused transition/access/transaction/Git/ACL/process tests, affected types/builds, guards, docs, real Windows fixture proofs; bounded progress/log runner and supported Bun default named output; no concurrent full test suites.
