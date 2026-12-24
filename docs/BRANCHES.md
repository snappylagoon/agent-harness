# Branches

The git branches of the folders a session reaches. A person can see them, switch one repo folder to another local branch, and read in the transcript that a branch changed. Code: `packages/host/src/methods/Branches.ts` (list and switch), `packages/host/src/WorkspaceProbe.ts` (the probe), `packages/sessions/src/Separators.ts` (the separators).

## Which folders

The git folders of a session. `Host.sessionGitFolders` is the one place that says which:

| The session is | Folders |
|---|---|
| in the project root | the project root folder when it is a git repo itself (first), then the git repos linked to the project |
| in a task folder | the worktrees of that task folder (never the root) |
| in no project | the chat's own folder list (`session.folders.*`; `sessionReach`), with its project's repos when the project folders switch is on |

A session in the project root is always on the branch of the root repo, and the picker switches it under the same guards as any other folder. A folder that is not a git repo is left out. A project whose root is not a repo and that links no git repo has none: the chip is not drawn.

## The chip

The app chip (docs/APP.md, "Git branch chip") is drawn when `sessions.branches.list` (for a started session) or `projects.branches.list` (for a new session in a project, with the picked task folder if any) returns a repo. It is not drawn while the call loads, when it returns no repo, or when the host answers `unsupported` (a host or engine older than the picker has no such method: rebuild and restart the host and the desktop app). Both started and unstarted project sessions open the same popover and switch branches.

## Methods

| Method | Scope | Params | Result |
|---|---|---|---|
| `sessions.branches.list` | `sessions:read` | `session_id` | `{ repos: [{ path, current, dirty, branches: [{ name, current, checked_out_in }] }] }` |
| `sessions.branches.switch` | `sessions:write` (the right to run the session) | `session_id`, `repo`, `branch` | the new entry of that repo: `{ path, current, dirty, branches }` |
| `projects.branches.list` | `projects:read` | `project_id`, optional `workspace` | `{ repos: [{ path, current, dirty, branches: [{ name, current, checked_out_in }] }] }` |
| `projects.branches.history` | `projects:read` | `project_id`, optional `workspace` | the same `{ repos: [{ path, branch, commits }] }` as `sessions.branches.history`, for the project root repos or the worktrees of one task folder (errors: `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found`) |
| `projects.branches.switch` | `projects:write` (`admin` on the project) | `project_id`, optional `workspace`, `repo`, `branch` | the new entry of that repo: `{ path, current, dirty, branches }` |

- `path` is the folder as the session reaches it; `repo` of a switch must be one of those paths (compared as paths: case, slashes). Any other path is refused `invalid_input`.
- `current` is the branch checked out (null on a detached head). `dirty` is true when a tracked file has uncommitted changes (untracked files do not count: they do not stop `git switch`).
- `checked_out_in` is the path of another worktree of the repo that holds the branch; null when none does, and null for the current branch of this folder. The worktrees come from `scanWorktrees`.
- Only local branches (`refs/heads`) are listed. A remote branch is `branch_not_found`.

## Switch

One folder, plain `git switch <branch>`: never `--force`, `--discard-changes`, `-c` or `--detach`. The name is checked against the list first. The guards run in this order; the first that fails refuses, and nothing is written by a refusal.

| Guard | Refusal | HTTP |
|---|---|---|
| `repo` is not a folder of the session | `invalid_input` | 422 |
| a turn of the session has not ended, or this folder is being switched | `switch_busy` | 409 |
| `branch` is not a local branch | `branch_not_found` | 404 |
| `branch` is already the current one | none: the entry is returned, no event | 200 |
| another worktree holds `branch` | `branch_checked_out_elsewhere` (`detail.path`) | 409 |
| tracked files have uncommitted changes | `working_tree_dirty` | 409 |
| `git switch` itself refuses | `working_tree_dirty` (it names local changes) or `switch_busy` | 409 |

After a switch the host publishes `session.branch_switched` (`session_id`, `repo`, `from`, `to`) or `project.branch_switched` (`project_id`, `workspace`, `repo`, `from`, `to`) so a client refetches the list. A `post-checkout` hook of the repo runs, as it does for the person's own `git switch`. A turn of another session in the same folder is not detected.

## Working tree source control (Changes tab)

The **Changes** sub-tab of the right sidebar Git tab (`features/git/ChangesTab.tsx`) is the working-tree view of the focused session, or of the project when no session is focused. It reads `git.status` for all repos of that target and calls `git.stage`, `git.unstage`, `git.discard`, `git.commit`, `git.sync`, `git.commit_message` and `git.branches.create` through `client/Git.ts` (`gitActions`). The host publishes `git.working_tree_changed` after each change, and the tab also invalidates `keys.git.all` itself.

- **Refresh on focus.** The visible Changes tab runs its `git.status` query with `refetchOnWindowFocus: true`, so files edited outside the app show up when the window gets focus. The **Refresh** button refetches by hand. The count badge on the Changes sub-tab is a `select` over the same query: it does no work of its own.
- **Status line.** Ahead and behind of the upstream, how far the branch is behind its base (merge base), and a merging, rebasing or cherry-picking state. A truncated list says how many files are not shown.
- **Commit composer.** A message box, a sparkle button (`git.commit_message`, which uses the `summaries.commit` operation; a missing model is shown as the error) and a split button: **+ Stage All** while nothing is staged, **Commit** once something is. The menu has **Commit & Push**, **Amend last commit** (asks first) and **Stage All & Commit**. Typing while a message is generated cancels the generation; a late answer is ignored.
- **Lists.** `STAGED <n>` and `CHANGES <n>` sections (a file with both kinds of change is in both). A filter (All changes, Staged, Unstaged, Untracked) with a count, a path search, and a list or tree view. The `...` menu has Stage all, Unstage all, Discard all, Fetch, Pull and Push. Each row has stage, unstage and discard buttons; discarding asks first and names the files, and says when untracked files are deleted.
- **Errors.** A refused call is shown as text in the tab: `turn_in_progress` says that the agent works in the folder, other refusals show the host message. The state of the tab (filter, search, mode, dialog, commit lifecycle) is one reducer in `features/git/GitPanelState.ts`.
- **Create branch.** The branch switcher ends with a **Create branch…** row: a name, validated by the host (`invalid_input` is shown in the row), then `git.branches.create` with checkout and a refresh.
- **Diff in the dock.** A click on a row opens a read-only diff tab (`PaneKind.File` with `gitDiffScope`, `gitRepo` and `workspace` on the `PaneRef`, drawn by `GitDiffPane` from `git.diff`). `openGitDiff` gives the tab the id `git-diff:<target>:<repo>:<scope>:<path|all>`, so a second click on the same row focuses the tab. **View all diff** opens the whole scope. Paths, branch names and commit text are always plain text.

## Pull requests (PR tab)

The **PR** sub-tab of the Git tab (`features/git/PrTab.tsx`) shows the pull request of the branch that is checked out in the target (the focused session, else the project). It calls the `git.pr.*` methods through `client/PullRequests.ts` (`git.pr.current` is the slim read with zero comment counts; `git.pr.detail` returns the pull request, its checks and its threads from one forge read); the host reaches the forge through a `ForgeAdapter`, and the first one is `GhCliForgeAdapter` (it runs `gh` with the reconstructed user env and no prompts). The target is the same `GitTarget` as `git.*`.

The provider interfaces behind `ForgeAdapter` are in [FORGES.md](FORGES.md).

Every `gh` child first takes a slot of the forge class in the git scheduler (`scheduleForge`; reads at Normal priority, writes at Interactive and never dropped by the queue cap). A call takes an optional `{ priority, signal }`: a call aborted while it waits never spawns, and one aborted while it runs kills the whole process tree (`killProcessTree`: `taskkill /T /F` on Windows, a SIGKILL to the process group elsewhere; a timeout does the same). An aborted call fails with `ForgeErrorCode.Aborted` and frees its slot; a background read refused by a full queue fails with `ForgeErrorCode.Busy`.

- **Pill.** The Changes tab shows a `#<number>` pill when the branch has an open pull request, or **Create PR** when it has none and `gh` is usable. Both jump to the PR sub-tab. The PR sub-tab has a dot while the open pull request has a failing check or an unresolved review thread.
- **Unavailable.** `no_remote`, `unsupported_forge`, `cli_missing` and `auth_required` show a setup text and Refresh. The tab runs no `gh auth` flow.
- **None.** The branch has no pull request: the form asks for a title, base branch, description and a draft switch. The base branch starts as the default branch: `gh repo view` gives it, and when that fails the host reads the local `refs/remotes/<remote>/HEAD`. The field is empty only when both fail.
- **Ok.** Header, merge and update-branch actions, CHECKS and COMMENTS. **Fix** and **Address with AI** put a grounded prompt in the chat composer draft; nothing is sent.
- **Refresh.** The active query refetches on window focus. A mutation invalidates the `git.pr` queries, and merge, create and update branch also the `git` queries. A turn that works in the folder makes a mutation fail with `turn_in_progress`.
- **Untrusted text.** Titles, branch names and comment bodies are plain text or the safe `Markdown` component.

The full description of the tab, with its state machine and tests, is in [APP.md](APP.md); the methods are in [PROTOCOL_CATALOGUE.md](specs/PROTOCOL_CATALOGUE.md).

## Separators

A turn tells that its folders changed since the previous turn, from stored facts. Each turn stores `snapshot.workspace = [{ path, branch }]`, read once at its first start through the session env seam `workspaceProbe` (the sessions package imports nothing of the host; the host answers with `GitReader`). The probe runs inside the turn and reads the session and its project binding through the turn's own unit, so it takes no second lease on a store with one connection (libSQL, SQLite). Before this rule, the probe waited 15 s for the lease the turn held, the error was hidden, and no separator appeared. A probe that fails now writes one `workspace_probe` line in the host log with the session id; the turn goes on without separators.

| Previous record, now | Separator |
|---|---|
| folder not in the record | `folder_added { path, branch }` |
| same folder, another branch (or a detached head: null) | `branch_changed { path, from, to }` |
| same branch | none |
| folder gone, folder git cannot read, no record, no probe or a failing probe, first turn | none |

The branch can change by this API, by the person's own git, or by the model's `bash`; it is read from git, and told at the next turn start. A separator is a label: it is never a message and never enters the model's context. Wire kinds: `docs/AGENT_SESSIONS.md`, "Separators".
