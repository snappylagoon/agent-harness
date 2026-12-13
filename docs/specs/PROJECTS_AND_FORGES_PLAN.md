Status: built, phases P1 to P5 (2026-12-09): the base. Projects of one or many repos with a folder of their own, kinds (`coding` or `folder`), git detection and forge recognition by host name only, binding to sessions, task folders and worktrees, clone by url, people and access (`project_people`, through `IAccessPolicy`), the app tab and the `agha projects` commands. Not built: forge connectors, issue and PR sync and the software factory ([SOFTWARE_FACTORY_PLAN.md](SOFTWARE_FACTORY_PLAN.md), a later plan). How it works now lives in [../PROJECTS.md](../PROJECTS.md); this plan stays as the record. Follow-up (2026-12-09): adding a folder now always makes its project on the engine (decision 1; the first build had an opt-in box in the app). Deviations: the people table is `project_people` (not `project_members`) and `teamRef` is not used (`owner_id` and `tenant` sit on the project).

# Projects and project types (the base)

## 1. Purpose

A **project** is a named container of one or more **repos**, with a folder of its own that agha manages. A repo is a folder on disk, git or not. A project whose repos include a git repository is a `coding` project; any other is a `folder` project. Sessions, agents and later the software factory attach to the project, not to a single folder. Multi-repo is part of the base from the first phase. This plan reads nothing from a forge.

## 2. What exists today (investigation, 2026-12-09)

| Need | Today |
|---|---|
| Add a folder | `workspace.folders.add` stores `{path, access}` in one global JSON file. No inspection. The list is not per project and not in the database (`packages/host/src/methods/WorkspaceFolders.ts:32`, `packages/agent/src/tools/WorkspaceFolders.ts`). |
| Project or type entity | None. "Project" only means a scope for agent definitions (`docs/AGENTS.md`). The nearest type table is `session_types` (`packages/storage/src/orm/mikro/EntitiesCore.ts:31`). |
| Git detection | None. The only git code is `runGit` in `packages/plugin-marketplace/src/Store.ts:109` (shells out to `git`). No remote-URL parser. |
| Where agha keeps folders | A session folder is `<base>/<session id>` under the workspaces base (option, `AGENT_HARNESS_WORKSPACES_DIR`, else `workspaces` in the working directory); `sessionWorkspaces({override})` takes a function that no session setting feeds yet (docs/PLUGINS.md:221). |
| Access outside the session folder | Extra folders with `ask` or `full` access, global for every session; the path guard refuses `..` and links out as `outside_root` (docs/PLUGINS.md:225). |
| CLI harness cwd | A per-harness option, not per session (`packages/plugin-harnesses/src/Cli.ts:42`). Claude Code resume needs the same absolute cwd. |
| Ownership and access | Sessions carry `tenant`, `owner_id` and `team_ref`; an `IAccessPolicy` port exists, default `OwnerOnly` (docs/AGENT_SESSIONS.md). |
| Schema changes | `createSchema` only adds missing tables, never columns (`packages/storage/src/orm/mikro/Storage.ts:57`). New state needs new tables. |
| Hooks | `CwdChanged`, `DirectoryAdded`, `WorktreeCreate`, `WorktreeRemove` are reserved (docs/HOOKS.md). |

`.git` is on the secret-name list of the folder validator, so the repo root is the folder to add, not `.git`.

## 3. Prior art (cloned under `references/`, gitignored)

| | t3code (pingdotgg) | Orca (stablyai) |
|---|---|---|
| Project | A folder with scripts and extra tracked folders; no kind; unique active `workspaceRoot` | `Repo` with `kind: git or folder`; a `Project` with ordered members (git or folder); standalone projects |
| Multi-repo | Tracked folders only | A multi-repo checkout is a **TaskFolder**: one folder holding one worktree per member |
| Git | Shells out to `git` behind a `VcsDriver` (`detectRepository`, worktree list `--porcelain`, cached) | Shells out; tri-state probe (`repo`, `not-repo`, `indeterminate`), 15 s timeout, `.git` marker scan only when indeterminate; four-key dedupe |
| Binding | A thread stores `worktree_path` and `branch`; the agent cwd is the worktree or the project root | Worktree id `repoId::path`; terminals and agents bind to it; setup hooks on create |

Neither has a typed "coding project"; the kind is ours. Take: Orca's ordered members and TaskFolder, the tri-state probe, the dedupe, the explicit kind, worktree binding, setup hooks and the removal guards.

## 4. Design

### 4.1 The project folder

agha manages one folder per project, under a **projects base** (new: the host option `projects`, the environment variable `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory, the same ladder as the workspaces base):

```
<projects base>/<slug>/
  workspaces/<name>/<repo-name>/   one task folder per piece of work: one git worktree per repo
  repos/<repo-name>/               clones agha made (`projects.repos.add` with a url); a linked repo stays where it is
  scratch/                         notes and files for the project, readable by its sessions
```

The folder is created when the project is, and `slug` is stable (a rename changes the name, not the slug). The database is the one source of truth for what the project is; the folder holds only working files, so it can be deleted and rebuilt, and the manifest never disagrees with the database. A repo is either **linked** (an existing folder on disk, never moved or deleted by agha) or **cloned** into `repos/`. A repo needs no clone in the base: P1 links; clone by url is P5.

### 4.2 Data (new tables only)

- `projects`: `id`, `tenant`, `owner_id` (nullable), `name`, `slug`, `kind`, `root_path` (the project folder), `created_at`, `updated_at`. Unique on `(tenant, slug)`.
- `project_repos`: `project_id`, `id`, `name` (unique in the project, the folder name inside a task folder), `path`, `source` (`linked` or `cloned`), `kind` (`git` or `folder`), `position`, `detected` (typed json: git root, current and default branch, remotes with the recognized forge id or null), `created_at`. Unique on `(project_id, name)`. A path may belong to two projects: a warning, not an error (open point 2).
- The project `kind` is `coding` when any repo is `git`, else `folder`; it is stored, recomputed on every change to the repos, and the user can pin it.
- `session_projects` (P3): `session_id`, `project_id`, `workspace` (the task folder or null for the project folder); no FK, like `session_agents`. The factory plan adds its own tables for issues.
- The table of people is **not** named `project_members` (the repos are the members): a later table is `project_people` (4.7).

Wire strings (kinds, repo sources, error codes, scopes) live in shared constants in `core`, per AGENTS.md.

### 4.3 Registry (kernel)

One new registry key, `projectTypes`, copied from `harnesses` and `providers` (`packages/kernel/src/Services.ts`, `Entries.ts`): entry `{ detect(path) -> match or null }`, run per repo. The `coding` entry runs the git probe. No connectors in this plan.

### 4.4 Creating a project and adding repos

`projects.create(name, repos?)` makes the row and the folder; `projects.repos.add(project, path, name?)` adds a repo:
1. Validate the path as the folder validator does (absolute, exists, not a drive root).
2. Probe git (server side; paths are on the engine's machine): `git rev-parse --is-inside-work-tree --show-toplevel --git-common-dir`, tri-state, timeout, `safe.directory` reported as an error. Marker scan only on `indeterminate`.
3. Dedupe inside the project on path, git toplevel, realpath and linked worktree to a repo it already holds.
4. Read remotes (`origin` first) and parse scp, ssh and https URLs into host, owner and repo. Recognize the forge from the host (`github`, `gitlab`, `bitbucket`, or null, self-hosted included). Pure parsing: no network call and no credential; stored as metadata for the factory plan.
5. Store the repo as `git` with `detected`, or `folder`; recompute the project kind; register the path as a workspace folder, so the file tools reach it.

Also `projects.repos.remove`, `projects.repos.redetect` (a `folder` repo that became git), `projects.get/list/update/remove`. `projects.add(path)`, a one-call form, creates a project named for the folder with that one repo, so the single-folder case stays one step. Removing a project never deletes a linked repo.

### 4.5 Binding to sessions and agents

- `sessions.create` takes an optional project and optional workspace; `session_projects` records them.
- A session on a project works in the project folder, or in a task folder `workspaces/<name>/`. Its repos are reachable: the base feeds `sessionWorkspaces` with the chosen folder, and the project's linked repos are added to the session's reachable folders with the access the owner set (`ask` by default). The file tools' path guard is unchanged.
- The CLI harness cwd is resolved per turn from the same folder.
- A per-turn project piece (name, kind, repos with branch and remotes, the active task folder) through `TurnNote`, so the cache is not busted.

### 4.6 Worktree and task-folder primitive

`projects.workspaces.create/list/remove`: a task folder holds one `git worktree add` per git repo (a chosen subset, default all), on a branch named for the work, under `workspaces/<name>/<repo-name>/`; a `folder` repo is linked in as a symlink, or left out by choice. Creation is idempotent and runs an optional setup hook per repo. Removal has guards (uncommitted files, unmerged branch, a session working in it) and emits `WorktreeRemove`; creation emits `WorktreeCreate`. It is a primitive: nothing here decides when a task folder is made; the factory plan does. With one repo it is a plain worktree.

### 4.7 One user now, several people later

Single user today, and nothing blocks several people:
- `owner_id` and `tenant` are on the project from the first migration, and access goes through the existing `IAccessPolicy` port (default `OwnerOnly`); a project check is added to the port, not scattered through the methods.
- `team_ref` is **not used** and not on the project. Sharing is added later as a `project_people` table (`project_id`, `person`, `role`) and a policy that reads it, with no change to `projects`, so no column is needed.
- Project paths are the engine's, so several people on one engine see the same folders; per-person clones are a later `source` value.
- Concurrency: every write method names the project and the writes are single-row or one transaction; an `updated_at` check (compare-and-set on update) is in P1 so a second writer gets `project_conflict` rather than a silent overwrite.
- Task folders and sessions already have `owner_id`, so two people can work in two task folders of one project at once.

### 4.8 Surfaces

Methods `projects.*` in `packages/protocol` under `/api/v1/harness` (not the model-call kinds table). Server routes, SDK, OpenAPI and docs derive from the declaration. Hand-written: the scopes, the host method, the API binding, the CLI group, the app screen, the demo backend. The files to touch follow the jobs trace: `methods/Projects.ts`, `methods/index.ts`, `Scopes.ts`, a record, port and repository, the mikro entities and unit of work, a service, `host/src/methods/Projects.ts`, `Host.ts`, `Bindings.ts`, `commands/Projects.ts`, and the docs and tests that check them (`tests/protocol/Registry.test.ts` against PROTOCOL_CATALOGUE.md, CLI rows, `docs:check`).

## 5. Phases

| Phase | Scope | Acceptance |
|---|---|---|
| P1 | The projects base option, `projects` and `project_repos` tables, `projectTypes` registry, git probe, remote parser with forge recognition, `projects.create/add/get/list/update/remove` and `projects.repos.*` (linked repos), the project folder, compare-and-set on update, CLI and API | A project with one git repo and one plain folder is `coding`; a project of only plain folders is `folder`; URL forms, probe outcomes, dedupe, kind recompute and a conflicting update are covered by table tests; the folder is created and a removal keeps the linked repos |
| P2 | The app screen, the demo backend, the folder registration, docs | A user creates a project in the app, adds two repos and sees each repo's kind, branch and remotes (built: Projects tab, demo backend, "Also keep it as a project" in Add folder) |
| P3 | `session_projects`, folder and harness cwd binding, reachable repos, the project context piece | A session on a two-repo project runs its tools in the project folder and reads both repos |
| P4 | The task-folder and worktree primitive and its hooks | A task folder with a worktree per repo is created, listed and removed safely, with the guards covered by tests |
| P5 | Clone by url into `repos/`; `project_people` and a project access policy (only when sharing is wanted) | A repo is cloned into the project folder; a second person can open the project |

## 6. Tests

Follow AGENTS.md: one behaviour per test, tables for cases of one rule (URL forms, probe outcomes, dedupe keys, kind recompute), no repeated assertions, shared constants imported, and `bun run test:guards` green. Temporary git repository fixtures (one and two repos) serve the probe, binding and worktree tests.

## 7. Risks and unknowns

- A compiled binary running `git` is not verified (docs/COMPILED_BUILD.md); the probe needs `git` on the PATH. Decide a fallback (marker scan only) if it is missing.
- Remote host: the app cannot browse the engine's filesystem to pick a folder; the add takes a path string as today.
- Windows: worktrees and symlinks into a task folder need long-path and symlink rights; a `folder` repo may need a copy or a junction instead.
- Several repos give several `safe.directory` and credential setups; each repo reports its own probe error.
- Not investigated: the SDK_CLI_API_UI plan details, and the Orca SSH and runtime-host code.

## 8. Open points

- Where is the projects base by default for the desktop app: beside the workspaces base, or in the user's documents?
- May one path belong to two projects (the plan says warn, allow)?
- What happens when a linked repo is moved on disk: a `repos.relink`, or the repo is marked missing?
- Does the existing global folders list stay as it is, or become the folders of a built-in "no project" project?

## 9. Decisions (owner, 2026-12-09)

1. Adding a folder always creates a project: `coding` with git, `folder` without. A folder can be upgraded later. (Built; also when git cannot run: the repo is read from its `.git` files, `detected.probe` is `marker`.)
2. This plan is the base only. Forge connectors, issue and PR sync, credentials and the factory are in [SOFTWARE_FACTORY_PLAN.md](SOFTWARE_FACTORY_PLAN.md), built after this plan.
3. Multi-repo from the first phase: a project holds one or many repos.
4. agha has a dedicated folder per project under a projects base.
5. One user for now; `teamRef` is left out of the model on purpose, and sharing comes later without changing `projects`.
6. The how-it-works text moves to `docs/` as each phase is built.
