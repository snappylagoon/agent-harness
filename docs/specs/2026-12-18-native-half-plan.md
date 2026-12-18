# Native half of a plugin: one shared lifecycle

Status: Built on `feature/native-half`, 2026-12-18 (n0 to n5; n3 and n4 changed from the first draft, see the notes under the table). Not run in the live app yet.

## 1. Why

A plugin may have a native half: code in the desktop shell (Tauri) that the host cannot reach by itself. Computer use is the first plugin to need it with a controller; the browser has its own bridge. Computer use shipped with a bug of this class: the app bound its controller only when the first action arrived, the host reports `no_controller` and offers no `computer_*` tool until one is bound, so no action could ever start. Each native-backed plugin repeats the same steps (bind, report availability, show status, stop control), and a new plugin can forget one.

## 2. Today (read in the code)

| Fact | Where |
|---|---|
| The host reads `no_controller` from `scope.controller === null` | `packages/host/src/Host.ts` `computerStatus`, `computer/Port.ts` `computerStatusReason` |
| The app binds the controller in `ensureBound`, called only from `run` (an action) | `apps/agent-harness-app/src/features/computer/Automation.ts` |
| `computer.status` needs a `session_id`; Settings > Computer reads the chats on screen, and its own window has none ("Open a chat to see...") | `ComputerTab.tsx`, `features/computer/Sessions.ts` |
| One bus owner calls `reconcile()` at open and at reconnect | `features/events/useBusInvalidation.ts` |
| The browser binds through its own bridge in `Serve.ts` | `apps/agent-harness-api/src/Serve.ts` |

## 3. Design

States of one native half in one window (a union, one reducer, no flags):

| State | Meaning | Event -> next |
|---|---|---|
| `unbound` | nothing bound | `start` -> `binding` |
| `binding` | the bind call runs | `bound` -> `bound`; `failed(reason)` -> `failed` |
| `bound` | the host has the controller | `lost` (bus reconnect or host restart) -> `unbound`; `stop` -> `unbound` |
| `failed(reason)` | the last bind failed | `start` (next open or reconnect) -> `binding` |

Rules:
1. A half binds at start and at each bus reconnect, in the window that owns the chats (a dock is on screen). A window with no chats never binds, so two windows do not compete.
2. A bind that fails is retried at the next open or reconnect. It never throws into the bus owner.
3. The host answers `computer.status` with no session: the host-wide `available` and `reason`, no grant, no target. A page that has no chat reads that.
4. A guard test: every registered half binds with no action pending.

## 4. Slices

| Id | Slice | Done when |
|---|---|---|
| n0 | The computer feed binds at start and reconnect (`bindWhen`) | built: a test binds with no action; a window with no chats does not |
| n1 | `computer.status` takes an optional `session_id`; Settings > Computer reads the host-wide status when no chat is on screen | a test for the host with no session, and for the page view |
| n2 | A registry `features/native/Halves.ts`: one list of halves, one pure state reducer, one `startHalves(client, {bindWhen})` called by the bus owner; the computer feed registers there | a table test of the transitions; a guard that each registered half binds at start |
| n3 | Browser and dictation: decide whether they join the registry | built as a decision, see below: they do not join; the browser binds in the sidecar and dictation has no host controller |
| n4 | A generic availability row for a plugin with a native half in Settings > Extensions | built: `plugins.list` rows carry `native: { kind, available, reason? }`, derived from the declared `browser_automation` or `computer_automation` capability (`methods/NativeHalf.ts`); the row says what it waits for |
| n5 | One event stream per window | built: `features/events/EventHub.ts`; the bus owner holds the only `events.subscribe`, notifications and self-edit approvals listen on the hub |

Notes on what changed from the first draft:

- **n3.** The browser's controller is bound inside the sidecar by `createBrowserControllerBridge` (`apps/agent-harness-api/src/Serve.ts`): the Tauri shell talks to the sidecar directly, so the app has no bind to move and the browser never had the computer-use bug. Dictation has no host controller; the app probes the native capture. Putting either in the app registry would add a second owner of a bind that already has one. The registry is for halves the app binds; a new one registers there. The browser and dictation stay as they are.
- **n4.** A manifest field was not added. The capability a plugin declares already says it needs a native half, and a plugin never sets host facts, so the host derives `native` from the capability and the relay state. A second declaration could disagree with the first.
- **n5.** Per-chat streams stay (`sessions.watch` and `presence.watch` per chat pane). The dock holds at most 16 chat panes, so a window holds at most about 16 x 2 + 4 = 36 streams, under the limit of 64. Only the features' own `events.subscribe` streams were merged (from three per window to one).

## 5. Decided

- `plugins.list` carries the native availability; a separate `plugins.status` method is not needed.
- The browser bridge keeps its server-side binding (n3).
