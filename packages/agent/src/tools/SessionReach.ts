import { resolve } from "node:path";
import { WorkspaceAccess } from "./Workspaces";
import type { WorkspaceFolder } from "./Workspaces";

export type SessionReachInput = {
  readonly projectBound: boolean;
  readonly projectFolders: readonly WorkspaceFolder[];
  readonly chatList: readonly WorkspaceFolder[];
  readonly projectFoldersEnabled: boolean;
  readonly chatProjectRepos: readonly WorkspaceFolder[];
};

export function sessionReach(input: SessionReachInput | undefined): readonly WorkspaceFolder[] {
  if (input === undefined) {
    return [];
  }
  if (input.projectBound) {
    return input.projectFolders;
  }
  if (!input.projectFoldersEnabled) {
    return input.chatList;
  }
  const taken = new Set(input.chatList.map((folder) => resolve(folder.path)));
  const repos: WorkspaceFolder[] = [];
  for (const repo of input.chatProjectRepos) {
    const key = resolve(repo.path);
    if (!taken.has(key)) {
      taken.add(key);
      repos.push({ path: repo.path, access: WorkspaceAccess.Ask });
    }
  }
  return [...input.chatList, ...repos];
}
