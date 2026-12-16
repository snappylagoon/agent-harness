# Task folder UI: proof in a real browser

Status: built and run (2026-12-16). Step wt6e of `docs/specs/2026-12-16-worktree-workspace-plan.md`. The script exits 0 on the last run.

## What was run

The app ran on the demo backend, seeded by `?demo&seed=task-folders` (`apps/agent-harness-app/src/demo/TaskFolderSeed.ts`). The browser was headless Microsoft Edge, driven by playwright-core.

```
AGENT_HARNESS_DEV_PORT=14893 bun run --cwd apps/agent-harness-app dev      (background, with a log)
bun scripts/TaskFolderGeometry.ts --url http://localhost:14893 --shots <folder>
bun test tests/scripts/TaskFolderGeometry.test.ts tests/app/BusRefresh.test.ts
```

The seed makes one project (two git repos) with five task folders and four sessions. Folders: a long-named ready folder, `dirty-wip`, `busy-review`, `missing-old` (phase missing) and `lost`. Sessions: one in the project root, one bound to the long-named folder, a second bound to the same folder (it reads only), and one bound to `lost`, which is then removed (the chip says missing).

The chat column width is set on the container the labels answer to (the `@container/chat` element), not on the window. The widths are 280, 360, 480, 720 and 1000 px. The window was 1400 x 900.

## Numbers (last run, tokens: `--chrome-height` 40, `--chrome-control-height` 32)

| Part | Measured | Token | Result |
|---|---|---|---|
| Workspaces tab toolbar row | 40 | chrome | ok |
| New task folder button | 32 | control | ok |
| Every list row (ready, dirty, busy, missing, new) | 40 | chrome | ok, no overflow |
| Remove button of every row | 32 | control | ok |
| Remove dialog buttons (Cancel, Remove) | 32 | control | ok |
| Explorer toolbar row (bound session) | 40 | chrome | ok |
| Explorer Folder, Filter, Collapse, Refresh, More buttons | 32 | control | ok |

Composer chip, per state and width. Row height was 46 in every case. The row overflow was 0 and the chip was inside the row in every case. The chip was 24 px tall. The text was one line (20 px) at 720 and 1000, and hidden (icon only) at 280, 360 and 480.

| State | 280 | 360 | 480 | 720 | 1000 |
|---|---|---|---|---|---|
| draft | ok | ok | ok | ok | ok |
| project_root | ok | ok | ok | ok | ok |
| folder (long name) | ok | ok | ok | ok | ok |
| read_only | ok | ok | ok | ok | ok |
| missing | ok | ok | ok | ok | ok |

Other checks that held: the create dialog refuses the name `CON` with the typed device name message; `proof-new` is created and its row appears in the list; the remove dialog on `dirty-wip` shows the at-risk text; the explorer root menu of the bound session lists the two worktrees, each with its branch (`web-repo (feature-a-...)`, `api-repo (...)`), and no project root; the explorer of the session bound to the removed folder says "The task folder lost is missing."

Screenshots (png, named by case and width): `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/status-p1/shots`. I looked at the 720 folder, the 280 missing, the Workspaces tab and the explorer pictures.

## Defects found and fixed

1. **The app never refreshed from the bus.** `useBusInvalidation` subscribed with 34 topic names. `events.read` takes at most 32 patterns and refused the call, so no invalidation ran at all. A new task folder did not appear in the Workspaces tab or the chip until a reload. Fix: the subscription is one `<family>.**` pattern per topic family (`TYPES`, now exported), and a test keeps it within 32 (`tests/app/BusRefresh.test.ts`). The cause was the three task folder events added to the list. This file belongs to another step; the edit is minimal.
2. **A long task folder name broke the composer footer.** At 720 px the chip pushed the footer 205 px out of its row. Fix: the label truncates, and the chip has a cap that grows with the column (`TASK_FOLDER_CHIP_SIZE` in `TaskFolderChipState.ts`). The tooltip and the aria-label keep the full name.
3. **The icon-only chip made the footer overflow by 8 px at 280 px.** Fix: the icon-only chip is 24 px wide, and 20 px under 20rem.

Commit: the one on branch `step/wt6e-wt6e-all` that holds this report.

## Demo changes (so the states can be shown)

- `demo/Projects.ts`: a folder named `missing-*` is listed with phase `missing`; create, remove and recreate publish `task_folder.created` and `task_folder.removed` on the demo bus, as the host does. `demo/Context.ts` and `demo/Backend.ts` pass `publish` to the part.
- `demo/TaskFolderSeed.ts` and a hook in `connection/Connect.ts`, used only with `?demo&seed=task-folders`.

## Not proven, and notes

- The state `read_only` is proven by two sessions bound to one folder in the demo. The host rule (earliest open session writes) is the demo's copy of it.
- At 280 px the missing and read-only chips show the icon only. The state is in the tooltip and the aria-label, not in the visible text.
- The explorer tree rows are content rows (28 px), not chrome rows; they are not held to `--chrome-height`.
- No step went stale. The longest run was about 30 seconds.
- Not run here, by the light mode rule: the guards, the docs check, the typecheck, the golden steps and the full suites.
