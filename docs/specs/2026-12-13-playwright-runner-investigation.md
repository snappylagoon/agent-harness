Status: Investigated on 2026-12-13; proposed architecture only; no runtime feasibility proof.

# Shared Playwright runner investigation

## 1. Problem Summary

| Item | Finding |
|---|---|
| Scope | Managed agent-authored browser scripts for desktop and web, with one host contract |
| Inspected base | Local `main` and starting HEAD: `074d04cbbdbbc07930cb19e4006827a6c39a7c3e` |
| Placement | This machine; existing Orca worktree `playwright-runner-design` |
| Evidence class | Source inspection and authoritative documentation; existing reports are historical evidence, not rerun results |
| Deliverables | This investigation and [implementation plan](2026-12-13-playwright-runner-plan.md); coordinator owns index/integration |
| Exclusions | Implementation, installs, user-account automation, secret/data reads, prompts, merge/push/restart |

## 2. Current Flow Graph

```mermaid
flowchart LR
  Dock[PaneHost / layout scope] --> Surface[BrowserSurface]
  Surface --> Native[trusted shell nativeBrowser adapter]
  Native --> Rust[browser_command / Windows Wry child WebView2]
  Rust --> Profile[app-owned workspace profile]
  Surface --> Preview[plain web / unsupported: loopback iframe preview]
  Agent[agent candidate_view tool] --> Candidate[session-owned candidate target]
  Candidate --> Driver[dynamic playwright-core / installed Edge or Chrome]
  Driver --> Output[headless DOM / console / PNG then close]
  E2E[test:webview2] --> Fixture[isolated desktop fixture + shell CDP]
  Fixture --> Tests[Playwright app UI tests]
  Client[web or desktop SDK] --> Dispatch[API Dispatcher / protocol schema]
  Dispatch --> Host[IHost / session services / access policy]
  Host --> UOW[storage unit of work]
  UOW --> Bus[transactional events + StoredBus]
  Bus --> Refresh[events.subscribe / useBusInvalidation]
```

| Verified owner | Source anchor | Verified capability / limit |
|---|---|---|
| Dock ownership | `apps/agent-harness-app/src/features/layout/PaneHost.tsx:275` | Browser uses `layoutKey(scope.kind, scope.id)` and pane ID; UI workspace scope is not session authority |
| Native/fallback split | `apps/agent-harness-app/src/features/browser/BrowserSurface.tsx:10` | Native Windows surface; local-preview fallback for web; no managed automation controls |
| Typed browser lifecycle | `apps/agent-harness-app/src/features/browser/Contract.ts:1` | Private shell commands, instance/sequence fencing; creating/live/failed/closed reducer |
| Native bridge | `apps/agent-harness-app/src/native/Browser.ts:6` | Tauri private command/channel; not an agent browser tool |
| Website profiles/security | `apps/agent-harness-app/src-tauri/src/browser/windows.rs:259`; [Browser documentation](../BROWSER.md) | Workspace-owned persistent profiles; no shell bridge/token; protected origins; ordinary local-network reachability remains possible |
| Candidate inspection | `packages/agent/src/tools/CandidateView.ts:67`, `:153`, `:210` | Installed browser discovery, headless launch, local URL restriction, 60s timeout, DOM/console/screenshot; no versioned scripts/assertions/history |
| Candidate packaging | `scripts/BuildSidecar.ts:60`; `package.json`; `bun.lock:65` | Root dev dependency `playwright-core` 1.49.1; compiled sidecar externalizes driver; no managed browser bootstrap |
| App test runner | `scripts/RunWebview2.ts:1`; `tests/e2e/support/Desktop.ts:61` | Built desktop fixture, clean data directory, test-only shell CDP, ten-minute per-spec stale guard; not product automation |
| Protocol/API/SDK | `packages/protocol/src/Method.ts`; `apps/agent-harness-api/src/Dispatcher.ts:19`; `apps/agent-harness-api/src/Bindings.ts:348`; `apps/agent-harness-client-sdk/src/Client.ts:152` | Schema-defined REST/WS and local transport, server caller identity, scopes, casing, typed client generation/building |
| Host/application | `packages/host/src/Host.ts:560`; `packages/host/src/methods/Files.ts:18`; `packages/sessions/src/services/SessionFiles.ts:47` | IHost delegates to services; service owns access and record/blob behavior |
| Files/artifacts | `packages/sessions/src/files/FileStore.ts:1`; `packages/sessions/src/services/SessionFiles.ts:1` | Tenant content-addressed Local/S3/Memory blobs; session attachment rows supply ACL; attaching can trigger ingestion; blob-before-row has orphan limitation |
| Sessions/projects/folders | `packages/sessions/src/Access.ts:29`; `packages/host/src/ProjectBinding.ts:75`; `packages/host/src/Workspace.ts:23` | Session view/run/admin and project view/admin; project/task folder resolution and mounted tool roots; none grant browser-network authority |
| Version history | `packages/host/src/methods/Versions.ts:38`; `packages/sessions/src/services/DocumentVersions.ts:192`; `packages/protocol/src/methods/Versions.ts:10` | Shared document versions/blobs and registration seam; public `versions.*` is tenant-admin scoped, not session script CRUD |
| Agent permissions | `packages/agent/src/tools/Hosted.ts:37`; `packages/agent/src/tools/Permissions.ts:11`; `packages/agent/src/tools/CandidateView.ts:248` | Hosted-tool seam; allow/ask/deny plus session narrowing; candidate_view labeled delete access; permission labels are not OS isolation |
| Jobs | `packages/sessions/src/services/SessionJobs.ts:1`; `packages/host/src/methods/Jobs.ts:18` | Persist/deliver background work and recover lost jobs; remote cancellation closes stored job without signalling remote work |
| Process cleanup | `packages/host/src/terminals/JobObject.ts:1` | Engine-wide Windows kill-on-close, can silently return false; no per-run resource sandbox |
| Secret owners | `packages/sessions/src/secrets/SecretStore.ts:43`; `packages/plugin-secrets/src/Store.ts:35` | Tenant/caller scope, late resolution, redactor registration; not automation-origin authorization or complete binary artifact sanitization |
| Bus persistence | `packages/storage/src/orm/mikro/repositories/Emit.ts:16`; `packages/storage/src/StoredBus.ts`; `packages/event-bus/src/Consumer.ts` | Transactional append and after-commit wake, persisted cursor/consumer leases; at-least-once consumers need idempotence |
| Bus visibility | `packages/host/src/methods/Events.ts:20` | `session_id` drives session view filtering; missing/empty ID currently delivers to any caller; never omit it for automation |
| UI refresh | `apps/agent-harness-app/src/features/events/useBusInvalidation.ts:12` | Central query invalidation, reconnect/refetch and retention gap handling; reuse rather than per-component subscriptions |
| API authority | `apps/agent-harness-api/src/Auth.ts:11`; `apps/agent-harness-api/src/Origin.ts:18` | Caller/tenant from server authentication, scope intersection, WS Origin checks; no-origin native requests still require authentication |

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart LR
  Trigger[agent HostedTool or trusted UI] --> API[shared protocol / SDK / IHost]
  API --> Admit[session access + immutable revision + capability grant]
  Admit --> Store[run and outbox event in one transaction]
  Store --> Supervisor[host-owned leased supervisor]
  Supervisor --> Local[desktop local isolated worker]
  Supervisor --> Server[web server isolated worker]
  Local --> Browser[owned pinned Chromium / fresh run context]
  Server --> Browser
  Browser --> Results[bounded logs / assertions / artifacts]
  Results --> Persist[blob manifest + terminal transaction]
  Persist --> Bus[existing EventBus / query refresh]
  Supervisor --> Stop[cancel / deadline / crash: fence and reap]
```

| ID | Proposed rule | Observable outcome |
|---|---|---|
| R1 | Session-owned versioned source; explicit revision on run | Edits cannot change queued or running code |
| R2 | One management contract, local desktop or server web placement | Same lifecycle/results; no implicit browser execution in web client |
| R3 | Browser state isolation plus separate code/network sandbox | Synthetic cross-session files, profiles, API authority and metadata unavailable |
| R4 | Durable cancellation/fencing and bounded cleanup | Remote cancel ends actual owned process tree; late completion cannot win |
| R5 | Artifacts and replay retain session ACL | Reconnected viewer sees consistent run and authorized results only |
| R6 | Preserve embedded Browser and app tests | No production shell CDP; existing browser behavior stays owned by native adapter |

## 4. Key Changes: authoritative research

| Source, accessed 2026-12-13 | Verified external fact | Design consequence |
|---|---|---|
| [Playwright browsers](https://playwright.dev/docs/browsers) | Releases require particular browser binaries; install is separate; branded channels exist | Pin package and browser manifest together; no arbitrary installed-browser default |
| [Release notes](https://playwright.dev/docs/release-notes) and [v1.66.0 browser manifest](https://raw.githubusercontent.com/microsoft/playwright/v1.66.0/packages/playwright-core/browsers.json) | Current docs list 1.66; tagged 1.66.0 maps Chromium 160.0.8195.19 / revision 1259, Firefox 162.0 / 1586, WebKit 27.2 / 2405 with macOS overrides | Proposed baseline 1.66.0 Chromium 1259; exact support remains gated on installation/platform smoke proofs |
| [Installation requirements](https://playwright.dev/docs/intro#system-requirements) | Current Node 22/24/26; Windows 11+/Server 2019+, macOS 14+, listed Debian/Ubuntu versions | Start with Node 24, Windows 11 x64 desktop and Ubuntu 24.04 x64 server; do not infer Bun or all platform support |
| [Browser contexts](https://playwright.dev/docs/browser-contexts) | Contexts isolate cookies and local/session storage | Fresh context per attempt; contexts are not a boundary around script host capabilities |
| [Authentication](https://playwright.dev/docs/auth) | Saved authentication state can impersonate users and should not be committed | Protected state reference; no plaintext source/history/artifact export by default |
| [BrowserType](https://playwright.dev/docs/api/class-browsertype) | CDP connection has lower fidelity; persistent contexts own a user data directory | Owned Playwright launch; no attach to shell/personal browsers; serialize any future persistent profile |
| [WebView2 integration](https://playwright.dev/docs/webview2) | Playwright testing uses remote-debugging arguments and `connectOverCDP` | Keep test-only WebView2 instrumentation separate from managed runs |
| [Tauri capabilities](https://v2.tauri.app/security/capabilities/) | Remote URLs can be granted IPC through explicit capabilities | Never grant managed websites shell capabilities or remote IPC |
| [Playwright Docker](https://playwright.dev/docs/docker) | Image has browsers/dependencies but not package; root disables Chromium sandbox; page warns against untrusted use; separate user/seccomp guidance; run-server has no built-in authentication | Matching image is packaging input, not isolation proof; no public run-server or raw browser endpoint |
| [Tracing API](https://playwright.dev/docs/api/class-tracing) | Library tracing omits assertion records; Playwright Test tracing includes them | Generated trusted Playwright Test wrapper and reporter; retain assertion results separately |
| [Assertions](https://playwright.dev/docs/test-assertions) | Web-first assertions retry until timeout | Expose `expect` with bounded timeout and collect structured outcomes |
| [Downloads](https://playwright.dev/docs/downloads) | Context-close deletes temporary downloads; save before close | Finalize accepted downloads into run artifacts before context teardown |
| [Trace viewer](https://playwright.dev/docs/trace-viewer) | Viewer provides DOM/network inspection and local/hosted viewing options | Treat trace as sensitive active content; authenticated isolated local viewer, no automatic public upload |
| [Windows AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) | Least-privilege file/network/process authority is a distinct OS boundary | Windows feasibility gate must prove compatible restrictions; no assertion that current host implements them |
| [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) | Process groups support termination and resource limits | Per-run containment and accounting; engine-wide existing helper alone is insufficient |

## 5. Implementation Steps: investigation disposition

| Decision | Disposition |
|---|---|
| Reuse | IHost/services/UOW, protocol catalogue/generation, SDK transports, HostedTool permissions, document version/blob storage, file store, transactional EventBus and central invalidation |
| Add only feature owners | Automation records/service/reducer and a server-only runner adapter; no parallel generic job framework, event emitter or browser pane rewrite |
| Version history ACL | Reuse underlying versions repository/hash/blob primitives behind session access; do not broaden admin `versions.*` or treat its current scrubber as executable-source preservation |
| Job integration | Optional linked background job for agent notification; automation run remains lifecycle owner and remote-stop owner |
| Artifact integration | Reuse blob store, add run manifests/ACL; explicit promote-to-attachment avoids automatic ingestion/model exposure |
| Trust | Agent source remains executable untrusted input until granted; reviewed runner supervisor is trusted; website DOM/scripts remain untrusted data |
| Desktop isolation | Windows restricted worker + network broker feasibility unverified; unsupported isolation fails closed; isolated local VM fallback is a later explicit product decision |
| Browser parity | Chromium first; Firefox/WebKit/channels/extensions/native Browser automation deferred |
| Open Q1 | Windows sandbox mechanism compatible with pinned Node/Chromium, headed display and origin egress; prerequisite to local release |
| Open Q2 | Credential setup UX, platform encryption/key lifecycle and revocation semantics; prerequisite to reusable login state |
| Open Q3 | Optional server headed viewing transport and deployment hardening; read-only screenshots sufficient for initial web client |
| Open Q4 | Upgrade/security patch policy for pinned 1.66.0 baseline; reverify at implementation/release |
| Open Q5 | Production quota/retention sizing; conservative proposed defaults in plan, must validate under workload |

- [x] Inspect current main and owning code before proposing behavior.
- [x] Browse current authoritative sources; record support and sandbox limits.
- [x] Separate verified implementation from proposed management/runtime behavior.
- [ ] Coordinator: index both specs and review staged feasibility gates before implementation.
- Limits: no builds, browser installs, native/platform smoke tests, automation runs or user-state inspection performed.
