/**
 * The turn guard of a session bound to a task folder (docs/PROJECTS.md, "Task folder lifecycle"). A turn never falls back to the
 * project root: when the folder is gone the turn is refused with `task_folder_missing`. The person recreates the folder or
 * unbinds the session.
 */

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";

import { SessionConflict } from "../Errors";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";

/** The folder of a task folder name inside a project folder. */
export function taskFolderPath(projectRoot: string, workspace: string): string {
  return join(projectRoot, "workspaces", workspace);
}

/**
 * True when the folder is not a directory, or it is a directory that holds none of the project's repos while the project has
 * repos (a hollow folder). `repoNames` are the names of all repos of the project.
 */
export function taskFolderMissing(projectRoot: string, workspace: string, repoNames: readonly string[]): boolean {
  const folder = taskFolderPath(projectRoot, workspace);
  try {
    if (!statSync(folder).isDirectory()) return true;
  } catch {
    return true;
  }
  if (repoNames.length === 0) return false;
  return !repoNames.some((name) => existsSync(join(folder, name)) || existsSync(`${join(folder, name)}.link.json`));
}

/** Throws `task_folder_missing` when the session works in a task folder that is gone. A session with no task folder is untouched. */
export async function requireTaskFolder(env: SessionEnv, session: Session): Promise<void> {
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding === null || binding.workspace === null) return;
  const project = await env.uow.projects.get(session.tenant, binding.projectId);
  if (project === null) return;
  const repos = await env.uow.projects.listRepos(project.id);
  if (!taskFolderMissing(project.rootPath, binding.workspace, repos.map((repo) => repo.name))) return;
  throw new SessionConflict(AiErrorCode.TaskFolderMissing, "Folder missing: recreate or unbind", { project: project.slug, name: binding.workspace });
}
