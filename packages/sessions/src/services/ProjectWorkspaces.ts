/**
 * Task folders of a project (docs/PROJECTS.md, "Task folders and worktrees"): `<project>/workspaces/<name>/` holds one git
 * worktree per git repo (`<name>/<repo-name>/`) and a link to each folder repo. Nothing is stored: the folders on disk and
 * `git worktree list` are the state, and `session_projects.workspace` names the folder a session works in.
 *
 * `create` is idempotent and makes only what is missing; when a repo fails it undoes only what that call made and names the failed repo; `remove` refuses a dirty folder, an unmerged branch and a folder a live
 * session works in (`force` overrides the first two, never the third). `remove` deletes a branch only when it is proven merged
 * (`deleteBranchIfMerged`) and returns one outcome per repo: deleted, or kept with a reason (even with `force`). Git is run through the injected runner. A setup command is never run here:
 * the result says if its hash is approved (`approved`), needs approval, or is refused (see `SetupApprovals`).
 *
 * Locks: a keyed lock per `<project id>/<name>` runs `create` and `remove` of one folder one after another (a second parallel
 * `create` finds the worktrees of the first; a second parallel `remove` finds the folder gone and does nothing). A keyed lock
 * per repo path runs the `git worktree add` and `remove` calls of one repo one after another. Locks are released on error.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { HookDispatcher } from "@agent-harness/agent";
import { AiErrorCode, ProjectRepoKind, systemClock, TaskFolderErrorReason, TaskFolderPhase } from "@agent-harness/core";
import type { AiCaller, Clock, LineageKind, LineageOrigin } from "@agent-harness/core";
import {
  addWorktree,
  atRiskFiles,
  BaseMissingError,
  branchTip,
  copyWorktreeInclude,
  deleteBranchIfMerged,
  KeyedLock,
  linkFolder,
  linkSharedDirectories,
  isBelow,
  listWorktrees,
  normalizePath,
  GIT_COULD_NOT_RUN,
  ownershipOf,
  preserveDetachedHead,
  probeGitAsync,
  protectedPathReason,
  realKey,
  removeWorktree,
  samePath,
  WORKTREE_PATH_LIMIT_WINDOWS,
  runGit,
  WorktreeOwnership,
  WorktreeScanner,
  sanitizeBranchName,
  unlinkFolder,
  worktreeStatus,
  worktreesByBranch,
} from "@agent-harness/plugin-projects";
import type { BranchDeleteOutcome, GitRunner, IWorktreeScan } from "@agent-harness/plugin-projects";

import { ProjectAction } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { emitWorktreeChange } from "../Hooks";
import type { LineageRecord, Project, ProjectRepo } from "../records";
import { SessionState } from "../records/Session";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { ProjectService } from "./Projects";
import { taskFolderMissing } from "./TaskFolderGuard";
import { pruneWorktrees, recordedBranch } from "./TaskFolderRecreate";
import { readProjectLineage, writeFolderLineage } from "./WorkspaceLineage";
import { setupHash, SetupState } from "./SetupApprovals";
import type { ISetupApprovalStore, WorkspaceSetup } from "./SetupApprovals";
import { reduceTaskFolder, TaskFolderEventKind } from "./TaskFolderState";
import type { TaskFolderEvent } from "./TaskFolderState";

/** What happened to the branch of one repo when the task folder was removed. `name` is null only when no branch is known. */
export type WorkspaceBranchOutcome = { readonly name: string | null } & BranchDeleteOutcome;

/** The result of `remove`: one entry per git repo whose worktree was removed. A no-op remove has no repos. */
export interface WorkspaceRemoved {
  readonly repos: readonly { readonly repo: string; readonly branch: WorkspaceBranchOutcome }[];
}

/** What the service tells its `publish` port. The host maps a kind to its bus event type; sessions does not know the bus. */
export const TaskFolderPublishKind = { Created: "created", Removed: "removed" } as const;
export type TaskFolderPublishKind = (typeof TaskFolderPublishKind)[keyof typeof TaskFolderPublishKind];
/** The payload of a publication: snake_case wire fields, always with `project_id` and `name`. */
export type TaskFolderPublication = {
  readonly project_id: string;
  readonly name: string;
  readonly repos?: readonly string[];
  readonly branches?: Readonly<Record<string, string | null>>;
  readonly phase?: TaskFolderPhase;
};
export type TaskFolderPublish = (kind: TaskFolderPublishKind, data: TaskFolderPublication) => Promise<void>;

export type ProjectWorkspaceServiceOptions = {
  readonly uow: ISessionUnitOfWork;
  readonly access: IAccessPolicy;
  readonly tenant: string;
  /** The service that loads a project and checks access (the same one the project methods use). */
  readonly projects: Pick<ProjectService, "load">;
  readonly clock?: Clock;
  readonly runGit?: GitRunner;
  /** The platform the path limit and the remove retry follow; default the running one. */
  readonly platform?: NodeJS.Platform;
  /** A synchronous wait for the remove retry; default a real wait. */
  readonly sleep?: (ms: number) => void;
  /** The time limit of the at-risk file scan of one repo on remove, in ms; default 8000. */
  readonly atRiskDeadlineMs?: number;
  /** The clock of that scan, in ms; default `Date.now`. */
  readonly atRiskNow?: () => number;
  /** The home folder that is never removed; default the one of the user. */
  readonly home?: string;
  /** The hook dispatcher for `worktree_create` and `worktree_remove`; none: no event. */
  readonly hooks?: HookDispatcher | null;
  /** The approved setup commands. With none, a setup command is refused. */
  readonly approvals?: ISetupApprovalStore | null;
  /**
   * Tells the host a folder was made or removed. It is called after the disk and git work settled (there is no database transaction),
   * never on failure or rollback, and a failure of the port never fails the operation.
   */
  readonly publish?: TaskFolderPublish;
  /** The cache of worktree scans. The host gives one that lives longer than a call; with none, each service scans afresh. */
  readonly scanner?: WorktreeScanner;
};

export type CreateWorkspaceInput = {
  readonly name: string;
  /** Repo names or ids; default all. */
  readonly repos?: readonly string[];
  /** The branch of every worktree; default the name, sanitised. */
  readonly branch?: string;
  /** Internal (not on the wire): the branch per repo name, from `recreate`; it wins over `branch`. */
  readonly branches?: Readonly<Record<string, string>>;
  /** What a new branch starts from; default: the repo default branch, then HEAD. */
  readonly base?: string;
  /** Link the folder repos too (default true). */
  readonly includeFolders?: boolean;
  /** A setup command per repo name, run once in a worktree this call created. */
  readonly hooks?: Readonly<Record<string, string>>;
  /** One setup command for every git repo (a per-repo entry of `hooks` wins). */
  readonly setup?: string;
  /** Who made this folder; with it, one lineage row is written after a successful create. */
  readonly parent?: { readonly kind: LineageKind; readonly id: string };
  /** How the folder came to be, for the lineage row; default manual. */
  readonly origin?: LineageOrigin;
  /** Existing gitignored folders of each repo, linked into every new worktree (a junction on Windows, a symlink elsewhere). */
  readonly sharedDirectories?: readonly string[];
};

const NO_SETUP: WorkspaceSetup = { state: SetupState.None, command: null, hash: null };

export type WorkspaceRepoMode = "worktree" | "linked" | "marker" | "skipped";
export type WorkspaceRepoResult = {
  readonly name: string;
  readonly kind: ProjectRepoKind;
  readonly path: string;
  readonly branch: string | null;
  readonly mode: WorkspaceRepoMode;
  readonly created: boolean;
  /** The ref the new branch started from; null for a link, a reused branch and a worktree that existed. */
  readonly base: string | null;
  /** The setup command of a worktree this call created: none, approved (the app may run it), needs approval, or refused. */
  readonly setup: WorkspaceSetup;
  /** What the `.worktreeinclude` copy and the shared directory links could not do. They never fail the create. */
  readonly warnings: readonly string[];
};
export type WorkspaceCreated = { readonly name: string; readonly path: string; readonly repos: readonly WorkspaceRepoResult[] };

export type WorkspaceRepoState = {
  readonly name: string;
  readonly kind: ProjectRepoKind;
  readonly path: string;
  readonly present: boolean;
  readonly branch: string | null;
  /** Branch to worktree path, from `git worktree list` of the repo. */
  readonly worktrees: Readonly<Record<string, string>>;
  readonly dirty: boolean;
  readonly unmerged: boolean;
};
export type WorkspaceState = {
  readonly name: string;
  readonly path: string;
  readonly repos: readonly WorkspaceRepoState[];
  readonly dirty: boolean;
  readonly unmerged: boolean;
  /** The ids of the sessions bound to this folder that are not closed. */
  readonly sessions: readonly string[];
  /** In-flight phases come from the running task; `ready` and `missing` come from disk (docs/PROJECTS.md, "Lifecycle"). */
  readonly phase: TaskFolderPhase;
};

/** A git worktree of one of the project's repos that is not under `workspaces/<name>/<repo>`: the main checkout (when it is not the repo's own folder), a bare repository, and every worktree made outside the app. */
export type ExternalWorktree = {
  readonly repo: string;
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  /** True for the main worktree of the repository (the first one git lists). */
  readonly main: boolean;
  /** True for a bare repository: it has no files to open. */
  readonly bare: boolean;
};

/** The scan of one project repo: what git lists, and the error of the newest scan when `scan` is the last good one. */
type RepoScan = { readonly scan: IWorktreeScan; readonly error: string | null };

const NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/;

/** The Windows device names, bare or with an extension, in any case: no file or folder may have one. */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A task folder name checked: not empty, no separator, no `..`, not a dot name, no edge space, no Windows device name. */
export function workspaceFolderName(name: string): string {
  if (name.trim() === "" || name !== name.trim() || NAME_FORBIDDEN.test(name) || name.includes("..") || name.startsWith(".") || name.endsWith(".") || WINDOWS_DEVICE_NAME.test(name)) {
    throw new SessionRefused(AiErrorCode.WorkspaceNameInvalid, `'${name}' is not a usable task folder name (no path separators, '..', edge spaces or Windows device names)`);
  }
  return name;
}

/** The error of a failed repo with the repo name in its message; the class and the code stay. */
function namedFailure(error: unknown, repo: string): unknown {
  if (error instanceof Error) {
    try {
      error.message = `task folder: repo '${repo}' failed: ${error.message}`;
    } catch {
      // a frozen message: the error is thrown as it is
    }
    return error;
  }
  return new Error(`task folder: repo '${repo}' failed: ${String(error)}`);
}

/** What `list` reads from the database: the project, its repos and the live sessions by task folder name. */
export type WorkspaceListPlan = { readonly project: Project; readonly repos: readonly ProjectRepo[]; readonly bound: ReadonlyMap<string, readonly string[]> };

export interface SyncWorkspaceRepoResult {
  readonly name: string;
  readonly path: string;
  readonly branch: string;
  readonly base: string;
  readonly before: string;
  readonly after: string;
  readonly updated: boolean;
}

export interface WorkspaceSynced {
  readonly name: string;
  readonly path: string;
  readonly repos: readonly SyncWorkspaceRepoResult[];
}

export interface SyncWorkspaceInput {
  readonly name: string;
  /** Optional target ref to fast-forward onto; defaults to the repo's live branch or default branch. */
  readonly base?: string | undefined;
}

export class ProjectWorkspaceService {
  private readonly clock: Clock;
  private readonly git: GitRunner;
  private readonly platform: NodeJS.Platform;
  private readonly folderLock = new KeyedLock();
  private readonly repoLock = new KeyedLock();
  /** The phase of each task folder a locked task is working on, by the lock key. Moved only through `reduceTaskFolder`. */
  private readonly phases = new Map<string, TaskFolderPhase>();
  private readonly scanner: WorktreeScanner;

  constructor(private readonly options: ProjectWorkspaceServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.git = options.runGit ?? runGit;
    this.platform = options.platform ?? process.platform;
    this.scanner = options.scanner ?? new WorktreeScanner(options.runGit === undefined ? {} : { git: this.git });
  }

  /** Resolve the authorized Git repository before a trusted caller reserves or creates a workspace. */
  async resolveGitWorkspace(caller: AiCaller, projectId: string, repoRef: string): Promise<{ readonly repoName: string; readonly repoPath: string; readonly workspacesRoot: string }> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const repo = this.pick(project, await this.options.uow.projects.listRepos(project.id), [repoRef])[0]!;
    if (repo.kind !== ProjectRepoKind.Git) throw new SessionRefused(AiErrorCode.WorkspaceNameInvalid, "A Git repository is required for a pinned workspace");
    return { repoName: repo.name, repoPath: this.gitRoot(repo), workspacesRoot: resolve(project.rootPath, "workspaces") };
  }

  async create(caller: AiCaller, projectId: string, input: CreateWorkspaceInput): Promise<WorkspaceCreated> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const name = workspaceFolderName(input.name);
    const key = `${project.id}/${name}`;
    return await this.folderLock.run(key, async () => {
      try {
        const made = await this.createLocked(project, name, input, key);
        await writeFolderLineage(this.options.uow, this.options.tenant, caller, project.id, key, input.parent, input.origin);
        await this.announce(TaskFolderPublishKind.Created, {
          project_id: project.id,
          name,
          repos: made.repos.map((repo) => repo.name),
          branches: Object.fromEntries(made.repos.map((repo) => [repo.name, repo.branch])),
          phase: TaskFolderPhase.Ready,
        });
        return made;
      } finally {
        this.phases.delete(key);
      }
    });
  }

  /**
   * Fast-forward each clean git worktree in `name` onto `input.base` (or the repo's live checked-out branch / default branch).
   * Refuses if any worktree is dirty or cannot fast-forward cleanly.
   */
  async sync(caller: AiCaller, projectId: string, input: SyncWorkspaceInput): Promise<WorkspaceSynced> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const folder = workspaceFolderName(input.name);
    const key = `${project.id}/${folder}`;
    return await this.folderLock.run(key, async () => {
      const repos = await this.options.uow.projects.listRepos(project.id);
      const root = this.folderOf(project, folder);
      if (!existsSync(root)) {
        throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `Task folder '${folder}' does not exist.`);
      }
      const results: SyncWorkspaceRepoResult[] = [];
      for (const repo of repos.filter((one) => one.kind === ProjectRepoKind.Git)) {
        const dest = join(root, repo.name);
        if (!existsSync(dest)) continue;
        const repoRoot = this.gitRoot(repo);
        const status = worktreeStatus(dest, this.liveBranch(this.gitRoot(repo)) ?? repo.detected?.defaultBranch ?? repo.detected?.branch ?? null, this.git);
        if (status.dirty) {
          throw new SessionRefused(AiErrorCode.WorktreeDirty, `Worktree '${repo.name}' in task folder '${folder}' has uncommitted changes: commit or stash before syncing.`);
        }
        const targetRef = input.base ?? this.liveBranch(repoRoot) ?? repo.detected?.defaultBranch ?? "HEAD";
        const targetCommit = await this.withRepo(repo, () => {
          try {
            return this.git(["rev-parse", "--verify", "--quiet", `${targetRef}^{commit}`], repoRoot).trim();
          } catch {
            return "";
          }
        });
        if (targetCommit === "") {
          throw new SessionRefused(AiErrorCode.BaseMissing, `The base '${targetRef}' does not resolve to a commit in repo '${repo.name}'.`);
        }
        const before = this.git(["rev-parse", "HEAD"], dest).trim();
        const branch = status.branch ?? folder;
        if (before !== targetCommit) {
          await this.withRepo(repo, () => {
            try {
              this.git(["merge", "--ff-only", targetCommit], dest);
            } catch (error) {
              throw new SessionRefused(
                AiErrorCode.InvalidInput,
                `Worktree '${repo.name}' (${branch}) cannot fast-forward to '${targetRef}': ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          });
        }
        const after = this.git(["rev-parse", "HEAD"], dest).trim();
        results.push({ name: repo.name, path: dest, branch, base: targetRef, before, after, updated: before !== after });
      }
      if (results.length === 0) {
        throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `Task folder '${folder}' has no git worktrees to sync.`);
      }
      return { name: folder, path: root, repos: results };
    });
  }

  /**
   * Make a task folder that is gone again, on the branches it had (docs/PROJECTS.md, "Task folder lifecycle"). A folder that is
   * there is a no-op (nothing made, nothing published). A name that no live session uses and no repo has a branch for is
   * `worktree_not_found`. The same lock, rollback, path check, hook refusal and `Created` publication as `create` apply.
   */
  async recreate(caller: AiCaller, projectId: string, name: string): Promise<WorkspaceCreated> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const folder = workspaceFolderName(name);
    const key = `${project.id}/${folder}`;
    return await this.folderLock.run(key, async () => {
      try {
        const repos = await this.options.uow.projects.listRepos(project.id);
        if (!taskFolderMissing(project.rootPath, folder, repos.map((repo) => repo.name))) {
          return await this.createLocked(project, folder, { name: folder }, key);
        }
        const root = this.folderOf(project, folder);
        const branches: Record<string, string> = {};
        for (const repo of repos.filter((one) => one.kind === ProjectRepoKind.Git)) {
          const found = recordedBranch(this.git, this.gitRoot(repo), join(root, repo.name), folder);
          if (found !== null) branches[repo.name] = found;
        }
        if (!(await this.liveSessions(project)).has(folder) && Object.keys(branches).length === 0) {
          throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${folder}' in project '${project.slug}' to recreate`);
        }
        for (const repo of repos.filter((one) => one.kind === ProjectRepoKind.Git)) {
          await this.withRepo(repo, () => pruneWorktrees(this.git, this.gitRoot(repo)));
        }
        const made = await this.createLocked(project, folder, { name: folder, branches }, key, true);
        await this.announce(TaskFolderPublishKind.Created, {
          project_id: project.id,
          name: folder,
          repos: made.repos.map((repo) => repo.name),
          branches: Object.fromEntries(made.repos.map((repo) => [repo.name, repo.branch])),
          phase: TaskFolderPhase.Ready,
        });
        return made;
      } finally {
        this.phases.delete(key);
      }
    });
  }

  /** Publish through the port; a failure of the port is swallowed. */
  private async announce(kind: TaskFolderPublishKind, data: TaskFolderPublication): Promise<void> {
    try {
      await this.options.publish?.(kind, data);
    } catch {
      // an announcement is best effort: the operation itself succeeded
    }
  }

  /** Feed one event to the reducer for a key; `from` is the state when the map has none (disk says `ready`). */
  private feed(key: string, event: TaskFolderEvent, from: TaskFolderPhase | null = null): void {
    const next = reduceTaskFolder(this.phases.get(key) ?? from, event);
    if (next.kind === "dropped") return;
    if (next.phase === null) this.phases.delete(key);
    else this.phases.set(key, next.phase);
  }

  private async createLocked(project: Project, name: string, input: CreateWorkspaceInput, key: string, recreating = false): Promise<WorkspaceCreated> {
    this.feed(key, { kind: recreating ? TaskFolderEventKind.Recreate : TaskFolderEventKind.CreateRequested }, recreating ? TaskFolderPhase.Missing : null);
    const all = await this.options.uow.projects.listRepos(project.id);
    const chosen = this.pick(project, all, input.repos);
    const root = this.folderOf(project, name);
    this.checkPathLength(root, chosen);
    const folderMade = !existsSync(root);
    mkdirSync(root, { recursive: true });
    const results: WorkspaceRepoResult[] = [];
    for (const repo of chosen) {
      const dest = join(root, repo.name);
      try {
        if (repo.kind === ProjectRepoKind.Git) {
          results.push(await this.createWorktree(project, repo, dest, sanitizeBranchName(input.branches?.[repo.name] ?? input.branch ?? name), input));
        } else if (input.includeFolders ?? true) {
          results.push(this.createLink(repo, dest));
        } else {
          results.push({ name: repo.name, kind: repo.kind, path: dest, branch: null, mode: "skipped", created: false, base: null, setup: NO_SETUP, warnings: [] });
        }
        this.feed(key, { kind: TaskFolderEventKind.RepoReady, repo: repo.name });
      } catch (error) {
        this.feed(key, { kind: TaskFolderEventKind.RepoFailed, repo: repo.name });
        await this.rollback(project, chosen, results, root, folderMade);
        this.feed(key, { kind: TaskFolderEventKind.RolledBack });
        throw namedFailure(error, repo.name);
      }
    }
    this.feed(key, { kind: TaskFolderEventKind.AllReady });
    return { name, path: root, repos: results };
  }

  /** On Windows a worktree path over the limit is refused before anything is made. Folder links are not checked. */
  private checkPathLength(root: string, chosen: readonly ProjectRepo[]): void {
    if (this.platform !== "win32") return;
    for (const repo of chosen) {
      if (repo.kind !== ProjectRepoKind.Git) continue;
      const dest = join(root, repo.name);
      if (dest.length > WORKTREE_PATH_LIMIT_WINDOWS) {
        throw new SessionRefused(AiErrorCode.PathTooLong, `The worktree path '${dest}' is ${dest.length} characters long; the limit on Windows is ${WORKTREE_PATH_LIMIT_WINDOWS}. Use a shorter task folder name or a shorter project folder.`);
      }
    }
  }

  /** The lineage rows of a project, oldest first. */
  async lineage(caller: AiCaller, projectId: string): Promise<readonly LineageRecord[]> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    return await readProjectLineage(this.options.uow, this.options.tenant, project.id);
  }

  /** The task folders of a project: `listPlan` (the database phase) then `listFromPlan` (the git phase). */
  async list(caller: AiCaller, projectId: string): Promise<readonly WorkspaceState[]> {
    return await this.listFromPlan(await this.listPlan(caller, projectId), (repo, root) => this.storeRoot(repo, root));
  }

  /** The database phase of `list`: the project, its repos and the live sessions by folder, as plain data. */
  async listPlan(caller: AiCaller, projectId: string): Promise<WorkspaceListPlan> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    const repos = await this.options.uow.projects.listRepos(project.id);
    const bound = await this.liveSessions(project);
    return { project, repos, bound };
  }

  /**
   * The git phase of `list`: scans the repos, reads the folders and gives the phases. It uses no unit of work, so the host can run it outside the lease.
   * `onRoot` is told when a repo has a new git root (a moved folder); it is the caller's to store, and without it nothing is stored.
   */
  async listFromPlan(plan: WorkspaceListPlan, onRoot: (repo: ProjectRepo, root: string) => Promise<void> = async () => undefined): Promise<readonly WorkspaceState[]> {
    const { project, repos, bound } = plan;
    const base = join(project.rootPath, "workspaces");
    const scans = new Map<string, IWorktreeScan | null>();
    for (const repo of repos) {
      // a repo git cannot list (git slow or missing, the folder gone) must not fail the whole list: its folders show with no worktrees, as `listExternal` warns
      if (repo.kind === ProjectRepoKind.Git) scans.set(repo.id, (await this.discover(repo, onRoot).catch((): null => null))?.scan ?? null);
    }
    const states: WorkspaceState[] = [];
    const seen = new Set<string>();
    const dirs = existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter((one) => one.isDirectory()) : [];
    for (const entry of dirs) {
      seen.add(entry.name);
      const state = this.stateOf(join(base, entry.name), entry.name, repos, bound, scans);
      const inFlight = this.phases.get(`${project.id}/${entry.name}`);
      // a folder with a bound session that holds none of the project's repos is gone for practical purposes
      const hollow = state.sessions.length > 0 && taskFolderMissing(project.rootPath, entry.name, repos.map((repo) => repo.name));
      states.push({ ...state, phase: inFlight ?? (hollow ? TaskFolderPhase.Missing : TaskFolderPhase.Ready) });
    }
    const prefix = `${project.id}/`;
    for (const [key, phase] of this.phases) {
      const name = key.slice(prefix.length);
      if (key.startsWith(prefix) && !seen.has(name)) {
        seen.add(name);
        states.push(this.emptyState(project, name, bound, phase));
      }
    }
    for (const name of bound.keys()) {
      if (!seen.has(name)) states.push(this.emptyState(project, name, bound, TaskFolderPhase.Missing));
    }
    return states.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The worktrees git lists in the project's repos that are not managed here. A repo that fails to list adds one warning. */
  async listExternal(caller: AiCaller, projectId: string): Promise<{ external: ExternalWorktree[]; warnings: string[] }> {
    const { external, warnings } = await this.discoverExternal(caller, projectId);
    return { external, warnings };
  }

  /**
   * `listExternal` and the git common dirs that were read (the host watches them). Managed: git lists it and it is at
   * `workspaces/<name>/<repo>`. Everything else git lists is external, read-only here, and shown once even when two repos of the project
   * are worktrees of one repository. The main checkout is left out only when it is the repo's own folder.
   */
  async discoverExternal(caller: AiCaller, projectId: string): Promise<{ external: ExternalWorktree[]; warnings: string[]; commonDirs: string[] }> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    const managedRoot = resolve(project.rootPath, "workspaces");
    const external: ExternalWorktree[] = [];
    const warnings: string[] = [];
    const commonDirs: string[] = [];
    const seen = new Set<string>();
    for (const repo of await this.options.uow.projects.listRepos(project.id)) {
      const found = await this.discover(repo).catch((error: unknown): null => {
        const message = (error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0]?.trim() ?? "";
        warnings.push(`repo ${repo.name}: ${message.slice(0, 200)}`);
        return null;
      });
      if (found === null) continue;
      if (found.error !== null) warnings.push(`repo ${repo.name}: ${found.error} (the list may be old)`);
      const { scan } = found;
      if (scan.source === "files") warnings.push(`repo ${repo.name}: worktrees read from files (${GIT_COULD_NOT_RUN}: ${scan.gitProblem ?? "unknown"})`);
      if (!commonDirs.includes(scan.commonDir)) commonDirs.push(scan.commonDir);
      const own = [repo.path, this.gitRoot(repo)];
      for (const entry of scan.entries) {
        if (ownershipOf(entry, managedRoot) === WorktreeOwnership.Managed) continue;
        if (entry.main && own.some((path) => samePath(path, entry.path))) continue;
        const id = `${scan.repoKey}|${realKey(entry.path) ?? normalizePath(entry.path)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        external.push({ repo: repo.name, path: entry.path, branch: entry.branch, head: entry.head ?? "", detached: entry.detached, locked: entry.locked, prunable: entry.prunable, main: entry.main, bare: entry.bare });
      }
    }
    return { external, warnings, commonDirs };
  }

  /**
   * What git lists for one project repo; null when it has no repository to list. A git repo is scanned from its stored root; when that
   * fails the folder is probed once more and the new root is stored (a moved or deleted folder leaves a stale root). A folder repo is
   * scanned too: a bare repository (`bare.git`, or a root with a `.git` file that points to `./.bare`) is recorded as a folder, and
   * counts only when its git common dir is the folder or inside it, so a plain folder inside another repository lists nothing.
   */
  private async discover(repo: ProjectRepo, onRoot: (repo: ProjectRepo, root: string) => Promise<void> = (one, root) => this.storeRoot(one, root)): Promise<RepoScan | null> {
    if (repo.kind !== ProjectRepoKind.Git) {
      try {
        const found = await this.scanner.scan(repo.path);
        const home = found.scan.commonDir;
        return samePath(home, repo.path) || isBelow(home, repo.path) ? found : null;
      } catch {
        return null;
      }
    }
    try {
      return await this.scanner.scan(this.gitRoot(repo));
    } catch (first) {
      const probe = await probeGitAsync(repo.path, { runGit: this.git });
      const root = probe.kind === "repo" ? probe.root : repo.path;
      if (normalizePath(root) === normalizePath(this.gitRoot(repo))) throw first;
      let found: RepoScan;
      try {
        found = await this.scanner.scan(root);
      } catch {
        throw first;
      }
      await onRoot(repo, root);
      return found;
    }
  }

  /** Stores the new git root of a repo. A failure to store is ignored: the next call probes again. */
  private async storeRoot(repo: ProjectRepo, root: string): Promise<void> {
    if (repo.detected === null) return;
    try {
      await this.options.uow.projects.updateRepo({ ...repo, detected: { ...repo.detected, gitRoot: root } });
    } catch {
      // best effort
    }
  }

  async remove(caller: AiCaller, projectId: string, name: string, options: { readonly force?: boolean } = {}): Promise<WorkspaceRemoved> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const folder = workspaceFolderName(name);
    const key = `${project.id}/${folder}`;
    const waited = this.folderLock.has(key);
    return this.folderLock.run(key, async () => {
      try {
        const removed = await this.removeLocked(project, folder, waited, options, key);
        if (removed !== null) {
          await this.announce(TaskFolderPublishKind.Removed, { project_id: project.id, name: folder });
        }
        return removed ?? { repos: [] };
      } finally {
        this.phases.delete(key);
      }
    });
  }

  private async removeLocked(project: Project, folder: string, waited: boolean, options: { readonly force?: boolean }, key: string): Promise<WorkspaceRemoved | null> {
    const root = this.folderOf(project, folder);
    if (!existsSync(root)) {
      // a call that waited behind another task of this folder finds it gone: that is a no-op
      if (waited) return null;
      throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${folder}' in project '${project.slug}'`);
    }
    const repos = await this.options.uow.projects.listRepos(project.id);
    const state = this.stateOf(root, folder, repos, await this.liveSessions(project), new Map());
    // the folder is on disk, so its phase before the guards is Ready
    this.feed(key, { kind: TaskFolderEventKind.RemoveRequested }, TaskFolderPhase.Ready);
    let removed: WorkspaceRemoved;
    try {
      removed = await this.removeGuarded(project, folder, root, repos, state, options);
    } catch (error) {
      this.feed(key, { kind: TaskFolderEventKind.RemoveFailed, code: (error as { code?: string }).code });
      throw error;
    }
    this.feed(key, { kind: TaskFolderEventKind.Removed });
    return removed;
  }

  private async removeGuarded(project: Project, folder: string, root: string, repos: readonly ProjectRepo[], state: WorkspaceState, options: { readonly force?: boolean }): Promise<WorkspaceRemoved> {
    this.refuseProtected(root, repos);
    if (state.sessions.length > 0) {
      throw new SessionConflict(AiErrorCode.WorktreeInUse, `a session works in task folder '${folder}': close it first`);
    }
    if (options.force !== true) {
      if (state.dirty) {
        throw new SessionConflict(AiErrorCode.WorktreeDirty, `task folder '${folder}' has uncommitted files`);
      }
      if (state.unmerged) {
        throw new SessionConflict(AiErrorCode.WorktreeUnmerged, `task folder '${folder}' has commits that are not merged or pushed`);
      }
      this.refuseAtRisk(folder, root, repos);
    }
    const outcomes: { repo: string; branch: WorkspaceBranchOutcome }[] = [];
    for (const repo of repos) {
      const dest = join(root, repo.name);
      if (repo.kind === ProjectRepoKind.Git && existsSync(dest) && !lstatSync(dest).isSymbolicLink()) {
        const branch = state.repos.find((one) => one.name === repo.name)?.branch ?? null;
        // a detached HEAD keeps its commits as the branch preserved/<folder>, even with force; any other branch is deleted
        // only when proven merged, and its tip is read before the worktree goes
        const outcome = await this.withRepo(repo, (): WorkspaceBranchOutcome => {
          const root = this.gitRoot(repo);
          const preserved = preserveDetachedHead(root, dest, folder, this.git);
          const tip = branch === null ? null : branchTip(root, branch, this.git);
          removeWorktree(root, dest, true, this.git, { platform: this.platform, sleep: this.options.sleep });
          if (preserved !== null || branch === null) return { name: preserved, kept: true, reason: TaskFolderErrorReason.DetachedHead };
          return { name: branch, ...deleteBranchIfMerged(root, branch, tip, this.git, { defaultBranch: this.liveBranch(root) ?? repo.detected?.defaultBranch ?? null }) };
        });
        outcomes.push({ repo: repo.name, branch: outcome });
        this.emit("remove", project, repo, branch, dest);
      } else {
        unlinkFolder(dest);
      }
    }
    // only an empty folder is deleted, and only inside the project folder: anything else a person put there stays
    if (readdirSync(root).length === 0 && this.inside(project, root)) {
      rmdirSync(root);
    }
    return { repos: outcomes };
  }

  // ---- internals ----

  /** Throws `protected_path` when the task folder or one of its worktrees must never be removed. It holds with `force`. */
  private refuseProtected(root: string, repos: readonly ProjectRepo[]): void {
    const repoPaths = repos.map((repo) => this.gitRoot(repo));
    const home = this.options.home ?? homedir();
    const worktreesOf = (repo: ProjectRepo): string[] => {
      try {
        return listWorktrees(this.gitRoot(repo), this.git).map((entry) => entry.path);
      } catch {
        return [];
      }
    };
    const check = (path: string, otherWorktrees: readonly string[]): void => {
      const reason = protectedPathReason(path, { repoPaths, home, otherWorktrees, platform: this.platform });
      if (reason !== null) throw new SessionRefused(AiErrorCode.ProtectedPath, `'${path}' is protected (${reason}) and is never removed`, { path, reason });
    };
    // the worktrees inside the task folder are its own: only the others can make it protected
    const rootKey = resolve(root).toLowerCase();
    const all = repos.flatMap((repo) => (repo.kind === ProjectRepoKind.Git ? worktreesOf(repo) : []));
    check(root, all.filter((path) => !resolve(path).toLowerCase().startsWith(rootKey)));
    for (const repo of repos) {
      const dest = join(root, repo.name);
      if (repo.kind === ProjectRepoKind.Git && existsSync(dest) && !lstatSync(dest).isSymbolicLink()) {
        check(dest, worktreesOf(repo).filter((path) => resolve(path).toLowerCase() !== resolve(dest).toLowerCase()));
      }
    }
  }

  /** Throws `worktree_at_risk` when a worktree holds ignored files the main checkout has no identical copy of. */
  private refuseAtRisk(folder: string, root: string, repos: readonly ProjectRepo[]): void {
    const atRisk: { repo: string; files: string[] }[] = [];
    let complete = true;
    for (const repo of repos) {
      const dest = join(root, repo.name);
      if (repo.kind !== ProjectRepoKind.Git || !existsSync(dest) || lstatSync(dest).isSymbolicLink()) continue;
      const found = atRiskFiles(dest, this.gitRoot(repo), { git: this.git, deadlineMs: this.options.atRiskDeadlineMs, now: this.options.atRiskNow });
      if (!found.complete) complete = false;
      if (found.files.length > 0) atRisk.push({ repo: repo.name, files: found.files });
    }
    if (atRisk.length === 0) return;
    const listed = atRisk.map((one) => `${one.repo}: ${one.files.slice(0, 5).join(", ")}${one.files.length > 5 ? ", ..." : ""}`).join("; ");
    throw new SessionConflict(AiErrorCode.WorktreeAtRisk, `task folder '${folder}' has ignored files the main checkout has no copy of (${listed}${complete ? "" : "; the list may be incomplete"}): remove it with force to drop them`, { atRisk, complete });
  }

  private folderOf(project: Project, name: string): string {
    const root = resolve(join(project.rootPath, "workspaces", name));
    if (!this.inside(project, root)) {
      throw new SessionRefused(AiErrorCode.WorkspaceNameInvalid, `'${name}' leaves the project folder`);
    }
    return root;
  }

  private inside(project: Project, path: string): boolean {
    const rel = relative(resolve(project.rootPath, "workspaces"), resolve(path));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  }

  /** Runs one git call of a repo after the other git calls of the same repo (the later 'branch base' git config writes use it too). */
  private withRepo<T>(repo: ProjectRepo, call: () => T): Promise<T> {
    return this.repoLock.run(this.gitRoot(repo), async () => call());
  }

  private gitRoot(repo: ProjectRepo): string {
    return repo.detected?.gitRoot ?? repo.path;
  }

  private pick(project: Project, all: readonly ProjectRepo[], wanted: readonly string[] | undefined): readonly ProjectRepo[] {
    if (wanted === undefined || wanted.length === 0) {
      return all;
    }
    return wanted.map((ref) => {
      const found = all.find((repo) => repo.name === ref || repo.id === ref);
      if (found === undefined) {
        throw new SessionNotFound(AiErrorCode.ProjectRepoNotFound, `no repo '${ref}' in project '${project.slug}'`);
      }
      return found;
    });
  }

  private setupOf(project: Project, repo: ProjectRepo, command: string): WorkspaceSetup {
    const approvals = this.options.approvals ?? null;
    const text = command.trim();
    if (approvals === null || text === "") return { state: SetupState.Refused, command: text === "" ? null : text, hash: null };
    const hash = setupHash(text);
    return { state: approvals.has(project.id, repo.name, hash) ? SetupState.Approved : SetupState.NeedsApproval, command: text, hash };
  }

  /** Approves one setup command text for one repo (by name or id). It needs the access `create` needs. Idempotent. */
  async approveSetup(caller: AiCaller, projectId: string, input: { readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const repo = this.pick(project, await this.options.uow.projects.listRepos(project.id), [input.repo])[0]!;
    const approvals = this.options.approvals ?? null;
    if (approvals === null || input.command.trim() === "") {
      throw new SessionRefused(AiErrorCode.WorktreeHookRefused, "This host cannot store an approval for this setup command.");
    }
    const hash = setupHash(input.command);
    approvals.add(project.id, repo.name, hash);
    return { repo: repo.name, hash };
  }

  /** Copies the `.worktreeinclude` files and links the shared directories of a new worktree. It never throws: every problem is a warning. */
  private copyAndLink(repo: ProjectRepo, dest: string, input: CreateWorkspaceInput): string[] {
    const warnings: string[] = [];
    const root = this.gitRoot(repo);
    try {
      warnings.push(...copyWorktreeInclude(root, dest, this.git).warnings);
    } catch (error) {
      warnings.push(`.worktreeinclude: ${error instanceof Error ? error.message : String(error)}`);
    }
    const dirs = input.sharedDirectories ?? [];
    if (dirs.length > 0) {
      try {
        warnings.push(...linkSharedDirectories(root, dest, dirs, this.git).warnings);
      } catch (error) {
        warnings.push(`shared directories: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return warnings;
  }

  /** The branch currently checked out in `root`, or null when detached/unreadable. */
  private liveBranch(root: string): string | null {
    try {
      const name = this.git(["rev-parse", "--abbrev-ref", "HEAD"], root).trim();
      return name === "" || name === "HEAD" ? null : name;
    } catch {
      return null;
    }
  }

  private async createWorktree(project: Project, repo: ProjectRepo, dest: string, branch: string, input: CreateWorkspaceInput): Promise<WorkspaceRepoResult> {
    const existed = existsSync(dest);
    let added: ReturnType<typeof addWorktree>;
    try {
      const root = this.gitRoot(repo);
      const preferredBase = this.liveBranch(root) ?? repo.detected?.defaultBranch ?? null;
      added = await this.withRepo(repo, () => addWorktree(root, dest, branch, input.base, this.git, { defaultBranch: preferredBase }));
    } catch (error) {
      // git may stop half way: a folder this call made is removed (best effort, the original error wins)
      if (!existed && existsSync(dest)) await this.undoWorktree(project, repo, branch, dest, false);
      if (error instanceof BaseMissingError) throw new SessionRefused(AiErrorCode.BaseMissing, `The base '${error.ref}' does not resolve to a commit in repo '${repo.name}'.`);
      throw error;
    }
    if (added.created) {
      this.emit("create", project, repo, branch, dest);
    }
    const warnings = added.created ? this.copyAndLink(repo, dest, input) : [];
    try {
      const command = input.hooks?.[repo.name] ?? input.setup;
      const setup = command !== undefined && added.created ? this.setupOf(project, repo, command) : NO_SETUP;
      return { name: repo.name, kind: repo.kind, path: dest, branch, mode: "worktree", created: added.created, base: added.base?.ref ?? null, setup, warnings };
    } catch (error) {
      // a worktree this call made does not stay when its setup fails; one that already existed is never touched
      if (added.created) await this.undoWorktree(project, repo, branch, dest, true);
      throw error;
    }
  }

  /**
   * Undo what a failed `create` made, in reverse order: the worktrees and links of the results with `created: true`, then the
   * folder when this call made it and it is empty. A result with `created: false` existed before and stays. Cleanup errors are
   * swallowed so that the original error is the one the caller sees.
   */
  private async rollback(project: Project, chosen: readonly ProjectRepo[], results: readonly WorkspaceRepoResult[], root: string, folderMade: boolean): Promise<void> {
    for (const result of [...results].reverse()) {
      if (!result.created) continue;
      const repo = chosen.find((one) => one.name === result.name);
      if (repo === undefined) continue;
      if (result.mode === "worktree") {
        await this.undoWorktree(project, repo, result.branch, result.path, true);
      } else {
        try {
          unlinkFolder(result.path);
        } catch {
          // best effort
        }
      }
    }
    try {
      if (folderMade && readdirSync(root).length === 0 && this.inside(project, root)) {
        rmdirSync(root);
      }
    } catch {
      // best effort
    }
  }

  private async undoWorktree(project: Project, repo: ProjectRepo, branch: string | null, dest: string, emitted: boolean): Promise<void> {
    try {
      await this.withRepo(repo, () => {
        const root = this.gitRoot(repo);
        const tip = branch === null ? null : branchTip(root, branch, this.git);
        removeWorktree(root, dest, true, this.git, { platform: this.platform, sleep: this.options.sleep });
        // a branch this call made sits at its base, so it is merged and goes; one that moved stays
        deleteBranchIfMerged(root, branch, tip, this.git, { defaultBranch: this.liveBranch(root) ?? repo.detected?.defaultBranch ?? null });
      });
      if (emitted) this.emit("remove", project, repo, branch, dest);
    } catch {
      // best effort
    }
  }

  private createLink(repo: ProjectRepo, dest: string): WorkspaceRepoResult {
    const present = existsSync(dest) || existsSync(`${dest}.link.json`) || isLink(dest);
    const mode: WorkspaceRepoMode = present ? (existsSync(`${dest}.link.json`) ? "marker" : "linked") : linkFolder(repo.path, dest);
    return { name: repo.name, kind: repo.kind, path: dest, branch: null, mode, created: !present, base: null, setup: NO_SETUP, warnings: [] };
  }

  private stateOf(root: string, name: string, repos: readonly ProjectRepo[], bound: ReadonlyMap<string, readonly string[]>, scans: ReadonlyMap<string, IWorktreeScan | null>): WorkspaceState {
    const states: WorkspaceRepoState[] = repos.map((repo) => {
      const dest = join(root, repo.name);
      const present = existsSync(dest) || existsSync(`${dest}.link.json`);
      const scan = scans.get(repo.id) ?? null;
      // a folder is a worktree when git lists it; with no scan (git failed) the folder itself is taken as one, as before
      const listed = scan === null || scan.entries.some((entry) => !entry.prunable && samePath(entry.path, dest));
      const isWorktree = repo.kind === ProjectRepoKind.Git && existsSync(dest) && !isLink(dest) && listed;
      if (!isWorktree) {
        return { name: repo.name, kind: repo.kind, path: dest, present, branch: null, worktrees: {}, dirty: false, unmerged: false };
      }
      const status = worktreeStatus(dest, this.liveBranch(this.gitRoot(repo)) ?? repo.detected?.defaultBranch ?? repo.detected?.branch ?? null, this.git);
      const worktrees = scan === null ? {} : worktreesByBranch(scan.entries);
      return { name: repo.name, kind: repo.kind, path: dest, present, branch: status.branch, worktrees, dirty: status.dirty, unmerged: status.unmerged };
    });
    return {
      name,
      path: root,
      repos: states.filter((one) => one.present),
      dirty: states.some((one) => one.dirty),
      unmerged: states.some((one) => one.unmerged),
      sessions: bound.get(name) ?? [],
      phase: TaskFolderPhase.Ready,
    };
  }

  /** A folder with no directory (yet or any more): no repos, no flags. */
  private emptyState(project: Project, name: string, bound: ReadonlyMap<string, readonly string[]>, phase: TaskFolderPhase): WorkspaceState {
    return { name, path: resolve(join(project.rootPath, "workspaces", name)), repos: [], dirty: false, unmerged: false, sessions: bound.get(name) ?? [], phase };
  }

  /** The not-closed sessions of the project by the task folder they work in. */
  private async liveSessions(project: Project): Promise<ReadonlyMap<string, readonly string[]>> {
    const byName = new Map<string, string[]>();
    for (const binding of await this.options.uow.sessionProjects.listByProject(project.id)) {
      if (binding.workspace === null) {
        continue;
      }
      const session = await this.options.uow.sessions.get(binding.sessionId);
      if (session === null || session.state === SessionState.Closed) {
        continue;
      }
      byName.set(binding.workspace, [...(byName.get(binding.workspace) ?? []), binding.sessionId]);
    }
    return byName;
  }

  private emit(kind: "create" | "remove", project: Project, repo: ProjectRepo, branch: string | null, path: string): void {
    emitWorktreeChange(
      { dispatcher: this.options.hooks ?? null, tenant: this.options.tenant, now: () => this.clock.now() },
      kind,
      { projectId: project.id, repo: repo.name, branch, path },
    );
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
