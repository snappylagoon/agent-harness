# Workspaces: one name, and show every git worktree

Status: Built (steps ws1 to ws4, on `feature/workspaces-p1`, 2026-12-16). The app, demo, docs and messages say "workspace"; code names are unchanged. `projects.workspaces.list` also returns `external` (git worktrees outside `workspaces/`) and `warnings` (one line for each repo that failed to list). The Workspaces tab shows the external worktrees as read-only rows under "Other worktrees", with the empty state text. Where it departs from the plan: the result also has `warnings`, and the rows also show `locked` and `prunable` badges. docs/PROJECTS.md, "Workspaces and external worktrees", describes the result.

## Why

The Workspaces tab says "No task folders yet" even when a project has git worktrees.
Two problems cause this:

1. The user-facing word is "task folder". People expect "workspace", meaning a git worktree.
2. The list shows only the folders that the service made. It ignores worktrees that other tools made
   (`git worktree add`, Orca, a script).

The layout does not change. A workspace is still `<project>/workspaces/<name>/`, with one git worktree
per git repo at `<name>/<repo>/`. For a project with one repo, a workspace holds one worktree.

## Decisions

- **Word.** The UI, the docs and the messages say "workspace". The code keeps its names
  (`TaskFolderPhase`, `task_folder_*` error codes, `projects.workspaces.*` methods). No wire change for the rename.
- **External worktrees.** `projects.workspaces.list` also returns `external`: git worktrees of the project's repos
  that are not inside the project's `workspaces/` folder and are not the main checkout.
  Each entry has `repo`, `path`, `branch` (or null when detached), `head`, `detached`, `locked`, `prunable`.
- **External rows are read-only.** They show repo, branch, path and an "external" badge. No Remove button.
  Adopting or removing them is not in this plan.
- **Empty state** explains the word: a workspace is a git worktree with its own branch, where an agent works
  without touching the main checkout.

## Steps

| Id | Step | Depends on |
|---|---|---|
| ws1 | Rename the user-facing word and write the empty state (app strings, dialogs, chip, tests) | none |
| ws2 | Backend: list every git worktree of the project's repos; `external` in the `list` result; demo parity; protocol docs | none |
| ws3 | UI: external rows, badge, geometry on the chrome tokens, tests | ws1, ws2 |
| ws4 | Docs: rename in `docs/`, this plan's status, CHANGELOG, the earlier plan's note | ws3 |

## Acceptance

- Open the right sidebar for a project that has an external worktree: the tab shows it as an "external" row.
- A project with none shows the new empty state text.
- No user-facing string says "task folder". Code identifiers and error codes keep their names.
- `bun run golden` steps G00-docs, G00-typecheck, G00-guards and G00-app pass for the changed files.
