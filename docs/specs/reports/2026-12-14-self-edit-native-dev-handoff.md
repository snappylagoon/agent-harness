# Self-edit native dev checkpoint

Status: Unverified WIP, frozen at user request for dev consolidation; no installed activation or whole-feature acceptance. Native implementation commit: `dce6c3e99f4bba6ecae69f06a1561bc021ee1406`. The final documentation commit is reported separately to the coordinator.

## Committed scope

- Frozen usable-browser handoff stays `5db29fe09dacd5b0fcaa17934f4a5e045abed372`, product `37eacdeb8ec66b1d7054e23a57695dba21f57317`. Its source inventory and measured closure were not changed by this self-edit work.
- `8e3f614` consumes only the four standalone contracts from independently reviewed `eedce43e87ca405bb33bb600d8fcadf258f3d346`: `ArtifactContract.ts`, `WorkerConfiguration.ts`, `DriverRegistration.ts` and core `Discovery.ts`. No full Source/Driver ancestry was imported.
- `dce6c3e` adds the private metadata bridge, optional trusted `ApiServerOptions.selfEditDiscovery` dispatch/revocation seam, package exports and focused tests. `Serve` does not install it. No native registration, grant issuance, environment insertion, prior capture/assert implementation or default full-job activation was added.

The bridge owns fixed POST scan/events paths under `/_deployment/self_edit/`, a separate capability header, selector-free bounded requests, native-assertion callbacks around reads/delivery, fixed Host tenant/deployment filtering and transactional StoredBus replay. Scan captures committed head before its repository page, preserves the last raw row cursor through filtered pages, and is outside the mutation reply cache. Stream uses bounded pull backpressure, cancels pending subscriptions on local revocation/shutdown and discards undelivered data. This is only the Host-side component; the assertion callback in tests is synthetic, not actual native role proof. EOF/revocation is not whole-feature success.

## Agreed contracts; remaining authority

| Area | Agreement and missing work |
| --- | --- |
| Installation | Four roles: retained `Record.driver`, plus Source, Runtime and storage worker manifests. Exact union is `bootstrap_only` or `self_edit` with immutable configuration/sourceWorker/runtimeWorker/storageWorker references. No missing storage fallback. Native required Record insertion, actual retained pins for config/Git/policy/complete manifests/runtime/entries/companions, directory/data identity and pre-READY verification remain absent. |
| Configuration | Native verifies immutable schema, tenant/storage/data/directories and registered references. Fixed Driver/Source owns existing semantic HostOptions validation before Host/storage boot or effects; no duplicate validator or full SourceWorker import into native registration. Actual directory-derived deployment environment insertion remains absent. |
| Discovery | Coordinator approved separate same-Host private metadata capability/routes, actual retained controller birth/job/deployment/data/four-role binding, native verification of registration and every response/item, and revocation interrupting pending/buffered delivery. No ordinary token/EventsRead/public session bypass or effects. Native capability issuance, native assertions/revocation barrier, client-side verification of buffered responses and Driver binding remain absent; bootstrap-only normal registrations have no installed grant. |
| Prior engine | Existing `CLIENT_ACK_QUERY` refuses an already released offer. BEGIN retains the engine but rotates generations and clears `client_offer`; existing captured ACK/observe calls cannot attest a prior offer afterward. Re-OFFER/retarget/adoption is not authorized. |
| Missing prior port | Agreed `capturePrior({jobId,attempt,deploymentId}) -> captured(snapshotId) | unavailable` before BEGIN and `assertPriorUnchanged({snapshotId,jobId,attempt,deploymentId}) -> unchanged(current lease/controller, original engine/offer) | unavailable` afterward. Native must retain original live birth/build/full closure/offer/actual ACK/released-open/held directory/data facts and link the exact sealed BEGIN2 receipt: controller generation/PID/birth, prior source/deployment generations and new generations, plus existing job/attempt/deployment/controller-derived receipt path. Unknown/stopped/revoked/changed/ambiguous facts refuse. No native implementation or actual-owner controls exist here. A's separate WIP `PriorContract.ts` is not consumed in this native head. |

## Known contradiction remains closed

The installed immutable config contains a global absolute `source.policy.path`, while current SourceWorker requires that path below each job root and its config copy below the operation root. Driver also requires each copy's config digest to equal the installed digest. One installation therefore cannot serve multiple jobs by rewriting those paths.

A proposed a separate required job-local envelope policy reference whose digest equals the unchanged global policy digest; the fixed Driver would copy identical pinned bytes and Worker would read/pin that copy. This correction was **not implemented** before the freeze. Do not rewrite config/digests, broaden paths or activate around the contradiction. A's clean frozen lead head is `e237791e055bd0c090fdc4df4d1450a2faa45634`; its dev handoff records the proposal and separate prior-contract WIP.

## Actual checks and cleanup

- Latest component run: `s14-private-discovery-tests-v3.log`, 11 pass/22 assertions, child exit 0. Real Host/store/HTTP checks cover ordinary credential refusal, bounds/selectors, raw-cursor pagination/freshness, committed replay excluding rollback/foreign deployment, scope loss, iterator cleanup and shutdown. Earlier failing fixture runs remain recorded.
- Root type check **fails**: `s14-private-discovery-types.log` reports nullable `env.redactor` passed into test `SelfEditJobsService` options and unparsed `Response.json()` values typed `unknown`. API type checking was not reached because the wrapper stopped at root failure. No final guard/build/native integration or independent composition review was run for this WIP.
- All command sessions owned by this follow-up were collected as exited, including failed type/earlier test runs. API fixture cleanup ran; no installed worker/helper/app/model/key activity was started for this checkpoint. No current stale command is retained. This is not a global OS absence claim.
- Credentials, raw private evidence and build artifacts are excluded. Intended native/metadata source and tests are committed; no unrelated files or browser inventory edits are intended.

Actual disposable installed worker launch, discovery startup/retention gap, cancellation/recovery, prior unchanged proof, desktop ACK/release, rollback and all-owned-job stop acceptance remain unproved. Full Source/Driver execution stays unavailable. Root owns dev consolidation; no main merge, live user data action or user desktop restart occurred.
