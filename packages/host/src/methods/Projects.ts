import { dirname, join, resolve } from "node:path";

import { WorkspaceAccess, workspaceFolderStore } from "@agent-harness/agent";
import { PROJECTS_ENV } from "@agent-harness/core";
import type { AiCaller, ProjectKind, ProjectRole } from "@agent-harness/core";
import { runGitAsync, type GitRunner } from "@agent-harness/plugin-projects";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { EventType } from "@agent-harness/event-bus";
import type { Project, ProjectPerson, ProjectRepo } from "@agent-harness/sessions";
import { lookupFolders, MemorySetupApprovalStore, ProjectService, ProjectWorkspaceService, setupApprovalStore, TaskFolderPublishKind, getSessionProject, unbindSessionWorkspace } from "@agent-harness/sessions/services";
import type { ISessionUnitOfWork, LineageRecord } from "@agent-harness/sessions";
import type { ProjectWorkspaceServiceOptions, ISetupApprovalStore, CreateWorkspaceInput, TaskFolderPublish, ExternalWorktree, WorkspaceCreated, WorkspaceRemoved, WorkspaceState, GetSessionProjectInput, GetSessionProjectOutput, ProjectFolderRegistry, ProjectSummary, SharedFolder, ProjectView, UpdateProjectInput } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { writerOf } from "../ProjectBinding";
import { publishHostEvent } from "./Changes";
import { statusServiceOf } from "./ProjectWorkspaceStatus";
import { worktreeWatchOf } from "./ProjectWorktreeWatch";
import type { WorkspaceStatusView } from "./ProjectWorkspaceStatus";

/**
 * The host's methods of projects (docs/PROJECTS.md): a named folder under the projects base that holds one or many repos. They are the
 * `ProjectService` run in a unit of work that is committed when the method returns. The service asks the access policy; a repo's folder is
 * also given to the file tools through the list of workspace folders, when the host keeps one.
 */

type ProjectsHost = Pick<IHost, "kernel" | "tenant" | "withEnv" | "workspaceFoldersFile" | "projectsBase" | "projectsGit" | "bus" | "listProjectWorkspaces" | "listProjectExternalWorktrees">;

/** The projects base: the host's option, else the environment variable, else `projects` in the working directory. Absolute. */
export function projectsBaseOf(option: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const named = option ?? (env[PROJECTS_ENV] === "" ? undefined : env[PROJECTS_ENV]);
  return resolve(named ?? "projects");
}

const SETUP_APPROVALS_FILE = "workspace-setup-approvals.json";
const memoryApprovals = new WeakMap<object, ISetupApprovalStore>();

/** The approved setup commands: a JSON file next to the workspace folders file, else one in-memory store per host. */
function approvalsOf(host: ProjectsHost): ISetupApprovalStore {
  const file = host.workspaceFoldersFile;
  if (file !== null) return setupApprovalStore(join(dirname(file), SETUP_APPROVALS_FILE));
  let store = memoryApprovals.get(host.kernel);
  if (store === undefined) {
    store = new MemorySetupApprovalStore();
    memoryApprovals.set(host.kernel, store);
  }
  return store;
}

/** What the file tools may reach: a repo is added with `ask` access (a write asks first), and taken away with the repo. */
function registryOf(host: ProjectsHost): ProjectFolderRegistry | null {
  const file = host.workspaceFoldersFile;
  if (file === null) {
    return null;
  }
  const store = workspaceFolderStore(file);
  return { add: (path) => void store.add(path, WorkspaceAccess.Ask), remove: (path) => void store.remove(path) };
}

/**
 * The runner the sync paths (add, clone, remove, create) get: the host's own runner, or none (the service then uses its sync runner) when the host
 * runs the async default. The async default serves the git phases that run outside the lease (`lookupFolders`, `listFromPlan`).
 */
function syncGitOf(host: ProjectsHost): GitRunner | undefined {
  return host.projectsGit === runGitAsync ? undefined : (host.projectsGit as GitRunner);
}

async function run<T>(host: ProjectsHost, work: (service: ProjectService) => Promise<T>): Promise<T> {
  const folders = registryOf(host);
  return await host.withEnv((env) => work(new ProjectService({ uow: env.uow, access: liveAccess(host.kernel.root), tenant: host.tenant, base: host.projectsBase, runGit: syncGitOf(host), folders })));
}

export type CallerInput = { readonly caller: AiCaller };

/** The project a session works in and its task folder (`project` null when bound to none). */
export async function hostGetSessionProject(host: Pick<IHost, "withEnv">, input: GetSessionProjectInput): Promise<SessionProjectView> {
  return await host.withEnv(async (env) => await withWriter(env, await getSessionProject(env, input)));
}

/** What the project methods of a session answer: the binding and the writer of its task folder (null with no task folder or no open writer). */
export type SessionProjectView = GetSessionProjectOutput & { readonly writer: string | null };

async function withWriter(env: { readonly uow: ISessionUnitOfWork }, out: GetSessionProjectOutput): Promise<SessionProjectView> {
  if (out.project === null || out.workspace === null) {
    return { ...out, writer: null };
  }
  return { ...out, writer: await writerOf(env.uow, out.project.id, out.workspace) };
}

export async function hostCreateProject(host: ProjectsHost, input: CallerInput & { readonly name: string; readonly repos?: readonly string[] }): Promise<ProjectView> {
  return await run(host, (service) => service.create(input.caller, { name: input.name, repos: input.repos }));
}

export async function hostAddProject(host: ProjectsHost, input: CallerInput & { readonly path: string }): Promise<ProjectView> {
  return await run(host, (service) => service.add(input.caller, { path: input.path }));
}

export async function hostGetProject(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<ProjectView> {
  return await run(host, (service) => service.get(input.caller, input.projectId));
}

export async function hostListProjects(host: ProjectsHost, input: CallerInput): Promise<Project[]> {
  return [...(await run(host, (service) => service.list(input.caller)))];
}

export async function hostListProjectSummaries(host: ProjectsHost, input: CallerInput): Promise<ProjectSummary[]> {
  return [...(await run(host, (service) => service.summaries(input.caller)))];
}

export async function hostListSharedFolders(host: ProjectsHost, input: CallerInput & { readonly excludeProjectId?: string }): Promise<SharedFolder[]> {
  return await run(host, (service) => service.sharedFolders(input.caller, { excludeProjectId: input.excludeProjectId }));
}

export async function hostUpdateProject(host: ProjectsHost, input: CallerInput & UpdateProjectInput & { readonly projectId: string }): Promise<ProjectView> {
  const { caller, projectId, ...changes } = input;
  return await run(host, (service) => service.update(caller, projectId, changes));
}

export async function hostRemoveProject(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<Record<string, never>> {
  await run(host, (service) => service.remove(input.caller, input.projectId));
  return {};
}

export async function hostListProjectRepos(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<ProjectRepo[]> {
  return [...(await run(host, (service) => service.listRepos(input.caller, input.projectId)))];
}

export async function hostAddProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly path?: string; readonly url?: string; readonly name?: string }): Promise<ProjectRepo> {
  return await run(host, (service) => service.addRepo(input.caller, input.projectId, { path: input.path, url: input.url, name: input.name }));
}

export async function hostRemoveProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly repoId: string; readonly force?: boolean }): Promise<Record<string, never>> {
  await run(host, (service) => service.removeRepo(input.caller, input.projectId, input.repoId, { force: input.force }));
  return {};
}

export async function hostListProjectPeople(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<ProjectPerson[]> {
  return [...(await run(host, (service) => service.listPeople(input.caller, input.projectId)))];
}

export async function hostAddProjectPerson(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly person: string; readonly role?: ProjectRole }): Promise<ProjectPerson> {
  return await run(host, (service) => service.addPerson(input.caller, input.projectId, { person: input.person, role: input.role }));
}

export async function hostRemoveProjectPerson(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly person: string }): Promise<Record<string, never>> {
  await run(host, (service) => service.removePerson(input.caller, input.projectId, input.person));
  return {};
}

export async function hostRedetectProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly repoId: string }): Promise<ProjectRepo> {
  return await run(host, (service) => service.redetect(input.caller, input.projectId, input.repoId));
}

const TASK_FOLDER_EVENT = { [TaskFolderPublishKind.Created]: EventType.TaskFolderCreated, [TaskFolderPublishKind.Removed]: EventType.TaskFolderRemoved } as const;

/**
 * The task folders of a project (docs/PROJECTS.md, "Task folders and worktrees"): the `ProjectWorkspaceService` over the same project service.
 * A setup command is never run here. Each repo reports its `setup` as approved, needs_approval or refused, from the approval store
 * (`approvalsOf`); the app runs an approved command in a terminal pane.
 */
async function runWorkspaces<T>(host: ProjectsHost, work: (service: ProjectWorkspaceService) => Promise<T>): Promise<T> {
  return await host.withEnv((env) => work(workspaceServiceOf(host, env)));
}

function workspaceServiceOf(host: ProjectsHost, env: { readonly uow: ISessionUnitOfWork; readonly hooks: ProjectWorkspaceServiceOptions["hooks"] }, git: GitRunner | undefined = syncGitOf(host)): ProjectWorkspaceService {
  const access = liveAccess(host.kernel.root);
  const projects = new ProjectService({ uow: env.uow, access, tenant: host.tenant, base: host.projectsBase, runGit: git, folders: registryOf(host) });
  const publish: TaskFolderPublish = (kind, data) => publishHostEvent(host, TASK_FOLDER_EVENT[kind], data.project_id, { ...data });
  return new ProjectWorkspaceService({ uow: env.uow, access, tenant: host.tenant, projects, hooks: env.hooks, approvals: approvalsOf(host), publish, scanner: worktreeWatchOf(host).scanner, ...(git === undefined ? {} : { runGit: git }) });
}

export async function hostCreateProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string } & CreateWorkspaceInput): Promise<WorkspaceCreated> {
  const { caller, projectId, ...rest } = input;
  const created = await runWorkspaces(host, (service) => service.create(caller, projectId, rest));
  statusServiceOf(host).created(projectId, created);
  return created;
}

/** The git state of the task folders of a project (one, or all), from the host's watched snapshot; `refresh` reads git now. */
export async function hostProjectWorkspaceStatus(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name?: string | undefined; readonly refresh?: boolean | undefined }): Promise<WorkspaceStatusView[]> {
  return await statusServiceOf(host).status(input);
}

export async function hostListProjectWorkspaces(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<WorkspaceState[]> {
  // the database phase holds the lease and commits; the git phase (scan, probe) runs after it, with the host's async runner and no lease
  const { service, plan } = await host.withEnv(async (env) => {
    const one = workspaceServiceOf(host, env, host.projectsGit as GitRunner);
    return { service: one, plan: await one.listPlan(input.caller, input.projectId) };
  });
  const moved: { repo: ProjectRepo; root: string }[] = [];
  const states = await service.listFromPlan(plan, async (repo, root) => void moved.push({ repo, root }));
  // a moved git root is stored in a short lease of its own; a failure is ignored (the next call probes again)
  if (moved.length > 0) {
    await host.withEnv(async (env) => {
      for (const { repo, root } of moved) {
        if (repo.detected !== null) await env.uow.projects.updateRepo({ ...repo, detected: { ...repo.detected, gitRoot: root } }).catch(() => undefined);
      }
    }).catch(() => undefined);
  }
  return [...states];
}

export async function hostListProjectExternalWorktrees(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<{ external: ExternalWorktree[]; warnings: string[] }> {
  const { external, warnings, commonDirs } = await runWorkspaces(host, (service) => service.discoverExternal(input.caller, input.projectId));
  // the repositories that were read are watched, so a worktree made or removed outside the app is announced
  worktreeWatchOf(host).watch(input.projectId, commonDirs);
  return { external, warnings };
}

export async function hostListWorkspaceLineage(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<LineageRecord[]> {
  return [...(await runWorkspaces(host, (service) => service.lineage(input.caller, input.projectId)))];
}

export async function hostRemoveProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name: string; readonly force?: boolean }): Promise<WorkspaceRemoved> {
  const removed = await runWorkspaces(host, (service) => service.remove(input.caller, input.projectId, input.name, { force: input.force }));
  statusServiceOf(host).removed(input.projectId, input.name);
  return removed;
}

/** The project a given folder is in: its id and kind (`workspace.folders.add` and `.list` carry it). */
export type FolderProject = { readonly id: string; readonly kind: ProjectKind };

const folderProjectOf = (view: ProjectView): FolderProject => ({ id: view.project.id, kind: view.project.kind });

/**
 * The project of a folder just given to the file tools: the one it is already in, else the one made now (`add`'s one-call form). The folder
 * is already stored, so this never fails the caller: any refusal or failure (no project store, a folder git cannot read) is null.
 */
export async function hostEnsureFolderProject(host: ProjectsHost, input: CallerInput & { readonly path: string }): Promise<FolderProject | null> {
  try {
    return folderProjectOf(await run(host, (service) => service.ensure(input.caller, { path: input.path })));
  } catch {
    return null;
  }
}

/** For each path, the project it is in (that the caller may view) or null. A host that cannot read its projects gives null for all. */
export async function hostFolderProjects(host: ProjectsHost, input: CallerInput & { readonly paths: readonly string[] }): Promise<(FolderProject | null)[]> {
  try {
    // the database phase holds the lease and commits; the git probes run after it, with no lease and off the event loop
    const plan = await host.withEnv((env) => new ProjectService({ uow: env.uow, access: liveAccess(host.kernel.root), tenant: host.tenant, base: host.projectsBase, runGit: syncGitOf(host), folders: registryOf(host) }).lookupPlan(input.caller));
    return (await lookupFolders(plan, input.paths, host.projectsGit)).map((view) => (view === null ? null : folderProjectOf(view)));
  } catch {
    return input.paths.map(() => null);
  }
}

/** Make a task folder that is gone again, on the branches it had. */
export async function hostApproveProjectWorkspaceSetup(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }> {
  return await runWorkspaces(host, (service) => service.approveSetup(input.caller, input.projectId, { repo: input.repo, command: input.command }));
}

export async function hostRecreateProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name: string }): Promise<WorkspaceCreated> {
  return await runWorkspaces(host, (service) => service.recreate(input.caller, input.projectId, input.name));
}

/** Clear the task folder of a session: it works in the project root. The caller refreshes the host's folder map. */
export async function hostUnbindSessionProject(host: Pick<IHost, "withEnv">, input: GetSessionProjectInput): Promise<SessionProjectView> {
  return await host.withEnv(async (env) => await withWriter(env, await unbindSessionWorkspace(env, input)));
}
