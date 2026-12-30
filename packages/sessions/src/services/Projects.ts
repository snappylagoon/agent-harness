
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, isAbsolute } from "node:path";

import { WorkspaceFolderRefused, samePlace, validWorkspaceFolder } from "@agent-harness/agent";
import { AiErrorCode, ProjectKind, ProviderId, ProjectRepoKind, ProjectRepoProbe, ProjectRepoSource, ProjectRole, systemClock } from "@agent-harness/core";
import type { AiCaller, Clock } from "@agent-harness/core";
import { dedupeKeys, parseCloneUrl, probeOrMarkerAsync, readRemotes, redactUrl, runGitAsync, sameRepo } from "@agent-harness/project-git";
import type { GitRunnerLike } from "@agent-harness/project-git";

import { ProjectAction, projectAllowed, withProjectPeople } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { SessionState, newProject, newProjectPerson, newProjectRepo } from "../records";
import type { Project, ProjectPerson, ProjectRepo, ProjectRepoDetected } from "../records";
import { TransactionOwnership, type ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { RenameProjectInput, ProjectRenameReceipt } from "../repositories/Projects";
import { outsideSafe } from "./OutsideUnit";

export type ProjectServiceOptions = {
  readonly uow: ISessionUnitOfWork;
  readonly access: IAccessPolicy;
  readonly tenant: string;
  readonly base: string;
  readonly clock?: Clock;
  readonly runGit?: GitRunnerLike;
};

export const PROJECT_SUBFOLDERS = ["workspaces", "repos", "scratch"] as const;
export const PROJECT_PIN_FILE = "project.json";

export type CreateProjectInput = { readonly name: string; readonly repos?: readonly string[] };
export type UpdateProjectInput = {
  readonly name?: string;
  readonly kind?: ProjectKind | null;
  /** null removes the pinned tracker; absent keeps it. */
  readonly tracker?: TrackerPin | null;
  readonly expectedUpdatedAt?: Date;
};
export type AddRepoInput = { readonly path?: string; readonly url?: string; readonly name?: string };
export type RepoInspection = {
  readonly path: string;
  readonly kind: "git" | "folder";
  readonly name: string;
  readonly gitRoot: string | null;
  readonly branch: string | null;
  readonly alreadyLinked: boolean;
};
export type AddPersonInput = { readonly person: string; readonly role?: ProjectRole };
export const CLONE_TIMEOUT_MS = 300_000;
/** The issue tracker pinned for a project: kept in the pin file beside the pinned kind. */
export type TrackerPin = { readonly provider: ProviderId; readonly host?: string; readonly project: string };
export type ProjectView = { readonly project: Project; readonly repos: readonly ProjectRepo[]; readonly tracker?: TrackerPin | null };

export type ProjectSummary = {
  readonly projectId: string;
  readonly repos: readonly Pick<ProjectRepo, "name" | "path" | "kind">[];
  readonly sessionCount: number;
  readonly openSessionCount: number;
  readonly lastActiveAt: Date | null;
};

export type SharedFolder = { readonly path: string; readonly projects: readonly { readonly id: string; readonly name: string }[] };

export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "project" : slug.slice(0, 60);
}

type Pin = { readonly kind: ProjectKind | null; readonly tracker: TrackerPin | null };

const PROVIDER_IDS: readonly string[] = Object.values(ProviderId);

function trackerOf(value: unknown): TrackerPin | null {
  if (typeof value !== "object" || value === null) return null;
  const { provider, host, project } = value as { provider?: unknown; host?: unknown; project?: unknown };
  if (typeof provider !== "string" || !PROVIDER_IDS.includes(provider) || typeof project !== "string" || project === "") return null;
  return { provider: provider as ProviderId, ...(typeof host === "string" && host !== "" ? { host } : {}), project };
}

export function kindOfRepos(repos: readonly Pick<ProjectRepo, "kind">[]): ProjectKind {
  return repos.some((repo) => repo.kind === ProjectRepoKind.Git) ? ProjectKind.Coding : ProjectKind.Folder;
}

export class ProjectService {
  private readonly clock: Clock;
  private readonly git: GitRunnerLike;

  constructor(private readonly options: ProjectServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.git = outsideSafe(options.uow, options.runGit ?? runGitAsync);
  }

  private get projects() {
    return this.options.uow.projects;
  }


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
    const checked = await Promise.all((input.repos ?? []).map(async (path) => await this.inspect(path)));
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
      repos.push(repo);
    }
    const kind = kindOfRepos(repos);
    if (kind !== project.kind) {
      project.kind = kind;
      await this.projects.update(project, project.updatedAt);
    }
    return { project, repos };
  }

  async add(caller: AiCaller, input: { readonly path: string }): Promise<ProjectView> {
    return await this.create(caller, { name: basename(resolve(input.path)) || "project", repos: [input.path] });
  }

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
    return { project, repos: await this.reposOf(project), tracker: this.readPin(project).tracker };
  }

  private readonly reprobed = new Set<string>();

  private async reposOf(project: Project): Promise<ProjectRepo[]> {
    const repos = [...(await this.projects.listRepos(project.id))];
    for (const [index, repo] of repos.entries()) {
      if (repo.detected?.probe !== ProjectRepoProbe.Marker || this.reprobed.has(repo.id)) continue;
      this.reprobed.add(repo.id);
      try {
        const one = await this.inspect(repo.path);
        if (one.detected === null || one.detected.probe === ProjectRepoProbe.Marker) continue;
        const next: ProjectRepo = { ...repo, kind: one.kind, detected: one.detected };
        await this.projects.updateRepo(next);
        repos[index] = next;
      } catch {
      }
    }
    return repos;
  }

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

  /** Database-only rename. The host supplies caller/tenant; commit remains with its unit owner. */
  async rename(caller: AiCaller, id: string, input: RenameProjectInput): Promise<ProjectRenameReceipt> {
    if (typeof input.name !== "string" || input.name.trim() === "" || input.name.length > 200 ||
        typeof input.operationId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(input.operationId) ||
        !(input.expectedUpdatedAt instanceof Date) || !Number.isFinite(input.expectedUpdatedAt.getTime())) {
      throw new SessionRefused(AiErrorCode.InvalidInput, "rename requires a bounded name, operation ID and expected revision");
    }
    // Snapshot the original command before awaiting capabilities, authorization or a lease.
    const command = { name: input.name, operationId: input.operationId, expectedUpdatedAt: new Date(input.expectedUpdatedAt.getTime()) };
    const rename = this.projects.renameOnce;
    const transaction = await this.options.uow.transactionCapabilities?.();
    if (typeof rename !== "function" || transaction?.afterCommit !== true ||
        (transaction.ownership !== TransactionOwnership.Owned && transaction.ownership !== TransactionOwnership.Borrowed)) {
      throw new SessionRefused(AiErrorCode.ProjectConflict, "storage does not support transactional project rename receipts");
    }
    const project = await this.load(caller, id, ProjectAction.Admin, { lock: true });
    return await rename.call(this.projects, project, caller, command);
  }

  async update(caller: AiCaller, id: string, input: UpdateProjectInput): Promise<ProjectView> {
    const project = await this.load(caller, id, ProjectAction.Admin);
    const expected = input.expectedUpdatedAt ?? project.updatedAt;
    const repos = await this.projects.listRepos(project.id);
    const old = this.readPin(project);
    const pin = input.kind === undefined ? old.kind : input.kind;
    const tracker = input.tracker === undefined ? old.tracker : input.tracker;
    const next: Project = { ...project, name: input.name?.trim() || project.name, kind: pin ?? kindOfRepos(repos), updatedAt: this.stamp(project.updatedAt) };
    await this.write(next, expected);
    if (input.kind !== undefined || input.tracker !== undefined) {
      this.writePin(project, { kind: pin, tracker });
    }
    return { project: next, repos, tracker };
  }

  async remove(caller: AiCaller, id: string): Promise<void> {
    const project = await this.load(caller, id, ProjectAction.Admin);
    for (const repo of await this.projects.listRepos(project.id)) {
    }
    await this.projects.remove(project.tenant, project.id);
    const root = resolve(project.rootPath);
    const inside = relative(resolve(this.options.base), root);
    if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) {
      rmSync(root, { recursive: true, force: true });
    }
  }


  async listRepos(caller: AiCaller, projectId: string): Promise<readonly ProjectRepo[]> {
    const project = await this.load(caller, projectId, ProjectAction.View);
    return await this.reposOf(project);
  }

  async inspectRepo(caller: AiCaller, projectId: string, path: string): Promise<RepoInspection> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const one = await this.inspect(path);
    const repos = await this.projects.listRepos(project.id);
    const alreadyLinked = (await this.duplicateOf(one, repos)) !== undefined;
    return {
      path: one.path,
      kind: one.kind,
      name: basename(one.path) || "repo",
      gitRoot: one.detected === null ? null : resolve(one.detected.gitRoot),
      branch: one.detected?.branch ?? null,
      alreadyLinked,
    };
  }

  async addRepo(caller: AiCaller, projectId: string, input: AddRepoInput): Promise<ProjectRepo> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    if ((input.path === undefined) === (input.url === undefined)) {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, "give either a path or a url");
    }
    const repos = await this.projects.listRepos(project.id);
    const given = input.name?.trim() || undefined;
    const cloned = input.url === undefined ? null : await this.clone(project, input.url, given, repos);
    let one: Awaited<ReturnType<ProjectService["inspect"]>>;
    try {
      one = await this.inspect(cloned?.dest ?? (input.path as string));
      await this.refuseDuplicate(one, repos);
    } catch (error) {
      if (cloned !== null) {
        rmSync(cloned.dest, { recursive: true, force: true });
      }
      throw error;
    }
    const repo = this.repoOf(project, one, cloned?.name ?? given, repos, repos.length, cloned === null ? ProjectRepoSource.Linked : ProjectRepoSource.Cloned);
    await this.projects.addRepo(repo);
    await this.touch(project, [...repos, repo]);
    return repo;
  }

  async removeRepo(caller: AiCaller, projectId: string, repoId: string, options: { readonly force?: boolean } = {}): Promise<void> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const repos = await this.projects.listRepos(project.id);
    const repo = repos.find((one) => one.id === repoId || one.name === repoId);
    if (repo === undefined) {
      throw new SessionNotFound(AiErrorCode.ProjectRepoNotFound, `no repo '${repoId}' in project '${project.slug}'`);
    }
    const deletable = repo.source === ProjectRepoSource.Cloned && this.insideRepos(project, repo.path);
    if (deletable && options.force !== true && (await this.dirty(repo.path))) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDirty, `the clone '${repo.name}' has uncommitted files: remove it with force`);
    }
    await this.projects.removeRepo(project.id, repo.id);
    if (deletable) {
      rmSync(repo.path, { recursive: true, force: true });
    }
    await this.touch(project, repos.filter((one) => one.id !== repo.id));
  }

  async redetect(caller: AiCaller, projectId: string, repoId: string): Promise<ProjectRepo> {
    const project = await this.load(caller, projectId, ProjectAction.Admin);
    const repos = await this.projects.listRepos(project.id);
    const found = repos.find((one) => one.id === repoId || one.name === repoId);
    if (found === undefined) {
      throw new SessionNotFound(AiErrorCode.ProjectRepoNotFound, `no repo '${repoId}' in project '${project.slug}'`);
    }
    const one = await this.inspect(found.path);
    const repo: ProjectRepo = { ...found, kind: one.kind, detected: one.detected };
    await this.projects.updateRepo(repo);
    await this.touch(project, repos.map((other) => (other.id === repo.id ? repo : other)));
    return repo;
  }


  async listPeople(caller: AiCaller, projectId: string): Promise<readonly ProjectPerson[]> {
    const project = await this.load(caller, projectId, ProjectAction.View);
    return await this.options.uow.projectPeople.list(project.id);
  }

  async addPerson(caller: AiCaller, projectId: string, input: AddPersonInput): Promise<ProjectPerson> {
    const project = await this.load(caller, projectId, ProjectAction.Admin, { lock: true });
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

  async removePerson(caller: AiCaller, projectId: string, person: string): Promise<void> {
    const project = await this.load(caller, projectId, ProjectAction.Admin, { lock: true });
    if (person === project.ownerId) {
      throw new SessionRefused(AiErrorCode.ProjectOwnerRequired, `the owner of project '${project.slug}' cannot be removed`);
    }
    await this.options.uow.projectPeople.remove(project.id, person);
  }


  private async allowed(caller: AiCaller, project: Project, action: ProjectAction): Promise<boolean> {
    const people = await this.options.uow.projectPeople.list(project.id);
    return projectAllowed(withProjectPeople(this.options.access, people, this.options.tenant), caller, project, action);
  }

  private insideRepos(project: Project, path: string): boolean {
    const inside = relative(resolve(project.rootPath, "repos"), resolve(path));
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  }

  private async dirty(path: string): Promise<boolean> {
    if (!existsSync(path)) {
      return false;
    }
    try {
      return (await this.git(["status", "--porcelain"], path)) !== "";
    } catch {
      return true;
    }
  }

  private async duplicateOf(one: Awaited<ReturnType<ProjectService["inspect"]>>, repos: readonly ProjectRepo[]): Promise<ProjectRepo | undefined> {
    for (const existing of repos) {
      if (sameRepo(one.keys, dedupeKeys(existing.path, (await probeOrMarkerAsync(existing.path, { runGit: this.git })).probe))) {
        return existing;
      }
    }
    return undefined;
  }

  private async refuseDuplicate(one: Awaited<ReturnType<ProjectService["inspect"]>>, repos: readonly ProjectRepo[]): Promise<void> {
    const existing = await this.duplicateOf(one, repos);
    if (existing !== undefined) {
      throw new SessionConflict(AiErrorCode.ProjectRepoDuplicate, `'${one.path}' is already in the project as '${existing.name}'`);
    }
  }

  private async clone(project: Project, url: string, given: string | undefined, repos: readonly ProjectRepo[]): Promise<{ dest: string; name: string }> {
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
      await this.git(["clone", "--", parsed.url, dest], undefined, { timeoutMs: CLONE_TIMEOUT_MS });
    } catch (error) {
      rmSync(dest, { recursive: true, force: true });
      const message = error instanceof Error ? error.message : String(error);
      throw new SessionRefused(AiErrorCode.ProjectCloneFailed, redactUrl(message).replace(parsed.url, redactUrl(parsed.url)));
    }
    return { dest, name };
  }


  async load(caller: AiCaller, id: string, action: ProjectAction, options: { readonly lock?: boolean } = {}): Promise<Project> {
    const found = (await this.projects.get(this.options.tenant, id)) ?? (await this.projects.getBySlug(this.options.tenant, id));
    const project = found !== null && options.lock === true
      ? await this.projects.get(this.options.tenant, found.id, { lock: true }) : found;
    if (project === null || !(await this.allowed(caller, project, ProjectAction.View))) {
      throw new SessionNotFound(AiErrorCode.ProjectNotFound, `no project '${id}'`);
    }
    if (action === ProjectAction.Admin && !(await this.allowed(caller, project, ProjectAction.Admin))) {
      throw new SessionForbidden(AiErrorCode.ProjectForbidden, `you may not change project '${project.slug}'`);
    }
    return project;
  }

  private async inspect(path: string) {
    let real: string;
    try {
      real = validWorkspaceFolder(path);
    } catch (error) {
      if (error instanceof WorkspaceFolderRefused) {
        throw new SessionRefused(AiErrorCode.ProjectPathInvalid, error.message);
      }
      throw error;
    }
    const found = await probeOrMarkerAsync(real, { runGit: this.git });
    const probe = found.probe;
    if (probe.kind === "error") {
      throw new SessionRefused(AiErrorCode.ProjectPathInvalid, `git refused '${real}': ${probe.message}`);
    }
    const keys = dedupeKeys(real, probe);
    if (probe.kind !== "repo") {
      return { path: real, kind: ProjectRepoKind.Folder, detected: null as ProjectRepoDetected | null, keys };
    }
    const remotes = (found.remotes ?? (await readRemotes(probe.root, this.git))).map((remote) => ({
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

  private repoOf(project: Project, one: Awaited<ReturnType<ProjectService["inspect"]>>, name: string | undefined, taken: readonly ProjectRepo[], position: number, source: ProjectRepoSource = ProjectRepoSource.Linked): ProjectRepo {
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

  private stamp(previous: Date): Date {
    const now = this.clock.now();
    return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
  }

  private readPin(project: Project): Pin {
    try {
      const file = JSON.parse(readFileSync(join(project.rootPath, PROJECT_PIN_FILE), "utf8")) as { kind?: unknown; tracker?: unknown };
      return { kind: file.kind === ProjectKind.Coding || file.kind === ProjectKind.Folder ? file.kind : null, tracker: trackerOf(file.tracker) };
    } catch {
      return { kind: null, tracker: null };
    }
  }

  private pinned(project: Project): ProjectKind | null {
    return this.readPin(project).kind;
  }

  private writePin(project: Project, pin: Pin): void {
    if (!existsSync(project.rootPath)) {
      return;
    }
    const file = join(project.rootPath, PROJECT_PIN_FILE);
    if (pin.kind === null && pin.tracker === null) {
      rmSync(file, { force: true });
    } else {
      writeFileSync(file, JSON.stringify({ ...(pin.kind === null ? {} : { kind: pin.kind }), ...(pin.tracker === null ? {} : { tracker: pin.tracker }) }, null, 2), "utf8");
    }
  }

  private kindFor(project: Project, repos: readonly Pick<ProjectRepo, "kind">[]): ProjectKind {
    return this.pinned(project) ?? kindOfRepos(repos);
  }

  private async touch(project: Project, repos: readonly Pick<ProjectRepo, "kind">[]): Promise<void> {
    await this.write({ ...project, kind: this.kindFor(project, repos), updatedAt: this.stamp(project.updatedAt) }, project.updatedAt);
  }

  private async write(next: Project, expected: Date): Promise<void> {
    if (!(await this.projects.update(next, expected))) {
      throw new SessionConflict(AiErrorCode.ProjectConflict, `project '${next.slug}' changed since it was read: read it again`);
    }
  }
}
