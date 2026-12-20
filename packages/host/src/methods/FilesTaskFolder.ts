
import type { AiCaller } from "@agent-harness/core";

import type { IHost } from "../Host";
import type { TreeRoot } from "./FilesTree";

export type SessionTaskFolder = {
  readonly projectId: string;
  readonly name: string;
  readonly folder: string;
  readonly missing: boolean;
  readonly repos: readonly { readonly name: string; readonly path: string; readonly branch: string | null }[];
};

export type TaskFolderRoots = { readonly roots: readonly TreeRoot[]; readonly taskFolder: { readonly name: string; readonly missing: boolean } };

export async function taskFolderRoots(host: IHost, caller: AiCaller, sessionId: string, projectId: string): Promise<TaskFolderRoots | null> {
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
