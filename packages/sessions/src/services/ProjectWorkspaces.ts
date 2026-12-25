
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
  readWorktreeShare,
  isBelow,
  listWorktrees,
  normalizePath,
  GIT_COULD_NOT_RUN,
  preserveDetachedHead,
  probeGitAsync,
  protectedPathReason,
  realKey,
  removeTreePreservingLinkTargets,
  removeWorktree,
  samePath,
  WORKTREE_PATH_LIMIT_WINDOWS,
  runGitAsync,
  WorktreeScanner,
  sanitizeBranchName,
  unlinkFolder,
  worktreeStatus,
  worktreesByBranch,
} from "@agent-harness/plugin-projects";
import type { BranchDeleteOutcome, GitRunner, GitRunnerLike, IWorktreeScan } from "@agent-harness/plugin-projects";

import { ProjectAction } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { emitWorktreeChange } from "../Hooks";
import type { LineageRecord, Project, ProjectRepo } from "../records";
import { SessionState } from "../records/Session";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { outsideOf, outsideSafe } from "./OutsideUnit";
import type { ProjectService } from "./Projects";
import { taskFolderMissing } from "./TaskFolderGuard";
import { pruneWorktrees, recordedBranch } from "./TaskFolderRecreate";
import { readProjectLineage, writeFolderLineage } from "./WorkspaceLineage";
import { setupHash, SetupState } from "./SetupApprovals";
import type { ISetupApprovalStore, WorkspaceSetup } from "./SetupApprovals";
import { reduceTaskFolder, TaskFolderEventKind } from "./TaskFolderState";
import type { TaskFolderEvent } from "./TaskFolderState";

export type WorkspaceBranchOutcome = { readonly name: string | null } & BranchDeleteOutcome;

export interface WorkspaceRemoved {
  readonly repos: readonly { readonly repo: string; readonly branch: WorkspaceBranchOutcome }[];
}

export const TaskFolderPublishKind = { Created: "created", Removed: "removed" } as const;
export type TaskFolderPublishKind = (typeof TaskFolderPublishKind)[keyof typeof TaskFolderPublishKind];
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
  readonly projects: Pick<ProjectService, "load">;
  readonly clock?: Clock;
  readonly runGit?: GitRunnerLike;
  readonly platform?: NodeJS.Platform;
  readonly sleep?: (ms: number) => void;
  readonly atRiskDeadlineMs?: number;
  readonly atRiskNow?: () => number;
  readonly home?: string;
  readonly hooks?: HookDispatcher | null;
  readonly approvals?: ISetupApprovalStore | null;
  readonly publish?: TaskFolderPublish;
  readonly scanner?: WorktreeScanner;
};

export type CreateWorkspaceInput = {
  readonly name: string;
  readonly repos?: readonly string[];
  readonly branch?: string;
  readonly branches?: Readonly<Record<string, string>>;
  readonly base?: string;
  readonly includeFolders?: boolean;
  readonly hooks?: Readonly<Record<string, string>>;
  readonly setup?: string;
  readonly parent?: { readonly kind: LineageKind; readonly id: string };
  readonly origin?: LineageOrigin;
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
  readonly base: string | null;
  readonly setup: WorkspaceSetup;
  readonly warnings: readonly string[];
};
export type WorkspaceCreated = { readonly name: string; readonly path: string; readonly repos: readonly WorkspaceRepoResult[] };

export type WorkspaceRepoState = {
  readonly name: string;
  readonly kind: ProjectRepoKind;
  readonly path: string;
  readonly present: boolean;
  readonly worktree: boolean;
  readonly branch: string | null;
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
  readonly sessions: readonly string[];
  readonly phase: TaskFolderPhase;
};

export type ExternalWorktree = {
  readonly repo: string;
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
  readonly main: boolean;
  readonly bare: boolean;
};

type RepoScan = { readonly scan: IWorktreeScan; readonly error: string | null };

const NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/;

const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function workspaceFolderName(name: string): string {
  if (name.trim() === "" || name !== name.trim() || NAME_FORBIDDEN.test(name) || name.includes("..") || name.startsWith(".") || name.endsWith(".") || WINDOWS_DEVICE_NAME.test(name)) {
    throw new SessionRefused(AiErrorCode.WorkspaceNameInvalid, `'${name}' is not a usable task folder name (no path separators, '..', edge spaces or Windows device names)`);
  }
  return name;
}

function namedFailure(error: unknown, repo: string): unknown {
  if (error instanceof Error) {
    try {
      error.message = `task folder: repo '${repo}' failed: ${error.message}`;
    } catch {
    }
    return error;
  }
  return new Error(`task folder: repo '${repo}' failed: ${String(error)}`);
}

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
  readonly base?: string | undefined;
}

export class ProjectWorkspaceService {
  private readonly clock: Clock;
  private readonly git: GitRunnerLike;
  private readonly platform: NodeJS.Platform;
  private readonly folderLock = new KeyedLock();
  private readonly repoLock = new KeyedLock();
  private readonly phases = new Map<string, TaskFolderPhase>();
  private readonly scanner: WorktreeScanner;

  constructor(private readonly options: ProjectWorkspaceServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.git = outsideSafe(options.uow, options.runGit ?? runGitAsync);
    this.platform = options.platform ?? process.platform;
    this.scanner = options.scanner ?? new WorktreeScanner({ git: this.git });
  }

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
        const made = await this.createLocked(caller, project, name, input, key);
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
        const status = await worktreeStatus(dest, (await this.liveBranch(this.gitRoot(repo))) ?? repo.detected?.defaultBranch ?? repo.detected?.branch ?? null, this.git);
        if (status.dirty) {
          throw new SessionRefused(AiErrorCode.WorktreeDirty, `Worktree '${repo.name}' in task folder '${folder}' has uncommitted changes: commit or stash before syncing.`);
        }
        const targetRef = input.base ?? (await this.liveBranch(repoRoot)) ?? repo.detected?.defaultBranch ?? "HEAD";
        const targetCommit = await this.withRepo(repo, async () => {
          try {
            return (await this.git(["rev-parse", "--verify", "--quiet", `${targetRef}^{commit}`], repoRoot)).trim();
          } catch {
            return "";
          }
        });
        if (targetCommit === "") {
          throw new SessionRefused(AiErrorCode.BaseMissing, `The base '${targetRef}' does not resolve to a commit in repo '${repo.name}'.`);
        }
        const before = (await this.git(["rev-parse", "HEAD"], dest)).trim();
        const branch = status.branch ?? folder;
        if (before !== targetCommit) {
          await this.withRepo(repo, async () => {
            try {
              await this.git(["merge", "--ff-only", targetCommit], dest);
            } catch (error) {
              throw new SessionRefused(
                AiErrorCode.InvalidInput,
                `Worktree '${repo.name}' (${branch}) cannot fast-forward to '${targetRef}': ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          });
        }
        const after = (await this.git(["rev-parse", "HEAD"], dest)).trim();
        results.push({ name: repo.name, path: dest, branch, base: targetRef, before, after, updated: before !== after });
      }
      if (results.length === 0) {
        throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `Task folder '${folder}' has no git worktrees to sync.`);
      }
      return { name: folder, path: root, repos: results };
    });
  }

  async recreate(caller: AiCaller, projectId: string, name: string): Promise<WorkspaceCreated> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.Admin);
    const folder = workspaceFolderName(name);
    const key = `${project.id}/${folder}`;
    return await this.folderLock.run(key, async () => {
      try {
        const repos = await this.options.uow.projects.listRepos(project.id);
        if (!taskFolderMissing(project.rootPath, folder, repos.map((repo) => repo.name))) {
          return await this.createLocked(caller, project, folder, { name: folder }, key);
        }
        const root = this.folderOf(project, folder);
        const branches: Record<string, string> = {};
        for (const repo of repos.filter((one) => one.kind === ProjectRepoKind.Git)) {
          const found = await recordedBranch(this.git, this.gitRoot(repo), join(root, repo.name), folder);
          if (found !== null) branches[repo.name] = found;
        }
        if (!(await this.liveSessions(project)).has(folder) && Object.keys(branches).length === 0) {
          throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${folder}' in project '${project.slug}' to recreate`);
        }
        for (const repo of repos.filter((one) => one.kind === ProjectRepoKind.Git)) {
          await this.withRepo(repo, async () => await pruneWorktrees(this.git, this.gitRoot(repo)));
        }
        const made = await this.createLocked(caller, project, folder, { name: folder, branches }, key, true);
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

  private async announce(kind: TaskFolderPublishKind, data: TaskFolderPublication): Promise<void> {
    try {
      await this.options.publish?.(kind, data);
    } catch {
    }
  }

  private feed(key: string, event: TaskFolderEvent, from: TaskFolderPhase | null = null): void {
    const next = reduceTaskFolder(this.phases.get(key) ?? from, event);
    if (next.kind === "dropped") return;
    if (next.phase === null) this.phases.delete(key);
    else this.phases.set(key, next.phase);
  }

  private async createLocked(caller: AiCaller, project: Project, name: string, input: CreateWorkspaceInput, key: string, recreating = false): Promise<WorkspaceCreated> {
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
    const made = { name, path: root, repos: results };
    await writeFolderLineage(this.options.uow, this.options.tenant, caller, project.id, made, folderMade, input.parent, input.origin);
    this.feed(key, { kind: TaskFolderEventKind.AllReady });
    return made;
  }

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

  async lineage(caller: AiCaller, projectId: string): Promise<readonly LineageRecord[]> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    return await readProjectLineage(this.options.uow, this.options.tenant, project.id);
  }

  async list(caller: AiCaller, projectId: string): Promise<readonly WorkspaceState[]> {
    return await this.listFromPlan(await this.listPlan(caller, projectId), (repo, root) => this.storeRoot(repo, root));
  }

  async listPlan(caller: AiCaller, projectId: string): Promise<WorkspaceListPlan> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    const repos = await this.options.uow.projects.listRepos(project.id);
    const bound = await this.liveSessions(project);
    return { project, repos, bound };
  }

  async listFromPlan(plan: WorkspaceListPlan, onRoot: (repo: ProjectRepo, root: string) => Promise<void> = async () => undefined, git: GitRunnerLike = this.git): Promise<readonly WorkspaceState[]> {
    const { project, repos, bound } = plan;
    const base = join(project.rootPath, "workspaces");
    const scans = new Map<string, IWorktreeScan | null>();
    for (const repo of repos) {
      if (repo.kind === ProjectRepoKind.Git) scans.set(repo.id, (await this.discover(repo, onRoot).catch((): null => null))?.scan ?? null);
    }
    const states: WorkspaceState[] = [];
    const seen = new Set<string>();
    const dirs = existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter((one) => one.isDirectory()) : [];
    for (const entry of dirs) {
      seen.add(entry.name);
      const state = await this.stateOf(join(base, entry.name), entry.name, repos, bound, scans, git);
      const inFlight = this.phases.get(`${project.id}/${entry.name}`);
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

  async listExternal(caller: AiCaller, projectId: string): Promise<{ external: ExternalWorktree[]; warnings: string[] }> {
    const { external, warnings } = await this.discoverExternal(caller, projectId);
    return { external, warnings };
  }

  async discoverExternal(caller: AiCaller, projectId: string): Promise<{ external: ExternalWorktree[]; warnings: string[]; commonDirs: string[] }> {
    const project = await this.options.projects.load(caller, projectId, ProjectAction.View);
    const managedRoot = resolve(project.rootPath, "workspaces");
    const external: ExternalWorktree[] = [];
    const warnings: string[] = [];
    const commonDirs: string[] = [];
    const scans: { repo: ProjectRepo; scan: IWorktreeScan }[] = [];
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
      scans.push({ repo, scan });
    }

    const names = existsSync(managedRoot) ? readdirSync(managedRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
    const identity = (scan: IWorktreeScan, path: string): string => `${scan.repoKey}|${realKey(path) ?? normalizePath(path)}`;
    const managed = new Set<string>();
    for (const { repo, scan } of scans) {
      if (repo.kind !== ProjectRepoKind.Git) continue;
      const candidates = names.map(({ name }) => join(managedRoot, name, repo.name));
      for (const entry of scan.entries) {
        if (!entry.prunable && isBelow(entry.path, managedRoot, 2) && candidates.some((path) => existsSync(path) && !isLink(path) && samePath(path, entry.path))) {
          managed.add(identity(scan, entry.path));
        }
      }
    }

    const seen = new Set<string>();
    for (const { repo, scan } of scans) {
      const own = [repo.path, this.gitRoot(repo)];
      for (const entry of scan.entries) {
        if (entry.main && own.some((path) => samePath(path, entry.path))) continue;
        const id = identity(scan, entry.path);
        if (managed.has(id) || seen.has(id)) continue;
        seen.add(id);
        external.push({ repo: repo.name, path: entry.path, branch: entry.branch, head: entry.head ?? "", detached: entry.detached, locked: entry.locked, prunable: entry.prunable, main: entry.main, bare: entry.bare });
      }
    }
    return { external, warnings, commonDirs };
  }

  /** A scanner from the host has its own git runner: run it outside the unit. The default scanner uses this.git, which is already outside. */
  private async scan(start: string): Promise<RepoScan> {
    return this.options.scanner === undefined ? await this.scanner.scan(start) : await outsideOf(this.options.uow, async () => await this.scanner.scan(start));
  }

  private async discover(repo: ProjectRepo, onRoot: (repo: ProjectRepo, root: string) => Promise<void> = (one, root) => this.storeRoot(one, root)): Promise<RepoScan | null> {
    if (repo.kind !== ProjectRepoKind.Git) {
      try {
        const found = await this.scan(repo.path);
        const home = found.scan.commonDir;
        return samePath(home, repo.path) || isBelow(home, repo.path) ? found : null;
      } catch {
        return null;
      }
    }
    try {
      return await this.scan(this.gitRoot(repo));
    } catch (first) {
      const probe = await probeGitAsync(repo.path, { runGit: this.git });
      const root = probe.kind === "repo" ? probe.root : repo.path;
      if (normalizePath(root) === normalizePath(this.gitRoot(repo))) throw first;
      let found: RepoScan;
      try {
        found = await this.scan(root);
      } catch {
        throw first;
      }
      await onRoot(repo, root);
      return found;
    }
  }

  private async storeRoot(repo: ProjectRepo, root: string): Promise<void> {
    if (repo.detected === null) return;
    try {
      await this.options.uow.projects.updateRepo({ ...repo, detected: { ...repo.detected, gitRoot: root } });
    } catch {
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
      if (waited) return null;
      throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${folder}' in project '${project.slug}'`);
    }
    const repos = await this.options.uow.projects.listRepos(project.id);
    const scans = new Map<string, IWorktreeScan | null>();
    for (const repo of repos) {
      if (repo.kind === ProjectRepoKind.Git) scans.set(repo.id, (await this.discover(repo).catch((): null => null))?.scan ?? null);
    }
    const state = await this.stateOf(root, folder, repos, await this.liveSessions(project), scans, this.git);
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
    await this.refuseProtected(root, repos);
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
      await this.refuseAtRisk(folder, root, repos, state);
    }
    const outcomes: { repo: string; branch: WorkspaceBranchOutcome }[] = [];
    for (const repo of repos) {
      const dest = join(root, repo.name);
      const repoState = state.repos.find((one) => one.name === repo.name);
      if (repo.kind === ProjectRepoKind.Git && repoState?.worktree === true && existsSync(dest) && !lstatSync(dest).isSymbolicLink()) {
        const branch = repoState.branch ?? null;
        const outcome = await this.withRepo(repo, async (): Promise<WorkspaceBranchOutcome> => {
          const root = this.gitRoot(repo);
          const preserved = await preserveDetachedHead(root, dest, folder, this.git);
          const tip = branch === null ? null : await branchTip(root, branch, this.git);
          await removeWorktree(root, dest, true, this.git, { platform: this.platform, sleep: this.options.sleep });
          if (preserved !== null || branch === null) return { name: preserved, kept: true, reason: TaskFolderErrorReason.DetachedHead };
          return { name: branch, ...(await deleteBranchIfMerged(root, branch, tip, this.git, { defaultBranch: (await this.liveBranch(root)) ?? repo.detected?.defaultBranch ?? null })) };
        });
        outcomes.push({ repo: repo.name, branch: outcome });
        this.emit("remove", project, repo, branch, dest);
      } else if (repo.kind === ProjectRepoKind.Git && existsSync(dest) && !lstatSync(dest).isSymbolicLink() && this.inside(project, dest)) {
        const wanted = sanitizeBranchName(folder);
        const outcome = await this.withRepo(repo, async (): Promise<WorkspaceBranchOutcome | null> => {
          const gitRoot = this.gitRoot(repo);
          await removeTreePreservingLinkTargets(dest, { platform: this.platform, sleep: this.options.sleep });
          await pruneWorktrees(this.git, gitRoot);
          const tip = await branchTip(gitRoot, wanted, this.git);
          if (tip === null) return null;
          return { name: wanted, ...(await deleteBranchIfMerged(gitRoot, wanted, tip, this.git, { defaultBranch: (await this.liveBranch(gitRoot)) ?? repo.detected?.defaultBranch ?? null })) };
        });
        if (outcome !== null) outcomes.push({ repo: repo.name, branch: outcome });
      } else {
        unlinkFolder(dest);
      }
    }
    if (readdirSync(root).length === 0 && this.inside(project, root)) {
      rmdirSync(root);
    }
    return { repos: outcomes };
  }


  private async refuseProtected(root: string, repos: readonly ProjectRepo[]): Promise<void> {
    const repoPaths = repos.map((repo) => this.gitRoot(repo));
    const home = this.options.home ?? homedir();
    const worktreesOf = async (repo: ProjectRepo): Promise<string[]> => {
      try {
        return (await listWorktrees(this.gitRoot(repo), this.git)).map((entry) => entry.path);
      } catch {
        return [];
      }
    };
    const check = (path: string, otherWorktrees: readonly string[]): void => {
      const reason = protectedPathReason(path, { repoPaths, home, otherWorktrees, platform: this.platform });
      if (reason !== null) throw new SessionRefused(AiErrorCode.ProtectedPath, `'${path}' is protected (${reason}) and is never removed`, { path, reason });
    };
    const rootKey = resolve(root).toLowerCase();
    const all = (await Promise.all(repos.map(async (repo) => (repo.kind === ProjectRepoKind.Git ? await worktreesOf(repo) : [])))).flat();
    check(root, all.filter((path) => !resolve(path).toLowerCase().startsWith(rootKey)));
    for (const repo of repos) {
      const dest = join(root, repo.name);
      if (repo.kind === ProjectRepoKind.Git && existsSync(dest) && !lstatSync(dest).isSymbolicLink()) {
        check(dest, (await worktreesOf(repo)).filter((path) => resolve(path).toLowerCase() !== resolve(dest).toLowerCase()));
      }
    }
  }

  private async refuseAtRisk(folder: string, root: string, repos: readonly ProjectRepo[], state: WorkspaceState): Promise<void> {
    const atRisk: { repo: string; files: string[] }[] = [];
    let complete = true;
    for (const repo of repos) {
      const dest = join(root, repo.name);
      const isWorktree = state.repos.find((one) => one.name === repo.name)?.worktree === true;
      if (repo.kind !== ProjectRepoKind.Git || !isWorktree || !existsSync(dest) || lstatSync(dest).isSymbolicLink()) continue;
      const found = await atRiskFiles(dest, this.gitRoot(repo), { git: this.git, deadlineMs: this.options.atRiskDeadlineMs, now: this.options.atRiskNow });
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

  private async copyAndLink(repo: ProjectRepo, dest: string, input: CreateWorkspaceInput): Promise<string[]> {
    const warnings: string[] = [];
    const root = this.gitRoot(repo);
    const share = readWorktreeShare(root);
    warnings.push(...share.warnings);
    try {
      warnings.push(...(await copyWorktreeInclude(root, dest, this.git)).warnings);
    } catch (error) {
      warnings.push(`.worktreeinclude: ${error instanceof Error ? error.message : String(error)}`);
    }
    const dirs = [...new Set([...share.entries, ...(input.sharedDirectories ?? [])])];
    if (dirs.length > 0) {
      try {
        warnings.push(...(await linkSharedDirectories(root, dest, dirs, this.git)).warnings);
      } catch (error) {
        warnings.push(`shared directories: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return warnings;
  }

  private async liveBranch(root: string): Promise<string | null> {
    try {
      const name = (await this.git(["rev-parse", "--abbrev-ref", "HEAD"], root)).trim();
      return name === "" || name === "HEAD" ? null : name;
    } catch {
      return null;
    }
  }

  private async createWorktree(project: Project, repo: ProjectRepo, dest: string, branch: string, input: CreateWorkspaceInput): Promise<WorkspaceRepoResult> {
    const existed = existsSync(dest);
    let added: Awaited<ReturnType<typeof addWorktree>>;
    try {
      const root = this.gitRoot(repo);
      const preferredBase = (await this.liveBranch(root)) ?? repo.detected?.defaultBranch ?? null;
      added = await this.withRepo(repo, async () => await addWorktree(root, dest, branch, input.base, this.git, { defaultBranch: preferredBase }));
    } catch (error) {
      if (!existed && existsSync(dest)) await this.undoWorktree(project, repo, branch, dest, false);
      if (error instanceof BaseMissingError) throw new SessionRefused(AiErrorCode.BaseMissing, `The base '${error.ref}' does not resolve to a commit in repo '${repo.name}'.`);
      throw error;
    }
    if (added.created) {
      this.emit("create", project, repo, branch, dest);
    }
    const warnings = added.created ? await this.copyAndLink(repo, dest, input) : [];
    try {
      const command = input.hooks?.[repo.name] ?? input.setup;
      const setup = command !== undefined && added.created ? this.setupOf(project, repo, command) : NO_SETUP;
      return { name: repo.name, kind: repo.kind, path: dest, branch, mode: "worktree", created: added.created, base: added.base?.ref ?? null, setup, warnings };
    } catch (error) {
      if (added.created) await this.undoWorktree(project, repo, branch, dest, true);
      throw error;
    }
  }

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
        }
      }
    }
    try {
      if (folderMade && readdirSync(root).length === 0 && this.inside(project, root)) {
        rmdirSync(root);
      }
    } catch {
    }
  }

  private async undoWorktree(project: Project, repo: ProjectRepo, branch: string | null, dest: string, emitted: boolean): Promise<void> {
    try {
      await this.withRepo(repo, async () => {
        const root = this.gitRoot(repo);
        const tip = branch === null ? null : await branchTip(root, branch, this.git);
        await removeWorktree(root, dest, true, this.git, { platform: this.platform, sleep: this.options.sleep });
        await deleteBranchIfMerged(root, branch, tip, this.git, { defaultBranch: (await this.liveBranch(root)) ?? repo.detected?.defaultBranch ?? null });
      });
      if (emitted) this.emit("remove", project, repo, branch, dest);
    } catch {
    }
  }

  private createLink(repo: ProjectRepo, dest: string): WorkspaceRepoResult {
    const present = existsSync(dest) || existsSync(`${dest}.link.json`) || isLink(dest);
    const mode: WorkspaceRepoMode = present ? (existsSync(`${dest}.link.json`) ? "marker" : "linked") : linkFolder(repo.path, dest);
    return { name: repo.name, kind: repo.kind, path: dest, branch: null, mode, created: !present, base: null, setup: NO_SETUP, warnings: [] };
  }

  private async stateOf(root: string, name: string, repos: readonly ProjectRepo[], bound: ReadonlyMap<string, readonly string[]>, scans: ReadonlyMap<string, IWorktreeScan | null>, git: GitRunnerLike): Promise<WorkspaceState> {
    const states = await Promise.all(repos.map(async (repo): Promise<WorkspaceRepoState> => {
      const dest = join(root, repo.name);
      const present = existsSync(dest) || existsSync(`${dest}.link.json`);
      const scan = scans.get(repo.id) ?? null;
      const listed = scan === null || scan.entries.some((entry) => !entry.prunable && samePath(entry.path, dest));
      const isWorktree = repo.kind === ProjectRepoKind.Git && existsSync(dest) && !isLink(dest) && listed;
      if (!isWorktree) {
        return { name: repo.name, kind: repo.kind, path: dest, present, worktree: false, branch: null, worktrees: {}, dirty: false, unmerged: false };
      }
      const live = (await Promise.resolve().then(() => git(["rev-parse", "--abbrev-ref", "HEAD"], this.gitRoot(repo))).catch(() => "")).trim();
      const base = live === "" || live === "HEAD" ? repo.detected?.defaultBranch ?? repo.detected?.branch ?? null : live;
      const status = await worktreeStatus(dest, base, git);
      const worktrees = scan === null ? {} : worktreesByBranch(scan.entries);
      return { name: repo.name, kind: repo.kind, path: dest, present, worktree: true, branch: status.branch, worktrees, dirty: status.dirty, unmerged: status.unmerged };
    }));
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

  private emptyState(project: Project, name: string, bound: ReadonlyMap<string, readonly string[]>, phase: TaskFolderPhase): WorkspaceState {
    return { name, path: resolve(join(project.rootPath, "workspaces", name)), repos: [], dirty: false, unmerged: false, sessions: bound.get(name) ?? [], phase };
  }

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
