Status: Implemented on the feature branch; independent review and integration remain required.

# Fixed-Host resource API tenant admission

Baseline: `03922a2c5114433443b964cc5069cbe68e6b1d23`; branch `api-tenant-admission`. Investigation input: the coordinator-supplied `full-browser-investigation/.tmp/api-tenant-admission-review.md`. All verification used disposable synthetic authentication, temporary storage and ephemeral test servers on this machine. No real credentials, user data, live server shutdown, desktop restart, main merge or push was used.

## Invariant and responsible owners

Protected resource catalogue calls must retain authenticated tenant authority until admission: `ApiCaller.tenant === host.tenant` before parameter parsing, binding invocation, event-head lookup or stream priming. The former Dispatcher admission checked only scope; Bindings then erased tenant by projecting `AiCaller`, making the same authenticated caller id in another tenant indistinguishable from the owner. The default Host also treated `default` as a wildcard resource tenant. Deletion/sessionless event shortcuts independently bypassed resource authority.

| Existing state / trigger | Legal result | Owning check |
|---|---|---|
| Public catalogue request | Public response; no tenant requirement | Dispatcher public scope |
| Protected request or subscription, matching tenant and scope | Invoke the existing binding | Dispatcher shared admission |
| Protected request or subscription, foreign tenant | `forbidden_scope` / 403, no binding or primed item | Dispatcher shared admission |
| WebSocket authenticating, matching tenant | Existing authenticated connection state | WebSocket hello |
| WebSocket authenticating, foreign tenant | `auth.error` then 4401 | WebSocket hello |
| Authenticated connection, periodic authority unchanged | Retain connection and streams | Existing revalidation timer |
| Authenticated connection, tenant/caller/scopes/token id/limits changed or credential invalid | `closed: access_lost`, abort streams, clear presence/timers, close 4401 | Existing WebSocket close/teardown owner |
| Stale failed authentication completion after connection changes | Ignore | Existing connection identity fence |
| Existing subscription, Host tenant remounted | Refuse the next item before delivery; periodic WS validation also closes | Dispatcher generator and WebSocket lifecycle |
| Resource fact, recorded matching tenant | Check the current resource policy | Shared Host event view |
| Deleted session/project, recorded matching tenant | Deliver only to recorded owner | Tombstone provenance and watch filter |
| Foreign or unknown sensitive event provenance | Withhold, live and replayed | Shared event visibility |

No parallel lifecycle flags or competing event emitter were added. Reconnect starts a new admission; an existing subscription is never silently reassigned to a new identity.

## Delivered slice and API semantics

- `Auth.admitHostTenant` is reused by both Dispatcher paths, WebSocket hello/revalidation and non-catalogue shutdown. Authentication itself remains tenant-bearing and reusable by the model API. `sessions.create` with a foreign credential now refuses instead of creating an unusable foreign resource. The error deliberately precedes feature-specific binding errors.
- The fallback access seam uses `OwnerOnly(liveTenant)` even for literal `default`. Explicit custom policies remain deployment-owned choices; this is not a new per-call multitenant Host model.
- `events.read`, `events.subscribe` and `host.changes` require tenant provenance. The existing transactional repository append captures session `tenant` and `owner_id`; deletes retain the pre-delete authority, and unknown ids emit no tombstone. Project facts carry their own tenant/owner. Current session access also requires the row tenant to match Host; project access uses the existing project membership/policy helper through its public services entry.
- `sessions.watch` keeps its existing wire shape, with only the deleted id in its payload, but checks the retained owner and tenant before sending. Deleted-resource notices are intentionally narrower than arbitrary custom policies: nonowner viewers receive no tombstone. Host announcements record Host tenant; notification producers resolve the session tenant and withhold unknown/sessionless authority.
- No database columns, envelope fields, schema version, migration or second bus were added. Provenance lives in the existing event JSON and retains commit/rollback visibility. The shared JSON metadata proposal was reported to the coordinator before owner edits.
- Untagged deployment-global metadata is explicitly limited to UI plugin installed/removed/changed and plugin enabled/disabled. A stamped foreign tenant is still refused. Raw `external.*` hook data is withheld from client event views even if its body contains `tenant`; internal hook delivery and body data are unchanged. Other sessionless facts require producer-recorded matching tenant.
- Public health remains public. `host.events` remains a Host-wide operator feed, with its existing operator scope, after matching-tenant admission; it is not filtered by resource owner. Shutdown needs matching tenant plus operator scope before scheduling any stop. The model API under `/api/v1/ai` retains its independent authenticated tenant context, including generation lookup isolation.

Automation ownership was coordinated with `ctx_82114edd96e4`. Its uncommitted Bindings/service/protocol changes were not copied or overwritten. Its local automation guard remains useful when Bindings are reached directly; integrated foreign-tenant HTTP fixtures must expect the earlier shared `forbidden_scope` error.

## Verification

Evidence logs are task-local ignored artifacts under `.tmp/`; the commands below are reproducible from this branch. Baseline comparisons temporarily loaded only modified product source files from the exact baseline Git objects and restored every implementation byte in `finally`; HEAD and branch never changed.

- Baseline `.tmp/baseline-admission.log`: four default/named direct-admission and WS-hello cases fail because foreign authority is accepted. Baseline `.tmp/baseline-events.log`: both corrected stored-row/event cases fail; default exposes the foreign stored row and named Host broadcasts a foreign deletion. These baseline runs use the final valid synthetic fixture, correcting an initial test setup that called the repository's nonexistent `create` instead of `add`.
- `.tmp/tenant-final.log`: 23 pass, 0 fail, 103 assertions across the tenant integration and event-visibility files. Covers same caller id in two authenticated tenants, default/named Hosts, direct dispatch, REST, WS hello/requests, shared subscriptions, no new facts after refusal, live/replayed/deleted/sessionless events, owner/project visibility, untrusted inbound tenant claims, retained model generation tenant, issuer authority changes, Host remount and unchanged-credential positive control.
- `.tmp/affected-after.log`: 215 pass, 0 fail across 14 files: Dispatcher, REST, WS, event pages, all watch transports/reconnect/resume, Host operator feed, model API auth, Host changes/snapshots and notifications. Subsequent targeted coverage adds Host remount, limits and project/metadata cases. The paging test now awaits the starting head before creating rows; its old unawaited read raced the writes.
- `.tmp/final-affected.log`: final combined slice run, 264 pass, 0 fail, 955 assertions across 17 files, including the expanded tenant fixture and transactional storage tests. `.tmp/webhooks-final.log`: 78 pass, 0 fail across seven webhook/API files; signed inbound bodies still reach internal consumers unchanged, client views refuse their untrusted tenant claims, and delivery-failure facts retain the subscription tenant.
- `.tmp/adjacent-final.log`: 47 pass, 0 fail across automation catalogue, self-edit and notification API tests. The automation fact privacy fixture now expects the two shared authority metadata fields while still excluding source, names and hashes; its implementation owners were informed before this fixture-only adjustment. Combined final focused coverage is 389 passing cases. A final deletion-provenance lock check also passes all 17 EventsEmitted cases in `.tmp/delete-final.log`.
- `.tmp/storage.log`: 35 pass, 0 fail across EventsEmitted and ProjectFacts; provenance shape/value checks and existing commit/rollback/no-op facts remain green.
- `.tmp/extended.log`: 711 pass, 5 fail across conformance, event bus/process/proof, projects, Host config and auth. The five failures are independently reproduced with baseline source in `.tmp/baseline-known.log`: catalogue cases omit ten existing methods, and four Config model cases have missing provider/offering configuration (`unknown_provider`). They are outside this slice and were not hidden or weakened.
- `.tmp/typecheck-final.log`: full `bun run typecheck` passes, including every package and app. Initial root/API checks also passed. `.tmp/guards-after.log`: `bun run test:guards` passes, 49 cases; the deep-import ratchet was respected by reusing the sessions public services entry. `.tmp/docs.log`: `bun run docs:check` passes.
- `.tmp/build-supported.log`: sidecar bundle passes, 2021 modules, using `bun build apps/agent-harness-api/src/Sidecar.ts --target=bun --external=playwright-core --outdir=.tmp/build`. This matches the external dependency policy in `scripts/BuildSidecar.ts`. An initial raw bundle without that exclusion failed on Playwright's optional Chromium BiDi/Electron imports; no dependencies were installed or changed.
- One command reached its internal timeout: the first full typecheck was stopped at 120 seconds (`STALE: bun run typecheck`); no descendant compiler processes remained. It was rerun with a 300-second timeout and passed in 88.4 seconds. No command was left stale and no unrelated process was stopped.

## Limits and integration gate

Old sensitive event rows without provenance are withheld; no backfill guesses authority after deletion. Clients should resync visible resources when upgrading mixed/old producers. Floor/head/seq/gap remain global log metadata and reveal aggregate activity, not hidden payloads. Internal bus publishers are trusted code; this change secures client admission and views rather than making arbitrary plugins an authentication boundary. Internal consumers, including outbound webhook routing, retain their existing contracts; a shared bus is not a claim of fully multitenant internal services. The revalidation interval bounds detection of issuer-side changes (zero disables periodic checks); captured tenant is additionally checked before subscription delivery. No native desktop, real provider, production token or security configuration was exercised. A full unrestricted repository test run was not performed; the documented extended baseline failures remain.

Independent review of admission, provenance, fail-closed compatibility and WS lifecycle is required before integration. No integration, main merge, push or runtime activation is authorized by this report.

## Independent-review follow-up: primed delivery admission

The independent static review of exact `6dcf90e2f17aea0fca55727f93abd1bedc309a25` found a P2 blocker: the tenant guard ran inside the source generator before `primed()` eagerly buffered its first result. A Host remount between subscription setup and the caller's first consumption could therefore deliver the cached old-tenant item without re-admission. This invalidated the original checkpoint's per-item delivery claim; the reviewer did not approve that checkpoint for integration.

`.tmp/primed-before.log` reproduces the gap with a disposable Host and a stored replay item: the first public `events.next()` resolves after remount when the test expects `forbidden_scope` (one failure). The correction moves the admission callback into the existing primed iterator's delivery owner, immediately before both the cached-head yield and every subsequent yield, removing the redundant inner source wrapper. Pre-binding admission and the existing iterator `finally` / `return` cleanup remain in place. The regression table exercises both unchanged-Host replay delivery and remount-between-priming-and-consumption refusal.

Follow-up verification: `.tmp/primed-regression.log` passes 128 cases across Dispatcher, Streams, WS, Events, WatchBus, WatchWs and TenantAdmission (including the reproduced negative case); `.tmp/primed-final.log` passes all 17 final tenant cases, including both table rows, with 91 assertions. API TypeScript checking passes in `.tmp/primed-types.log`; guards pass 49 cases in `.tmp/primed-guards.log`; docs check passes in `.tmp/primed-docs.log`; the supported sidecar bundle passes in `.tmp/primed-build.log`. No follow-up step went stale.

This follow-up requires independent review of its exact committed head and composed integration acceptance. The original reviewer report is the ignored local `.tmp/fixed-host-tenant-independent-review.md`; it reviews only the parent checkpoint, not this correction. No new worker, production probe, model request, desktop action, merge or push was started for the follow-up.
