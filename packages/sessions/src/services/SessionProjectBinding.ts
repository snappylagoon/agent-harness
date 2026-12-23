
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { ProjectAction, projectAllowed, SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { newSessionProject } from "../records";
import type { Project, Session } from "../records";
import { loadSession, requireInput } from "./Support";
import type { SessionEnv } from "./Support";

const WORKSPACE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

export async function resolveSessionProject(
  env: SessionEnv,
  caller: AiCaller,
  tenant: string,
  ref: string,
  workspace: string | undefined,
): Promise<Project> {
  if (workspace !== undefined) {
    requireInput(WORKSPACE_NAME.test(workspace), "workspace must be a plain folder name (letters, digits, - _ .)");
  }
  const projects = env.uow.projects;
  const project = (await projects.get(tenant, ref)) ?? (await projects.getBySlug(tenant, ref));
  if (project === null || !projectAllowed(env.access, caller, project, ProjectAction.View)) {
    throw new SessionNotFound(AiErrorCode.ProjectNotFound, `no project '${ref}'`);
  }
  if (workspace !== undefined && !isDirectory(resolve(project.rootPath, "workspaces", workspace))) {
    throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${workspace}' in project '${project.slug}'`);
  }
  return project;
}

const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

export async function bindProjectToSession(env: SessionEnv, session: Session, project: Project, workspace: string | undefined): Promise<void> {
  await env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: workspace ?? null }));
}

/** A session made from another lives where its source does: same project and task folder, if the caller may view that project. */
export async function copySessionProject(env: SessionEnv, from: Session, to: Session, caller: AiCaller): Promise<void> {
  const { project, workspace } = await getSessionProject(env, { caller, sessionId: from.id });
  if (project !== null) {
    await bindProjectToSession(env, to, project, workspace ?? undefined);
  }
}

export type GetSessionProjectInput = { readonly caller: AiCaller; readonly sessionId: string };
export type GetSessionProjectOutput = { readonly project: Project | null; readonly workspace: string | null };

export async function getSessionProject(env: SessionEnv, input: GetSessionProjectInput): Promise<GetSessionProjectOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding === null) {
    return { project: null, workspace: null };
  }
  const project = await env.uow.projects.get(session.tenant, binding.projectId);
  if (project === null || !projectAllowed(env.access, input.caller, project, ProjectAction.View)) {
    return { project: null, workspace: null };
  }
  return { project, workspace: binding.workspace };
}

export async function unbindSessionWorkspace(env: SessionEnv, input: GetSessionProjectInput): Promise<GetSessionProjectOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding !== null && binding.workspace !== null) {
    await env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: binding.projectId, workspace: null }));
  }
  return await getSessionProject(env, input);
}
