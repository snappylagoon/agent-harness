---
name: agha-worktrees
description: Creates, inspects, syncs, and cleans up git worktrees (project task folders) using worktree_read and worktree_write.
when_to_use: Creating an isolated git worktree for a task, checking existing worktrees or external checkouts, syncing a clean worktree branch to the latest base, or cleaning up merged worktrees.
loading: on_demand
allowed-tools: worktree_read worktree_write bash
---
Use `worktree_read` and `worktree_write` to manage project task folders (git worktrees) safely. They reuse the host's per-repo locks, lineage, Windows file-lock retries, and dirty/unmerged safety checks.

## Two worktree layouts — do not mix them

- **Project task folders** (`workspaces/<slug>/<repo>`): used by project chats and `builder` / `explorer` / `reviewer` delegates. Managed by `worktree_read` / `worktree_write` and `task_folder`. A session bound to a task folder is blocked from running commands in the linked main checkout (`main_checkout_in_task`).
- **Core self-edit worktrees** (`agent-harness-worktrees/<slug>`, branch `self/<slug>`): used only by `core-builder` with `agha-edit-core` and `candidate_*` tools (no project `task_folder`).

## Workflow

1. **Inspect before creating**: call `worktree_read` with `op: "list"` (or `op: "log"` for the per-session worktree log with session titles and live `merged_clean` / `unmerged` / `dirty` / `in_use` / `removed` status, and `op: "discover"` to see external worktrees). Reuse a clean existing worktree when appropriate instead of creating duplicates, and watch for `unmerged` worktrees that still need to be merged.
2. **Create from the right base**: call `worktree_write` with `op: "create"`, `name: "<slug>"`, and optional `base: "<branch-or-commit>"`. When `base` is omitted, the host branches from the repo's live checked-out branch (e.g. `dev`), falling back to `defaultBranch` only when detached. Pass `shared_directories: ["node_modules"]` or run `bun install --frozen-lockfile` in the new worktree if dependencies are missing.
3. **Sync a behind worktree**: if a clean worktree branch is behind its base, call `worktree_write` with `op: "sync"`, `name: "<slug>"`, and optional `base`. `sync` uses fast-forward only and refuses dirty or diverged worktrees.
4. **Restore a missing folder**: if a worktree directory was deleted on disk, call `worktree_write` with `op: "recreate"` and `name: "<slug>"`.
5. **Clean up after merge**: once changes are merged or abandoned, call `worktree_write` with `op: "prune"` (optional `session_id` and `dry_run: true`) to remove all clean, merged, inactive worktrees in one call while preserving unmerged, dirty, and active ones, or `op: "remove"` with `name: "<slug>"` (pass `force: true` only when intentionally dropping dirty or unmerged work).
