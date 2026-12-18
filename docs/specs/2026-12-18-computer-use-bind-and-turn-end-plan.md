# Computer use never binds, and the turn-end chip: plan

Status: Plan, approved 2026-12-18. Steps cu1 to cu3 are built on `feature/cu-bind-chip`. Evidence: three read-only investigations (reports in the session scratch folder `cu-noowner/`: `host.md`, `app.md`, `chip.md`). Nothing was seen in a real window. The chip finding is certain (read from the real trace and `agent.db`); the bind finding is ranked by likelihood because no log records binds.

## 1. Problems

1. `computer_apps` always fails with `computer_unavailable: no_owner`. The model then says the user must grant a window.
2. After a normal turn the composer shows the red stop button and the chip "unknown state", although the answer is on screen and the stored turn is `final_answer`.

## 2. Causes

### 2.1 Computer use (cu2, cu3)

`no_owner` is one word for three facts, checked in `packages/host/src/computer/Port.ts:99-109` (`begin`): no turn id, no active turn (or a different turn id), or no controller bound. The owner is the native controller reference held in memory by `HostComputerAutomationRelay` (`Relay.ts:20-25`). The app registers it over `computer.controller.bind` (`Host.ts:1700`, app side `features/computer/Automation.ts:59-69`). The host cannot bind it itself.

| # | Cause | Where | Sure |
|---|---|---|---|
| A | The app binds only at the first stream open, at a bus reconnect and at a gap, and only if `dockOnScreen()` is true at that moment (`Halves.ts:41`, `useDockKeys.ts:35`, `useBusInvalidation.ts:117,192`). The dock mounts later (`PaneHost.tsx:371`). Nothing calls `start()` again. | app | about 60-70% |
| B | A bind that fails ends in `Failed`, is never retried and is never logged. | app | about 40% |
| C | `unbindComputerController` (`Host.ts:1705`) clears any binding; a late unbind from an old consumer removes the new one (`stop()` does not await and does not check its own instance id). | host, app | about 25% |
| D | `Tools.ts:67` caches `unavailable` for the whole turn: a bind that arrives one second later does not help. | host | certain (code) |
| E | After a bind, `computer_apps` still cannot succeed: `ComputerAutomation.ts:111` refuses `apps` on the real journal; `Host.ts:1918` does not pass `resolveWindow`, `describeWindow` and `elevated`, so `attach` cannot mint its implicit grant. | host | high (code) |

Timing in the `agent.db` copy: `begin` passed at 15:22, 16:44 and 16:51 (and still failed through E); `no_owner` at 16:56 and 16:59 after the native-half merge. `computer_automation_records` has 0 rows. Check first in the real window: the webview build time (the webview builds apart from the sidecar).

### 2.2 The chip (cu1)

- The engine `turn.ended` event carries its own outcome words: `completed`, `exhausted`, `failed`, `canceled`, `suspended`. The app knows ten turn states; `stageOf` (`feed/TurnStage.ts:66`) turns `completed` into `Unknown` (`Reducer.ts:387`). The host maps outcome to turn state only in `packages/sessions/src/records/Turn.ts:34-46`, not on the feed line.
- The host sends `feed.end` with `seq: last` (`SessionFeed.ts:215`), so it repeats the seq of the last event (in the trace: `turn.persisted` and `feed.end` are both 97). `Reducer.ts:255` drops any line at or below `lastSeq`: the correct end never applies. `tests/app/Feed.test.ts:31` uses seq 5 after seq 4 and hides it.
- `ChatScreen.tsx:385` computes `running = !isTerminal(open.state)`; `Unknown` is not terminal, so Stop shows. It ignores the live flag. The live view clears only after the hand-off (`useFollow.ts:110`, `ChatScreen.tsx:176-186`).
- The refused `computer_apps` call is not the cause: any turn that ends `completed` shows the chip.

## 3. Design rules

- **A refusal says why.** `no_owner` is split into `no_turn` and `no_controller` (codes in the shared error table; the wire strings stay in one home, AGENTS.md). The model-facing text names which one.
- **A late bind counts.** The host does not cache `unavailable` for a turn. `begin` waits a short, bounded time (default 5 s) for a bind when the reason is `no_controller`, then refuses.
- **One owner, one instance id.** `unbind` takes the instance id and ignores another instance's request.
- **The app binds when it can, not once.** Bind state is a small machine in the app (table below).
- **Unknown words are never live.** A turn whose feed has ended is not live whatever its state word; a turn state word the app does not know is mapped by a typed table, never `Unknown` silently.
- **The last feed line is applied.** `feed.end` is applied before the seq guard; the host also stops repeating the seq (fix both sides).

### App bind machine (cu3)

| From | Event | To |
|---|---|---|
| Idle | DockShown | Binding |
| Binding | Bound | Bound |
| Binding | Failed | Backoff (log once, retry after 1 s, 2 s, 4 s, 8 s, then every 30 s while the dock stays) |
| Backoff | Timer | Binding |
| Backoff, Binding | DockHidden | Idle (abort) |
| Bound | BusReopened, HostRestarted | Binding (host memory is lost) |
| Bound | DockHidden or app stop | Unbinding (own instance id only) → Idle |
| any | stale Bound or Failed of an older attempt | ignored |

## 4. Steps

| Step | What | Depends |
|---|---|---|
| cu1 | **Turn end.** Host: the feed's `turn.ended` line carries a turn state (apply the mapping of `records/Turn.ts`); `feed.end` gets its own seq. App: a typed `ENGINE_OUTCOME` table (typed by `AiTurnOutcome`, a new outcome is a compile error), `Reducer` applies `feed.end` before the seq guard, `ChatScreen` computes `running` from the view's live flag, `onEnded` fires when `feed.end` is read. Tests: the trace from the investigation (seq 96 `completed`, seq 97 `final_answer`, `feed.end` seq 97) must give `final_answer` and not live; a table over every outcome word; stop button hidden after an ended turn. | none |
| cu2 | **Host.** Split `no_owner`; no per-turn cache of `unavailable`; bounded wait for a bind; `unbind` checks the instance id; `apps` allowed through the real journal; wire `resolveWindow`, `describeWindow`, `elevated` in `Host.ts` (if the native side must provide them, add the typed seam and say so in the docs); host log lines for bind, unbind and every refusal with the reason. Tests (each fails on today's code): late bind in the same turn, cached refusal, `apps` through the journal, stale unbind, the two refusal codes. | none |
| cu3 | **App.** The bind machine above in `features/computer` (`Halves.ts`); `start()` is also called when the dock mounts; a failed bind is logged and retried; `stop()` awaits and unbinds only its own instance. Tests: new `tests/app/NativeHalvesDock.test.ts` (start with no dock, mount the dock, expect one bind; today it stays 0), the transition table including stale events. | none |

Rules for all steps: vertical slices; table-driven tests; scoped tests while developing; `bun run golden` to verify at the end only; no change to a system prompt or a tool description (evidence gate; the refusal text is a tool result, check `tests/guards/evidence-gate.json` before changing a fixed note); docs updated with the code (`docs/COMPUTER_USE.md` or the page that exists, `docs/APP.md`); no live paid calls; never touch the user's running app or `%APPDATA%/com.agentharness.desktop`.

## 5. Real-window checks (for the user)

- Webview and sidecar are both rebuilt from this branch.
- Open a new session, ask for Notepad: the refusal, if any, names `no_turn` or `no_controller`; with the dock open, `computer_apps` lists windows and `computer_attach` asks for approval.
- `host.log` has a bind line after the dock opens, and no bind is lost after a sidecar restart.
- After a normal turn the stop button is gone and no chip says "unknown state".

## 6. Not in this plan

Native window listing itself (the Tauri side), drive mode, the plugin default switch, a settings page for computer use.
