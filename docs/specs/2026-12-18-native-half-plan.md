# Native half of a plugin: one shared lifecycle

Status: Plan, 2026-12-18. Slices n0 to n2 are built on `feature/native-half` (`features/native/Halves.ts`, `computer.status` with an optional session); n3 to n5 are not built.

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
| n3 | Browser and dictation register in the registry | their own binds move; their tests stay green |
| n4 | A plugin manifest field `native: { kind }` and a generic availability row in Settings > Extensions | the row shows "waiting for the native controller" |
| n5 | One multiplexed event stream per window (plugins subscribe locally), so the 64-stream budget stops mattering | a window with 20 chats holds a fixed number of streams |

## 5. Not decided

- Whether `plugins.status` (all plugins, one call) should replace per-plugin status methods (n4).
- Whether the browser bridge keeps its server-side binding or moves to the app registry (n3).
