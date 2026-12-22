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

## Separators

A turn tells that its folders changed since the previous turn, from stored facts. Each turn stores `snapshot.workspace = [{ path, branch }]`, read once at its first start through the session env seam `workspaceProbe` (the sessions package imports nothing of the host; the host answers with `GitReader`). The probe runs inside the turn and reads the session and its project binding through the turn's own unit, so it takes no second lease on a store with one connection (libSQL, SQLite). Before this rule, the probe waited 15 s for the lease the turn held, the error was hidden, and no separator appeared. A probe that fails now writes one `workspace_probe` line in the host log with the session id; the turn goes on without separators.

| Previous record, now | Separator |
|---|---|
| folder not in the record | `folder_added { path, branch }` |
| same folder, another branch (or a detached head: null) | `branch_changed { path, from, to }` |
| same branch | none |
| folder gone, folder git cannot read, no record, no probe or a failing probe, first turn | none |

The branch can change by this API, by the person's own git, or by the model's `bash`; it is read from git, and told at the next turn start. A separator is a label: it is never a message and never enters the model's context. Wire kinds: `docs/AGENT_SESSIONS.md`, "Separators".
