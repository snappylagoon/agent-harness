# Turn-boundary freeze: plan

Status: Plan, approved 2026-12-18. Steps fz1 to fz5 are built on `feature/freeze-fix`. Evidence: five read-only investigations (reports in the session scratch folder `freeze/`: `host.md`, `pointer.md`, `events.md`, `mainthread.md`, `render.md`). Nothing was measured in a real window; the host finding comes from the real `host.log`, `sidecar.log` and a copy of `agent.db`.

## 1. Problem

At the start and at the end of a turn the chat panel does not react: nothing can be clicked or scrolled for seconds. The sidebar still works.

## 2. Causes, ranked

| # | Cause | Where | Sure |
|---|---|---|---|
| 1 | **Host deadlock at turn start.** The turn holds the one libSQL connection inside its transaction. `probeFolders` (`packages/sessions/src/services/TurnExecute.ts:55-57`, called at `:296`) calls `workspaceProbe` which is `Host.sessionGitFolders` (`Host.ts:2023`, `:3950`). That calls `withEnv` again and waits for the lease the turn already holds, until the 15 s lease timeout (`Unit.ts:44`). A `catch` hides the error. Seen in the logs: 7 of 7 turn starts since 13:22 UTC show a 15.0 s `lease_held`. Side effect: no `snapshot.workspace`, so the `folder_added` and `branch_changed` separators never show. Introduced by commit `a690b4f1`. | host | about 98% (inferred from logs and code, no stack trace) |
| 2 | **The main area goes `inert`.** `layout/MainArea.tsx:38` sets `inert={pending}` on the wrapper of the transcript, composer and tab strip. A turn boundary invalidates the open session; the navigation controller then runs a refresh after 1.5 s (`features/navigation/Controller.ts:347-351`); the refresh always emits `Requested` (`:173`), so `pending` is true until two or three host calls end. The `background` flag guards only the error path. | app | about 85% (code only) |
| 3 | Git on the event loop and in the lease: `projectsGit` is never set (`Host.ts:577`), so project and workspace methods use `Bun.spawnSync`; `workspace.folders.list` is 56% of all loop lag of 1 s or more. The turn-end snapshot runs git for 1 to 21 s on a shared 3-slot queue. | host | about 90% that it freezes; low that it matters at the turn edges |
| 4 | Refetch storm: unthrottled `sessions.all` invalidations (`ChatScreen.tsx` `refresh()`, `useSessionWatch`, `useTurnChanges`, bus flush): about 50 to 110 requests per boundary. | app | storm 95%; main driver 50% |
| 5 | `busy` goes to every `TurnCard` (`ChatScreen.tsx:456`, memo at `TurnCard.tsx:158`): all cards render twice per send. `ClampedContent` lists `children` in its effect dependencies (`clamped-content.tsx:64-71`). | app | mechanism sure; size about 0.1 to 1 s |
| 6 | `aria-live="polite"` on the whole viewport (`TranscriptScroller.tsx:62`); feather variables written each frame while streaming (`useFadeScroll`). | app | low |

## 3. Design rules

- **One lease per unit of work.** A function that runs inside a unit (a transaction) never calls `withEnv` again. Data the turn already holds is passed in. A nested `withEnv` while a lease is held is a programming error: it throws at once with the holder's label, never waits 15 s.
- **No git, no network, no child process inside an open transaction.** Probe first (outside), then write.
- **A background refresh never blocks input.** Navigation state: `Resolving` is for a change of target only. A refresh of the displayed target runs as `Refreshing` (a separate phase) and does not set `pending`. See the transition table.
- Events are facts; invalidation is by exact key, not by the `sessions` prefix.

### Navigation phases (fz2)

| From | Event | To | `pending` (inert) |
|---|---|---|---|
| Idle | Requested(target differs) | Resolving | yes |
| Idle | Requested(refresh of the displayed target) | Refreshing | no |
| Resolving | Resolved | Idle | no |
| Refreshing | Resolved | Idle | no |
| Refreshing | Requested(target differs) | Resolving | yes |
| Resolving or Refreshing | Failed | Idle (Refreshing keeps the view; Resolving shows the error) | no |
| any | Requested (newer request id) | stale event of the older request is ignored | by the new phase |

## 4. Steps

| Step | What | Depends |
|---|---|---|
| fz1 | **Host: remove the deadlock.** Pass the folders the turn already has (or probe before the transaction opens). Make a nested `withEnv` from inside a held lease fail fast with a typed error that names the holder and the waiter, and give the turn unit its own label (today holder and waiter are both `host.withEnv`). Stop swallowing the error silently: log it once with the session id. Regression test that fails on today's code: one connection, a fake that behaves like the real single-connection lease (not Postgres, not a fake probe). Test that `snapshot.workspace` is written and that the `folder_added` separator appears. | none |
| fz2 | **App: a refresh does not block input.** Add the `Refreshing` phase (table above) to the navigation reducer in `features/navigation`; `MainArea` derives `inert` from `Resolving` only. Table tests for the transitions, including stale events and failure. Update `docs/APP.md` ("inert while a new target resolves"). Add a golden-style test in `tests/app/WorkspaceNavigation.test.ts`. | none |
| fz3 | **Host: git off the event loop and out of the lease.** Set `projectsGit` to the async runner at host start; move the git work of `projects.workspaces.list` and `workspace.folders.list` out of the lease; a bounded, separate lane for the turn-end snapshot git queue. Tests with a slow fake git that must not block the loop or the lease. | fz1 |
| fz4 | **App: fewer redraws and requests.** `busy` only on the last card (or read from a store in the action entries); drop `children` from the `ClampedContent` effect dependencies; replace the prefix invalidation of `sessions.all` at turn boundaries by exact keys and drop the per-change `refresh()` in `ChatScreen`/`useTurnChanges`; `useBranchChanges` must not dispatch inside its query function. Test: a turn boundary issues at most a fixed number of requests (counted with a fake client). | fz2 |
| fz5 | **Evidence and measuring.** `lease_held`/`lease_wait` host log lines carry the unit label; a dev-only `window.__freezeProbe` that records long tasks, `inert` on/off timestamps and request counts around a send and a turn end; a short page `docs/FREEZE.md` on how to read `host.log` and run the probe. | fz1, fz2 |

Rules for all steps: vertical slices; table-driven tests; scoped tests while developing; verify with `bun run golden`; no change to a system prompt or a tool description (evidence gate); docs updated with the code; no live paid calls; never touch the user's running app or `%APPDATA%/com.agentharness.desktop`.

## 5. Real-window checks (for the user)

- Install a `MutationObserver` on the `inert` attribute of the main area (snippet in the pointer report) and send a message: no `INERT ON` after fz2.
- `host.log`: no 15 s `lease_held` at a turn start after fz1.
- Short and long session compare: the freeze must not grow with the number of turns after fz4.

## 6. Not in this plan

A virtual list for the transcript; removing `aria-live`; the feather variable change (cause 6) unless the probe shows it; Postgres lease behaviour (the nested wait cannot happen there, but the rule applies).
