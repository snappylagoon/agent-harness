Status: Built and verified with synthetic clipboard fixtures, fake resolver/SDK integration, types, production build and guards; native OS paste/undo/platform verification remains open. On dev (read 2026-12-14): `features/chat/ComposerPaste.ts` (paste decision, limits, staging) and `PastedTextPreview.tsx` exist with `tests/app/ComposerPaste.test.ts`; the ui-clipboard-checkpoint report records the merge and local activation. Native OS paste/undo proof and native desktop activation stay pending gates.

# Adaptive composer clipboard implementation plan

## 1. Problem Summary

| Item | Decision / boundary |
|---|---|
| Scope | Focused built-in chat composer: image → staged image File; ordinary text → textarea at selection; long text → staged UTF-8 File; existing Send pipeline delivers explicit references. |
| Evidence | [Investigation and source table](2026-12-13-composer-clipboard-investigation.md); base `8c945b9b56a2a138699aaaab9509f1f21d227281`; public source verified 2026-12-13. |
| Existing defects in scope | Host files bypassed by local chips; attachment-only send disabled; upload receipts discarded; unconditional failed-send restoration overwrites newer draft. |
| Preserve | Route/project/session identity, module per-session drafts, replacement composer API, queue/lease/shortcuts/IME, attach-on-Send, server capability gates and explicit file query invalidation. |
| Exclude | Clipboard history/OCR/rich document import, background readers, new upload store/emitter/framework, provider changes, mobile/tablet redesign, browser-engine/tab-hover files. |

| Critical question / gate | Recommended default | Dependent work |
|---|---|---|
| Q1: What is “overly long”? | >2,500 Unicode code points OR >100 logical lines per normalized paste; equality inline; no byte conversion trigger. | R2 classifier/fixtures; product review before implementation. |
| Q2: Does attachment paste erase selection? | Preserve draft and selection; only ordinary inline paste and explicit Move into message replace selection. | R4 UI/undo proof. |
| Q3: Mixed rich-text bitmap representation? | Preserve plain text plus actual readable file items; ignore HTML string; show removable chips; no inferred bitmap equivalence. | R3 mixed-MIME fixtures and native Word/browser synthetic sample. |
| Q4: Unknown upload acknowledgement? | Keep uncertain receipt and local bytes; inspect/reconcile known returned IDs; never auto-replay ambiguous non-idempotent attach. | R7 retry UX; any stronger exactly-once protocol is a separate proposal. |
| Q5: Native support? | Required real-paste matrix before claiming support; synthetic tests alone insufficient. | R10 release evidence; no desktop launched in research. |

| Threshold alternative | Benefit | Cost / choice |
|---|---|---|
| >1,000 JS units | Open WebUI precedent | More routine snippets attach; reject default. |
| >2,500 code points OR >100 lines | Moderate prose threshold; bounded short-line logs; Unicode explicit | Proposed product defaults, not measured optimal cutoffs; line trigger is local product choice. |
| >5,000 code points only | Fewer conversions | Large log dominates composer; reject default. |
| UTF-8 bytes | Matches storage limits | Language-dependent UX; use bytes for cap validation only, not automatic conversion. |

## 2. Current Flow Graph

```mermaid
flowchart TD
  P[User paste] --> T[Composer textarea: browser default text only]
  D[Drop / native DOM picker] --> A[Composer.add -> splitPicked]
  A --> C[Local chips; not host BoxState.files]
  T --> B[Module ComposerApi BoxState.draft]
  B --> S[Submit: text-only phase eligibility]
  C --> S
  S --> CS[ChatScreen: attach each File]
  S --> NS[NewSessionScreen runSend: create -> attach]
  CS --> U[SDK raw upload -> API -> SessionFiles -> store/row]
  NS --> U
  U --> X[Receipt discarded by screens]
  X --> M[turns.start message string -> SessionQueue text only]
  S --> F[Failure: restore captured text/chips unconditionally]
  AD[Attachments dialog/screen drop] --> Q[useUploadQueue / Drain: immediate upload]
  Q --> U
  R[Explicit stored_file message from other API callers] --> G[SessionFileResolver -> aiFileDelivery capability gate]
  G --> O[Model bytes / labelled bounded text / error]
```

| Crossing / evidence | State / missing transition |
|---|---|
| `Composer.tsx:104–132, 257–317, 387–455` | No paste classification; local chip vs host draft split; send availability ignores chips. |
| `ChatScreen.tsx:144–159`; `NewSessionScreen.tsx:48–78`; `SendSteps.ts:110–145` | App → SDK upload exists; receipt → structured message missing. |
| `protocol/src/wire/Views.ts:176–201`; `sessions/src/services/SessionQueue.ts:167–174` | String message contains no implicit reference to just-uploaded files. |
| `SessionFiles.ts:40–77`; `SessionFileResolver.ts:60–91` | Domain/storage/session access and model delivery owners already exist. |
| `useUploadQueue.ts:32–74`; `useBusInvalidation.ts:24–54` | Panel queue separate; no existing EventBus file event; explicit file invalidation retained. |

## 3. Expected Behaviour & Flow Graph

```mermaid
flowchart TD
  E[Focused user paste] --> SS[R1 sync snapshot: text/plain + readable file items]
  SS --> CL[R2/R3 pure classifyPaste decision]
  CL --> I[Native inline: no preventDefault; stage any files]
  CL --> AT[Attachment result: preventDefault synchronously; stage File batch]
  CL --> N[Unsupported: named notice; retain recoverable data]
  AT --> HB[R5 existing host BoxState files; origin key/revision]
  I --> HB
  HB --> UI[R4 named chips: inspect / remove / move inline]
  HB --> SEND[R6 existing send machine: captured batch]
  SEND --> CREATE[Create only on new-session route]
  CREATE --> UP[R7 attach-on-Send; receipt per stable local ID]
  SEND --> UP
  UP --> REQ[R6 SDK structured user message with current-batch stored_file refs]
  REQ --> G[Existing queue / file resolver / model gates]
  UP --> ERR[Known failure: retained payload; merge with new draft]
  UP --> UN[Unknown acknowledgement: uncertain; no automatic retry]
  ERR --> RET[Explicit retry: skip known receipts]
  RET --> UP
  G --> OK[Accepted send: clear captured batch only]
```

| ID | Rule | Observable proof |
|---|---|---|
| R1 | Handle textarea paste only; snapshot DataTransfer synchronously; no clipboard read/readText/native reader. | Synthetic event accepted; missing/null transfer harmless; no permission request; copy/writeText unchanged. |
| R2 | CRLF/lone CR → LF; >2,500 code points OR >100 lines → File; empty=0 lines, otherwise LF count+1; no normalization/trim/code rewriting. | Boundary tables 2,499/2,500/2,501 and 99/100/101 lines; astral/combining/CJK/tabs/trailing newline preserved; UTF-8 File round-trip. |
| R3 | File-kind items primary, files-list fallback; each entry once; distinct entries and repeated gestures retained. Plain text primary over HTML/RTF/code alternatives; mixed plain+files both survive. | PNG/JPEG/WebP/GIF/HEIC fixtures use existing registry/gates; two images ordered; overlapping items/files not doubled; identical-metadata distinct entries retained; no remote resource fetch or path read. |
| R4 | Inline paste stays native at caret/selection/undo; attachment leaves selection/draft; chips announce conversion, name/size; keyboard inspect, Remove, Move into message. | Caret beginning/middle/end and range replacement; no duplicate text; focus restored; screen-reader status; Move removes only after successful insertion; failed restore leaves chip. |
| R5 | Single host BoxState draft/files source; stable staged attachment IDs/optional paste metadata owned there; File[] plugin API remains compatible. | Session switch/remount/plugin fallback preserves files and text; no cross-session leak; Remove affects only target; new-session draft retains existing routing identity. |
| R6 | Ready if no known blocking file AND (text OR staged files), except text-only queue Save; unknown policy validates on Send; attach on Send; structured user message uses returned IDs/hash/media type. | Image-only and long-text-only send; existing/new-session and queued messages contain matching file refs; fake resolver receives bytes/text, no provider call; old session attachments not automatically re-added. |
| R7 | Reuse send lifecycle/receipts; failure cannot overwrite newer draft; retry skips known uploads; uncertain upload is explicit, never automatically repeated. | Failure at create/second upload/start; newer typed/pasted draft survives; same-name/same-size generated texts keep distinct IDs; accepted start lost-ack retries use existing idempotency key semantics. |
| R8 | Existing session/store/model caps authoritative; local feedback advisory; known text attachment refusal falls back inline; unknown policy validates on Send. | No store/disallowed MIME/count/size/forbidden/session deleted/model change errors retain bytes; image unsupported warning; text delivery cap disclosed; no fabricated successful upload percentage. |
| R9 | IME, read-only and queue edit respect existing modes; no global hotkey handler; files cannot enter text-only Save. | IME 229/Enter unchanged; text stays inline during queued edit/composition; queued-edit file kept in normal draft stash with notice; read-only no mutation; send pending permits separate new draft without stale rollback. |
| R10 | Verify browser + actual native paste separately, at desktop widths >=1024px; preserve theme geometry and no tablet redesign. | Synthetic extraction tests plus real OS gesture/undo matrix; shared chrome remains 40px rows/32px controls including overrides; no assumption from DOM tests. |
| R11 | Async results keyed to origin box/attempt; remove/cancel/unmount/session switch invalidates completion. Existing refresh owner handles persisted mutation. | Late response never inserts into another box or resurrects removed file; completed server rows reconciled, not silently deleted; AbortSignal used where cancellation intended; no new global emitter/store/poller. |

| Payload policy | Exact outcome |
|---|---|
| Generated text | `pasted-text.txt`, then smallest free `pasted-text-2.txt` etc. among staged/reserved batch names; `text/plain;charset=utf-8`, UTF-8 no BOM; no overwrite/dedupe by name/size/time. |
| Images/files | Preserve readable original File bytes/type/name; unnamed clipboard image gets `pasted-image-N.<registry extension>`; no transcoding/base64/canvas/OCR. Preserve unsupported file locally with named warning; user may remove/change model before Send. |
| Known blocking file | Disable whole-batch Send with a named reason until Remove/model change resolves it; never silently send only the text or valid subset. Recompute from retained payload/current capabilities; no separate boolean lifecycle. |
| HTML/RTF-only | No rich import; named notice to copy plain text; no preventDefault for empty/unsupported text-only case; unsupported binary remains represented in local failed/blocked chip if available. |
| Text over effective attachment cap | Leave inline with reason, retaining all text; if subsequent JSON send too large, retain draft with existing error; no silent truncation to fit. |
| Text beyond model delivery cap | Keep full File; chip/inspect explains min(100,000 chars, model text cap); existing resolver truncation marker remains; no false claim that attachment bypasses context limits. |
| Unicode malformed surrogate | Inline fallback with notice; prevent silent replacement by UTF-8 encoder; normal astral pairs remain intact. |
| Inline override | Explicit Move into message; no new Ctrl/Cmd+Shift+V binding or preference initially; ordinary keyboard undo remains browser owned. |
| Attachment undo | Staging leaves native text undo stack alone; Remove reverses staging. Move is an explicit insertion: verify platform editor undo behavior; preserve chip if insertion fails; do not promise native undo from a React value replacement. |

### Owning states, events and invariants

| Owner | Discriminated command/result or state |
|---|---|
| New `features/chat/ComposerPaste.ts` | Pure `classifyPaste(snapshot, context): PasteDecision`; `PasteDecisionKind` as-const enum: NativeInline(text metrics, files), Attachments(files, paste metadata), Unsupported(reason, recoverable files). No async “classifying” state for synchronous work. |
| Existing `modules/ComposerApi.tsx` | Box state owns draft/files and stable attachment metadata; all local paste/add/remove/move actions reduced at this owner; no parallel chip File store. Plugin-facing read/write File[] contract retained through adapter; IDs survive unaffected writes. |
| Existing SendSteps machine, shared from chat feature | Extend current discriminated lifecycle Idle → Creating? → Attaching(origin, batch, receipts) → Starting(message, idempotency key) → Idle, or Failed(step, retained batch/receipts), or Uncertain(step, retained batch/known receipts). One operation/attempt identity, state-specific data only. |

| State + event | Legal transition / invariant |
|---|---|
| Draft + PasteReceived | Apply native result or atomic staging to origin box once; never preventDefault before replacement data is owned. |
| Staged + Remove / MoveInline | Remove explicit target; move only after successful editor update; revoke any preview object URL on removal. No upload has occurred. |
| Ready + SendRequested | Capture stable batch and box revision; derive busy state from existing pending/send machine; subsequent editing belongs to new draft. |
| Attaching + UploadSucceeded(attempt, localId, receipt) | Record receipt once; preserve order; continue same batch only. |
| Attaching + KnownFailure | Failed with bytes/receipts; restore/merge without replacing newer text/files; stable IDs prevent double restoration. |
| Attaching + Aborted / NetworkUnknown | Uncertain; abort does not imply row absence; retain bytes/known receipts; inspect/reconcile before explicit retry. |
| Starting + Accepted / Unknown | Accepted clears captured payload only; unknown uses retained start idempotency key, not fresh request. |
| Failed + RetryRequested | Resume failed step, reuse known receipts, revalidate current file set/model; no automatic duplicate attach. |
| Any + OriginChanged / Teardown / Removed | Completion cannot mutate current unrelated box or resurrect deleted entry; reconcile returned server metadata under original session only. |
| Queued edit + FilePaste | Keep file in existing edit stash's normal draft; show notice; preserve text-only Save and lease reducer ownership. |

## 4. Key Changes

| Exact owner / file boundary | Rule / responsibility | Proof required |
|---|---|---|
| New `apps/agent-harness-app/src/features/chat/ComposerPaste.ts` | R1–R3 pure extraction/classification contract, constants, line/Unicode metrics; no I/O except event adapter reads. | New focused table test `tests/app/ComposerPaste.test.ts`; deterministic File bytes. |
| `features/chat/Composer.tsx` | R1/R3/R4/R9 textarea onPaste adapter; reuse add/drop seam; preventDefault synchronously; derive chip view from host state. | Existing `tests/app/ComposerUi.tsx` worlds, mixed native-default assertions. |
| `modules/ComposerApi.tsx` + `modules/ModuleEntry.tsx:137–156` (`composerApiFor`) | R5 single draft/file owner, IDs/revisions/paste metadata, merge actions; origin/revision-safe async picker and send completion; preserve plugin File[] API and memory-only lifetime. | `ComposerApiUi.tsx` replacement/fallback and session-switch evidence; no new event emitter. |
| `features/chat/ComposerState.ts` | R6/R9 derive send/queue readiness from text/files while Save remains text-only. | Existing `ComposerState.test.ts` table extended with files-only/blocked/edit modes. |
| New `features/chat/PastedTextPreview.tsx`, existing attachment/dialog/textarea primitives | R4 local read-only text preview, Move into message, Remove, status/focus; preview URLs cleaned if used. | Focus/keyboard/aria tests; no unsent file upload or provider call from preview. |
| `screens/sessions/SendSteps.ts` → narrowly shared `features/chat/SendSteps.ts` with compatibility re-export at old path | R6/R7/R11 extend existing machine with receipts/batch/start key; existing screen adapter retains create/project routing. No parallel upload queue. | Existing send-step tests plus known/uncertain receipt transition table; old import path remains valid. |
| `screens/chat/ChatScreen.tsx`, `screens/sessions/NewSessionScreen.tsx` | R6/R7 use shared send owner; retain returned SDK File metadata, compose current batch message, pass explicit stored_file refs. Text-only calls preserve current command expansion behavior. | Stub attach/start/resolver asserts exact message and byte delivery; no old session-file enumeration. |
| Existing SDK public `MethodParams<"turns.start">["message"]` (`MessageInput` contract), `apps/agent-harness-client-sdk/src/Types.ts` and existing serialization | Build structured messages from upload receipts through SDK public types/camelCase fields and serialization; do not import the `@agent-harness/core` FileResolver runtime closure into the browser merely to reuse `aiFileRefOf`. Existing core reference/name validation remains the server-side owner; no schema duplication. | Typecheck + SDK serialization fixture to snake_case; inspect browser bundle dependency closure. Only if existing SDK contracts prove insufficient: introduce a narrowly pure browser-safe public entry and verify its entire runtime dependency closure before use. |
| `features/attachments/useUploadQueue.ts`, `features/files/Uploads.ts`, `native/Native.ts`, `native/Tauri.ts` | Reuse splitPicked/picker; panel immediate queue unchanged; no native clipboard capability additions. | Existing panel upload tests; native file picker/drop regression. |
| `packages/sessions/src/services/SessionFiles.ts`, `SessionFileResolver.ts`; `packages/core/src/Media.ts` | R8 existing MIME/access/size/count/model delivery policy remains authoritative; no storage or converter change expected. | Reuse FileMessages/FileResolver tests; add only missing integration coverage. |
| `features/models/Hooks.ts:13–15` (`useModelCatalogue`), existing model-selection owners | R8 reuse available model catalogue for advisory image/text-limit warnings; unavailable capability remains unknown; server gate authoritative. | Model change updates warning without deleting Files or inventing a capability/policy endpoint. |
| `features/events/useBusInvalidation.ts` + existing query mutation completion | R11 file invalidation follows established path; any later persistent event uses EventType + transactional bus + this central owner. | No new subscriptions per chip/component; no uncommitted row visible. |
| `docs/APP.md`, `docs/FILES.md`, specs index | Document implemented policy, actual platform evidence and existing delivery caps when built; mark plan status then. | `bun run docs:check`; real-paste evidence linked, no speculative support claims. |

## 5. Implementation Steps

- [ ] Review gate — accept Q1–Q4 defaults and prerequisite scope; implementation starts only after findings review.
- [ ] R6/R7 foundation — share and extend existing SendSteps, retain upload receipts/current-batch refs/start key in both screens; prove image/text File reaches fake resolver for existing/new session and queue; preserve command routing.
- [ ] R5/R11 — consolidate built-in local chips into module host files with IDs/revision; preserve plugin API and edit stash; prove remount/session/fallback and stale completion handling.
- [ ] R1/R3/R6 image slice — snapshot event files once, stage via shared add owner, enable file-only send, show existing file chips; prove two images/mixed short text/item-list fallback with synthetic Files.
- [ ] R2/R4 text slice — threshold/normalization/File encoding, named pasted-text chip/status/inspect/move/remove; prove exact boundaries, Unicode, existing draft and failed restore retention.
- [ ] R7/R8/R9/R11 resilience — inject known/unknown upload failure, cancel/teardown/model change/stale response and newer draft; prove no automatic ambiguous attach replay or lost clipboard bytes.
- [ ] Regression — focused tests using existing app worlds; `bun test tests/app/ComposerState.test.ts tests/app/ComposerPaste.test.ts tests/app/SendSteps.test.ts`; installed Bun 1.4.5 rejects `--reporter=verbose`, so use its default per-test named output through a bounded progress/log runner; app integration through existing `tests/app/Ui.test.tsx` registration; SDK serialization fixture; targeted FileResolver/FileMessages only if new coverage needs them.
- [ ] Checks — repository typecheck appropriate to touched packages; `bun run test:guards`; `bun run docs:check`; `git diff --check`; one full bun test at a time only if later integration scope warrants it.
- [ ] Native gate R4/R10 — isolated test environment authorized separately; synthetic screenshot/file/text fixtures only; real Ctrl+V, Shift+Insert, context-menu Paste, range replacement, undo/redo, IME, rich source plain+HTML+bitmap, PNG and multiple images/file copy in browser Chromium and Windows Tauri/WebView2; record OS, runtime version, gesture, exposed MIME types and result without logging clipboard contents.
- [ ] Platform limits — verify Firefox/WebKit browser, macOS WKWebView and Linux WebKitGTK when available; mark untested combinations explicitly; synthetic dispatch cannot validate OS exposure/default paste/undo/permissions.
- [ ] Geometry/accessibility R4/R10 — verify >=1024px, theme overrides, shared 40px/32px chrome tokens; multiline composer is content; keyboard focus/status/screen-reader labels; no mobile/tablet redesign.
- [ ] Documentation — update actual behavior docs and this Status only after implementation/native evidence; no prompt/tool text changes expected.
- [ ] Runtime hygiene — commands with internal deadlines; checks >20s background/logged with elapsed progress; inspect 30–60s, abort only own process at 120s no growth; clean own fixtures/tabs/processes; report any stale step.
- [ ] Research limits — this commit contains plans only; no real clipboard, app runtime, provider test or native paste proof; full suite intentionally not run.
