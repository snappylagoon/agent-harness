# Worktrees and workspaces for agent work: investigation and plan

Status: Plan (nothing built). Written 2026-12-16 against `dev` at `2ade9cad`. It compares how Orca and T3 Code manage git worktrees, lists what our app already has, and orders the work to close the gaps. The reference copies are in `references/orca` and `references/t3code` (not committed).

Note: the UI word is now "workspace" (docs/specs/2026-12-16-workspaces-naming-and-detection.md). The plan text below keeps "task folder".

## Words used in this page

- **Task folder**: `<project>/workspaces/<name>/`, one git worktree per git repo of the project (docs/PROJECTS.md, "Task folders and worktrees"). This page says "task folder" for it, because "workspace" has two other meanings in this repo (a project's tab scope, and a session's scratch folder).
- **Worktree**: one `git worktree` of one repo inside a task folder.
- **Binding**: `session_projects.workspace` names the task folder a session works in.

## What we have today (baseline)

The backend is complete for the basic loop. The app does not use it.

| Area | Today | Evidence |
|---|---|---|
| Create, list, remove | `projects.workspaces.create/list/remove`, one worktree per git repo, a link per folder repo | `packages/sessions/src/services/ProjectWorkspaces.ts`, `packages/plugin-projects/src/Worktrees.ts` |
| Guards on remove | `worktree_dirty`, `worktree_unmerged`, `worktree_in_use` (never forced), name and path guards | `ProjectWorkspaces.ts:171-220` |
| Binding | `sessions.create` takes `project` and `workspace`; bash refuses the main checkout (`main_checkout_in_task`) | `ProjectBinding.ts`, `tools/Bash.ts:112` |
| Hooks | `worktree_create` and `worktree_remove`, observe only | `docs/HOOKS.md` |
| Prompt notes | project note and `git` note name the task folder's worktrees | `docs/AGENT_SESSIONS.md` |
| CLI | `agha projects workspaces create|ls|rm` | `apps/agent-harness-cli` |
| App UI | none: no create flow, no list, no status, no cleanup | no non-demo caller of `projects.workspaces.*` |
| Event bus | no worktree event type; changes reach hooks only | `packages/event-bus/src/Types.ts` |

Known defects in the baseline:

1. `create` does not roll back. A failure on the second repo leaves the folder and the first worktree.
2. No lock. Two `create` or `remove` calls for one name can race.
3. A session can bind to a task folder that does not exist (regex check only, `SessionProjectBinding.ts:29`).
4. Setup hooks are always refused through the API, because the host has no approval path outside a turn (`docs/HOST.md:157`).
5. `remove` has no retry for a Windows file lock, and `prune` runs even when the remove failed.
6. The name check does not block Windows device names (`CON`, `NUL`) or trailing spaces.
7. Task folder paths are deeper than a flat worktree base. No path-length check exists.

## What Orca and T3 Code do

| Topic | Orca | T3 Code | Take |
|---|---|---|---|
| Disk layout | `<root>/<repo>/<name>`; per-repo override; path must stay inside the root | `<root>/<repo>/<branch-prefix-23B>-<sha256(commonDir,branch)[:16]>`; only exactly-two-level paths are "managed" | Keep our task folder layout. Add the managed-path check. |
| Name collision | suffix `-2`, `-3` up to 100; exact-name mode fails; retired names not reused | suffix `-2`; keyed lock per repo and branch | Suffix with a cap, plus a keyed lock. |
| Branch name | `<prefix>/<name>`; prefix from git user | temporary `t3/<hex>`, renamed by a model call from the first message; the run waits for the rename | Temporary name first, rename later (phase 3, optional). |
| Base branch | request, then repo setting, then default; start point pinned to a commit id; written to `branch.<b>.base` | `baseRef`, optional fetch first; written to git config; fallback chain if the base is gone | Pin the commit id. Record the base in git config. |
| Git calls | CLI wrapper, `core.longpaths=true` per call, 180 s for add, no timeout for remove | CLI driver, 30 s default, no timeout for add, 5 min for remove, typed `GitCommandError` | Keep our `runGit`. Keep stall detection per AGENTS.md. |
| Setup | `orca.yaml` scripts in a visible terminal; hash of script re-checked at run time; unattended runs only if approved before | project script with `runOnWorktreeCreate`; terminal with exit sentinel | Run in a terminal pane. Hash trust. (Open question 2.) |
| Untracked files | `.worktreeinclude` (literal paths, gitignored only, 2 GiB and 50k caps), shared dirs by link; failure is a warning | none found | Copy both ideas. |
| Remove | preflight, protected paths, at-risk ignored files, branch deleted only if proven merged (compare-and-delete), detached HEAD preserved, archive hook first | client-driven; orphan check re-run after the dialog; delete in a child process; branch kept | Orca's guards, server-side. |
| Missing folder | per-case modules | no-op plus prune; recreate at next turn and rerun setup; block messages meanwhile | No-op plus prune. Block the turn and offer recreate. |
| Outside changes | native watcher on git admin data, poll fallback, echo suppression of own writes | watcher on the git dir, remote poll with back-off, refresh on focus and at turn end, branch-drift reconciler | Watch HEAD, refresh on focus and at turn end. |
| Agent link | worktree id, tab id and pane key in env, echoed by hooks | `thread.worktreePath ?? project.workspaceRoot` is the only cwd rule | Our binding already does this. Keep one rule. |
| Status | `working, blocked, waiting, done`, decay after 30 min, "restored unconfirmed" | per-turn status events | Derive from our session state. Add decay for restored rows. |
| Many agents | smart sort by attention tier, stamped by the host | thread list | Later (phase 8). |
| Child and handoff | lineage row (parent, child, origin, confidence); mail; handoff done when prompt is journaled | thread handoff between environments | Lineage row for orchestrator to builder. |
| Checkpoints and revert | diff comments | hidden refs per turn, temp index, plain `git diff` between refs; refuse file restore on a shared checkout | Hidden refs (phase 7). |
| Commit, push, PR | links to PRs | stacked action with phases, `expectedBranch` on every step, closed failure reasons | Spec only. Needs the forge plan. |
| Persistence | per-domain versioned JSON documents in SQLite | event log and projections in SQLite | Not needed: disk plus `git worktree list` stays the state. |

Do not copy:

- Orca's pool of pre-made checkouts (locks, TTL, stale cleanup). Add it only if create speed hurts.
- Orca's field explosion on one record, its many id systems, its path-derived ids, and its hooks for 30 agents.
- T3's many threads on one worktree. Our rule is one task folder per binding, many sessions allowed but one writer (see phase 3).
- T3's delete flow in the web client. Delete stays in the host.
- T3's prefix-matched error text. Use a code and a data field.
- Dead keys. Orca parses `worktree.include` and never uses it.

## Goals and non-goals

Goals: a person can create, see, bind, clean up and review task folders from the app. An agent starts in a task folder that is ready and safe. No work is lost on removal. The app shows git state without polling storms.

Non-goals now: forge connectors and PR sync (PROJECTS_AND_FORGES_PLAN), remote or SSH hosts, a checkout pool, mobile.

## Design

### Task folder lifecycle (one reducer)

State lives in a pure reducer in `packages/sessions/src/services/` (the same place as the service). Phases are an `as const` enum, `TaskFolderPhase`.

| From | Event | To | Notes |
|---|---|---|---|
| none | `CreateRequested` | Creating | keyed lock taken on `<project>/<name>` |
| Creating | `RepoReady` (per repo) | Creating | progress only |
| Creating | `AllReady` | Ready | `worktree_create` hook fires, `TaskFolderCreated` event |
| Creating | `RepoFailed` | RollingBack | remove what this call made |
| RollingBack | `RolledBack` | none | error returned with the failed repo |
| Ready | `RemoveRequested` | Removing | guards run first |
| Removing | `Removed` | none | `TaskFolderRemoved` event |
| Removing | `RemoveFailed` | Ready | error code and data kept |
| Ready | `FolderVanished` | Missing | seen by list or watcher |
| Missing | `Recreate` | Creating | same name and branch |
| Missing | `Forget` | none | prune |

Invalid transitions return a typed error. Stale events (a `RepoReady` for a folder that is no longer Creating) are dropped. The phase is derived from disk plus the in-flight map. It is not stored in a table.

### Events

New `EventType` entries: `TaskFolderCreated`, `TaskFolderRemoved`, `TaskFolderChanged` (branch, dirty, ahead or behind changed). The service publishes them after the filesystem and git operation succeeds. There is no database transaction here, so the "publish only after commit" rule maps to "publish only after the operation settles". The page `docs/HOST.md` must say so. The app uses the existing UI invalidation path.

### The one cwd rule

`binding.workspace ? <root>/workspaces/<name> : <root>`. This is what `ProjectBindings` does now. A turn must not start when the bound folder is missing. The app shows "Folder missing: recreate or unbind".

### Safety rules (from both references)

- Managed paths only. A client path is accepted only when it resolves to a direct child of `<root>/workspaces/`.
- Start point pinned to a commit id (`<ref>^{commit}`). Base recorded in `branch.<b>.base`.
- `expectedBranch` on every git write the app triggers. A moved checkout aborts with "Nothing was changed."
- Git failures use a closed list of reasons (`TaskFolderErrorReason`): detached head, head moved, dirty, unmerged, in use, locked, name taken, path too long, hook refused, base missing.
- Branch delete after remove only when proven merged, compare-and-delete on the commit id. Never force. A detached HEAD is kept as a branch `preserved/<name>`.
- Remove refuses: the repo path itself, a drive root, a parent of the repo, the home folder, a path that contains another worktree.

### Setup, copy and link

- `.worktreeinclude` at the repo root: literal repo-relative paths, gitignored only, 256 KB and 1000 entries, 2 GiB and 50k files total. A failure is a warning in the create result.
- `shared_directories` in the project config: junction on Windows, symlink elsewhere.
- Setup command: stored per repo. It runs in a terminal pane of the task folder. Its text hash is stored when a person approves it. A change of text asks again. An unattended create (orchestrator, CLI) runs it only if the hash was approved before. Otherwise it reports `hook: "refused"` as today.

### Status stream

One host method `workspaces.status` (per task folder: per repo branch, dirty count, ahead and behind, head id). One subscription feeds the app. Triggers: a watcher on each repo's git dir (watch the directory, not `HEAD`, because git renames `HEAD.lock`), window focus (250 ms debounce), turn end, and after each of our own writes. Our own writes suppress the watcher for a short window, then send one refresh. Remote ahead and behind refresh at most every 60 s, with back-off to 5 min when idle, and stop when the window is hidden.

### Checkpoints (phase 7)

One hidden ref per turn: `refs/agha/checkpoints/<session>/<n>`, made with a temporary index in the git common dir, so the person's index and branch stay untouched. The Changes pane can then show a turn diff as plain `git diff` between two refs, and a branch diff against the recorded base. File restore is refused for a binding that has no task folder (shared checkout). Conversation-only rewind stays allowed.

## Steps

Each step is a vertical slice: code, tests, docs page and index lines. Scoped tests only, then `tsc`. Steps in one phase can run in parallel unless a dependency is named.

**Phase 0: harden the baseline (backend only)**

- wt0a. Rollback on failed `create`; remove-of-missing is a no-op plus prune; `prune` only after a successful remove. Table tests for each repo-failure position.
- wt0b. Keyed lock per `<project>/<name>` and per repo for git config writes; a test with two parallel creates.
- wt0c. Name rules: Windows device names, trailing space and dot, a path-length check with a typed `path_too_long`; retry `remove` three times on a lock error with back-off.
- wt0d. `sessions.create` with `workspace` refuses a missing folder (`worktree_not_found`).

**Phase 1: lifecycle reducer and events** (needs phase 0)

- wt1a. `TaskFolderPhase` reducer, exhaustive tests, stale-event cases.
- wt1b. `TaskFolderCreated/Removed/Changed` events, bus path, UI invalidation map entry, docs.

**Phase 2: create path**

- wt2a. Pin the start commit; record `branch.<b>.base`; base fallback chain.
- wt2b. `.worktreeinclude` and `shared_directories`, with caps and warnings in the result.
- wt2c. Setup through a terminal pane with the approved-hash rule (needs Open question 2).

**Phase 3: binding and turns** (needs phase 1)

- wt3a. Missing-folder turn block with a clear state; recreate and unbind commands.
- wt3b. One-writer rule: a second session bound to the same task folder is read-only for writes, or refused (Open question 3).

**Phase 4: safe remove**

- wt4a. Protected paths, at-risk ignored files (8 s deadline), detached HEAD preserve.
- wt4b. Branch delete only when proven merged; `TaskFolderErrorReason` list in `core/src/ErrorCodes.ts` and the wire list.
  Built: wt4b (compare-and-delete branch, `TaskFolderErrorReason`, remove answers the branch outcome per repo).

**Phase 5: status stream** (needs phase 1)

- wt5a. `workspaces.status` and the subscription, with watcher, focus, turn-end and own-write suppression. Test with a fake clock.
  Built: wt5a (status method, watcher, focus, turn end, own-write suppression, demo host, app focus refresh).

**Phase 6: app UI** (needs phases 1 and 5)

- wt6a. A "Workspaces" tab in the right sidebar: list with branch, dirty, ahead and behind, session count. Rows use `--chrome-height`.
- wt6b. Create dialog (name, repos, base, include, setup) and remove dialog (shows dirty, unmerged, at-risk files, branch fate).
- wt6c. Composer chip: bind a new session to a task folder, show the bound folder, show "missing".
- wt6d. The file explorer roots follow the bound task folder's worktrees (builds on `fix/explorer-target-folder`).
- wt6e. Layout checks in the real app (chrome geometry cannot be proved by DOM tests).

**Phase 7: checkpoints and changes** (needs phase 5)

- wt7a. Hidden-ref checkpoint per turn; turn diff by refs.
- wt7b. Branch diff against base in the Changes pane; restore refused without a task folder.

**Phase 8: agents at scale** (needs phase 6)

- wt8a. Lineage row: parent and child task folder or session, origin (`orchestrator`, `cli`, `manual`), created by.
- wt8b. The orchestrator tool creates a task folder for each builder it starts, and records the lineage.
  Built: wt8b (optional `task_folder` argument on the delegate tools of a project chat; the folder is made by the create path, lineage origin `orchestrator`, a typed failure and nothing started on error).
- wt8c. Attention tier on the session list: needs input, recently done, working, stale, idle; stamped by the host; "restored unconfirmed" decay at 30 min.
  Built (host part): `AttentionStamps` (in memory, from the bus events, seeded from storage as restored), `sessions.attention` with its REST route and `agha sessions attention`.

**Phase 9: commit, push, PR (spec only)**

- A stacked action with phases (branch, commit, push, pr), `expectedBranch` on each step, hook output streamed, closed failure reasons. It waits for the forge plan. Do not build now.

## Risks

- Windows long paths. `core.longpaths` covers git only. The path check in wt0c is the guard. A test above 260 characters is required.
- Locks. An editor or dev server in a worktree blocks remove. The retry in wt0c helps. A "files in use" message is a later improvement.
- Junction detection with Bun (`lstat().isSymbolicLink()` on NTFS junctions) is unverified. Test it in wt2b.
- Watchers flood on large trees. Watch the git dir only, never the worktree files.
- The evidence gate: adding worktree guidance to a system prompt, tool description or note text needs a benchmark report. Prefer UI and tool results over new prompt text.
- Ratchet guards: new wire strings need homes in `core/src/ErrorCodes.ts` and the kinds table. No stray literals.

## Open questions (for the person to decide)

1. **Where do task folders live?** Keep `<project>/workspaces/<name>/<repo>` (deep paths, one folder per task) or move to a flat managed root like Orca and T3 Code (shorter paths)? Recommendation: keep it, and enforce the path check.
2. **Setup scripts: how are they approved?** Recommendation: a per-repo command, approved once in the create dialog by hash, run in a terminal pane, re-asked on change.
3. **One writer or many sessions per task folder?** Recommendation: many sessions may read; the first bound session is the writer; others get a clear refusal on write.
4. **Branch names.** Keep the person's name as given, or use a temporary name renamed from the first message (T3 Code)? Recommendation: ask in the dialog; default to the task name.
5. **Branch delete on remove.** Recommendation: delete only when proven merged, otherwise keep and tell the person.
6. **Phase 8 scope.** Should the orchestrator create task folders by default for builders, or only on request? Decided: only on request (the `task_folder` argument).

## Verification

Each step ships its scoped tests. After each phase: `tsc --noEmit` in the app and root, the golden tier that covers it (`bun run golden --tier=fast`, `--tier=app` for phase 6), `bun run test:guards`, `bun run docs:check`. Phase 6 also needs a run in the real app with screenshots at narrow and wide widths.
