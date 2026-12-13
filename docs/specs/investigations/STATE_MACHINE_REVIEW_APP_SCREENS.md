Status: investigation, read-only (nothing was changed in the code). Dated 2026-12-03, at main 5ff82bc, branch feature/review-app-screens.

# State-machine review: the app outside the chat and composer

The question: does the app follow state-machine patterns (enum states, `switch`, no rogue booleans)? Area: everything in `apps/agent-harness-app/src` except `features/chat`, `features/subagents`, `screens/chat` and `components/ui` (the chat reviewer has those). Counting scripts (Bun, regex over the sources): `rev-screens-count.ts` and `rev-screens-count2.ts` in the shared temp folder `ah`. The numbers below come from them, not from estimates.

## 0. Top 5 findings

| # | Finding | Where | Severity | Effort |
|---|---|---|---|---|
| 1 | **A sidecar crash after start is invisible.** `SidecarManager` does go `ready -> failed` (a test covers it), but the only subscriber is Boot's `progress`, which handles `phase === "starting"` and ignores every other phase. Boot's own state stays `ready` for good. The window keeps showing a dead app and every call fails as a network toast. | `Boot.tsx:39`, `native/Tauri.ts:61`, `sidecar/Manager.ts:189` | bug risk now | S |
| 2 | **`SidecarManager` has an explicit status but no transition table, and its guards test the wrong thing.** `start()` refuses on `child !== null`, but `child` is set only after `await spawn()` (line 123 vs 124): two concurrent `start()` calls both spawn. `stop()` while `starting` and before `child` is set returns at once (143), so the start goes on and leaves a running sidecar. `set()` accepts any status from any status. `main.tsx:12` ("No StrictMode: its double mount would start the sidecar twice") is the symptom: boot is not idempotent. | `sidecar/Manager.ts:116-124,142-143,159` | bug risk now (dev double mount, quit during start) | M |
| 3 | **Wire enums are widened to `string`, so exhaustiveness is lost, and one case is already wrong.** `ingestState` has six wire values (`FileIngestState`), but `FilePanel` says "still being read" for every state that is not ready, failed or unsupported: a `skipped` file (a settled state) reads "The file is still being read." forever. `TERMINAL_STATES` re-copies the protocol's `TERMINAL_TURN_STATES`. `TurnView.live` is computed two ways (`!live.ended` vs `!isTerminalState`). Eight label tables are `Record<string, ...>` with `?? raw` fallbacks. | `features/attachments/FilePanel.tsx:92`, `features/files/Uploads.ts:43-61`, `feed/Reducer.ts:231`, `feed/TurnView.ts:41,144` | bug risk now (`skipped`), then maintainability | S-M |
| 4 | **Multi-step submits are not idempotent.** `NewSessionScreen.send` creates the session, attaches files, then starts the turn; if an attach or `turns.start` fails the error is rethrown and the retry creates a second session (the first is orphaned). `SessionSettingsBody` saves the settings layer and then the session in two calls; if the second fails, a retry resends the first with a stale `expectedVersion` and is refused. `useUploadQueue.upload` runs one loop per call, so two drops run two loops at once although the comment says "one at a time". | `screens/sessions/NewSessionScreen.tsx:45-58`, `features/sessions/SessionSettingsBody.tsx:104-117`, `features/attachments/useUploadQueue.ts:30-52` | bug risk now | M |
| 5 | **Data-loading state is re-derived by hand at 37 sites, and dialog "slots" are independent nullable `useState`s.** Query `isPending / isError / isSuccess && empty` ladders repeat in every screen and disagree (2.1: the `Connection` badge hides "checking" after an error, so Retry gives no feedback). `MemoryScreen` holds six nullable `useState`s, four of them mutually exclusive dialogs. `SessionMenu` has `Target` as a union but `settingsFor` as a second slot outside it. One `loadState()` enum and one dialog union per screen fix both. | `screens/settings/SettingsScreen.tsx:59`, `screens/memory/MemoryScreen.tsx:84-92`, `features/sessions/SessionMenu.tsx:18,25` | maintainability (one real bug in `Connection`) | M |

Headline numbers: this area has 3 `switch` statements and **0** `assertNever`; the chat area has 40 `switch` and 34 `assertNever`. The discipline exists where a machine was designed on purpose (chat, sub-agents, upload reducer, feed reducer, sidecar status, boot phase, connection plan) and is absent from the screens.

## 1. Catalogue of state machines

"Explicit" = a union or `as const` enum and a transition function or reducer. "Union only" = a union without a transition function. "Implicit" = booleans, nullable fields, strings, query flags.

| # | Entity | States | Where | Kind | Notes |
|---|---|---|---|---|---|
| 1 | Sidecar | idle, starting(spawn, listening, health), ready, stopping, stopped, failed | `sidecar/Manager.ts:22,159` | Union + imperative setter, **no transition table** | Good type, unguarded `set()`; 4.1 |
| 2 | Boot | connecting(step), ready, failed | `Boot.tsx:18` | Union + effect | Good type; does not follow the sidecar after `ready` (finding 1); `step` is a free string |
| 3 | Connection plan | tauri, browser, demo(requested, no_server) | `connection/Plan.ts:7`, `Connect.ts:22` | Union + pure `planConnection` + `switch` | Best example in the area |
| 4 | Upload item | queued, uploading, done, failed | `features/files/Uploads.ts:4,20` | Union + reducer | Reducer does not check the source status (4.3) |
| 5 | Upload queue (per session) | items + `notice` | `features/attachments/useUploadQueue.ts` | Reducer + a `useState<string\|null>` | Two sources; no "busy" state (4.4) |
| 6 | File ingest | pending, extracting, ready, failed, unsupported, skipped | `Uploads.ts:43-61`, `FilePanel.tsx:91`, `usePollWhile` | **Implicit** (strings, `Record<string,...>`) | Finding 3 |
| 7 | Turn feed (live) | `LiveTurn`: `state:string\|null`, `ended`, `error`, `retrying`, `gap`, `streaming` | `feed/Reducer.ts:38,142` | Pure reducer over event kinds; the turn state itself is **implicit** | 2.2 |
| 8 | Tool call | pending, awaiting_approval, running, succeeded, failed, denied | `feed/Reducer.ts:13,79` | Union, but the wire mapping is `Record<string,ToolStatus>`; no guard on regress | 4.5 |
| 9 | Follow (one turn's stream) | idle, following(turnId), failed(error) | `features/chat/useFollow.ts:11-32` | Reducer; state is `{turnId\|null, live\|null, error\|null}` | In the feed area; the nulls encode the three states |
| 10 | Query status (every screen) | pending, error, success(empty or not), refetching | 37 ladder sites | **Implicit**, 2-4 flags per site | 2.1 |
| 11 | Host connection badge | checking, failed, reachable | `screens/settings/SettingsScreen.tsx:59` | Derived string by nested ternary | 2.1 |
| 12 | Operator access (Doctor) | loading, operator, refused, unavailable | `SettingsScreen.tsx:290-307` | **Implicit**: `isSuccess`, `isError && isRefusal`, `!operator && !refused && isError` | 2.3 |
| 13 | Settings tab | host, doctor, explain, types, files, experimental | `SettingsScreen.tsx:284,295,301` | `string` + `string[]` + `includes` | Not a union; an unknown `?tab=x` renders empty Tabs |
| 14 | Settings form | draft, advanced text, advancedError, field errors, blocked | `features/settings/SettingsSections.tsx:75-96` | 4 `useState` + derived `blocked` | No dirty/saving/conflict state (2.4) |
| 15 | Limit value | default, none, value(n) | `features/settings/TypeSettings.ts:70` | Union + pure functions | Good example |
| 16 | Session-type editor | pristine, edited, saving, saved, conflict | `features/settings/TypeSettingsEditor.tsx:26` | `useMutation` flags + `key` remount | Implicit; switching type silently drops edits |
| 17 | Session settings editor | same + title + model choice | `features/sessions/SessionSettingsBody.tsx:87-119` | `title\|null`, `choice\|null`, three derived `*Changed` booleans | Two-step save (finding 4) |
| 18 | Label editor | closed, create, edit, edit-system | `features/memory/LabelsManager.tsx:27,38` | `Draft\|null` with `id\|null` and `system:boolean` | Mode encoded by two fields |
| 19 | Label removal | closed, confirm(unused), choose(in use), deleting | `LabelsManager.tsx:28,39` | `Removal\|null` + `used:boolean` + `usage>0` | 2.5 |
| 20 | Memory screen dialogs | none, add, edit, remove, view | `screens/memory/MemoryScreen.tsx:89-92` | 4 independent `useState<X\|null>` | 2.6 |
| 21 | Session row dialogs | none, rename, archive, delete, settings | `features/sessions/SessionMenu.tsx:18,25` | `Target` union **plus** a `settingsFor` slot | 2.7 |
| 22 | Sessions list view | live, archived | `features/sidebar/SessionList.tsx:87`; `SessionsScreen.tsx:49` (`showArchived: boolean`) | Union in one place, boolean in the other | One machine, two encodings |
| 23 | Session lifecycle | active, closed ("archived") | `features/sessions/Edit.ts:4-7` | `state: string` compared with `"closed"` | The demo types it `"active"\|"closed"` |
| 24 | Attachments panel mode | page, dialog | `AttachmentsPanel.tsx:60` (`embedded` + `onOpenFile?`), `FilePanel.tsx:38` (`embedded = onUnit !== undefined`) | Mode inferred from an optional callback | 2.8 |
| 25 | Attachments dialog open | controlled, uncontrolled | `AttachmentsControl.tsx:22-23` | `controlled ?? own` | `open` without `onOpenChange` cannot close |
| 26 | Drag over | idle, over | `AttachmentsPanel.tsx:63` | `useState(false)` | `onDragLeave` also fires when the pointer enters a child element: flicker |
| 27 | Approval answer | idle, answering, failed | `features/approvals/Approvals.ts:40`, `ApprovalCard` | `isPending` of one shared mutation | `busy` is per screen, not per ask |
| 28 | Approval notification | first load, seen | `Approvals.ts:69` | `useRef<...\|null>` | Skips asks that arrived while unmounted; fine while the Shell is the only caller |
| 29 | New-session send | composing, creating, attaching, starting, navigated, failed | `NewSessionScreen.tsx:45` | One async function with try/catch | Finding 4 |
| 30 | Search | scope(history, memory) x mutation(idle, pending, error, data) x mode | `screens/search/SearchScreen.tsx:57-62` | `Scope` union + two mutations, `active` chosen by ternary | Works; the other scope's old results stay (hidden, not cleared) |
| 31 | Trace load | three queries, `failure = [...].find(isError)` | `screens/traces/TraceScreen.tsx:102-111` | Implicit | Refusal vs unavailable by ternary |
| 32 | Theme | choice(light, dark, system) -> resolved(light, dark) | `features/theme/Theme.ts`, `ThemeProvider.tsx:15-16` | Unions + pure `resolveTheme`; `resolved` mirrored in a second `useState` | Good; `resolved` could be derived |
| 33 | Command palette | open, closed | `features/palette/CommandPalette.tsx:20` | `useState(false)` | Fine: one boolean, one meaning |
| 34 | Dismissible notice | shown, dismissed(message) | `lib/useDismissible.ts:11` | `dismissed: string\|null` (stores the message) | Neat: no boolean |
| 35 | Copy button | idle, copied | `lib/UseCopied.ts:13` | `useState(false)` + timer | Fine; timer cleared on unmount |
| 36 | Router | matched(route, params), not found, root | `router/Router.tsx:34`, `layout/Shell.tsx:39-51` | `Match\|null`; `/` redirected by an effect | Not-found is a paragraph, not a state |
| 37 | Native (notify, open, pick) | browser, tauri | `native/Native.ts:117-154` | Module-level `let current` + `setNative` returning a restore function | Fine for a port; global mutable |
| 38 | Demo turn | running, awaiting_approval, final_answer, failed, canceled | `demo/Backend.ts:43,265,363` | `state: string` + `canceled: boolean` + `tool.state: string` | Mirrors the wire loosely (3) |
| 39 | Demo queue request | queued, applied, ... | `demo/Queue.ts:22-24` | `kind/disposition/state: string`; six `state !== "queued"` | Same |
| 40 | Demo ingest | pending, extracting, ready | `demo/Files.ts:86-91` | `ingestState: string` | Same |

## 2. Rogue boolean (and flag) clusters

### Counting table

| Measure | AREA (103 files) | Chat + subagents (44, other reviewer) | demo (11) | vendor ui (51) |
|---|---|---|---|---|
| `useState` calls | 57 | 29 | 0 | 5 |
| of which `useState(false\|true)` / `<boolean>` | 10 | 7 | 0 | 2 |
| of which `useState<X \| null>` | 21 | 9 | 0 | 1 |
| `useReducer` | 1 | 6 | 0 | 0 |
| `useMutation` / `useQuery` | 17 / 35 | 6 / 14 | 0 / 0 | 0 / 0 |
| `switch` statements | 3 | 40 | 3 | 1 |
| `switch` ending in `assertNever` | **0** | 34 | 1 | 0 |
| `switch` with `default` and no `assertNever` | 1 (`feed/Reducer.ts:225`, by design; the script said 0 because its 2,500-character window missed the long switch, fixed by hand) | 3 | 1 | 1 |
| `else if (x === "literal")` ladders | 2 | 4 | 0 | 1 |
| Comparisons of `state/status/phase/ingestState/layer/origin` with a string literal | 35 (15 of them in demo, which the AREA group excludes in the other rows) | 5 | see left | 0 |
| `.isPending/.isError` reads | 50 | 22 | 0 | 0 |
| Query ladders (`isSuccess &&`, `isError ?`, `isPending ?`) in non-chat `.tsx` | 37 | | | |
| Components with >= 4 `useState<boolean>` | **0** (the repo-wide maximum is 3, `features/chat/Composer.tsx`) | | | |
| Files with >= 3 `useState<X \| null>` | 1 (`MemoryScreen`: 6) | 1 (`Composer`: 3) | | |
| Types with >= 3 boolean members | 0 | 2 (`KeyFacts` 5, `QueueMenuProps` 3) | | 1 (`SidebarContextProps` 5) |
| Types with >= 2 boolean members | 5 (`LiveTurn`, `LimitField`, `ApprovalCardProps`, `DemoOptions`, demo `Command`) | 6 | | 1 |

The boolean count is low (10 of 57 `useState`). The real clusters are **nullable object slots** (21) and **query flags** (50 reads, 37 ladders). A boolean-only guard would miss almost all of it (section 6).

### 2.1 Query status ladders and the `Connection` badge

- Where: `SessionsScreen.tsx:73-83`, `NewSessionScreen.tsx:71-78`, `ApprovalsScreen.tsx:35-39`, `MemoryScreen.tsx:46,175-179`, `AttachmentsPanel.tsx:138-139`, `FilePanel.tsx:48`, `ModelsScreen.tsx:32,97,150,173`, `TraceScreen.tsx:102-171`, `SessionList.tsx:102-111` and others (37 sites).
- They encode `loading | error | empty | ready`, plus `refetching`. Each site picks 2-3 flags and writes its own nested condition; none is a `switch`.
- Wrong or impossible combinations they allow:
  - `SettingsScreen.tsx:59`: `host.isError ? "failed" : host.isPending || host.isFetching ? "checking" : "reachable"`. After a failure, **Retry** starts a refetch, but `isError` stays true while `isFetching`, so the badge stays "Engine not reachable" with no spinner. A background refetch of a healthy host flips the badge to "checking". Cause: `error` and `refetching` are two axes folded into one string by a ternary.
  - `MemoryScreen`, `AttachmentsPanel` and `ModelsScreen` have no `isPending` branch: "loading" and "no session chosen" look like "nothing yet" until the first response, and the empty text appears only on `isSuccess`.
  - `list.isError` with stale `data` renders the alert and the old rows. Acceptable, but not stated anywhere.
- Proposed: one helper next to `client/Query.ts`:

```ts
export const LoadState = { Loading: "loading", Failed: "failed", Empty: "empty", Ready: "ready" } as const;
export type LoadState = (typeof LoadState)[keyof typeof LoadState];
export function loadState(q: { isPending: boolean; isError: boolean; data?: readonly unknown[] }): LoadState { /* ... */ }
```

  Screens then `switch (loadState(list))` ending in `assertNever`. `Connection` gets its own `HostLink = checking | failed | retrying | reachable` with a `switch`.

### 2.2 `LiveTurn` / `TurnView`

- `feed/Reducer.ts:38-59`: `state: string|null`, `ended: boolean`, `error: string|null`, `retrying: string|null`, `gap: boolean`, `streaming: string`. `TurnView.live: boolean` (`TurnView.ts:14`).
- It really encodes: `waiting_first_event | running(streaming or retrying) | awaiting(approval or input) | ended(state, error?)`, plus `gap` as an independent fact.
- The type allows `ended = false` with a terminal `state`, `ended = true` with `retrying` set, and `error` set while running. The reducer avoids them only because `turnEnded` and `feedEnd` reset `streaming` and `retrying` by hand (lines 217-222): the next author of an "end" kind must remember to. Two real holes: `modelDelta` after `ended` still appends to `streaming` (177-183), and `toolStarted` after a `denied` or `succeeded` call moves it back to `running` (200-201).
- `live` is computed two ways: `viewOfLive` uses `!live.ended` (`TurnView.ts:41`), `viewOfTranscript` uses `!isTerminalState(state)` (`:144`).
- Proposed: `type TurnPhase = {kind:"running"; retrying: string|null; streaming: string} | {kind:"awaiting"; on:"approval"|"input"} | {kind:"ended"; state: TerminalTurnState; error: string|null}` and `gap` as a separate flag. `reduceKind` stays pure; add `if (state.phase.kind === "ended") return state` for delta and tool kinds. Derive `TurnView.live` from the phase in both builders. Derive the state types from `MethodResult` (the app depends only on the SDK) instead of copying `TERMINAL_TURN_STATES`.

### 2.3 Operator access (Doctor)

- `SettingsScreen.tsx:290-307`: `operator = doctor.isSuccess`, `refused = doctor.isError && isRefusal(doctor.error)`, an alert when `!operator && !refused && doctor.isError`. While `isPending`, `operator` is false: operator tabs are absent, and a deep link `?tab=doctor` shows the Host tab (301), then jumps when the query resolves.
- Encodes `loading | operator | refused | unavailable`. Proposed: an `Access` enum from one `accessOf(doctor)`; the tab list is `tabsFor(access)` (a table keyed by the enum); `SettingsTab` becomes an `as const` object instead of `string`, `OPERATOR_TABS: string[]` and `includes`.

### 2.4 Settings forms (type editor, session settings)

- `useSettingsForm` (`SettingsSections.tsx:75-96`): `draft`, `advanced` (a text mirror of the same document), `advancedError`, `errors`; `blocked` derived. Two sources of truth for one document, kept in step by `edit()`. `LimitRow` and `CountRow` add a third (the typed text) with a `useEffect` and `eslint-disable` (lines 146, 209).
- Missing states: **dirty** (Save is enabled when nothing changed; the server answers "Nothing changed."), **saving**, **conflict** (`expectedVersion` refused: a generic alert, no "reload" action), **stale** (the selected type changes: `SettingsScreen.tsx:277` remounts the editor under a new `key`, so unsaved edits are lost silently).
- A field's error entry is added by `report(name)` and removed only by the same field; a row that unmounts with an error leaves `blocked = true` (no cleanup effect).
- Proposed: `FormPhase = pristine | dirty | saving | conflict | saved` as a reducer in `useSettingsForm` (events `edit`, `invalid`, `save`, `saved`, `refused`), with `dirty` from `!sameDoc(draft, stored)` (it exists already at `SessionSettingsBody.tsx:116`). Enable Save only when `dirty`.

### 2.5 Label removal

- `LabelsManager.tsx:38-39,63-69`: `removal: Removal|null`, `used: boolean`, `label.usage`; `inUse = removal !== null && (removal.label.usage > 0 || used)`.
- Encodes `closed | confirm(unused) | choose(in use) | deleting`. `used` is set from a server error and reset in two places (success, close). Mutation errors are not reset when a dialog reopens (`save.isError` at `:171`, `remove.isError` at `:222`), so an old failure shows on the next label.
- Race (read, not run): close the edit dialog during a pending save, open another label, and the first save's `onSuccess` calls `setDraft(null)` (`:47`) and closes the new dialog.
- Proposed: one `{label, step: "confirm" | "choose", choice, to}` state; `save.reset()` / `remove.reset()` when a dialog opens or closes.

### 2.6 `MemoryScreen`

- `MemoryScreen.tsx:84-92`: 9 `useState`, six nullable: `chosen`, `sort`, `adding`, `editing`, `removing`, `viewing`.
- `adding`, `editing`, `removing` and `viewing` are mutually exclusive dialogs typed as four independent slots; nothing stops two being non-null.
- Proposed: `type FactDialog = {kind:"none"} | {kind:"add"; ...} | {kind:"edit"; ...} | {kind:"remove"; ...} | {kind:"view"; fact}` in one `useState`, and a `switch (dialog.kind)` that renders the one dialog.

### 2.7 `SessionMenu`

- `SessionMenu.tsx:18` `Target = {kind:"rename"|"archive"|"delete"; session}` is a good start; `settingsFor: string|null` (`:25`) is a second slot for a fifth kind, so Rename and Settings can both be open. Proposed: add `"settings"` to the kind union and drop `settingsFor`; `of(kind)` already exists.

### 2.8 Modes inferred from optional props

- `AttachmentsPanel`: `embedded?: boolean` + `onOpenFile?` (`:60`): `embedded` without `onOpenFile` renders a dead button; `onOpenFile` without `embedded` is ignored.
- `FilePanel.tsx:38`: `embedded = onUnit !== undefined`.
- Proposed: `presentation: {kind:"page"} | {kind:"dialog"; onOpenFile(id); onUnit(n)}`.

### 2.9 Other small clusters

| Where | Flags | Verdict |
|---|---|---|
| `SessionsScreen.tsx:48-50` `creating`, `showArchived`, `deleting` | 1 boolean dialog, 1 filter, 1 slot | Independent; fine. `showArchived` duplicates `SessionList`'s `"live"\|"archived"` (row 22) |
| `ChatScreen.tsx:48-49` `settingsOpen`, `attachmentsOpen` | two dialogs | Chat reviewer's; same "dialog slot" shape as 2.6 |
| `SessionDialogs.tsx:42-43` `text` + `touched` | pristine, touched | Fine; `touched` is a real state |
| `NewSessionDialog.tsx` `create.isPending` only | open, creating | Cancel during `creating` still navigates away on success (`onSuccess`, line 34) |
| `ApprovalsScreen.tsx:55` `busy={answer.isPending}` | one flag for all cards | Answering one ask disables every card; a per-ask `busy` needs `answer.variables?.askId` |

## 3. String-typed and magic-valued states

| Where | What | Problem |
|---|---|---|
| `features/attachments/FilePanel.tsx:91-92` | `ingestState !== "ready" ? (failed \|\| unsupported ? "no text" : "still being read")` | `skipped` and `pending` share the "still being read" branch: a **bug** for `skipped` |
| `features/files/Uploads.ts:43,55,61` | `INGEST_LABEL`, `INGEST_VARIANT` as `Record<string,...>`; `isSettledIngest(state: string)` | A seventh wire value compiles and shows raw text. `FileIngestState` is a closed enum in the protocol (`packages/protocol/src/wire/Views.ts:32`) |
| `feed/Reducer.ts:79,231` | `TOOL_STATUS: Record<string,ToolStatus>`, `TERMINAL_STATES: readonly string[]` | A copy of `TERMINAL_TURN_STATES` (`Views.ts:27`); drifts silently |
| `feed/Reducer.ts:152,225` | `reduceKind(state, kind: string, ...)` with `default: return state` | Intentional ("a kind it does not know changes nothing"). A `FeedKindName` parameter plus an explicit "ignored kind" arm would make it visible and testable |
| `Boot.tsx:20,40` | `STEP_TEXT: Record<string,string>`, `STEP_TEXT[status.step] ?? "Starting"` | `status.step` is the union `"spawn"\|"listening"\|"health"`; the `Record<string,...>` and `??` hide a new step. Use `Record<SidecarStep, string>` |
| `Boot.tsx:39` | `if (alive && status.phase === "starting")` | The only phase handled; `ready`, `failed`, `stopping` are dropped (finding 1) |
| `features/sessions/Edit.ts:4-7` | `isArchived = row.state === "closed"`; `state: string` in 5 row types (`SessionsScreen.tsx:28`, `Grouping.ts:6`, `SessionMenu.tsx:20`, `SessionPanel.tsx:19`) | Session state is `active\|closed` in the demo; the app treats it as `string`. One `SessionLifecycle` type |
| `SettingsScreen.tsx:59,69` | `"failed"\|"checking"\|"reachable"` as untyped literals in ternaries and in `data-state` | 2.1 |
| `SettingsScreen.tsx:284,295,301` | tab as `string` | 2.3 |
| `screens/approvals/ApprovalsScreen.tsx:49` | `item.kind === "approval" ? card : question` | A third kind would render as "A question is waiting". Use `switch` + `assertNever` |
| `lib/Toast.ts:27-34` | `error.code === "unauthenticated"`, `endsWith("_not_found")` | A 7-branch if-ladder over error codes, wire strings inline |
| `features/approvals/Approvals.ts:32`, `LabelsManager.tsx:66`, `TraceScreen.tsx:31`, `Toast.ts:27` | `"ask_not_found"`, `"memory_label_in_use"`, `"trace_not_configured"`, `"unauthenticated"` | AGENTS.md: wire strings have one home (`AiErrorCode`). The app imports only the SDK, so the SDK would have to re-export a typed code list; then these four become constants |
| `features/settings/Settings.ts:9`, `Labels.ts:9-10`, `Memory.ts:7` | `LAYER_LABEL`, `PURPOSE_LABEL`, `LABEL_ORIGIN`, `ORIGIN_LABEL` as `Record<string,string>` plus `?? raw` at the call site (`SettingsScreen.tsx:144,151`, `LabelsManager.tsx:87-88`) | Same pattern as ingest |
| `demo/Backend.ts:43,48`, `Queue.ts:22-24`, `Files.ts:17` | `state: string`, `kind: string`, `ingestState: string`; 15 literal compares | Demo drift is test drift: the fake can invent a state the wire forbids |

`switch` without `assertNever`: `connection/Connect.ts:22` and `features/files/Uploads.ts:20` have no `default`, so they are exhaustive only because the compiler checks the return type. At run time an unknown action would return `undefined` (the upload reducer would then set the state to `undefined`). `assertNever` costs one line each.

## 4. Unguarded transitions, races, idempotence

All of this is from reading the code; none was reproduced (section 7).

1. **Sidecar start and stop** (`sidecar/Manager.ts`). The guard is `if (this.child !== null)` (116), set only after `await spawner.spawn()` (123-124): two `start()` calls in the same tick both pass. `stop()` (142-143) returns when `child === null`, which is also true during the `spawn` await, so a quit during start (`Tauri.ts:86`) or `pagehide` (`:87`) is lost and the child outlives the window. `set()` (159) takes any status. `onExit` while `starting` rejects the pending promise; while `ready` it sets `failed` (189); while `stopping` it does nothing (correct). Two `stop()` calls both run `halt()` (the "stopping twice is harmless" test passes because its fake exits at once). Fix: a `transition(from[], to)` table, `start()` allowed only from `idle | stopped | failed`, and `stop()` during `starting` sets a flag that the start path checks after each await.
2. **Boot is not idempotent** (`Boot.tsx:34-67`). The effect cleanup disposes only `opened`. If the cleanup runs while `connect()` is in flight, the late result is disposed (46-48, good), but a second `connect()` has already started, so in Tauri two sidecars start (the reason `main.tsx:12` bans StrictMode). `onConnected` is in the dependency array: an unstable callback would reconnect on every render (today only tests could pass one). The native listeners are never removed: `listen(QUIT_EVENT)` and `pagehide` (`Tauri.ts:86-87`); a second `startSidecarConnection` registers them again. Fix: a single-flight connect keyed by plan, or return the existing connection while one is starting.
3. **Upload reducer transitions are unchecked** (`Uploads.ts:20-35`): `done` and `fail` apply to any status (a `fail` after `done`, a `done` on a `queued` item). `clear` correctly keeps `queued | uploading`. Add `from` guards: `start` only from `queued`, `done` and `fail` only from `uploading`.
4. **Upload queue has no "busy" state** (`useUploadQueue.ts:30-52`): "one at a time" holds inside one call; two drops start two interleaved loops. `notice` is cleared only by the next `upload`. Fix: a `running` flag or counter inside the reducer, or a promise chain in a ref, so a second `upload` appends to the running loop.
5. **Feed reducer ignores phase** (`feed/Reducer.ts:142-228`): no kind is refused after `ended`; a tool call goes `denied -> running` on a late `tool.started`. The only guard is `seq <= lastSeq` (145). Add an `ended` guard and a `canAdvance(from, to)` for `ToolStatus`.
6. **`NewSessionScreen.send` retry** (finding 4): `createSession` runs on every attempt; a failure after it leaves a session with no turn. Keep the created session id for the attempt and resume at the failing step.
7. **Two-step save** (`SessionSettingsBody.tsx:104-117`): settings layer, then session; if the second fails the first stays applied while the form still holds the old `settings.version`. Retry resends with the old `expectedVersion` and is refused. Use two mutations with their own states, or skip the layer when it was already saved (`savedVersion`).
8. **Mutation errors outlive their dialog** (`LabelsManager.tsx:171,222`): no `reset()`. `SessionDialogs.RenameForm` avoids it by remounting under `key` (good).
9. **State after unmount**: none found in this area that would misbehave. `useFollow` uses a `stopped` flag and a cleanup (`useFollow.ts:59-86`), `useCopied` clears its timer, `Boot` uses `alive`. `ThemeProvider` applies the theme in the initializer and again in an effect (harmless duplicate).
10. **Stale closures**: `usePollWhile` keeps the latest `tick` in a ref (good). `useUploadQueue` returns a fresh object each render, harmless for now.
11. **Approval answer**: `useAnswer` invalidates in `onSettled`, so a failed answer refetches too (good); an ask already answered from another window is handled by the `ask_not_found` fallback (`Approvals.ts:32`). `busy` is global (2.9).
12. **Optimistic updates**: none in the area (everything goes through invalidate), which keeps the machines simple.

## 5. Good examples to copy

| Example | Where | Why |
|---|---|---|
| Discriminated union + exhaustive `switch` over a mode | `connection/Plan.ts:7-17`, `connection/Connect.ts:22-39` | Three modes, one pure planner, no booleans; add a mode and `connect` stops compiling |
| Boot phases as a union with data in each arm | `Boot.tsx:18` | `connecting{step}`, `ready{connection}`, `failed{message,log}`: a connection cannot exist while failed |
| Sidecar status as a union with per-phase data | `sidecar/Manager.ts:22-29` | `failed` carries `reason` and `log`; `ready` carries the URL. Missing: the transition table |
| Upload item status + reducer + `Record<UploadStatus,...>` | `features/files/Uploads.ts:4,20,58` | The variant table is keyed by the union, so a new status fails to compile (the ingest tables next to it are not: copy this one) |
| Limit as `default \| none \| value` | `features/settings/TypeSettings.ts:70-80` | Replaces "nullable + isDefault + isUnlimited"; pure `limitOf` and writer |
| `useDismissible`: the state is the dismissed message, not a flag | `lib/useDismissible.ts:11-18` | No boolean to desynchronise |
| `Target` union of dialogs with `of(kind)` | `features/sessions/SessionMenu.tsx:18-27` | The shape to extend (2.7) and to copy into `MemoryScreen` |
| Sub-agent states and roll-up | `features/subagents/States.ts` (chat reviewer's) | `as const` object + union, `stateOfTurn` over the wire values, every `switch` ends in `assertNever`, a test walks every value |
| Hash router `matchRoute` returns `Match \| null` | `router/Router.tsx:34-55` | Pure; `tests/app/Routing.test.ts` exists |
| `RenameForm` keyed by session id | `features/sessions/SessionDialogs.tsx:36` | Remount instead of reset: state cannot leak between sessions |
| `useFollow` `stopped` flag and `stop` ref | `features/chat/useFollow.ts:59-86` | Cancels the previous stream before starting a new one |

## 6. Prioritised refactor list

Naming (AGENTS.md): enums are `as const` objects plus a same-name union type (`export const X = {...} as const; export type X = (typeof X)[keyof typeof X]`), as `SubAgentState` does. Wire values stay snake_case; TypeScript keys PascalCase.

| P | Refactor | Severity | Effort | Helper or enum | Table-driven test that pins it |
|---|---|---|---|---|---|
| 1 | Surface `ready -> failed` of the sidecar in Boot (a `crashed` phase with the log, same screen as `failed`, "Try again" restarts) | bug risk now | S | `BootState` gains `{phase:"crashed"}`; `progress` becomes `onStatus` with a `switch` | Boot reducer table: (phase, SidecarStatus) -> phase; a fake manager emits `ready` then `failed` |
| 2 | Transition table in `SidecarManager`; `start()` only from `idle \| stopped \| failed`; `stop()` during `starting`; single-flight start for Boot | bug risk now | M | `SIDECAR_TRANSITIONS: Record<SidecarPhase, readonly SidecarPhase[]>` | `Sidecar.test.ts`: (phase x action) table, "stop during spawn", "start twice in one tick" (the fake spawner exists; make `spawn` async to expose the race) |
| 3 | Type the wire states: `IngestState`, `SessionLifecycle`, turn state and its terminal list derived from `MethodResult`; `Record<IngestState,...>` for label and variant; fix the `skipped` text | bug risk now (`skipped`) | S | `ingestSentence(state)` as `switch` + `assertNever`; delete the `TERMINAL_STATES` copy | One row per wire value: label, variant, sentence, settled?; a test that fails when the protocol adds a value |
| 4 | Make the multi-step submits resumable: new-session send, session settings save, upload queue "busy" | bug risk now | M | `SendStep = create \| attach \| start \| done` kept in a ref; `savedVersion` | Retry tests: fail at each step, assert one session and one settings write |
| 5 | `loadState(query)` helper and a `LoadState` enum; replace the 37 ladders; add the missing loading branches; `HostLink` for the badge | maintainability (+1 bug in `Connection`) | M | `lib/LoadState.ts` | Table: (isPending, isError, data) -> state, including error with stale data and refetch after error |
| 6 | Dialog unions: `FactDialog` (MemoryScreen), fold `settingsFor` into `Target`, label-removal steps, `reset()` on close | maintainability | S-M | one dialog union per screen | Reducer table (open from X -> state); "cannot open two" |
| 7 | `TurnPhase` in `LiveTurn`; derive `TurnView.live`; guard events after `ended`; guard `ToolStatus` regress | maintainability, one latent bug | M | `canAdvance(from, to)` for tools | Extend `Feed.test.ts`: (phase x FeedKind) table; a replay after `ended` is a no-op |
| 8 | Settings form phase (`pristine, dirty, saving, conflict, saved`), a typed `SettingsTab`, an `Access` enum for Doctor | maintainability | M | `formReducer` in `SettingsSections.tsx` | (phase x event) table; deep link `?tab=doctor` while loading |
| 9 | `AttachmentsPanel` / `FilePanel` `presentation` union | maintainability | S | `{kind:"page"} \| {kind:"dialog", ...}` | Compile-time; one UI test per presentation |
| 10 | `assertNever` in `Connect.ts:22`, `Uploads.ts:20`, `ApprovalsScreen.tsx:49` | maintainability | S | existing helper | covered by 2 and 3 |
| 11 | Import the wire error codes once (4 sites) | maintainability | S | SDK re-export of the code list | add the 4 literals to what `tests/guards/LiteralGuards.test.ts` scans |

### `assertNever`: unify

There are two identical copies: `apps/agent-harness-app/src/lib/Never.ts` and `packages/core/src/Never.ts` (exported from `core/src/index.ts`); the bodies and the message ("unhandled <what>: <json>") are the same. The app depends only on `@agent-harness/client-sdk`, not on core. **Recommendation:** keep one implementation in core, re-export it from the SDK, and delete `lib/Never.ts`. If the SDK should not carry a utility, keep the app copy and register it in the existing "second definition of a shared helper" scan of `tests/guards` as a recorded exception whose count falls when it is unified. Not urgent: the two are equal today and all 34 chat uses go through the app copy.

### Opt-in guard: what the counting says

I ran the heuristics over the app (`rev-screens-count.ts`, `rev-screens-count2.ts`). "Judged" means I read the site; I did not judge chat-owned hits.

| Heuristic | Hits (whole app, non-test) | Judged true positive | Judged false positive | Not judged | False-positive rate |
|---|---|---|---|---|---|
| Component with >= 4 `useState<boolean>` / `useState(false)` | **0** (maximum 3, `Composer.tsx`) | 0 | 0 | 0 | n/a: recall is near zero |
| Type with >= 3 boolean members | 3 | 0 | 1 (`SidebarContextProps`, vendored shadcn) | 2 (`KeyFacts`, `QueueMenuProps`, chat; `KeyFacts` is the input snapshot of a pure state function) | 1 to 3 of 3 |
| Type with >= 2 boolean members | 12 | 1 (`LiveTurn`) | 4 (`LimitField` static config, `ApprovalCardProps` view props, `DemoOptions`, demo `Command`) | 7 (6 chat, 1 vendor) | 4 of 5 judged (80 %) |
| File with >= 3 `useState<X \| null>` | 2 | 1 (`MemoryScreen`) | 0 | 1 (`Composer`) | 0 of 1 judged |
| File with >= 5 `useState` (non-vendor) | 7 (`MemoryScreen` 9, `Composer` 9, `SettingsSections` 7, `SettingsScreen` 5, `SessionsScreen` 5, `ChatScreen` 5, `ModelSelector` 5) | 1 (`MemoryScreen`) | 2 (`SettingsSections` and `SettingsScreen`: the states sit in 3 to 5 separate components) | 4 | 2 of 3 judged |

Reading: a **boolean** guard would be nearly silent (the code rarely uses `useState(false)`), and what it flags at threshold 2 or 3 is mostly props or static config. The clusters that matter are "several nullable slots in one component" and "several query flags read in one JSX expression". Suggestion, in order of value:

1. Guard A (low noise): flag **>= 3 `useState<... | null>` in one component function** (2 hits today, one real). Allow a site with a `// state-machine: ok` comment.
2. Guard B: flag a query whose `.isPending` / `.isError` / `.isSuccess` are read in more than one JSX conditional of the same component. 37 sites today: put them in `tests/guards/ratchet-exceptions.json` and let the count only fall as `loadState` is adopted.
3. Guard C: flag `state: string` in a type and `Record<string, ...>` tables whose keys equal a wire enum (35 literal compares, 8 such tables today); ratchet it.
4. Do not make the boolean-members rule a failing guard (80 % false positives on the judged hits at threshold 2). If wanted, keep it as a report that prints and never fails.

Home: `tests/guards`, next to `LiteralGuards.test.ts`, using `Ratchet.ts` and `SourceScan.ts` (I did not read those two in detail).

## 7. Honest limits

- Read in full: `Boot.tsx`, `connection/*`, `sidecar/Manager.ts`, `sidecar/TauriSpawner.ts`, `native/*`, `feed/*`, `features/files/Uploads.ts`, `features/attachments/useUploadQueue.ts`, `AttachmentsPanel`, `AttachmentsControl`, `screens/settings/SettingsScreen.tsx`, `features/settings/TypeSettingsEditor.tsx`, `features/memory/LabelsManager.tsx` (all but the first 30 lines), `SessionsScreen` (40-129), `NewSessionScreen` (20-113), `NewSessionDialog` (20-103), `useCreateSession`, `lib/useDismissible`, `Toast`, `UseCopied`, `ErrorBoundary`, `router/Router.tsx`, `features/theme/*`, `CommandPalette`, `client/ClientProvider.tsx`, `features/approvals/Approvals.ts`, `ApprovalCard` (15-88), `ApprovalsScreen`, `useFollow`.
- Read in part: `FilePanel` (30-100), `TypeSettings.ts` (1-80), `SettingsSections.tsx` (55-260 of 442), `MemoryScreen` (76-200 of 361), `SessionDialogs` (30-100), `SessionSettingsBody` (75-184), `SessionMenu` (15-109), `SessionList` (80-140), `SearchScreen` (50-168), `TraceScreen` (95-175), `Shell.tsx` (1-76).
- Only grepped: `ModelsScreen`, `features/cost/*`, `features/tree/*`, `features/trace/Trace.ts`, `features/search/Search.ts`, `features/sidebar/*` apart from `SessionList`, `lib/*` apart from those named, `client/Query.ts`, `components/ProblemAlert`.
- The demo backend (2,832 lines) was only grepped for lifecycle fields (`state`, `canceled`, queue and ingest transitions); rows 38-40 of the catalogue are marks, not traced races.
- Not run: the app, the Tauri shell, the test suite, `bun run typecheck`. Findings 1, 2 and 4 and items 2.1, 2.5, 4.1 and 4.2 are from reading the code, not from reproducing them. 4.1 and 4.2 are race analyses: the fake spawner in `tests/app/Sidecar.test.ts` exits synchronously and would not show them. The `Connection` badge behaviour after Retry follows TanStack Query's status model (`status` stays `error` while `fetchStatus` is `fetching`); I did not render it.
- The counting uses regexes, not the TypeScript AST. The `useState` boolean row counts only literal `useState(false|true)` and `useState<boolean>(...)`. Nested braces can hide a type from the "boolean members" counter. The `switch` classifier looks 2,500 characters ahead for `assertNever` or `default`, so a long switch can be misfiled (the long `feed/Reducer.ts` switch was fixed by hand). A boolean returned by a hook (`isPending`) is counted in the query rows, not as `useState`.
- Chat, composer, sub-agent and `components/ui` code appears only in the totals columns and was not reviewed. Tests were not reviewed beyond file names and the test headings of `tests/app/Sidecar.test.ts`.
