Status: Built and verified locally on 2026-12-13. Shell rail integration: verified on dev by reading code and tests on 2026-12-14 (no Agents pane, splitter or persisted pane size remains; `SidebarFrame` keeps one scrolling `SessionList` with `NestedChildren`; New session, Chats and Projects live in `layout/ShellNavigation.tsx` and `tests/app/SidebarUi.tsx` locates them there; `docs/APP.md` describes the nested disclosure and no bottom Agents pane). Native desktop check pending.

# Projects sub-agent disclosure verification

Base: `b477a2f6272b5f85fea3bc56eeef2734f982e838` (`shared-shadcn-tokens`).
Branch: `projects-subagent-tree`.
Workspace: `C:\Users\PC\orca\workspaces\agent-harness\projects-subagent-tree`.

## Ownership and scope

The built-in route table (`src/routes.tsx`) has no Projects route. Projects navigation
is the sidebar segment, owned by `SidebarFrame.tsx`, with `SessionList.tsx` shared
between Chats and Projects. Settings > Projects (`ProjectsTab.tsx`) manages projects
and repositories and contains no bottom Agents panel. `ChatWorkspace.tsx` owns
orchestrator chat tabs, not a second bottom Agents panel.

The only bottom pane was `SidebarFrame`'s `AgentsList`. Its split handle, persisted
size helper, state-filter functions and exclusive tests were removed. The shared
delegate hooks and row helpers remain: the transcript and chat tab picker consume
them. The composer menu and session settings consume the separate lazy
`SubAgentTree`, which remains unchanged.

`NestedChildren` now supplies the branch/count/chevron disclosure in both segments.
It starts expanded for the visible root, preserving existing access. Local state
survives ordinary query refreshes and parent rerenders; it intentionally resets
when the root unmounts. All descendants remain in the existing single delegate
list; this change adds no per-session requests or global store.

The disclosure is outside the root link and menu, with a native button,
`aria-expanded`, stable `aria-controls`, parent title and accurate delegate count.
Collapsed lists unmount buttons/connectors and retain a rollup state badge.
Loading, initial failure and refresh failure have text without fabricated counts;
successful empty lists have no disclosure. Known children survive a refresh error.
CSS pseudo-elements use `sidebar-border` for fine curved branches and terminate
the vertical spine at the last child. Existing root links, drag, menus, approval
markings, model/time metadata and child opening behavior remain in their owners.

## Automated evidence

All commands used task logs under `%TEMP%\projects-subagent-*.log` and bounded
execution; no step went stale. Dependencies were installed with `bun install
--frozen-lockfile`; no dependency manifest or lockfile changed.

| Check | Result |
|---|---|
| `bun run --cwd apps/agent-harness-app typecheck` | Pass, including scripts and app tests |
| `bun run app:build` | Pass; existing large-chunk warning |
| `bun run test:guards` | Pass, 43 tests, 18 files |
| `bun run docs:check` | Pass |
| Focused sidebar, hierarchy, scope, selector and dock UI tests | 51 pass, 0 fail |
| Existing sub-agent chip, tree and session settings UI tests | 8 pass, 0 fail |
| Sidebar row/grouping, sub-agent state and tab unit tests | 98 pass, 0 fail, 4 files |
| `git diff --check` | Pass |

Focused UI selection:

```text
bun test tests/app/Ui.test.tsx --test-name-pattern '^(sidebar|nested sub-agents|hierarchy disclosure|Chats \| Projects|the scope follows|chat header session selector|chat tabs on the dock)'
bun test tests/app/Ui.test.tsx --test-name-pattern '^(the sub-agent chip|the tree|the session settings)'
bun test tests/app/SidebarAgents.test.ts tests/app/SidebarLogic.test.ts tests/app/SubAgentStates.test.ts tests/app/Tabs.test.ts
```

New focused coverage includes collapse/expand, ARIA target/state, no parent
navigation from disclosure, child navigation in both segments, refresh/rerender
stability, empty/loading/initial-error/empty-refresh-error cases, removed desktop
and mobile panes, and axe on the expanded hierarchy. Existing parent navigation
and child current marking tests remain.

An initial broader selection had two failures in untouched tests. Both reproduced
against a temporary archive of the exact base with the same installed dependencies:
`ScreensUi.tsx`'s settings tab expectation omits the existing Webhooks tab;
`ChatUi.tsx`'s header fixture attempts an operation while its turn is in flight
(`turn_in_flight`). These are baseline failures, not fixed here. A cold narrower
run also once timed out finding Message in an existing sub-agent fixture; its
dedicated rerun passed all eight tests. React's existing act warnings remain.

## Browser evidence and cleanup

Orca's embedded browser rendered the actual App over `createDemoBackend` with
protocol validation, a project, an orchestrator and `delegate a swarm` (five
delegates including a grandchild, with unseen, blocked, working and failed states).
The temporary fixture ran on isolated port **15341**. No production service or
port 1420 was touched.

In light and dark, visual inspection showed the existing theme and row layout,
compact disclosure and muted curved branches. Computed branch radii were 10px;
colors resolved from `sidebar-border` to `oklch(0.922 0 0)` in light and
`oklch(1 0 0 / 0.1)` in dark. The final row's spine computed to `display: none`.
Enter collapsed the list once, leaving the root route unchanged and zero child
buttons; Space restored all five. Clicking the blocked child opened its actual
session (`session-20`) in the dock.

Machine-local screenshots remain under `%TEMP%\orca-browser-screenshots\`:
`d5f8ef60-538f-4a2d-9494-725b86ebdda4-screenshot.png` (light expanded),
`33d3b86d-4f99-4f78-ae25-a5c1e0104c40-screenshot.png` (light collapsed),
`10f1d685-e45c-4e5a-8298-a1f7c3c17c7a-screenshot.png` (dark expanded).

The task browser tab, fixture server/process tree, preview files and baseline
archive were removed. No full suite or native Tauri run was performed.

## Integration notes

The coordinator must reconcile `SidebarFrame.tsx`, `SidebarUi.tsx`,
`SidebarPanesUi.tsx` and `docs/APP.md` with `shell-navigation-rail`.
Keep the rail's navigation relocation and this branch's single scrolling list;
do not restore the Agents pane or splitter. Tests locating Chats/Projects or
New chat inside the sidebar must use the rail's navigation location after merge.
The project-scoped hierarchy test should retain its Projects scope despite the
rail's selector changes. `NestedChildrenUi.tsx` is independent of shell ownership.
No branch was merged or pushed by this worker.
