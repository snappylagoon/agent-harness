# Turn step status and turn-finished settlement: plan

Status: Built 2026-12-25 (slices s1 to s5; how it works: [APP.md](../APP.md#working-and-worked-for)). Implemented the explicit `LiveTurnPhase` state machine (`Creating session` → `Preparing request` → `Starting agent` / `Starting {agent}` → `Working for Ns · <activity>` → `Final answer` → `Finishing` → settled `Worked for Ns` / `Plain`), unified optimistic turn cards for both new-session and existing-session sends, realistic demo lifecycle feed events, post-commit `turn_finished`/`turn_failed` hook dispatch, `endFeed()` immediately after DB commit ahead of checkpoint/trace post-work, synchronous terminal feed flushes in `useFollow`, and zero-lag `sessions.attention` cache updates on turn lifecycle bus events.

## 1. Problems and evidence

### 1.1 Pre-loop and in-loop phases collapse into `"Sending..."` or `"Working"`

1. **First message on a new session (`PendingChat.tsx:25`):** `NewSessionScreen.tsx` navigates immediately to the optimistic session route and renders `PendingChat`, which shows static `"Sending..."` even though `SendSteps.ts` (`runSend`) and `PendingSession.ts` (`PendingState.step`) already track `SendStep.Create`, `SendStep.Attach`, and `SendStep.Start`.
2. **Subsequent message on an existing session (`ChatScreen.tsx:244`):** `send` is a `useMutation` over `runSend`. While `files.attach` and `turns.start` (which expands `/prompts`, `$skills`, and awaits `UserPromptSubmit` gate hooks in `SessionQueue.ts:138-181`) are in flight, no optimistic turn card is shown in the transcript at all.
3. **Turn boot and agent graph loop (`Reducer.ts`, `TurnStatus.ts`, `WorkDrawer.tsx`):**
   - `packages/protocol/src/ws/Feed.ts` already defines and streams `turn.claimed`, `turn.prepared`, `context.building`, `context.built`, `model.requested`, `model.delta`, `model.generated`, `graph.entered`, `graph.routed`, `operation.started`, `hook.started`, `turn.ended`, `turn.persisted`, and `feed.end`.
   - `apps/agent-harness-app/src/feed/Kinds.ts` and `Reducer.ts` ignore `turn.claimed`, `turn.prepared`, `context.building`, `context.built`, `graph.entered`, `graph.routed`, `hook.*`, and all `operation.*` except `summaries.session`.
   - In `TurnExecute.ts:197`, `beforeTheLoop` (which emits `turn.claimed`) runs *after* `loadRunSettings`, `hydrateTurns` (DB read of prior messages), `fittedTurns`, and `turnWorkflow` instead of at the start of `executeClaimed`, leaving a blind gap at turn claim.
   - `WorkDrawer.tsx:99-101` computes `hasOutput = view.parts.length > 0 || view.streaming !== "" || view.reasoning !== ""` and passes `activity: null` until the first output arrives, so the closed header shows bare `"Working"` / `"Working for 2s"` throughout agent creation, MCP/toolset resolution, memory recall, `catalogue.select`, and time-to-first-token.

### 1.2 `"Turn finished"` notification fires while the UI still shows `"Working"`

Four concrete mechanisms in the current code cause this mismatch:

| # | Mechanism | Exact location | Effect |
|---|---|---|---|
| 1 | **In-turn `HookBridge` fires `HookEvent.Notification (turn_finished)` on `AiAgentEventKind.TurnEnded` before persistence** | `packages/agent/src/Turn.ts:518` → `packages/agent/src/hooks/Notifications.ts:42` → `packages/host/src/SessionHookActions.ts:95` → `Agent.ts:951` (`turnHooks.settle()`) | Hook scripts and observers for `turn_finished` run *before* `journal.flush()`, `closeOnceMore()` (DB commit), `finishTrace()`, and `endFeed()`. |
| 2 | **Synchronous work sits between `uow.commit()` (`EventType.TurnEnded`) and `endFeed()` (`feed.end`)** | `packages/sessions/src/services/TurnClose.ts:112-115` and `TurnExecute.ts:418-427` | `uow.commit()` in `TurnClose.close()` wakes `StoredBus` immediately (`URGENT_BUS_EVENTS` includes `EventType.TurnEnded`), so `NotificationService` (`packages/notifications/src/Rules.ts:64`) publishes `notification.created` and `Notifications.ts:129` plays `turn-finished.mp3` / shows OS toast **before** `afterTurnClosedCheckpoint` (hydrating uncovered turns/messages + rough token counting in `SessionCheckpoints.ts:189`), `workflow.finish(done)`, and `finishTrace` (closing trace writer + DB commit) finish and `TurnExecute.ts:427` calls `endFeed()`. |
| 3 | **`turn.ended` on the feed sets `live.ended = true` prematurely, while `useFollow` / `ChatScreen` waits for `feed.end` + `refreshThread()`** | `apps/agent-harness-app/src/feed/Reducer.ts:461`, `useFollow.ts:119-125`, `ChatScreen.tsx:218` | `turn.ended` is emitted by the engine *before* `TurnClose` persists the turn; if `turn.ended` flips `live: false` early, the UI briefly thinks the turn settled before `turn.persisted`/`feed.end`, or conversely if `useFollow` holds non-`feed.end` lines in `browserFrames` (rAF / hidden timer) and `endFeed` is delayed by #2, the drawer lags behind the sound. |
| 4 | **Sidebar `"Working"` spinner lags 200–1,000 ms+ behind `notification.created` (and pauses when unfocused)** | `apps/agent-harness-app/src/features/events/useBusInvalidation.ts:29`, `VisibleInvalidate.ts:16`, `AttentionTiers.ts:9` | `Notifications.ts` handles `notification.created` with **0 ms** debounce even when unfocused, whereas `useBusInvalidation` debounces `EventType.TurnEnded` by 200 ms (`busyDebounceMs: 1_000` ms) and `VisibleInvalidate` defers refetches (`refetchType: "none"`) while `document.visibilityState === "hidden"`. Clicking an OS toast or hearing the chime shows the sidebar spinner still `"Working"`. |

*(Note on post-turn background jobs: `SessionTitleJob` already runs alongside the turn and `SessionFactsJob` (`memory.extract`, `summaries.turn` with default `timing: "after_turn"`) already runs detached after `endFeed`. Only `afterTurnClosedCheckpoint`'s decision read, `finishTrace`, and `endEdges` remain in the turn runner fiber around turn close.)*

---

## 2. Design: Turn Live Phase State Machine

### 2.1 States and display rules

Mutually exclusive live phases are represented by one `as const` enum `LiveTurnPhase` (`apps/agent-harness-app/src/feed/TurnStatus.ts`), derived deterministically from client send state (`SendKind` / `PendingState`) before a turn feed exists, and advanced monotonically by feed events in `Reducer.ts` once `turns.follow` is active.

| `LiveTurnPhase` | When active | Closed drawer header (`WorkingTitle`) | Expanded drawer spinner (`WorkingSpinner`) |
|---|---|---|---|
| `CreatingSession` | First-turn send while `sessions.create` (+ initial settings) is in flight (`SendStep.Create`) | `Creating session` | `Creating session…` |
| `PreparingRequest` | Staging/attaching files, resolving folder links, or `turns.start` RPC in flight (`SendStep.Attach` \| `SendStep.Start`,prompt/skill expansion, `UserPromptSubmit` gate) | `Preparing request` | `Preparing request…` |
| `Queued` | Server accepted request into queue behind an in-flight turn (`TurnStage.Pending`) | *(no drawer above messages, existing `WorkPhase.Queued`)* | — |
| `StartingAgent` | Turn claimed (`turn.claimed`), loading history/settings, building agent/MCP toolset, workspace git probe, or waiting for external CLI harness boot (before `turn.prepared` / `context.building` / `model.requested`) | `Starting agent` *(or `Starting {harnessName}` when an external harness is set)* | `Starting agent…` *(or `Waiting for {harnessName}…`)* |
| `Working` | Agent loop active: `turn.prepared`, `before_the_model` operations (`catalogue.select`, `memory.recall`), `context.building`, `model.requested`, `model.delta` (reasoning), tool calls (`tool.calls_requested` / `tool.started` / `tool.result`), mid-turn compaction | `Working` / `Working for {duration}` + ` · {activity}` (`Thinking`, `Selecting tools`, `Recalling memory`, `Compacting context`, `Running <tool>`, etc.) | `Working…` |
| `FinalAnswer` | Assistant text is streaming (`model.delta` with `kind: "text"` and no open/running tool calls in the current step) or `graph.routed` took the `"final answer"` edge | `Final answer` *(with ` · {duration}` or `Working for {duration} · Final answer` — see §2.3)* -> **Primary label:** `Final answer` (or `Final answer · {duration}`) while final text streams outside/inside | `Final answer…` |
| `Finishing` | Engine emitted `turn.ended` (or entered post-answer `exit_guard` / `afterwards` node) while host persists turn (`turn.persisted`) until `feed.end` settles the turn | `Finishing` | `Finishing…` |

**Overrides (highest priority in `describeActiveTurnLabel`, unchanged):**
1. `cancelling === true` → `Stopping` / `Stopping…`
2. `retrying !== null` → `{reason}` (e.g. `Retrying the model call`)
3. `state === TurnStage.AwaitingApproval | AwaitingInput` → Drawer pauses shimmer/activity (`Working for {duration}`), approval/question card sits outside the drawer (`Placement.Outside`).

**Once settled (`!view.live`, i.e., `feed.end` received or loaded from `sessions.transcript`):**
- `steps > 0` → `WorkPhase.Worked`: collapsed `WorkDrawer` reading **`Worked for {duration}`** (`Interrupted after {duration}` on `Canceled`, `Failed after {duration}` on `Failed` / `TimedOut` / `Exhausted`; bare `Worked` / `Interrupted` / `Failed` when timestamps are absent).
- `steps === 0` → `WorkPhase.Plain`: no drawer row, plain assistant answer (unchanged).

### 2.2 Transition table (`LiveTurnPhase`)

| Current Phase | Event / Trigger | Next Phase | Invariant / Notes |
|---|---|---|---|
| *(none — new session submit)* | `PendingEventKind.Submit` (`SendStep.Create`) | `CreatingSession` | Optimistic `TurnCard` shown immediately in chat layout (replaces `PendingChat` `"Sending..."`). |
| `CreatingSession` | `SendEventType.Created` (`SendStep.Attach` / `SendStep.Start`) | `PreparingRequest` | Session row exists on host; uploading attachments or calling `turns.start`. |
| *(none — existing session submit)* | `SendEventType.Begin` (`SendStep.Attach` / `SendStep.Start`) | `PreparingRequest` | Optimistic turn card appended in `ChatScreen` with `turnId = sending:<requestKey>`. |
| `PreparingRequest` | `turns.start` returns `queued: true` (`turn === null` or `turn.state === "pending"` while another turn runs) | `Queued` | Handed off to queue bar (`useQueue`); optimistic card removed if `turn === null`. |
| `PreparingRequest` | `turns.start` returns active/pending head turn → `follower.follow(turnId)` begins | `StartingAgent` | Same React slot key preserved (`slotOf`) so the card does not remount or flash. |
| `StartingAgent` | `turn.claimed` | `StartingAgent` | Stamps `startedAt` if not yet stamped. |
| `StartingAgent` | `turn.prepared` \| `turn.started` \| `operation.started` \| `context.building` \| `model.requested` | `Working` | Agent & harness are initialized; loop has started. |
| `Working` | `operation.started` (`catalogue.select` \| `memory.recall` \| `summaries.session`) | `Working` | Sets `loopActivity` (`"Selecting tools"`, `"Recalling memory"`, `"Compacting context"`), cleared on `operation.completed`/`failed`/`skipped` or `model.requested`. |
| `Working` | `context.building` / `model.requested` / `model.delta (reasoning)` | `Working` | Sub-activity is `"Thinking"` (unless a tool is `running`). |
| `Working` | `model.delta (text)` (non-empty) | `FinalAnswer` | Model is streaming text response. |
| `FinalAnswer` | `tool.calls_requested` \| `tool.started` | `Working` | The streamed text turned out to be an interim preamble before a tool call; transitions back to `Working`! |
| `Working` \| `FinalAnswer` | `graph.entered` (`exit_guard` \| `afterwards`) or `turn.ended` | `Finishing` | Answer generation is complete; running stop gate hooks, `in_turn` side calls, or persisting to DB. |
| `Finishing` | `graph.entered` (`generate`) (e.g., `ExitGuard` hook injected a continuation!) | `Working` | Stop hook blocked exit and kept the turn going; cleanly re-enters `Working`! |
| Any live phase | `feed.end` (or stored terminal `TurnStage` from `sessions.transcript`) | *(Settled: `live = false`)* | `WorkPhase` becomes `Worked` (`Worked for {duration}`) or `Plain`. |
| `CreatingSession` \| `PreparingRequest` | RPC failure (`SendKind.Failed` / `Uncertain`) | *(Failed send)* | Existing session: restores composer draft & drops optimistic send card + `notifyError` (today's behavior). New session: shows inline Retry / Discard banner under the user bubble. |

### 2.3 Duration clock behavior across live phases

- During `CreatingSession`, `PreparingRequest`, and `StartingAgent` (typically `< 1s`, before `startedAt` or while `0s`), the header shows the phase name cleanly (`Creating session`, `Preparing request`, `Starting agent`) without `"Working for 0s"`.
- During `Working`, the header keeps the established clock + activity format: `Working for 12s · Thinking` / `Working for 12s · Running bash` (and bare `Working · Thinking` when `startedAt === null`), preserving scroll-anchoring box geometry (`STICKY_TRIGGER`) and existing step readability.
- During `FinalAnswer` and `Finishing`, the header shows `Final answer` (or `Final answer · 12s` when `elapsed > 0`) and `Finishing` (or `Finishing · 12s`), then settles to `Worked for 12s` on `feed.end`.

---

## 3. Fixing the `"Turn finished"` vs `"Working"` Race

### 3.1 Align notification emission with actual turn persistence & feed close

1. **Move `endFeed` immediately after `closeOnceMore` commits, and move `afterTurnClosedCheckpoint` off the pre-`endFeed` path (`TurnClose.ts` & `TurnExecute.ts`):**
   - In `TurnClose.ts:114`, remove `await afterTurnClosedCheckpoint(env, sessionId, turn.request)` from inside `close()`. Instead, trigger the detached checkpoint check *after* `endFeed(env, turnId, closed.state)` in `TurnExecute.ts` (or inside `env.startCheckpoint` itself using a read unit so `TurnClose` does zero extra reads/token-counting).
   - Call `endFeed(env, turnId, closed.state)` **right after** `closeOnceMore` commits (before `workflow?.finish(done)`, `finishTrace`, `startFactsAfterTurn`, and `endEdges`), so the `turns.follow` WebSocket/stream receives `feed.end` at the exact same instant `StoredBus` wakes `NotificationService` for `EventType.TurnEnded`.
   - `finishTrace` and `endEdges` only finalize trace span metadata and turn-edge rows; if `endEdges` can run in its own short unit or after `endFeed`, the live chat follower is already closed and settled.

2. **Align `HookEvent.Notification (turn_finished / turn_failed)` with persisted turn completion (`packages/agent` & `packages/sessions`):**
   - Today `NotificationProjection` (`packages/agent/src/hooks/Notifications.ts:42`) emits `HookEvent.Notification` (`turn_finished` / `turn_failed`) synchronously on `AiAgentEventKind.TurnEnded` *inside* `Turn.end()`, before `SessionJournal.flush()` and `TurnClose.close()` commit the turn.
   - Fix: In session-managed runs (`SessionHookEvents` / `TurnExecute`), defer `turn_finished` / `turn_failed` hook dispatch until `TurnClose` / `TurnAbandon` has committed the terminal turn state (matching `HookEvent.SessionQuestion` / `HookEvent.SessionApproval` in `SessionJournal.ts:222`, which already emit *after* `this.uow.commit()`!). Standalone `AiAgent` runs without a session journal keep standalone hook behavior.

3. **Keep `live = true` (in `LiveTurnPhase.Finishing`) on `turn.ended` until `feed.end` (or `turn.persisted` + `feed.end`), and flush `turn.persisted` / `turn.ended` promptly in `useFollow.ts`:**
   - In `Reducer.ts:461`, `FeedKind.turnEnded` transitions `phase` to `LiveTurnPhase.Finishing` (instead of setting `ended: true` while `TurnClose` is still committing), and `FeedKind.feedEnd` sets `ended: true` with the final `TurnStage`. (For standalone feeds or tests that emit `turn.ended` followed immediately by `feed.end`, both arrive together; if a replay stream ends at `feed.end`, `ended` becomes `true`.)
   - In `ChatScreen.tsx:218`, when `feed.end` arrives, `follower.live` already has `ended: true` (`view.live === false`, settled as `Worked for Ns`) *immediately*—even while `refreshThread()` is fetching the stored transcript in the background before calling `follower.clear()`. There is zero extra `"Working"` frame while waiting for `sessions.transcript`.

4. **Eliminate sidebar `"Working"` lag on `EventType.TurnEnded` / `TurnFailed` / `TurnCancelled` (`useBusInvalidation.ts` & `AttentionTiers.ts`):**
   - When `startBusInvalidation` receives `EventType.TurnEnded`, `EventType.TurnFailed`, `EventType.TurnCancelled`, or `EventType.TurnWaiting`:
     - Optimistically update cached `keys.sessions.attention(*)` entries in `QueryClient` (flipping `tier` from `AttentionTier.Working` to `RecentlyDone` / `Idle` / `NeedsInput`) **synchronously on the bus event**, before the 200–1,000 ms invalidation debounce or hidden-window deferral (`VisibleInvalidate.ts`).
     - Still enqueue the normal query invalidation to reconcile full server state.
   - Result: the sidebar row spinner stops at the exact same moment `NotificationService` plays `turn-finished.mp3` or shows an OS notification, even if the window was unfocused.

---

## 4. Implementation Slices (Vertical Slices)

Each step is independently testable and preserves existing package boundaries, wire compatibility, and the evidence gate (zero changes to system prompts, agent instructions, or tool descriptions).

| Slice | Scope | Files touched | Observable behavior & tests |
|---|---|---|---|
| **s1** | **Backend turn boot & close ordering + hook notification timing** | `packages/sessions/src/services/TurnExecute.ts`, `TurnClose.ts`, `SessionCheckpoints.ts`, `packages/sessions/src/TurnEvents.ts`, `packages/agent/src/hooks/Notifications.ts` (or `packages/sessions/src/Hooks.ts`) | 1. Emit `beforeTheLoop` (`turn.claimed`) at the start of `executeClaimed` before history hydration / workflow prep.<br>2. Move `endFeed()` immediately after `closeOnceMore()` commits; run `afterTurnClosedCheckpoint` after `endFeed()` so token counting never delays `feed.end`.<br>3. Emit session `turn_finished` / `turn_failed` hooks after DB commit rather than before `TurnClose`.<br>**Tests:** `tests/sessions/` ordering test proving `turn.claimed` precedes history/prepare, `uow.commit` + `feed.end` precede checkpoint/facts work, and `turn_finished` hook sees the committed terminal turn. |
| **s2** | **`LiveTurnPhase` state machine & feed reducer** | `apps/agent-harness-app/src/feed/Kinds.ts`, `Reducer.ts`, `TurnView.ts`, `TurnStatus.ts`, `TurnWork.ts` | 1. Add `turnClaimed`, `turnPrepared`, `contextBuilding`, `contextBuilt`, `graphEntered`, `graphRouted` to `FeedKind`.<br>2. Add `LiveTurnPhase` (`CreatingSession`, `PreparingRequest`, `StartingAgent`, `Working`, `FinalAnswer`, `Finishing`) + `loopActivity` (`Selecting tools`, `Recalling memory`, `Compacting context`) to `LiveTurn` and `TurnView`.<br>3. Pure reducer & label formatting in `TurnStatus.ts` / `TurnWork.ts`.<br>**Tests:** Table-driven transition tests in `tests/app/TurnStatus.test.ts` and `tests/app/FeedReducer.test.ts` covering every row of §2.2 (including `FinalAnswer → Working` when tool calls follow text, `Finishing → Working` when `ExitGuard` continues, cancellation, retry, and `feed.end` settlement to `Worked for Ns`). |
| **s3** | **WorkDrawer rendering + unified optimistic send (1st turn & Nth turn)** | `apps/agent-harness-app/src/features/chat/WorkDrawer.tsx`, `FirstTurn.ts`, `PendingSession.ts`, `apps/agent-harness-app/src/screens/chat/PendingChat.tsx`, `ChatScreen.tsx`, `apps/agent-harness-app/src/demo/Backend.ts` | 1. `WorkingTitle` and `WorkingSpinner` render `LiveTurnPhase` copy (`Creating session`, `Preparing request`, `Starting agent`, `Working for Ns · <activity>`, `Final answer`, `Finishing`), settling to `Worked for Ns`.<br>2. `PendingChat` / `FirstTurn` maps `PendingState.step` (`Create` → `CreatingSession`, `Attach`/`Start` → `PreparingRequest`) and `Settling` → `StartingAgent` using the same trace drawer line instead of `"Sending..."`, keeping Retry/Discard on failure.<br>3. `ChatScreen.tsx` renders an optimistic turn card with `LiveTurnPhase.PreparingRequest` while `send` (`files.attach` / `turns.start`) is in flight and hands off seamlessly to `useFollow` via stable slot key.<br>4. Demo backend (`src/demo/Backend.ts`) emits `turn.claimed` → `turn.prepared` → `model.requested` → deltas → `turn.ended` → `turn.persisted` → `feed.end` so `?demo` and UI tests exercise the real phases.<br>**Tests:** Update & extend `tests/app/WorkDrawerUi.test.tsx` and `tests/app/FirstSendUi.test.tsx`; add existing-session optimistic send phase progression test. |
| **s4** | **Instant sidebar & chat settlement on turn end** | `apps/agent-harness-app/src/features/events/useBusInvalidation.ts`, `apps/agent-harness-app/src/features/sidebar/AttentionTiers.ts` (or optimistic cache helper), `apps/agent-harness-app/src/features/chat/useFollow.ts` | 1. In `useFollow.ts`, flush terminal feed events (`turn.persisted`, `turn.ended`, `feed.end`) immediately without waiting for an animation frame or hidden-window 16 ms timer.<br>2. On `EventType.TurnEnded` / `TurnFailed` / `TurnCancelled` / `TurnWaiting` in the event bus stream, synchronously update cached `sessions.attention` query entries so sidebar `"Working"` spinners stop immediately (0 ms, even when window is unfocused) before the debounced refetch.<br>**Tests:** Focused unit/DOM test verifying that when `EventType.TurnEnded` + `notification.created` arrive (focused and hidden), the sidebar working spinner and chat `WorkingDrawer` settle in the same tick as the notification. |
| **s5** | **Documentation & golden verification** | `docs/APP.md`, `docs/specs/2026-12-24-turn-step-status-and-settlement-plan.md`, `docs/specs/README.md` | 1. Update `docs/APP.md` ("Working and Worked for") with the `LiveTurnPhase` table and optimistic send behavior.<br>2. Update spec status line.<br>3. Run `bun run typecheck`, `bun run test:guards`, `bun run docs:check`, and `bun run golden --tier=fast` + `--tier=app` (with visible progress logs per `AGENTS.md`). |

---

## 5. Invariants and Guardrails

- **No loose boolean flags:** `LiveTurnPhase` is a single discriminated enum value on `LiveTurn` / `TurnView`; UI labels, shimmer, and spinner text are derived purely from `(view.state, view.live, view.phase, view.cancelling, view.retrying, activity)`.
- **Scroll anchoring & chrome geometry untouched:** `WorkingDrawer` keeps the exact same `TraceCollapsibleTrigger` height and `STICKY_TRIGGER` (`-my-1.5 py-1.5`) across all phases so phase text transitions never shift scroll position.
- **No duplicate turn cards on handoff:** Both 1st-turn (`firstSlotKey(externalRef)`) and Nth-turn (`sendSlotKey(requestKey)`) map the optimistic pre-RPC card and the confirmed `turn.id` card to the same React key and `MessageScrollerItem` `messageId`, preventing unmount/remount flicker.
- **Evidence gate untouched:** No prompt, skill, note, or tool description is changed.
- **Wire backwards-compatible:** No required fields added or removed on `FeedLine`; older traces without `turn.claimed` / `context.building` fall back gracefully to `Working` on `turn.started` / `message.appended`, and stored turns in `sessions.transcript` continue to render `Worked for {duration}` / `Plain`.
