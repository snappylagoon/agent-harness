Status: Branch split completed. Main keeps the accepted usable baseline; pending work is committed on dev and still needs verification.

# Main and dev checkpoint

Date: 2026-12-14.

| Branch | What belongs here | Current state |
| --- | --- | --- |
| `main` | Accepted, usable implementation | Runtime code remains exactly the baseline at `03922a2c5114433443b964cc5069cbe68e6b1d23`. This checkpoint adds documentation only. No pending browser or self-edit runtime changes were promoted. |
| `dev` | All pending implementation, tests, reports and integration work | Committed browser/consent/native startup/provider work, tenant/transaction fixes and unfinished self-edit preparation/accounting/Driver/discovery integration. Not accepted for deployment. |

There are exactly two local branches. The 46 former branch tips are preserved in `archive/2026-12-14/<old-name>` tags and the [archive inventory](assets/2026-12-14-branch-archive.json). Their worktrees remain clean detached snapshots; source history and private local evidence were not deleted. All former tips are reachable from dev history. Superseded alternatives are preserved as history rather than replacing newer implementations.

All active implementation owners committed their intended source and stopped editing. No credentials, environment files, private raw exports, databases or executable/build outputs were added. Nothing was pushed; there is no remote configured. No application was restarted and no new real reference or paid model call was made for this checkpoint.

## Already demonstrated

- A genuine earlier DeepSeek browser run: 19 model calls, 20 tool calls, explicit navigation, FAIL-to-PASS correction, real screenshot/manifest inspection and drained cleanup.
- Ordinary person consent, separate screenshot permission, revoke, native capture and cleanup through the normal UI, using a synthetic registered-tool adapter.
- Normal feature-build startup, SDK acknowledgement/release, immediate Quit, registration retirement and reopen, with exact owned jobs stopped.
- Disposable old-data backup, new-version read/write, restoration into a fresh directory and old-version transcript reopen.
- Extensive focused browser/tenant/transaction/UI checks and independent component reviews. Self-edit ledger and Driver/native slices have their own bounded proofs.

These proofs belong to specific source and artifact versions. They do not prove the final extracted build or the newly consolidated dev application.

## Missing before browser release

1. Resolve the build wrapper's `bun` lookup failure. The latest lookup control remains failed: six passed, one failed. A PATHEXT change has not established a working correction.
2. Verify the final build helper and pass final types, required guards, docs/generators and relevant isolated UI checks. Earlier helper defects were corrected, but subsequent changes require matching evidence.
3. Build and hash one complete clean-source app/resource/runtime/helper/engine/controller/outer closure. Failed builds may have left mismatched older executables and newer resources.
4. Prove that extracted app's no-flag startup, native identity/profile, SDK acknowledgement/release, immediate Quit, exact process/job shutdown, registration retirement and reopen on fresh owned task data.
5. Verify the final composition's ordinary consent, screenshot denial/approval, capture manifest, revoke refusal and complete Host/native cleanup.
6. Review and promote the complete browser-only feature while keeping unfinished self-edit execution out of main. Windows local/debug evidence does not establish installer signing or other-platform support.

## Missing before full self-edit release

1. Fixed: the type errors in `tests/api/SelfEditDiscovery.test.ts` (null `redactor` passed to `SelfEditJobsService`, untyped `json()` results) and the missing local workspace link (`bun install` links `@agent-harness/playwright-runner` under `packages/host/node_modules`; `bun.lock` already lists it). Root `bun run typecheck` was clean afterwards; obtaining the final integrated checks (full tests, guards) is still pending.
2. Pending (native, not built): actual native registration/pinning for the retained Driver, immutable configuration and Source/Runtime/storage closures, with real directory/data and deployment scope. Normal desktop remains bootstrap-only.
3. Driver scan/replay transport written: `scripts/selfedit/DriverTransport.ts` (fixed private routes, capability header, loopback-only, bounds, abort cleanup) and the pure capability currentness contract `DriverCapability.ts`, with focused tests. Pending: native issuance/revocation of the capability and installing the Host bridge (`Serve` does not install it).
4. Built: the Source envelope has a required per-job `policy:{path,digest}` byte copy (`DriverPolicyCopy.ts`); the Worker pins only it and requires the registered digest; the registered configuration is untouched and there is no fallback. The final integrated run is pending.
5. Ports built: `prior.capturePrior` and `assertPriorUnchanged` in `Driver.ts` (`runSwapWithPrior`); a cancelled unchanged admission stays closed without proof. Pending: the actual native pre-BEGIN capture and post-BEGIN assertion.
6. TypeScript side built: supervisor startup recovery (`SupervisorRecovery.ts`: journal quarantine, pending-effect reconcile by pid plus creation identity) and `DriverComposition.ts`, which refuses without native adapters. Pending: native swap/cancel adapters, Rust/Tauri compilation, installed crash/restart/rollback proofs; the managed supervisor stays disabled (MANAGED_SUPERVISOR_ENABLED=false).
7. Prove actual desktop runtime commit, all-consumer native stop, saved current ACK, serialized admission release and final publication together.
8. Link settled exact lifetime usage through the actual Runtime/native receipt and final publication chain, preserving unavailable/unpriced refusal.
9. Run and independently review one immutable complete installed feature acceptance before promotion.

One old lead scratch directory remains unconfirmed after EBUSY and an automatic approval rejection of its removal ("blocked by policy"). It was not retried. Historical cold-build timeouts, earlier failed browser attempts and forced cleanup remain failures, separately recorded from successful later proofs. Current consolidation checks did not go stale.

## Detailed handoff

The full source/evidence inventory and acceptance checklist are committed on dev at:

`docs/specs/reports/2026-12-14-main-dev-proof-status.md`

Read it without changing branches:

```powershell
git show dev:docs/specs/reports/2026-12-14-main-dev-proof-status.md
```

It links the frozen browser extraction, native and Driver handoffs, including exact commits, tests, known failures, policy proposals and cleanup limits. Use `git switch dev` to resume pending work and `git switch main` for the accepted baseline. No runtime promotion is implied by a checkpoint commit.
