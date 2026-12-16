/**
 * The explorer roots of a session that works in a task folder (docs/PROJECTS.md, "Task folders"): the worktrees of the folder, one root per repo,
 * not the project's repos. Used by `rootsOf` when `files.tree`, `files.view` or `files.find` get a session and a project together.
 */

import type { AiCaller } from "@agent-harness/core";

import type { IHost } from "../Host";
import type { TreeRoot } from "./FilesTree";

/** What the explorer needs of a session's task folder. `missing` is true when the folder (or all its repos) is gone from the disk. */
export type SessionTaskFolder = {
  readonly projectId: string;
  readonly name: string;
  readonly folder: string;
  readonly missing: boolean;
  readonly repos: readonly { readonly name: string; readonly path: string; readonly branch: string | null }[];
};

/** The answer for a session in a task folder: its roots and the task folder note the explorer shows. */
export type TaskFolderRoots = { readonly roots: readonly TreeRoot[]; readonly taskFolder: { readonly name: string; readonly missing: boolean } };

/** Null when the session is in no task folder, or in one of another project; then the caller lists the project's roots. */
export async function taskFolderRoots(host: IHost, caller: AiCaller, sessionId: string, projectId: string): Promise<TaskFolderRoots | null> {
  // refused as `getSession` and `getProject` refuse
  const found = await host.sessionTaskFolder({ caller, sessionId });
  if (found === null) {
    return null;
  }
  const { project } = await host.getProject({ caller, projectId });
  if (project.id !== found.projectId) {
    return null;
  }
  const taskFolder = { name: found.name, missing: found.missing };
  if (found.missing) {
    return { roots: [], taskFolder };
  }
  return { roots: found.repos.map((repo) => ({ name: repo.name, path: repo.path, kind: "repo" as const, branch: repo.branch })), taskFolder };
}
