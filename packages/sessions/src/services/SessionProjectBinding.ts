/**
 * The binding of a session to a project (docs/PROJECTS.md): `bindProjectToSession` at creation, `getSessionProject` to read it.
 *
 * A project is named by its id or its slug and must be visible to the caller through the access policy (`project_not_found`
 * otherwise, as the project methods say). `workspace` is the task folder inside the project: a plain folder name that this code
 * never creates: it must already exist under `<project root>/workspaces` (`worktree_not_found` otherwise, checked after the
 * project). The project is resolved before the session is made, so a refusal leaves nothing behind.
 */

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

/** A task folder name: letters, digits, `-`, `_`, `.`; no separator, not `.` or `..`. */
const WORKSPACE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** The project `ref` (id or slug) names, when the caller may view it; else `project_not_found`. Checks `workspace` too (a name, then the folder). */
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

/** Record the binding of the new `session` to `project`, in the caller's unit. */
export async function bindProjectToSession(env: SessionEnv, session: Session, project: Project, workspace: string | undefined): Promise<void> {
  await env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: workspace ?? null }));
}

export type GetSessionProjectInput = { readonly caller: AiCaller; readonly sessionId: string };
/** `project` is null when the session is bound to none (or the project is gone or no longer visible to the caller). */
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

/**
 * Clear the task folder of the session: it stays in the project and works in the project root from the next turn. A session with
 * no binding is unchanged. The way out of `task_folder_missing` when the person does not want the folder back.
 */
export async function unbindSessionWorkspace(env: SessionEnv, input: GetSessionProjectInput): Promise<GetSessionProjectOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding !== null && binding.workspace !== null) {
    await env.uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: binding.projectId, workspace: null }));
  }
  return await getSessionProject(env, input);
}
