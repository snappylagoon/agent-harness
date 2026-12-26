import { dirname, join, resolve } from "node:path";

import { AiErrorCode, PROJECTS_ENV } from "@agent-harness/core";
import type { AiCaller, ProjectRole } from "@agent-harness/core";
import { Coalescer } from "@agent-harness/core/Coalesce";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveRedactor, scrubPatterns } from "@agent-harness/plugin-secrets";
import type { ProjectContextKind } from "@agent-harness/protocol/ProjectContextKind";
import { EventType } from "@agent-harness/event-bus";
import type { Project, ProjectPerson, ProjectRepo } from "@agent-harness/sessions";
import { SessionNotFound, MemorySetupApprovalStore, ProjectService, ProjectWorkspaceService, setupApprovalStore, TaskFolderPublishKind, getSessionProject, unbindSessionWorkspace } from "@agent-harness/sessions/services";
import type { ISessionUnitOfWork, LineageRecord } from "@agent-harness/sessions";
import type { ProjectWorkspaceServiceOptions, ISetupApprovalStore, CreateWorkspaceInput, TaskFolderPublish, ExternalWorktree, WorkspaceCreated, WorkspaceRemoved, WorkspaceState, GetSessionProjectInput, GetSessionProjectOutput, ProjectSummary, SharedFolder, ProjectView, UpdateProjectInput, RepoInspection } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { writerOf } from "../ProjectBinding";
import { readProjectContextItem, scanProjectContext, summarizeProjectContext } from "../ProjectContext";
import type { ProjectContextItem, ProjectContextSummaryView } from "../ProjectContext";
import { publishHostEvent } from "./Changes";
import { statusServiceOf } from "./ProjectWorkspaceStatus";
import { worktreeWatchOf } from "./ProjectWorktreeWatch";
import type { WorkspaceStatusView } from "./ProjectWorkspaceStatus";


type ProjectsHost = Pick<IHost, "kernel" | "tenant" | "withEnv" | "withReadEnv" | "workspaceFoldersFile" | "projectsBase" | "projectsGit" | "bus" | "listProjectWorkspaces" | "listProjectExternalWorktrees">;

export function projectsBaseOf(option: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const named = option ?? (env[PROJECTS_ENV] === "" ? undefined : env[PROJECTS_ENV]);
  return resolve(named ?? "projects");
}

const SETUP_APPROVALS_FILE = "workspace-setup-approvals.json";
const memoryApprovals = new WeakMap<object, ISetupApprovalStore>();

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

function projectServiceOf(host: ProjectsHost, env: { readonly uow: ISessionUnitOfWork }): ProjectService {
  return new ProjectService({ uow: env.uow, access: liveAccess(host.kernel.root), tenant: host.tenant, base: host.projectsBase, runGit: host.projectsGit });
}

async function run<T>(host: ProjectsHost, work: (service: ProjectService) => Promise<T>): Promise<T> {
  return await host.withEnv((env) => work(projectServiceOf(host, env)));
}

/** For a service method that only reads (no lazy repair write): it runs on the read unit, off the write lease. */
async function runRead<T>(host: ProjectsHost, label: string, work: (service: ProjectService) => Promise<T>): Promise<T> {
  return await host.withReadEnv((env) => work(projectServiceOf(host, env)), label);
}

export type CallerInput = { readonly caller: AiCaller };

export async function hostGetSessionProject(host: Pick<IHost, "withReadEnv">, input: GetSessionProjectInput): Promise<SessionProjectView> {
  return await host.withReadEnv(async (env) => await withWriter(env, await getSessionProject(env, input)), "projects.session_project");
}

export type SessionProjectView = GetSessionProjectOutput & { readonly writer: string | null };

async function withWriter(env: { readonly uow: ISessionUnitOfWork }, out: GetSessionProjectOutput): Promise<SessionProjectView> {
  if (out.project === null || out.workspace === null) {
    return { ...out, writer: null };
  }
  return { ...out, writer: await writerOf(env.uow, out.project.id, out.workspace) };
}

export type HostProjectView = ProjectView & { readonly projectContext: ProjectContextSummaryView };

function contextRootsOf(view: ProjectView): { readonly label: string; readonly path: string }[] {
  return view.repos.length > 0
    ? view.repos.map((repo) => ({ label: repo.name, path: repo.path }))
    : [{ label: view.project.name, path: view.project.rootPath }];
}

export async function hostGetProjectContext(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly kind: ProjectContextKind; readonly name: string }): Promise<ProjectContextItem> {
  const view = await run(host, (service) => service.get(input.caller, input.projectId));
  const redact = (text: string): string => scrubPatterns(liveRedactor(host.kernel.root)?.scrub(text) ?? text).text;
  const item = readProjectContextItem({ roots: contextRootsOf(view), kind: input.kind, name: input.name, redact });
  if (item === null) {
    throw new SessionNotFound(AiErrorCode.FileNotFound, `the project has no ${input.kind} named '${input.name}'`);
  }
  return item;
}

function withProjectContext(view: ProjectView): HostProjectView {
  const roots = contextRootsOf(view);
  return { ...view, projectContext: summarizeProjectContext(scanProjectContext({ roots })) };
}

export async function hostCreateProject(host: ProjectsHost, input: CallerInput & { readonly name: string; readonly repos?: readonly string[] }): Promise<HostProjectView> {
  return withProjectContext(await run(host, (service) => service.create(input.caller, { name: input.name, repos: input.repos })));
}

export async function hostAddProject(host: ProjectsHost, input: CallerInput & { readonly path: string }): Promise<HostProjectView> {
  return withProjectContext(await run(host, (service) => service.add(input.caller, { path: input.path })));
}

export async function hostGetProject(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<HostProjectView> {
  return withProjectContext(await run(host, (service) => service.get(input.caller, input.projectId)));
}

export async function hostListProjects(host: ProjectsHost, input: CallerInput): Promise<Project[]> {
  return [...(await runRead(host, "projects.list", (service) => service.list(input.caller)))];
}

export async function hostListProjectSummaries(host: ProjectsHost, input: CallerInput): Promise<ProjectSummary[]> {
  return [...(await runRead(host, "projects.summaries", (service) => service.summaries(input.caller)))];
}

export async function hostListSharedFolders(host: ProjectsHost, input: CallerInput & { readonly excludeProjectId?: string }): Promise<SharedFolder[]> {
  return await runRead(host, "projects.shared_folders", (service) => service.sharedFolders(input.caller, { excludeProjectId: input.excludeProjectId }));
}

export async function hostUpdateProject(host: ProjectsHost, input: CallerInput & UpdateProjectInput & { readonly projectId: string }): Promise<HostProjectView> {
  const { caller, projectId, ...changes } = input;
  return withProjectContext(await run(host, (service) => service.update(caller, projectId, changes)));
}

export async function hostRemoveProject(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<Record<string, never>> {
  await run(host, (service) => service.remove(input.caller, input.projectId));
  return {};
}

export async function hostListProjectRepos(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<ProjectRepo[]> {
  return [...(await run(host, (service) => service.listRepos(input.caller, input.projectId)))];
}

export async function hostInspectProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly path: string }): Promise<RepoInspection> {
  return await run(host, (service) => service.inspectRepo(input.caller, input.projectId, input.path));
}

export async function hostAddProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly path?: string; readonly url?: string; readonly name?: string }): Promise<ProjectRepo> {
  return await run(host, (service) => service.addRepo(input.caller, input.projectId, { path: input.path, url: input.url, name: input.name }));
}

export async function hostRemoveProjectRepo(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly repoId: string; readonly force?: boolean }): Promise<Record<string, never>> {
  await run(host, (service) => service.removeRepo(input.caller, input.projectId, input.repoId, { force: input.force }));
  return {};
}

export async function hostListProjectPeople(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<ProjectPerson[]> {
  return [...(await runRead(host, "projects.people", (service) => service.listPeople(input.caller, input.projectId)))];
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

async function runWorkspaces<T>(host: ProjectsHost, work: (service: ProjectWorkspaceService) => Promise<T>): Promise<T> {
  return await host.withEnv((env) => work(workspaceServiceOf(host, env)));
}

function workspaceServiceOf(host: ProjectsHost, env: { readonly uow: ISessionUnitOfWork; readonly hooks: ProjectWorkspaceServiceOptions["hooks"] }): ProjectWorkspaceService {
  const git = host.projectsGit;
  const access = liveAccess(host.kernel.root);
  const projects = new ProjectService({ uow: env.uow, access, tenant: host.tenant, base: host.projectsBase, runGit: git });
  const publish: TaskFolderPublish = (kind, data) => publishHostEvent(host, TASK_FOLDER_EVENT[kind], data.project_id, { ...data });
  return new ProjectWorkspaceService({ uow: env.uow, access, tenant: host.tenant, projects, hooks: env.hooks, approvals: approvalsOf(host), publish, scanner: worktreeWatchOf(host).scanner, runGit: git });
}

/** Concurrent identical list and status reads share one load; a result is kept this long. */
export const WORKSPACE_READ_TTL_MS = 3_000;

type ReadCaches = { readonly list: Coalescer<WorkspaceState[]>; readonly status: Coalescer<WorkspaceStatusView[]> };
const readCaches = new WeakMap<object, ReadCaches>();
function readCachesOf(host: object): ReadCaches {
  let caches = readCaches.get(host);
  if (caches === undefined) {
    caches = { list: new Coalescer(WORKSPACE_READ_TTL_MS), status: new Coalescer(WORKSPACE_READ_TTL_MS) };
    readCaches.set(host, caches);
  }
  return caches;
}
const readKey = (caller: AiCaller, projectId: string, rest = ""): string => `${projectId}\u0000${caller.id}\u0000${rest}`;
function forgetReads(host: object, projectId: string): void {
  const caches = readCaches.get(host);
  caches?.list.invalidate(`${projectId}\u0000`);
  caches?.status.invalidate(`${projectId}\u0000`);
}

export async function hostCreateProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string } & CreateWorkspaceInput): Promise<WorkspaceCreated> {
  const { caller, projectId, ...rest } = input;
  const created = await runWorkspaces(host, (service) => service.create(caller, projectId, rest));
  forgetReads(host, projectId);
  statusServiceOf(host).created(projectId, created);
  return created;
}

export async function hostProjectWorkspaceStatus(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name?: string | undefined; readonly refresh?: boolean | undefined }): Promise<WorkspaceStatusView[]> {
  if (input.refresh === true) return await statusServiceOf(host).status(input);
  return await readCachesOf(host).status.get(readKey(input.caller, input.projectId, input.name ?? ""), async () => await statusServiceOf(host).status(input));
}

export async function hostListProjectWorkspaces(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<WorkspaceState[]> {
  return await readCachesOf(host).list.get(readKey(input.caller, input.projectId), async () => await loadProjectWorkspaces(host, input));
}

async function loadProjectWorkspaces(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<WorkspaceState[]> {
  const { service, plan } = await host.withReadEnv(async (env) => {
    const one = workspaceServiceOf(host, env);
    return { service: one, plan: await one.listPlan(input.caller, input.projectId) };
  }, "projects.workspaces.plan");
  const moved: { repo: ProjectRepo; root: string }[] = [];
  const states = await service.listFromPlan(plan, async (repo, root) => void moved.push({ repo, root }), host.projectsGit);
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
  worktreeWatchOf(host).watch(input.projectId, commonDirs);
  return { external, warnings };
}

export async function hostListWorkspaceLineage(host: ProjectsHost, input: CallerInput & { readonly projectId: string }): Promise<LineageRecord[]> {
  return [...(await host.withReadEnv((env) => workspaceServiceOf(host, env).lineage(input.caller, input.projectId), "projects.workspaces.lineage"))];
}

export async function hostRemoveProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name: string; readonly force?: boolean }): Promise<WorkspaceRemoved> {
  const removed = await runWorkspaces(host, (service) => service.remove(input.caller, input.projectId, input.name, { force: input.force }));
  statusServiceOf(host).removed(input.projectId, input.name);
  forgetReads(host, input.projectId);
  return removed;
}

export async function hostApproveProjectWorkspaceSetup(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly repo: string; readonly command: string }): Promise<{ readonly repo: string; readonly hash: string }> {
  return await runWorkspaces(host, (service) => service.approveSetup(input.caller, input.projectId, { repo: input.repo, command: input.command }));
}

export async function hostRecreateProjectWorkspace(host: ProjectsHost, input: CallerInput & { readonly projectId: string; readonly name: string }): Promise<WorkspaceCreated> {
  const made = await runWorkspaces(host, (service) => service.recreate(input.caller, input.projectId, input.name));
  forgetReads(host, input.projectId);
  return made;
}

export async function hostUnbindSessionProject(host: Pick<IHost, "withEnv">, input: GetSessionProjectInput): Promise<SessionProjectView> {
  return await host.withEnv(async (env) => await withWriter(env, await unbindSessionWorkspace(env, input)));
}
