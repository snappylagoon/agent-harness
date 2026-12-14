Status: Pending — checkpoint for dev consolidation; full self-edit execution remains disabled and excluded from the usable browser release.

# Self-edit Driver checkpoint

Source checkpoint: `450e39d0723c5de24e3c7c81be632da28c01d0a8`. The subsequent handoff-only commit is the final immutable branch head supplied to the coordinator. No main merge, application restart, real credential/reference use or paid model call was performed by this worker.

## Implemented and committed

| Slice | Checkpoint and evidence | Remaining limit |
|---|---|---|
| Source historical completion v2 | `8bd0b2c` + `afb99bb`; independently reviewed; actual synthetic retry/base advance, held-parent deduplication and unchanged current native lease: 1 case / 36 assertions / 266.28s | Same live native owner only; historical counters are observations, never current membership or historical `BEGIN_RESULT` authority |
| Serializable installation contracts | `eedce43e87ca405bb33bb600d8fcadf258f3d346`; independently reviewed; 66 focused cases / 155 assertions, types, 61 guards / 91 assertions, docs | C consumed only the four pure schema files at `8e3f614`; native installed execution authority remains separate |
| Registered swap storage I/O | `00dd18363a0dc83320d5c3eee0800c57ef4f9c76`; whole manifest/runtime/entry/companion pins and repeated validation, fixed flags and minimum environment | Submitted for review; does not complete swap orchestration or native installation |
| Prior-engine metadata contract | `450e39d0723c5de24e3c7c81be632da28c01d0a8`; `PriorContract.ts` and focused tests, WIP | Structural schemas only; native capture/assertion and unchanged-cancellation admission/publication bindings are absent |

The storage slice has actual retained-controller evidence: a measured companion canary, the production `SwapStorageWorker` bundle performing file placement and a disposable SQLite snapshot, native operation-stop checks and successful fixture teardown. That run passed 1 case / 3 aggregate assertions / 16.76s. The affected existing manifest/runtime controls passed 4 cases / 15 assertions; acknowledged-WAL snapshot passed 1 / 3. Storage-slice types, prescribed 61 guards / 91 assertions and docs passed. These are bounded slice proofs, not installed or desktop acceptance.

Earlier Driver queue/discovery, canonical read, Source dispatch, catch-up snapshot, aggregate stop, release and terminal publication bindings have scoped independent reviews. Their metadata or negative native controls do not establish positive desktop release/publication.

## Exact unfinished work

1. C owns native `Record.execution`, immutable configuration plus Source/Runtime/storage manifest closure pins, actual directory/data identity, installed engine scope and retained-controller-only discovery capability. Lead owns the Driver/Source/canonical adapters. The retained Driver is a fourth role, separate from those three workers. `bootstrap_only` must keep working without full-job grants.
2. C's proposed private scan/events routes use only the separate metadata capability, fresh registered-controller checks and the existing transactional StoredBus. The Driver transport binding to that physical ABI is not implemented. Ordinary engine tokens and public event authorization must not be broadened.
3. Concrete production swap/cancel/recovery/factory composition remains incomplete. The Driver entry CLI still refuses unavailable native adapters. Current trusted-port orchestration tests are not actual installed execution.
4. Positive actual desktop `commit_runtime`, all-consumer native stop, serialized admission release and final publication remain unproved. Cancellation with unchanged admission stays closed until actual pre-BEGIN engine/offer/ACK/released-open provenance is available.
5. C and lead agreed `capturePrior` / `assertPriorUnchanged` metadata discriminants and an opaque native snapshot. C must bind actual BEGIN2 transition bytes/file identity, owner/controller/job/attempt/registered scope, original engine/offer/full closure and fresh before/after Host observation. `PriorContract.ts` grants no authority by parsing JSON. Cross-owner adoption and cold recovery remain closed.
6. Final lifetime cost has an accepted ledger reader and short Runtime projection, but actual Driver receipt linkage, closure/stop, release and final publication proof remain required. Unavailable usage must never become zero or partial priced success.

## Unimplemented policy-path correction

C identified a real installation contradiction: the registered configuration digest is immutable, but its absolute `source.policy.path` currently must be under a particular job root. One installed configuration therefore cannot serve multiple discovered jobs.

The proposal, **not implemented at this checkpoint**, preserves the registered configuration and global policy reference unchanged. Add a required separate Source envelope `policy: {path,digest}` for a private per-job byte copy; require its digest to equal the immutable configuration's policy digest. The fixed Driver copies the exact pinned registered policy bytes into the operation; Worker reads and pins only the job-local copy. Do not rewrite configuration/digests per job, accept a fallback policy or broaden Worker reads to arbitrary global paths. Source envelope producers, Worker checks, historical readers and fixtures need coordinated tests and Root review before activation. Current code still contains the original contradictory path restriction.

## Failures and cleanup uncertainty retained

- Two direct legacy stdio-fence experiments blocked on the first ASSERT, timed out and were stopped by their task runners at 111s and 131s. They are failed evidence; subsequent managed-controller proof does not repair or accept that direct path.
- The first managed storage fixture observed with a pre-BEGIN parent lease; the fixture now refreshes actual current lease. The first production fixture precreated a deployment root lacking the required native ACL; the corrected fixture lets native create its root. Successful managed proof subsequently completed teardown.
- A broader Swap run exceeded its 75s bound and was stopped at 80s. Runner scratch cleanup encountered EBUSY at `.work-self-edit/tmp-380ec884-30016`. A read-only process check found no executable under that exact directory. Automatic approval review rejected the subsequent PowerShell removal with **“blocked by policy.”** Removal was not retried; this scratch directory remains unconfirmed. No unrelated process was stopped.
- Prior-contract negative tests initially mutated shared object aliases and were corrected. The focused run then passed 9 cases / 11 assertions. A later test typing error was fixed; final root types passed. The final assertion-only typing adjustment was not followed by another runtime run or independent review before the stop instruction.

No owned test runner remains active at handoff. Intended source/test changes are committed. Private raw logs, build outputs, scratch and credentials are excluded from the checkpoint. Local ignored evidence reports retain the exact bounded logs and earlier failed/stale runs; they are not substitutes for the missing acceptance gates.
