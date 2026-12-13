Status: investigation, read-only review. Nothing was changed in the code; this page only records findings and a refactor list. Reviewed at commit 5ff82bc.

# State-machine review: app composer and chat area

Question: does the area follow state-machine-like patterns, so that rogue booleans are avoided in favour of enum states and `switch` style?

Area: `apps/agent-harness-app/src/` `features/chat`, `screens/chat`, `features/sidebar`, `features/attachments`, `features/sessions`, `features/subagents`, and the shared hooks `lib/use*`, `lib/UseCopied.ts` (67 files, about 7,050 lines). All paths below are relative to that folder unless they start with `tests/`.

## Top 5 findings

1. **The new machines are good, and the area splits in two.** The composer, picker, "+" menu, queue item, sub-agent and command-outcome machines are pure discriminated unions with `as const` enums, a transition function and `assertNever` (35 of 39 real `switch` statements end in `assertNever`; the other 4 are listed in 3.3 and 3 are fine). The older code around them (ChatScreen, TurnCard, ModelSelector, sessions menus, uploads, PlusLists) is still booleans, nullable `useState` and string compares.
2. **BUG RISK: the composer can get stuck in `Commanding`.** `Composer.submit` does `dispatch(BeginCommand)` then `await runner.run(...)` with no `try/catch` (`features/chat/Composer.tsx:237-239`). `useRunCommand.run` calls `await perform(...)` (a client action, e.g. `open_workspace` awaits `env.workspace()`, a network call) and `await refresh(...)` outside any catch (`features/chat/useRunCommand.ts:123,134`). A rejection leaves `pending = Command` forever: Enter and Send do nothing until the page reloads. Same shape for the confirm promise: `ask()` never resolves if the composer unmounts while `Asking` (`useRunCommand.ts:68-81`). Found by reading; not reproduced.
3. **The turn state is a raw `string` with three parallel vocabularies.** `TurnView.state: string` (`feed/TurnView.ts:13`), `TERMINAL_STATES: string[]` (`feed/Reducer.ts:231`), `RETRYABLE_STATES: Set<string>` and `STATE_BADGE: Record<string, ...>` (`features/chat/Adapter.ts:58,35`) and `=== "final_answer"` in `TurnCard.tsx:106`, while `features/subagents/States.ts:30` already has the exhaustive `stateOfTurn(WireTurnState)`. A new wire state compiles everywhere except where it matters.
4. **Rogue-boolean clusters that allow impossible states:** `PlusLists.tsx:28` `{loading, failed}` (both true is possible; the picker next door has the `ListStatus` enum), `SessionMenu.tsx:24-25` `target` + `settingsFor` (rename and settings dialogs can be open together), `ChatScreen.tsx:48-49` `settingsOpen` + `attachmentsOpen` (+ the `own` state of `AttachmentsControl`), `ChatScreen.tsx:203` `busy = send || regenerate || answer || archived` (one flag for four causes), `ModelSelector.tsx:50-59` `optimistic` + mutation `isPending` (two quick picks flicker back).
5. **Async gaps and stale closures in the composer's edit flow.** `startEdit` stashes `draft` and `chips` captured before `await queue.beginEdit` (`Composer.tsx:117-130`): text typed during the await is lost from the stash, and a second click leaks a second lease. The `notice` alert is never cleared except on the next `startEdit` (`Composer.tsx:128`), and a transient renew error sets it with the title "Edit not saved" while the edit goes on and never clears it (`Composer.tsx:179,295`).

Numbers behind these are in the table of section 2.1.

## 1. Catalogue of state machines

Legend: **E** = explicit enum or union with a transition function and `assertNever`. **P** = partial (an enum exists but the facts feeding it are loose, or no transition function). **I** = implicit (booleans, nullable fields, strings).

| Entity | States | Transitions live in | Kind |
|---|---|---|---|
| Composer pending call | `null`, send, queue, save, command | `ComposerState.ts:39` `reducePending` (reducer, `useReducer` in `Composer.tsx:87`) | E |
| Composer edit of a queued message | none, editing (+ stash, lease) | `ComposerState.ts:80` `reduceEdit` | E |
| Composer phase (10 phases) | idle, drafting, sending, running, runningDrafting, queueing, commanding, editing, editingEmpty, saving | `ComposerState.ts:115` `phaseOf`, derived from `running`, `hasDraft`, `pending`, `edit` (no stored phase) | E (derived, good) |
| Composer controls and Enter | per-phase visibility matrix, enter action | `controlsOf`, `enterActionOf` (`ComposerState.ts:134,181`) | E |
| Inline picker | closed, open (trigger, source, query, index), dismissed | `PickerState.ts` `reducePicker` | E |
| Picker list loading | loading, ready, failed | `usePicker.tsx:63` (derived from react-query flags), `ListStatus` | E (derived) |
| "+" menu | closed, open(sub) | `PlusMenuState.ts:27` `reducePlus` | E |
| Command run outcome | done, keep, sendAsTyped; failure kinds; outcome kinds | `RunCommand.ts`, `useRunCommand.ts:83` | E |
| Command feedback | none, usage, problem | `useRunCommand.ts:42` (`useState<Feedback>`, a union) | E (no transition table; set in 4 places) |
| Command confirm | closed, asking | `useRunCommand.ts:43,68` (`useState<Confirm>` plus a promise whose resolver lives in the state) | P |
| Queue item UI | queued, steering, deleting, failed, ... | `QueueMachines.ts:99` `transitions` (12 switches, 13 `assertNever`) | E |
| Queue panel mode | idle, beginning, editing, leased by other | `QueueMachines.ts:284` `panelModeOf` from `PanelFacts` | E (derived) |
| Queue "beginning" | `string \| null` | `useQueue.ts:68` | I, small (see 2.2 #9) |
| Sub-agent state | queued, running, awaiting_approval, done, failed, canceled | `States.ts:30,60` `stateOfTurn`, `nextStates` | E |
| Sub-agent node body, expand, load | 5 bodies, `Expand`, `Load` | `States.ts`, `SubAgentTree.tsx:50-53` | E |
| Sub-agent menu open | boolean in a module global | `OpenStore.ts:7` (`useSyncExternalStore`) | I, acceptable (one boolean, one writer path) |
| Follower of a turn | idle, following(turnId, live), error | `useFollow.ts:21` `followReducer`, string action types, no `assertNever` | P |
| Turn state (wire) | 10 wire strings | `feed/Reducer.ts:231`, `Adapter.ts:35,58`, `TurnCard.tsx:57,65,104-106`, `StateBadge` | I (three vocabularies, see 3.1) |
| Chat screen | loading, error, archived, empty, ready, running | `ChatScreen.tsx:201-215`: `session.isError`, `archived`, `views.length === 0 && transcript.isSuccess`, `running`, `busy` | I |
| Message edit in a turn | closed, editing(text) | `TurnCard.tsx:56` `useState<string \| null>`, opened by a counter `editAsked` | I |
| Model selection | server value, optimistic, draft | `ModelSelector.tsx:50-67` `optimistic` + mutation | I |
| Model picker filter chip | favorites, all, group id (strings) | `ModelSelector.tsx:90,146` | I |
| Session dialogs (rename, archive, delete, settings) | closed, one of four | `SessionMenu.tsx:18,24-25`: `target` (kind + session) plus a separate `settingsFor` | P |
| Dialog "keep last value while closing" | value or null | `SessionDialogs.tsx:21` `useLast` ref | I, small, fine |
| Rename form | pristine, touched, saving, error | `SessionDialogs.tsx:42-43` `touched` + mutation flags | I (small) |
| Settings editor | pristine, changed, blocked, saving, error | `SessionSettingsBody.tsx:87-119`: `title`, `choice`, `layerChanged`, `form.blocked`, `save.isPending` | I |
| Sidebar session list view | live, archived | `SessionList.tsx:87` inline `"live" \| "archived"` | I (string union, 6 compares) |
| Attachments dialog open | `open` prop or own state | `AttachmentsControl.tsx:21-23` (`controlled ?? own`) | I (two owners) |
| Attachments body | list, file(id, unit) | `AttachmentsBody.tsx:15` nullable object | P (fine) |
| Upload item | queued, uploading, done, failed | `files/Uploads.ts:20` `uploadsReducer`, string status and string actions, no `assertNever`, no illegal-transition guard | P |
| File ingest state | pending, extracting, ready, failed, unsupported, skipped | `Uploads.ts:48-62` `Record<string, ...>` and `isSettledIngest` string compares | I |
| Dragging a file over a drop zone | boolean | `Composer.tsx:86`, `AttachmentsPanel.tsx:63` | I (see 4 #6) |
| Copy button | idle, copied (1.5 s) | `lib/UseCopied.ts:13` boolean + timer, cleaned on unmount | I, fine |
| Dismissible notice | shown, dismissed(message) | `lib/useDismissible.ts:11` stores the dismissed text, not a flag (good) | E-ish |
| Context meter "sort by size" | boolean | `ContextMeter.tsx:42` | I, fine (one independent toggle) |

## 2. Rogue-boolean clusters

### 2.1 Counting table

Counted by a Node script over the files (method and limits in 6.4 and 7).

| Measure | Area (67 files) | Whole app src (209 files) |
|---|---|---|
| `useState(false/true)` or `useState<boolean>` | **12** in 9 files (Composer 3, ChatScreen 2, 7 files with 1) | 19 |
| `useState<... \| null>(null)` | 16 in 14 files | 30 |
| All `useState` | 45 | 94 |
| Component with >= 4 boolean `useState` | **0** | 0 |
| Component with >= 3 boolean `useState` | 1 (Composer: `dragging`, `queueOpen`, `meterOpen`) | 1 |
| Types, interfaces, props with >= 3 boolean members | **1** (`PickerState.ts` `KeyFacts`, 5 booleans, an input struct, a legitimate use) | 1 |
| Types with exactly 2 boolean members | 3 (`PickerRow`, `PlusLists` `Status`, `TurnCardProps`) | 8 |
| Boolean members in all type literals | 19 | 46 |
| Real `switch` statements | 39 | 46 |
| `switch` ending in `assertNever` | **35** (90%) | 36 |
| `switch` with another `default:` | 3 (`PickerState.ts:179`, `QueueMachines.ts:337`, `RunCommand.ts:101`, all over open wire strings) | 7 |
| `switch` with neither | 1 (`useFollow.ts:22`) | 3 |
| `if / else if` chains of 3 or more arms | **1** (`ModelSelector.tsx:125-142`, five arms on `event.key`) | 1 |
| react-query `isPending/isError/isSuccess` uses in the area | 33 | files using both a pending and an error flag: 19 |
| Raw string compares of a state field (`=== "queued"` and similar) | about 30 in the area; see 3.2 (`TurnCard.tsx` 4, `useQueue.ts` 3, `SessionList.tsx` 4, `PlusLists.tsx` 3, `FilePanel.tsx` 3) | n/a |

Reading: the booleans are not many. The problem is not volume; it is the handful of places where a boolean pair or a `string | null` stands in for a machine, and where wire strings are compared directly.

### 2.2 The clusters

| # | Where | Flags | States they really encode | Impossible combination allowed | Proposed type and transitions |
|---|---|---|---|---|---|
| 1 | `features/chat/PlusLists.tsx:28,72,85,116,145` | `{loading: boolean; failed: boolean}` built from `isPending` and `isError` | loading, failed, ready | `loading && failed` (the component silently prefers loading, `PlusLists.tsx:31`) | Reuse `ListStatus` (`PickerEntries.ts`: Loading, Ready, Failed) from the picker: one `statusOf(query)` used by both. Delete `Status`. |
| 2 | `features/sessions/SessionMenu.tsx:24-25` | `target: {kind, session} \| null` plus `settingsFor: string \| null` | closed, rename, archive, delete, settings | rename dialog open and settings open together (two openers, no mutual exclusion) | `type Dialog = {kind: Closed} \| {kind: Rename, session} \| {kind: Archive, session} \| {kind: Delete, session} \| {kind: Settings, sessionId}`; events `Open(kind, row)`, `Close`. Also turns the inline `"rename" \| "archive" \| "delete"` (line 18) into an `as const` enum. |
| 3 | `screens/chat/ChatScreen.tsx:48-49` plus `AttachmentsControl.tsx:21-23` | `settingsOpen`, `attachmentsOpen`, and `own` inside the control (`controlled ?? own`, two owners) | no overlay, settings, attachments | both dialogs open; the control's own state and the prop disagree when the prop switches between undefined and defined | `type Overlay = None \| Settings \| Attachments` in the screen; make the control fully controlled (drop `own`). |
| 4 | `screens/chat/ChatScreen.tsx:201-203` | `running`, `archived`, `send.isPending`, `regenerate.isPending`, `answer.isPending` folded into `busy` | ready, running (turn), sending, regenerating, answering, archived | `busy` hides the cause: Retry, Regenerate, Branch and Edit are all disabled by the same flag, whatever the reason | `type ChatMode = Loading \| Failed(error) \| Archived \| Idle \| Running \| Mutating(kind)` with `modeOf(facts)` (same style as `panelModeOf`) and a `switch` in the view; pass `mode`, not `busy`, to `TurnCard`. |
| 5 | `screens/chat/ChatScreen.tsx:209,263,201` | `session.isError`, `transcript.isSuccess`, `views.length === 0`, `archived` | loading, failed, empty, ready | `transcript.isError` is never handled; while `session` or `transcript` is pending nothing is drawn (blank) | Same `ChatMode`: `Loading` and `Failed` are states. |
| 6 | `features/chat/ModelSelector.tsx:50-59` | `optimistic: ModelChoice \| null` plus the mutation (`isPending`) plus `draft` prop | server value, optimistic (saving), saved, failed | two quick picks A then B: A settles and runs `setOptimistic(null)` while B is in flight, so the button shows the old model until B ends (flicker) | `Selection = Settled(server) \| Saving(choice, seq)`, clear only if `seq` matches the latest (or use the mutation's `variables` while `isPending`, the react-query idiom, and drop the state). |
| 7 | `features/chat/ModelSelector.tsx:90,146` | `chip: string`; sentinels `FAVORITES_CHIP`, `ALL_CHIP` mixed with provider group ids | favorites, all, group(id) | a group whose id equals a sentinel; a stored chip that no longer exists (`startChip` guards this at start only) | `type Chip = {kind: Favorites} \| {kind: All} \| {kind: Group, id}`; `switch` in `visibleGroups` and `headings` (line 146). |
| 8 | `features/chat/TurnCard.tsx:56-64` plus `ChatScreen.tsx:51,273` | `editing: string \| null`, `editAsked: number` counter, `busy`, `terminal` | closed, editing | the counter is an event passed as state (works only because the effect depends on it); the guard "only the last turn" is in the parent (`ChatScreen.tsx:273`) | A one-shot request consumed with `onConsumed`, or a reducer event. Edit machine `Closed \| Editing(text)` with `Begin`, `Change`, `Submit`, `Cancel`. |
| 9 | `features/chat/useQueue.ts:68,96` | `beginning: string \| null`, `leased`, `options.editing` | idle, beginning(id), editing(id) (self), leased by another | covered: `panelModeOf` takes the three facts and returns one mode. Low priority. | Fold `beginning` into the same reducer as `local` (events `BeginRequested`, `BeginEnded`). |
| 10 | `features/chat/Composer.tsx:86,98-101,293-302` | `dragging`, `queueOpen`, `meterOpen`, `help: string \| null`, `notice: string \| null`, `anchor`; plus the machine-owned `plus`, `pending`, `edit` | `queueOpen`, `meterOpen`, `help`, `plus` are four disjoint popups (QueueMenu, ContextMeter, Help dialog, "+" menu) | `open_queue` while `plus` is open shows two at once; `help`, `notice` and `runner.feedback` Problem are three alert sources shown together | `type Popup = None \| Plus(sub) \| Queue \| Meter \| Help(search)` reducer next to `reducePlus` (extend `PlusState`, do not add a fourth store); `type Banner = None \| EditLost \| RenewFailed(msg) \| CommandProblem` with a precedence. |
| 11 | `features/attachments/useUploadQueue.ts:27,35` | `notice: string \| null`, set on every `upload` call | none, unreadable-path notice | the notice is replaced or cleared by the next drop even while a first batch still runs | Make it a field of an `UploadsState`. Low severity. |
| 12 | `features/sessions/SessionSettingsBody.tsx:87-119` | `title: string \| null`, `choice: ModelChoice \| null`, `layerChanged`, `titleChanged`, `choiceChanged`, `form.blocked`, `save.isPending`, `save.isError` | pristine, dirty, blocked, saving, failed, saved | `save` sends two requests in sequence (`settings.update` then `sessions.update`, lines 106-111): if the second fails the first is already written and the form still says "changed" (a partial save has no state) | `Save = Idle \| Saving \| PartiallySaved(step) \| Failed`; or send both in one server call. |
| 13 | `features/sidebar/SessionList.tsx:87` | `view: "live" \| "archived"` inline | live, archived | none (it is a union), but compared with `===` six times (`SessionList.tsx:115,118,127,132`, `Grouping.ts:34,35`) | `as const` enum `SessionView`, one `switch` in `groupSessions` and one in the header. |
| 14 | `features/chat/useRunCommand.ts:42-43,68-81` | `feedback`, `confirm` (union) plus a Promise resolver kept inside the state | idle, asking, answered | a second `run()` while `Asking` replaces the first resolver, which then never resolves (the first `run` hangs); unmount while `Asking` leaves the promise pending forever | One reducer `RunState = Idle \| Running \| Asking(line) \| Done(feedback)` with the resolver in a ref; on unmount resolve with `false`. |

## 3. String-typed and magic-valued states

### 3.1 Turn state (the main one)

| Where | What |
|---|---|
| `feed/TurnView.ts:13` | `readonly state: string` |
| `feed/Reducer.ts:231-233` | `TERMINAL_STATES: readonly string[]`, `isTerminalState(state: string \| null)` |
| `features/chat/Adapter.ts:35-47` | `STATE_BADGE: Record<string, StateBadge>`; an unknown state shows as is (deliberate, forward compatible) |
| `features/chat/Adapter.ts:58` | `RETRYABLE_STATES: ReadonlySet<string>` |
| `features/chat/TurnCard.tsx:57,65,104,106` | `isTerminalState`, `tool.status === "awaiting_approval"`, `RETRYABLE_STATES.has`, `view.state === "final_answer"` |
| `features/subagents/States.ts:30-54` | the same ten wire values in an exhaustive `switch` with `assertNever` (the good version) |

Impact: a new wire state (say `paused`) compiles in the five places above and is silently "not terminal, not retryable, default badge". The sub-agent machine would fail to compile. Fix: one `TurnStage` enum in `feed/` (`as const` plus union) with `stageOf(wire: string)` returning a `TurnStage` or `Unknown`, then `isTerminal`, `isRetryable`, `badgeOf` as exhaustive `switch`es. The forward-compatible fallback stays, as an explicit `Unknown` member.

### 3.2 Other string compares

| Where | Strings | Proposed |
|---|---|---|
| `features/chat/useQueue.ts:102-104` | `item.state === "queued"`, `item.kind === "steer"`, `"message"` | wire enums from the SDK type, or constants next to `QueueMachines.ts` |
| `features/files/Uploads.ts:12,20-33,48-62` | `UploadStatus` string union, string action types, reducer without `assertNever`, `INGEST_LABEL: Record<string, string>`, `isSettledIngest` raw compares | `as const` `UploadStatus` and `IngestState`; exhaustive reducer; `Record<IngestState, ...>` makes a missing label a compile error |
| `features/chat/PlusLists.tsx:150-153` | `plugin.status === "failed"`, `"mounted"` | `switch` over a plugin status enum |
| `features/attachments/FilePanel.tsx:45,92`, `AttachmentsPanel.tsx:172` | `ingestState === "ready"`, `"failed"`, `"unsupported"` | the same `IngestState` helpers (`isReady`, `isFailed`) |
| `features/chat/TurnMessages.tsx:99` | ternary chain on `part.kind` | `switch (part.kind)` with `assertNever` where all kinds are rendered; one `=== "text"` (`TurnCard.tsx:68`, `useQueue.ts:25`) is fine |
| `features/chat/useFollow.ts:22-31` | string action types `"begin" \| "line" \| "failed" \| "clear"` | `FollowEventType` `as const` and an `assertNever` default (the compiler already checks exhaustiveness through the return type, but the other reducers all use the explicit guard) |
| `features/chat/ModelSelector.tsx:125-142` | five-arm `else if` ladder over `event.key` and DOM attributes | a `KeyAction` enum and `switch` with `assertNever`, as `pickerKeyOf` does (`PickerState.ts:179`) |

### 3.3 `switch` statements without `assertNever` (4 real)

| Where | Verdict |
|---|---|
| `PickerState.ts:179` (`switch (facts.key)`, default `Pass`) | fine: the input is the open DOM `key` string |
| `QueueMachines.ts:337` (`switch (code)`) | fine: open wire error codes, default maps to a generic reason |
| `RunCommand.ts:101` (`switch (error.code)`) | fine: same |
| `useFollow.ts:22` | add the explicit guard for consistency |

(A fifth match, `useRunCommand.ts:13`, is a comment, not a switch.) No `default:` swallows a closed enum in this area. That is a good result.

## 4. Unguarded illegal transitions, races, idempotence

| # | Where | Problem | Severity |
|---|---|---|---|
| 1 | `Composer.tsx:237-239`, `useRunCommand.ts:123,134` | `BeginCommand` is dispatched before `await runner.run(...)`, with no `try/finally`. A rejected `perform` (e.g. `open_workspace`'s network read), `refresh` or `onStarted` leaves `pending = Command`; the phase is `Commanding` forever and Enter does nothing. The `send` branch (lines 252-262) does have the catch. | bug risk now |
| 2 | `useRunCommand.ts:68-81` | `ask()` stores a resolver in state; unmount, or a second `run` while `Asking`, leaves a Promise pending, and `Composer` stays `Commanding` | bug risk now (rare) |
| 3 | `Composer.tsx:117-130` `startEdit` | After `await queue.beginEdit` the code uses `draft` and `chips` from the click's closure (stale), so text typed during the lease request is overwritten by `setDraft(started.text)` and is not in the stash. The guard `edit.kind === Editing \|\| pending !== null` is also read before the await: two quick clicks on two queue rows take two leases; the second `Begin` is ignored by the reducer (`ComposerState.ts:82`) and its lease is never cancelled. | bug risk now (narrow window) |
| 4 | `Composer.tsx:89,128,176-180,293-295` | `notice` is cleared only by `startEdit`. A renew error (network blip) sets it with the title "Edit not saved" and the edit continues; the next successful renew does not clear it. After a successful save an old notice stays on screen until a new edit starts. | bug risk now (misleading UI) |
| 5 | `Composer.tsx:132-150` `save` | Dispatches `BeginSave` (ignored when something is pending, `reducePending`) but proceeds to `queue.commit` regardless of the reducer's answer. Guarded in practice by the disabled button and `enterActionOf`, but the function itself is not idempotent. | maintainability |
| 6 | `Composer.tsx:313-324`, `AttachmentsPanel.tsx:83-87` | `onDragLeave` calls `setDragging(false)`; it fires when the pointer moves over a child (chips, textarea), so the highlight can flicker; there is no enter/leave counter. | maintainability (UI) |
| 7 | `ChatScreen.tsx:100-104` | `setTimeout(() => void refresh(), 700)` is never cleared: after leaving the session it still invalidates queries (harmless, but an effect after unmount). | maintainability |
| 8 | `ChatScreen.tsx:107-112` and `174-183` | The "turn ended" handler (`refresh().then(clear)`, `settleQueue()`) is written twice (`watch` and the auto-follow effect). Two sources can call `follower.follow` for the same turn; `follow` restarts the stream (`useFollow.ts:56`), so the work is not duplicated, but the copy is a drift risk. | maintainability |
| 9 | `ChatScreen.tsx:122-134,149-153,203` | `send`, `regenerate`, `cancel`, `branch` are four independent mutations: `branch.isPending` and `cancel.isPending` are not part of `busy`, so Branch and Stop can be double-fired. | bug risk now (low) |
| 10 | `ModelSelector.tsx:58` | `onSettled: setOptimistic(null)` clears for an earlier request while a later one runs (see 2.2 #6) | bug risk now (visual) |
| 11 | `useQueue.ts:110-136,162-170` | `steer` and `remove` do not check the item state; they rely on `actionsOf` disabling the buttons. `commit` and `cancel` call `await refresh()` in `finally`: if `refresh` rejects it replaces the original error, so `leaseLost(error)` (`Composer.tsx:143`) can miss a lease loss. `local` (the per-item state map) is never pruned. | maintainability, one narrow bug risk |
| 12 | `useUploadQueue.ts:30-49` | Two overlapping `upload()` calls run two loops; items are independent, so it works, but the loop continues after unmount (session switch). | maintainability |
| 13 | `features/files/Uploads.ts:20-33` | `start`, `done`, `fail` overwrite whatever status the item has, with no allowed-transition table (`SubAgent` has `nextStates`; uploads do not): `done` before `start`, or `fail` over `done`, is accepted | maintainability |
| 14 | `SessionSettingsBody.tsx:104-118` | Two writes in sequence with no state for "first done, second failed" (see 2.2 #12) | bug risk now (partial save) |
| 15 | `features/sidebar/SessionList.tsx:102-140` | `{dialogs}` is rendered only in the success branch; if `sessions` goes pending or error while a rename dialog is open, the dialog is unmounted with it | maintainability |

The explicit machines are race-safe by construction: `reducePending` refuses `Begin` over a call in flight (`ComposerState.ts:46-52`), `reducePlus` `SubClosed` only closes the showing submenu (`PlusMenuState.ts:36-37`), `followReducer` ignores a `line` or `failed` of another turn (`useFollow.ts:26-28`).

## 5. Good examples to copy

| What | Where | Why it is good |
|---|---|---|
| Derived phase instead of stored phase | `ComposerState.ts:115` `phaseOf(running, hasDraft, pending, edit)` | cannot disagree with the feed; `running` comes from the session, not from a flag the composer owns |
| Two small orthogonal reducers (`pending`, `edit`) composed by a pure function | `ComposerState.ts:39,80` | each reducer refuses illegal events itself (`Begin` over a call in flight, a second edit) |
| `Visibility` matrix and `enterActionOf` derived from controls | `ComposerState.ts:134-190` | one source for button state and Enter; the view has no `if (phase === ...)` |
| `as const` enum plus union plus event union naming | `ComposerState.ts:11-34`, `PlusMenuState.ts:7-25`, `PickerState.ts:8-29` | the naming rule of AGENTS.md; copy this shape |
| `Dismissed` state that remembers the token | `PickerState.ts:15,29` | models "Esc for this token" as a state, not a boolean `wasDismissed` |
| Exhaustive items machine, one switch per event | `QueueMachines.ts:99-250` | 12 switches, 13 `assertNever`; the header says "Nothing here is a boolean flag" |
| Wire vocabulary translated in one place, with a transition table | `subagents/States.ts:30-60` `stateOfTurn` and `nextStates` | the only transition table in the area; the model for uploads and the turn stage |
| Outcomes as a union, caller `switch`es | `useRunCommand.ts:91-138` | `FailureKind` and `OutcomeKind` each end in `assertNever`; `RunEnd` tells the composer exactly three things |
| Tri-state replaced by an enum for loading | `usePicker.tsx:63` `ListStatus` | replace `PlusLists`'s `{loading, failed}` with this |
| Dialog state as "the thing it is about, or null" with a keep-last ref | `SessionDialogs.tsx:21-28` | one value, not `open` plus `session` |
| `Expand` and `Load` enums feeding `bodyOf(...)` | `SubAgentTree.tsx:50-53` | boolean-free tree row |
| Dismissible stores the message, not a flag | `lib/useDismissible.ts:11` | a changed message re-shows by construction |
| Table-driven tests for the machines | `tests/app/ComposerState.test.ts`, `PickerState.test.ts`, `QueueMachines.test.ts`, `RunCommand.test.ts`, `SubAgentStates.test.ts` | each uses `for (const ...)` loops (6, 13, 9, 7, 9 occurrences) |

## 6. Prioritised refactor list

### 6.1 The list

| # | Item | Severity | Effort | Pinned by (table-driven test) |
|---|---|---|---|---|
| 1 | Wrap the command run in `try/finally` that always dispatches `Failed` or `Answered`; resolve the confirm promise on unmount; refuse a second `ask` | **bug risk now** | S | a `useRunCommand` test where `perform` rejects and the phase returns to Idle; table `{pending, event} -> pending` already in `ComposerState.test.ts` |
| 2 | `startEdit`: read draft and chips again after the await (refs), cancel the lease when an edit was taken meanwhile | **bug risk now** | S | a logic test with a delayed `beginEdit`: typed text is in the stash; a second click cancels the second lease |
| 3 | `Banner` and `Popup` reducers in `Composer`: one notice source, a renew error is not "Edit not saved", cleared on save and cancel; one popup open at a time | **bug risk now** | M | table `{state, event} -> state` for `Popup` (Plus, Queue, Meter, Help x Open*, Close) and for `Banner` |
| 4 | `TurnStage` enum with `stageOf`, `isTerminal`, `isRetryable`, `badgeOf` as exhaustive switches; remove `TERMINAL_STATES`, `RETRYABLE_STATES`, `STATE_BADGE: Record<string,...>`, `=== "final_answer"`; reuse in `subagents/States.ts` | maintainability (high value) | M | table: every wire value x `{terminal, retryable, badge}`; a check that the wire union and `TurnStage` have the same members |
| 5 | `ChatMode` (`Loading`, `Failed`, `Archived`, `Idle`, `Running`, `Mutating`) replacing `busy`, `archived`, `session.isError`, `views.length === 0 && transcript.isSuccess`; handle `transcript.isError`; add `cancel` and `branch` to the pending set | maintainability plus one UX gap (blank or failed transcript) | M | table `modeOf(facts)` over fact combinations |
| 6 | Settings save: `Save` state for a partial write, or one server call | bug risk now (partial save) | M | test with the second request failing |
| 7 | `SessionDialog` union in `useSessionMenu` (add `Settings`), `Overlay` in `ChatScreen` (`None`, `Settings`, `Attachments`), make `AttachmentsControl` controlled only | maintainability | S | table of `{state, event} -> state` |
| 8 | `ListStatus` reused in `PlusLists`; one `statusOf(query)` helper | maintainability | S | one table `{isPending, isError, isSuccess} -> ListStatus` |
| 9 | `ModelSelector`: optimistic selection by sequence (or `choose.variables` while pending); `Chip` union | maintainability, one visual bug | S | table of two overlapping picks |
| 10 | `uploadsReducer`: `as const` `UploadStatus` and `IngestState`, an allowed-transition table (like `nextStates`), `assertNever`; `Record<IngestState, ...>` for label and badge | maintainability | M | table `{status, action} -> status`, including illegal ones |
| 11 | `TurnCard` edit machine (`Closed`, `Editing`) and a one-shot edit request instead of the `editAsked` counter | maintainability | S | table |
| 12 | `SessionView` enum, `FollowEventType` enum and `assertNever` in `followReducer`, `SessionList` dialogs kept mounted in loading and error | maintainability | S | existing tables extended |
| 13 | `ChatScreen`: one `onTurnEnded` function instead of two copies; clear the 700 ms timer | maintainability | S | covered by the UI tests |

Order: 1, 2, 3 (bugs), then 4 and 5 (largest design gain), then 6 to 13.

### 6.2 `assertNever`: one home

There are two copies today: `apps/agent-harness-app/src/lib/Never.ts` and `packages/core/src/Never.ts`; the bodies are identical, only the doc comment differs. The app depends on `@agent-harness/client-sdk`, not on `core` (`apps/agent-harness-app/package.json`), so unifying by importing `core` into the browser bundle would add a dependency that is not there today. Recommendation: do not unify the files; keep both and make the copy checked. Add a `dup:assertNever` rule to `tests/guards/DuplicationGuard.test.ts` that the function body is identical and that no third definition exists (exceptions start at 0). If the SDK later needs it, export it from `client-sdk` and delete the app copy. Effort S either way.

### 6.3 Naming convention

Follow AGENTS.md, as the good machines already do:

- Enums: `export const FooKind = { A: "a", B: "b" } as const; export type FooKind = (typeof FooKind)[keyof typeof FooKind];`. PascalCase type and members. A wire value keeps its wire spelling (`awaiting_approval`).
- Events: `FooEventType` as a const object plus a discriminated union `FooEvent` on `type`; reducer `reduceFoo(state, event)`; derived selector `fooOf(facts)`.
- State unions discriminate on `kind`. Booleans stay only for independent facts with no joint meaning (`bySize`, `copied`).
- Wire values (turn stage, ingest state) belong in the SDK type or `feed/`, never typed by hand in a view.

### 6.4 Opt-in guard idea, with measured false-positive rate

Rules were prototyped and run with a brace-matching scanner over `src/**/*.ts(x)` (a throw-away script under `C:\Users\U005345\AppData\Local\Temp\ah\`, `rev-composer-count.mjs`; not committed, to keep this review read-only).

| Rule | Hits in area | Hits in app | True positives | False positives | Verdict |
|---|---|---|---|---|---|
| A. Type, interface or props literal with >= 3 boolean members | 1 | 1 | 0 | 1 (`KeyFacts`: keyboard input facts, five independent modifiers) | 100% FP of 1 hit; cheap, keep as a guard with a per-name entry in `ratchet-exceptions.json` |
| B. Component with >= 4 boolean `useState` | 0 | 0 | 0 | 0 | no hits; keep as a ceiling (the area maximum is 3) |
| B'. Component with >= 3 boolean `useState` | 1 (`Composer`) | 1 | 0 | 1 (three independent popovers and drag, though they hide the popup-exclusivity bug, item 3) | noisy on its own |
| C. Type with exactly 2 boolean members | 3 | 8 | 1 (`PlusLists` `Status`) | 2 of 3 in the area (`PickerRow`: `selectable`, `confirm`; `TurnCardProps`: `isLast`, `busy`); the other 5 in the app were not classified | about 67% FP in the area: too noisy to guard; a review aid only |
| D. A type with both a `loading` and a `failed` or `error` boolean member | 1 | 1 | 1 | 0 | the best signal measured: precise, recall tiny |

Suggested guard: a test in `tests/guards/` that runs rules A, D and B (at >= 4) with an allow-list in `ratchet-exceptions.json` (the list may only shrink, per AGENTS.md). Opt-out marker on the declaration: `// state: independent flags`. Expected false-positive rate from this sample: 0 to 1 hit per rule in this area, but the sample is tiny, so treat it as a smoke alarm, not a gate. A second guard: every `switch` over a closed union ends in `assertNever`; 35 of the 35 closed-enum switches in this area already do, so a ratchet starting at 0 exceptions is safe (the 3 open-string switches would need an `// open wire string` marker).

## 7. Honest limits

- Read in full or in the quoted ranges: `ComposerState.ts` (first 190 lines), `PlusMenuState.ts`, `Composer.tsx` (70-433), `usePicker.tsx` (30-181), `useRunCommand.ts` (20-144), `ClientActions.ts` (60-166), `useQueue.ts` (40-183), `ModelSelector.tsx` (40-200), `TurnCard.tsx` (40-134), `ChatScreen.tsx` (30-304), `useFollow.ts` (20-89), `AttachmentsControl.tsx`, `AttachmentsBody.tsx`, `useUploadQueue.ts`, `SessionMenu.tsx`, `SessionDialogs.tsx` (to line 120), `SessionSettingsBody.tsx` (70-184), `SessionSettingsDialog.tsx`, `OpenStore.ts`, `useSubAgents.ts`, `SubAgentTree.tsx` (40-100), `MessageActions.tsx` (60-194), `SidebarFrame.tsx` (18-60), `SessionList.tsx` (75-140), `lib/useDismissible.ts`, `lib/UseCopied.ts`, `files/Uploads.ts` (first 80 lines), `Adapter.ts` (20-60).
- Read only by grep and the counting script, or only in part: `PickerState.ts` (first 80 lines), `QueueMachines.ts` (signature grep only; trusted from its header and the switch count), `RunCommand.ts`, `States.ts` (first 60 lines), `Versions.ts`, `Models.ts`, `Settings.ts`, `ContextMeter.tsx` (30-75), `PickerEntries.ts`, `QueuePanel.tsx`, `QueueMenu.tsx`, `ComposerMenu.tsx`, `PlusLists.tsx`, `ComposerPicker.tsx`, `TurnMessages.tsx`, `StateBadge.tsx`, `SubAgentChip.tsx`, `SubAgentMenu.tsx`, `AttachmentsPanel.tsx`, `FilePanel.tsx`, `useSessionFiles.ts`, `SessionPicker.tsx`, `SessionSelect.tsx`, `Actions.ts`, `Edit.ts`, `NavBar.tsx`, `Grouping.ts`, `EdgeAlign.ts`, `Tip.tsx`, `lib/useHeight.ts`.
- Not read: `feed/*` beyond the lines quoted (`isTerminalState`, `TurnView.state`), the `components/ui` wrappers, the test bodies (only the count of loops in the five machine tests), and every file outside the area.
- Not run: the app, its UI tests or any BDD. Every race and stuck-state finding (4 #1 to #4, #9, #10) is from reading the code, not from reproducing it. The `Commanding` stuck state in particular should be confirmed with a failing-`perform` test before the fix. React batches discrete events, so some double-submit windows may be narrower than they read.
- The counting script uses regexes and brace matching, not the TypeScript AST: it can miss a boolean written as `Boolean`, or a type behind a generic alias. The all-`useState` total (45) is approximate (off by one or two); the boolean `useState` count (12) matches a hand check of the grep list. The "about 30" string-compare figure is a grep count of `=== "..."` for a fixed set of state words, not an exhaustive scan. Of the 40 `switch (` matches in the area one is a comment, hence 39 real.
- The false-positive rates come from one to three hits per rule; they estimate how noisy a guard would be, not a statistic. The other 5 types with 2 booleans in the whole app (`DemoOptions`, `DemoTurn`, `Command`, `LimitField`, `LiveTurn`) were not classified.
- `bun install` was not run.
