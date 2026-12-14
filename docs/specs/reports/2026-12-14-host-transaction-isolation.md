Status: Restricted borrowing candidate ec7aeb3 corrects the raw-owner re-review finding; independent re-review and composed backend acceptance pending. No main integration or production acceptance.

# Host transaction ownership, 2026-12-14

Base: `03922a2`. Initial implementation: `b983e47d0bcb6826bc8be813081a338b97fe0296` on `host-transaction-isolation`.
Initial evidence/rejection report: `22fe4d72e763b6a0dea6d71661cd74b7d9c67284`. Correction: `64295193d7c1f0fce3543ee79db8c7cd768959b8`.
Restricted borrowing correction: `ec7aeb3984db6420adcd6078ac181dd830aa7c23`, following report head `9b639c6d2c13c9a4652be845ee439db3b90077f6`.
Shared source boundaries were coordinated with self-edit lead `ctx_dbcf3a52ebff`, validation owner `ctx_a6aa7f210e74`, and automation owner `ctx_82114edd96e4` before edits.
No feature implementation, guarded prompt/tool description, user database, credential, existing application process, main branch, remote or desktop restart was changed.

## Demonstrated cause and correction

The original single-connection storage cached one unit for all callers. `Host.withEnv` counted concurrent callers but committed the shared unit on every success and suppressed rollback when another caller was present. A second request could therefore read and commit another request's staged rows and transactional facts. Statement-level serialization did not establish transaction ownership.

Every storage `unitOfWork()` now returns a distinct logical unit. On libSQL and SQLite its first statement leases the shared physical connection until commit or rollback; other owners wait asynchronously. PostgreSQL retains its pooled-unit behavior. Each logical unit keeps its own remembered records and commit hooks. Idle generation units hold no lease, and journal events and heartbeat settle separately. `concurrentUnits` remains false and `SessionEnv.openUnit` remains null on single-connection storage.

`Host.withEnv` always settles and disposes its own unit. Generation project-binding preparation uses the existing journal reading guard instead of recursively entering `Host.withEnv` while holding a read lease. A duplicate journal event commits its deduplication read before returning. Trace streaming resolves authorization and span rows inside `withEnv`, settles them, then reads blobs without holding a database transaction. These last two boundaries were required when logical units ceased sharing transactions.

## Generation service API handoff

`AgentForOptions.services?: TurnServices` is exported from `@agent-harness/sessions`. An agent source captures the per-generation port while binding its trusted tools:

```ts
await services.run(
  { sessionId: services.sessionId, turnId: services.turnId, signal: toolContext.signal },
  async env => service(env, input),
);
```

The tool registration must validate its actual calling session against the captured port. The feature service still owns caller/input authorization. The port activates for agent iteration and closes before generation unwinding. It checks exact session/turn identity and cancellation, serializes short callbacks with journal events and heartbeat, and owns commit/rollback. Borrowed units cannot commit, roll back, register lifecycle hooks or open a second unit. Await all repository work inside the callback; do not retain references, recursively call `Host.withEnv`, or wait for models, native execution or approval inside it. Standalone commands continue to use normal isolated `Host.withEnv`.

Failure and cancellation roll back before an explicit retry. Preparing, mismatched and closed scopes are refused. Closure rolls back an in-flight callback when its awaited work returns and refuses queued stale callbacks. This is a trusted service integration port, not a sandbox for hostile JavaScript.

## Before and after evidence

The originating automation probe is pinned to backend `d9ac79cb35c82729c10c6c9386d1230c5bb38956`, with report and reproduction under sibling `playwright-catalogue/.tmp`: `playwright-durable-backend-report.md`, `automation-overlap-probe.ts`, and `automation-overlap-before.log`. Its exact original result was `mutation=rollback_requested, concurrentRead=visible, afterRollback=visible`.

The committed generic regression exercises the same shared owner with real disposable libSQL sessions and bus facts. `.tmp/prove-before.py` temporarily restored only the three original Host/storage lifecycle files from `03922a2`, ran the regression, then restored candidate bytes in `finally`. `.tmp/isolation-before.log` records:

| Writer ending | Before: reader waited | Before: staged row survives | Before: staged fact survives | After: reader waited | After: staged row/fact survive |
|---|---|---|---|---|---|
| Commit | false | true | true | true | true / true |
| Rollback | false | true | true | true | false / false |
| Cancellation | false | true | true | true | false / false |

The unrelated overlapping command commits successfully in all cases. Existing bus subscriber regressions also cover replay during staged work, rollback, cancellation and close without settling the writer.

## Validation and limits

Logs below are ignored local evidence in this worktree's `.tmp/`; the regression tests are committed. Bun's default named reporter was used because installed Bun 1.4.5 rejects `--reporter=verbose`. The task runner writes logs, prints elapsed progress, caps no-growth at 120 seconds and total execution at 600 seconds, and stops only the process tree it starts.

| Check | Result | Log |
|---|---|---|
| Final libSQL Host, disposal, turns, active cancel/steer, real registered fixture tool, traces, service states and unit failures | 110 pass, 240 assertions | `isolation-final-host.log` |
| Focused host/turn, transactional storage facts and event-bus suite | 201 pass, 387 assertions | `isolation-focused.log` |
| Journal commit/replay and initial tool integration | 24 pass, 77 assertions | `isolation-services.log` |
| SQLite service-state and stored-bus regressions | 29 pass, 76 assertions | `isolation-sqlite.log` |
| Root and host package TypeScript | Pass | `isolation-final-types.log`, `isolation-host-types.log` |
| Guards, without exception growth | 49 pass | `isolation-final-guards.log` |
| Compiled Windows API with extractor worker | Pass, 126 MB; executable never launched | `isolation-final-build.log` |
| Documentation | 61 files, no problem | `isolation-docs.log` |

The expanded sessions run is **not green**: it reached its 600-second total cap while logs were still growing and the runner stopped its owned process tree (`STALE: isolation-sessions`). Its registry project-binding deadlock was corrected and the final Host suite passes. `ReferencePaths.test.ts`'s “a lead with none gives the child no layer” expectation also fails on unchanged `03922a2` (9 pass, 1 fail), proved separately in `isolation-reference-baseline.log`; no reference-path implementation was changed. The initial overlap test setup also hit its per-test timeout because it omitted required `agentRef`; the fixture was corrected and now fails fast before staging if setup throws. No complete suite success is claimed.

## Independent review and remaining gate

Review dispatch `ctx_87bc1361ce0a` examined exact `b983e47` and found two concrete lifecycle gaps:

1. A method extracted from a borrowed repository captures the raw target and outlives revocation of the containing proxy while generation stays active. The disposable `.tmp/isolation-extracted-before.log` proves `escapedWriteSucceeded=true, transactionReopened=true`. A callback-scoped revocable callable and focused regression are required.
2. Busy-error `abandon()` swallows a failed rollback and releases the shared connection, unlike public `rollback()`'s quarantine. `.tmp/isolation-busy-rollback-before.log` proves `error=fixture busy, reused=true` with disposable fake managers. Both paths must use the same settlement owner and quarantine uncertain rollback.

These findings reject the initial checkpoint; they are not waived by its passing tests. Source was preserved until the exact review completed. Correction `6429519` returns revocable callable proxies from both repository and unit access and revokes them with the callback's other borrows. Extracting a method no longer bypasses callback lifetime. Both public rollback and busy recovery call one private `rollbackNow` under the existing unit queue, including replacement/quarantine and finally cleanup; no swallow-and-release path remains.

`.tmp/prove-review-before.py` restored the two exact `b983e47` owner files, ran the new extracted-method and busy-rollback tests, observed two failures, then restored correction bytes. `.tmp/isolation-review-before.log` preserves those failing regressions. The corrected extracted method succeeds inside its callback, fails after exit and in another callback of the still-active generation, and leaves committed data intact. Busy and explicit rollback failures both refuse already queued statements and committed-log readers without beginning another physical transaction.

| Correction check | Result | Log |
|---|---|---|
| Extracted-method disposable probe | `escapedWriteSucceeded=false, transactionReopened=false` | `isolation-extracted-after.log` |
| Busy rollback failure disposable fake-manager probe | `error=fixture rollback unknown, reused=false` | `isolation-busy-rollback-after.log` |
| libSQL overlap, registered tool, active cancel/steer, journal, callback lifecycle, unit failures, stored subscribers and transactional facts | 117 pass, 291 assertions | `isolation-correction-regression.log` |
| SQLite callback lifecycle and stored-bus suite | 30 pass | `isolation-correction-sqlite.log` |
| Root TypeScript, guards, compiled Windows API | Pass; 49 guards; 126 MB API never launched | `isolation-correction-types.log`, `isolation-correction-guards.log`, `isolation-correction-build.log` |

The correction is separately committed and requires independent re-review; the initial review is not an approval of the corrected source. The expanded-run cap and inherited failure above remain explicit limits, rather than a broad green claim.

## Raw-owner re-review and restricted surface correction

Independent static re-review of exact `6429519` (report head `9b639c6`) resolved both original findings but rejected the borrowed surface: inherited `Object.valueOf` was still invoked with the raw receiver, returning the original unit or repository inside a valid callback. The returned owner survived callback revocation. Inspection additionally found the original environment on the borrowed environment's prototype, and raw repository data in unit property descriptors. These are normal surface/reflection routes, not a hostile-code or unawaited-work claim.

Correction `ec7aeb3` replaces proxies over storage objects with frozen null-prototype facades. The owning runtime table exposes exactly the 38 declared repository ports and their 323 contract methods, plus the unit's synchronous `lostConnection`; TypeScript requires an explicit table update when a port or member is added. Inherited/meta methods, private implementation fields and class prototypes are absent. Descriptors contain borrowed facades or revocable callables, and method results reject known raw owners and transaction-capable owners. The environment copies live own descriptors onto a null-prototype object while replacing `uow` and disabling `openUnit`, so its prototype no longer reveals the original unit. The service API, journal serialization, cancellation and rollback/quarantine owner are unchanged.

The focused regressions retain unit/repository `valueOf` results, an environment-prototype unit and a descriptor-returned repository, then attempt a write after callback exit while the generation remains active. All four reopen the transaction before correction and all four are refused afterwards. Invalid adapter returns of the same repository, raw unit, underlying transaction and synchronous unit owner are also rejected. Positive controls prove ordinary get/setTitle calls, extracted descriptor calls, records and `lostConnection` continue to work, with inherited/implementation fields absent and stale descriptor methods revoked.

`.tmp/prove-surface-before.py` restored the exact `9b639c6` borrowing owner, ran the new regressions, observed nine failures, and restored candidate bytes in `finally`. The new helper remained unreferenced on the before side. Only disposable local fixtures were used.

| Restricted surface check | Result | Log |
|---|---|---|
| Exact `9b639c6` before regression | 9 fail; four retained-owner routes report `staleWrite=true, reopened=true` | `isolation-surface-before.log` |
| libSQL overlap, actual fixture tool, active cancel/steer, journal, borrowing, quarantine, stored subscribers and facts | 126 pass, 352 assertions; retained-owner routes report `staleWrite=false, reopened=false` | `isolation-surface-regression.log` |
| SQLite borrowing and stored-bus suite | 39 pass, 140 assertions | `isolation-surface-sqlite.log` |
| Root TypeScript and guards | Pass; 49 guards, no exception growth | `isolation-surface-types.log`, `isolation-surface-guards.log` |
| Compiled Windows API | Pass, 126 MB; executable never launched and removed | `isolation-surface-build.log` |
| Documentation | 61 files, no problem after fixing the explicit helper link | `isolation-surface-docs.log` |

No command went stale during this correction. The earlier expanded-run cap and inherited baseline failure remain historical limits above. The initial docs run found an abbreviated helper filename it could not resolve; the full relative link fixes it. Independent re-review of the new exact checkpoint is requested; no prior approval is carried forward.

Automation owner `ctx_82114edd96e4` received the surface decision before source edits. Composing its additive `automationRuns`, `automationGrants` and `automationArtifacts` repository contracts requires explicit corresponding runtime-table entries and actual consumer tests; the compiler will reject missing entries. The original composed automation overlap probe and real registered automation tool acceptance remain required before feature acceptance. The generic registered fixture tool is evidence for the shared owner only.

Automation owner received the exact API and initial checkpoint by direct mail. Its original pinned overlap probe must be rerun on the composed backend plus reviewed correction before actual HostedTools acceptance. This report does not claim that backend integration, real DeepSeek/browser execution, native isolation or production enablement has passed. Main merge, push and desktop restart remain excluded.
