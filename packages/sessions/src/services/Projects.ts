/**
 * The projects service (docs/PROJECTS.md): a project is a named folder under the projects base that holds one or many repos.
 *
 * `ProjectService` creates the project row and its folder (`<base>/<slug>/` with `workspaces/`, `repos/`, `scratch/`), adds repos
 * by path (checked like a workspace folder, probed with git, deduplicated inside the project), and keeps the project `kind`
 * (`coding` when a repo is git, else `folder`; a kind the person pinned wins). Every method asks the access policy first.
 *
 * Each method uses the repositories of the unit of work and never commits: the unit is the caller's. Git is run through an
 * injected runner so a test can use real temporary repositories.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, isAbsolute } from "node:path";

import { WorkspaceFolderRefused, samePlace, validWorkspaceFolder } from "@agent-harness/agent";
import { AiErrorCode, ProjectKind, ProjectRepoKind, ProjectRepoProbe, ProjectRepoSource, ProjectRole, systemClock } from "@agent-harness/core";
import type { AiCaller, Clock } from "@agent-harness/core";
import { dedupeKeys, parseCloneUrl, probeOrMarker, probeOrMarkerAsync, readRemotes, redactUrl, runGit, sameRepo } from "@agent-harness/plugin-projects";
import type { GitRunner, GitRunnerLike } from "@agent-harness/plugin-projects";

import { ProjectAction, projectAllowed, withProjectPeople } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { SessionState, newProject, newProjectPerson, newProjectRepo } from "../records";
import type { Project, ProjectPerson, ProjectRepo, ProjectRepoDetected } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

/** The folders the file tools may reach: the host supplies this so a repo of a project is a workspace folder (docs/PLUGINS.md). */
export type ProjectFolderRegistry = {
  add(path: string): void;
  remove(path: string): void;
};

export type ProjectServiceOptions = {
  readonly uow: ISessionUnitOfWork;
  readonly access: IAccessPolicy;
  /** The tenant the service serves. */
  readonly tenant: string;
  /** The projects base, absolute: each project has its folder in it. The host resolves it. */
  readonly base: string;
  readonly clock?: Clock;
  /** Sync or async. `lookup` awaits it; the add, clone and remove paths need a sync one and refuse an async one. */
  readonly runGit?: GitRunnerLike;
  readonly folders?: ProjectFolderRegistry | null;
};

export const PROJECT_SUBFOLDERS = ["workspaces", "repos", "scratch"] as const;
/** The file in a project folder that keeps the kind a person pinned (the `projects` table has no column for it). */
export const PROJECT_PIN_FILE = "project.json";

export type CreateProjectInput = { readonly name: string; readonly repos?: readonly string[] };
export type UpdateProjectInput = {
  readonly name?: string;
  /** A kind to pin; null removes the pin, so the kind is computed again. */
  readonly kind?: ProjectKind | null;
  /** The `updatedAt` the caller read; another write since then gives `project_conflict`. Omitted: the stored one. */
  readonly expectedUpdatedAt?: Date;
};
/** Exactly one of `path` (link a folder) or `url` (clone it under the project's repos/ folder). */
export type AddRepoInput = { readonly path?: string; readonly url?: string; readonly name?: string };
export type AddPersonInput = { readonly person: string; readonly role?: ProjectRole };
/** The time a clone may take. */
export const CLONE_TIMEOUT_MS = 300_000;
export type ProjectView = { readonly project: Project; readonly repos: readonly ProjectRepo[] };

/** What a projects page shows of one project beside its row: its linked folders and how its chats stand. */
export type ProjectSummary = {
  readonly projectId: string;
  readonly repos: readonly Pick<ProjectRepo, "name" | "path" | "kind">[];
  /** The top-level chats bound to the project (a sub-agent's session is not counted). */
  readonly sessionCount: number;
  /** Of those, the ones not closed (`active` or `suspended`). */
  readonly openSessionCount: number;
  /** The latest `updatedAt` of those chats; null with none. */
  readonly lastActiveAt: Date | null;
};

/** A folder held by two or more projects, with those projects. */
export type SharedFolder = { readonly path: string; readonly projects: readonly { readonly id: string; readonly name: string }[] };

/** A project name as a folder name: lower case words joined with `-`; never empty. */
export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "project" : slug.slice(0, 60);
}

/** The kind the repos give: `coding` when any is git. */
export function kindOfRepos(repos: readonly Pick<ProjectRepo, "kind">[]): ProjectKind {
  return repos.some((repo) => repo.kind === ProjectRepoKind.Git) ? ProjectKind.Coding : ProjectKind.Folder;
}

/** What `lookup` reads from the database: the visible projects and their repos. */
export type LookupPlan = { readonly views: readonly ProjectView[] };

/** A sync runner from one that may be async: a runner that returns a promise is a programming error on a sync path. */
function syncRunner(run: GitRunnerLike): GitRunner {
  return (args, cwd, options) => {
    const out = run(args, cwd, options);
    if (typeof out !== "string") {
      void Promise.resolve(out).catch(() => undefined);
      throw new Error("this project operation needs a sync git runner");
    }
    return out;
  };
}

/**
 * The git phase of `lookup`: for each path, the view of the project that holds the same repo (by the dedupe keys), or null; a path that is not a folder is null.
 * One probe per repo, not per pair. It uses no unit of work, so the host can run it outside the lease. The probes are awaited one after another.
 */
export async function lookupFolders(plan: LookupPlan, paths: readonly string[], runGit: GitRunnerLike): Promise<(ProjectView | null)[]> {
  const keyed: { view: ProjectView; keys: ReturnType<typeof dedupeKeys>[] }[] = [];
  for (const view of plan.views) {
    const keys: ReturnType<typeof dedupeKeys>[] = [];
    for (const repo of view.repos) keys.push(dedupeKeys(repo.path, (await probeOrMarkerAsync(repo.path, { runGit })).probe));
    keyed.push({ view, keys });
  }
  const found: (ProjectView | null)[] = [];
  for (const path of paths) {
    let keys: ReturnType<typeof dedupeKeys>;
    try {
      const real = validWorkspaceFolder(path);
      keys = dedupeKeys(real, (await probeOrMarkerAsync(real, { runGit })).probe);
    } catch {
      found.push(null);
      continue;
    }
    found.push(keyed.find((one) => one.keys.some((other) => sameRepo(keys, other)))?.view ?? null);
  }
  return found;
}

export class ProjectService {
  private readonly clock: Clock;
  /** The runner for the sync paths (add, clone, remove). */
  private readonly git: GitRunner;
  /** The runner for `lookup`: awaited, so an async one keeps the event loop free. */
  private readonly lookupGit: GitRunnerLike;

  constructor(private readonly options: ProjectServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.lookupGit = options.runGit ?? runGit;
    this.git = syncRunner(options.runGit ?? runGit);
  }

  private get projects() {
    return this.options.uow.projects;
  }

  // ---- projects ----

  /** A project with its folder; `repos` are existing folders linked in, in order. */
  async create(caller: AiCaller, input: CreateProjectInput): Promise<ProjectView> {
    const name = input.name.trim();
    if (name === "") {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, "a project needs a name");
    }
    const tenant = this.options.tenant;
    const base = slugOf(name);
    let slug = base;
    for (let n = 2; (await this.projects.getBySlug(tenant, slug)) !== null; n++) {
      slug = `${base}-${n}`;
    }
    const rootPath = join(this.options.base, slug);
    const project = newProject({ tenant, name, slug, rootPath, ownerId: caller.id, createdAt: this.clock.now(), updatedAt: this.clock.now() });
    // the repos are checked before anything is made, so a refused path leaves nothing behind
    const checked = (input.repos ?? []).map((path) => this.inspect(path));
    for (const [index, one] of checked.entries()) {
      if (checked.slice(0, index).some((other) => sameRepo(other.keys, one.keys))) {
        throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `'${one.path}' is in the list twice`);
      }
    }
    for (const sub of PROJECT_SUBFOLDERS) {
      mkdirSync(join(rootPath, sub), { recursive: true });
    }
    await this.projects.create(project);
    const repos: ProjectRepo[] = [];
    for (const [position, one] of checked.entries()) {
      const repo = this.repoOf(project, one, undefined, repos, position);
      await this.projects.addRepo(repo);
      this.options.folders?.add(repo.path);
      repos.push(repo);
    }
    const kind = kindOfRepos(repos);
    if (kind !== project.kind) {
      project.kind = kind;
      await this.projects.update(project, project.updatedAt);
    }
    return { project, repos };
  }

  /** The one-call form: a project named for the folder, with that folder as its one repo. */
  async add(caller: AiCaller, input: { readonly path: string }): Promise<ProjectView> {
    return await this.create(caller, { name: basename(resolve(input.path)) || "project", repos: [input.path] });
  }

  /**
   * The project a folder is already in (one of its repos is the same repo, by the dedupe keys), else the one-call form made now.
   * `created` says which. A path that is not a folder to give is refused as in `add`.
   */
  async ensure(caller: AiCaller, input: { readonly path: string }): Promise<ProjectView & { readonly created: boolean }> {
    const one = this.inspect(input.path);
    const [found] = await this.lookup(caller, [one.path]);
    if (found !== null && found !== undefined) {
      return { ...found, created: false };
    }
    return { ...(await this.add(caller, { path: input.path })), created: true };
  }

  /** For each path, the project (visible to the caller) that holds the same repo, or null; a path that is not a folder is null. One probe per repo, not per pair. */
  async lookup(caller: AiCaller, paths: readonly string[]): Promise<(ProjectView | null)[]> {
    return await lookupFolders(await this.lookupPlan(caller), paths, this.lookupGit);
  }

  /** The DB phase of `lookup`: the visible projects with their repos, as plain data. The git phase is `lookupFolders`, which needs no unit of work. */
  async lookupPlan(caller: AiCaller): Promise<LookupPlan> {
    const views: ProjectView[] = [];
    for (const project of await this.list(caller)) {
      views.push({ project, repos: await this.projects.listRepos(project.id) });
    }
    return { views };
  }

  /**
   * The folders that two or more projects the caller may view hold as a repo (a project counts once however many repos it has at the path), each with its
   * projects in the order of `list`. A folder a project `excludeProjectId` holds is left out. Folders keep the order they are first met; the path is the first spelling.
   */
  async sharedFolders(caller: AiCaller, input: { readonly excludeProjectId?: string } = {}): Promise<SharedFolder[]> {
    const groups: { path: string; projects: { id: string; name: string }[] }[] = [];
    const visible = await this.list(caller);
    const excluded = input.excludeProjectId === undefined ? undefined : visible.find((one) => one.id === input.excludeProjectId || one.slug === input.excludeProjectId)?.id;
    for (const project of visible) {
      for (const repo of await this.projects.listRepos(project.id)) {
        let group = groups.find((one) => samePlace(one.path, repo.path));
        if (group === undefined) {
          group = { path: repo.path, projects: [] };
          groups.push(group);
        }
        if (!group.projects.some((one) => one.id === project.id)) {
          group.projects.push({ id: project.id, name: project.name });
        }
      }
    }
    return groups.filter((group) => group.projects.length >= 2 && (excluded === undefined || !group.projects.some((one) => one.id === excluded)));
  }

  async get(caller: AiCaller, id: string): Promise<ProjectView> {
    const project = await this.load(caller, id, ProjectAction.View);
    return { project, repos: await this.reposOf(project) };
  }

  /** The ids of the repos whose marker answer was probed again in this run: each is probed once. */
  private readonly reprobed = new Set<string>();

  /**
   * The repos of a project. A repo stored from the `.git` files only (`probe: "marker"`, git could not be run then) is probed with git once
   * per run; when git answers now the row is stored again through `updateRepo` and the old warning is gone. Nothing else is changed.
   */
  private async reposOf(project: Project): Promise<ProjectRepo[]> {
    const repos = [...(await this.projects.listRepos(project.id))];
    for (const [index, repo] of repos.entries()) {
      if (repo.detected?.probe !== ProjectRepoProbe.Marker || this.reprobed.has(repo.id)) continue;
      this.reprobed.add(repo.id);
      try {
        const one = this.inspect(repo.path);
        if (one.detected === null || one.detected.probe === ProjectRepoProbe.Marker) continue;
        const next: ProjectRepo = { ...repo, kind: one.kind, detected: one.detected };
        await this.projects.updateRepo(next);
        repos[index] = next;
      } catch {
        // best effort: the stored row stays and the next run probes again
      }
    }
    return repos;
  }

  /** The tenant's projects the caller may view, oldest first. */
  async list(caller: AiCaller): Promise<readonly Project[]> {
    const all = await this.projects.list(this.options.tenant);
    const seen: Project[] = [];
    for (const project of all) {
      if (await this.allowed(caller, project, ProjectAction.View)) {
        seen.push(project);
      }
    }
    return seen;
  }

  /**
   * One summary per project the caller may view (the order of `list`): its repos and its chats' counts and last activity. The bindings are read per project and
   * the sessions of all of them in one `byIds` read, so a page of projects costs one session read, not one per project.
   */
  async summaries(caller: AiCaller): Promise<readonly ProjectSummary[]> {
    const projects = await this.list(caller);
    const bound = new Map<string, readonly string[]>();
    for (const project of projects) {
      bound.set(project.id, (await this.options.uow.sessionProjects.listByProject(project.id)).map((one) => one.sessionId));
    }
    const sessions = new Map((await this.options.uow.sessions.byIds([...new Set([...bound.values()].flat())])).map((session) => [session.id, session]));
    const summaries: ProjectSummary[] = [];
    for (const project of projects) {
      const chats = (bound.get(project.id) ?? []).flatMap((id) => sessions.get(id) ?? []).filter((session) => session.parentSessionId === null);
      const repos = (await this.projects.listRepos(project.id)).map(({ name, path, kind }) => ({ name, path, kind }));
      const lastActiveAt = chats.reduce<Date | null>((latest, session) => (session.updatedAt !== null && (latest === null || session.updatedAt > latest) ? session.updatedAt : latest), null);
      summaries.push({ projectId: project.id, repos, sessionCount: chats.length, openSessionCount: chats.filter((session) => session.state !== SessionState.Closed).length, lastActiveAt });
    }
    return summaries;
  }

  /** Rename (the slug and the folder stay) and pin a kind; compare-and-set on `updatedAt`. */
  async update(caller: AiCaller, id: string, input: UpdateProjectInput): Promise<ProjectView> {
    const project = await this.load(caller, id, ProjectAction.Admin);
    const expected = input.expectedUpdatedAt ?? project.updatedAt;
    const repos = await this.projects.listRepos(project.id);
    const pin = input.kind === undefined ? this.pinned(project) : input.kind;
    const next: Project = { ...project, name: input.name?.trim() || project.name, kind: pin ?? kindOfRepos(repos), updatedAt: this.stamp(project.updatedAt) };
    await this.write(next, expected);
    if (input.kind !== undefined) {
      this.writePin(project, input.kind);
    }
    return { project: next, repos };
  }

  /** Remove the project and the folder agha made for it. A linked repo stays where it is. */
  async remove(caller: AiCaller, id: string): Promise<void> {
    const project = await this.load(caller, id, ProjectAction.Admin);
    for (const repo of await this.projects.listRepos(project.id)) {
      this.options.folders?.remove(repo.path);
    }
    await this.projects.remove(project.tenant, project.id);
    const root = resolve(project.rootPath);
    const inside = relative(resolve(this.options.base), root);
    // only a folder inside the base is ever deleted
    if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) {
      rmSync(root, { recursive: true, force: true });
    }
  }

  // ---- repos ----

  async listRepos(caller: AiCaller, projectId: string): Promise<readonly ProjectRepo[]> {
    const project = await this.load(caller, projectId, ProjectAction.View);
    return await this.reposOf(project);
  }

  /** Link a folder (`path`) or clone a url (`url`) into the project. The name defaults to the folder's or the url's; a default that is taken gets a number, a given one is refused. */
  async addRepo(caller: AiCaller, projectId: string, input: AddRepoInput): Promise<ProjectRepo> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    if ((input.path === undefined) === (input.url === undefined)) {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, "give either a path or a url");
    }
    const repos = await this.projects.listRepos(project.id);
    const given = input.name?.trim() || undefined;
    const cloned = input.url === undefined ? null : this.clone(project, input.url, given, repos);
    let one: ReturnType<ProjectService["inspect"]>;
    try {
      one = this.inspect(cloned?.dest ?? (input.path as string));
      await this.refuseDuplicate(one, repos);
    } catch (error) {
      if (cloned !== null) {
        rmSync(cloned.dest, { recursive: true, force: true });
      }
      throw error;
    }
    const repo = this.repoOf(project, one, cloned?.name ?? given, repos, repos.length, cloned === null ? ProjectRepoSource.Linked : ProjectRepoSource.Cloned);
    await this.projects.addRepo(repo);
    this.options.folders?.add(repo.path);
    await this.touch(project, [...repos, repo]);
    return repo;
  }

  /**
   * Remove a repo from the project. A linked repo is only unlinked. A cloned one inside the project's repos/ folder is deleted from
   * disk, a dirty clone is refused unless `force`; a path outside repos/ is never deleted.
   */
  async removeRepo(caller: AiCaller, projectId: string, repoId: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const repos = await this.projects.listRepos(project.id);
    const repo = repos.find((one) => one.id === repoId || one.name === repoId);
    if (repo === undefined) {
      throw new SessionNotFound(AiErrorCode.ProjectRepoNotFound, `no repo '${repoId}' in project '${project.slug}'`);
    }
    const deletable = repo.source === ProjectRepoSource.Cloned && this.insideRepos(project, repo.path);
    if (deletable && options.force !== true && this.dirty(repo.path)) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDirty, `the clone '${repo.name}' has uncommitted files: remove it with force`);
    }
    await this.projects.removeRepo(project.id, repo.id);
    this.options.folders?.remove(repo.path);
    if (deletable) {
      rmSync(repo.path, { recursive: true, force: true });
    }
    await this.touch(project, repos.filter((one) => one.id !== repo.id));
  }

  /** Probe the repo again: a folder that became a git repo is `git` now (and the project `coding`); the detected data is refreshed. */
  async redetect(caller: AiCaller, projectId: string, repoId: string): Promise<ProjectRepo> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const repos = await this.projects.listRepos(project.id);
    const found = repos.find((one) => one.id === repoId || one.name === repoId);
    if (found === undefined) {
      throw new SessionNotFound(AiErrorCode.ProjectRepoNotFound, `no repo '${repoId}' in project '${project.slug}'`);
    }
    const one = this.inspect(found.path);
    const repo: ProjectRepo = { ...found, kind: one.kind, detected: one.detected };
    await this.projects.updateRepo(repo);
    await this.touch(project, repos.map((other) => (other.id === repo.id ? repo : other)));
    return repo;
  }

  // ---- people ----

  async listPeople(caller: AiCaller, projectId: string): Promise<readonly ProjectPerson[]> {
    const project = await this.load(caller, projectId, ProjectAction.View);
    return await this.options.uow.projectPeople.list(project.id);
  }

  /** Add a person, or change their role (default viewer). The owner is always the owner: adding them is refused. */
  async addPerson(caller: AiCaller, projectId: string, input: AddPersonInput): Promise<ProjectPerson> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const person = input.person.trim();
    if (person === "") {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, "a person needs an id");
    }
    if (person === project.ownerId) {
      throw new SessionRefused(AiErrorCode.ProjectOwnerRequired, `'${person}' owns project '${project.slug}'`);
    }
    const row = newProjectPerson({ projectId: project.id, person, role: input.role ?? ProjectRole.Viewer });
    await this.options.uow.projectPeople.add(row);
    return row;
  }

  /** Remove a person; one who is not in the list is a no-op. The owner cannot be removed. */
  async removePerson(caller: AiCaller, projectId: string, person: string): Promise<void> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    if (person === project.ownerId) {
      throw new SessionRefused(AiErrorCode.ProjectOwnerRequired, `the owner of project '${project.slug}' cannot be removed`);
    }
    await this.options.uow.projectPeople.remove(project.id, person);
  }

  // ---- internals ----

  /** The access decision for one project: the policy plus the project's people rows. */
  private async allowed(caller: AiCaller, project: Project, action: ProjectAction): Promise<boolean> {
    const people = await this.options.uow.projectPeople.list(project.id);
    return projectAllowed(withProjectPeople(this.options.access, people, this.options.tenant), caller, project, action);
  }

  private insideRepos(project: Project, path: string): boolean {
    const inside = relative(resolve(project.rootPath, "repos"), resolve(path));
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  }

  /** A clone with uncommitted files, or one git cannot read, is dirty. */
  private dirty(path: string): boolean {
    if (!existsSync(path)) {
      return false;
    }
    try {
      return this.git(["status", "--porcelain"], path) !== "";
    } catch {
      return true;
    }
  }

  private async refuseDuplicate(one: ReturnType<ProjectService["inspect"]>, repos: readonly ProjectRepo[]): Promise<void> {
    for (const existing of repos) {
      if (sameRepo(one.keys, dedupeKeys(existing.path, probeOrMarker(existing.path, { runGit: this.git }).probe))) {
        throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `'${one.path}' is already in the project as '${existing.name}'`);
      }
    }
  }

  /** `git clone` into <rootPath>/repos/<name>; a failure removes what git left and says why, with no credential. */
  private clone(project: Project, url: string, given: string | undefined, repos: readonly ProjectRepo[]): { dest: string; name: string } {
    const parsed = parseCloneUrl(url.trim());
    if (parsed === null) {
      throw new SessionRefused(AiErrorCode.ProjectUrlInvalid, `'${redactUrl(url)}' is not a url to clone (https, ssh, or user@host:path)`);
    }
    const used = new Set(repos.map((repo) => repo.name));
    if (given !== undefined && used.has(given)) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `the project already has a repo named '${given}'`);
    }
    let name = given ?? parsed.repoName;
    const stem = name;
    for (let n = 2; given === undefined && used.has(name); n++) {
      name = `${stem}-${n}`;
    }
    const dest = join(project.rootPath, "repos", name);
    if (existsSync(dest)) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `'${name}' already exists in the project's repos folder`);
    }
    mkdirSync(join(project.rootPath, "repos"), { recursive: true });
    try {
      this.git(["clone", "--", parsed.url, dest], undefined, { timeoutMs: CLONE_TIMEOUT_MS });
    } catch (error) {
      rmSync(dest, { recursive: true, force: true });
      const message = error instanceof Error ? error.message : String(error);
      throw new SessionRefused(AiErrorCode.ProjectCloneFailed, redactUrl(message).replace(parsed.url, redactUrl(parsed.url)));
    }
    return { dest, name };
  }


  /** The project, when the caller may do `action`: one the caller may not even view is not found. */
  async load(caller: AiCaller, id: string, action: ProjectAction): Promise<Project> {
    const project = (await this.projects.get(this.options.tenant, id)) ?? (await this.projects.getBySlug(this.options.tenant, id));
    if (project === null || !(await this.allowed(caller, project, ProjectAction.View))) {
      throw new SessionNotFound(AiErrorCode.ProjectNotFound, `no project '${id}'`);
    }
    if (action === ProjectAction.Admin && !(await this.allowed(caller, project, ProjectAction.Admin))) {
      throw new SessionForbidden(AiErrorCode.ProjectForbidden, `you may not change project '${project.slug}'`);
    }
    return project;
  }

  /** A path checked as a workspace folder, probed with git, and the keys that say two paths are one repo. */
  private inspect(path: string) {
    let real: string;
    try {
      real = validWorkspaceFolder(path);
    } catch (error) {
      if (error instanceof WorkspaceFolderRefused) {
        throw new SessionRefused(AiErrorCode.ProjectPathInvalid, error.message);
      }
      throw error;
    }
    // git answers; when it cannot (not on PATH, too slow, "dubious ownership") the .git files are read instead and the record says so
    const found = probeOrMarker(real, { runGit: this.git });
    const probe = found.probe;
    if (probe.kind === "error") {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, `git refused '${real}': ${probe.message}`);
    }
    const keys = dedupeKeys(real, probe);
    if (probe.kind !== "repo") {
      return { path: real, kind: ProjectRepoKind.Folder, detected: null as ProjectRepoDetected | null, keys };
    }
    const remotes = (found.remotes ?? readRemotes(probe.root, this.git)).map((remote) => ({
      name: remote.name,
      url: remote.url,
      host: remote.parsed?.host ?? null,
      owner: remote.parsed?.owner ?? null,
      repo: remote.parsed?.repo ?? null,
      forge: remote.parsed?.forge ?? null,
    }));
    const detected: ProjectRepoDetected = { gitRoot: probe.root, branch: probe.branch, defaultBranch: probe.defaultBranch, remotes, probe: found.via === "marker" ? ProjectRepoProbe.Marker : ProjectRepoProbe.Git };
    if (found.warning !== null) {
      detected.warning = found.warning;
    }
    return { path: real, kind: ProjectRepoKind.Git, detected, keys };
  }

  private repoOf(project: Project, one: ReturnType<ProjectService["inspect"]>, name: string | undefined, taken: readonly ProjectRepo[], position: number, source: ProjectRepoSource = ProjectRepoSource.Linked): ProjectRepo {
    const used = new Set(taken.map((repo) => repo.name));
    let chosen = name ?? (basename(one.path) || "repo");
    if (name !== undefined && used.has(name)) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `the project already has a repo named '${name}'`);
    }
    const stem = chosen;
    for (let n = 2; used.has(chosen); n++) {
      chosen = `${stem}-${n}`;
    }
    return newProjectRepo({ projectId: project.id, name: chosen, path: one.path, source, kind: one.kind, position, detected: one.detected });
  }

  /** The time of a write: never the same as the one it replaces, so a stale copy is told apart. */
  private stamp(previous: Date): Date {
    const now = this.clock.now();
    return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
  }

  private pinned(project: Project): ProjectKind | null {
    try {
      const value = (JSON.parse(readFileSync(join(project.rootPath, PROJECT_PIN_FILE), "utf8")) as { kind?: unknown }).kind;
      return value === ProjectKind.Coding || value === ProjectKind.Folder ? value : null;
    } catch {
      return null;
    }
  }

  private writePin(project: Project, kind: ProjectKind | null): void {
    if (!existsSync(project.rootPath)) {
      return;
    }
    const file = join(project.rootPath, PROJECT_PIN_FILE);
    if (kind === null) {
      rmSync(file, { force: true });
    } else {
      writeFileSync(file, JSON.stringify({ kind }, null, 2), "utf8");
    }
  }

  private kindFor(project: Project, repos: readonly Pick<ProjectRepo, "kind">[]): ProjectKind {
    return this.pinned(project) ?? kindOfRepos(repos);
  }

  /** The repos changed: recompute the kind and move `updatedAt`, so another writer's stale copy is refused. */
  private async touch(project: Project, repos: readonly Pick<ProjectRepo, "kind">[]): Promise<void> {
    await this.write({ ...project, kind: this.kindFor(project, repos), updatedAt: this.stamp(project.updatedAt) }, project.updatedAt);
  }

  private async write(next: Project, expected: Date): Promise<void> {
    if (!(await this.projects.update(next, expected))) {
      throw new SessionConflict(AiErrorCode.ProjectConflict, `project '${next.slug}' changed since it was read: read it again`);
    }
  }
}
