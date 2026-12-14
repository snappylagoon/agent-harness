# Automation scripts

The session-owned catalogue saves JavaScript or TypeScript source without executing it. Desktop/local and REST clients use the same SDK methods under `client.automation.scripts`: `create`, `update`, `list`, `get` and `delete`.

Create requires `sessionId`, `name`, `source` and `manifest: { apiVersion: 1, language: "typescript" }` (or `"javascript"`). The caller needs session Run access and the `automation:write` token scope. Each create makes a new script; it has no idempotency key. Source is limited to 262,144 UTF-8 bytes and preserved exactly, including whitespace. Saving does not validate syntax or execute code. Do not embed credentials in source; it is retained as source, not scrubbed or encrypted login state.

An update names `scriptId`, `expectedRevision` and the complete next name/source/manifest. A concurrent change returns a revision conflict. An identical save is a no-op after checking the expected revision. `get({ scriptId, revision })` reads a historical revision. `list({ sessionId, limit, cursor })` returns active summaries without source, up to 200 per page. Reading requires View access and `automation:read`.

Delete requires session Admin access, `automation:write` and the current expected revision. It tombstones the catalogue entry; historical source remains stored and authorized explicit historical reads remain available. Repeating the same successful delete is safe. Parent-session deletion removes catalogue access. Feature-specific retention/purge and total catalogue quotas are not implemented yet.

Catalogue changes publish a committed session-scoped event containing only script identity, revision and state. Source and credentials are not event payloads. Generic configuration history APIs cannot read automation source; the catalogue remains its access owner.

## Authoring in the app

Open a session's ellipsis menu and choose **Automation scripts**. The session catalogue opens in a feature-owned modal above the responsive shell, so resizing or reparenting a session row keeps the open editor and draft intact; it adds no shell rail button. Short windows scroll the popup when its workspace and chrome cannot fit, and narrow chrome rows scroll horizontally to keep controls reachable. Choose **New script**, enter a name/language/source, and choose **Save source**. The plain text editor preserves untouched CRLF, mixed line endings and Unicode bytes across metadata changes and source edits. It shows the UTF-8 byte limit and the saved revision's source hash. Keep credentials outside source.

Select a saved script to edit its current revision. Enter a revision number and choose **View revision** for read-only history; **Edit current** returns to the current source. Save or discard a dirty draft before switching scripts or closing. A remote edit never replaces an unsaved draft: a stale save shows a revision conflict and keeps the text visible for copying before an explicit reload discards it. Delete asks for confirmation and sends the expected revision through the same session Admin/scope checks as the API; a refusal leaves the source intact. Other clients' committed changes refresh the catalogue through the shared event/query invalidation owner. Drafts are held only while this editor is mounted.

There is no Run action. The editor explicitly reports that execution is unavailable. The demo backend supports the same authoring methods and immutable revision/history behavior, using synthetic in-memory data.

## Execution status

Managed Playwright execution is unavailable. The server-only executor package validates requests and returns an isolation-unavailable refusal; installing a test bundle cannot enable it. It is not a browser automation tool or a working run engine. The [S0 evidence](specs/reports/2026-12-13-playwright-runtime-s0.md) records why Windows sandboxed Chromium startup and the available Linux containment prerequisites did not pass. The Windows startup probe hit its bounded deadline and its owned process tree was reaped.

The immutable catalogue and its source editor are implemented independently of that gate. The existing [native Browser](BROWSER.md) and its app testing fixtures remain separate; no production shell CDP endpoint or personal browser profile is used for managed execution. Reusable login state remains unavailable until protected storage and key lifecycle proof exists.

## Durable request boundary

The feature branch exposes session-scoped `automation.grants` and `automation.runs` SDK/API methods. A grant request pins exact script revision/hash, opaque JSON inputs, target and bounded policy. A person with session Admin access and `automation:authorize` must decide it; sensitive trace capture needs separate explicit consent. Requesting execution needs session Run access and `automation:run`. Source write permission grants neither execution nor approval authority. A grant authorizes one execution; duplicate request IDs return the same durable record, while different work conflicts. An explicit retry needs a terminal original and a fresh approval for its pinned source/inputs/target. No side effects replay automatically.

No attested activated runtime bundle exists. Production starts therefore persist a terminal `rejected` run with `runtime_unavailable`, without claiming a worker or browser success. The requested target never falls back to another platform. Protocol requests cannot set lifecycle state or submit worker/results/artifact paths. The implementation and fixture executor tests are authoring/backend progress, not complete browser automation acceptance.

| State | Legal progress |
|---|---|
| queued | claim exact worker/attempt/epoch; cancellation without launch; explicit admission refusal |
| starting/running | matching start/result evidence; request stop; deadline; lease loss |
| stopping | remain stopping until exact owned exit; never terminal on an unconfirmed cleanup receipt |
| finalizing | execution has exited; bounded evidence/artifact persistence and identity-fenced resource release |
| terminal | immutable outcome; explicit fresh request is the only retry |

Worker/epoch/session mismatches and duplicate evidence are inert. Grant revocation requests a stop transactionally. A missing worker is not evidence that its process tree exited: unreconciled work stays stopping and cannot be retried. Host shutdown requests cleanup of its owned handles. Session deletion refuses active execution or unfinished artifact staging.

`automation.artifacts` exposes scoped manifests and verified attachment downloads. Candidate IDs are opaque relative identifiers; no filesystem paths are accepted. Per-file, total-byte and count ceilings apply. Bounded bytes are hash-verified and staged durably before content-addressed FileStore writes; a put-before-row crash recovers the opaque key by repeating persistence, never execution. Finalization failures retain cleanup work. Live manifest/staging references protect shared blobs from attachment collection. Artifact reads use inert attachment downloads; traces do not render in the app and require current person/Admin capture authority plus `traces:read`. Explicit promotion of nonsensitive artifacts applies normal session attachment policy; trace archives cannot become model attachments.

The default public-origin policy accepts exact normalized HTTP(S) public origins. It grants no localhost, IP-literal, private-address, metadata or application authority. Runtime DNS, redirect and direct-socket enforcement still requires native proof. An owned local acceptance fixture requires a separate host-issued authority contract; it cannot broaden this policy. No operative Run UI or agent execution tool is exposed by this backend checkpoint.

The host's generation source registers `automation_script_create`, `automation_script_update`, `automation_script_get` and `automation_script_list` in a private registry for that turn. They use the normal tool approval, permission and result-redaction path and the journal-owned `TurnServices` callback, without recursive `Host.withEnv`. Explicit agent tool selections still narrow this catalogue. Source reads preserve exact bytes or refuse an oversized tool result; immutable history remains available through the catalogue API. Saving source never executes it. The measured descriptions and their evidence-gate rows reference the committed [catalogue benchmark](specs/reports/2026-12-14-automation-catalogue-tools-benchmark.md); visible browser tools require their own benchmark and native integration.

The visible browser broker is a separate internal slice. Session-owned person grants, fresh page leases and immutable typed action requests persist through `browserAutomation`; the action reducer admits queued -> claimed -> terminal or capture_pending -> terminal. Private claims consume queued once. Cancelled or lost claimed work records uncertainty, and reconnect never requeues it. A native stale-page refusal may update observed document identity, after which a new snapshot is required; mutations are never replayed automatically.

`browser.actions.pending` (`browser:read` plus session View) is the bounded IDs-only reconciliation read for the existing app connection lifecycle. Private native claim/receipt routes use `host.browserAutomationRelay` and a separately asserted controller reference; the capability stays in the API/native bridge. Transactional `BrowserActionChanged` facts expose only session/action IDs, revision, state and terminal outcome (`completed`, `refused`, `uncertain`), plus the existing tenant/owner provenance. Native consumers fence only the exact retained action; an old successful terminal fact does not cancel later work.

This checkpoint bounds each session to twenty grant records and two hundred action records and one live page per grant. Screenshot persistence/read/release and host-owned local fixture issuance are still unavailable in the concrete relay, so no browser tool or capture success is exposed. Native pane binding, browser-specific benchmark/evidence registration, scoped capture manifests/results UI and genuine visible DeepSeek interactions remain acceptance requirements. The source executor gate is unchanged.
