# Projects

A project is a named place where a session works: a folder of its own that holds one or many repos. This page is the whole projects base: what a project is, where its folders live, how repos are added (by path and by url), how git and forges are recognised, how a session is bound to a project, workspaces and worktrees, people and access, and the methods, CLI commands and app screen that expose it. The plan and the decisions behind it are in `docs/specs/PROJECTS_AND_FORGES_PLAN.md` (the connectors to forges, issue and PR sync and the software factory are later plans and are not built).

Contents: [What a project is](#what-a-project-is), [Configuration](#configuration), [Detection](#detection) (git, the marker reader, remotes and forges, dedupe, project types), [The projects service](#the-projects-service) (folder layout, repos by path and by url, people and roles, kind, writes and access), [Folders you add](#folders-you-add), [Binding to sessions](#binding-to-sessions), [Workspaces and worktrees](#workspaces-and-worktrees), [Workspaces and external worktrees](#workspaces-and-external-worktrees), [Methods](#methods), [CLI](#cli), [App and demo](#app-and-demo).

## What a project is

- **One or many repos.** A project holds any number of repos from the start. A repo is a folder on the machine the engine runs on: `linked` (an existing folder, used where it is, never moved, copied or deleted) or `cloned` (made by `git clone` under the project's own folder). Its kind is `git` (a working tree) or `folder` (anything else).
- **A folder of its own.** Each project has `<projects base>/<slug>/` (see Configuration) with `workspaces/`, `repos/` and `scratch/`.
- **A kind.** `coding` when any repo is git, else `folder`; recomputed on every change to the repos, or pinned.
- **Project state tables**, in `packages/storage/src/orm/mikro/EntitiesProjects.ts` (no foreign keys, no new columns on an old table, so `createSchema` adds them to an existing store): `projects` (`tenant`, `owner_id`, `name`, `slug`, `kind`, `root_path`), `project_repos` (`project_id`, `name`, `path`, `source`, `kind`, `position`, `detected`), `session_projects` (`session_id`, `project_id`, `workspace`) and `project_people` (`project_id`, `person`, `role`). The table is `project_people`, not `project_members`, and there is no team column. The columns are in `docs/STORAGE.md`.
- **Owner and access.** `owner_id` and `tenant` are on the project. Who may view or change it goes through the `IAccessPolicy` port (`canProject`), extended with the project's people (see "The projects service").
- **One home for the wire strings.** `packages/core/src/Projects.ts` holds `ProjectKind` (`folder`, `coding`), `ProjectRepoSource` (`linked`, `cloned`), `ProjectRepoKind` (`git`, `folder`), `ProjectRole` (`owner`, `editor`, `viewer`), `ForgeId` (`github`, `gitlab`, `bitbucket`) and `PROJECTS_ENV`. Code imports them; the guards reject a stray literal.

## Configuration

The projects base is the folder each project's own folder is made in. It is, first that is set: the host's `projects` option (`createHost({ projects })`; the API program's `--projects <dir>`), the environment variable `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory. It is resolved to an absolute path when the host is made (`projectsBaseOf` in `packages/host/src/methods/Projects.ts`; the same ladder as the workspaces base) and `host.projectsBase` returns it. A project's folder is made when the project is. Tests give a temporary base. See `docs/CONFIGURATION.md` and `docs/API_SERVER.md`.

## Detection

The Git detection below lives in `packages/project-git` and is pure: no database, no network, no credential.

## Running git

`Git.ts` holds the one copy of `runGit` (marketplace imports it and wraps a failure into its own error). It shells out to the `git` executable with `GIT_TERMINAL_PROMPT=0` and `-c core.longpaths=true`, and throws `GitError` (code `git_failed`, git's own message, `timedOut` for a kill). The timeout defaults to 120 s and can be given per call. It never passes a `safe.directory` override.

## The git probe

`probeGit(path, { timeoutMs })` asks git (`rev-parse`) and answers one of:

| state | meaning |
|---|---|
| `repo` | inside a working tree: `root` (top level), `branch` (null when detached or unborn), `defaultBranch` (from `refs/remotes/origin/HEAD`, else `init.defaultBranch`, `main` or `master` when that branch exists, else null), `linkedWorktree` (git dir differs from the common dir) and `mainCheckout` (the main working tree of a linked worktree, else null) |
| `not-repo` | not a working tree; `bare: true` for a bare repository (reported as not a work tree) |
| `indeterminate` | git could not answer (timeout, git missing); only then a scan walks up for a `.git` file or folder and returns it as `marker` (the projects service then reads it: "The marker reader") |
| `error` | git refused, for example `dubious ownership`: the message is git's and is shown, never read as not-repo. The user fixes `safe.directory`; the probe does not |

`probeGitAsync` and `probeOrMarkerAsync` give the same answers as `probeGit` and `probeOrMarker`. They await the git runner, which can be sync or async. The event loop stays free while git runs. Both versions share the code that maps git answers to a result.

`ProjectWorkspaceService.list` has two phases. The database phase (`listPlan`) reads the rows with the unit of work and returns plain data. The git phase (`listFromPlan`) uses no unit of work, so the host can run it outside the lease. `list` runs both phases one after the other. `listFromPlan` does not store a new git root of a moved repo unless the caller gives an `onRoot` function.

## The marker reader

When git cannot answer, a real repo must still be a repo. `probeOrMarker(path)` (`packages/project-git/src/Marker.ts`) asks `probeGit`; on `indeterminate` (git not on PATH, a timeout) or `error` (`dubious ownership`, `safe.directory`) it reads the `.git` files with `readMarker(dir)`, a pure reader that never throws and never writes: the branch from `.git/HEAD` (`ref: refs/heads/x`; a commit id is detached, branch null), the default branch from `refs/remotes/origin/HEAD` when that file exists (else null), the remotes from the `[remote "name"]` sections of the config (the existing URL parser and forge recognition, `origin` first, credentials dropped; a corrupt or empty config gives none). A linked worktree has a `.git` FILE with `gitdir: <path>`: the reader follows it, then the `commondir` file to the main `.git`, whose config and `origin/HEAD` it reads; `mainCheckout` is the folder above the main `.git`. A `.git` that is an empty folder, a file that is not a pointer, or a pointer to nothing is not a repo. `not-repo` from git is final. The projects service uses it for `create`, `add`, `addRepo`, `redetect` and the duplicate check: such a repo is kind `git` (project `coding`) and its `detected` has `probe: "marker"` (`ProjectRepoProbe` in `core/src/Projects.ts`) and a `warning` (`git could not be run: ...`) that the CLI (`*` after the branch and a note under the table) and the app (the branch line) show. `redetect` runs the full probe again, so the record becomes `probe: "git"` as soon as git answers. Real refusals stay: a path that is not absolute, not a folder, a drive or a secrets folder is `project_path_invalid`. The host option `projectsGit` replaces the git runner (a test passes one that fails); with no option the host uses the async runner for the folder lookup and the task folder list, outside the database lease (docs/HOST.md, "Git and the lease").

## Remotes and forges

`readRemotes(root)` lists the remotes with `origin` first (credentials removed from the URL). `parseRemoteUrl(url)` understands scp form (`git@host:owner/repo.git`), `ssh://` (user, port), `https://`, `http://` and `git://`. A credential in an https URL is never kept. Owner is everything before the last segment (`group/sub` for nested GitLab groups), the repo is the last segment, `.git` and a trailing slash are removed. Anything else, including a local path, is null.

`forgeOf(host)` is by name only, case-insensitive: `github` for `github.com` and `*.ghe.com`, `gitlab` for `gitlab.com` and hosts starting `gitlab.`, `bitbucket` for `bitbucket.org`, else null.

## Dedupe keys

`dedupeKeys(path, probe)` gives `{ path, toplevel, realpath, mainCheckout }`, each normalised (absolute, forward slashes, no trailing slash, lower case on Windows, symlinks resolved for `realpath`). `sameRepo(a, b)` is true when any key of one equals any key of the other, so a linked worktree matches its main checkout and two worktrees of one repo match each other.

## Project types

`Detect` is the plugin `projects` (a row in `config/plugins.yaml`, `apps/agent-harness-api/resources/plugins.desktop.yaml` and `config/plugins.consumer.yaml`). It registers two entries in the kernel's `projectTypes` registry, and `detectProjectType` asks them in priority order:

| Id | Priority | Claims | Match |
|---|---|---|---|
| `coding` | 10 | a folder inside a git working tree | `kind: git`, `detected`: `root`, `branch`, `defaultBranch`, `linkedWorktree`, `mainCheckout`, `remotes` (each `name`, `url`, `host`, `owner`, `repo`, `forge`) |
| `folder` | 1000 | any existing path | `kind: folder`, `detected: {}` |

A folder git does not know (not a repo, a bare repo) is left to `folder`; with git missing or refusing, the project service reads a real repo from its `.git` files instead ("The marker reader", below; the `coding` type plugin itself is unchanged). When git refuses (`dubious ownership`) `coding` throws git's message: `detectProjectType` reports it in `skipped` (`{ type: "coding", error }`) and the folder falls to `folder`, so the caller can show the message. Unmounting the plugin removes both entries.

## The projects service

`ProjectService` (`packages/sessions/src/services/Projects.ts`) is built from the unit of work, the access policy, the tenant, the projects base (an absolute folder the host resolves) and, optionally, a git runner (tests pass real temporary repos). It never commits: the unit is the caller's.

| Method | Does |
|---|---|
| `create(caller, { name, repos? })` | the row, the folder and the repos, in order. A refused repo path leaves nothing behind |
| `add(caller, { path })` | one call: a project named for the folder, with that folder as its one repo |
| `get`, `list`, `update`, `remove` | read, list (only what the caller may view), rename and pin a kind, remove |
| `rename(caller, id, { name, operationId, expectedUpdatedAt })` | database-only rename with CAS and a durable, authorized retry receipt; see below |
| `addRepo(caller, id, { path? , url?, name? })`, `removeRepo(caller, id, repo, { force? })`, `listRepos`, `redetect` | the repos of one project: `addRepo` links a `path` or clones a `url` (exactly one) |
| `listPeople`, `addPerson(caller, id, { person, role? })`, `removePerson` | the people of one project and their roles |

**Folder layout.** Each project has `<base>/<slug>/` with `workspaces/`, `repos/` and `scratch/`. The slug comes from the name (lower case words joined with `-`), is unique per tenant (a taken slug gets `-2`, `-3`) and does not change on rename. `remove` deletes only that folder (and only when it is inside the base); a linked repo is never touched.

**Repos.** A path is checked like a workspace folder (absolute, an existing folder, not a drive root, not a secrets folder; refused with `project_path_invalid`), probed with git (`git` or `folder`; `detected` keeps the top level, branch, default branch and remotes), and compared with the repos already in the project through the dedupe keys: the same path, a subfolder of a repo's top level, and a linked worktree of the repo are `project_repo_duplicate`. The name defaults to the folder's name (a taken default gets a number; a given name that is taken is refused). Each repo path is also given to the file tools through the folder registry.

**Clone by url.** `addRepo` with `url` runs `git clone -- <url> <rootPath>/repos/<name>` through the shared git runner (timeout 300 s). `parseCloneUrl` accepts https, ssh, scp-style (`git@host:owner/repo.git`) and an absolute local path (for tests); http, file, git, `ext::`, a leading `-`, whitespace and control characters are `project_url_invalid`. The name defaults to the last segment without `.git` (a taken one gets a number; an existing destination folder is refused). A failed clone removes what git left and is `project_clone_failed` with the message passed through `redactUrl` (credentials and query removed); nothing is stored: credentials come only from the person's own git config. The repo is stored with source `cloned`, probed and deduplicated like a linked one. `removeRepo` only unlinks a linked repo; a cloned repo inside `repos/` is deleted from disk, refused with `project_repo_dirty` when `git status --porcelain` is not empty or unreadable unless `force`; a path outside `repos/` is never deleted.

**People and roles.** `project_people` rows give a person a role (`ProjectRole`: `owner`, `editor`, `viewer`; `addPerson` defaults to `viewer` and changes the role of a person already in). The project's `ownerId` is always the owner and needs no row: adding or removing it is `project_owner_required`. Only a caller allowed `Admin` adds or removes people; `listPeople` needs `View`. Removing a person who is not in the list does nothing.

**Kind.** `coding` when any repo is git, else `folder`, recomputed on every change to the repos. A kind pinned with `update({ kind })` wins until `update({ kind: null })`; the pin is kept in `project.json` in the project folder, because the table has no column for it.

**Issue tracker.** `update({ tracker: { provider, host?, project } })` pins the tracker that `git.issues.*` reads for the project, and `update({ tracker: null })` removes it. It is kept in the same `project.json`, beside `kind`; changing one never changes the other. `ProjectDetail.tracker` shows it. Without a pin, `git.issues.*` uses the `origin` remote of the repo (or `upstream` when the call says `source.remote`). See docs/FORGES.md.

**Writes and access.** `update` compares `updatedAt` (the caller's `expectedUpdatedAt`, else the one just read) and answers `project_conflict` when another write came in between. Every method asks `IAccessPolicy.canProject(caller, project, action)` (`ProjectAction.View`, `Admin`); a policy without it gives the project to its owner (`ownerId`), and `OwnerOnly` also checks the tenant. The service wraps the policy with the project's people (`withProjectPeople(policy, rows, tenant)` in `Access.ts`): the base decision stands, and a listed person is also allowed by role (a viewer `View`; an editor and the owner `View` and `Admin`) when the project is of the tenant. With no rows it is the base policy, owner only. A project the caller may not view is `project_not_found`; one that may be viewed but not changed is `project_forbidden`.

**Summaries.** `summaries(caller)` answers one `ProjectSummary` per project the caller may view, in the order of `list`: `repos` (name, path, kind), `sessionCount` (the top-level chats bound to the project; a sub-agent's session is not counted), `openSessionCount` (those not closed) and `lastActiveAt` (the latest `updatedAt` of those chats, null with none). The bindings are read per project and the sessions in one `byIds` read, so the app's projects page needs no request per project. A turn in flight is not part of it.

## Folders you add

Giving the file tools a folder (`workspace.folders.add`, `agha folders add`, the app's Folders tab and "+" menu) makes no project (docs/PLUGINS.md, "Folders you add"). The list is the library of folders (the Global scope): a new chat gets a copy of it once, and a chat keeps its own list (`session.folders.*`, docs/PLUGINS.md). A project session reaches neither (only its own repos and reference folders). A chat can also reach the repos of its project through its per-chat project folders switch (default off). A repo of a project is kept in `project_repos` only: adding or removing a repo, or removing the project, never writes the library, and `workspace.folders.list` shows only what a person gave. A remove touches the list of its own store only. One time, when the host opens, a cleanup removes from the library what the earlier version wrote for project repos: a library path is removed only when a project repo holds the same path and its access is `ask` (the library cannot tell such a path from one added by hand), the removed paths are listed in the host log, and a marker `library_cleaned: true` in the file stops a second run. A failure skips the cleanup and leaves the marker unset. A project is made with `projects.create` or `projects.add`; a repo of a project that a person also wants in the library is added there by hand.

## Binding to sessions

A session works in one project, in the project's folder or in one of its workspaces. The row is `session_projects` (`session_id` is the primary key, so a session has one binding; `workspace` is the workspace name or null).

- **Creating.** `sessions.create` takes `project` (an id or a slug) and an optional `workspace` (a plain folder name: letters, digits, `-`, `_`, `.`; `sessions/services/SessionProjectBinding.ts`). The project must be visible to the caller through the access policy; otherwise `project_not_found`, and it is resolved before the session is made, so a refusal leaves nothing behind. The binding is stored in the same unit as the session. The workspace must already exist under `<root>/workspaces` (made by `projects.workspaces.create`); a missing one is refused with `worktree_not_found`, checked after the project and before the session is made. This call never creates it.
- **The default agent.** `sessions.create` with `project` and no `agent` binds the shipped `orchestrator` as the lead agent (a `session_agents` row; the person can change it in the composer). With no `orchestrator` in the catalog nothing is bound and the session runs as before. The orchestrator is offered the catalog assignments its `delegates` allowlist names, each run in the background (docs/AGENTS.md).
- **Reading.** `sessions.project.get` (`getSessionProject`) answers `{ project, workspace, writer }`; `writer` is the id of the session that may write in the workspace (the earliest bound session that is not closed), or null when the session has no workspace or the folder has no open writer; `project` is null when the session has none, or the project is gone or no longer visible to the caller.
- **Missing folder.** A session bound to a workspace whose folder is gone (phase `missing`, see "Lifecycle") cannot start or steer a turn: `turns.start` and `turns.steer` fail with `task_folder_missing` (HTTP 409, data `project` = the project slug, `name` = the workspace name). The turn never falls back to the project root. The chat chip says "Missing" and offers Recreate and Unbind. There are two ways out: `projects.workspaces.recreate` brings the folder back, and `sessions.project.unbind` (`unbindSessionProject`, `DELETE /sessions/{session_id}/project`, scope `sessions:write`) clears the workspace of the binding. After an unbind the session stays in its project and works in the project root. It answers the same `{ project, workspace, writer }` as `sessions.project.get`, with `workspace` null. A message that was queued before the folder vanished is not checked again.
- **One writer per workspace.** Many sessions can be bound to one workspace. All of them read. Only one of them writes: the earliest bound session that is not closed (`packages/host/src/TaskFolderWriter.ts`). Any other session gets `task_folder_writer_busy` on a file write (`file_write`, `move_file`) and on a `bash` command that is not read-only. The message names the writer session id. "Earliest bound" means the earliest session creation order: the binding has no bound-at column, so sessions are ordered by `createdAt` (a null one last), then by session id. The host computes the writer when it reads a binding, that is on every turn. A closed writer frees the slot at the next turn of the other session. A session that is not in a workspace is never restricted.
- **Listing.** `sessions.list` takes `project_id` and answers bound sessions within caller visibility. The app routes `/projects` to its real project list and `/projects/:projectId` to that project's sidebar and independent workspace.
- **Tasks.** Every validated project workspace has one nonclosable Tasks tab showing all its issues, including issues without sessions. Chats has no Tasks tab. The selector opens that pinned pane; `/board` remains a compatibility entry. See docs/APP.md, "Tasks (board)".
- **Initial Orchestrator tab.** The workspace resolves `projects.orchestrator.ensure` once before its first tab setup. It reuses an accessible, runnable, active root chat bound to the project's root folder and the primary `orchestrator`; otherwise it creates a real session, root timeline and agent/project bindings without starting a turn. Existing session titles, timelines and drafts are retained. The Orchestrator tab closes normally; a saved `projectSetup.sessionId` in the scoped v1 layout records completion even after closure, reload, presets or library group removal. Tasks remains nonclosable. Missing agents, unavailable dependencies and access failures leave setup retryable; obsolete project selections cannot apply their results to a layout.

- **What the session sees.** `bash` and the file tools resolve their folder synchronously, so the host keeps the bindings it has read in memory (`packages/host/src/ProjectBinding.ts`, `ProjectBindings`). It reads one on every turn, when a session is made and when `sessions.workspace.get` is asked. A bound session works in the project's root, or `<root>/workspaces/<workspace>`, instead of `<workspaces base>/<session id>`; it can reach each repo by absolute path with `ask` access (a write there asks first); a path that climbs out of those folders is refused. A CLI harness runs with that folder as its `cwd`. **In a workspace** the reminder names each repo by the workspace's worktree (`<root>/workspaces/<name>/<repo>`, on the task's own branch, read from the worktree's files), not by the linked checkout, and says the checkout is not written; a `bash` call whose `workdir` is the linked checkout of a git repo the workspace holds is refused (`main_checkout_in_task`, naming the worktree). A repo the workspace does not hold keeps its linked path.
- **What the model is told.** The system piece `workspace` names the project folder, and the `project` and `repos` keys of the `system_reminder` note give the project's name and kind, the workspace, and each repo with its kind, current branch and remotes (with the forge id). It is written on the first turn and again only when its text changes (a branch switch, a remote change, a repo added or removed). In addition, `scanProjectContext` (`packages/host/src/ProjectContext.ts`) scans each repo (or working/granted folder) from the repository root down to the working folder for project instruction files (`AGENTS.md` and `AGENTS.override` / `CLAUDE` markdown files, case-insensitive, bounded and redacted) and appends them to the turn's system instructions (`# Project Context`), and discovers project-local skill folders (`.agent-harness/skills`, `.dsh/skills`, `.agents/skills`, `.agent/skills`, `.claude/skills`, `.codex/skills`) so they join the session's `available_skills` and `skills.list({ sessionId })`. `projects.get` and `sessions.workspace.get` expose `project_context: { context_files, skills }` so the app and CLI show a `Project Context` summary (`[Context]` and `[Skills]`). `projects.context.get` returns the text of one listed file or skill, found by name in the same scan. On the new-session landing, Remove excludes an instruction file from that draft; Refresh rescans and restores the full list. Exclusions are stored as a JSON list of scan labels in session metadata `project_context_excluded_files`, applied before automatic prompt rendering and the session workspace summary. They do not delete files, change project discovery, or remove available skills.
- **Reference folders.** The session setting `references.paths` (layer 4: a list of absolute paths, docs/CONFIGURATION.md) gives the session read-only reach to those folders: the file tools read them and `bash` accepts them as `workdir`, but nothing is written there. They are separate from the global "Folders you add" list, which applies to chat sessions only: a project session reaches its repos and these reference folders, never that list, and the `folders` key of its reminder lists no chat folder. The host adds them to the folders the session may reach next to the project's own (`ProjectBindings`), and the model is told them in one sentence. A child session (a delegate) inherits them: the paths are copied to the child's own layer when it is made, next to the project binding.
- **Git state.** The `git` note (`notes.enabled`, docs/AGENT_SESSIONS.md) tells each repo's branch, status and recent commits (the workspace's worktrees when a workspace is active); the project note keeps the project facts. The person's git identity is not a project fact: the opt-in `user` note tells it (docs/CONFIGURATION.md, `notes.enabled`).
- **Cleanup.** Deleting the session removes its `session_projects` row.

`ensureProjectOrchestrator` (`packages/sessions/src/services/ProjectOrchestrator.ts`) uses the existing session idempotency key and unit of work. The host serializes setup with project deletion on its shared SQLite unit; PostgreSQL holds the project row and candidate session locks until commit. Creation requires project admin access, reuse requires project view and session view/run access. A changed keyed session is never rebound, revived or renamed automatically (`project_conflict`). Project membership facts use the existing committed event-log path and central UI invalidation.

See `docs/AGENT_SESSIONS.md` ("A session in a project") and `docs/PLUGINS.md` (the session folder hooks).

## Workspaces and worktrees

In the default desktop and server setups, Assistant can load `agha-worktrees` to make `worktree_read` and `worktree_write` available in a project chat. Changes run through the write permission policy for that session.

A workspace is `<project>/workspaces/<name>/`. It holds one git worktree per git repo of the project, at `<name>/<repo-name>/`, and a link to each folder repo. Nothing is stored in a table: the folders on disk and `git worktree list --porcelain` of each repo are the state, and `session_projects.workspace` names the folder a session works in. `ProjectWorkspaceService` (`packages/sessions/src/services/ProjectWorkspaces.ts`) is built from the unit of work, the access policy, the tenant, `ProjectService` (for the load and access check), a git runner and, optionally, a hook dispatcher and a hook runner. The git primitives are in `packages/project-git/src/Worktrees.ts` and use `runGit`.

| Method | Does |
|---|---|
| `create(caller, projectId, { name, repos?, branch?, base?, includeFolders?, hooks?, setup? })` | the folder, a worktree per chosen git repo (default all) and a link per folder repo; answers the mode of each repo (`worktree`, `linked`, `marker`, `skipped`) and the setup state of each (see "Setup command") |
| `list(caller, projectId)` | the folders found on disk, each with its repos, the branch to path map of each repo, the dirty and unmerged flags, the live sessions bound to it and its `phase` (see "Lifecycle") |
| `status(caller, projectId, { name?, refresh? })` | the git state of each repo of the folders: branch, head, dirty count, ahead and behind the base, and the folder's `phase` and `freshness` (see "Status stream") |
| `remove(caller, projectId, name, { force? })` | removes the worktrees, the links and the empty folder |

**Status stream.** The host keeps one status snapshot per workspace: for each git repo the branch, the head id, the dirty count (entries of `git status`, untracked files too), and `ahead` and `behind` against the base recorded in `branch.<b>.base` when the worktree was made. `ahead` and `behind` are local: they compare with the base branch in the same repo and never ask a remote (a remote count is not built). A null is not known (detached HEAD, no base). `freshness` is `live` when git was just read and `cached` when git was busy (`index.lock`) and the last value is shown. The host watches the git directory of each repo, not `HEAD` alone, because git writes `HEAD.lock` and renames it. A burst of changes is joined by a 125 ms debounce, and file events for noise (`index.lock`, `FETCH_HEAD`, `logs/`, `objects/`) are ignored. Other triggers: the window gets focus (the app sends `refresh: true` after 250 ms of quiet), a turn ends in a session bound to the folder, and the folder's own writes (create, remove). An own write mutes the watcher for 500 ms and then makes exactly one refresh. When a snapshot differs from the last one, the host publishes `task_folder.changed` (`TaskFolderChanged`, which says only that the folder changed). The app refetches through its one bus invalidation. A refresh that finds no change publishes nothing.

**Lifecycle.** The phase of a workspace is `TaskFolderPhase` (`creating`, `ready`, `rolling_back`, `removing`, `missing`). One pure reducer, `reduceTaskFolder` in `packages/sessions/src/services/TaskFolderState.ts`, moves it. The service feeds it events while a locked task runs.

| From | Event | To |
|---|---|---|
| none | `CreateRequested` | creating |
| creating | `RepoReady` (per repo) | creating |
| creating | `AllReady` | ready |
| creating | `RepoFailed` | rolling_back |
| rolling_back | `RolledBack` | none |
| ready | `RemoveRequested` | removing |
| removing | `Removed` | none |
| removing | `RemoveFailed` | ready |
| ready | `FolderVanished` | missing |
| missing | `Recreate` | creating |
| missing | `Forget` | none |

A stale event is dropped, not an error: `RepoReady`, `RepoFailed` and `AllReady` when the phase is not `creating`, and a repeated `RolledBack` or `Removed` when there is no phase. Any other pair throws `TaskFolderTransitionError` (it carries the phase and the event kind; it is an internal error, not a wire code). The phase is not stored. The in-flight map of the service (by `<project id>/<name>`) gives `creating`, `rolling_back` and `removing`. Disk gives `ready` (the folder exists) or `missing` (a live session is bound to the name but the folder is gone, or the folder holds none of the project's repos). `projects.workspaces.list` returns it as `phase`.

**External worktrees.** The same result also has `external`: the worktrees git lists for the project's repos that are not at `workspaces/<name>/<repo>` (see "How worktrees are found"). Each row has `repo`, `path` (git's own spelling), `branch` (null when detached or bare), `head`, `detached`, `locked`, `prunable`, `main` (the main worktree of the repository) and `bare`. The main checkout is left out only when it is the repo's own folder. A repo that fails to list adds one line `repo <name>: <message>` to `warnings`; the call does not fail, and when an older scan exists the rows come from it and the line says the list may be old.

**Names and branches.** The folder name is refused (`workspace_name_invalid`) when it is empty, has a path separator or `..`, has a space at the start or the end (it is not trimmed), or is a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, in any case, bare or with an extension). On Windows a worktree path (the workspace plus the repo name) longer than 240 characters is refused with `path_too_long` before anything is made; the message names the path, its length and the limit. Folder links are not checked. The branch defaults to the name and is made git-safe by `sanitizeBranchName` (no spaces, `..`, leading `-`, trailing `.lock` or `/`, control characters or `~^:?*[\`; each run becomes `-`; never empty). A branch that exists is checked out and records nothing. A new branch starts from a commit id, not from a moving ref. The start point is the first that resolves of: `base` (explicit), the default branch of the repo, then `HEAD`. An explicit `base` that does not resolve is refused with `base_missing` (the message names the ref), and so is a repo where nothing resolves; the folder this call made is removed. The ref that was used is written once, when the branch is made, as `branch.<name>.base` in the git config of the repo. The result has `base` per repo: that ref, or null for a link, for a branch that existed and for a worktree that existed. A second call changes nothing and does not write it again.

**Missing folder.** A workspace is `missing` when its folder is gone from disk but a live session is bound to it (or the folder is hollow). A turn of such a session is refused with `task_folder_missing` (see "Binding to sessions"). `recreate(caller, projectId, name)` (`projects.workspaces.recreate`, `recreateProjectWorkspace`) brings it back. The reducer moves `missing` to `creating` (`Recreate`) and then to `ready`. It adds the worktrees of that name again on their recorded branches. An existing branch is reused. The branch comes from the entry of the vanished worktree, else from the sanitised name. It goes through the same create path as `create`, so the keyed lock, the rollback, the path-length check, the setup refusal and the `task_folder.created` event all apply. A `ready` folder is a no-op: it returns the existing state with `created: false`. A name that is neither `missing` nor `ready` is `worktree_not_found`. The other way out is `sessions.project.unbind`.

**Lineage and session worktree log.** The app records workspace creation in `task_lineage`. The source is the project by default, or a `task_folder` (identified by `<project id>/<name>`) or `session` supplied as the parent. The record includes the origin, caller, time and the Git checkout paths and branches created in that operation. It marks each newly created branch and keeps the entry after the workspace or parent is removed. Retrying a create without a parent adds an entry only if it creates the folder or adds a checkout. Older records can lack checkout details. `projects.workspaces.lineage` lists the entries oldest first. `worktree_read` (`op: "log"`, optional `session_id`) and `agha projects workspaces log` join these lineage entries with session titles and live workspace state (`packages/sessions/src/WorktreeLog.ts`), classifying each logged workspace as `merged_clean` (present, clean, merged, and inactive — safe to clean up immediately), `unmerged`, `dirty`, `in_use`, or `removed`. `worktree_write` (`op: "prune"`, optional `session_id` and `dry_run`) and `agha projects workspaces prune` remove all eligible `merged_clean` workspaces in one call and report skipped `unmerged`, `dirty`, and `in_use` ones without force-deleting them. Git commands run outside workspace creation are discovered in the live project inventory. They have no recorded creator or deleted history.

**A builder in its own workspace.** In a project chat, the tool of each catalog agent (`agent_<id>`) takes an optional `task_folder` (a name), beside `task` and `issue`. Left out, nothing changes: the sub-agent works in the lead's folder. Given, the host makes that workspace first, by the same path as `projects.workspaces.create` (keyed lock, rollback, the `task_folder.created` event, the status stream), with a lineage row: origin `orchestrator`, parent the lead session, child `<project id>/<name>`. Then the sub-agent's session is bound to the folder. If the folder cannot be made (a bad or taken name, a refused hook), the call fails with the create error's code, and no sub-agent session, issue start or job exists. The orchestrator makes a folder only when the person asks for one. The seam is `SessionEnv.taskFolders` (`ITaskFolderMaker`); the host fills it.

**Idempotence.** A second `create` with the same name returns the existing state and makes only what is missing: a branch already checked out at the folder is `created: false`, and no event is emitted for it.

**Guards on `remove`.** Uncommitted files are `worktree_dirty`; a branch with commits that neither the default branch nor any remote has is `worktree_unmerged`; `force` overrides both. Ignored files (for example `.env` files) that the main checkout does not hold as an identical copy are `worktree_at_risk`; `force` overrides it. The scan lists up to 200 files per repo, skips `node_modules`, `dist`, `target` and symlinks, and stops after 8 seconds (the list then may be incomplete: `complete` is false). A workspace or worktree that is a repo, a drive root, a parent of a repo, the home folder, or a folder that holds another worktree is `protected_path` (422); it is checked first, and `force` never overrides it. A worktree with a detached HEAD keeps its commits on the branch `preserved/<name>` (also with `force`). A session bound to the folder that is not closed is `worktree_in_use`, and `force` never overrides it. A closed session does not block. A folder that is not there is `worktree_not_found`. Only worktrees and links are removed (a link's target is never touched); the folder is deleted only when it is empty and inside the project folder. After a worktree is removed its branch is deleted only when proven merged: its tip is an ancestor of the recorded base (`branch.<b>.base`), else of the default branch. The delete compares the commit id and runs `git update-ref -d` on it. It is never forced. Otherwise the branch is kept. A detached HEAD stays as `preserved/<name>`. The result is `{ repos: [{ repo, branch }] }`: `branch` is `{ name, deleted: true }` or `{ name, kept: true, reason }`, with a `reason` from the table below. On Windows `remove` tries a worktree up to 3 times when a file lock stops it (back-off of 200 ms, then 400 ms); after the last try it returns the git error and leaves the folder, with no prune and no branch delete.

**Branch outcome reasons.** `reason` is a `TaskFolderErrorReason` (`@agent-harness/protocol`). The error codes map to a reason in `TASK_FOLDER_ERROR_REASON_BY_CODE` (core).

| Reason | Code or source |
|---|---|
| `detached_head` | no branch: the worktree was detached |
| `head_moved` | the branch tip changed since the remove began |
| `dirty` | `worktree_dirty`, `worktree_at_risk` |
| `unmerged` | `worktree_unmerged`; the branch tip is not in the base |
| `in_use` | `worktree_in_use`; another worktree has the branch |
| `locked` | a locked worktree (branch outcome only) |
| `name_taken` | branch outcome only |
| `path_too_long` | `path_too_long` |
| `hook_refused` | `worktree_hook_refused` |
| `base_missing` | `base_missing` |
| `protected_path` | `protected_path` |
| `writer_busy` | `task_folder_writer_busy` |
| `folder_missing` | `task_folder_missing`, `worktree_not_found` |

**Rollback.** When a repo fails in `create`, the call undoes only what it made, in reverse order: the worktrees and links with `created: true`, and the folder when the call made it and it is empty. A worktree that already existed is never touched, so a retry of an idempotent `create` that fails keeps it.  The error that is thrown keeps its class and code, and its message names the failed repo. A retry after a rollback creates everything.

**Remove of a gone or half-removed folder.** `removeWorktree` on a folder that is missing is a no-op: it skips `git worktree remove`, prunes the stale entry and succeeds. On forced removal, heavy ignored directories (`node_modules`, `target`, `dist`) are pre-removed asynchronously (unlinking any links first without touching their targets), nested symlinks and junctions on Windows are unlinked (`unlinkNestedLinks`) so Git for Windows does not fail with `Result too large` (`ERANGE`) on junctions whose target reaches 260 characters, and `git worktree remove` runs with a 120 s timeout (`REMOVE_WORKTREE_TIMEOUT_MS`); if git has already unregistered the worktree before failing with `Result too large` or timing out, the remaining folder is removed (`removeTreePreservingLinkTargets`) and pruned. In `ProjectWorkspaceService.remove`, an unregistered leftover repo folder inside `workspaces/<name>` is cleaned up the same way (preserving link targets, pruning stale worktree entries and deleting its branch if merged) instead of running `git rev-parse` inside a folder with no `.git`. When `git worktree remove` fails on a still-registered worktree, the error is rethrown and nothing is pruned. Prune (and the merged-branch delete) run only after a successful remove or a gone/unregistered folder.

**Locks.** A keyed lock per `<project id>/<name>` runs `create` and `remove` of one folder one after another. A second parallel `create` waits and then finds the worktrees of the first (`created: false`), so it returns the same folder. A second parallel `remove` waits, finds the folder gone and does nothing; a `remove` of a folder that never existed, and did not wait, is still `worktree_not_found`. A keyed lock per repo path runs the `git worktree add` and `remove` calls of one repo one after another. Both locks are released when a call fails (`KeyedLock`, `packages/project-git/src/KeyedLock.ts`).

**Retry after a half-made folder.** `addWorktree` is safe to call again. It runs `git worktree prune` when a registration is stale (the folder was deleted by hand), returns `created: false` when the folder already holds the wanted branch, and removes an empty destination folder (or one that holds only a `.git` leftover) before it adds. It throws a plain error that names the path when the destination holds real files and is not a worktree, or when the branch is checked out at another path. The at-risk scan of a removal (`atRiskFiles`) asks git for ignored folders collapsed (`ls-files --others --ignored --exclude-standard --directory`) and reads a wholly ignored folder from disk, so it never walks `node_modules`, `dist` or `target`.

**Setup command.** `setup` (one command for every git repo) or `hooks` (a command per repo name) is judged once for each worktree this call created. The backend never runs it. Each repo reports `setup: { state, command, hash }`. The hash is the sha256 hex of the trimmed text. The state is `none` (no command, or the worktree existed), `approved` (that hash is approved for this project and repo, so the app may run the command in a terminal pane), `needs_approval` (not approved yet) or `refused` (an empty command, or a host with no approval store). A changed text has a new hash and asks again. An unattended caller gets `needs_approval` and never a run. `projects.workspaces.setup_approve` (`approveProjectWorkspaceSetup`, scope `projects:write`) stores the hash; approving twice is the same as once. The approvals are rows `{ project_id, repo, hash }` in `workspace-setup-approvals.json` beside the workspace folders file, or in memory when the host has none. The code `worktree_hook_refused` stays the shared name for a refused hook.

**Include file and shared directories.** A worktree this call made also gets the files of `.worktreeinclude` and the shared directories. A worktree that existed gets neither. Both run after git made the worktree and before the setup command, and both only warn: a problem never fails the create and never rolls it back. The warnings come back per repo in `warnings` (empty for a link, a skipped repo and an existing worktree).
- `.worktreeinclude` is read from the root of the repo. One path per line, relative to the repo. Empty lines and lines that start with `#` are ignored. A glob, a `!` negation, an absolute path and a `..` are refused with a warning. An entry must be gitignored (`git check-ignore`) and inside the repo, else it is skipped with a warning. A folder is copied with its files. Limits: the file is at most 256 KB, at most 1000 entries, and the copy stops at 2 GiB or 50000 files (a warning says so).
- `shared_directories` (CLI `--share <dir>`, repeatable; TypeScript `sharedDirectories`) names existing gitignored folders of the repo, for example `node_modules`. Each one is linked into the new worktree: a junction on Windows, a symlink elsewhere. A missing folder, one that is not gitignored, one outside the repo and one that already exists in the worktree are skipped with a warning. The link points at the folder of the repo, so a write through it changes the repo.
- `.worktreeshare` is the repo's own list of shared folders, read from its root with the same line rules, limits and warnings as `.worktreeinclude`. Each entry is linked into every new worktree of that repo the way a `shared_directories` entry is, without the caller having to ask. A folder named in `.worktreeshare` is **never copied**: a `.worktreeinclude` entry that is the folder or inside it is skipped with a warning, so a shared folder only serves as a link to the main checkout. The repo's own `.worktreeshare` holds `references` (the third-party research clones).

**Folder repos and Windows.** A folder repo is linked with a directory symlink, or a junction on Windows (no privilege needed). When no link can be made a marker file `<repo-name>.link.json` with `{ "target": "..." }` is written next to it and the mode is `marker`. `remove` deletes the link or the marker only.

**Events.** Each worktree made or removed fires `worktree_create` or `worktree_remove` (`docs/HOOKS.md`) with `path`, `project_id`, `repo` and `branch`; they have no session, so `session_id` and `turn_id` are null. No dispatcher, no event.

**Bus events.** A workspace publishes three events on the bus (`docs/EVENT_BUS.md`, "Workspace facts"): `task_folder.created` after `create` made every repo, `task_folder.removed` after `remove` finished, and `task_folder.changed` when the branch or phase of an existing folder changes (the status steps publish it later). Each carries `project_id` and `name`. They are published after the disk and git work settled, never on failure, rollback, a refused remove, or a remove that found the folder already gone. A publish failure does not fail the call.

The issues of a project (its tasks and boards) are described in `docs/ISSUES.md`.

### Explorer roots

The Files explorer follows the workspace. `files.tree`, `files.view` and `files.find` take `session_id` together with `project_id`. When the session is bound to a workspace of that project, the roots are the worktrees `<workspace>/<repo>`, each with its branch, and a file in the project's main checkout is refused `path_not_granted`. If the workspace is gone, the roots are empty and the answer says `task_folder.missing`. A session in no workspace gets the project's roots as before.

### Checkpoints

`Checkpoints.ts` keeps one hidden git commit per turn. The ref is `refs/agha/checkpoints/<session>/<n>` (the prefix is `CHECKPOINT_REF_PREFIX`). Ids in the ref are encoded: only letters, digits, `_` and `-` stay, the rest becomes `%XX`.

`takeCheckpoint` uses a temporary index file in the git common dir (`GIT_INDEX_FILE`). It reads HEAD into it, runs `git add -A`, writes the tree and commits it with a fixed author. The person's index, HEAD and branch are never touched, and the temporary file is always deleted. The checkpoint holds the working tree at that moment: modified and untracked files, but not ignored files. A branch switch during a run lands in the next checkpoint.

Captures queue per checkout before taking Git slots. The private index scan shares access with branch and history reads while excluding checkout writes. Ref publication stays exclusive. If the scan times out after 60 seconds, pending and new captures for that checkout fail fast for one minute. Those captures leave no ref, so change history and undo can have gaps. Other checkouts can continue.

The turn id is in the commit subject. A second call for the same turn returns the first checkpoint with `created: false` and writes nothing. `n` is the highest `n` of the session plus one.

`listCheckpoints` answers the checkpoints of a session by `n`. `checkpointDiff` answers the changed files (path, status, added and removed lines) and the unified patch between two refs, from plain `git diff` without renames. `removeCheckpoints` deletes the refs of a session.

### Branch diff and restore

`BranchDiff.ts` shows what a branch changed since its base. The base is `git config branch.<name>.base` (the recorded base), then the default branch. When none resolves, it fails with `base_missing`. The diff runs from the merge base of that ref and the branch tip. `branchDiff` reads `--name-status` and `--numstat` only: it lists at most 500 files, and the rest are counted in `omitted` with `truncated: true`. `branchFileDiff` reads the patch of one file on demand and cuts it at a line boundary beyond 1 MB (`truncated`). A long list of paths goes to git in batches of about 24,000 characters (`batchPathspecs`), so the command line stays short on Windows.

`CheckpointRestore.ts` puts the files changed between two checkpoints back to their state in the first one. It is all or nothing: a file that changed after the second checkpoint and is in the range gives `{ conflicts }` and nothing is written. A temporary index does the work, so the real index, HEAD and branches stay as they are. `dryRun` only checks. The host uses it for the undo of a turn (docs/CHANGES.md). A session that is not in a workspace cannot undo: it is refused with `task_folder_required` (HTTP 409).

## How worktrees are found

Git is the first source; when git cannot be run, the files of the repository are the second (see "No git" below). The code is in `packages/project-git/src/WorktreeScan.ts` (the facts), `packages/project-git/src/WorktreeFiles.ts` (the files fallback), `packages/project-git/src/WorktreeScanState.ts` and `packages/project-git/src/WorktreeScanner.ts` (the cache), and the service in `packages/sessions` only reads the result.

- **Commands.** One call finds the repository: `git rev-parse --path-format=absolute --git-common-dir --show-toplevel`. A bare repository has no top level, so git fails that call and the common dir is asked alone; a git older than 2.31 is asked without `--path-format` and the answer is resolved. One call lists the worktrees: `git worktree list --porcelain -z`. A git older than 2.36 rejects `-z`, and the line form is read. A path is never trimmed. Every git child gets `windowsHide: true`, no `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR` or `GIT_INDEX_FILE`, a time limit and an output limit. `safe.bareRepository` is not set: a bare repository is read on purpose.
- **Finding git.** The managed engine starts with no `PATH`, so `runGit` (`project-git/src/Git.ts`) does not run a bare `git`. It looks the absolute path up once (`locateGit`) and caches it (a miss is kept for 15 seconds). Order: `PATH` of the process; on Windows `%ProgramFiles%\Git\cmd\git.exe`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%\Programs\Git\cmd\git.exe`, `C:\Program Files\Git\cmd\git.exe`, then the Machine and User `PATH` of the registry (`reg query`, only when the folders fail); on other systems `/usr/bin/git`, `/usr/local/bin/git`, `/opt/homebrew/bin/git`. The folder of a git found outside `PATH` is added to the `PATH` of the git child. No git at all is a `GitError` with the code `git_not_found` (`GitErrorCode.NotFound`), apart from a timeout (`timedOut`).
- **Honest warnings.** A repo read from its `.git` files stores the warning `git could not be run: git not found` or `git could not be run: git timed out`. A repo stored that way (`detected.probe: "marker"`) is probed with git again once per run, on the next `projects.get` or `projects.repos.list`; when git answers, the row is stored again and the warning is gone.
- **No git.** When git is not found, times out or fails (not a refusal such as "dubious ownership"), `scanWorktrees` reads the worktrees from the files (`listWorktreesFromFiles`): the `.git` folder or `.git` file, `commondir`, `config`, `HEAD` with loose refs and `packed-refs`, and one entry for each folder of `<commondir>/worktrees` (`gitdir`, `locked`). It gives the same list as `git worktree list --porcelain -z` for branches, detached heads, locked and prunable worktrees, a bare repository and a start inside a linked worktree. A repository with the reftable format has no head (null). The scan has `source: "files"` and `gitProblem`; the list is never empty and `discoverExternal` adds the warning `repo <name>: worktrees read from files (git could not be run: <reason>)`. A scan from files is not kept by its fingerprint, so git is tried again at the next scan; after "not found" git is not tried for 15 seconds and after a timeout for 60 seconds, so a slow git does not cost 20 seconds each time. The app shows the warnings as one line under the other worktrees.
- **Root.** The scan starts from the stored `detected.gitRoot`. A linked worktree or a subfolder gives the same answer, because the repository is keyed by its git common dir. When the stored root fails (the folder was moved or deleted), the repo folder is probed once more and the new root is stored.
- **Main checkout.** It is the first record git prints, not the folder the project points at. A project folder that is a linked worktree shows the real main checkout and the other worktrees. The main checkout is hidden only when it is the repo's own folder. A git dir listed as main is repaired to the folder above `.git`.
- **One key function.** `normalizePath` (`project-git/src/Git.ts`) makes the key: absolute, forward slashes, no trailing separator, lower case on Windows. Two spellings that resolve to one folder (a junction, a symbolic link, an 8.3 name) are one worktree (`samePath`). A key is compared and never stored; a row keeps git's spelling. Two records with one key give one row, and the one whose folder exists wins.
- **Managed or external.** A worktree is managed when git lists it and it is at `workspaces/<name>/<repo>` or deeper. Every other listed worktree is external and read-only: outside folders, `<repo>/.claude/worktrees/`, a worktree made by hand at `workspaces/<name>`. A folder in `workspaces/` that git does not list is shown as a plain folder; it is not read as a worktree and git status is not run in it.
- **Bare.** A bare repository is recorded as a folder repo. The service scans folder repos too, and accepts the result only when the git common dir is the folder or is inside it (`bare.git`, or a root whose `.git` file points to `./.bare`). A plain folder lists nothing.
- **Missing folders.** The scan checks each linked worktree folder (8 at a time) and marks a missing one `prunable`, on any git version. A scan that lists nothing is a failed scan, never "everything is gone".
- **Refresh.** One scan per repository runs at a time; concurrent calls share it. A scan is fresh for 2 seconds. After that, a fingerprint of `<commonDir>/HEAD`, the branch tip it names, `packed-refs`, and `worktrees/*/{HEAD,gitdir,locked}` and each worktree folder is compared, and git runs only when it changed. The lifecycle (`idle`, `scanning`, `fresh`, `stale`, `failed`) is one transition table in `packages/project-git/src/WorktreeScanState.ts`; a failed scan keeps the last good result and the call answers with it and a warning.
- **Outside changes.** After `projects.workspaces.list` the host watches the git admin folders of the repositories it read (the common dir, `worktrees` and each entry) with a 125 ms debounce, and checks the fingerprint for what a file event cannot see (a folder deleted by hand) after 2 seconds, then after 4, 8 and so on up to 60 seconds while nothing changes (a change or a new request resets the wait). A change marks the scans old and publishes `project.worktrees_changed` (`{ project_id }`), at most once per project per 500 ms; the app refreshes through `useBusInvalidation`. A repository nobody asked about for 5 minutes is dropped, and the check stops when none is left.

## Workspaces and external worktrees

A workspace is a git worktree with its own branch. An agent works there and does not touch the main checkout. A workspace is a folder, `<project>/workspaces/<name>/`. It holds one worktree for each git repo of the project, at `<name>/<repo>/`.

An external worktree is a git worktree that another tool made. Examples are `git worktree add`, Orca and a script. It is outside `<project>/workspaces/`. The service lists it from `git worktree list` and does not own it. The result field `external` holds these worktrees (see "External worktrees" above).

In the app, the Workspaces tab of the right sidebar shows the workspaces first. Under them, the section "Other worktrees" ("Made outside the app. Read-only.") shows each external worktree as a read-only row: the repo, the branch (or "detached HEAD"), the path and an `external` badge. A main, bare, locked or prunable worktree has a `main`, `bare`, `locked` or `prunable` badge too. These rows have no Remove button. The app does not adopt or remove an external worktree. When a project has no workspace and no external worktree, the tab explains the word: "No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout."

To make a workspace, use New in the Workspaces tab, `agha projects workspaces create <project> <name>`, or `projects.workspaces.create`. To remove one, use Remove in the tab, `agha projects workspaces rm <project> <name>`, or `projects.workspaces.remove`. The guards on `remove` apply to all three.

No table stores a workspace. The state is the folders on disk and `git worktree list` of each repo. `session_projects.workspace` names the workspace of a session. The table `task_lineage` records which parent made a child workspace.

## Methods

All are REST methods under `/api/v1/harness` (not the model-call kinds), generated into the client SDK (`sdk.projects.*`) and checked in `docs/specs/PROTOCOL_CATALOGUE.md`; the full schemas are in `docs/PROTOCOL.md` and the catalogue. `{project_id}` is the id or the slug. Read methods need `projects:read`, the others `projects:write` except `projects.orchestrator.ensure`, which uses `sessions:write`; the access policy then decides per project (`project_not_found` for one the caller may not view, `project_forbidden` for one that may be viewed and not changed). Defined in `packages/protocol/src/methods/Projects.ts`, served by `packages/host/src/methods/Projects.ts` and `apps/agent-harness-api/src/Projects.ts`.

| Method | Verb and path | Scope | Errors (besides the two above) |
|---|---|---|---|
| `projects.create` | `POST /projects` | write | `project_path_invalid`, `project_repo_duplicate` |
| `projects.orchestrator.ensure` | `POST /projects/{project_id}/orchestrator` | `sessions:write` | `project_conflict`, `agent_not_found`, `agent_unresolved`, `session_settings_forbidden`, `session_being_made` |
| `projects.add` | `POST /projects/add` | write | `project_path_invalid` |
| `projects.get` | `GET /projects/{project_id}` | read | |
| `projects.list` | `GET /projects` | read | |
| `projects.summaries` | `GET /project-summaries` | read | |
| `projects.folders.shared` | `GET /projects/folders/shared` | read | |
| `projects.update` | `PATCH /projects/{project_id}` | write | `project_conflict` |
| `projects.remove` | `DELETE /projects/{project_id}` | write | |
| `projects.repos.list` | `GET /projects/{project_id}/repos` | read | |
| `projects.repos.add` | `POST /projects/{project_id}/repos` | write | `project_path_invalid`, `project_url_invalid`, `project_clone_failed`, `project_repo_duplicate` |
| `projects.repos.inspect` | `POST /projects/{project_id}/repos/inspect` | write | `project_path_invalid` |
| `projects.repos.remove` | `DELETE /projects/{project_id}/repos/{repo_id}` | write | `project_repo_not_found`, `project_repo_dirty` |
| `projects.repos.redetect` | `POST /projects/{project_id}/repos/{repo_id}/redetect` | write | `project_repo_not_found`, `project_path_invalid` |
| `projects.people.list` | `GET /projects/{project_id}/people` | read | |
| `projects.people.add` | `POST /projects/{project_id}/people` | write | `project_owner_required` |
| `projects.people.remove` | `DELETE /projects/{project_id}/people/{person}` | write | `project_owner_required` |
| `projects.workspaces.create` | `POST /projects/{project_id}/workspaces` | write | `project_repo_not_found`, `workspace_name_invalid`, `path_too_long`, `base_missing`; input `shared_directories`; result `warnings` and `setup` per repo |
| `projects.workspaces.setup_approve` | `POST /projects/{project_id}/workspaces/setup/approve` | write | `project_not_found`, `project_forbidden`, `project_repo_not_found`; input `repo`, `command`; result `{ repo, hash }` |
| `projects.workspaces.list` | `GET /projects/{project_id}/workspaces` | read | |
| `projects.workspaces.recreate` | `POST /projects/{project_id}/workspaces/{name}/recreate` | write | `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found`, `path_too_long` |
| `sessions.project.unbind` | `DELETE /sessions/{session_id}/project` | `sessions:write` | `session_not_found` |
| `projects.workspaces.lineage` | `GET /projects/{project_id}/workspaces/lineage` | read | |
| `projects.workspaces.status` | `GET /projects/{project_id}/workspaces/status` | read | `project_not_found`, `workspace_name_invalid`, `worktree_not_found` |
| `projects.workspaces.remove` | `DELETE /projects/{project_id}/workspaces/{name}` | write (answers the branch outcome per repo) | `workspace_name_invalid`, `worktree_not_found`, `worktree_dirty`, `worktree_unmerged`, `worktree_at_risk`, `protected_path`, `worktree_in_use` |

`projects.update` takes `expected_updated_at` (another write since then is `project_conflict`) and `kind` (null removes a pin). `projects.repos.add` takes exactly one of `path` and `url`, and an optional `name`. `projects.repos.inspect` takes a `path` and returns its canonical requested folder, kind, name, Git root and branch, plus `already_linked`; it is read-only and requires the same project admin access as Add. A subfolder keeps its own canonical path even when Git reports a higher root. The result contains no remote details. The app's project Add folder form offers the folders other projects share (`projects.folders.shared`) as a picker that fills the path. `projects.people.add` takes `person` and an optional `role`. The error `project_slug_taken` and the hook refusal `worktree_hook_refused` are also in the wire error list. A host with no project store answers 501. `sessions.create` (`project`, `workspace`) and `sessions.project.get` belong to the sessions methods (see "Binding to sessions").

### Shared folders

`projects.folders.shared` answers with every folder that is a repo of two or more projects the caller may view, each with those projects (`{ path, projects: [{ id, name }] }`). A folder counts once per project (distinct project ids), and two paths are the same place by the rule the file tools use (case-insensitive on Windows, any separator, no trailing separator); `path` is the first spelling seen. Only projects' repos count: the folders of the library (`workspace.folders.*`) and of a chat's list (`session.folders.*`) are not offered. `exclude_project_id` leaves out every folder that project already holds, so a picker for that project lists only what it could still add. The app's picker that uses it is not built yet.

## CLI

`agha projects ...` (`apps/agent-harness-cli/src/commands/Projects.ts`; all need a server, see `docs/CLI.md`). `<project>` is an id or a slug.

| Command | Does |
|---|---|
| `projects create <name> [--repo <path>]...` | make a project, with the given existing folders as repos |
| `projects add <path>` | a project named for the folder, with it as its one repo |
| `projects ls` | the projects you may view, oldest first |
| `projects show <project>` | one project with its repos |
| `projects update <project> [--name <name>] [--kind <kind>]` | rename, or pin the kind (`folder`, `coding`, or `auto` to remove the pin); reads first, so a newer copy is `project_conflict` |
| `projects rm <project> [--yes]` | remove the project and its own folder (linked repos stay) |
| `projects repos ls <project>` | the repos |
| `projects folders shared [--exclude <project>]` | the folders two or more projects share, with those projects |
| `projects repos add <project> [path-or-url] [--name <name>] [--clone <url>]` | link a folder or clone a url (`https://`, `ssh://`, `user@host:path`, or `--clone`); exactly one |
| `projects repos rm <project> <repo> [--force]` | take a repo out (a dirty clone only with `--force`) |
| `projects repos redetect <project> <repo>` | probe a repo again |
| `projects people ls <project>` | the people with a role |
| `projects people add <project> <person> [--role <role>]` | give or change a role (`owner`, `editor`, `viewer`; default `viewer`) |
| `projects people rm <project> <person>` | take a person off |
| `projects workspaces create <project> <name> [--repo <repo>]... [--branch <b>] [--base <ref>] [--no-folders] [--share <dir>]... [--parent <kind:id>] [--origin <origin>] [--setup <cmd>]` | make a workspace |
| `projects workspaces ls <project>` | the workspaces, with their repos and dirty flags |
| `projects workspaces setup approve <project> <repo> <command...>` | approve a setup command for a repo |
| `projects workspaces recreate <project> <name>` | bring back a missing workspace |
| `projects workspaces lineage <project>` | the lineage rows: child, parent, origin, who asked, when |
| `projects workspaces status <project> [name] [--refresh]` | the git state of the workspaces: branch, head, dirty count, ahead and behind the base |
| `projects workspaces rm <project> <name> [--force]` | remove a workspace |
| `sessions project unbind <session>` | clear the workspace of a session; it works in the project root |

## App and demo

The app has a Projects tab in the settings screen (`apps/agent-harness-app/src/features/settings/ProjectsTab.tsx`, helpers in `Projects.ts` beside it; `docs/APP.md`). It lists the projects with their kind, expands each to show its repos (kind, branch, the remotes and the forge of each), and offers: New project (a name and an optional folder), Add a project from a folder (with a folder picker where the shell has one), add a repo by folder to a project, redetect a repo, remove a repo and remove a project. Linked folders stay where they are. A folder path pasted or sent in the composer of a project's chat is linked as a repo of that project, with a notice and Undo (docs/FILES.md, "Folders named in the composer"). A host with no project store answers 501 and the tab says so. The sidebar's project selector row has a Settings button that opens a modal for the selected project (`features/sidebar/ProjectSettingsDialog.tsx`): rename and pin the kind (`projects.update`), the repos as in the tab, and the people with a role (`projects.people.*`).

The `/projects` route is a management page (docs/APP.md, "Projects page"): search, filters, a table or a grid with each project's folders, chats and last activity, and Open, Settings and Remove; it reads `projects.list` and `projects.summaries`.

The demo backend (`apps/agent-harness-app/src/demo/Projects.ts`) serves the same methods in memory, with the host's refusals (a path that is not absolute, a whole drive, a folder of keys, a path the project holds already) and no folder looked at; what git would say about a path is decided by its name. Its projects base is `C:\Demo\projects`. The shell rail has Chats and Projects controls: Projects shows the selected project's sessions and agents with a project selector, while New session uses that project (`docs/APP.md`, "Sessions"). The demo binds a session on `sessions.create` with `project` and answers `sessions.list` with `project_id` and `sessions.project.get`.

## Live project refresh

Project and membership changes flow through the app's central event bridge. Deletion refreshes projects, sessions/root membership, the session tree and issues. An unchanged binding, missing unbind, missing removal or losing compare-and-set emits no change fact. Navigation reconciles refreshed current data rather than treating an old fact as an instruction to open a session.

Adding, re-roling or removing a person publishes `project.people_changed` (with the project's tenant), and adding, updating or removing a repo publishes `project.updated`, in the same transaction as the change (`docs/EVENT_BUS.md`).

## Session access by project role

Off by default: a session is its owner's (`OwnerOnly`). With the deployment setting `access.project_roles` on (`HostOptions.projectRoles`), the host mounts the `ProjectTeam` policy and a project's roles also decide who may use the sessions bound to it (`session_projects`):

| Project role | View | Run (send, steer, queue) | Admin (archive, delete, settings) |
|---|---|---|---|
| viewer | yes | no | no |
| editor | yes | yes | no |
| owner | yes | yes | yes |
| not in the project | no | no | no |

The session's own owner keeps every right. An unbound session stays owner-only whatever the roles. A sub-agent's session is read by whoever reads its root (View only, up to 16 levels). Deleting a bound session publishes `session.deleted` with its `project_id`, so the members of that project (under this policy) get the tombstone as well as the owner; an unbound session's tombstone is the owner's only ([EVENT_BUS.md](EVENT_BUS.md)). A person who may not view a session gets `session_not_found`, never `session_forbidden`; one who may view but not run gets `session_forbidden`. The roles are read from the project's people and its owner and kept for 2 seconds in the host (`ProjectRoleIndex`; the host drops them at once when it changes people or projects itself). Adding, re-roling or removing a person (`project.people_changed`) and binding or unbinding a session (`session.project_changed`) refresh the app's sessions and tree. The app shows a short owner label on a sidebar session row whose owner is not the current person (`meta.whoami`). See `docs/AUTH.md` ("Session access by project role") for the policy and resolver.

## Transactional rename receipts (Wave 11A)

`ProjectService.rename` is a Harness-owned service operation exported through
`@agent-harness/sessions/services`. Its `RenameProjectInput` and
`ProjectRenameReceipt` types are exported by `@agent-harness/sessions`.
The host supplies the authenticated `AiCaller` and trusted tenant in service
options. Commands supply only a name, operation ID and expected `updatedAt`.
No remote user/principal mapping is inferred from those fields.

This path does no folder, pin-file, git, upload or network work. The transaction
owner supplies one unit per request or a borrowed generation callback; commands
run sequentially and its owner commits or rolls back before returning success.
`transactionCapabilities()` declares `ownership` (`owned` or `borrowed`) and
transactional `afterCommit` support. Borrowed facades forward safe metadata and
retain their guarded settlement getters. The service never reads those getters.
Missing receipt/capability support and autocommit units fail closed. Lazy units
forward the metadata after their actual unit opens. Name length is bounded at 200 characters; operation IDs accept
1–128 ASCII letters/digits plus `.`, `_`, `:` and `-` after the first character.

The service resolves the project inside its configured tenant, locks it, and
then applies the existing view/admin policy with current project people. A
viewer cannot rename. Editor/owner rights follow the existing project policy.
Membership service authorization and membership repository writes take the same
project-row lock, so revocation and protected renames serialize. PostgreSQL uses
a row lock; local SQLite/libSQL keep their existing serialized connection lease
and write transaction. No nested unit is acquired. Existing session-role rules
remain separate from project metadata rights.

| State/event | Result |
| --- | --- |
| Authorized new key, matching revision | CAS name and monotonically advance `updatedAt`; persist receipt and `ProjectUpdated` event in one savepoint |
| Authorized matching retry | Return the original name, revision and event ID, even after later edits; append and wake nothing |
| No view/admin permission, including after revocation | Refuse before receipt lookup |
| Stale revision | `project_conflict` with the authorized `latestUpdatedAt` for refetch |
| Changed payload or expired key | `project_conflict`; no mutation |
| Receipt/event write failure | Roll back the command savepoint, including if its caller catches the error |
| Outer unit commit | Existing transactional event log becomes durable; after-commit wake runs |
| Outer unit rollback | No rename, receipt, event or wake survives |

`project_rename_receipts` keys bind tenant, project, caller ID, caller kind and
operation ID. SHA-256 fingerprints include the original name (before trimming)
and expected revision as well as that scope and operation kind. The existing
rename slice accepts a matching authorized retry at exactly seven days and rejects
it one millisecond later, using the unit clock. This privacy change does not alter
that existing retry behavior. A separate receipt
retention policy has not been agreed. Receipts stay intact while the project
exists: no timed purge, lazy compaction or payload redaction is introduced.
Any future retention change must preserve the agreed retry/replay guarantees
rather than silently resetting operation identity or changing saved results.
Project deletion removes all its receipt rows in the same unit; rollback restores
them. It does not erase durable bus events, which retain their
existing bus replay/retention policy. Actor identity and client operation ID stay
in the private receipt and are omitted from new project rename event payloads.
For previously stored rename events, public read/live/replay paths remove only
`actor_id`, `actor_kind` and `operation_id` from host-sourced `ProjectUpdated`
facts after current authorization. Stored events, unrelated fields/events and
permission checks remain unchanged. `tests/host/ProjectEventPrivacy.test.ts`
covers viewer/owner projection and revocation without a server or database.
Receipts
contain no project filesystem path and are provisional until outer commit. The
event ID correlates the mutation; it is not a scoped replay cursor.

The implementation is in the existing sessions project service and MikroORM
project repository. The additive table is registered with `PROJECTS_ENTITIES`;
existing provider schema setup creates missing tables, with historical migrations
unchanged. No migration or database operation was executed during implementation.
Tests authored in `packages/storage/tests/ProjectRenames.test.ts` target disposable
local libSQL and SQLite stores. Their Windows cleanup uses the existing asynchronous
`HarnessSessions.test.ts` GC/retry pattern after each test, allowing native handles
to finish closing. `packages/storage/tests/Savepoints.test.ts` covers busy abandonment
and cleanup failures with fake managers: no new lease or vanished-savepoint rollback
may mask the primary error. Tests and typechecks remain unexecuted in this
implementation session. Astra owns verification, including PostgreSQL row-lock
races, prior-schema upgrades, provider lock failures and crash/reopen recovery.

This service slice does not add a protocol, HTTP, SDK or UI route, or alter the
legacy `update` method. Host transport admission and receipt envelopes are the
next integration step. Shared reusable data/file package placement, scoped
ordered replay/snapshot cursors, other record commands, file recovery and
receipt/file retention policies remain Wave 11A work. No shared-data package dependency
is needed for this Harness-owned rename path.
