Status: Partly implemented (2026-12-14), built on dev: S1 catalogue (backend, protocol/SDK, hosted tools automation_script_create/update/get/list, editor UI), the run state union with a fenced lease reducer and table tests (tests/sessions/AutomationRunState.test.ts), grants, durable run admission with explicit runtime_unavailable rejection, artifact manifest services, and a read-only Runs tab in the app. Pending: the S0 Windows isolation gate FAILED, so managed execution stays disabled; S2-S5 and S7 (execution, real artifacts, auth state, recovery, packaging) need a passing S0 gate; automation_run_start/get/cancel/retry hosted tools are a pending gate (new tool descriptions need a benchmark report and a tests/guards/evidence-gate.json row); actual 40px/32px desktop geometry, WebView2 proof, the optional headed viewer and live proofs are pending native gates.

# Shared managed Playwright runner

## 1. Problem Summary

| Item | Decision |
|---|---|
| Evidence | [Investigation and source anchors](2026-12-13-playwright-runner-investigation.md); base `074d04cbbdbbc07930cb19e4006827a6c39a7c3e` |
| Scope | Agent/UI create, edit, run, cancel, retry and inspect immutable browser automation revisions |
| Ownership | Session is required authority parent; optional project/workspace context derives from `ProjectBindings`, never a caller path |
| Desktop | Execute on local host through isolated worker; headed mode may show owned separate browser window |
| Web | Execute on server through isolated worker; client observes authorized API state/artifacts, never executes Node or receives raw Playwright/CDP |
| Preservation | Native Browser remains workspace browsing; WebView2 app tests remain isolated test fixtures |
| Non-goals | Personal-browser attach, shell/app UI automation, arbitrary dependencies, extensions, mobile, scheduled runs, cross-host failover/resume |
| Gates/questions | Q1 Windows isolation; Q2 protected auth state; Q3 optional remote viewing; Q4 version maintenance; Q5 quotas/retention, as investigated |

## 2. Current Flow Graph

```text
Dock -> BrowserSurface -> trusted nativeBrowser -> Windows child WebView2 -> workspace profile
                       -> plain-web loopback preview
Agent -> candidate_view -> installed Edge/Chrome via playwright-core 1.49.1 -> bounded snapshot -> close
test:webview2 -> clean app fixture + test-only shell CDP -> app UI checks
SDK -> protocol Dispatcher -> IHost -> session services/access -> UOW -> transactional EventBus -> central UI invalidation
Missing: script catalogue, immutable run snapshot, durable worker cancellation, run artifact manifest, managed browser bootstrap
```

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart TD
  Author[UI or agent author] -->|R1 save with expected_revision| Script[session script + immutable revision]
  Script -->|R2 run exact revision| Admit[scope/access + execution grant]
  Admit -->|R3 persist queued request| Queue[UOW run + EventBus fact]
  Queue -->|R4 lease epoch| Supervisor[host supervisor]
  Supervisor -->|R5 local desktop| Desktop[isolated local worker]
  Supervisor -->|R5 server web| Server[isolated server worker]
  Desktop --> Pinned[pinned Node / Playwright / Chromium]
  Server --> Pinned
  Pinned -->|R6 structured results| Finalize[bounded artifact finalization]
  Supervisor -->|R7 cancel/deadline/crash| Reap[fence / stop / confirm exit]
  Reap --> Finalize
  Finalize -->|R8 durable terminal + manifest| Read[authorized reads + EventBus replay]
  Read -->|R9| UI[shared SDK / queries / results view]
```

| ID | Rule | Observable acceptance proof |
|---|---|---|
| R1 | Create/edit append immutable source and metadata revision with optimistic concurrency | Two editors: one save wins, stale save conflicts; invalid source never executes; historical revision remains readable |
| R2 | Start names explicit revision/hash, placement, inputs, capabilities and idempotency key | Repeated same key/payload gives same run; changed payload conflicts; later source edit leaves run unchanged |
| R3 | Session access + token scope + tool policy + explicit capability grant intersect | Foreign tenant/session hidden; agent bypass/autonomous mode cannot widen worker/host grants |
| R4 | Run state is one discriminated union; lease owner/epoch fences writes and process controls | Duplicate/reordered/expired-epoch events do not resurrect or finish a retired attempt |
| R5 | Desktop and web use same isolated run engine with fresh browser process/context | Synthetic page storage and worker filesystem never cross runs; unavailable bootstrap/isolation returns explicit refusal |
| R6 | Logs/assertions/results/screenshots/traces/downloads are bounded and access-controlled | Failed assertion produces failed outcome and evidence; oversized/bad-path artifact cannot escape or exhaust quota |
| R7 | Cancel/deadline affects actual execution and reaps owned tree | Remote cancel and infinite-loop worker reach terminal within stop budget; unrelated process survives |
| R8 | Persisted transitions publish through transactional EventBus, every fact includes session_id | Rollback emits nothing; reconnect/gap refetch and crash recovery yield one durable outcome |
| R9 | UI/SDK/agent share contract; viewing has explicit authority | Web can save/run/cancel/retry/read allowed runs; no browser endpoint, profile path, app token or arbitrary input channel delivered |
| R10 | Versioned runtime/bootstrap manifest controls reproducibility | Clean supported machine installs explicit package/browser bundle; missing/offline/corrupt/mismatch fails clearly without surprise download |
| R11 | Protected auth state and origin-bound secret grants are distinct from source/results | Revoked/foreign profile denied; secrets absent from ordinary logs/history; sensitive trace capture follows explicit grant |
| R12 | Teardown/recovery/retention have durable ownership | Killed host leaves no active worker after recovery deadline; abandoned temp blobs/files are reconciled without deleting shared bytes |

### State/event transition table

- Owner: proposed pure `automationTransition` in the sessions automation feature; `AutomationPhase` and `AutomationEventKind` follow `as const` pattern.
- Commands: save, run, cancel, retry, delete, grant; facts: saved, admitted, claimed, started, stop_requested, execution_ended, finalized, lease_expired.
- Persistent run union: `awaiting_approval | queued | starting | running | stopping | finalizing | terminal`.
- Terminal member owns `outcome: succeeded | failed | cancelled | timed_out | rejected | lost`, finish time and manifest; active members own worker identity/epoch only where legal.

| Current | Fact / condition | Next | Atomic effect / stale handling |
|---|---|---|---|
| absent | admitted; grant required | awaiting_approval | Pin source/input/policy hashes; persist approval correlation, deadline and run ID |
| absent | admitted; matching valid grant | queued | Commit idempotency claim + run + fact |
| awaiting_approval | approved; source/policy hash still exact | queued | Bind grant and recheck session/host authority |
| awaiting_approval | denied / grant expired | terminal rejected | No worker; reason retained |
| awaiting_approval or queued | stop_requested / queue deadline | terminal cancelled / timed_out | No worker; single compare-and-swap terminal write |
| queued | claimed | starting | Lease owner + new epoch + child identifier; commit before launch |
| starting | started; same epoch | running | PID/container identity verified, start deadline fixed |
| starting or running | stop_requested / deadline / resource breach | stopping | Record reason, revoke worker authority, signal owned supervisor after commit |
| starting or running | execution_ended | finalizing | Candidate result from matching epoch; stop accepted first takes precedence |
| stopping | execution_ended or forced exit confirmed | finalizing | Outcome preserves accepted stop reason; partial artifacts only |
| finalizing | finalized / artifact budget expired | terminal | Commit bounded manifest + outcome; finalization failure downgrades success to failed |
| active worker phase | lease_expired / worker crash | stopping | Fence old epoch; reap matching process/container; final result lost unless prior stop reason exists |
| terminal | any duplicate/late fact | terminal | No mutation; record bounded diagnostic only |
| terminal | retry command | old terminal + new queued/awaiting_approval run | New run ID/context/epoch; retry_of reference; fresh authority check; never revive old run |

| Invariant | Enforcement |
|---|---|
| One immutable run request | Snapshot exact source bytes/hash, manifest/API version, inputs, session/project binding, grant hash; edits produce a revision |
| Exactly one terminal outcome | Conditional version/epoch updates; terminal writes immutable; execution may have partial external side effects |
| Cancel/completion race is explicit | First committed stop or execution-end transition wins; terminal cancel is idempotent and reports already ended |
| Cleanup uncertainty is visible | Remain stopping while exit unproven; mark executor unhealthy/quarantine and reject new claims; never label cancelled with live work |
| No duplicate automatic side effects | Lease loss does not auto-relaunch; recovery marks lost after reaping; retry requires explicit request and renewed grant |
| No authority from UI scope | Tenant/caller from host; session required; project binding validated; paths never supplied as authority |
| All automation facts private | Nonempty session_id plus run_id/revision/epoch only; script source, URLs, credentials and logs excluded from bus |
| No credential bridge to website | No Tauri/SDK bindings, host objects, app tokens, browser endpoints, shell profile or engine environment inside page |
| Bounded worker outside event loop | Supervisor wall-clock deadline/kill tree independent of script timers, browser timeout or API request lifetime |
| Launch races cannot orphan work | Supervisor owns child identity before acknowledging launch; stop fences pending launch; any late-created child is reaped before exit confirmation |

## 4. Key Changes

### Actual owners and proposed additions

| Existing owner | Proposed responsibility / addition | Proof required |
|---|---|---|
| `packages/core/src` | Pure script manifest/API version and naming constants; no Playwright runtime import | Browser-safe package dependency guard |
| `packages/sessions/src/services` and records/repositories | Automation service, reducer, scoped CRUD, immutable request and run state; reuse access/UOW/document-version primitives | Transition tables and cross-tenant storage tests |
| `packages/storage/src/orm/mikro` | automation_scripts, automation_runs, automation_artifacts; append source through document_versions kind; explicit column mappings/indexes/migrations | SQLite/libSQL/Postgres consistency and rollback proof |
| `packages/host/src/Host.ts`, methods and `ProjectBinding.ts` | IHost facade, placement/capability admission, supervisor lifecycle, project resolution | Same API through local host and server; dispose/drain tests |
| Proposed server-only `packages/playwright-runner` | Node 24 worker bundle, Playwright Test wrapper/config/reporter, browser launch/artifact staging; imported only by host adapter | No UI/SDK/runtime dependency leak; packaged offline smoke proof |
| `packages/agent/src/tools/Hosted.ts`, tool names registry, host wiring | automation_script_create/edit/get and automation_run_start/get/cancel/retry hosted tools; all mutations/run approvals use existing policy path | Agent and API converge on same service; no direct filesystem/shell bypass |
| `packages/protocol/src/methods`, `Scopes.ts`, generator | automation.* catalogue with wire snake_case; generated schema/OpenAPI/client contracts through existing generation owner | Protocol conformance and unbound-method checks |
| `apps/agent-harness-api/src/Bindings.ts`, Dispatcher, Origin/Auth | Bindings with server caller; authenticated bounded byte reads/view transport | Origin, scope, session ACL and malformed request tables |
| `apps/agent-harness-client-sdk/src/Client.ts` and generated types | Same REST/WS/local transport calls, no Playwright package exports | Typecheck and transport parity |
| `packages/event-bus/src/Types.ts`, storage `Emit.ts` | Shared typed automation facts; transactional append; no second event emitter | Rollback, duplicates, replay and privacy tests |
| App `features/events/useBusInvalidation.ts`, query keys | Automation query invalidation and gap/refetch; feature-owned UI reducer | Existing demo bus fault helpers prove stale/reconnect behavior |
| App dock/pane owners, theme tokens | Dedicated automation editor/result view; optional run-view pane; preserve native Browser owner | Actual 40px rows/32px controls including overridden tokens at desktop widths |
| `packages/sessions/src/files/FileStore.ts`, session files services | Reuse blobs; run artifact manifest with ACL, no automatic attachment/ingestion | Artifact read/retention/promotion and orphan reconciliation |
| `packages/plugin-secrets`, secret port | Late scoped credential materialization and redaction, separate automation grant checks | Synthetic origin/tenant/revocation tests; never use real accounts |
| `scripts/BuildSidecar.ts` and desktop/server packaging owners | Ship runner resource separately from compiled Bun sidecar; manifest/hash/version checks | Clean install/update/uninstall and offline mismatch checks |

### Proposed API table

- Namespace, routes and scopes below are proposals, not existing methods; register once in protocol catalogue and generate derivatives.
- Prefix: `/api/v1/harness/automation`; all IDs opaque; server derives session/tenant from stored owner and authenticated caller.
- Proposed scopes `automation:read`, `automation:write`, `automation:run`, `automation:view`, `automation:auth`; add constants to existing Scope owner.

| Method / HTTP suffix | Inputs / result | Authority |
|---|---|---|
| automation.scripts.create / POST scripts | session_id, name, source, manifest -> script + revision + sha256 | automation:write + session Run; saving never executes |
| automation.scripts.update / PUT scripts/{script_id} | expected_revision, source, manifest -> next revision; conflict 409 | automation:write + session Run |
| automation.scripts.list/get / GET scripts or scripts/{script_id} | session_id/cursor or script_id/revision -> scoped source/history | automation:read + session View |
| automation.scripts.delete / DELETE scripts/{script_id} | expected_revision -> tombstone; pinned run source retained | automation:write + session Admin |
| automation.runs.start / POST runs | script_id, revision, inputs, execution_target, headed, grant_id?, idempotency_key -> accepted run | automation:run + session Run + host/tool/capability intersection |
| automation.runs.list/get / GET runs or runs/{run_id} | session_id/cursor or run_id -> state, limits, manifest, assertions | automation:read + session View |
| automation.runs.cancel / POST runs/{run_id}/cancel | idempotency_key -> accepted stop or already terminal | automation:run + session Run |
| automation.runs.retry / POST runs/{run_id}/retry | idempotency_key, grant_id? -> new run with retry_of | Same as start; same revision/input defaults; no automatic retry |
| automation.artifacts.list/read / GET runs/{run_id}/artifacts[/{artifact_id}] | cursor/range -> bounded metadata/bytes | automation:read + session View; sensitive capture requires matching capture authorization |
| automation.view.open/close / POST runs/{run_id}/view[/{view_id}/close] | read-only view ticket / revoke -> expiring run-scoped stream | automation:view + session View + capture grant; no control input |
| automation.auth.create/delete / POST auth or DELETE auth/{auth_id} | synthetic/manual setup intent or opaque ref -> status only | automation:auth + session Admin + explicit human grant; never return storage state |
| events.subscribe/read (existing) | add automation event types | Existing EventsRead scope + session filtering |

- Errors: add codes in `AiErrorCode`/wire owner for runtime_unavailable, isolation_unavailable, version_conflict, grant_required, grant_expired, policy_denied, resource_limit, run_not_found; final spelling settled with protocol review.
- HTTP calls return promptly after admission; disconnect/HTTP request timeout does not cancel a durable run.
- API user grant records source hash, target origins, file IDs, auth refs, capture policy, deadline and limits; approval answers only that immutable request; source/policy changes invalidate it.
- Agent tool policy can require an existing approval ask; human API/UI action grants through authenticated trusted controls; neither route bypasses host ceilings.
- CRUD runs require session View/Run checks in addition to scope; script deletion/admin and auth control follow explicit stronger policy.

### Script and runtime contract

| Boundary | Proposed v1 support | Excluded / handling |
|---|---|---|
| Source | UTF-8 TS/JS module, single default async function; parameters page, context, expect, inputs, run; 256 KiB source cap | No user-supplied config, reporter, global setup, package installation or arbitrary dependency graph |
| Wrapper | One generated Playwright Test case per run; workers=1, retries=0; fixed fixtures/config; custom trusted reporter bridges results | User code can falsify its own checks; reports are script evidence, not independent correctness/security attestation |
| Navigation/actions | Page/Locator/Frame navigation, role/text/CSS locators, click/fill/select, keyboard/mouse, bounded waits | Timeouts clamped to run remainder |
| Assertions | `expect` generic/page/locator matchers, web-first retries, named steps; structured pass/fail/error with source location | Snapshot comparison only against explicit revision-pinned baseline artifacts; no silently updated baselines |
| Evaluation/events | page/frame evaluate and evaluateHandle, page console/error/request/response, dialogs, popup handling within run | Evaluation stays page realm; no Node/service bridge exposed with exposeBinding/exposeFunction |
| Context/pages | One managed context; max four pages including popups; viewport/locale/timezone/device emulation and cookie state within grant | Browser launch/connect/CDP/persistent-context control not a supported script API; no profile paths |
| Network | Route interception/mocking and context request APIs within egress grant; service workers blocked v1 | Interception is not network enforcement; every underlying socket subject to isolated network broker |
| Upload/download | Upload approved staged file IDs; save downloads and screenshots through run artifact helpers | Native host file picker, arbitrary paths, file://, external protocols denied; generated safe output names |
| Capture | Screenshot, trace, console, stdout/stderr, JSON result and assertion records; partial artifacts on failure | Video/HAR opt-in later; unbounded result objects and raw protocol logs unsupported |
| Imports/host JS | Runtime facade and matching bundled assertions; compilation/import checks improve diagnostics only | OS isolation is the security boundary, not AST rules, Node vm, context isolation or a Promise timeout |

- Supported API list is a compatibility contract, not a JavaScript security membrane: raw Playwright objects can expose related handles; all reachable handles/processes remain inside the single isolated run with no shared browser or host authority.
- Supervisor validates worker messages, sizes, relative artifact identities and state transitions as untrusted input; script-supplied result fields cannot grant access, alter deadlines or choose storage keys.

| Dependency/version | Proposed ownership and installation |
|---|---|
| Playwright | Runner pins `@playwright/test` and its matching Playwright/core transitives to 1.66.0 with lockfile; package browser manifest fixed; current root 1.49.1 test tool retained until independently migrated |
| Browser | Chromium / Chrome for Testing 160.0.8195.19, revision 1259, corresponding headless shell; exact tagged [manifest](https://raw.githubusercontent.com/microsoft/playwright/v1.66.0/packages/playwright-core/browsers.json) |
| Support claim | Initially Windows 11 x64 local and Ubuntu 24.04 x64 server on Node 24; all require smoke/containment gates; Firefox/WebKit/branded channels not v1 supported |
| Desktop packaging | Build pipeline creates signed/hash-verified runner resource + Node runtime + browser cache; sidecar discovers private manifest; no Playwright import in UI or browser SDK |
| Server packaging | Deployment image pins Node/package/browser/OS dependencies together; nonroot and Chromium sandbox enabled; no exposed run-server port |
| Bootstrap lifecycle | unavailable -> installing -> ready or failed; explicit install/update request, bounded progress, atomic staged activation, rollback to previous verified bundle, disk preflight |
| Missing/offline | Return runtime_unavailable with administrator/user action; no run-triggered download, global browser install or sudo/system dependency mutation |
| Concurrent upgrade | In-flight attempts retain pinned bundle lease; new runs select activated bundle; reclaim only after no leases; record actual browser version and bundle digest in results |
| Security maintenance | Q4: repin all runtime dependencies together after security review and fixture matrix; never silently use latest or user Chrome/profile |

### Authority, credentials and client capabilities

| Actor/resource | Allowed authority | Enforced boundary / acceptance probe |
|---|---|---|
| Trusted supervisor | Read run grants, lease store, resolve selected secret refs, publish manifests | Never loads script into host process; environment allowlist; child receives no engine/API/database/master-key authority |
| Agent-authored script | Operate approved run pages, inputs, selected upload files, authorized site state | Executable untrusted code in separate restricted OS worker; arbitrary JS cannot reach host env/files/network; no broad trusted-code exception |
| Website content | Normal web APIs for approved sites; intentional target-site credentials only | No Tauri, Node integration, app storage/tokens, shell CDP or runner IPC objects; hostile frame/worker probes included |
| Network | Exact granted origins and redirect destinations; separate explicit local development endpoint grant | OS namespace/firewall plus broker-controlled DNS/connect; block loopback/private/link-local/metadata by default; revalidate DNS rebinding/redirects and IPv4/IPv6; WebSocket/WebRTC/QUIC bypass attempts fail |
| Engine/shell addresses | Always denied for general managed runs, including protected app origins/ports | No host-network mode; page/request/service-worker sockets cannot reach app auth or debug servers; shell tests use separate fixture pipeline |
| Filesystem | Read-only runner/browser bundle and approved upload staging; per-run writable scratch/download tree | No project/workspace mount by default; no home/profile/key dirs; path traversal, symlink/reparse point and filename attacks tested |
| Secrets | Resolve named tenant/caller references only after grant, bound to intended site/origin | No arbitrary env/file secret scheme or app/provider credential inheritance; automation allowlist narrows existing SecretStore scope |
| Login state | Fresh context default; optional user-authorized snapshot into protected encrypted automation state, opaque ID | Separate from workspace Browser/personal profiles; session/tenant/caller ACL, expiry/revocation and key lifecycle; no state file in git/history/artifacts |
| State cloning | Each attempt copies approved snapshot to fresh context; optional save-back as new state revision | No shared mutable profile; compare-and-swap save-back, explicit grant; expired/revoked snapshot stops further use; never auto-export |
| Credential limits | Script/page can observe intentionally supplied website credentials and authenticated responses | Origin grants reduce exposure, not confidentiality against authorized target or script; capture may contain tokens/screens/PII; no complete redaction guarantee |
| Capture policy | Separate explicit sensitive capture permission; default omit credential-entry screenshots/network bodies, redact text logs | Raw trace restricted; disable during sensitive steps or reject raw trace unless opted in; scrubber alone cannot sanitize pixels/encoded data |
| Desktop viewer | Optional separate owned headed browser; visible run badge; close -> stop command | No shell browser attach; user interaction can change run evidence, recorded as interactive mode; no unrecorded claim of deterministic test |
| Web viewer | Status, assertion steps, logs, artifacts and bounded read-only frames; optional isolated remote desktop later | No direct browser/protocol handle, server display access, personal local profile, file picker or arbitrary keyboard/mouse transport |
| View ticket | Short-lived, authenticated, run+viewer bound, revocable; image data only | Replay/reconnect rechecks session access; never put bearer secret in website URL; frame content inert in trusted UI |
| Trace/download view | Authenticated byte read, safe content disposition, MIME checks, isolated viewer origin without app credentials | No rendering downloaded HTML or trace page snapshots in privileged shell origin; no automatic trace.playwright.dev upload |

- Windows Q1 gate: AppContainer/restricted-token/network-broker or equivalent local isolation must prove Node/Chromium launch, nested process capture, headed compatibility and deny probes; JobObject alone is cleanup only.
- Linux gate: isolated per-run container/VM, nonroot user, kernel browser sandbox, read-only root, no host sockets, bounded cgroup resources and egress broker; stock Playwright image alone is insufficient.
- Fail closed when required OS/network enforcement is unavailable; UI reports capability unavailable, without silently falling back to unrestricted host execution.

### Deadlines, concurrency, storage and recovery

| Resource/event | Proposed default / ceiling | Owning enforcement |
|---|---|---|
| Approval / queued lifetime | 5 minutes approval; 10 minutes queue | Host service expiry events; no worker before approval |
| Launch / run | 30s launch; 120s execution default, 600s maximum | Supervisor monotonic deadline plus persisted UTC deadline for recovery |
| Actions / navigation / assertions | 15s / 30s / 5s, clamped to remaining execution budget | Fixed runner config; host kill deadline independent |
| Stop / finalization | 5s graceful then force kill; 10s artifact finalization | Supervisor tree/container identity; exit confirmation required |
| Lease | Heartbeat 5s, expiry 20s | Durable owner+epoch; host recovery fences/reaps; heartbeat is control-plane lease maintenance, not UI polling |
| Process / memory / CPU | 32 processes, 1 GiB memory, 2 CPU quota, 4 pages | OS job/cgroup containment; fail/quarantine if limits cannot be enforced |
| Disk/output | 512 MiB scratch; 32 MiB/artifact to match current file ceiling; 128 MiB/run aggregate; 100 artifacts | Supervisor streams counters; truncation markers; disk quota; stop on artifact/disk breach |
| Logs/results | 2 MiB log/run, 16 KiB record, 1 MiB JSON result, 5k assertion records | Bounded channels, redaction, truncation/backpressure; no bus streaming of log bodies |
| Concurrency | Desktop 2 active/host; server 4/host; 2/session, 4/tenant, 20 queued/session | Transactional claim/admission counters; configurable lower host ceilings; queue fair by tenant/session |
| Profile access | Fresh process/context per attempt; auth snapshot cloned, not locked mutable shared profile | No browser pooling v1; future persistent profile requires tenant/session ownership and exclusive lease |
| Cancellation delivery | Persist stop request + EventBus fact; owning supervisor subscribes via durable consumer | Dedup by run/epoch/version; remote stop signalled, unlike current cross-process job cancel |
| Reconnect/replay | Existing event seq cursor, gap -> snapshot refetch, run version guards | SDK/EventBus and central invalidation; browser process continues through client disconnect |
| Host/process crash | Epoch fence, identify exact named child/container by owner token + creation identity, reap, partial finalize, lost | No PID-only kill; no auto-retry of browser side effects; no browser session resume claim |
| Graceful drain | Reject new starts, stop accepting claims, bounded stop/reap/finalize active workers | Host lifecycle owner; no unbounded wait on shutdown |
| Artifact persistence | Stage bytes, hash/size, put through IFileStore, commit manifest and terminal together | Blob intent/reconciliation ledger covers put-before-row crash; never claim filesystem+DB atomicity |
| Retention | Scratch removed at terminal; artifacts 7 days default, logs/results 30 days; auth state max 24h default | Host-owned bounded collector, reference-aware deletion and audit; pinned revisions retained while runs reference them |
| Session deletion/revocation | Fence active runs and revoke views/state; reap before removing authority records | No new grants; event privacy preserved; deletion collector obeys shared blob references |
| Cleanup failure | Persist cleanup debt and quarantine executor/profile; bounded retries with operator visibility | Never delete outside resolved owned task root; preserve incident evidence without credentials |

## 5. Implementation Steps

| Slice | Observable vertical behavior / owners | Acceptance proof / release gate |
|---|---|---|
| S0 — R3/R5/R10 | Package and isolation feasibility on synthetic fixture only; runner packaging/host adapter | Windows 11 and Linux cold-launch, hostile JS/page/frame/worker deny probes, actual sandbox status, fixed browser version; no user account/state; stop here if Q1 fails |
| S1 — R1/R3 | UI/API/HostedTool create/edit/get immutable script; sessions service/storage/version primitives | Focused revision conflict/hash/preservation tables; cross-session/tenant 404; source never auto-executes; secrets not embedded |
| S2 — R2/R4/R5/R7/R8 | Start -> claim -> isolated local/server page -> one assertion -> terminal; shared protocol/SDK | Same synthetic fixture through desktop local and web server; idempotency race, launch failure, cancel during start/run, hard deadline/infinite loop, stale epoch and rollback |
| S3 — R6/R8/R12 | Screenshot/trace/download/log/assertion results through manifest and safe result UI | Failure trace includes assertion records, download saved before close, quota/path/XSS probes, blob orphan recovery, explicit attachment promotion |
| S4 — R3/R11 | Approval grant and optional protected auth-state setup/use/revoke | Synthetic login only; exact revision/origin/file grant, approval expiry, tenant denial, credential capture policy and revocation; no real-account gate shortcut |
| S5 — R4/R7/R8/R12 | Concurrent queues, remote cancel, disconnect/replay, host crash and recovery | Two host processes race one claim; worker tree stopped on remote cancel/crash; terminal once; bus duplicate/reorder/gap; fair queue and retention references |
| S6 — R9 | Shared editor/results/dock integration and optional headed local view | Desktop actual geometry/token override proof; web sees run state/artifacts and read-only capture; reconnect/revocation; native Browser remains independent |
| S7 — R9/R10/R12 | Packaged opt-in release and truthful user docs | Clean install/update/offline/corrupt bundle, disk-full, cancel bootstrap, runtime absence, uninstall owned files; full platform matrix; coordinator indexes specs and moves built behavior to docs |

- [ ] S0: settle Q1 with recorded isolation evidence before exposing run tools.
- [ ] S1: extend protocol catalogue first; generate via `bun run protocol:generate`; keep generated owners unchanged.
- [ ] S1–S6: run focused table tests and transport conformance per slice; one behavior per case, no duplicate BDD steps.
- [ ] S2/S5: reuse existing session/job notification delivery only through a linked record; do not let job terminal state substitute for process exit.
- [ ] S4: settle Q2 encryption/key lifecycle and user setup UX before persisting login state.
- [ ] S6: settle Q3 only if server live viewing is shipped; otherwise explicitly report read-only artifact/status capability.
- [ ] S7: reverify Q4 pinned runtime/security policy and Q5 quota sizing under synthetic workload.
- [ ] Integration: `bun run test:guards`, targeted conformance/typecheck, `bun run docs:check`, then one full `bun test` at a time; all long runs backgrounded with logs, elapsed progress and internal stale timeouts.
- [ ] Documentation: add built usage/API/security limits to docs with implementation; coordinator owns shared docs/specs indexes.
- [ ] Evidence gate: any eventual tool description or prompt text change requires benchmark report and evidence-gate row update first; this plan changes no guarded text.
- [ ] Limitations: no browser/platform feasibility, clean install, sandbox, performance, headed streaming or real authentication proof exists from this research task.
